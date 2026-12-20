import { existsSync } from "node:fs";
import type {FastifyInstance} from 'fastify';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createServer as netServer} from 'node:net';
import pg from 'pg';
import {seed} from '../src/seed.fixture.ts';
import {upgradeCompanyWorkspace} from '../src/companies.ts';
import {createOrder} from '../src/documents.ts';
import {create as createCustomer, pickIntoOrder} from '../src/customers.ts';
import {createCrmLog} from '../src/crm/logs.ts';

test('public share isolation, expectedRevision guard, legacy CRM persistence and removed sync routes', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'trade-kit-share-crm-'));
  const bin = process.env.QUOTE_PG_BIN || [
    "/opt/homebrew/opt/postgresql@17/bin", "/usr/local/opt/postgresql@17/bin", "C:/Program Files/PostgreSQL/17/bin",
  ].find(dir => existsSync(join(dir, process.platform === "win32" ? "initdb.exe" : "initdb"))) || "";
  const cluster = join(tmp, 'cluster');
  const socket = netServer();
  await new Promise<void>(ok => socket.listen(0, '127.0.0.1', ok));
  const port = (socket.address() as {port: number}).port;
  await new Promise<void>(ok => socket.close(() => ok()));
  execFileSync(join(bin, 'initdb'), ['-D', cluster, '-U', 'tester', '--encoding=UTF8', '--locale=C', '--auth-local=trust', '--auth-host=trust']);
  execFileSync(join(bin, 'pg_ctl'), ['-D', cluster, '-l', join(tmp, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port}`, '-w', 'start'], {stdio: 'ignore'});
  const admin = new pg.Pool({connectionString: `postgresql://tester@127.0.0.1:${port}/postgres`, connectionTimeoutMillis: 3000});
  const name = `trade_kit_share_${randomUUID().replaceAll('-', '')}`;
  let server: FastifyInstance | undefined;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    process.env.QUOTE_WORKSPACE_ID = 'local';
    process.env.DATABASE_URL = `postgresql://tester@127.0.0.1:${port}/${name}`;
    process.env.QUOTE_PDF_ROOT = join(tmp, 'pdf');
    process.env.QUOTE_OPEN_ACCESS = '0';

    const {createApi} = await import('./api.ts');
    server = await createApi();
    const base = await server.listen({host: '127.0.0.1', port: 0});
    const json = (body: unknown, headers: Record<string, string> = {}) => ({
      method: 'POST',
      headers: {'Content-Type': 'application/json', ...headers},
      body: JSON.stringify(body),
    });

    // Unauthenticated callers are blocked on workspace, CRM, and share creation endpoints.
    assert.equal((await fetch(base + '/api/state')).status, 401);
    const removedRoutes: [string, RequestInit][] = [
      ['/api/crm/feishu-records', {method: 'GET'}],
      ['/api/crm/feishu-update', json({})],
      ['/api/crm/feishu-log', json({})],
    ];
    for (const [path, options] of removedRoutes) {
      assert.equal((await fetch(base + path, options)).status, 401, path);
    }
    assert.equal((await fetch(base + '/api/orders/o1/share', json({docType: 'quotation'}))).status, 401);
    // Non-token paths under /api/share/ are NOT exempted from auth.
    assert.equal((await fetch(base + '/api/share/invalid-short-token')).status, 401);
    // Valid 48-hex unknown token is publicly reachable and returns 404.
    assert.equal((await fetch(base + '/api/share/' + 'a'.repeat(48))).status, 404);

    // Log in as admin.
    const setup = await fetch(base + '/api/setup', json({name: 'share-admin', password: 'isolated-test-password'}));
    assert.equal(setup.status, 200);
    const cookie = setup.headers.get('set-cookie')!.split(';')[0];
    for (const [path, options] of removedRoutes) {
      const response = await fetch(base + path, {...options, headers: {...options.headers, Cookie: cookie}});
      assert.equal(response.status, 404, path);
      assert.deepEqual(await response.json(), {error: 'API 不存在'}, path);
    }

    // Persist an order + CRM fields + crmLogs through server/validation.ts.
    const data = upgradeCompanyWorkspace(seed());
    const c1 = createCustomer({
      name: 'Cebu Energy Ltd',
      address: 'Cebu',
      contact: 'Juan',
      phone: '+63 917 000 0000',
      registration: '',
      email: 'juan@cebu.ph',
      note: 'INTERNAL-CUSTOMER-NOTE',
    });
    const legacyFields = {
      recordId: 'recTest01', feishuSnapshotHash: 'old-snapshot', localCrmEdited: true, pendingSyncFields: ['stage', 'owner'],
    };
    c1.crm = {...legacyFields, stage: '③ 已报价/方案', tier: 'A', owner: '张业务', todoStatus: '刚回必回', brands: '晶澳'};
    const order = pickIntoOrder(createOrder(data.templates[0], data, data.companies![0].id), c1).order;
    order.id = 'ord-share-test';
    order.revision = 3;
    order.doc = {...order.doc!, label: 'INTERNAL-COST-SECRET-0.52'};
    order.schemes[0].products[0].name = 'Solar Module 715W';
    order.schemes[0].products[0].model = 'HIDDEN_SUPPLIER_MODEL';
    order.schemes[0].products[0].spec = 'HIDDEN_SUPPLIER_SPEC';
    order.schemes[0].products[0].quantity = '100';
    order.schemes[0].products[0].price = '58.63';
    if (order.companyTemplate?.docs?.quotation?.columns) {
      order.companyTemplate.docs.quotation.columns = order.companyTemplate.docs.quotation.columns.map(col =>
        col.key === 'model' || col.key === 'spec' ? {...col, visible: false} : col,
      );
    }
    const incompleteOrder = createOrder(data.templates[0], data, data.companies![0].id);
    incompleteOrder.id = 'ord-incomplete-draft';
    incompleteOrder.revision = 1;
    data.quotes.unshift(incompleteOrder, order);
    data.customers = [c1];
    data.crmLogs = [createCrmLog({
      customerId: c1.id,
      customerName: c1.name,
      channel: 'WhatsApp',
      actionType: '发送报价',
      summary: '已发 715W 报价',
      detail: 'FOB China',
      owner: '张业务',
    })];

    const save = (baseRevision: number, data: unknown) =>
      fetch(base + '/api/state', {...json({baseRevision, data}, {Cookie: cookie}), method: 'PUT'});
    const load = async () => (await fetch(base + '/api/state', {headers: {Cookie: cookie}})).json();
    const saveRes = await save(0, data);
    assert.equal(saveRes.status, 200, await saveRes.clone().text());

    const reloaded = await load();
    assert.equal(reloaded.data.customers[0].crm.tier, 'A');
    assert.deepEqual(reloaded.data.customers[0].crm, c1.crm);
    assert.equal(reloaded.data.crmLogs.length, 1);
    assert.deepEqual(reloaded.data.crmLogs, data.crmLogs);
    const resaved = await save(reloaded.revision, reloaded.data);
    assert.equal(resaved.status, 200, await resaved.clone().text());
    assert.deepEqual((await load()).data.customers[0].crm, c1.crm);

    // Cross-site share creation is rejected.
    const crossSite = await fetch(base + '/api/orders/ord-share-test/share', json(
      {docType: 'quotation', expectedRevision: 3},
      {Cookie: cookie, Origin: 'http://attacker.example'},
    ));
    assert.equal(crossSite.status, 403);
    const share = base + '/api/orders/ord-share-test/share';
    for (const body of [null, [], 'quotation', {docType: 'invalid'}, {docType: null}, {expectedRevision: '3'},
      {expectedRevision: 1.5}, {expectedRevision: null}, {expectedRevision: Number.MAX_SAFE_INTEGER + 1}, {extra: true}]) {
      assert.equal((await fetch(share, json(body, {Cookie: cookie}))).status, 400, JSON.stringify(body));
    }
    assert.equal((await fetch(share, json({}, {Cookie: cookie, 'Content-Type': 'text/plain'}))).status, 415);
    assert.equal((await fetch(share, json({}, {Cookie: cookie, 'Sec-Fetch-Site': 'cross-site'}))).status, 403);
    assert.equal((await fetch(base + '/api/orders/%E0%A4/share', json({}, {Cookie: cookie}))).status, 400);

    // Stale expectedRevision returns 409.
    const stale = await fetch(base + '/api/orders/ord-share-test/share', json(
      {docType: 'quotation', expectedRevision: 2},
      {Cookie: cookie},
    ));
    assert.equal(stale.status, 409);

    // Incomplete draft order (blank buyer/qty/price) is rejected with 400 before publishing a public link.
    const badDraft = await fetch(base + '/api/orders/ord-incomplete-draft/share', json(
      {docType: 'quotation', expectedRevision: 1},
      {Cookie: cookie},
    ));
    assert.equal(badDraft.status, 400);

    // Matching expectedRevision succeeds and returns sanitized snapshot.
    const created = await fetch(base + '/api/orders/ord-share-test/share', json(
      {docType: 'quotation', expectedRevision: 3},
      {Cookie: cookie},
    ));
    assert.equal(created.status, 200);
    const createdBody = await created.json();
    assert.match(createdBody.token, /^[a-f0-9]{48}$/);
    assert.equal(createdBody.openAccessWarning, false);

    // External customer reads the share WITHOUT cookies -> 200, zero internal or hidden-column leaks.
    const publicRead = await fetch(base + `/api/share/${createdBody.token}`);
    assert.equal(publicRead.status, 200);
    const publicText = await publicRead.text();
    assert.ok(publicText.includes('Cebu Energy Ltd'));
    assert.ok(!publicText.includes('INTERNAL-COST-SECRET'));
    assert.ok(!publicText.includes('INTERNAL-CUSTOMER-NOTE'));
    assert.ok(!publicText.includes(legacyFields.recordId));
    assert.ok(!publicText.includes(legacyFields.feishuSnapshotHash));
    assert.ok(!publicText.includes('HIDDEN_SUPPLIER_MODEL'));
    assert.ok(!publicText.includes('HIDDEN_SUPPLIER_SPEC'));
    const {store} = await import('./store.ts');
    await store.pool.query('UPDATE public_shares SET workspace_id=$2 WHERE token=$1', [createdBody.token, 'another-workspace']);
    assert.equal((await fetch(base + `/api/share/${createdBody.token}`)).status, 404);
    // Meanwhile workspace state is still blocked without login.
    assert.equal((await fetch(base + '/api/state')).status, 401);
  } finally {
    delete process.env.QUOTE_OPEN_ACCESS;
    await server?.close();
    await admin.end();
    try { execFileSync(join(bin, 'pg_ctl'), ['-D', cluster, '-m', 'immediate', 'stop'], {stdio: 'ignore'}); } catch {}
    await rm(tmp, {recursive: true, force: true});
  }
});

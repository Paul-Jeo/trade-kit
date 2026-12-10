import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createServer as netServer} from 'node:net';
import pg from 'pg';
import {seed} from '../src/domain.ts';
import {upgradeCompanyWorkspace} from '../src/companies.ts';
import {createOrder} from '../src/documents.ts';
import {create as createCustomer, pickIntoOrder} from '../src/customers.ts';
import {createCrmLog} from '../src/crm-model.ts';

test('public share isolation, expectedRevision guard, CRM persistence, and Feishu cache endpoint', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'trade-kit-share-crm-'));
  const bin = process.env.QUOTE_PG_BIN || '/opt/homebrew/opt/postgresql@17/bin';
  const cluster = join(tmp, 'cluster');
  const socket = netServer();
  await new Promise<void>(ok => socket.listen(0, '127.0.0.1', ok));
  const port = (socket.address() as {port: number}).port;
  await new Promise<void>(ok => socket.close(() => ok()));
  execFileSync(join(bin, 'initdb'), ['-D', cluster, '--auth-local=trust', '--auth-host=trust']);
  execFileSync(join(bin, 'pg_ctl'), ['-D', cluster, '-l', join(tmp, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port}`, '-w', 'start']);
  const admin = new pg.Pool({connectionString: `postgresql://127.0.0.1:${port}/postgres`, connectionTimeoutMillis: 3000});
  const name = `trade_kit_share_${randomUUID().replaceAll('-', '')}`;
  let server: any;
  let store: any;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    process.env.QUOTE_WORKSPACE_ID = 'local';
    process.env.DATABASE_URL = `postgresql://127.0.0.1:${port}/${name}`;
    process.env.QUOTE_PDF_ROOT = join(tmp, 'pdf');
    process.env.QUOTE_OPEN_ACCESS = '0';
    process.env.FEISHU_CRM_LIVE = '0';

    const feishuFile = join(tmp, 'feishu_cache.json');
    await writeFile(feishuFile, JSON.stringify({
      fetched_at: '2026-12-10T10:00:00Z',
      records: [{record_id: 'recTest01', fields: {'客户名称': 'Manila Solar Corp', '等级': 'A', '销售阶段': '③ 已报价跟进'}}],
    }));
    process.env.FEISHU_CRM_CACHE_FILE = feishuFile;

    ({store} = await import('./store.ts'));
    await store.migrate();
    const {createServer} = await import('vite');
    const {authApi} = await import('./auth.ts');
    const {stateApi} = await import('./state-api.ts');
    const {shareApi} = await import('./share-api.ts');
    const {crmSyncApi} = await import('./crm-sync-api.ts');
    server = await createServer({
      configFile: false,
      plugins: [authApi(), stateApi(), shareApi(), crmSyncApi()],
      server: {host: '127.0.0.1', port: 0},
      logLevel: 'error',
    });
    await server.listen();
    const base = `http://127.0.0.1:${server.httpServer.address().port}`;
    const json = (body: unknown, headers: Record<string, string> = {}) => ({
      method: 'POST',
      headers: {'Content-Type': 'application/json', ...headers},
      body: JSON.stringify(body),
    });

    // Unauthenticated callers are blocked on workspace, CRM, and share creation endpoints.
    assert.equal((await fetch(base + '/api/state')).status, 401);
    assert.equal((await fetch(base + '/api/crm/feishu-records')).status, 401);
    assert.equal((await fetch(base + '/api/crm/feishu-update', json({updates: [{recordId: 'recTest01', stage: '③ 已报价/方案'}]}))).status, 401);
    assert.equal((await fetch(base + '/api/crm/feishu-log', json({customerRecordId: 'recTest01', summary: 'test'}))).status, 401);
    assert.equal((await fetch(base + '/api/orders/o1/share', json({docType: 'quotation'}))).status, 401);
    // Non-token paths under /api/share/ are NOT exempted from auth.
    assert.equal((await fetch(base + '/api/share/invalid-short-token')).status, 401);
    // Valid 48-hex unknown token is publicly reachable and returns 404.
    assert.equal((await fetch(base + '/api/share/' + 'a'.repeat(48))).status, 404);

    // Log in as admin.
    const setup = await fetch(base + '/api/setup', json({name: 'share-admin', password: 'isolated-test-password'}));
    assert.equal(setup.status, 200);
    const cookie = setup.headers.get('set-cookie')!.split(';')[0];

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
    c1.crm = {stage: '③ 已报价/方案', tier: 'A', owner: '彭鑫宇', todoStatus: '刚回必回', brands: '晶澳'};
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
      owner: '彭鑫宇',
    })];

    const saveRes = await fetch(base + '/api/state', {
      method: 'PUT',
      headers: {'Content-Type': 'application/json', Cookie: cookie},
      body: JSON.stringify({baseRevision: 0, data}),
    });
    assert.equal(saveRes.status, 200, await saveRes.clone().text());

    const reloaded = await (await fetch(base + '/api/state', {headers: {Cookie: cookie}})).json();
    assert.equal(reloaded.data.customers[0].crm.tier, 'A');
    assert.equal(reloaded.data.crmLogs.length, 1);

    // Cross-site share creation is rejected.
    const crossSite = await fetch(base + '/api/orders/ord-share-test/share', json(
      {docType: 'quotation', expectedRevision: 3},
      {Cookie: cookie, Origin: 'http://attacker.example'},
    ));
    assert.equal(crossSite.status, 403);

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
    assert.ok(!publicText.includes('HIDDEN_SUPPLIER_MODEL'));
    assert.ok(!publicText.includes('HIDDEN_SUPPLIER_SPEC'));
    // Meanwhile workspace state is still blocked without login.
    assert.equal((await fetch(base + '/api/state')).status, 401);

    // Authenticated Feishu cache read works, and missing file returns 404.
    const feishuRes = await fetch(base + '/api/crm/feishu-records', {headers: {Cookie: cookie}});
    assert.equal(feishuRes.status, 200);
    const feishuBody = await feishuRes.json();
    assert.equal(feishuBody.records.length, 1);
    assert.equal(feishuBody.records[0].record_id, 'recTest01');

    // Cross-site Feishu writeback is rejected with 403.
    const crossSiteFeishu = await fetch(base + '/api/crm/feishu-update', json(
      {updates: [{recordId: 'recTest01', stage: '③ 已报价/方案'}]},
      {Cookie: cookie, Origin: 'http://attacker.example'},
    ));
    assert.equal(crossSiteFeishu.status, 403);

    process.env.FEISHU_CRM_CACHE_FILE = join(tmp, 'does-not-exist.json');
    const feishuMissing = await fetch(base + '/api/crm/feishu-records', {headers: {Cookie: cookie}});
    assert.equal(feishuMissing.status, 404);
  } finally {
    delete process.env.QUOTE_OPEN_ACCESS;
    delete process.env.FEISHU_CRM_CACHE_FILE;
    delete process.env.FEISHU_CRM_LIVE;
    await server?.close();
    await store?.close();
    await admin.end();
    try { execFileSync(join(bin, 'pg_ctl'), ['-D', cluster, '-m', 'immediate', 'stop']); } catch {}
    await rm(tmp, {recursive: true, force: true});
  }
});

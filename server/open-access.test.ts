import { existsSync } from "node:fs";
// Locked by phase 001 (T006). Open access is a permission rule, so its acceptance test
// was written before the implementation. QUOTE_OPEN_ACCESS unset or "1" opens the API
// without accounts; "0" restores the original login behaviour.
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

test('open access serves the API without accounts and QUOTE_OPEN_ACCESS=0 restores login', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'trade-kit-open-access-'));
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
  const name = `trade_kit_open_${randomUUID().replaceAll('-', '')}`;
  let server: any; let store: any;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    process.env.QUOTE_WORKSPACE_ID = 'local';
    process.env.DATABASE_URL = `postgresql://tester@127.0.0.1:${port}/${name}`;
    process.env.QUOTE_PDF_ROOT = join(tmp, 'pdf');
    delete process.env.QUOTE_OPEN_ACCESS;
    ({store} = await import('./store.ts'));
    await store.migrate();
    const {createServer} = await import('vite');
    const {authApi} = await import('./auth.ts');
    const {jobsApi} = await import('./jobs-api.ts');
    const {stateApi} = await import('./state-api.ts');
    const {pdfApi} = await import('./pdf-api.ts');
    server = await createServer({configFile: false, plugins: [authApi(), jobsApi(), stateApi(), pdfApi()], server: {host: '127.0.0.1', port: 0, watch: null, hmr: false}, optimizeDeps: {noDiscovery: true}, logLevel: 'error'});
    await server.listen();
    const base = `http://127.0.0.1:${server.httpServer.address().port}`;
    const json = (body: unknown, headers: Record<string, string> = {}) => ({method: 'POST', headers: {'Content-Type': 'application/json', ...headers}, body: JSON.stringify(body)});
    const counts = async () => (await store.pool.query('SELECT (SELECT count(*) FROM members)::int AS members,(SELECT count(*) FROM sessions)::int AS sessions')).rows[0];

    // Open access: no cookie at all.
    const session = await (await fetch(base + '/api/session')).json();
    assert.equal(session.configured, true);
    assert.equal(session.user?.role, 'admin');
    assert.equal(session.user?.name, 'Vela');
    assert.equal(session.openAccess, true);
    assert.equal((await fetch(base + '/api/state')).status, 200);
    const data = seed();
    const saved = await fetch(base + '/api/state', {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({baseRevision: 0, data})});
    assert.equal(saved.status, 200);
    assert.equal((await (await fetch(base + '/api/state')).json()).revision, 1);

    // A PDF can be requested, rendered and downloaded without logging in.
    const requested = await fetch(base + '/api/pdf', json(data.quotes[0]));
    assert.ok([200, 202].includes(requested.status), `pdf request ${requested.status}`);
    let result = await requested.json();
    if (requested.status === 202) {
      const {claim} = await import('./jobs.ts');
      const {render} = await import('./render-service.ts');
      const job = await claim();
      assert.ok(job, 'a PDF job was queued');
      await render(job.quote, job.cache_key, job.renderer_hash, {id: job.id, token: job.token}, new AbortController().signal, job.localization, job.view || undefined);
      const state = await fetch(`${base}/api/jobs/${result.jobId ?? result.id}`);
      assert.equal(state.status, 200);
      result = await state.json();
      result = result.result ?? result;
    }
    const pdf = await fetch(base + result.url);
    assert.equal(pdf.status, 200);
    assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');

    // Account endpoints say no login is needed and create neither accounts nor sessions.
    const before = await counts();
    for (const [path, body] of [['/api/setup', {name: 'open-admin', password: 'isolated-test-password'}], ['/api/login', {name: 'open-admin', password: 'isolated-test-password'}], ['/api/members', {name: 'open-member', password: 'isolated-test-password', role: 'member'}]] as const) {
      const r = await fetch(base + path, json(body));
      assert.equal(r.headers.get('set-cookie'), null, path);
      assert.match(JSON.stringify(await r.json()), /当前不需要登录/, path);
    }
    assert.deepEqual(await counts(), before);
    assert.deepEqual(before, {members: 0, sessions: 0});

    // Cross-site writes are still refused.
    const hostile = {Origin: 'http://attacker.example'};
    assert.equal((await fetch(base + '/api/state', {method: 'PUT', headers: {'Content-Type': 'application/json', ...hostile}, body: JSON.stringify({baseRevision: 1, data})})).status, 403);
    assert.equal((await fetch(base + '/api/pdf', json(data.quotes[0], hostile))).status, 403);
    assert.equal((await fetch(base + '/api/members', json({name: 'x', password: 'isolated-test-password', role: 'member'}, hostile))).status, 403);
    assert.equal((await (await fetch(base + '/api/state')).json()).revision, 1);

    // "1" is the same as unset.
    process.env.QUOTE_OPEN_ACCESS = '1';
    assert.equal((await fetch(base + '/api/state')).status, 200);

    // "0" restores the original login exactly.
    process.env.QUOTE_OPEN_ACCESS = '0';
    assert.equal((await fetch(base + '/api/state')).status, 401);
    assert.equal((await fetch(base + '/api/pdf', json(data.quotes[0]))).status, 401);
    assert.deepEqual(await (await fetch(base + '/api/session')).json(), {configured: false, user: null});
    const setup = await fetch(base + '/api/setup', json({name: 'test-admin', password: 'isolated-test-password'}));
    assert.equal(setup.status, 200);
    const cookie = setup.headers.get('set-cookie')!.split(';')[0];
    assert.deepEqual(await counts(), {members: 1, sessions: 1});
    assert.equal((await fetch(base + '/api/state', {headers: {Cookie: cookie}})).status, 200);
    const loggedIn = await (await fetch(base + '/api/session', {headers: {Cookie: cookie}})).json();
    assert.equal(loggedIn.user.name, 'test-admin');
    assert.equal(loggedIn.openAccess, undefined);
    assert.equal((await fetch(base + '/api/state')).status, 401);
  } finally {
    delete process.env.QUOTE_OPEN_ACCESS;
    await server?.close();
    await store?.close();
    await admin.end();
    try { execFileSync(join(bin, 'pg_ctl'), ['-D', cluster, '-m', 'immediate', 'stop'], {stdio: 'ignore'}); } catch {}
    await rm(tmp, {recursive: true, force: true});
  }
});

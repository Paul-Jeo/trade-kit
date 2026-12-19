import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, readdir, symlink, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pgEnvironment, queueWarnings } from './common.mjs';

async function run(file, args = [], env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [`ops/${file}`, ...args], {
      env: { ...process.env, QUOTE_CHAT_MEDIA_ROOT: '', QUOTE_OPEN_ACCESS: '', QUOTE_SECURE_COOKIE: '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
    child.on('error', reject); child.on('exit', code => resolve({ code, stdout, stderr }));
  });
}
test('help never starts DB/app or performs a backup', async () => {
  for (const file of ['check.mjs', 'backup.mjs', 'local.mjs']) {
    const result = await run(file, ['--help'], { DATABASE_URL: 'invalid' });
    assert.equal(result.code, 0); assert.match(result.stdout, /Usage:/);
  }
});
test('DB connection options stay in environment, not logs', () => {
  const env = pgEnvironment('postgresql://reader:p%40ss@127.0.0.1:55432/trade_kit?sslmode=disable');
  assert.equal(env.PGPASSWORD, 'p@ss'); assert.equal(env.PGDATABASE, 'trade_kit'); assert.equal(env.PGSSLMODE, 'disable');
  assert.equal(env.DATABASE_URL, undefined);
  assert.throws(() => pgEnvironment('postgresql://host/db?unknown=bad'));
});
test('failed jobs, stale queue and expired lease have distinct warning codes', () => {
  assert.deepEqual(queueWarnings({ failed: 0, stale_queued: 0, expired_running: 0 }), []);
  assert.deepEqual(queueWarnings({ failed: 1, stale_queued: 2, expired_running: 3 }), ['FAILED_JOBS_PRESENT', 'QUEUE_BACKLOG', 'EXPIRED_JOB_LEASE']);
});
test('HTTP-only check uses HEAD, sends no cookies, and never connects to DB', async () => {
  let request;
  const server = createServer((req, res) => { request = req; res.writeHead(200); res.end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await run('check.mjs', ['--http-only', '--url', `http://127.0.0.1:${server.address().port}`], { DATABASE_URL: 'invalid' });
    assert.equal(result.code, 0); assert.equal(request.method, 'HEAD'); assert.equal(request.headers.cookie, undefined);
    const report = JSON.parse(result.stdout); assert.equal(report.database.skipped, true);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
test('media checks are non-destructive and HTTPS open access is a warning', async t => {
  const root = await mkdtemp(join(tmpdir(), 'trade-kit-check-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const server = createServer((req, res) => res.end());
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const check = (env, ...args) => run('check.mjs', ['--http-only', '--url', `http://127.0.0.1:${server.address().port}`, ...args], env);
  const media = join(root, 'private-media');
  await mkdir(media);
  const local = await check({ QUOTE_CHAT_MEDIA_ROOT: media });
  assert.equal(local.code, 0);
  assert.deepEqual(JSON.parse(local.stdout).accessMode, { openAccess: true, secureCookie: false });
  assert.equal(JSON.parse(local.stdout).chatMedia.writable, true);
  assert.deepEqual(await readdir(media), []);
  const missing = join(root, 'missing');
  const file = join(root, 'private-file');
  const link = join(root, 'private-link');
  await writeFile(file, 'sentinel');
  await symlink(media, link, 'junction');
  for (const invalid of [missing, file, link]) {
    const failed = await check({ QUOTE_CHAT_MEDIA_ROOT: media }, '--chat-media-root', invalid);
    assert.equal(failed.code, 1);
    assert.equal(JSON.parse(failed.stdout).chatMedia.error, 'CHAT_MEDIA_UNAVAILABLE');
    assert.ok(!(failed.stdout + failed.stderr).includes(root));
  }
  await assert.rejects(access(missing), { code: 'ENOENT' });
  assert.equal(await readFile(file, 'utf8'), 'sentinel');
  const warning = await check({ QUOTE_OPEN_ACCESS: '1', QUOTE_SECURE_COOKIE: '1' });
  assert.equal(warning.code, 2);
  assert.deepEqual(JSON.parse(warning.stdout).warnings, ['OPEN_ACCESS_WITH_SECURE_COOKIE']);
  assert.equal((await check({ QUOTE_OPEN_ACCESS: '0', QUOTE_SECURE_COOKIE: '1' })).code, 0);
});
test('unreachable HTTP and credential-bearing origin fail without leaking secrets', async () => {
  const unavailable = await run('check.mjs', ['--http-only', '--url', 'http://127.0.0.1:1']);
  assert.equal(unavailable.code, 1); assert.equal(JSON.parse(unavailable.stdout).http.error, 'HTTP_UNAVAILABLE');
  const secret = await run('check.mjs', ['--http-only', '--url', 'http://alice:PRIVATE-PASSWORD@localhost']);
  assert.equal(secret.code, 3); assert.doesNotMatch(secret.stdout+secret.stderr, /PRIVATE-PASSWORD/);
});
test('unreachable DB returns a redacted failure without exposing the URL', async () => {
  const result = await run('check.mjs', ['--db-only'], { DATABASE_URL: 'postgresql://fake:PRIVATE-PASSWORD@127.0.0.1:1/fake', QUOTE_DATABASE_URL_FILE: '' });
  assert.equal(result.code, 1);
  assert.equal(JSON.parse(result.stdout).database.error, 'DATABASE_CHECK_FAILED');
  assert.doesNotMatch(result.stdout+result.stderr, /PRIVATE-PASSWORD|postgresql:\/\//);
});
test('invalid translation limits are rejected before database access', async () => {
  for (const raw of ['', '-1', 'bad', '9007199254740992']) {
    const result = await run('check.mjs', ['--db-only'], { DATABASE_URL: 'invalid', QUOTE_GEMINI_DAILY_LIMIT: raw });
    assert.equal(result.code, 3); assert.match(result.stderr, /Invalid translation limit/);
  }
});
test('backup refuses any existing directory without touching old content', async () => {
  const root = await mkdtemp(join(tmpdir(), 'trade-kit-ops-test-'));
  try {
    await writeFile(join(root, 'sentinel'), 'old backup');
    const result = await run('backup.mjs', ['backup', '--out', root]);
    assert.equal(result.code, 1); assert.match(result.stderr, /overwrite refused/);
    assert.equal(await readFile(join(root, 'sentinel'), 'utf8'), 'old backup');
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('restore rejects source-like target names before file/DB access', async () => {
  const result = await run('backup.mjs', ['restore', '--from', '/does-not-exist', '--database', 'trade_kit'], { DATABASE_URL: 'invalid' });
  assert.equal(result.code, 1); assert.match(result.stderr, /new trade_kit_restore_/);
});
test('restore rejects tampered backup before any DB connection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'trade-kit-ops-test-'));
  try {
    const original = Buffer.from('PGDMP-original-fictitious-dump');
    await writeFile(join(root, 'manifest.json'), JSON.stringify({ format: 1, dump: 'database.dump', sha256: createHash('sha256').update(original).digest('hex') }));
    await writeFile(join(root, 'COMPLETE'), 'complete'); await writeFile(join(root, 'database.dump'), 'PGDMP-tampered');
    const result = await run('backup.mjs', ['restore', '--from', root, '--database', 'trade_kit_restore_test'], { DATABASE_URL: 'invalid' });
    assert.equal(result.code, 1); assert.match(result.stderr, /checksum or format mismatch/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('failed pg_dump retains incomplete output and suppresses subprocess secrets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'trade-kit-ops-test-'));
  try {
    const bin = join(root, 'bin'); await mkdir(bin);
    await writeFile(join(bin, 'pg_dump'), '#!/bin/sh\necho "PRIVATE-PASSWORD CUSTOMER-CONTENT" >&2\nexit 9\n', { mode: 0o700 });
    const out = join(root, 'new-backup');
    const result = await run('backup.mjs', ['backup', '--out', out], { QUOTE_PG_BIN: bin, DATABASE_URL: 'postgresql://fake:PRIVATE-PASSWORD@127.0.0.1:1/fake', QUOTE_DATABASE_URL_FILE: '' });
    assert.equal(result.code, 1); assert.doesNotMatch(result.stdout+result.stderr, /PRIVATE-PASSWORD|CUSTOMER-CONTENT/);
    await assert.rejects(access(join(out, 'COMPLETE')));
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('container refuses absent secret rather than falling back to development DB', async () => {
  const result = await run('container-entry.mjs', ['api'], { QUOTE_DATABASE_URL_FILE: '/does-not-exist', DATABASE_URL: 'postgresql://fake:PRIVATE-PASSWORD@localhost/fake' });
  assert.equal(result.code, 1); assert.match(result.stderr, /secret is missing/); assert.doesNotMatch(result.stderr, /PRIVATE-PASSWORD/);
});
test('container rejects wrong worker mode and missing Gemini file without exposing credentials', async () => {
  const mode = await run('container-entry.mjs', ['translation']);
  assert.equal(mode.code, 3);
  const root = await mkdtemp(join(tmpdir(), 'trade-kit-entry-test-'));
  try {
    const secret = join(root, 'db'); await writeFile(secret, 'postgresql://fake:PRIVATE-PASSWORD@localhost/fake');
    const result = await run('container-entry.mjs', ['translation-worker'], { QUOTE_DATABASE_URL_FILE: secret, GEMINI_API_KEY_FILE: '/does-not-exist', GEMINI_API_KEY: 'PRIVATE-GEMINI-KEY' });
    assert.equal(result.code, 1); assert.match(result.stderr, /Gemini secret is missing/);
    assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE-PASSWORD|PRIVATE-GEMINI-KEY/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('translation entry selects translation script, reads key file, and applies private umask without requiring renderer fonts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'trade-kit-entry-test-'));
  try {
    await mkdir(join(root, 'server'));
    const db = join(root, 'db'), key = join(root, 'key');
    await writeFile(db, 'postgresql://fake:PRIVATE-PASSWORD@localhost/fake'); await writeFile(key, 'PRIVATE-GEMINI-KEY\n');
    await writeFile(join(root, 'server/translation-worker.ts'), 'console.log(JSON.stringify({script:"translation-worker", keyLoaded:process.env.GEMINI_API_KEY==="PRIVATE-GEMINI-KEY",privateUmask:process.umask()===0o077}));');
    const entry = join(process.cwd(), 'ops/container-entry.mjs');
    const result = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [entry, 'translation-worker'], { cwd: root, env: { ...process.env, QUOTE_DATABASE_URL_FILE: db, GEMINI_API_KEY_FILE: key }, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = ''; child.stdout.on('data', v => stdout += v); child.stderr.on('data', v => stderr += v);
      child.on('error', reject); child.on('exit', code => resolve({ code, stdout, stderr }));
    });
    assert.equal(result.code, 0); assert.deepEqual(JSON.parse(result.stdout), { script: 'translation-worker', keyLoaded: true, privateUmask: true });
    assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE-PASSWORD|PRIVATE-GEMINI-KEY/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

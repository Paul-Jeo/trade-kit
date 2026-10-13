// Successful recovery drill against an isolated temporary cluster; never the configured business DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, readFile, writeFile, access, rm } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import pg from 'pg';

const pgBin = process.env.QUOTE_OPS_TEST_PG_BIN || '/opt/homebrew/opt/postgresql@17/bin';
function execute(command, args, env = {}, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', value => { stdout += value; }); child.stderr.on('data', value => { stderr += value; });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr }); });
  });
}
async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

test('ops script backs up synthetic data, restores only a new DB, and preserves bytes/source', { timeout: 90000 }, async () => {
  const id = randomUUID().replaceAll('-', '').slice(0, 12);
  const root = await mkdtemp(join(tmpdir(), 'trade-kit-ops-isolated-'));
  const cluster = join(root, 'cluster'); const socket = join(root, 'socket'); await mkdir(socket);
  const port = await freePort();
  const sourceName = `trade_kit_ops_source_${id}`;
  const targetName = `trade_kit_restore_ops_${id}`;
  const workspace = `ops-synthetic-${id}`;
  const uri = name => `postgresql://${encodeURIComponent(userInfo().username)}@127.0.0.1:${port}/${name}`;
  const report = { checkedAt: new Date().toISOString(), script: 'ops/backup.mjs', sourceDatabase: sourceName, targetDatabase: targetName, syntheticWorkspace: workspace, temporaryPort: port, businessDatabaseAccessed: false, applicationAdminCreated: false, passed: false, clusterStopped: false, temporaryFilesRemoved: false };
  let started = false; let source; let target; let admin;
  try {
    const init = await execute(join(pgBin, 'initdb'), ['-D', cluster, '--auth=trust', '--no-locale', '--encoding=UTF8']);
    assert.equal(init.code, 0, 'isolated initdb failed');
    const start = await execute(join(pgBin, 'pg_ctl'), ['-D', cluster, '-l', join(root, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port} -k ${socket}`, '-w', 'start']);
    assert.equal(start.code, 0, 'isolated pg_ctl failed'); started = true;
    admin = new pg.Client({ connectionString: uri('postgres') }); await admin.connect();
    await admin.query(`CREATE DATABASE "${sourceName}"`); await admin.end(); admin = undefined;
    source = new pg.Client({ connectionString: uri(sourceName) }); await source.connect();
    await source.query(await readFile('server/migrations.sql', 'utf8'));
    await source.query('CREATE TABLE ops_recovery_probe(id integer PRIMARY KEY, label text NOT NULL, payload bytea NOT NULL)');
    const payload = Buffer.from([0, 255, 17, 128, 42, 10, 13, 0]);
    const other = Buffer.from('Synthetic Unicode probe：报价字段。', 'utf8');
    await source.query('INSERT INTO ops_recovery_probe VALUES($1,$2,$3),($4,$5,$6)', [1, 'synthetic-only-A', payload, 2, 'synthetic-only-B', other]);
    await source.query('INSERT INTO workspace_state VALUES($1,1,$2)', [workspace, { fixture: 'ops-only-synthetic', quotes: [] }]);
    const before = (await source.query('SELECT * FROM ops_recovery_probe ORDER BY id')).rows;
    const env = { DATABASE_URL: uri(sourceName), QUOTE_DATABASE_URL_FILE: '', QUOTE_PG_BIN: pgBin, QUOTE_WORKSPACE_ID: workspace };
    const out = join(root, 'new-backup');
    const legacy = join(root, 'synthetic-legacy'); await mkdir(legacy);
    await writeFile(join(legacy, 'fixture.bin'), other);
    const backup = await execute(process.execPath, ['ops/backup.mjs', 'backup', '--out', out, '--legacy-root', legacy], env);
    assert.equal(backup.code, 0, 'actual ops backup failed'); assert.equal(JSON.parse(backup.stdout).backupComplete, true);
    await access(join(out, 'COMPLETE'));
    const manifest = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8'));
    assert.equal(sha256(await readFile(join(out, 'database.dump'))), manifest.sha256);
    assert.deepEqual(await readFile(join(out, 'legacy-pdf', 'fixture.bin')), other);
    assert.deepEqual(await readFile(join(legacy, 'fixture.bin')), other);
    report.backup = { exitCode: backup.code, completeMarker: true, checksumVerified: true, syntheticLegacyBytesCopied: true, receipt: JSON.parse(backup.stdout) };
    const restore = await execute(process.execPath, ['ops/backup.mjs', 'restore', '--from', out, '--database', targetName], env);
    assert.equal(restore.code, 0, 'actual ops restore failed'); assert.equal(JSON.parse(restore.stdout).restored, true);
    target = new pg.Client({ connectionString: uri(targetName) }); await target.connect();
    const restored = (await target.query('SELECT * FROM ops_recovery_probe ORDER BY id')).rows;
    assert.deepEqual(restored, before, 'rows and binary payload changed');
    assert.deepEqual((await source.query('SELECT * FROM ops_recovery_probe ORDER BY id')).rows, before, 'source changed');
    assert.deepEqual((await target.query('SELECT revision,data FROM workspace_state WHERE workspace_id=$1', [workspace])).rows, (await source.query('SELECT revision,data FROM workspace_state WHERE workspace_id=$1', [workspace])).rows);
    const counts = (await source.query("SELECT count(*)::integer AS count FROM information_schema.tables WHERE table_schema='public'")).rows[0].count;
    const restoredCounts = (await target.query("SELECT count(*)::integer AS count FROM information_schema.tables WHERE table_schema='public'")).rows[0].count;
    assert.equal(restoredCounts, counts);
    const repeat = await execute(process.execPath, ['ops/backup.mjs', 'restore', '--from', out, '--database', targetName], env);
    assert.equal(repeat.code, 1); assert.match(repeat.stderr, /target database already exists/);
    assert.deepEqual((await target.query('SELECT * FROM ops_recovery_probe ORDER BY id')).rows, before, 'repeat restore modified target');
    report.restore = { exitCode: restore.code, receipt: JSON.parse(restore.stdout), probeRows: restored.length, binarySha256: restored.map(row => sha256(row.payload)), workspaceSnapshotEqual: true, sourceUnchanged: true, publicTableCount: counts, existingTargetRefused: true };
    // Real read-only monitoring against the synthetic workspace, including SQL warning branches.
    const quoteId = 'ops-synthetic-quote';
    await target.query('INSERT INTO quote_revisions(workspace_id,quote_id,revision,content_hash,data) VALUES($1,$2,1,$3,$4)', [workspace, quoteId, sha256(other), { fixture: 'synthetic-only' }]);
    await target.query("INSERT INTO pdf_jobs(id,workspace_id,cache_key,quote_id,revision,quote,renderer_hash,status,created_at) VALUES($1,$2,'ops-test-key',$3,1,$4,'synthetic-fingerprint','queued',now()-interval '10 minutes')", [randomUUID(), workspace, quoteId, { fixture: 'synthetic-only' }]);
    const check = await execute(process.execPath, ['ops/check.mjs', '--db-only'], { ...env, DATABASE_URL: uri(targetName) });
    assert.equal(check.code, 2); const result = JSON.parse(check.stdout); assert.equal(result.database.readOnlyTransaction, true); assert.deepEqual(result.warnings, ['QUEUE_BACKLOG']);
    report.readOnlyBacklogCheck = { exitCode: check.code, readOnlyTransaction: true, queued: result.database.jobs.queued, warnings: result.warnings };
    report.passed = true;
  } finally {
    await source?.end().catch(() => {}); await target?.end().catch(() => {}); await admin?.end().catch(() => {});
    if (started) {
      const stop = await execute(join(pgBin, 'pg_ctl'), ['-D', cluster, '-m', 'fast', '-w', 'stop']);
      report.clusterStopped = stop.code === 0;
    }
    if (!started || report.clusterStopped) { await rm(root, { recursive: true, force: true }); report.temporaryFilesRemoved = true; }
    report.passed &&= report.clusterStopped && report.temporaryFilesRemoved;
    await writeFile('ops/backup-restore-acceptance.json', JSON.stringify(report, null, 2));
  }
  assert.equal(report.passed, true, 'isolated cluster cleanup failed');
});

// Scheduled backup drill (ops/deploy/backup.sh) against an isolated temporary cluster and temporary folders.
import {pgBin as defaultPgBin} from '../tests/runtime.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

const pgBin = process.env.QUOTE_OPS_TEST_PG_BIN || defaultPgBin;
function execute(command, args, env = {}, timeout = 60000) {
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
const daysAgo = days => `scheduled-${new Date(Date.now() - days * 86400000).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}`;
async function fakeBackup(dir, name, complete = true) {
  await mkdir(join(dir, name));
  await writeFile(join(dir, name, 'database.dump'), 'synthetic');
  if (complete) await writeFile(join(dir, name, 'COMPLETE'), 'synthetic\n');
}
async function configure(root, file, values) {
  const path = join(root, file);
  await writeFile(path, Object.entries(values).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n');
  return path;
}

test('scheduled backup writes a dated restorable backup, keeps the newest 3, deletes only its own expired backups, and fails loudly', { timeout: 120000 }, async () => {
  const id = randomUUID().replaceAll('-', '').slice(0, 12);
  const root = await mkdtemp(join(tmpdir(), 'tk-daily-'));
  const cluster = join(root, 'cluster'); const socket = join(root, 'socket'); await mkdir(socket);
  const port = await freePort();
  const sourceName = `trade_kit_ops_source_${id}`;
  const targetName = `trade_kit_restore_daily_${id}`;
  const uri = name => `postgresql://${encodeURIComponent(userInfo().username)}@127.0.0.1:${port}/${name}`;
  let started = false; let source; let target; let admin;
  try {
    assert.equal((await execute(join(pgBin, 'initdb'), ['-D', cluster, '--auth=trust', '--no-locale', '--encoding=UTF8'])).code, 0, 'isolated initdb failed');
    const start = await execute(join(pgBin, 'pg_ctl'), ['-D', cluster, '-l', join(root, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port} -k ${socket}`, '-w', 'start']);
    assert.equal(start.code, 0, 'isolated pg_ctl failed'); started = true;
    admin = new pg.Client({ connectionString: uri('postgres') }); await admin.connect();
    await admin.query(`CREATE DATABASE "${sourceName}"`); await admin.end(); admin = undefined;
    source = new pg.Client({ connectionString: uri(sourceName) }); await source.connect();
    await source.query(await readFile('server/migrations.sql', 'utf8'));
    await source.query('CREATE TABLE ops_daily_probe(id integer PRIMARY KEY, label text NOT NULL, payload bytea NOT NULL)');
    await source.query('INSERT INTO ops_daily_probe VALUES(1,$1,$2),(2,$3,$4)', ['synthetic-daily-A', Buffer.from([0, 255, 7]), '合成定时备份', Buffer.from('报价', 'utf8')]);
    const before = (await source.query('SELECT * FROM ops_daily_probe ORDER BY id')).rows;

    const dir = join(root, 'daily');
    await mkdir(dir);
    const old = { d16: daysAgo(16), d20: daysAgo(20), d30: daysAgo(30), d40: daysAgo(40) };
    for (const name of Object.values(old)) await fakeBackup(dir, name);
    const recent = daysAgo(2); await fakeBackup(dir, recent);
    const oldIncomplete = daysAgo(25); await fakeBackup(dir, oldIncomplete, false);
    // Not produced by the scheduled job: must survive even inside the backup folder.
    await writeFile(join(dir, 'pre-deploy-20200101T000000Z-abc.dump'), 'synthetic');
    await mkdir(join(dir, 'scheduled-notes'));
    await mkdir(join(dir, 'scheduled-20200101T000000Z-manual'));

    const command = `${process.execPath} ops/backup.mjs backup --out`;
    const env = { DATABASE_URL: uri(sourceName), QUOTE_DATABASE_URL_FILE: '', QUOTE_PG_BIN: pgBin };
    const okConfig = await configure(root, 'ok.env', { BACKUP_DIR: dir, KEEP_DAYS: 14, KEEP_MIN: 3, BACKUP_LOCK: '', BACKUP_COMMAND: command });
    const run = await execute('bash', ['ops/deploy/backup.sh'], { ...env, TRADE_KIT_BACKUP_CONFIG: okConfig });
    assert.equal(run.code, 0, `scheduled backup failed: ${run.stderr}`);

    const left = (await readdir(dir)).sort();
    const fresh = left.filter(name => /^scheduled-\d{8}T\d{6}Z$/.test(name) && ![recent, old.d16].includes(name));
    assert.equal(fresh.length, 1, 'expected exactly one new dated backup');
    assert.match(fresh[0], new RegExp(`^scheduled-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}T`));
    assert.deepEqual(left, [fresh[0], recent, old.d16, 'backup.log', 'pre-deploy-20200101T000000Z-abc.dump', 'scheduled-20200101T000000Z-manual', 'scheduled-notes'].sort());
    const log = await readFile(join(dir, 'backup.log'), 'utf8');
    for (const name of [old.d20, old.d30, old.d40, oldIncomplete]) assert.match(log, new RegExp(`Old backup deleted: ${name}`));
    assert.match(log, /Backup complete/);
    assert.doesNotMatch(run.stdout + run.stderr + log, /postgresql:\/\//);

    const restore = await execute(process.execPath, ['ops/backup.mjs', 'restore', '--from', join(dir, fresh[0]), '--database', targetName], env);
    assert.equal(restore.code, 0, 'restore of the scheduled backup failed');
    target = new pg.Client({ connectionString: uri(targetName) }); await target.connect();
    assert.deepEqual((await target.query('SELECT * FROM ops_daily_probe ORDER BY id')).rows, before, 'restored rows differ');
    assert.deepEqual((await source.query('SELECT * FROM ops_daily_probe ORDER BY id')).rows, before, 'source changed');

    // Only old backups: retention still keeps the newest 3 complete ones (the new one plus two old).
    const lonely = join(root, 'lonely'); await mkdir(lonely);
    const aged = [daysAgo(20), daysAgo(30), daysAgo(40), daysAgo(50)];
    for (const name of aged) await fakeBackup(lonely, name);
    const lonelyConfig = await configure(root, 'lonely.env', { BACKUP_DIR: lonely, KEEP_DAYS: 14, KEEP_MIN: 3, BACKUP_LOCK: '', BACKUP_COMMAND: command });
    await new Promise(resolve => setTimeout(resolve, 1100)); // dated names have one-second resolution
    const second = await execute('bash', ['ops/deploy/backup.sh'], { ...env, TRADE_KIT_BACKUP_CONFIG: lonelyConfig });
    assert.equal(second.code, 0, `second scheduled backup failed: ${second.stderr}`);
    const kept = (await readdir(lonely)).filter(name => name.startsWith('scheduled-')).sort().reverse();
    assert.equal(kept.length, 3);
    assert.deepEqual(kept.slice(1), aged.slice(0, 2));

    // Failure: database unreachable. Exit code is non-zero, the log says FAILED, and nothing old is deleted.
    const broken = join(root, 'broken'); await mkdir(broken);
    for (const name of aged) await fakeBackup(broken, name);
    const brokenConfig = await configure(root, 'broken.env', { BACKUP_DIR: broken, KEEP_DAYS: 14, KEEP_MIN: 3, BACKUP_LOCK: '', BACKUP_COMMAND: command });
    const failed = await execute('bash', ['ops/deploy/backup.sh'], { ...env, DATABASE_URL: `postgresql://synthetic:secret-password@127.0.0.1:${await freePort()}/missing`, TRADE_KIT_BACKUP_CONFIG: brokenConfig });
    assert.notEqual(failed.code, 0, 'failed backup must exit non-zero');
    assert.match(failed.stderr, /Trade Kit scheduled backup FAILED/);
    const brokenLog = await readFile(join(broken, 'backup.log'), 'utf8');
    assert.match(brokenLog, /FAILED: backup command exited 1/);
    assert.doesNotMatch(failed.stdout + failed.stderr + brokenLog, /secret-password/);
    for (const name of aged) assert.ok((await readdir(broken)).includes(name), `old backup ${name} deleted after a failure`);

    // Invalid settings are refused before anything runs.
    const badConfig = await configure(root, 'bad.env', { BACKUP_DIR: broken, KEEP_MIN: 0, BACKUP_LOCK: '', BACKUP_COMMAND: command });
    const bad = await execute('bash', ['ops/deploy/backup.sh'], { ...env, TRADE_KIT_BACKUP_CONFIG: badConfig });
    assert.equal(bad.code, 3); assert.match(bad.stderr, /KEEP_MIN/);
  } finally {
    await source?.end().catch(() => {}); await target?.end().catch(() => {}); await admin?.end().catch(() => {});
    if (started) await execute(join(pgBin, 'pg_ctl'), ['-D', cluster, '-m', 'fast', '-w', 'stop']);
    await rm(root, { recursive: true, force: true });
  }
});

test('scheduled backup units and installer files stay consistent', async () => {
  const service = await readFile('ops/deploy/trade-kit-backup.service', 'utf8');
  const timer = await readFile('ops/deploy/trade-kit-backup.timer', 'utf8');
  const script = await readFile('ops/deploy/backup.sh', 'utf8');
  assert.match(service, /ExecStart=\/usr\/local\/sbin\/trade-kit-backup/);
  assert.match(timer, /OnCalendar=\*-\*-\* \d\d:\d\d:00/); assert.match(timer, /Persistent=true/);
  assert.doesNotMatch(script, /down\s+-v|dropdb|DROP\s|volume\s+rm|pre-deploy-\*/i);
  assert.match(script, /\/run\/lock\/trade-kit-update\.lock/);
});

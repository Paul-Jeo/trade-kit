#!/usr/bin/env node
import { constants, createReadStream } from 'node:fs';
import { access, cp, lstat, mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { databaseUrl, options, pgCommand, pgEnvironment } from './common.mjs';

const usage = `Usage:
 node --env-file-if-exists=.env ops/backup.mjs backup --out /new/private/directory [--legacy-root output/pdf/generated]
 node --env-file-if-exists=.env ops/backup.mjs restore --from /backup/directory --database trade_kit_restore_UNIQUE
Environment: DATABASE_URL (or QUOTE_DATABASE_URL_FILE), QUOTE_PG_BIN, QUOTE_RESTORE_ROLE (optional).
Backup refuses an existing output directory. Restore refuses an existing target database.
Restore verifies the dump checksum and restores only into a NEW trade_kit_restore_* database.
No --clean, DROP, source replacement, or automatic application connection switch.
Do not restore untrusted dumps. An interrupted restore may leave an empty new database for manual inspection.
Logs never include DB URLs, passwords, customer text, or subprocess stderr.`;

async function checksum(file) {
  const hash = createHash('sha256');
  for await (const part of createReadStream(file)) hash.update(part);
  return hash.digest('hex');
}
async function privateLegacyCopy(root, destination) {
  const stat = await lstat(root);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('legacy source must be a real directory');
  await cp(root, destination, { recursive: true, errorOnExist: true, force: false, dereference: false });
}
async function backup(args) {
  if (!args['--out'] || args['--from'] || args['--database']) throw new Error('backup requires --out only');
  const out = resolve(args['--out']);
  // Exclusive directory creation is the overwrite guard, including concurrent attempts.
  await mkdir(out, { mode: 0o700 });
  const dump = join(out, 'database.dump');
  try {
    const env = pgEnvironment();
    await pgCommand('pg_dump', ['--format=custom', '--no-owner', '--no-acl', '--file', dump], env);
    if (args['--legacy-root']) await privateLegacyCopy(resolve(args['--legacy-root']), join(out, 'legacy-pdf'));
    const manifest = { format: 1, createdAt: new Date().toISOString(), dump: 'database.dump', sha256: await checksum(dump), legacyFilesIncluded: Boolean(args['--legacy-root']) };
    await writeFile(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 });
    await writeFile(join(out, 'COMPLETE'), 'Backup command completed; restore drill still required.\n', { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ backupComplete: true, legacyFilesIncluded: manifest.legacyFilesIncluded, restoreDrillPerformed: false }));
  } catch (error) {
    // Retain incomplete output for diagnosis. Without COMPLETE, restore will reject it.
    throw new Error('backup failed; incomplete output retained, existing backups untouched', { cause: error });
  }
}
async function restore(args) {
  const name = args['--database'];
  if (!args['--from'] || args['--out'] || args['--legacy-root'] || !/^trade_kit_restore_[a-z0-9_]{1,45}$/.test(name || '')) throw new Error('restore requires --from and a new trade_kit_restore_* database');
  const folder = resolve(args['--from']);
  await access(join(folder, 'COMPLETE'), constants.R_OK);
  const manifest = JSON.parse(await readFile(join(folder, 'manifest.json'), 'utf8'));
  if (manifest.format !== 1 || manifest.dump !== 'database.dump' || !/^[a-f0-9]{64}$/.test(manifest.sha256 || '')) throw new Error('invalid backup manifest');
  const dump = join(folder, 'database.dump');
  const handle = await open(dump, 'r');
  let header;
  try { header = Buffer.alloc(5); await handle.read(header, 0, 5, 0); } finally { await handle.close(); }
  if (header.toString() !== 'PGDMP' || await checksum(dump) !== manifest.sha256) throw new Error('backup checksum or format mismatch');
  const env = pgEnvironment();
  if (env.PGDATABASE === name) throw new Error('restore target must differ from configured database');
  const role = process.env.QUOTE_RESTORE_ROLE;
  if (role && !/^[a-z_][a-z0-9_]{0,62}$/.test(role)) throw new Error('invalid restore owner role');
  await pgCommand('pg_restore', ['--list', dump], env);
  const source = new URL(databaseUrl()); source.pathname = '/postgres';
  const client = new pg.Client({ connectionString: source.toString(), connectionTimeoutMillis: 5000 });
  client.on('error', () => {});
  try {
    await client.connect();
    await client.query('BEGIN READ ONLY');
    await client.query("SET LOCAL statement_timeout = '5000ms'");
    const existing = await client.query('SELECT 1 FROM pg_database WHERE datname=$1', [name]);
    await client.query('ROLLBACK');
    if (existing.rowCount) throw new Error('target database already exists');
  } finally { await client.end().catch(() => {}); }
  // createdb also refuses a concurrently-created target. Never use pg_restore --create or --clean.
  await pgCommand('createdb', ['--maintenance-db=postgres', ...(role ? [`--owner=${role}`] : []), '--', name], { ...env, PGDATABASE: 'postgres' });
  await pgCommand('pg_restore', ['--exit-on-error', '--single-transaction', '--no-owner', '--no-acl', ...(role ? [`--role=${role}`] : []), '--dbname', name, dump], { ...env, PGDATABASE: name });
  console.log(JSON.stringify({ restored: true, targetDatabase: name, sourceUntouched: true, applicationConnectionChanged: false, legacyFilesRestored: false, acceptanceStillRequired: true }));
}
async function main() {
  const action = process.argv[2];
  if (action === '--help' || !action) { console.log(usage); return 0; }
  if (!['backup', 'restore'].includes(action)) { console.error('Unknown action. Use --help.'); return 3; }
  try {
    const args = options(process.argv.slice(3), ['--out', '--from', '--database', '--legacy-root', '--help']);
    if (args['--help']) { console.log(usage); return 0; }
    if (action === 'backup') await backup(args); else await restore(args);
    return 0;
  } catch (error) {
    // Only known operation errors are shown. PG/database errors can embed a connection string.
    const known = ['backup requires --out only', 'restore requires --from and a new trade_kit_restore_* database', 'backup checksum or format mismatch', 'invalid backup manifest', 'restore target must differ from configured database', 'target database already exists', 'backup failed; incomplete output retained, existing backups untouched'];
    const message = error.code === 'EEXIST' ? 'output already exists; overwrite refused' : known.includes(error.message) ? error.message : 'operation failed; check prerequisites or incomplete backup locally';
    console.error(message); return 1;
  }
}
process.exitCode = await main();

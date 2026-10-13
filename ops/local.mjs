#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { databaseUrl, defaultDatabase, pgEnvironment } from './common.mjs';

if (process.argv.includes('--help')) {
  console.log('Usage: node --env-file-if-exists=.env ops/local.mjs\nStarts the project local PostgreSQL when using the default local DB, then npm run dev (API + worker).\nAn explicitly configured external DB is never started or replaced. Ctrl+C stops dev processes, keeps the DB.');
  process.exit(0);
}
if (process.argv.length > 2) { console.error('Unknown option. Use --help.'); process.exit(3); }
process.chdir(fileURLToPath(new URL('../', import.meta.url)));
if (Number(process.versions.node.split('.')[0]) < 24) { console.error('Node.js 24 or newer is required.'); process.exit(1); }
if (!existsSync('node_modules/vite/package.json')) { console.error('Run npm ci in the project directory first.'); process.exit(1); }
let configured;
try {
  process.env.DATABASE_URL = databaseUrl();
  pgEnvironment(process.env.DATABASE_URL);
  configured = new URL(process.env.DATABASE_URL);
} catch { console.error('Invalid database configuration.'); process.exit(1); }
const local = new URL(defaultDatabase);
const startsLocalDb = ['localhost', '127.0.0.1'].includes(configured.hostname) && configured.port === local.port && configured.pathname === local.pathname;
if (startsLocalDb) {
  const code = await new Promise(resolve => {
    const child = spawn('npm', ['run', 'db:start'], { stdio: 'inherit' });
    child.once('error', () => resolve(1)); child.once('exit', code => resolve(code ?? 1));
  });
  if (code) process.exit(code);
} else console.log('Using configured DB; local PostgreSQL start skipped.');
const grouped = process.platform !== 'win32';
const child = spawn('npm', ['run', 'dev'], { stdio: 'inherit', detached: grouped });
function stop(signal) {
  try { if (grouped && child.pid) process.kill(-child.pid, signal); else child.kill(signal); } catch {}
}
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop('SIGTERM'));
child.once('error', () => { console.error('Could not start npm run dev.'); process.exitCode = 1; });
child.once('exit', (code, signal) => { process.exitCode = signal ? 0 : code || 0; });

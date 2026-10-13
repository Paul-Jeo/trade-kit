import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';

export const defaultDatabase = 'postgresql://localhost:55432/trade_kit';
export function databaseUrl() {
  return process.env.QUOTE_DATABASE_URL_FILE
    ? readFileSync(process.env.QUOTE_DATABASE_URL_FILE, 'utf8').trim()
    : process.env.DATABASE_URL || defaultDatabase;
}
export function pgEnvironment(value = databaseUrl()) {
  const url = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.pathname.slice(1)) throw new Error('invalid database configuration');
  const env = { ...process.env, PGHOST: url.hostname.replace(/^\[|\]$/g, ''), PGPORT: url.port || '5432', PGDATABASE: decodeURIComponent(url.pathname.slice(1)), PGCONNECT_TIMEOUT: '5' };
  delete env.DATABASE_URL;
  if (url.username) env.PGUSER = decodeURIComponent(url.username);
  if (url.password) env.PGPASSWORD = decodeURIComponent(url.password);
  const allowed = { sslmode: 'PGSSLMODE', sslrootcert: 'PGSSLROOTCERT', sslcert: 'PGSSLCERT', sslkey: 'PGSSLKEY', application_name: 'PGAPPNAME' };
  for (const [key, value] of url.searchParams) {
    if (!allowed[key]) throw new Error('unsupported database URL option');
    env[allowed[key]] = value;
  }
  return env;
}
export function pgBinary(name) {
  return process.env.QUOTE_PG_BIN ? join(process.env.QUOTE_PG_BIN, name) : name;
}
// Raw subprocess stderr may contain credentials or business data. Keep it out of operation logs.
export function pgCommand(name, args, env, timeout = 300000) {
  return new Promise((resolve, reject) => {
    const child = spawn(pgBinary(name), args, { env, stdio: ['ignore', 'ignore', 'ignore'] });
    const timer = setTimeout(() => child.kill('SIGTERM'), timeout);
    const hardStop = setTimeout(() => child.kill('SIGKILL'), timeout + 5000);
    child.once('error', () => { clearTimeout(timer); clearTimeout(hardStop); reject(new Error(`${name} could not start`)); });
    child.once('exit', (code, signal) => {
      clearTimeout(timer); clearTimeout(hardStop);
      if (code === 0) resolve();
      else reject(new Error(`${name} failed (${signal || code})`));
    });
  });
}
export function options(argv, allowed) {
  const result = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (!allowed.includes(key) || result[key] !== undefined) throw new Error('unknown or repeated option');
    if (key === '--help' || key.endsWith('-only')) result[key] = true;
    else {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error('option requires a value');
      result[key] = value;
    }
  }
  return result;
}
export function queueWarnings(jobs) {
  return [jobs.failed ? 'FAILED_JOBS_PRESENT' : null, jobs.stale_queued ? 'QUEUE_BACKLOG' : null, jobs.expired_running ? 'EXPIRED_JOB_LEASE' : null].filter(Boolean);
}

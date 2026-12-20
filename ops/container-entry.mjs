import { readFileSync, accessSync, constants } from 'node:fs';
import { spawn } from 'node:child_process';
import { pgEnvironment } from './common.mjs';

process.umask(0o077);
const action = process.argv[2] || 'api';
const entry = { api: 'api', worker: 'worker', 'translation-worker': 'translation-worker' };
if (!Object.hasOwn(entry, action) || process.argv.length > 3) { console.error('Container mode must be api, worker or translation-worker.'); process.exit(3); }
try {
  if (!process.env.QUOTE_DATABASE_URL_FILE) throw new Error();
  process.env.DATABASE_URL = readFileSync(process.env.QUOTE_DATABASE_URL_FILE, 'utf8').trim();
  pgEnvironment(process.env.DATABASE_URL);
} catch { console.error('Database secret is missing or invalid.'); process.exit(1); }
if (process.env.GEMINI_API_KEY_FILE) {
  try {
    process.env.GEMINI_API_KEY = readFileSync(process.env.GEMINI_API_KEY_FILE, 'utf8').trim();
    if (!process.env.GEMINI_API_KEY) throw new Error();
  } catch { console.error('Gemini secret is missing or empty.'); process.exit(1); }
}
if (action === 'api' || action === 'translation-worker') {
  process.env.QUOTE_TRANSLATION_API_CONFIG ||= '/app/config/translation-api-config.json';
  process.env.QUOTE_GEMINI_CONFIG ||= '/app/config/gemini-config.json';
}
for (const key of action === 'translation-worker' ? [] : ['ZH', 'ZH_BOLD', 'LATIN', 'LATIN_BOLD']) {
  try { if (!process.env[`QUOTE_FONT_${key}`]) throw new Error(); accessSync(process.env[`QUOTE_FONT_${key}`], constants.R_OK); }
  catch { console.error(`Required renderer font unavailable: QUOTE_FONT_${key}`); process.exit(1); }
}
if (action === 'api') {
  try { accessSync('dist/index.html', constants.R_OK); }
  catch { console.error('Built frontend is missing.'); process.exit(1); }
}
const child = spawn(process.execPath, ['--experimental-strip-types', `server/${entry[action]}.ts`], { stdio: 'inherit', env: process.env });
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
child.once('error', () => { console.error('Application process could not start.'); process.exitCode = 1; });
child.once('exit', (code, signal) => { process.exitCode = signal ? 0 : code || 0; });

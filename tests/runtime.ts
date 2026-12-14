import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {pathToFileURL} from 'node:url';

const tools = join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies');
export const pgBin = process.env.QUOTE_PG_BIN || '/opt/homebrew/opt/postgresql@17/bin';

// API tests need a loopback server. Watching the whole checkout can stall HTTP requests on Windows.
export const apiTestConfig = {
  configFile: false,
  logLevel: 'error',
  server: {host: '127.0.0.1', port: 0, watch: null, hmr: false},
  optimizeDeps: {noDiscovery: true},
} as const;

export async function launchBrowser() {
  const bundled = join(tools, 'node/node_modules/playwright/index.mjs');
  const path = process.env.PERSISTENCE_PLAYWRIGHT || (existsSync(bundled) ? bundled : 'playwright');
  const {chromium} = await import(isAbsolute(path) ? pathToFileURL(path).href : path);
  const executablePath = process.env.QUOTE_CHROME;
  return chromium.launch(executablePath ? {executablePath} : {channel: 'chrome'});
}

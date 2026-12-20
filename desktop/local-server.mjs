import {execFile, spawn} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync, openSync, closeSync} from 'node:fs';
import {createServer} from 'node:net';
import {delimiter, isAbsolute, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import pgLib from 'pg';

const exec = promisify(execFile);
const loopback = '127.0.0.1';
const developmentRoot = existsSync(join(import.meta.dirname, 'build.mjs')) ? import.meta.dirname : resolve(import.meta.dirname, '../..');
const developmentRuntime = join(developmentRoot, 'staged',
  (process.platform === 'darwin' ? 'mac' : 'win') + '-' + process.arch);
const bundledResources = existsSync(join(developmentRuntime, 'runtime')) ? developmentRuntime : process.resourcesPath;
const program = (name, platform) => name + (platform === 'win32' ? '.exe' : '');

export function findPgBin(env = process.env, resources = bundledResources, platform = process.platform) {
  const paths = [resources && join(resources, 'runtime', 'postgres', 'bin'), env.VELA_PG_BIN, env.QUOTE_PG_BIN];
  if (platform === 'win32') {
    for (const version of ['17', '16', '18']) paths.push(join(env.ProgramFiles || 'C:\\Program Files', 'PostgreSQL', version, 'bin'));
  } else if (platform === 'darwin') {
    paths.push('/opt/homebrew/opt/postgresql@17/bin', '/usr/local/opt/postgresql@17/bin',
      '/Applications/Postgres.app/Contents/Versions/latest/bin');
  }
  paths.push(...(env.PATH || '').split(delimiter).map(dir => dir.replace(/^"|"$/g, '')));
  return paths.find(dir => dir && isAbsolute(dir) && ['postgres', 'pg_ctl', 'initdb']
    .every(tool => existsSync(join(dir, program(tool, platform)))));
}

function freePort(preferred = 0) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(preferred, loopback, () => {
      const {port} = server.address();
      server.close(() => resolve(port));
    });
  });
}

function service(entry, cwd, env, spawnChild) {
  let child, retry, stopped = false, failures = 0;
  function start() {
    const started = Date.now();
    const args = ['--import', pathToFileURL(join(import.meta.dirname, 'service-signals.mjs')).href, entry];
    child = spawnChild(process.execPath, args, {cwd, env, windowsHide: true, shell: false,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc']});
    child.on('error', error => console.error('Vela 服务进程异常', entry, error.code));
    child.once('close', () => {
      child = null;
      if (stopped) return;
      if (Date.now() - started > 60000) failures = 0;
      retry = setTimeout(start, Math.min(30000, 250 * 2 ** failures++));
    });
  }
  start();
  return async () => {
    stopped = true;
    clearTimeout(retry);
    if (!child) return;
    const current = child;
    await new Promise(resolve => {
      const timer = setTimeout(() => current.kill('SIGKILL'), 5000);
      current.once('close', () => { clearTimeout(timer); resolve(); });
      if (current.connected) current.send('stop', error => { if (error) current.kill(); });
      else current.kill();
    });
  };
}

async function ready(origin, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(origin + '/api/session', {signal: AbortSignal.timeout(1500), redirect: 'error'});
      if (response.ok && typeof (await response.json())?.configured === 'boolean') return;
    } catch { /* The API may still be preparing its schema. */ }
    await delay(150);
  }
  throw new Error('Vela 本地服务启动超时，请检查数据库和运行时后重试。');
}

export async function startLocalServer(userData, {
  env = process.env, resources = bundledResources, cwd = resolve(import.meta.dirname, '..'),
  spawnChild = spawn, timeout = 45000,
} = {}) {
  const bin = findPgBin(env, resources);
  if (!bin) throw new Error('未找到 PostgreSQL。请安装含本地运行时的 Vela，或安装 PostgreSQL 17 并设置 VELA_PG_BIN。开发版可在 desktop 运行 npm run stage:runtime。使用团队版请在 Vela/config.json 填写 serverUrl，或设置 VELA_SERVER_URL。');
  const pgdata = join(userData, 'pgdata');
  const log = join(userData, 'postgres.log');
  const pg = tool => join(bin, program(tool, process.platform));
  const config = join(userData, 'config');
  mkdirSync(config, {recursive: true, mode: 0o700});
  for (const name of ['pdf', 'chat-media']) mkdirSync(join(userData, name), {recursive: true, mode: 0o700});
  const pgEnv = {...env, PGCONNECT_TIMEOUT: '5'};
  for (const key of Object.keys(pgEnv)) if (/^PG(HOST|HOSTADDR|PORT|DATABASE|USER|PASSWORD|SERVICE|OPTIONS|SSLMODE)/i.test(key)) delete pgEnv[key];
  const options = {env: pgEnv, windowsHide: true, shell: false, timeout: 90000};
  // pg_ctl starts a daemon. Redirect all handles so it cannot keep Node's exec pipes open.
  async function controlCode(args) {
    const fd = openSync(join(userData, 'pg_ctl.log'), 'a', 0o600);
    try {
      return await new Promise((resolve, reject) => {
        const child = spawn(pg('pg_ctl'), ['-D', pgdata, ...args], {...options, stdio: ['ignore', fd, fd]});
        child.once('error', reject);
        child.once('close', code => resolve(code ?? 1));
      });
    } finally { closeSync(fd); }
  }
  async function control(args) {
    if ((await controlCode(args)) !== 0) throw new Error('PostgreSQL 操作失败，请检查 ' + log);
  }

  const services = [];
  let running = false, stopping;
  function stop() {
    return stopping ??= (async () => {
      for (const shutdown of services.reverse()) await shutdown();
      if (running) await control(['-m', 'fast', '-w', 'stop']);
    })();
  }

  try {
    if (!existsSync(join(pgdata, 'PG_VERSION'))) {
      await exec(pg('initdb'), ['-D', pgdata, '-U', 'postgres', '--encoding=UTF8', '--locale=C', '-A', 'trust'], options);
    } else if ((await controlCode(['status'])) === 0) {
      // Recover cleanly if a previous Vela desktop host crashed and left its own cluster daemon running.
      await control(['-m', 'fast', '-w', 'stop']);
    }
    const pgPort = await freePort();
    const socket = process.platform === 'win32' ? '' : " -k ''";
    await control(['-l', log, '-o', '-h ' + loopback + ' -p ' + pgPort + socket, '-w', 'start']);
    running = true;
    const admin = new pgLib.Client({
      host: loopback, port: pgPort, user: 'postgres', database: 'postgres', connectionTimeoutMillis: 5000,
    });
    await admin.connect();
    try {
      const check = await admin.query("SELECT 1 FROM pg_database WHERE datname = 'vela'");
      if (check.rows.length === 0) await admin.query('CREATE DATABASE vela');
    } finally {
      await admin.end();
    }

    // Keep the same origin (and member partitions) across restarts whenever the port is free.
    const portFile = join(config, 'api-port');
    const previous = existsSync(portFile) ? Number(readFileSync(portFile, 'utf8')) : 0;
    const port = Number.isInteger(previous) && previous >= 1024 && previous <= 65535
      ? await freePort(previous).catch(() => freePort()) : await freePort();
    const origin = 'http://' + loopback + ':' + port;
    const childEnv = {...pgEnv, VELA_STANDALONE: '1', PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8',
      ELECTRON_RUN_AS_NODE: '1', PORT: String(port),
      QUOTE_API_HOST: loopback, QUOTE_OPEN_ACCESS: '0', DATABASE_URL: 'postgresql://postgres@' + loopback + ':' + pgPort + '/vela',
      QUOTE_TRANSLATION_API_CONFIG: join(config, 'translation-api-config.json'), QUOTE_PDF_ROOT: join(userData, 'pdf'),
      CHAT_MEDIA_ROOT: join(userData, 'chat-media'), QUOTE_CHAT_MEDIA_ROOT: join(userData, 'chat-media')};
    const python = join(resources || developmentRuntime, 'runtime', 'python',
      process.platform === 'win32' ? 'python.exe' : 'bin/python3');
    if (existsSync(python)) childEnv.QUOTE_PYTHON = childEnv.VELA_BUNDLED_PYTHON = python;
    const ext = existsSync(join(cwd, 'server', 'api.mjs')) ? '.mjs' : '.ts';
    for (const name of ['api', 'worker', 'translation-worker']) {
      services.push(service(join(cwd, 'server', name + ext), cwd, childEnv, spawnChild));
    }
    await ready(origin, timeout);
    writeFileSync(portFile, String(port), {mode: 0o600});
    return {origin, stop};
  } catch (error) {
    await stop();
    throw error;
  }
}

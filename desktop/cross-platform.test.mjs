import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {test} from 'node:test';
import {botEnvironment, resolveBotCli, resolveInteractiveBotCli} from './bot-accounts.mjs';
import {cliDirectories} from './bot-cli.mjs';
import {findProviderCli} from './bot-providers.mjs';
import {botDirectory, botPath} from './boundaries.mjs';
import {BotMcpStore, discoverHostMcpRaw} from './bot-mcp.mjs';
import {LocalQueue} from './local-queue.mjs';
import {configPaths, loadConfig} from './config.mjs';
import {setupWindow, windowOptions} from './main.mjs';

function fixture(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'vela-')));
  t.after(() => rmSync(root, {recursive: true, force: true, maxRetries: 3}));
  return root;
}

function file(path, data = '') {
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(path, data, {mode: 0o755});
  return path;
}

test('Vela config uses platform directories and explicit team overrides only', t => {
  const root = fixture(t);
  const env = {APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local'), HOME: root};
  assert.equal(configPaths(env, 'win32')[0], join(env.APPDATA, 'Vela', 'config.json'));
  assert.equal(configPaths(env, 'darwin')[0], join(root, 'Library/Application Support/Vela/config.json'));
  assert.equal(configPaths(env, 'linux')[0], join(root, '.config/Vela/config.json'));
  assert.equal(configPaths({...env, XDG_CONFIG_HOME: root}, 'linux')[0], join(root, 'Vela/config.json'));
  assert.equal(loadConfig([], env).standalone, true);
  file(configPaths(env, 'win32')[1], '{"serverUrl":"https://legacy.test"}');
  assert.equal(loadConfig([], env, 'win32').tradeKitOrigin, 'https://legacy.test');
  file(configPaths(env, 'win32')[0], '{"serverUrl":"https://new.test"}');
  assert.equal(loadConfig([], env, 'win32').tradeKitOrigin, 'https://new.test');
  env.VELA_SERVER_URL = 'https://team.test';
  assert.equal(loadConfig([], env).standalone, false);
  assert.equal(loadConfig([], env).tradeKitOrigin, 'https://team.test');
  assert.equal(loadConfig(['--server-url=https://preview.test'], env).tradeKitOrigin, 'https://preview.test');
});

test('macOS native editing, Dock activation, second instance and Windows overlay', () => {
  const app = new EventEmitter(), calls = [];
  const win = {
    isDestroyed: () => false, isMinimized: () => true, restore: () => calls.push('restore'),
    show: () => calls.push('show'), focus: () => calls.push('focus'),
    setMenuBarVisibility: visible => calls.push(visible), setTitleBarOverlay: data => calls.push(data),
  };
  let menu;
  setupWindow(app, win, {buildFromTemplate: x => x, setApplicationMenu: x => { menu = x; }}, 'darwin');
  assert.equal(windowOptions('darwin').titleBarStyle, 'hiddenInset');
  assert.deepEqual(windowOptions('darwin').trafficLightPosition, {x: 14, y: 10});
  assert.deepEqual(menu[1].submenu.map(x => x.role), ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']);
  assert.equal(menu[0].submenu.at(-1).accelerator, 'Cmd+Q');
  app.emit('activate');
  app.emit('second-instance');
  assert.deepEqual(calls, ['restore', 'show', 'focus', 'restore', 'show', 'focus']);
  const theme = setupWindow(new EventEmitter(), win, undefined, 'win32');
  assert.equal(windowOptions('win32').titleBarStyle, 'hidden');
  assert.equal(calls.at(-1), false);
  theme('dark');
  assert.deepEqual(calls.at(-1), {color: '#141922', symbolColor: '#e6edf3', height: 36});
  theme('light');
  assert.deepEqual(calls.at(-1), windowOptions('win32').titleBarOverlay);
});

test('canonical roots permit redirected profile paths but reject links below them', t => {
  const root = fixture(t);
  const real = botDirectory(root, 'OneDrive');
  const alias = join(root, 'ADMINI~1');
  symlinkSync(real, alias, 'junction');
  const dir = botDirectory(alias, 'bots');
  file(join(dir, 'test.json'), '{}');
  assert.equal(readFileSync(botPath(dir, 'test.json'), 'utf8'), '{}');
  symlinkSync(root, join(dir, 'outside'), 'junction');
  symlinkSync(real, join(dir, 'inside'), 'junction');
  for (const name of ['inside', 'outside', '..', 'x:y', 'a.']) assert.throws(() => botPath(dir, name));
});

test('SQLite queue enables WAL, normal durability and a five-second lock wait', t => {
  const queue = new LocalQueue(fixture(t), 'member', 'primary', 'test');
  try {
    for (const [key, value] of Object.entries({journal_mode: 'wal', synchronous: 1, busy_timeout: 5000})) {
      assert.equal(Object.values(queue.db.prepare('PRAGMA ' + key).get())[0], value);
    }
  } finally { queue.db.close(); }
});

test('GUI PATH includes Homebrew, newest nvm, npm and certificates without provider keys', t => {
  const root = fixture(t);
  const env = {HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root, PATH: '.',
    SSL_CERT_FILE: 'file', SSL_CERT_DIR: 'certs', NODE_EXTRA_CA_CERTS: 'extra', OPENAI_API_KEY: 'private'};
  for (const v of ['v9.0.0', 'v22.1.0']) mkdirSync(join(root, '.nvm/versions/node', v, 'bin'), {recursive: true});
  const dirs = cliDirectories(root, env, 'darwin');
  for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', '.local/bin', '.volta/bin', '.npm-global/bin']) {
    assert.ok(dirs.includes(dir.startsWith('.') ? join(root, dir) : dir));
  }
  assert.match(dirs.find(d => d.includes('versions')), /v22/);
  assert.ok(!dirs.includes('.'));
  const safe = botEnvironment('home', 'tmp', env);
  for (const key of ['SSL_CERT_DIR', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS', 'APPDATA', 'LOCALAPPDATA']) assert.equal(safe[key], env[key]);
  assert.ok(!safe.OPENAI_API_KEY);
});

test('Windows resolves native x64 and arm64 Codex and all npm shims without cmd.exe', t => {
  const root = fixture(t), env = {APPDATA: root, USERPROFILE: root, PATH: root};
  const node = file(join(root, 'node.exe'));
  for (const [provider, name] of [['codex','codex'], ['claude','claude'], ['workbuddy','cbc'], ['antigravity','agy'], ['kimi','kimi']]) {
    const dir = join(root, 'node_modules', '@test', name);
    file(join(root, name + '.cmd'), 'node_modules\\@test\\' + name + '\\cli.js');
    file(join(dir, 'package.json'), JSON.stringify({bin: {[name]: 'cli.js'}}));
    const entry = file(join(dir, 'cli.js'));
    assert.deepEqual(findProviderCli(provider, root, env, 'win32'), {file: node, args: [entry]});
    file(join(dir, 'package.json'), '{"bin":"../../../evil.js"}');
    file(join(root, 'evil.js'));
    assert.equal(findProviderCli(provider, root, env, 'win32'), null);
  }
  for (const arch of ['x64', 'arm64']) {
    const bin = file(join(root, 'npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-' + arch,
      'vendor', (arch === 'x64' ? 'x86_64' : 'aarch64') + '-pc-windows-msvc/bin/codex.exe'));
    assert.equal(findProviderCli('codex', root, env, 'win32', arch).file, bin);
  }
});

test('background and interactive CLI accept a newer CLI from an isolated prefix', async t => {
  const root = fixture(t);
  const env = {HOME: root, USERPROFILE: root, PATH: root, SystemRoot: process.env.SystemRoot};
  if (process.platform === 'win32') {
    copyFileSync(process.execPath, join(root, 'node.exe'));
    file(join(root, 'codex.cmd'), 'not executed');
    file(join(root, 'node_modules/@openai/codex/package.json'), '{"bin":"codex.js"}');
    file(join(root, 'node_modules/@openai/codex/codex.js'), "console.log('codex-cli 1.23.4')");
  } else file(join(root, 'codex'), '#!/bin/sh\necho codex-cli 1.23.4\n');
  const cli = await resolveBotCli(undefined, env);
  assert.equal(cli.version, '1.23.4');
  assert.match(cli.digest, /^[a-f0-9]{64}$/);
  assert.equal(resolveInteractiveBotCli, resolveBotCli);
});

test('Claude Desktop discovery and safeStorage failure never persist MCP secrets', t => {
  const root = fixture(t);
  const env = {APPDATA: join(root, 'roaming')};
  file(join(env.APPDATA, 'Claude/claude_desktop_config.json'), '{"mcpServers":{"windows":{"command":"example"}}}');
  file(join(root, 'Library/Application Support/Claude/claude_desktop_config.json'), '{"mcpServers":{"mac":{"command":"example"}}}');
  assert.deepEqual(discoverHostMcpRaw(root, env).map(x => x.name).sort(), ['mac', 'windows']);
  const store = new BotMcpStore(root, null, {homeDir: root, env});
  for (const secret of [{command: 'example', env: {KEY: 'private'}},
    {transport: 'http', url: 'https://example.test', headers: {Authorization: 'private'}}]) {
    assert.throws(() => store.save({name: 'secret', ...secret}), /当前系统安全存储不可用/);
    assert.ok(!existsSync(store.file));
  }
  store.save({name: 'public', command: 'example'});
  assert.doesNotMatch(readFileSync(store.file, 'utf8'), /private|plain/);
});

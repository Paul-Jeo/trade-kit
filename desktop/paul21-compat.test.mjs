import assert from 'node:assert/strict';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync,
  realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {test} from 'node:test';
import {applyDesktopNetworkSwitches, start} from './main.mjs';
import {BotProviders, ensureMacKeychainsLink} from './bot-providers.mjs';
import {BotAccount} from './bot-accounts.mjs';
import {VelaBrowserManager} from './vela-browser.mjs';
import {cleanChromeUserAgent} from './boundaries.mjs';

function makeTempDir(t, prefix = 'paul21-compat-') {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => {
    rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 50});
  });
  return dir;
}

test('PAUL-21 #1: applyDesktopNetworkSwitches disables QUIC by default, supports VELA_ALLOW_QUIC opt-out, and runs before app.whenReady', async () => {
  const switches = [];
  const appLike = {
    commandLine: {
      hasSwitch: name => switches.includes(name),
      appendSwitch: name => switches.push(name),
    },
  };

  assert.deepEqual(applyDesktopNetworkSwitches(appLike, {}), {quicDisabled: true});
  assert.deepEqual(switches, ['disable-quic']);

  // Idempotent when disable-quic is already present.
  assert.deepEqual(applyDesktopNetworkSwitches(appLike, {}), {quicDisabled: true});
  assert.deepEqual(switches, ['disable-quic']);

  // Explicit opt-out values leave QUIC enabled.
  for (const val of ['1', 'true', 'YES', ' on ']) {
    const optOutSwitches = [];
    const optOutApp = {commandLine: {appendSwitch: name => optOutSwitches.push(name)}};
    assert.deepEqual(applyDesktopNetworkSwitches(optOutApp, {VELA_ALLOW_QUIC: val}), {quicDisabled: false});
    assert.deepEqual(optOutSwitches, []);
  }

  // Non-truthy values still disable QUIC by default.
  for (const val of ['', '0', 'false', 'no']) {
    const defaultSwitches = [];
    const defaultApp = {commandLine: {appendSwitch: name => defaultSwitches.push(name)}};
    assert.deepEqual(applyDesktopNetworkSwitches(defaultApp, {VELA_ALLOW_QUIC: val}), {quicDisabled: true});
    assert.deepEqual(defaultSwitches, ['disable-quic']);
  }

  // Defensive when mock app omits commandLine.
  assert.deepEqual(applyDesktopNetworkSwitches({}, {}), {quicDisabled: true});

  // Verify start() applies disable-quic strictly before awaiting app.whenReady().
  const order = [];
  const sentinel = new Error('stop-after-ready');
  await assert.rejects(
    start({
      app: {
        commandLine: {
          hasSwitch: () => false,
          appendSwitch: name => order.push(`appendSwitch:${name}`),
        },
        whenReady: async () => {
          order.push('whenReady');
          throw sentinel;
        },
      },
      dialog: {showErrorBox() {}},
    }, {standalone: false}),
    error => error === sentinel,
  );
  assert.deepEqual(order, ['appendSwitch:disable-quic', 'whenReady']);
});

test('PAUL-21 #2: ensureMacKeychainsLink is no-op on non-darwin, same home, missing real Keychains, and resilient on FS errors', t => {
  const root = makeTempDir(t);
  const realHome = join(root, 'real-home');
  const isolatedHome = join(root, 'isolated-home');
  mkdirSync(realHome, {recursive: true});
  mkdirSync(isolatedHome, {recursive: true});

  // Missing real Keychains dir -> safe no-op.
  assert.deepEqual(
    ensureMacKeychainsLink(isolatedHome, {platform: 'darwin', realHome}),
    {linked: false, reason: 'missing_real_keychains'},
  );
  assert.equal(existsSync(join(isolatedHome, 'Library')), false);

  const realKeychains = join(realHome, 'Library', 'Keychains');
  mkdirSync(realKeychains, {recursive: true});
  writeFileSync(join(realKeychains, 'login.keychain-db'), 'synthetic-keychain');

  // Same home -> no-op.
  assert.deepEqual(
    ensureMacKeychainsLink(realHome, {platform: 'darwin', realHome}),
    {linked: false, reason: 'same_home'},
  );

  // Non-macOS platforms -> complete no-op.
  for (const platform of ['win32', 'linux']) {
    assert.deepEqual(
      ensureMacKeychainsLink(isolatedHome, {platform, realHome}),
      {linked: false, reason: 'non_darwin'},
    );
  }
  assert.equal(existsSync(join(isolatedHome, 'Library')), false);

  // Unwritable / invalid parent path (file where directory is expected) -> never throws.
  const blockingFile = join(root, 'not-a-dir');
  writeFileSync(blockingFile, 'blocked');
  assert.deepEqual(
    ensureMacKeychainsLink(blockingFile, {platform: 'darwin', realHome}),
    {linked: false, reason: 'error'},
  );
  assert.equal(readFileSync(join(realKeychains, 'login.keychain-db'), 'utf8'), 'synthetic-keychain');
});

test('PAUL-21 #2: ensureMacKeychainsLink creates, deduplicates, repairs stale/broken symlinks, and preserves real directories on darwin', {skip: process.platform === 'win32'}, t => {
  const root = makeTempDir(t);
  const realHome = join(root, 'real-home');
  const realKeychains = join(realHome, 'Library', 'Keychains');
  mkdirSync(realKeychains, {recursive: true});
  writeFileSync(join(realKeychains, 'login.keychain-db'), 'real-sentinel');

  // 1. Creates Library/Keychains symlink cleanly.
  const isolatedA = join(root, 'isolated-a');
  mkdirSync(isolatedA, {recursive: true});
  const first = ensureMacKeychainsLink(isolatedA, {platform: 'darwin', realHome});
  assert.deepEqual(first, {linked: true, created: true, reason: 'created'});
  const linkA = join(isolatedA, 'Library', 'Keychains');
  assert.equal(lstatSync(linkA).isSymbolicLink(), true);
  assert.equal(resolve(readlinkSync(linkA)), resolve(realKeychains));
  assert.equal(readFileSync(join(linkA, 'login.keychain-db'), 'utf8'), 'real-sentinel');

  // 2. Idempotent on second call.
  const second = ensureMacKeychainsLink(isolatedA, {platform: 'darwin', realHome});
  assert.deepEqual(second, {linked: true, created: false, reason: 'already_linked'});

  // 3. Replaces broken symlink safely without throwing.
  const isolatedBroken = join(root, 'isolated-broken');
  mkdirSync(join(isolatedBroken, 'Library'), {recursive: true});
  const brokenLink = join(isolatedBroken, 'Library', 'Keychains');
  symlinkSync(join(root, 'does-not-exist'), brokenLink, 'dir');
  assert.equal(lstatSync(brokenLink).isSymbolicLink(), true);
  const repairedBroken = ensureMacKeychainsLink(isolatedBroken, {platform: 'darwin', realHome});
  assert.deepEqual(repairedBroken, {linked: true, created: true, replaced: true, reason: 'replaced_stale_link'});
  assert.equal(resolve(readlinkSync(brokenLink)), resolve(realKeychains));

  // 4. Replaces stale symlink pointing elsewhere without deleting stale target.
  const staleTarget = join(root, 'stale-target');
  mkdirSync(staleTarget, {recursive: true});
  writeFileSync(join(staleTarget, 'keep.txt'), 'intact');
  const isolatedStale = join(root, 'isolated-stale');
  mkdirSync(join(isolatedStale, 'Library'), {recursive: true});
  const staleLink = join(isolatedStale, 'Library', 'Keychains');
  symlinkSync(staleTarget, staleLink, 'dir');
  const repairedStale = ensureMacKeychainsLink(isolatedStale, {platform: 'darwin', realHome});
  assert.deepEqual(repairedStale, {linked: true, created: true, replaced: true, reason: 'replaced_stale_link'});
  assert.equal(resolve(readlinkSync(staleLink)), resolve(realKeychains));
  assert.equal(readFileSync(join(staleTarget, 'keep.txt'), 'utf8'), 'intact');

  // 5. Leaves an existing real directory untouched.
  const isolatedRealDir = join(root, 'isolated-real-dir');
  const ownKeychains = join(isolatedRealDir, 'Library', 'Keychains');
  mkdirSync(ownKeychains, {recursive: true});
  writeFileSync(join(ownKeychains, 'own.db'), 'keep-own');
  const untouched = ensureMacKeychainsLink(isolatedRealDir, {platform: 'darwin', realHome});
  assert.deepEqual(untouched, {linked: false, reason: 'existing_entry'});
  assert.equal(lstatSync(ownKeychains).isDirectory(), true);
  assert.equal(lstatSync(ownKeychains).isSymbolicLink(), false);
  assert.equal(readFileSync(join(ownKeychains, 'own.db'), 'utf8'), 'keep-own');

  // Real Keychains directory was never modified.
  assert.equal(readFileSync(join(realKeychains, 'login.keychain-db'), 'utf8'), 'real-sentinel');
});

test('PAUL-21 #2: BotProviders environment() and restrictedEnvironment() preserve 2dd33da real-HOME behavior and link Keychains when HOME is overridden on darwin', t => {
  const root = makeTempDir(t);
  const realHome = join(root, 'real-home');
  const realKeychains = join(realHome, 'Library', 'Keychains');
  mkdirSync(realKeychains, {recursive: true});
  writeFileSync(join(realKeychains, 'login.keychain-db'), 'real-sentinel');

  const identity = {origin: 'https://trade.example', workspaceId: 'ws-paul21', memberId: 'member-1'};
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value, 'utf8'),
    decryptString: value => value.toString('utf8'),
  };
  const account = new BotAccount(root, identity, storage);
  const runner = {account, root, send() {}, openExternalUrl: async () => {}, resolveInteractiveCli: async () => null};
  const accountUuid = '11111111-2222-4333-8444-555555555555';

  // Default darwin path: env.HOME === this.home === realHome -> does NOT touch managed account dir/Library.
  const defaultProviders = new BotProviders(runner, {homeDir: realHome});
  const managedWorkbuddyDir = defaultProviders.directory('workbuddy', accountUuid);
  const defaultEnv = defaultProviders.environment('workbuddy', accountUuid, root, false, {platform: 'darwin'});
  const defaultRestricted = defaultProviders.restrictedEnvironment('workbuddy', {id: accountUuid}, root, {platform: 'darwin'});
  assert.equal(defaultEnv.HOME, realHome);
  assert.equal(defaultRestricted.HOME, realHome);
  assert.equal(defaultEnv.CODEBUDDY_CONFIG_DIR, join(managedWorkbuddyDir, '.codebuddy'));
  assert.equal(existsSync(join(managedWorkbuddyDir, 'Library')), false);

  // Overridden HOME on darwin: both environment() and restrictedEnvironment() link Library/Keychains.
  const isolatedAgyHome = join(root, 'isolated-agy-home');
  const isolatedWbHome = join(root, 'isolated-wb-home');
  mkdirSync(isolatedAgyHome, {recursive: true});
  mkdirSync(isolatedWbHome, {recursive: true});

  const providersWithIsolatedHome = new BotProviders(runner, {homeDir: isolatedAgyHome, realHome});
  const agyEnv = providersWithIsolatedHome.environment('antigravity', accountUuid, root, false, {platform: 'darwin'});
  assert.equal(agyEnv.HOME, isolatedAgyHome);
  assert.equal(agyEnv.ANTIGRAVITY_CLI_HOME, providersWithIsolatedHome.directory('antigravity', accountUuid));

  const wbRestricted = defaultProviders.restrictedEnvironment(
    'workbuddy',
    {id: accountUuid},
    root,
    {platform: 'darwin', realHome, isolatedHome: isolatedWbHome},
  );
  assert.equal(wbRestricted.HOME, isolatedWbHome);
  assert.equal(wbRestricted.CODEBUDDY_CONFIG_DIR, join(managedWorkbuddyDir, '.codebuddy'));

  if (process.platform !== 'win32') {
    const agyLink = join(isolatedAgyHome, 'Library', 'Keychains');
    const wbLink = join(isolatedWbHome, 'Library', 'Keychains');
    assert.equal(lstatSync(agyLink).isSymbolicLink(), true);
    assert.equal(resolve(readlinkSync(agyLink)), resolve(realKeychains));
    assert.equal(lstatSync(wbLink).isSymbolicLink(), true);
    assert.equal(resolve(readlinkSync(wbLink)), resolve(realKeychains));
  }
});

test('PAUL-21 #3: vela-browser strips Electron/Vela tokens and exposes Chrome 100+ UA for WhatsApp Web across sessions and pages', async () => {
  const sampleUAs = [
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Vela/1.0.0 Chrome/145.0.7632.0 Electron/45.7.0 Safari/537.36',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Vela/1.0.0 Chrome/149.0.0.0 Electron/45.7.0 Safari/537.36',
  ];

  for (const rawUa of sampleUAs) {
    const cleaned = cleanChromeUserAgent(rawUa);
    assert.doesNotMatch(cleaned, /\b(?:Electron|Vela)\//i);
    const chromeMatch = cleaned.match(/Chrome\/(\d+)\./);
    assert.ok(chromeMatch && Number(chromeMatch[1]) >= 100, `expected Chrome 100+ UA, got: ${cleaned}`);
    assert.match(cleaned, /Safari\/537\.36$/);

    const events = [];
    let currentUa = rawUa;
    const ses = {
      getUserAgent: () => currentUa,
      setUserAgent(nextUa) {
        currentUa = nextUa;
        events.push(`setUserAgent:${nextUa}`);
      },
      setPermissionCheckHandler() {},
      setPermissionRequestHandler() {},
      setDevicePermissionHandler() {},
      setDisplayMediaRequestHandler() {},
    };

    class FakeWindow {
      constructor({webPreferences}) {
        events.push(`newWindow:${webPreferences.session.getUserAgent()}`);
        this.destroyed = false;
        this.url = 'about:blank';
        this.webContents = {
          getURL: () => this.url,
          getTitle: () => 'WhatsApp',
          loadURL: async url => {
            this.url = url;
            events.push(`loadURL:${url}:${webPreferences.session.getUserAgent()}`);
          },
          on() {},
          setWindowOpenHandler() {},
          executeJavaScript: async () => ({
            url: this.url,
            title: 'WhatsApp',
            heading: '',
            lines: [],
            count: 0,
            truncated: false,
          }),
        };
      }
      isDestroyed() { return this.destroyed; }
      isVisible() { return true; }
      show() {}
      on() {}
      destroy() { this.destroyed = true; }
    }

    const manager = new VelaBrowserManager({
      BrowserWindow: FakeWindow,
      session: {fromPartition: () => ses},
      partition: 'persist:vela-browser-wa-ua',
      blockedOrigins: ['https://vela.local'],
    });

    const opened = await manager.openPage({space: 'wa', url: 'https://web.whatsapp.com/'});
    assert.equal(opened.ok, true);
    assert.equal(events[0], `setUserAgent:${cleaned}`);
    assert.equal(events[1], `newWindow:${cleaned}`);
    assert.equal(events[2], `loadURL:https://web.whatsapp.com/:${cleaned}`);
    assert.doesNotMatch(currentUa, /\b(?:Electron|Vela)\//i);
    const activeChrome = currentUa.match(/Chrome\/(\d+)\./);
    assert.ok(activeChrome && Number(activeChrome[1]) >= 100);

    // Second space/page reuses the already-cleaned session UA without reintroducing Electron tokens.
    const second = await manager.openPage({space: 'wa-second', url: 'https://web.whatsapp.com/'});
    assert.equal(second.ok, true);
    assert.equal(events.filter(e => e.startsWith('setUserAgent:')).length, 1);
    assert.equal(events.at(-1), `loadURL:https://web.whatsapp.com/:${cleaned}`);

    manager.dispose();
  }
});

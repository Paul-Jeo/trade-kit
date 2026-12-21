import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {parseSync} from 'vite';
import {findPgBin} from './local-server.mjs';
import {POSTGRES_ARCHIVES, PYTHON_TARGETS, postgresJarUrl, verifySha256} from './prepare-runtime.mjs';
import {copyTree, stageRuntime} from './stage-runtime.mjs';

const desktop = import.meta.dirname;
const root = dirname(desktop);
const output = join(desktop, 'dist-app');

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'vela-build-'));
  t.after(() => rmSync(dir, {recursive: true, force: true, maxRetries: 4}));
  return dir;
}

test('build keeps offline modules, icons and rendering inputs usable outside the source tree', {timeout: 180000}, async t => {
  execFileSync(process.execPath, [join(desktop, 'build.mjs')], {cwd: desktop, windowsHide: true});
  const dir = fixture(t);
  const bundle = join(dir, 'bundle');
  copyTree(output, bundle);
  const read = file => readFileSync(join(bundle, file));
  const icons = read('desktop/assets/icon.ico');
  assert.equal(icons.readUInt16LE(4), 4);
  for (const [i, size] of [16, 32, 48, 256].entries()) {
    const offset = icons.readUInt32LE(6 + 16 * i + 12);
    assert.equal(icons.readUInt32BE(offset + 16), size);
    assert.equal(icons.readUInt32BE(offset + 20), size);
  }
  const pngBuf = read('desktop/assets/icon.png');
  assert.equal(pngBuf.readUInt32BE(16), 1024);
  assert.equal(pngBuf.readUInt32BE(20), 1024);
  const {default: sharp} = await import('sharp');
  const {data: rgba, info} = await sharp(pngBuf).ensureAlpha().raw().toBuffer({resolveWithObject: true});
  const pixel = (x, y) => {
    const idx = (y * info.width + x) * 4;
    return [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]];
  };
  // Outer corner is transparent (rounded squircle), dark tile background is obsidian charcoal (not navy blue), sail is white
  assert.equal(pixel(2, 2)[3], 0);
  const [bgR, bgG, bgB, bgA] = pixel(180, 180);
  assert.equal(bgA, 255);
  assert.ok(bgR <= 48 && bgG <= 48 && bgB <= 52, `unexpected bg rgb(${bgR},${bgG},${bgB})`);
  assert.ok(bgB - bgR <= 10, `icon background should be neutral black, not blue: rgb(${bgR},${bgG},${bgB})`);
  const [sailR, sailG, sailB] = pixel(610, 560);
  assert.ok(sailR > 220 && sailG > 220 && sailB > 220, `expected white sail pixel, got rgb(${sailR},${sailG},${sailB})`);
  const svg = read('desktop/assets/icon.svg').toString();
  assert.doesNotMatch(svg, /#14213D|#0f172a/i);
  const faviconSvg = readFileSync(join(root, 'public/favicon.svg'), 'utf8');
  assert.doesNotMatch(faviconSvg, /#14213D|#0f172a/i);
  for (const [, path] of readFileSync(join(root, 'src/shared/BrandMark.tsx'), 'utf8').matchAll(/\bd="([^"]+)"/g)) {
    assert.ok(svg.includes(path));
    assert.ok(faviconSvg.includes(path));
  }
  execFileSync(process.execPath, [join(desktop, 'icons.mjs'), '--check'], {cwd: desktop, windowsHide: true});
  assert.deepEqual(globSync(['**/*.{ttf,otf,ttc,woff,woff2}', 'server/private/**', '**/deep-57-cards.json', '**/.env'], {cwd: bundle}), []);
  for (const path of ['dist/index.html', 'desktop/preload.cjs', 'desktop/bot-smoke-schema.json', 'server/migrations.sql',
    'server/pdf/render.py', 'server/pdf/system_fonts.py', 'server/pdf/template-preview-product.png',
    'server/crm/extraction/parse_doc.py', 'server/kb/skill/starter-cards.json',
    'server/translation-worker.mjs', 'server/worker.mjs']) assert.ok(read(path).length, path);
  for (const path of globSync('{server,desktop,src,dist}/**/*.{mjs,js,ts,json,html}', {cwd: bundle})) {
    const text = read(path).toString();
    if (path.endsWith('.mjs') && /^(?:server|desktop|src)\//.test(path)) {
      assert.doesNotMatch(text, /\b(?:from|import)\s*\(?['"`]\.[^'"`]*\.ts['"`]/, path);
      assert.doesNotMatch(text, /sourceMappingURL=/, path);
      const parsed = parseSync(path, text);
      assert.deepEqual(parsed.errors, [], path);
      const specs = [
        ...parsed.module.staticImports.map(i => i.moduleRequest.value),
        ...parsed.module.staticExports.flatMap(e => e.entries.map(x => x.moduleRequest?.value).filter(Boolean)),
        ...parsed.module.dynamicImports.map(d => text.slice(d.moduleRequest.start + 1, d.moduleRequest.end - 1)),
      ];
      for (const spec of specs) {
        if (!spec.startsWith('.')) continue;
        assert.ok(!spec.endsWith('.ts'), `${path} still references TS specifier ${spec}`);
        assert.ok(existsSync(join(bundle, dirname(path), spec)), `${path} missing bundled target ${spec}`);
      }
    }
    if (path.startsWith('dist/')) assert.doesNotMatch(text, /sourceMappingURL=/, path);
    assert.doesNotMatch(text, /QT-DEMO-001|东明经典|3494690535@qq\.com|河北沙河市东明玻璃/, path);
  }
  assert.deepEqual(globSync(['{server,desktop,src,dist}/**/*.map'], {cwd: bundle}), []);
  // Builtin skills and renderSources remain byte-identical to source tree
  const skillFiles = globSync(['desktop/builtin-skills/**/*.md'], {cwd: root});
  assert.ok(skillFiles.length >= 4);
  for (const file of skillFiles) assert.deepEqual(read(file), readFileSync(join(root, file)), file);
  const renderInputs = readFileSync(join(root, 'server/render-service.ts'), 'utf8')
    .match(/export const renderSources\s*=\s*\[([\s\S]*?)\]/)?.[1] ?? '';
  for (const [, file] of renderInputs.matchAll(/["']((?:server|src)\/[^"']+)["']/g)) {
    assert.deepEqual(read(file), readFileSync(join(root, file)), file);
  }
  // Verify minified adapters from the out-of-tree bundle generate executable page injection scripts (WA / Meta / Zalo)
  const makePageFrame = url => {
    const win = {
      location: {href: url, origin: new URL(url).origin, pathname: new URL(url).pathname, search: ''},
      document: {
        documentElement: {style: {}, querySelector: () => null, querySelectorAll: () => []},
        body: {innerText: '', textContent: '', querySelector: () => null, querySelectorAll: () => []},
        querySelector: () => null,
        querySelectorAll: () => [],
        getElementById: () => null,
        addEventListener: () => {},
        createElement: () => ({style: {}, setAttribute: () => {}, appendChild: () => {}}),
        head: {appendChild: () => {}},
      },
      localStorage: {getItem: () => null, setItem: () => {}},
      navigator: {userAgent: 'Mozilla/5.0'},
      performance: {now: () => 0},
      MutationObserver: class { observe() {} disconnect() {} },
      setTimeout: () => 0,
      clearTimeout: () => {},
      setInterval: () => 0,
      clearInterval: () => {},
      requestAnimationFrame: () => 0,
      addEventListener: () => {},
      URL,
      Symbol,
      Map,
      Set,
      Promise,
    };
    win.window = win;
    win.globalThis = win;
    win.self = win;
    const ctx = vm.createContext(win);
    const executeJavaScript = async script => vm.runInContext(script, ctx);
    return {
      url,
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      getURL: () => url,
      mainFrame: {url, executeJavaScript},
      executeJavaScript,
    };
  };
  const {runWhatsApp} = await import(pathToFileURL(join(bundle, 'desktop/wa-adapter.mjs')));
  const waFrame = makePageFrame('https://web.whatsapp.com/');
  const waProbe = await runWhatsApp(waFrame, 'probe');
  assert.ok(waProbe && typeof waProbe === 'object');
  const waPeek = await runWhatsApp(waFrame, 'peek', {enabled: false});
  assert.ok(waPeek && typeof waPeek === 'object');
  const {runMeta} = await import(pathToFileURL(join(bundle, 'desktop/meta-adapter.mjs')));
  const metaFrame = makePageFrame('https://business.facebook.com/latest/inbox/all');
  const metaProbe = await runMeta(metaFrame, 'probe');
  assert.ok(metaProbe && typeof metaProbe === 'object');
  const metaBoot = await runMeta(metaFrame, 'peek', {enabled: false});
  assert.ok(metaBoot && typeof metaBoot === 'object');
  const {runZalo} = await import(pathToFileURL(join(bundle, 'desktop/zalo-adapter.mjs')));
  const zaloFrame = makePageFrame('https://chat.zalo.me/');
  const zaloProbe = await runZalo(zaloFrame, 'probe');
  assert.ok(zaloProbe && typeof zaloProbe === 'object');
  const zaloBoot = await runZalo(zaloFrame, 'peek', {enabled: false});
  assert.ok(zaloBoot && typeof zaloBoot === 'object');
  const main = JSON.parse(read('package.json')).main;
  execFileSync(process.execPath, ['--input-type=module', '-e',
    'await import("./' + main + '"); await import("./server/api.mjs"); await import("sharp");'],
  {cwd: bundle, windowsHide: true});
  if (process.env.VELA_TEST_PG_BIN) await t.test('PostgreSQL, API and workers restart and shut down in order', async () => {
    const {startLocalServer} = await import(pathToFileURL(join(bundle, 'desktop/local-server.mjs')));
    const data = join(dir, 'user-data');
    const launches = [];
    const closes = [];
    const options = {
      env: {PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: dir, TMP: dir, HOME: dir,
        VELA_PG_BIN: process.env.VELA_TEST_PG_BIN},
      spawnChild(file, args, opts) {
        const child = spawn(file, args, opts);
        const name = basename(args.at(-1));
        launches.push({name, child, env: opts.env});
        child.once('close', () => closes.push(name));
        return child;
      },
    };
    const server = await startLocalServer(data, options);
    try {
      assert.match(server.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
      assert.equal((await fetch(server.origin)).status, 200);
      assert.deepEqual(launches.map(x => x.name), ['api.mjs', 'worker.mjs', 'translation-worker.mjs']);
      const {env} = launches[0];
      assert.equal(env.VELA_STANDALONE, '1');
      assert.equal(env.QUOTE_TRANSLATION_API_CONFIG, join(data, 'config/translation-api-config.json'));
      assert.equal(env.QUOTE_PDF_ROOT, join(data, 'pdf'));
      assert.equal(env.CHAT_MEDIA_ROOT, join(data, 'chat-media'));
      assert.match(env.DATABASE_URL, /^postgresql:\/\/postgres@127\.0\.0\.1:\d+\/vela$/);
      launches[0].child.kill('SIGKILL');
      let ready = false;
      for (let i = 0; i < 100 && !ready; i++) {
        await delay(150);
        if (launches.length > 3) ready = await fetch(server.origin + '/api/session').then(r => r.ok, () => false);
      }
      assert.ok(ready);
      assert.equal(launches[3].name, 'api.mjs');
    } finally { await Promise.all([server.stop(), server.stop()]); }
    assert.deepEqual(closes.slice(-3), ['translation-worker.mjs', 'worker.mjs', 'api.mjs']);
    assert.ok(!existsSync(join(data, 'pgdata/postmaster.pid')));
    const second = await startLocalServer(data, options);
    try { assert.equal(second.origin, server.origin); } finally { await second.stop(); }
    // Simulate abnormal desktop host crash leaving pgdata cluster daemon running (pg_ctl status === 0)
    const pgCtl = join(process.env.VELA_TEST_PG_BIN, process.platform === 'win32' ? 'pg_ctl.exe' : 'pg_ctl');
    const orphanPort = 54300 + Math.floor(Math.random() * 1000);
    execFileSync(pgCtl, ['-D', join(data, 'pgdata'), '-l', join(data, 'postgres.log'),
      '-o', `-h 127.0.0.1 -p ${orphanPort}` + (process.platform === 'win32' ? '' : " -k ''"), '-w', 'start'],
      {stdio: 'ignore', windowsHide: true});
    assert.equal(existsSync(join(data, 'pgdata/postmaster.pid')), true);
    const recovered = await startLocalServer(data, options);
    try {
      assert.equal((await fetch(recovered.origin + '/api/session')).status, 200);
    } finally {
      await recovered.stop();
    }
    assert.ok(!existsSync(join(data, 'pgdata/postmaster.pid')));
    await assert.rejects(startLocalServer(data, {...options, timeout: 0}), /启动超时/);
    assert.ok(!existsSync(join(data, 'pgdata/postmaster.pid')));
  });
});

test('runtime staging targets each CPU, excludes fonts and validates required inputs', t => {
  const dir = fixture(t);
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json')));
  for (const os of ['mac', 'win']) for (const arch of ['arm64', 'x64']) {
    const source = join(dir, 'source', os + '-' + arch);
    function file(name, content = '') {
      mkdirSync(dirname(join(source, name)), {recursive: true});
      writeFileSync(join(source, name), content);
    }
    const stage = () => stageRuntime(os, arch, join(dir, 'source'), join(dir, 'out'));
    assert.throws(stage, /PostgreSQL 17/);
    const win = os === 'win';
    for (const name of ['pg_ctl', 'initdb', 'postgres']) file('postgres/bin/' + name + (win ? '.exe' : ''));
    file(win ? 'postgres/share/postgres.bki' : 'postgres/share/postgresql/postgres.bki');
    file(win ? 'python/python.exe' : 'python/bin/python3');
    file('python/fonts/example.ttf');
    for (const name of win ? ['sharp-win32-'] : ['sharp-darwin-', 'sharp-libvips-darwin-']) {
      const key = 'node_modules/@img/' + name + arch;
      file(key + '/package.json', JSON.stringify({version: lock.packages[key].version}));
    }
    const staged = stage();
    assert.ok(!existsSync(join(staged, 'runtime/python/fonts/example.ttf')));
    assert.equal(findPgBin({}, staged, win ? 'win32' : 'darwin'), join(staged, 'runtime/postgres/bin'));
  }
});

test('release workflow and runtime fetcher cover Windows exe and macOS arm64/x64 dmg with SHA-256 verification', () => {
  for (const target of ['win-x64', 'mac-arm64', 'mac-x64']) {
    assert.match(postgresJarUrl(target), /^https:\/\/repo1\.maven\.org\/maven2\/io\/zonky\/test\/postgres\/.*17\.12\.0\.jar$/);
    assert.match(POSTGRES_ARCHIVES[target].sha256, /^[a-f0-9]{64}$/);
    assert.ok(PYTHON_TARGETS[target].uvTarget.startsWith('cpython-3.12-'));
  }
  const sample = Buffer.from('vela-release-test');
  const expected = 'a601572ee08d760e4747418aa39e064c069144d883dbdca3dd7fb337194d8a28';
  assert.equal(verifySha256(sample, expected, 'sample'), expected);
  assert.throws(() => verifySha256(sample, '0'.repeat(64), 'tampered'), /SHA-256 校验失败/);

  const builderYml = readFileSync(join(desktop, 'electron-builder.yml'), 'utf8');
  assert.match(builderYml, /productName:\s*Vela/);
  assert.match(builderYml, /artifactName:\s*'?\$\{productName\}-\$\{version\}-\$\{os\}-\$\{arch\}\.\$\{ext\}'?/);

  const releaseYml = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');
  assert.match(releaseYml, /tags:\s*\n\s*-\s*'v\*'/);
  assert.match(releaseYml, /node desktop\/prepare-runtime\.mjs/);
  assert.match(releaseYml, /node desktop\/stage-runtime\.mjs/);
  assert.match(releaseYml, /Vela-\*-win-x64\.exe/);
  assert.match(releaseYml, /Vela-\*-mac-arm64\.dmg/);
  assert.match(releaseYml, /Vela-\*-mac-x64\.dmg/);
  assert.match(releaseYml, /gh release create/);
});

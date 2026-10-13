// Explicit opt-in. Creates only a uniquely named Compose project with synthetic credentials/data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';

function run(args, env, input = '', timeout = 120000) {
  return new Promise((resolve, reject) => {
    const p = spawn('docker', args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = ''; p.stdout.on('data', v => stdout += v); p.stderr.on('data', v => stderr += v);
    p.stdin.on('error', () => {}); p.stdin.end(input);
    const timer = setTimeout(() => p.kill('SIGKILL'), timeout);
    p.on('error', e => { clearTimeout(timer); reject(e); });
    p.on('exit', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}
async function freePort() {
  const s = createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r));
  const port = s.address().port; await new Promise(r => s.close(r)); return port;
}
function fontEvidence(bytes) {
  const tables = new Map();
  for (let i = 0; i < bytes.readUInt16BE(4); i++) {
    const o = 12 + 16 * i; tables.set(bytes.toString('ascii', o, o + 4), bytes.readUInt32BE(o + 8));
  }
  const o = tables.get('name'), strings = bytes.readUInt16BE(o + 4), records = {};
  for (let i = 0; i < bytes.readUInt16BE(o + 2); i++) {
    const r = o + 6 + 12 * i, name = bytes.readUInt16BE(r + 6);
    if (bytes.readUInt16BE(r) !== 3 || ![0, 13, 14].includes(name)) continue;
    const start = o + strings + bytes.readUInt16BE(r + 10), length = bytes.readUInt16BE(r + 8);
    records[name] = Buffer.from(bytes.subarray(start, start + length)).swap16().toString('utf16le');
  }
  assert.match(records[13] || '', /SIL Open Font License/i, 'test font must carry an explicit OFL license');
  return { sha256: createHash('sha256').update(bytes).digest('hex'), outline: tables.has('glyf') ? 'glyf' : 'CFF', copyright: records[0], license: 'SIL Open Font License 1.1', licenseUrl: records[14] };
}

test('isolated read-only containers, shared key persistence and real translation-worker recovery', { skip: process.env.QUOTE_RUN_CONTAINER_TEST !== '1', timeout: 240000 }, async () => {
  const project = `trade-kit-ops-${randomUUID().slice(0, 8)}`;
  const parent = join(homedir(), '.local/share'); await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, 'trade-kit-ops-rehearsal-'));
  const secrets = join(root, 'secrets'), fonts = join(root, 'fonts'); await mkdir(secrets, { mode: 0o700 }); await mkdir(fonts);
  const port = await freePort(), override = join(root, 'compose.override.yaml');
  const image = process.env.QUOTE_OPS_TEST_IMAGE || 'trade-kit:ops-closeout-20261013';
  // Synthetic passwords are never printed. Network is internal even if an unexpected request occurs.
  const appPassword = randomUUID(), adminPassword = randomUUID(), fakeKey = randomUUID().replaceAll('-', '');
  const env = { ...process.env, QUOTE_SECRETS_DIR: secrets, QUOTE_FONT_DIR: fonts, QUOTE_HTTP_PORT: String(port), QUOTE_WORKSPACE_ID: project, GEMINI_API_KEY: '', QUOTE_GEMINI_DAILY_LIMIT: '0', QUOTE_GEMINI_MONTHLY_LIMIT: '0', QUOTE_SECURE_COOKIE: '0' };
  const compose = ['compose', '-p', project, '-f', resolve('compose.yaml'), '-f', override];
  const exec = (service, args, input) => run([...compose, 'exec', '-T', service, ...args], env, input);
  const report = { checkedAt: new Date().toISOString(), project, httpPort: port, image, syntheticOnly: true, outboundNetworkDisabled: true, passed: false, cleanedUp: false, containerPdfPassed: false, fonts: {} };
  let created = false;
  try {
    const digest = await run(['image', 'inspect', image, '--format', '{{.Id}}'], env);
    assert.equal(digest.code, 0); report.imageId = digest.stdout.trim();
    const hashProgram = 'const fs=require("fs"),crypto=require("crypto");const rows=[];function walk(p){for(const e of fs.readdirSync(p,{withFileTypes:true})){const f=p+"/"+e.name;if(e.isDirectory())walk(f);else rows.push({path:f,sha256:crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex")});}}for(const p of ["server","src","ops"])walk(p);for(const p of ["package.json","package-lock.json"])rows.push({path:p,sha256:crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")});console.log(JSON.stringify(rows));';
    const manifestResult = await run(['run', '--rm', '--network', 'none', '--entrypoint', 'node', image, '-e', hashProgram], env);
    assert.equal(manifestResult.code, 0);
    const manifest = JSON.parse(manifestResult.stdout);
    for (const item of manifest) item.currentWorkspaceSha256 = createHash('sha256').update(await readFile(item.path)).digest('hex');
    report.imageSourceCheckedAt = new Date().toISOString();
    report.imageSourceMatchesWorkspace = manifest.every(x => x.sha256 === x.currentWorkspaceSha256);
    report.imageSourceDrift = manifest.filter(x => x.sha256 !== x.currentWorkspaceSha256).map(x => x.path);
    await writeFile('ops/_checks/container-source-manifest.json', JSON.stringify(manifest, null, 2));
    for (const [name, value] of Object.entries({ 'database-admin-password': adminPassword, 'database-password': appPassword, 'database-url': `postgresql://trade_kit:${appPassword}@postgres:5432/trade_kit` })) await writeFile(join(secrets, name), value, { mode: 0o600 });
    for (const [role, filename] of [['ZH', 'zh.ttf'], ['ZH_BOLD', 'zh-bold.ttf'], ['LATIN', 'latin.ttf'], ['LATIN_BOLD', 'latin-bold.ttf']]) {
      const src = process.env[`QUOTE_OPS_TEST_FONT_${role}`]; assert.ok(src, `set QUOTE_OPS_TEST_FONT_${role}`);
      const bytes = await readFile(src); report.fonts[role] = fontEvidence(bytes); await copyFile(src, join(fonts, filename));
    }
    await writeFile(override, `services:\n  api:\n    image: ${image}\n    restart: "no"\n  worker:\n    image: ${image}\n    restart: "no"\n  translation-worker:\n    image: ${image}\n    restart: "no"\n  postgres:\n    restart: "no"\nnetworks:\n  default:\n    internal: true\n`);
    const config = await run([...compose, 'config', '--quiet'], env); assert.equal(config.code, 0, 'Compose validation failed'); report.composeStaticPassed = true;
    for (const value of ['', '-1', '0', 'bad']) {
      const parsed = await run([...compose, 'config', '--format', 'json'], { ...env, QUOTE_GEMINI_DAILY_LIMIT: value, QUOTE_GEMINI_MONTHLY_LIMIT: value });
      assert.equal(parsed.code, 0);
      const effective = JSON.parse(parsed.stdout);
      for (const service of ['api', 'worker', 'translation-worker']) {
        assert.equal(effective.services[service].environment.QUOTE_GEMINI_DAILY_LIMIT, value);
        assert.equal(effective.services[service].environment.QUOTE_GEMINI_MONTHLY_LIMIT, value);
      }
    }
    report.quotaInvalidValuesNotReplaced = true;
    const pdfConfig = JSON.parse((await run([...compose, 'config', '--format', 'json'], env)).stdout).services.worker;
    assert.equal(pdfConfig.environment.GEMINI_API_KEY, undefined);
    assert.ok(pdfConfig.volumes.every(v => v.target !== '/app/config'));
    report.pdfWorkerHasNoGeminiCredentialMount = true;
    created = true;
    const up = await run([...compose, 'up', '-d', '--no-build', '--wait', '--wait-timeout', '90'], env); assert.equal(up.code, 0, 'isolated Compose startup failed');
    const check = await exec('api', ['node', 'ops/check.mjs', '--url', 'http://127.0.0.1:3000']);
    assert.equal(check.code, 2, 'expected zero-quota warning'); const monitoring = JSON.parse(check.stdout);
    assert.equal(monitoring.http.reachable, true); assert.equal(monitoring.database.readOnlyTransaction, true);
    assert.deepEqual(monitoring.warnings, ['TRANSLATION_BUDGET_BLOCKED']); report.monitoring = monitoring;
    const ps = await run([...compose, 'ps', '--format', 'json'], env);
    const services = ps.stdout.trim().split('\n').map(s => JSON.parse(s)); assert.equal(services.length, 4); assert.ok(services.every(s => s.State === 'running'));
    report.services = services.map(s => ({ service: s.Service, state: s.State, health: s.Health }));
    const ids = await run([...compose, 'ps', '-q'], env);
    const inspect = await run(['inspect', ...ids.stdout.trim().split('\n')], env);
    const containers = JSON.parse(inspect.stdout);
    const networkNames = Object.keys(containers[0].NetworkSettings.Networks);
    const networkInfo = await run(['network', 'inspect', ...networkNames], env);
    assert.equal(networkInfo.code, 0); assert.ok(JSON.parse(networkInfo.stdout).every(n => n.Internal === true));
    report.internalNetworkVerified = true;
    const applications = containers.filter(c => c.Config.Image === image);
    assert.equal(applications.length, 3); assert.ok(applications.every(c => c.HostConfig.ReadonlyRootfs && c.Config.User === 'node'));
    const worker = applications.find(c => c.Config.Cmd[0] === 'translation-worker'); assert.ok(worker);
    assert.ok(applications.every(c => c.Config.Env.includes('QUOTE_GEMINI_DAILY_LIMIT=0') && c.Config.Env.includes('QUOTE_GEMINI_MONTHLY_LIMIT=0')));
    report.readOnlyRootVerified = true; report.nonRootUserVerified = true; report.quotaEnvVerified = true;
    // Configure a fake key through the real helper, then read it from the other container.
    const configure = await exec('api', ['node', '--experimental-strip-types', '--input-type=module', '-e', 'let key="";for await(const b of process.stdin)key+=b;const {configureKey}=await import("./server/gemini.ts");await configureKey(key);console.log("configured");'], fakeKey);
    assert.equal(configure.code, 0);
    const readKey = ['node', '--experimental-strip-types', '--input-type=module', '-e', 'const {apiKey}=await import("./server/gemini.ts");const {stat}=await import("node:fs/promises");let expected="";for await(const b of process.stdin)expected+=b;const s=await stat(process.env.QUOTE_GEMINI_CONFIG);console.log(JSON.stringify({matches:await apiKey()===expected,mode:s.mode&0o777,uid:s.uid}));'];
    const shared = await exec('translation-worker', readKey, fakeKey); assert.equal(shared.code, 0);
    assert.deepEqual(JSON.parse(shared.stdout), { matches: true, mode: 0o600, uid: 1000 });
    assert.equal((await run([...compose, 'restart', 'api', 'translation-worker'], env)).code, 0);
    const restarted = await exec('translation-worker', readKey, fakeKey); assert.equal(restarted.code, 0); assert.equal(JSON.parse(restarted.stdout).matches, true);
    report.sharedRestrictedConfigPersistedAcrossRestart = true;
    // Expired running job never makes an external call. The actual worker marks it failed.
    const jobId = randomUUID(); const entries = JSON.stringify([{ source: '合成', text: 'Thử nghiệm', origin: 'manual' }]);
    const sql = `INSERT INTO quote_revisions(workspace_id,quote_id,revision,content_hash,data) VALUES('${project}','synthetic',1,'synthetic','{}');\nINSERT INTO localizations(id,workspace_id,quote_id,revision,strategy,quote,entries,status,model,lease_token,lease_until) VALUES('${jobId}','${project}','synthetic',1,'synthetic','{}','${entries}','running','synthetic','${randomUUID()}',now()-interval '5 minutes');`;
    assert.equal((await exec('postgres', ['psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'trade_kit'], sql)).code, 0);
    let recovered;
    for (let i = 0; i < 15; i++) {
      const query = await exec('postgres', ['psql', '-X', '-tA', '-U', 'postgres', '-d', 'trade_kit', '-c', `SELECT json_build_object('status',status,'entries',entries) FROM localizations WHERE id='${jobId}'`]);
      assert.equal(query.code, 0); recovered = JSON.parse(query.stdout); if (recovered.status === 'failed') break;
      await new Promise(r => setTimeout(r, 300));
    }
    assert.equal(recovered.status, 'failed'); assert.deepEqual(recovered.entries, JSON.parse(entries)); report.actualTranslationLeaseRecovery = true;
    const glyphs = await exec('worker', ['/opt/quote-python/bin/python3', 'ops/font-check.py', '--require-env']);
    assert.ok([0, 1].includes(glyphs.code)); report.fontCheck = JSON.parse(glyphs.stdout);
    report.containerPdfBlocker = report.fontCheck.passed ? 'Full PDF visual acceptance still required' : 'Existing OFL CJK fonts have CFF outlines unsupported by ReportLab TTFont; renderer/font migration acceptance pending';
    for (const item of manifest) item.currentWorkspaceSha256 = createHash('sha256').update(await readFile(item.path)).digest('hex');
    report.imageSourceCheckedAt = new Date().toISOString();
    report.imageSourceMatchesWorkspace = manifest.every(x => x.sha256 === x.currentWorkspaceSha256);
    report.imageSourceDrift = manifest.filter(x => x.sha256 !== x.currentWorkspaceSha256).map(x => x.path);
    report.deploymentConfigHashes = {};
    for (const path of ['Dockerfile', 'compose.yaml', '.env.example']) report.deploymentConfigHashes[path] = createHash('sha256').update(await readFile(path)).digest('hex');
    await writeFile('ops/_checks/container-source-manifest.json', JSON.stringify(manifest, null, 2));
    for (const secret of [appPassword, adminPassword, fakeKey]) assert.ok(!JSON.stringify(report).includes(secret));
    report.passed = true;
  } finally {
    if (created) {
      // -v is safe only for the unique project that this test created. Never use it on business projects.
      const down = await run([...compose, 'down', '-v', '--remove-orphans'], env); report.cleanedUp = down.code === 0;
    } else report.cleanedUp = true;
    if (report.cleanedUp) await rm(root, { recursive: true, force: true });
    else report.cleanupRequiredAt = root;
    await mkdir('ops/_checks', { recursive: true });
    await writeFile('ops/_checks/container-rehearsal.json', JSON.stringify(report, null, 2));
  }
  assert.equal(report.cleanedUp, true, 'test Compose project cleanup failed');
});

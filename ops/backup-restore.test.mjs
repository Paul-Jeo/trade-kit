// Successful recovery drill against an isolated temporary cluster; never the configured business DB.
import {pgBin as defaultPgBin} from '../tests/runtime.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, readFile, writeFile, access, rm, symlink } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import pg from 'pg';

const pgBin = process.env.QUOTE_OPS_TEST_PG_BIN || defaultPgBin;
function execute(command, args, env = {}, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', value => { stdout += value; }); child.stderr.on('data', value => { stderr += value; });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr }); });
  });
}
async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function mediaDrill(root, env, database, bytes) {
  const media = join(root, 'media');
  const out = join(root, 'media-backup');
  const restored = join(root, 'media-restored');
  const files = bytes.map(data => {
    const hash = sha256(data);
    return { path: `${hash.slice(0, 2)}/${hash}`, size: data.length, sha256: hash };
  });
  for (const [i, file] of files.entries()) {
    await mkdir(join(media, file.sha256.slice(0, 2)), { recursive: true });
    await writeFile(join(media, file.path), bytes[i]);
  }
  await writeFile(join(media, randomUUID() + '.tmp'), 'in progress');
  const run = async (...args) => {
    const result = await execute(process.execPath, ['ops/backup.mjs', ...args], env);
    const logs = result.stdout + result.stderr;
    assert.ok(!logs.includes(root) && !logs.includes('postgresql:') && files.every(file => !logs.includes(file.sha256)));
    return result;
  };
  const link = join(root, 'media-link');
  await symlink(media, link, 'junction');
  assert.equal((await run('backup', '--out', join(root, 'link-backup'), '--chat-media-root', link)).code, 1);
  const nested = await run('backup', '--out', join(link, 'nested'), '--chat-media-root', media);
  assert.equal(nested.code, 1);
  assert.match(nested.stderr, /outside source directory/);
  const backup = await run('backup', '--out', out, '--chat-media-root', media);
  assert.equal(backup.code, 0);
  const manifest = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8'));
  assert.equal(manifest.chatMediaIncluded, true);
  assert.equal(manifest.chatMediaCount, files.length);
  assert.equal(manifest.chatMediaManifest, 'chat-media-manifest.json');
  const index = join(out, manifest.chatMediaManifest);
  const original = await readFile(index);
  assert.equal(sha256(original), manifest.chatMediaManifestSha256);
  assert.deepEqual(new Set(JSON.parse(original).files), new Set(files));
  const restore = (...args) => run('restore', '--from', out, '--database', database, ...args);
  const inside = await restore('--chat-media-out', join(out, 'chat-media', 'nested'));
  assert.equal(inside.code, 1);
  assert.match(inside.stderr, /outside source directory/);
  const rejectCorruption = async () => {
    const result = await restore();
    assert.equal(result.code, 1);
    assert.match(result.stderr, /chat media verification failed/);
  };
  await writeFile(index, Buffer.concat([original, Buffer.from(' ')]));
  await rejectCorruption();
  await writeFile(index, original);
  const first = join(out, 'chat-media', files[0].path);
  await writeFile(first, Buffer.alloc(files[0].size));
  await rejectCorruption();
  await rm(first);
  await rejectCorruption();
  await writeFile(first, bytes[0]);
  const occupied = await restore('--chat-media-out', media);
  assert.equal(occupied.code, 1);
  assert.match(occupied.stderr, /overwrite refused/);
  const verifyOnly = await run('restore', '--from', out, '--database', database + '_db');
  assert.equal(verifyOnly.code, 0);
  assert.equal(JSON.parse(verifyOnly.stdout).chatMediaVerified, true);
  assert.equal(JSON.parse(verifyOnly.stdout).chatMediaRestored, false);
  const result = await restore('--chat-media-out', restored);
  assert.equal(result.code, 0);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.chatMediaVerified, true);
  assert.equal(receipt.chatMediaRestored, true);
  assert.equal(receipt.chatMediaCount, files.length);
  for (const [i, file] of files.entries()) {
    assert.deepEqual(await readFile(join(restored, file.path)), bytes[i]);
    assert.deepEqual(await readFile(join(media, file.path)), bytes[i]);
  }
}

test('ops script backs up synthetic data, restores only a new DB, and preserves bytes/source', { timeout: 180000 }, async () => {
  const id = randomUUID().replaceAll('-', '').slice(0, 12);
  const root = await mkdtemp(join(tmpdir(), 'trade-kit-ops-isolated-'));
  const cluster = join(root, 'cluster'); const socket = join(root, 'socket'); await mkdir(socket);
  const port = await freePort();
  const sourceName = `trade_kit_ops_source_${id}`;
  const targetName = `trade_kit_restore_ops_${id}`;
  const workspace = `ops-synthetic-${id}`;
  const uri = name => `postgresql://${encodeURIComponent(userInfo().username)}@127.0.0.1:${port}/${name}`;
  const report = { checkedAt: new Date().toISOString(), script: 'ops/backup.mjs', sourceDatabase: sourceName, targetDatabase: targetName, syntheticWorkspace: workspace, temporaryPort: port, businessDatabaseAccessed: false, applicationAdminCreated: false, passed: false, clusterStopped: false, temporaryFilesRemoved: false };
  let started = false; let source; let target; let admin;
  try {
    const init = await execute(join(pgBin, 'initdb'), ['-D', cluster, '--auth=trust', '--no-locale', '--encoding=UTF8'], {}, 90000);
    assert.equal(init.code, 0, 'isolated initdb failed');
    const start = await execute(join(pgBin, 'pg_ctl'), ['-D', cluster, '-l', join(root, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port} -k ${socket}`, '-w', 'start']);
    assert.equal(start.code, 0, 'isolated pg_ctl failed'); started = true;
    admin = new pg.Client({ connectionString: uri('postgres') }); await admin.connect();
    await admin.query(`CREATE DATABASE "${sourceName}"`); await admin.end(); admin = undefined;
    source = new pg.Client({ connectionString: uri(sourceName) }); await source.connect();
    await source.query(await readFile('server/migrations.sql', 'utf8'));
    await source.query('CREATE TABLE ops_recovery_probe(id integer PRIMARY KEY, label text NOT NULL, payload bytea NOT NULL)');
    const payload = Buffer.from([0, 255, 17, 128, 42, 10, 13, 0]);
    const other = Buffer.from('Synthetic Unicode probe：报价字段。', 'utf8');
    await source.query('INSERT INTO ops_recovery_probe VALUES($1,$2,$3),($4,$5,$6)', [1, 'synthetic-only-A', payload, 2, 'synthetic-only-B', other]);
    await source.query('INSERT INTO workspace_state VALUES($1,1,$2)', [workspace, { fixture: 'ops-only-synthetic', quotes: [] }]);
    const quoteId = 'ops-synthetic-quote';
    await source.query('INSERT INTO quote_revisions(workspace_id,quote_id,revision,content_hash,data) VALUES($1,$2,1,$3,$4)', [workspace, quoteId, sha256(other), { fixture: 'synthetic-only' }]);
    const assetHash = sha256(payload), exportId = randomUUID();
    await source.query("INSERT INTO assets(workspace_id,hash,mime,bytes) VALUES($1,$2,'image/png',$3)", [workspace, assetHash, payload]);
    await source.query("INSERT INTO asset_previews(workspace_id,asset_hash,version,metadata,bytes) VALUES($1,$2,'synthetic','{}',$3)", [workspace, assetHash, other]);
    await source.query("INSERT INTO pdf_exports(workspace_id,cache_key,id,quote_id,revision,manifest) VALUES($1,'synthetic',$2,$3,1,'{}')", [workspace, exportId, quoteId]);
    await source.query("INSERT INTO pdf_files(export_id,name,bytes) VALUES($1,'quote.pdf',$2)", [exportId, other]);
    for (const status of ['succeeded', 'failed', 'running', 'queued']) {
      await source.query(`INSERT INTO localizations(id,workspace_id,quote_id,revision,strategy,quote,entries,status,lease_token,lease_until,usage,error,model,created_at)
        VALUES($1,$2,$3,1,$4,$5,$6,$7,$8,now()-interval '10 minutes',$9,$10,'synthetic-model',now()-interval '10 minutes')`,
      [randomUUID(), workspace, quoteId, `ops-${status}`, { fixture: 'SECRET-CUSTOMER-CONTENT' }, JSON.stringify([{ path: 'product', source: '合成字段', text: 'Bản dịch thử', origin: 'manual' }]), status, status === 'running' ? randomUUID() : null, { input: 7, output: 3, requests: 1 }, status === 'failed' ? 'SECRET-ERROR-CONTENT' : null]);
    }
    await source.query("INSERT INTO translation_budgets(workspace_id,day_start,month_start,day_used,month_used) VALUES($1,(now() AT TIME ZONE 'UTC')::date,date_trunc('month',now() AT TIME ZONE 'UTC')::date,20,57)", [workspace]);
    const translationsBefore = (await source.query('SELECT * FROM localizations ORDER BY id')).rows;
    const budgetBefore = (await source.query('SELECT * FROM translation_budgets ORDER BY workspace_id')).rows;
    const before = (await source.query('SELECT * FROM ops_recovery_probe ORDER BY id')).rows;
    const env = { DATABASE_URL: uri(sourceName), QUOTE_DATABASE_URL_FILE: '', QUOTE_PG_BIN: pgBin, QUOTE_WORKSPACE_ID: workspace,
      QUOTE_CHAT_MEDIA_ROOT: '', QUOTE_OPEN_ACCESS: '', QUOTE_SECURE_COOKIE: '', QUOTE_GEMINI_DAILY_LIMIT: '20', QUOTE_GEMINI_MONTHLY_LIMIT: '200' };
    // Use the real Store save/patch path. The snapshot deliberately retains revision 1,
    // while quote_heads points at the newer revision 2 before the full database backup.
    const pointerQuoteId = 'ops-head-synthetic-quote';
    const patchedSource = await execute(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import { Store } from './server/store.ts';
      import { createQuote } from './src/domain.ts';
      import { seed } from './src/seed.fixture.ts';
      const db = new Store();
      try {
        const company = Object.fromEntries(['name','address','contact','phone','zalo','email','partner','partnerAddress'].map(k=>[k,k==='name'?'OPS synthetic company':'']));
        const template = structuredClone(seed().templates[0]); template.id='ops-head-template'; template.name='OPS synthetic template';
        const q = createQuote(template,company,[]); q.id='${pointerQuoteId}'; q.customer='ops-original';
        await db.save(1,{version:1,company,templates:[template],quotes:[q]});
        const patched = {...q,revision:2,customer:'ops-patched',updated:'2026-10-13T00:01:00.000Z',previewRevision:0};
        await db.patchQuote(q.id,1,patched,'admin');
        const metadataUpdated = {...patched,updated:'2026-10-13T00:02:00.000Z',previewRevision:2};
        const patch = await db.patchQuote(q.id,2,metadataUpdated,'admin');
        const state = await db.state();
        assert.equal(state.data.quotes[0].revision,2); assert.equal(state.data.quotes[0].customer,'ops-patched');
        assert.equal(state.data.quotes[0].updated,metadataUpdated.updated); assert.equal(state.data.quotes[0].previewRevision,2);
        const frozen = (await db.pool.query('SELECT data FROM quote_revisions WHERE quote_id=$1 AND revision=2',[q.id])).rows[0].data;
        assert.equal(frozen.updated,patched.updated); assert.equal(frozen.previewRevision,0);
        const raw = (await db.pool.query('SELECT data FROM workspace_state')).rows[0].data;
        assert.equal(raw.quotes[0].revision,1); assert.equal(raw.quotes[0].customer,'ops-original');
        console.log(JSON.stringify({snapshotRevision:1,currentQuoteRevision:2,workspaceRevision:patch.workspaceRevision,realPatchUsed:true,metadataOnlyPatchUsed:true,metadataOverlayVerified:true}));
      } finally {await db.close();}
    `], env);
    assert.equal(patchedSource.code, 0, 'real Store source save/patch failed');
    const sourcePatchReceipt = JSON.parse(patchedSource.stdout);
    const headsBefore = (await source.query('SELECT * FROM quote_heads ORDER BY workspace_id,quote_id')).rows;
    assert.equal(headsBefore.length, 1); assert.equal(Number(headsBefore[0].revision), 2);
    const out = join(root, 'new-backup');
    const legacy = join(root, 'synthetic-legacy'); await mkdir(legacy);
    await writeFile(join(legacy, 'fixture.bin'), other);
    const backup = await execute(process.execPath, ['ops/backup.mjs', 'backup', '--out', out, '--legacy-root', legacy], env);
    assert.equal(backup.code, 0, 'actual ops backup failed'); assert.equal(JSON.parse(backup.stdout).backupComplete, true);
    await access(join(out, 'COMPLETE'));
    const manifest = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8'));
    assert.deepEqual(Object.keys(manifest).sort(), ['createdAt', 'dump', 'format', 'legacyFilesIncluded', 'sha256']);
    assert.equal(manifest.format, 1);
    assert.equal(sha256(await readFile(join(out, 'database.dump'))), manifest.sha256);
    assert.deepEqual(await readFile(join(out, 'legacy-pdf', 'fixture.bin')), other);
    assert.deepEqual(await readFile(join(legacy, 'fixture.bin')), other);
    await mediaDrill(root, env, targetName + '_media', [payload, other]);
    report.backup = { exitCode: backup.code, completeMarker: true, checksumVerified: true, syntheticLegacyBytesCopied: true, receipt: JSON.parse(backup.stdout) };
    const restore = await execute(process.execPath, ['ops/backup.mjs', 'restore', '--from', out, '--database', targetName], env);
    assert.equal(restore.code, 0, 'actual ops restore failed'); assert.equal(JSON.parse(restore.stdout).restored, true);
    target = new pg.Client({ connectionString: uri(targetName) }); await target.connect();
    const restored = (await target.query('SELECT * FROM ops_recovery_probe ORDER BY id')).rows;
    assert.deepEqual(restored, before, 'rows and binary payload changed');
    assert.deepEqual((await source.query('SELECT * FROM ops_recovery_probe ORDER BY id')).rows, before, 'source changed');
    assert.deepEqual((await target.query('SELECT revision,data FROM workspace_state WHERE workspace_id=$1', [workspace])).rows, (await source.query('SELECT revision,data FROM workspace_state WHERE workspace_id=$1', [workspace])).rows);
    assert.deepEqual((await target.query('SELECT * FROM quote_heads ORDER BY workspace_id,quote_id')).rows, headsBefore, 'current quote pointers changed in restore');
    const pointerConsistency = (await target.query(`SELECT count(*)::integer AS missing FROM quote_heads h
      LEFT JOIN quote_revisions r ON r.workspace_id=h.workspace_id AND r.quote_id=h.quote_id AND r.revision=h.revision
      WHERE r.quote_id IS NULL`)).rows[0];
    assert.equal(pointerConsistency.missing, 0, 'restored pointer references a missing quote revision');
    const restoredState = await execute(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
      import assert from 'node:assert/strict'; import { Store } from './server/store.ts';
      const db = new Store();
      try {
        // A new process runs the migration again. ON CONFLICT DO NOTHING must
        // preserve revision 2 even though workspace JSON still contains revision 1.
        const state = await db.state(); const quote = state.data.quotes.find(q=>q.id==='${pointerQuoteId}');
        assert.equal(quote.revision,2); assert.equal(quote.customer,'ops-patched');
        assert.equal(quote.updated,'2026-10-13T00:02:00.000Z'); assert.equal(quote.previewRevision,2);
        const single = await db.quote('${pointerQuoteId}'); assert.deepEqual(single.quote,quote);
        const snapshot = (await db.pool.query('SELECT data FROM workspace_state')).rows[0].data;
        assert.equal(snapshot.quotes[0].revision,1); assert.equal(snapshot.quotes[0].customer,'ops-original');
        console.log(JSON.stringify({snapshotRevision:1,currentQuoteRevision:quote.revision,workspaceRevision:state.revision,stateAndQuoteEqual:true,migrationPreservedHead:true,metadataOverlayPreserved:true}));
      } finally {await db.close();}
    `], { ...env, DATABASE_URL: uri(targetName) });
    assert.equal(restoredState.code, 0, 'restored Store.state did not overlay the patched quote revision');
    const restoredStateReceipt = JSON.parse(restoredState.stdout);
    assert.equal(restoredStateReceipt.workspaceRevision, sourcePatchReceipt.workspaceRevision);
    assert.deepEqual((await target.query('SELECT * FROM quote_heads ORDER BY workspace_id,quote_id')).rows, headsBefore, 'migration regressed current pointer');
    assert.deepEqual((await source.query('SELECT * FROM quote_heads ORDER BY workspace_id,quote_id')).rows, headsBefore, 'restore changed source pointer');
    report.quoteHeadsRestore = { pointersEqual: true, referencedRevisionsPresent: true, sourcePatch: sourcePatchReceipt, restoredState: restoredStateReceipt, sourceUnchanged: true };
    assert.deepEqual((await target.query('SELECT * FROM localizations ORDER BY id')).rows, translationsBefore, 'translation fields, manual text, leases or usage changed');
    assert.deepEqual((await target.query('SELECT * FROM translation_budgets ORDER BY workspace_id')).rows, budgetBefore, 'durable budget changed');
    assert.deepEqual((await source.query('SELECT * FROM localizations ORDER BY id')).rows, translationsBefore, 'source translations changed');
    assert.deepEqual((await source.query('SELECT * FROM translation_budgets ORDER BY workspace_id')).rows, budgetBefore, 'source budget changed');
    assert.deepEqual((await target.query('SELECT bytes FROM assets WHERE workspace_id=$1 AND hash=$2', [workspace, assetHash])).rows[0].bytes, payload);
    assert.deepEqual((await target.query('SELECT bytes FROM asset_previews WHERE workspace_id=$1 AND asset_hash=$2', [workspace, assetHash])).rows[0].bytes, other);
    assert.deepEqual((await target.query("SELECT bytes FROM pdf_files WHERE export_id=$1 AND name='quote.pdf'", [exportId])).rows[0].bytes, other);
    report.translationRestore = { allFourStatusesEqual: true, manualEntriesEqual: true, partialUsageEqual: true, leasesEqual: true, durableBudgetEqual: true, sourceUnchanged: true };
    const counts = (await source.query("SELECT count(*)::integer AS count FROM information_schema.tables WHERE table_schema='public'")).rows[0].count;
    const restoredCounts = (await target.query("SELECT count(*)::integer AS count FROM information_schema.tables WHERE table_schema='public'")).rows[0].count;
    assert.equal(restoredCounts, counts);
    const repeat = await execute(process.execPath, ['ops/backup.mjs', 'restore', '--from', out, '--database', targetName], env);
    assert.equal(repeat.code, 1); assert.match(repeat.stderr, /target database already exists/);
    assert.deepEqual((await target.query('SELECT * FROM ops_recovery_probe ORDER BY id')).rows, before, 'repeat restore modified target');
    report.restore = { exitCode: restore.code, receipt: JSON.parse(restore.stdout), probeRows: restored.length, binarySha256: restored.map(row => sha256(row.payload)), workspaceSnapshotEqual: true, originalAssetPreviewAndPdfBytesEqual: true, sourceUnchanged: true, publicTableCount: counts, existingTargetRefused: true };
    // Real read-only monitoring against the synthetic workspace, including SQL warning branches.
    const member = randomUUID(), account = randomUUID(), thread = randomUUID(), message = randomUUID();
    await target.query("INSERT INTO members(id,workspace_id,name,role,password_hash) VALUES($1,$2,'synthetic','member','unused')", [member, workspace]);
    await target.query("INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid) VALUES($1,$2,$3,'synthetic')", [account, workspace, member]);
    await target.query("INSERT INTO chat_threads(id,workspace_id,wa_account_id,peer_jid) VALUES($1,$2,$3,'synthetic')", [thread, workspace, account]);
    await target.query("INSERT INTO chat_messages(id,workspace_id,thread_id,wa_account_id,direction,sent_at) VALUES($1,$2,$3,$4,'in',now())", [message, workspace, thread, account]);
    await target.query(`INSERT INTO chat_media(id,workspace_id,wa_account_id,message_id,status,sha256,filename)
      VALUES($1,$2,$3,$4,'uploaded',$5,'SECRET-MEDIA-NAME'), ($6,$2,$3,$4,'pending',NULL,'')`,
    [randomUUID(), workspace, account, message, assetHash, randomUUID()]);
    await target.query("INSERT INTO pdf_jobs(id,workspace_id,cache_key,quote_id,revision,quote,renderer_hash,status,created_at) VALUES($1,$2,'ops-test-key',$3,1,$4,'synthetic-fingerprint','queued',now()-interval '10 minutes')", [randomUUID(), workspace, quoteId, { fixture: 'synthetic-only' }]);
    const check = await execute(process.execPath, ['ops/check.mjs', '--db-only'], { ...env, DATABASE_URL: uri(targetName) });
    assert.equal(check.code, 2); const result = JSON.parse(check.stdout); assert.equal(result.database.readOnlyTransaction, true);
    assert.deepEqual(result.warnings, ['QUEUE_BACKLOG', 'TRANSLATION_FAILED_JOBS_PRESENT', 'TRANSLATION_QUEUE_BACKLOG', 'TRANSLATION_EXPIRED_JOB_LEASE', 'TRANSLATION_BUDGET_BLOCKED']);
    assert.doesNotMatch(check.stdout + check.stderr, /SECRET-CUSTOMER-CONTENT|SECRET-ERROR-CONTENT|Bản dịch thử|SECRET-MEDIA-NAME/);
    assert.deepEqual(result.database.chat, { accounts: 1, uploadedAttachments: 1 });
    assert.equal(result.database.translations.recorded_requests, '4');
    assert.equal(result.database.translationBudget.dailyUsed, 20);
    assert.equal(result.database.translationBudget.monthlyUsed, 57);
    assert.equal(result.database.storage.original_assets, 1);
    assert.equal(result.database.storage.original_asset_bytes, String(payload.length));
    assert.equal(result.database.storage.asset_preview_bytes, String(other.length));
    assert.equal(result.database.storage.pdf_exports, 1);
    assert.equal(result.database.storage.pdf_file_bytes, String(other.length));
    assert.deepEqual((await target.query('SELECT * FROM localizations ORDER BY id')).rows, translationsBefore, 'monitor mutated translation rows');
    assert.deepEqual((await target.query('SELECT * FROM translation_budgets ORDER BY workspace_id')).rows, budgetBefore, 'monitor mutated budget');
    const otherSpace = await execute(process.execPath, ['ops/check.mjs', '--db-only'], { ...env, DATABASE_URL: uri(targetName), QUOTE_WORKSPACE_ID: 'other-empty-synthetic' });
    assert.equal(otherSpace.code, 0); const emptyResult = JSON.parse(otherSpace.stdout);
    assert.deepEqual(emptyResult.database.chat, { accounts: 0, uploadedAttachments: 0 });
    await target.query('ALTER TABLE chat_media RENAME TO old_chat_media; ALTER TABLE wa_accounts RENAME TO old_wa_accounts');
    const older = await execute(process.execPath, ['ops/check.mjs', '--db-only'], { ...env, DATABASE_URL: uri(targetName), QUOTE_WORKSPACE_ID: 'other-empty-synthetic' });
    assert.equal(older.code, 0);
    assert.deepEqual(JSON.parse(older.stdout).database.chat, { accounts: null, uploadedAttachments: null });
    assert.equal(emptyResult.database.translations.failed, 0); assert.equal(emptyResult.database.translationBudget.rowPresent, false);
    assert.equal(emptyResult.database.storage.original_asset_bytes, '0'); assert.equal(emptyResult.database.storage.pdf_file_bytes, '0');
    assert.deepEqual((await target.query('SELECT * FROM translation_budgets ORDER BY workspace_id')).rows, budgetBefore);
    // A monitor reports zero for elapsed UTC periods but must preserve the stored historical counters.
    await target.query("UPDATE translation_budgets SET day_start='2000-01-01',month_start='2000-01-01' WHERE workspace_id=$1", [workspace]);
    const oldCounter = (await target.query('SELECT * FROM translation_budgets ORDER BY workspace_id')).rows;
    const elapsed = await execute(process.execPath, ['ops/check.mjs', '--db-only'], { ...env, DATABASE_URL: uri(targetName) });
    const elapsedResult = JSON.parse(elapsed.stdout);
    assert.equal(elapsedResult.database.translationBudget.dailyUsed, 0); assert.equal(elapsedResult.database.translationBudget.monthlyUsed, 0);
    assert.deepEqual((await target.query('SELECT * FROM translation_budgets ORDER BY workspace_id')).rows, oldCounter);
    // Schema probe must not cause application migrations, even on a fresh database.
    admin = new pg.Client({ connectionString: uri('postgres') }); await admin.connect();
    const emptyName = `trade_kit_ops_empty_${id}`; await admin.query(`CREATE DATABASE "${emptyName}"`);
    const missing = await execute(process.execPath, ['ops/check.mjs', '--db-only'], { ...env, DATABASE_URL: uri(emptyName) });
    assert.equal(missing.code, 1); assert.equal(JSON.parse(missing.stdout).database.error, 'SCHEMA_NOT_INITIALIZED');
    const fresh = new pg.Client({ connectionString: uri(emptyName) }); await fresh.connect();
    try { assert.equal((await fresh.query("SELECT count(*)::integer AS n FROM pg_tables WHERE schemaname='public'")).rows[0].n, 0); } finally { await fresh.end(); }
    report.readOnlyBacklogCheck = { exitCode: check.code, readOnlyTransaction: true, queued: result.database.jobs.queued, translations: result.database.translations, budget: result.database.translationBudget, storage: result.database.storage, warnings: result.warnings, rowsUnchanged: true, elapsedPeriodsProjectedWithoutWrites: true, emptyWorkspaceNotCreated: true, emptyDatabaseNotInitialized: true, secretsHidden: true };
    report.passed = true;
  } finally {
    await source?.end().catch(() => {}); await target?.end().catch(() => {}); await admin?.end().catch(() => {});
    if (started) {
      const stop = await execute(join(pgBin, 'pg_ctl'), ['-D', cluster, '-m', 'fast', '-w', 'stop']);
      report.clusterStopped = stop.code === 0;
    }
    if (!started || report.clusterStopped) { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); report.temporaryFilesRemoved = true; }
    report.passed &&= report.clusterStopped && report.temporaryFilesRemoved;
    await writeFile('ops/backup-restore-acceptance.json', JSON.stringify(report, null, 2));
  }
  assert.equal(report.passed, true, 'isolated cluster cleanup failed');
});

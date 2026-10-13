// Migration and storage compatibility checks in one synthetic workspace only.
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import pg from 'pg';
import {fixture} from '../persistence/fixtures.mjs';
import {verifyDatabase} from '../persistence/isolation.mjs';
await verifyDatabase();process.env.QUOTE_WORKSPACE_ID='independent-heads-migration';
const {Store,store:moduleStore,quoteHash,workspaceId}=await import('../../server/store.ts');
assert.equal(workspaceId,'independent-heads-migration');
const db=new pg.Client({connectionString:process.env.DATABASE_URL});await db.connect();
const instances=[],results=[];
function instance(){const s=new Store(process.env.DATABASE_URL);instances.push(s);return s;}
async function check(name,fn){try{await fn();results.push({name,status:'passed'});}catch(e){results.push({name,status:'failed',error:e.stack});}}
const original=fixture({complete:true});original.quotes[0].id='heads-legacy-a';
const second=structuredClone(original.quotes[0]);second.id='heads-legacy-b';second.customer='第二份旧报价';original.quotes.push(second);
const live=instance();
try{
 // The launcher has created the schema. Simulate pre-head legacy rows with no pointers.
 await db.query('INSERT INTO workspace_state(workspace_id,revision,data) VALUES($1,7,$2)',[workspaceId,original]);
 for(const q of original.quotes)await db.query('INSERT INTO quote_revisions(workspace_id,quote_id,revision,content_hash,data) VALUES($1,$2,$3,$4,$5)',[workspaceId,q.id,q.revision,quoteHash(q),q]);
 await check('legacy migration backfills heads and state/quote agree',async()=>{
  assert.equal((await db.query('SELECT count(*)::int AS n FROM quote_heads WHERE workspace_id=$1',[workspaceId])).rows[0].n,0);
  assert.deepEqual(await live.state(),{revision:7,data:original});
  for(const q of original.quotes)assert.deepEqual(await live.quote(q.id),{quote:q,workspaceRevision:7});
  assert.deepEqual((await db.query('SELECT quote_id,revision::int FROM quote_heads WHERE workspace_id=$1 ORDER BY quote_id',[workspaceId])).rows,[{quote_id:original.quotes[0].id,revision:1},{quote_id:second.id,revision:1}]);
 });
 const patched=structuredClone(original.quotes[0]);patched.revision=2;patched.customer='PATCH 后客户';
 await check('PATCH updates current quote without rewriting legacy JSON',async()=>{
  assert.deepEqual((await live.patchQuote(patched.id,1,patched,'admin')).quote,patched);
  assert.deepEqual((await live.state()).data.quotes[0],patched);assert.deepEqual((await live.quote(patched.id)).quote,patched);
  assert.deepEqual((await db.query('SELECT data FROM workspace_state WHERE workspace_id=$1',[workspaceId])).rows[0].data,original);
 });
 await check('new Store migration cannot roll current head back to legacy JSON',async()=>{
  const reopened=instance();assert.deepEqual((await reopened.state()).data.quotes[0],patched);assert.equal((await reopened.quote(patched.id)).quote.revision,2);
  assert.equal((await db.query('SELECT revision::int FROM quote_heads WHERE workspace_id=$1 AND quote_id=$2',[workspaceId,patched.id])).rows[0].revision,2);
 });
 await check('stale full save returns 409; latest full save retains PATCH',async()=>{
  await assert.rejects(live.save(7,original),e=>e.status===409);
  const fresh=await live.state();fresh.data.company.contact='最新公司联系人';fresh.data.quotes.reverse();
  const saved=await live.save(fresh.revision,fresh.data);assert.deepEqual(await live.state(),saved);
  assert.deepEqual((await live.quote(patched.id)).quote,patched);
  assert.deepEqual(saved.data.quotes.map(q=>q.id),[second.id,patched.id]);
 });
 await check('full save changes one quote and removes only deleted current head',async()=>{
  const before=await live.state();const q=before.data.quotes.find(q=>q.id===patched.id);q.revision++;q.customer='整单保存后客户';before.data.quotes=[q];
  await live.save(before.revision,before.data);assert.deepEqual((await live.quote(q.id)).quote,q);await assert.rejects(live.quote(second.id),e=>e.status===404);
  assert.deepEqual((await db.query('SELECT quote_id,revision::int FROM quote_heads WHERE workspace_id=$1',[workspaceId])).rows,[{quote_id:q.id,revision:3}]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM quote_revisions WHERE workspace_id=$1 AND quote_id=$2',[workspaceId,second.id])).rows[0].n,1);
  const reopened=instance();assert.deepEqual((await reopened.state()).data.quotes,[q]);await assert.rejects(reopened.quote(second.id),e=>e.status===404);
 });
 await check('same-revision metadata survives PATCH/full save/re-migration; history unchanged',async()=>{
  const current=(await live.state()).data.quotes[0];const changed={...structuredClone(current),previewRevision:current.revision,updated:'2026-10-13T16:00:00.000Z'};
  const historyBefore=(await db.query('SELECT content_hash,data FROM quote_revisions WHERE workspace_id=$1 AND quote_id=$2 AND revision=$3',[workspaceId,current.id,current.revision])).rows[0];
  assert.equal(quoteHash(changed),quoteHash(current));await live.patchQuote(current.id,current.revision,changed,'admin');
  assert.deepEqual((await live.quote(current.id)).quote,changed);assert.deepEqual((await live.state()).data.quotes[0],changed);
  const afterPatch=instance();assert.deepEqual((await afterPatch.quote(current.id)).quote,changed);assert.deepEqual((await afterPatch.state()).data.quotes[0],changed);
  const fresh=await live.state();const savedMetadata={...changed,previewRevision:0,updated:'2026-10-13T16:01:00.000Z'};fresh.data.quotes[0]=savedMetadata;await live.save(fresh.revision,fresh.data);
  assert.deepEqual((await live.quote(current.id)).quote,savedMetadata);assert.deepEqual((await live.state()).data.quotes[0],savedMetadata);
  const afterSave=instance();assert.deepEqual((await afterSave.quote(current.id)).quote,savedMetadata);assert.deepEqual((await afterSave.state()).data.quotes[0],savedMetadata);
  const historyAfter=(await db.query('SELECT content_hash,data FROM quote_revisions WHERE workspace_id=$1 AND quote_id=$2 AND revision=$3',[workspaceId,current.id,current.revision])).rows[0];assert.deepEqual(historyAfter,historyBefore);
 });
 await check('full save empty quotes removes heads without losing history',async()=>{
  const current=await live.state();current.data.quotes=[];await live.save(current.revision,current.data);assert.deepEqual((await live.state()).data.quotes,[]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM quote_heads WHERE workspace_id=$1',[workspaceId])).rows[0].n,0);
  const reopened=instance();assert.deepEqual((await reopened.state()).data.quotes,[]);await assert.rejects(reopened.quote(patched.id),e=>e.status===404);
 });
 await check('leave active metadata differing from legacy JSON for real PG/API restart check',async()=>{
  const fresh=await live.state();const sentinel=structuredClone(original.quotes[0]);sentinel.id='heads-restart-sentinel';fresh.data.quotes=[sentinel];await live.save(fresh.revision,fresh.data);
  const current={...sentinel,previewRevision:1,updated:'2026-10-13T16:03:00.000Z'};await live.patchQuote(sentinel.id,1,current,'admin');
  const raw=(await db.query('SELECT data FROM workspace_state WHERE workspace_id=$1',[workspaceId])).rows[0].data;assert.deepEqual(raw.quotes[0],sentinel);assert.deepEqual((await live.quote(sentinel.id)).quote,current);
 });
}catch(e){results.push({name:'heads setup',status:'failed',error:e.stack});}
finally{
 await Promise.all(instances.map(s=>s.close()));await moduleStore.close();await db.end();
 await writeFile(join(process.env.PERSISTENCE_TEST_EVIDENCE,'heads-results.json'),JSON.stringify({workspaceId,syntheticLegacy:true,results},null,2));console.log(JSON.stringify(results,null,2));
}
process.exitCode=results.some(r=>r.status==='failed')?1:0;

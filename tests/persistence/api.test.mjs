import {verifyTarget} from './isolation.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fixture } from './fixtures.mjs';

// Only the isolated launcher may enable writes. Never use the user's running server.
const origin = process.env.PERSISTENCE_TEST_ORIGIN;
const enabled = process.env.PERSISTENCE_TEST_ISOLATED === 'yes' && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin || '');
async function request(path, method = 'GET', body) {
  await verifyTarget(origin);const response = await fetch(`${origin}${path}`, {method,headers:{...(body?{'Content-Type':'application/json'}:{}),Cookie:process.env.PERSISTENCE_TEST_COOKIE||''},body:body?JSON.stringify(body):undefined});
  const data = await response.json();
  if(response.status===202 && path==='/api/pdf'){
    for(let i=0;i<150;i++){await new Promise(r=>setTimeout(r,100));const r=await fetch(`${origin}/api/jobs/${data.jobId}`,{headers:{Cookie:process.env.PERSISTENCE_TEST_COOKIE||''}});assert.equal(r.status,200);const job=await r.json();if(job.status==='succeeded')return {status:200,data:job.result};if(job.status==='failed')throw new Error(job.error);}
    throw new Error('PDF job did not finish in 15 seconds');
  }
  return {status:response.status,data};
}
const put = (baseRevision, data) => request('/api/state','PUT',{baseRevision,data});
const hash = b => createHash('sha256').update(b).digest('hex');

test('isolated persistence HTTP contract', {skip:!enabled}, async t => {
  const empty = await request('/api/state');
  assert.equal(empty.status,200);assert.equal(empty.data.data,null);assert.equal(empty.data.revision,0);
  let revision = 0;
  await t.test('save structurally valid incomplete draft without export requirements', async () => {
    const draft = fixture(); const saved = await put(0,draft);
    assert.equal(saved.status,200);assert.ok(saved.data.revision>0);assert.deepEqual(saved.data.data,draft);
    revision=saved.data.revision;assert.deepEqual((await request('/api/state')).data,saved.data);
  });
  await t.test('reject malformed nested values without changing current data', async () => {
    const before = (await request('/api/state')).data;
    const invalid = [null,{}, {...fixture(),quotes:'wrong'}, {...fixture(),company:null}];
    const nested=fixture();nested.quotes[0].schemes[0].products[0].extras=null;invalid.push(nested);
    const badImage=fixture();badImage.quotes[0].schemes[0].products[0].image='data:image/png;base64,not-an-image';invalid.push(badImage);
    for(const data of invalid){assert.equal((await put(revision,data)).status,400);assert.deepEqual((await request('/api/state')).data,before);}
  });
  await t.test('parallel same-base writes produce one success and one conflict', async () => {
    const a=fixture(),b=fixture();a.quotes[0].customer='并发甲';b.quotes[0].customer='并发乙';a.quotes[0].revision=2;b.quotes[0].revision=2;
    const results=await Promise.all([put(revision,a),put(revision,b)]);
    assert.deepEqual(results.map(x=>x.status).sort(),[200,409]);
    const winner=results.find(x=>x.status===200).data;assert.deepEqual((await request('/api/state')).data,winner);revision=winner.revision;
  });
  await t.test('stale write never overwrites winner',async()=>{
    const before=(await request('/api/state')).data;assert.equal((await put(0,fixture())).status,409);assert.deepEqual((await request('/api/state')).data,before);
  });
  await t.test('immutable saved quote revision', async()=>{
    const before=(await request('/api/state')).data;const changed=structuredClone(before.data);changed.quotes[0].customer='非法覆盖同修订';
    assert.equal((await put(revision,changed)).status,409);assert.deepEqual((await request('/api/state')).data,before);
    const history=await request('/api/quotes/acceptance-quote/revisions');assert.equal(history.status,200);assert.deepEqual(history.data.revisions.map(x=>x.revision).sort(),[1,2]);
  });
  await t.test('unknown quote history is empty',async()=>{const r=await request('/api/quotes/unknown-acceptance/exports');assert.equal(r.status,200);assert.deepEqual(r.data,{exports:[]});});
  await t.test('PDF snapshots, repeated export, changed content and historical bytes', {skip:process.env.PERSISTENCE_TEST_PDF !== 'yes'}, async () => {
    const data=fixture({complete:true});data.quotes[0].revision=3;const saved=await put(revision,data);assert.equal(saved.status,200);revision=saved.data.revision;
    const q=data.quotes[0];const first=await request('/api/pdf','POST',q);assert.equal(first.status,200);
    const bytes=Buffer.from(await (await fetch(`${origin}${first.data.url}`,{headers:{Cookie:process.env.PERSISTENCE_TEST_COOKIE||''}})).arrayBuffer());assert.equal(bytes.subarray(0,5).toString(),'%PDF-');assert.equal(hash(bytes),first.data.sha256);assert.ok(first.data.rendererVersion);
    const repeated=await request('/api/pdf','POST',q);assert.equal(repeated.status,200);assert.equal(repeated.data.id,first.data.id);
    const changed=structuredClone(q);changed.customer='同修订不同内容';
    const collision=await request('/api/pdf','POST',changed);
    // Either reject immutable revision conflict or create an independent content snapshot.
    assert.equal(collision.status,409);
    q.revision=4;q.customer='第二修订客户';const update=await put(revision,data);assert.equal(update.status,200);revision=update.data.revision;
    const second=await request('/api/pdf','POST',q);assert.equal(second.status,200);assert.notEqual(second.data.id,first.data.id);
    assert.equal(hash(Buffer.from(await (await fetch(`${origin}${first.data.url}`,{headers:{Cookie:process.env.PERSISTENCE_TEST_COOKIE||''}})).arrayBuffer())),first.data.sha256);
    const history=await request(`/api/quotes/${q.id}/exports`);assert.equal(history.status,200);assert.ok(history.data.exports.some(x=>x.id===first.data.id));assert.ok(history.data.exports.some(x=>x.id===second.data.id));
  });
});

import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {fixture} from '../persistence/fixtures.mjs';
import {verifyTarget,verifyDatabase} from '../persistence/isolation.mjs';
await verifyDatabase();const root=process.env.PERSISTENCE_TEST_EVIDENCE,origin=process.env.PERSISTENCE_TEST_ORIGIN;
const project=fileURLToPath(new URL('../../',import.meta.url));let worker;const results=[];let logs='';
async function api(path,method='GET',body,cookie=process.env.PERSISTENCE_TEST_COOKIE,target=origin){await verifyTarget(target);const r=await fetch(target+path,{method,headers:{Cookie:cookie,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(15000)});return {status:r.status,data:await r.json()};}
async function control(mode){await writeFile(join(root,'translation-control.json'),JSON.stringify({mode}));}
async function calls(){try{return (await readFile(join(root,'controlled-model-calls.jsonl'),'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);}catch{return [];}}
function start(){const p=spawn(process.execPath,['--experimental-strip-types',join(project,'tests/closeout/controlled-worker.mjs')],{cwd:root,env:process.env,stdio:['ignore','pipe','pipe']});for(const s of [p.stdout,p.stderr])s.on('data',b=>logs+=b);worker=p;return p;}
async function stop(signal='SIGTERM'){if(worker?.exitCode===null&&worker.signalCode===null){worker.kill(signal);await new Promise(r=>worker.once('exit',r));}worker=null;}
async function wait(id,status){const end=Date.now()+15000;while(Date.now()<end){const r=await api('/api/localizations/'+id);assert.equal(r.status,200);if(r.data.status===status)return r.data;await new Promise(r=>setTimeout(r,100));}throw new Error('Localization did not reach '+status);}
const db=new pg.Client({connectionString:process.env.DATABASE_URL});await db.connect();
try{
 let state=(await api('/api/state')).data;const q=fixture({complete:true}).quotes[0];q.id='closeout-translation';q.number='QA-CONTROLLED-TRANSLATION';state.data.quotes.push(q);assert.equal((await api('/api/state','PUT',{baseRevision:state.revision,data:state.data})).status,200);
 await control('hold');const queued=await Promise.all([api(`/api/quotes/${q.id}/localization`,'POST',{revision:1}),api(`/api/quotes/${q.id}/localization`,'POST',{revision:1})]);assert.equal(queued[0].status,200);assert.equal(queued[0].data.id,queued[1].data.id);const id=queued[0].data.id;start();await wait(id,'running');
 const deadline=Date.now()+10000;while(!(await calls()).length&&Date.now()<deadline)await new Promise(r=>setTimeout(r,50));assert.equal((await calls()).length,1);await stop('SIGKILL');
 // Accelerate only the owned test DB lease deadline; production code retains its 120 s lease.
 await db.query("UPDATE localizations SET lease_until=now()-interval '1 second' WHERE id=$1 AND workspace_id=$2",[id,process.env.QUOTE_WORKSPACE_ID]);
 await control('ok');start();const failed=await wait(id,'failed');assert.match(failed.error,/中断/);await new Promise(r=>setTimeout(r,650));assert.equal((await calls()).length,1);assert.deepEqual((await api(`/api/quotes/${q.id}`)).data.quote,q);results.push({name:'SIGKILL then expired lease requires explicit retry',status:'passed',productionLeaseSeconds:120,testLeaseExpiryAccelerated:true,modelCallsAfterRestart:1});
 assert.equal((await api(`/api/quotes/${q.id}/localization`,'POST',{revision:1})).status,200);const completed=await wait(id,'succeeded');const count=(await calls()).length;assert.equal(count,2);
 assert.equal((await api(`/api/quotes/${q.id}/localization`,'POST',{revision:1})).data.id,id);await new Promise(r=>setTimeout(r,650));assert.equal((await calls()).length,count);results.push({name:'explicit retry and unchanged localization cache',status:'passed',entries:completed.entries.length});
 assert.equal((await api('/api/localizations/'+id,'GET',undefined,'')).status,401);
 const login=await api('/api/login','POST',{name:'Foreign Admin',password:'Acceptance-Foreign-2026'},'',process.env.PERSISTENCE_TEST_OTHER_ORIGIN);assert.equal(login.status,200);
 // Use a valid foreign cookie obtained from the explicit isolated login.
 const response=await fetch(process.env.PERSISTENCE_TEST_OTHER_ORIGIN+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Foreign Admin',password:'Acceptance-Foreign-2026'})});assert.equal(response.status,200);const foreignCookie=response.headers.get('set-cookie').split(';')[0];
 assert.equal((await api('/api/localizations/'+id,'GET',undefined,foreignCookie,process.env.PERSISTENCE_TEST_OTHER_ORIGIN)).status,404);
 assert.equal((await api('/api/localizations/'+id,'PATCH',{version:completed.version,edits:[]},foreignCookie,process.env.PERSISTENCE_TEST_OTHER_ORIGIN)).status,404);results.push({name:'anonymous and foreign localization denied',status:'passed'});
 // A failed job can be completed manually without another external request.
 const missing=completed.entries.find(e=>e.mode==='translate'&&!e.fixed);assert.ok(missing);
 await db.query("UPDATE localizations SET status='failed',entries=$2,error='controlled failure' WHERE id=$1",[id,JSON.stringify(completed.entries.filter(e=>e.id!==missing.id))]);
 const beforeManual=(await calls()).length;
 const repaired=await api('/api/localizations/'+id,'PATCH',{version:completed.version,edits:[{id:missing.id,text:missing.text}]});
 assert.equal(repaired.status,200);assert.equal(repaired.data.status,'succeeded');assert.equal((await calls()).length,beforeManual);
 results.push({name:'failed translation accepts manual completion without billing another request',status:'passed'});
 let revised=structuredClone(q);revised.revision=2;revised.schemes[0].products[0].name='新的受控产品';assert.equal((await api(`/api/quotes/${q.id}`,'PATCH',{baseRevision:1,quote:revised})).status,200);await control('fail');const retry=(await api(`/api/quotes/${q.id}/localization`,'POST',{revision:2})).data;await wait(retry.id,'failed');const failCount=(await calls()).length;await new Promise(r=>setTimeout(r,650));assert.equal((await calls()).length,failCount);assert.deepEqual((await api(`/api/quotes/${q.id}`)).data.quote,revised);
 await control('ok');assert.equal((await api(`/api/quotes/${q.id}/localization`,'POST',{revision:2})).status,200);await wait(retry.id,'succeeded');results.push({name:'503 stops automatic retry and preserves source; explicit retry recovers',status:'passed'});
 await stop();start();const afterRestart=(await calls()).length;assert.equal((await api(`/api/quotes/${q.id}/localization`,'POST',{revision:2})).data.id,retry.id);await new Promise(r=>setTimeout(r,650));assert.equal((await calls()).length,afterRestart);results.push({name:'cache persists across translation worker restart',status:'passed'});
}catch(e){results.push({name:'translation run',status:'failed',error:e.stack});process.exitCode=1;}
finally{await stop();await db.end();await writeFile(join(root,'translation-worker.log'),logs);await writeFile(join(root,'translation-results.json'),JSON.stringify({liveGemini:false,controlledWorkerProcess:true,results,calls:await calls()},null,2));console.log(JSON.stringify(results,null,2));}

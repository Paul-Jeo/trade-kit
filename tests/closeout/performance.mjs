import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes,createHash} from 'node:crypto';
import os from 'node:os';
import pg from 'pg';
import sharp from 'sharp';
import {fixture} from '../persistence/fixtures.mjs';
import {verifyDatabase,verifyTarget} from '../persistence/isolation.mjs';
await verifyDatabase();const root=process.env.PERSISTENCE_TEST_EVIDENCE,origin=process.env.PERSISTENCE_TEST_ORIGIN,project=fileURLToPath(new URL('../../',import.meta.url));await verifyTarget(origin);
const db=new pg.Client({connectionString:process.env.DATABASE_URL});await db.connect();
const measurements=[],pdfSamples=[],boundaries=[],resources=[],failures=[];let worker,monitor,workerLog='';let sourceImage,correctness;
const environment={at:new Date().toISOString(),storageMode:process.env.CLOSEOUT_STORAGE_MODE||'default',platform:os.platform(),release:os.release(),architecture:os.arch(),cpu:os.cpus()[0].model,logicalCpus:os.cpus().length,totalMemoryBytes:os.totalmem(),freeMemoryBytesAtStart:os.freemem(),loadAtStart:os.loadavg(),node:process.version,concurrency:20,quotes:20,productsPerQuote:50,rounds:2,imageFixture:'same normalized image per product; 1000 placements, one unique image',syntheticSessions:'20 distinct authenticated cookies inserted into owned PG; login separately verified by team suite',timing:'client request start through complete JSON body read; no HEAD; setup/login/upload/model/PDF excluded from ordinary API p95',background:'other local desktop processes were not stopped'};
async function api(path,method='GET',body,cookie=process.env.PERSISTENCE_TEST_COOKIE,measure=false){
 const start=performance.now();const r=await fetch(origin+path,{method,headers:{Cookie:cookie,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(90000)});const data=await r.json();if(measure)measurements.push({method,path,ms:performance.now()-start,status:r.status,...(r.status!==200?{error:data.error}:{})});return {status:r.status,data};
}
const exec=promisify(execFile);
async function sample(){try{const targets=JSON.parse(await readFile(join(root,'targets.json'),'utf8'));const ids=[process.pid,targets.find(t=>t.origin===origin).pid,...(worker?.pid?[worker.pid]:[])];const {stdout}=await exec('/bin/ps',['-o','pid=,rss=,%cpu=','-p',ids.join(',')]);resources.push({at:new Date().toISOString(),processes:stdout.trim().split('\n').map(x=>{const [pid,rssKiB,cpuPercent]=x.trim().split(/\s+/).map(Number);return {pid,rssKiB,cpuPercent};}),systemFreeMemoryBytes:os.freemem(),systemLoad:os.loadavg()});}catch{}}
async function finished(id){const deadline=Date.now()+60000;while(Date.now()<deadline){const {data,status}=await api('/api/jobs/'+id);assert.equal(status,200);if(data.status==='succeeded')return data;if(data.status==='failed')throw new Error(data.error);await new Promise(r=>setTimeout(r,100));}throw new Error('PDF timed out');}
function percentile(xs,p){const values=[...xs].sort((a,b)=>a-b);return values[Math.max(0,Math.ceil(p*values.length)-1)];}
function stats(xs){return {n:xs.length,minMs:Math.min(...xs),p50Ms:percentile(xs,.5),p95Ms:percentile(xs,.95),maxMs:Math.max(...xs)};}
try{
 const image=await sharp(await readFile(join(project,'tests/pdf/assets/qa-reference-bottle.jpg'))).rotate().resize({width:1600,height:1600,fit:'inside',withoutEnlargement:true}).jpeg({quality:75}).toBuffer();sourceImage='data:image/jpeg;base64,'+image.toString('base64');environment.image={...(await sharp(image).metadata()),bytes:image.length};delete environment.image.icc;delete environment.image.exif;
 const state=(await api('/api/state')).data;state.data??=fixture({complete:true});const quotes=Array.from({length:20},(_,i)=>{const q=fixture({complete:true,image:sourceImage}).quotes[0];q.id='closeout-perf-'+i;q.number='QA-PERF-'+i;const product=q.schemes[0].products[0];q.schemes[0].products=Array.from({length:50},(_,j)=>({...structuredClone(product),id:'perf-product-'+j,name:'合成玻璃瓶',model:'QA-'+j,quantity:'100',price:'1',spec:'标准合成规格'}));return q;});
 const priorQuotes=structuredClone(state.data.quotes);
 state.data.quotes.push(...quotes);environment.workspacePayloadBytes=Buffer.byteLength(JSON.stringify(state.data));const seeded=await api('/api/state','PUT',{baseRevision:state.revision,data:state.data});assert.equal(seeded.status,200);
 const accepted=new Map(quotes.map(q=>[q.id,structuredClone(q)]));let successfulWrites=0;
 const member=(await db.query('SELECT id FROM members WHERE workspace_id=$1 ORDER BY created_at LIMIT 1',[process.env.QUOTE_WORKSPACE_ID])).rows[0];const cookies=[];
 for(let i=0;i<20;i++){const token=randomBytes(32).toString('hex');await db.query("INSERT INTO sessions VALUES($1,$2,now()+interval '1 hour')",[createHash('sha256').update(token).digest('hex'),member.id]);cookies.push('trade_kit_session='+token);}
 await sample();monitor=setInterval(()=>void sample(),1000);
 const wallStart=performance.now();
 for(let round=0;round<2;round++){
  const settled=await Promise.allSettled(quotes.map(async(q,i)=>{
   const read=await api('/api/quotes/'+q.id,'GET',undefined,cookies[i],true);if(read.status!==200){failures.push({round,method:'GET quote',quoteId:q.id,...read});return;}assert.equal(read.data.quote.schemes[0].products.length,50);
   const edited=structuredClone(read.data.quote),base=edited.revision;edited.revision++;edited.customer='QA DEMO - NOT FOR ORDER '+round;
   const saved=await api('/api/quotes/'+q.id,'PATCH',{baseRevision:base,quote:edited},cookies[i],true);if(saved.status!==200)failures.push({round,method:'PATCH quote',quoteId:q.id,status:saved.status,error:saved.data.error});else{successfulWrites++;assert.deepEqual(saved.data.quote,edited);accepted.set(q.id,edited);}
   const history=await api('/api/quotes/'+q.id+'/revisions','GET',undefined,cookies[i],true);if(history.status!==200)failures.push({round,method:'GET revisions',quoteId:q.id,status:history.status,error:history.data.error});
  }));for(const r of settled)if(r.status==='rejected')failures.push({round,error:String(r.reason)});
 }environment.apiWindowMs=performance.now()-wallStart;console.log('20 sessions / 50 products: actual GET, PATCH and revisions measured');
 clearInterval(monitor);monitor=null;
 const concurrentState=(await api('/api/state')).data;
 assert.equal(concurrentState.revision,seeded.data.revision+successfulWrites);
 for(const expected of [...priorQuotes,...accepted.values()])assert.deepEqual(concurrentState.data.quotes.find(q=>q.id===expected.id),expected,'Concurrent saves must preserve accepted and untouched quotes');
 assert.deepEqual(concurrentState.data.company,state.data.company);assert.deepEqual(concurrentState.data.templates,state.data.templates);
 const same=accepted.get(quotes[0].id),a=structuredClone(same),b=structuredClone(same);a.revision++;b.revision++;a.customer='同单竞争甲';b.customer='同单竞争乙';
 const cas=await Promise.all([api('/api/quotes/'+same.id,'PATCH',{baseRevision:same.revision,quote:a}),api('/api/quotes/'+same.id,'PATCH',{baseRevision:same.revision,quote:b})]);assert.deepEqual(cas.map(r=>r.status).sort(),[200,409]);assert.deepEqual((await api('/api/quotes/'+same.id)).data.quote,cas.find(r=>r.status===200).data.quote);
 correctness={acceptedConcurrentWrites:successfulWrites,expectedWorkspaceRevision:seeded.data.revision+successfulWrites,allAcceptedAndUntouchedQuotesPreserved:true,companyAndTemplatesUnchanged:true,sameQuoteConcurrentStatuses:cas.map(r=>r.status)};
 worker=spawn(process.execPath,['--experimental-strip-types',join(project,'server/worker.ts')],{cwd:root,env:process.env,stdio:['ignore','pipe','pipe']});for(const s of [worker.stdout,worker.stderr])s.on('data',b=>workerLog+=b);
 for(let i=0;i<5;i++){
  const q=(await api('/api/quotes/'+quotes[i].id)).data.quote;const submittedAt=performance.now();const submitted=await api('/api/pdf','POST',q);assert.equal(submitted.status,202);const job=await finished(submitted.data.jobId);const totalMs=performance.now()-submittedAt;
  const events=(await db.query('SELECT event,created_at FROM pdf_job_events WHERE job_id=$1 ORDER BY created_at',[job.jobId])).rows;
  const claimed=events.find(e=>e.event==='claimed'),done=events.find(e=>e.event==='succeeded');assert.ok(claimed&&done);
  const row=(await db.query('SELECT created_at FROM pdf_jobs WHERE id=$1',[job.jobId])).rows[0];
  const bytes=await (await fetch(origin+job.result.url,{headers:{Cookie:cookies[i]}})).arrayBuffer();assert.equal(createHash('sha256').update(Buffer.from(bytes)).digest('hex'),job.result.sha256);
  const cachedAt=performance.now();const cache=await api('/api/pdf','POST',q);assert.equal(cache.status,200);assert.equal(cache.data.id,job.result.id);const cacheMs=performance.now()-cachedAt;
  const manifests=(await db.query('SELECT count(*)::int AS n FROM pdf_exports WHERE quote_id=$1',[q.id])).rows[0].n;assert.equal(manifests,1);
  pdfSamples.push({quoteId:q.id,pages:job.result.pageCount,queueMs:new Date(claimed.created_at)-new Date(row.created_at),claimedToSucceededMs:new Date(done.created_at)-new Date(claimed.created_at),endToEndMs:totalMs,cacheMs,hashVerified:true,exportRecords:manifests});
 }
 worker.kill('SIGTERM');await new Promise(r=>worker.once('exit',r));worker=null;
 // Probe acceptance/rejection at the shared save/export validator boundary. Do not render these extreme inputs.
 for(const [label,count,textLength,expected] of [['500 products',500,20,200],['501 products',501,20,400],['30000 character text',1,30000,200],['30001 character text',1,30001,400]]){
  const current=(await api('/api/quotes/'+quotes[19].id)).data.quote;
  const q=structuredClone(current);q.revision++;q.schemes[0].products=Array.from({length:count},(_,i)=>({...structuredClone(current.schemes[0].products[0]),id:'boundary-'+i,image:'',spec:'文'.repeat(textLength)}));
  const saved=await api('/api/quotes/'+q.id,'PATCH',{baseRevision:current.revision,quote:q});assert.equal(saved.status,expected,label+' save');
  const pdf=await api('/api/pdf','POST',q);assert.equal(pdf.status,expected===200?202:400,label+' export');
  assert.equal((await api('/api/quotes/'+q.id)).data.quote.revision,expected===200?q.revision:current.revision);
  boundaries.push({label,saveStatus:saved.status,exportStatus:pdf.status,error:pdf.data.error||null,rendered:false});
 }
}catch(e){process.exitCode=1;environment.error=e.stack;}
finally{
 clearInterval(monitor);if(worker?.exitCode===null){worker.kill('SIGTERM');await new Promise(r=>worker.once('exit',r));}await db.end();
 const byOperation=Object.fromEntries(['GET quote','PATCH quote','GET revisions'].map(name=>[name,stats(measurements.filter(m=>name===(m.method==='PATCH'?'PATCH quote':m.path.endsWith('/revisions')?'GET revisions':'GET quote')).map(m=>m.ms))]));
 const ordinaryApi=stats(measurements.map(m=>m.ms)),pdf=pdfSamples.length?stats(pdfSamples.map(x=>x.claimedToSucceededMs)):null;
 const report={environment,ordinaryApi,byOperation,measurements,failures,correctness,pdfSamples,pdf,resources,boundaries,targets:{apiP95Ms:500,pdfClaimedToSucceededP95Ms:15000,apiPassed:!failures.length&&ordinaryApi.p95Ms<500,pdfSamplesPassed:pdf?.p95Ms<=15000},limitations:['5 PDF samples are observations; insufficient to establish population p95','No real-user five-minute efficiency study','Extreme input probes verify save/enqueue boundaries only, not rendering capacity','20 cookie sessions use one synthetic administrator; independent role tests cover member permissions','API timers include client JSON decoding; PDF start proxy is claimed event, not an instrumented renderer-only timer','Process RSS samples exclude PG shared-memory accounting; local background load uncontrolled']};
 if(failures.length||!report.targets.apiPassed||!report.targets.pdfSamplesPassed)process.exitCode=1;
 await writeFile(join(root,'performance-results.json'),JSON.stringify(report,null,2));await writeFile(join(root,'performance-worker.log'),workerLog);console.log(JSON.stringify({environment,ordinaryApi,byOperation,pdfSamples,boundaries,targets:report.targets},null,2));
}

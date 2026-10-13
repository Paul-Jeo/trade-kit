// Explicit live Gemini smoke check: synthetic data in an isolated database. No automatic retries.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import pg from 'pg';
import {seed} from '../../src/domain.ts';
const dir=await mkdtemp(join(tmpdir(),'trade-kit-gemini-isolated-'));
const evidence=resolve('.local/gemini-live-check/'+new Date().toISOString().replaceAll(':','-'));await mkdir(evidence,{recursive:true});
const bin=process.env.QUOTE_PG_BIN||'/opt/homebrew/opt/postgresql@17/bin';const cluster=join(dir,'cluster');
const socket=createServer();await new Promise<void>(r=>socket.listen(0,'127.0.0.1',r));const port=(socket.address() as any).port;await new Promise<void>(r=>socket.close(()=>r()));assert.notEqual(port,55432);
execFileSync(join(bin,'initdb'),['-D',cluster,'--auth-local=trust','--auth-host=trust'],{stdio:'ignore'});
execFileSync(join(bin,'pg_ctl'),['-D',cluster,'-l',join(dir,'postgres.log'),'-o',`-h 127.0.0.1 -p ${port}`,'-w','start'],{stdio:'ignore'});
const database='frontend_'+randomUUID().replaceAll('-','');const admin=new pg.Pool({connectionString:`postgresql://127.0.0.1:${port}/postgres`});
let app:any,store:any;const originalFetch=globalThis.fetch;let calls=0,working=false;const results:string[]=[];
try{
 await admin.query(`CREATE DATABASE ${database}`);process.env.DATABASE_URL=`postgresql://127.0.0.1:${port}/${database}`;process.env.QUOTE_WORKSPACE_ID='gemini-check-isolated';process.env.QUOTE_PDF_ROOT=join(evidence,'pdf');process.env.QUOTE_GEMINI_CONFIG=resolve('.local/gemini-config.json');
 const loaded=await import('../../server/store.ts');store=loaded.store;assert.equal(loaded.workspaceId,'gemini-check-isolated');assert.equal((await store.pool.query('select current_database() as db')).rows[0].db,database);
 const service=await import('../../server/localization-service.ts');const jobs=await import('../../server/jobs.ts');const renderer=await import('../../server/render-service.ts');
 const requests:any[]=[];
 globalThis.fetch=async(input:any,options:any)=>{
  if(String(input).startsWith('https://generativelanguage.googleapis.com/')){
   calls++;const started=Date.now();
   try{const response=await originalFetch(input,options);const raw=await response.clone().json();requests.push({status:response.status,elapsedMs:Date.now()-started,modelVersion:raw.modelVersion,usage:raw.usageMetadata});await writeFile(join(evidence,'requests.json'),JSON.stringify(requests,null,2));return response;}
   catch(error){console.error('Gemini transport failure:',(error as any)?.cause?.code||(error as Error).name);throw error;}
  }return originalFetch(input,options);
 };
 app=await (await import('../../server/api.ts')).createApi();const nonce=randomBytes(32).toString('hex');app.get('/__translation_test_identity',async()=>({nonce,database,workspace:loaded.workspaceId,pid:process.pid}));const origin=await app.listen({host:'127.0.0.1',port:0});assert.ok(![5173,4173,55432].includes(Number(new URL(origin).port)));let cookie='';
 async function verify(){const r=await originalFetch(origin+'/__translation_test_identity');assert.deepEqual(await r.json(),{nonce,database,workspace:loaded.workspaceId,pid:process.pid});}
 async function request(path:string,method='GET',body?:any,auth=cookie){await verify();const r=await originalFetch(origin+path,{method,headers:{Cookie:auth,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 const setup=await request('/api/setup','POST',{name:'Translation Test',password:'Isolated-Translation-2026'},'');assert.equal(setup.status,200);cookie=setup.cookie!;
 const data=seed();data.company={name:'Example Glass Co.',address:'',contact:'Test',phone:'',zalo:'',email:'',partner:'Example Partner',partnerAddress:''};
 const q=data.quotes[0];q.id='gemini-one';q.number='VI-CHECK-001';q.company=structuredClone(data.company);q.customer='Example Customer';q.customerContact='Test';q.demo=false;q.schemes[0].name='标准方案';q.schemes[0].condition='';q.schemes[0].terms='付款方式：T/T，预付 30%，剩余 70% 在发货前付清。';q.schemes[0].products[0].image='';
 q.title='合成报价联调';q.schemes[0].terms='付款方式：T/T，预付款 30%，剩余 70% 在发货前付清。\n交期：收到预付款并确认样品后 20 天内发货，不代表到货时间。\n包装：常规出口纸箱；含银色铝盖，不含杯子。\n质量要求：允许合模线，不允许崩口、缺口或裂纹。';
 q.extras=[{id:'pack',label:'包装',type:'text',value:'纸箱包装'}];
 data.quotes=[q];assert.equal((await request('/api/state','PUT',{baseRevision:0,data})).status,200);
 const snapshots=[];
 async function processWork(){if(working)return;working=true;try{let j=await service.claimLocalization();if(j){try{await service.runLocalization(j,new AbortController().signal);}catch(e){await service.failLocalization(j,e);}}j=await jobs.claim();if(j){try{await renderer.render(j.quote,j.cache_key,j.renderer_hash,{id:j.id,token:j.token},new AbortController().signal,j.localization);}catch(e){await jobs.failJob(j.id,j.token,(e as Error).message);}}}finally{working=false;}}
 for(const quote of data.quotes){
  const submitted=await Promise.all([request(`/api/quotes/${quote.id}/localization`,'POST',{revision:1}),request(`/api/quotes/${quote.id}/localization`,'POST',{revision:1})]);assert.equal(submitted[0].status,200);assert.equal(submitted[0].data.id,submitted[1].data.id);await processWork();
  const loc=(await request(`/api/localizations/${submitted[0].data.id}`)).data;assert.equal(loc.status,'succeeded',loc.error);
  const queued=await request('/api/pdf','POST',{quote,language:'vi',localizationId:loc.id,localizationVersion:loc.version});assert.equal(queued.status,202,JSON.stringify(queued));await processWork();const job=(await request(`/api/jobs/${queued.data.jobId}`)).data;assert.equal(job.status,'succeeded',job.error);assert.equal(job.result.language,'vi');
  const pdf=job.result;const bytes=Buffer.from(await (await originalFetch(origin+pdf.downloadUrl,{headers:{Cookie:cookie}})).arrayBuffer());await writeFile(join(evidence,quote.number+'.pdf'),bytes);snapshots.push({quote,loc,pdf});
  const before=calls;assert.equal((await request(`/api/quotes/${quote.id}/localization`,'POST',{revision:1})).data.id,loc.id);assert.equal((await request('/api/pdf','POST',{quote,language:'vi',localizationId:loc.id,localizationVersion:1})).data.id,pdf.id);assert.equal(calls,before);assert.deepEqual((await request(`/api/quotes/${quote.id}`)).data.quote,quote);
 }
 assert.equal(calls,1);results.push('One real Gemini request; structured fields validated; Vietnamese PDF generated; repeat translation and PDF used cache; Chinese source unchanged');
 await writeFile(join(evidence,'report.json'),JSON.stringify({isolation:{database,port,workspace:loaded.workspaceId},liveGemini:true,modelCalls:calls,requests,results,snapshots},null,2));
 console.log(JSON.stringify({evidence,results,usage:snapshots[0].loc.usage,pages:snapshots.map(x=>x.pdf.pageCount)},null,2));
}catch(e){console.error(e);process.exitCode=1;}
finally{while(working)await new Promise(r=>setTimeout(r,50));globalThis.fetch=originalFetch;await app?.close();if(!app)await store?.close();await admin.end();execFileSync(join(bin,'pg_ctl'),['-D',cluster,'-m','fast','-w','stop'],{stdio:'ignore'});}

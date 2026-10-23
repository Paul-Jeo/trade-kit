// Isolated application checks. Gemini responses are controlled fixtures, never a live-model evaluation.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:net';
import pg from 'pg';
import {seed,copyScheme,columnsFor} from '../../src/domain.ts';
const dir=await mkdtemp(join(tmpdir(),'trade-kit-gemini-isolated-'));
process.env.QUOTE_GEMINI_CONFIG=join(dir,'gemini.json');
process.env.QUOTE_DEEPSEEK_CONFIG=join(dir,'deepseek.json');
const evidence=resolve('.local/gemini-integration-check');await mkdir(evidence,{recursive:true});
const bin=process.env.QUOTE_PG_BIN||'/opt/homebrew/opt/postgresql@17/bin';const cluster=join(dir,'cluster');
const socket=createServer();await new Promise<void>(r=>socket.listen(0,'127.0.0.1',r));const port=(socket.address() as any).port;await new Promise<void>(r=>socket.close(()=>r()));assert.notEqual(port,55432);
execFileSync(join(bin,'initdb'),['-D',cluster,'--auth-local=trust','--auth-host=trust'],{stdio:'ignore'});
execFileSync(join(bin,'pg_ctl'),['-D',cluster,'-l',join(dir,'postgres.log'),'-o',`-h 127.0.0.1 -p ${port}`,'-w','start'],{stdio:'ignore'});
const database='frontend_'+randomUUID().replaceAll('-','');const admin=new pg.Pool({connectionString:`postgresql://127.0.0.1:${port}/postgres`});
let app:any,store:any,browser:any,workTimer:any;const originalFetch=globalThis.fetch;let unexpectedFetches=0;let calls=0,failNext=false,working=false;const results:string[]=[];
const dictionary:Record<string,string>={
 '透明玻璃水瓶':'Chai thủy tinh trong suốt','玻璃茶壶':'Ấm trà thủy tinh','标准方案':'Phương án tiêu chuẩn','纸箱包装':'Đóng gói thùng carton','透明':'Trong suốt','蓝色':'Màu xanh',
 '__K0__ · 透明玻璃 · 银色铝盖':'__K0__ · thủy tinh trong suốt · nắp nhôm màu bạc',
 '付款方式：__K0__，预付 __K1__，剩余 __K2__ 在发货前付清。':'Phương thức thanh toán: __K0__, trả trước __K1__, thanh toán hết __K2__ còn lại trước khi xuất hàng.',
 '模具费（另收一次）':'Phí khuôn (thu riêng một lần)',
};
try{
 await admin.query(`CREATE DATABASE ${database}`);process.env.DATABASE_URL=`postgresql://127.0.0.1:${port}/${database}`;process.env.QUOTE_WORKSPACE_ID='gemini-check-isolated';process.env.QUOTE_PDF_ROOT=join(evidence,'pdf');process.env.GEMINI_API_KEY='controlled-test-not-a-real-key';
 const loaded=await import('../../server/store.ts');store=loaded.store;assert.equal(loaded.workspaceId,'gemini-check-isolated');assert.equal((await store.pool.query('select current_database() as db')).rows[0].db,database);
 const service=await import('../../server/localization-service.ts');const jobs=await import('../../server/jobs.ts');const renderer=await import('../../server/render-service.ts');
 globalThis.fetch=async(input:any,options:any)=>{
  if(String(input).startsWith('https://generativelanguage.googleapis.com/')){
   calls++;if(failNext){failNext=false;return new Response('{}',{status:503});}
   assert.equal(options.headers['x-goog-api-key'],'controlled-test-not-a-real-key');const body=JSON.parse(options.body);const fields=JSON.parse(body.contents[0].parts[0].text);
   const rows=fields.map((f:any)=>{const text=dictionary[f.text];assert.ok(text,`Missing test translation: ${f.text}`);return {id:f.id,text};}).reverse();
   return new Response(JSON.stringify({modelVersion:'gemini-3.1-flash-lite',candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(rows)}]}}],usageMetadata:{promptTokenCount:150,candidatesTokenCount:60}}));
  }unexpectedFetches++;throw new Error('Unmocked external fetch in translation integration test');
 };
 app=await (await import('../../server/api.ts')).createApi();const nonce=randomBytes(32).toString('hex');app.get('/__translation_test_identity',async()=>({nonce,database,workspace:loaded.workspaceId,pid:process.pid}));const origin=await app.listen({host:'127.0.0.1',port:0});assert.ok(![5173,4173,55432].includes(Number(new URL(origin).port)));let cookie='';
 async function verify(){const r=await originalFetch(origin+'/__translation_test_identity');assert.deepEqual(await r.json(),{nonce,database,workspace:loaded.workspaceId,pid:process.pid});}
 async function request(path:string,method='GET',body?:any,auth=cookie){await verify();const r=await originalFetch(origin+path,{method,headers:{Cookie:auth,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 const setup=await request('/api/setup','POST',{name:'Translation Test',password:'Isolated-Translation-2026'},'');assert.equal(setup.status,200);cookie=setup.cookie!;
 const data=seed();data.company={name:'Example Glass Co.',address:'',contact:'Test',phone:'',zalo:'',email:'',partner:'Example Partner',partnerAddress:''};
 const q=data.quotes[0];q.id='gemini-one';q.number='VI-CHECK-001';q.company=structuredClone(data.company);q.customer='Example Customer';q.customerContact='Test';q.demo=false;q.schemes[0].name='标准方案';q.schemes[0].condition='';q.schemes[0].terms='付款方式：T/T，预付 30%，剩余 70% 在发货前付清。';q.schemes[0].products[0].image='';
 const multi=structuredClone(q);multi.id='gemini-multi';multi.number='VI-CHECK-002';multi.schemes[0].products=Array.from({length:28},(_,i)=>({...structuredClone(q.schemes[0].products[0]),id:'prod-'+i,model:`WB-${500+i}`}));multi.schemes.push(copyScheme(q.schemes[0]));multi.schemes[1].name='标准方案';
 const unit=structuredClone(q);unit.id='gemini-unit';unit.number='VI-CHECK-003';unit.mode='unit';unit.template=structuredClone(data.templates[1]);unit.schemes[0].products[0].quantity='';unit.schemes[0].productColumns=[...columnsFor(unit.schemes[0]),{key:'custom-col',label:'颜色',type:'select',options:[{code:'clear',label:'透明'}]}];unit.schemes[0].products[0].extras=[{id:'col',columnKey:'custom-col',type:'select',label:'颜色',value:'clear',options:[{code:'clear',label:'透明'}]}];unit.extras=[{id:'pack',label:'包装',type:'text',value:'纸箱包装'}];
 data.quotes=[q,multi,unit];assert.equal((await request('/api/state','PUT',{baseRevision:0,data})).status,200);
 const snapshots=[];
 async function processWork(){if(working)return;working=true;try{let j=await service.claimLocalization();if(j){try{await service.runLocalization(j,new AbortController().signal);}catch(e){await service.failLocalization(j,e);}}j=await jobs.claim();if(j){try{await renderer.render(j.quote,j.cache_key,j.renderer_hash,{id:j.id,token:j.token},new AbortController().signal,j.localization);}catch(e){await jobs.failJob(j.id,j.token,(e as Error).message);}}}finally{working=false;}}
 for(const quote of data.quotes){
  const submitted=await Promise.all([request(`/api/quotes/${quote.id}/localization`,'POST',{revision:1}),request(`/api/quotes/${quote.id}/localization`,'POST',{revision:1})]);assert.equal(submitted[0].status,200);assert.equal(submitted[0].data.id,submitted[1].data.id);await processWork();
  const loc=(await request(`/api/localizations/${submitted[0].data.id}`)).data;assert.equal(loc.status,'succeeded',loc.error);
  const queued=await request('/api/pdf','POST',{quote,language:'vi',localizationId:loc.id,localizationVersion:loc.version});assert.equal(queued.status,202,JSON.stringify(queued));await processWork();const job=(await request(`/api/jobs/${queued.data.jobId}`)).data;assert.equal(job.status,'succeeded',job.error);assert.equal(job.result.language,'vi');
  const pdf=job.result;const bytes=Buffer.from(await (await originalFetch(origin+pdf.downloadUrl,{headers:{Cookie:cookie}})).arrayBuffer());await writeFile(join(evidence,quote.number+'.pdf'),bytes);snapshots.push({quote,loc,pdf});
  const before=calls;assert.equal((await request(`/api/quotes/${quote.id}/localization`,'POST',{revision:1})).data.id,loc.id);assert.equal((await request('/api/pdf','POST',{quote,language:'vi',localizationId:loc.id,localizationVersion:1})).data.id,pdf.id);assert.equal(calls,before);assert.deepEqual((await request(`/api/quotes/${quote.id}`)).data.quote,quote);
 }
 results.push('3 complete Vietnamese PDFs (controlled responses): portrait, multipage/multiple schemes, unit/select/custom field');
 results.push('concurrent generation merged; repeat translation/PDF cached; original quotes unchanged');
 const first=snapshots[0];const beforeEdit=calls;const entry=first.loc.entries.find((e:any)=>e.id.endsWith('/name')&&e.context==='产品名称');
 const edited=await request(`/api/localizations/${first.loc.id}`,'PATCH',{version:1,edits:[{id:entry.id,text:'Chai thủy tinh đã sửa'}]});assert.equal(edited.status,200);assert.equal(edited.data.version,2);assert.equal(calls,beforeEdit);
 assert.equal((await request(`/api/localizations/${first.loc.id}`,'PATCH',{version:1,edits:[]})).status,409);assert.equal((await request('/api/pdf','POST',{quote:q,language:'vi',localizationId:first.loc.id,localizationVersion:1})).status,409);
 let revised=structuredClone(q);revised.revision=2;revised.schemes[0].products[0].price='0.5';assert.equal((await request(`/api/quotes/${q.id}`,'PATCH',{baseRevision:1,quote:revised})).status,200);const next=await request(`/api/quotes/${q.id}/localization`,'POST',{revision:2});await processWork();const reused=(await request(`/api/localizations/${next.data.id}`)).data;assert.equal(reused.status,'succeeded');assert.equal(calls,beforeEdit);assert.equal(reused.entries.find((e:any)=>e.id===entry.id).text,'Chai thủy tinh đã sửa');results.push('manual corrections survive price changes; stale edit and stale PDF versions return 409; no new model calls');
 revised={...structuredClone(revised),revision:3};revised.schemes[0].products[0].name='玻璃茶壶';assert.equal((await request(`/api/quotes/${q.id}`,'PATCH',{baseRevision:2,quote:revised})).status,200);failNext=true;const failed=await request(`/api/quotes/${q.id}/localization`,'POST',{revision:3});await processWork();assert.equal((await request(`/api/localizations/${failed.data.id}`)).data.status,'failed');const beforeRetry=calls;await processWork();assert.equal(calls,beforeRetry);await request(`/api/quotes/${q.id}/localization`,'POST',{revision:3});await processWork();assert.equal((await request(`/api/localizations/${failed.data.id}`)).data.status,'succeeded');results.push('503 retained source, stopped without automatic retry; explicit retry recovered');
 const beforeChinese=calls;const zh=await request('/api/pdf','POST',revised);await processWork();assert.equal((await request(`/api/jobs/${zh.data.jobId}`)).data.result.language,'zh');assert.equal(calls,beforeChinese);assert.equal((await request(`/api/localizations/${first.loc.id}`,'GET',undefined,'')).status,401);results.push('Chinese export never calls Gemini; localization requires login');
 // Upgrade a cached pre-line-splitting translation without redoing unchanged fields.
 const legacyLoc=(await request(`/api/quotes/${q.id}/localization`)).data.localization;
 for(const prior of (await store.pool.query('SELECT id,entries FROM localizations WHERE quote_id=$1',[q.id])).rows){
  const legacyEntries=prior.entries.map((e:any)=>{if(e.line===undefined)return e;const {line,...old}=e;return {...old,id:old.id.replace(/\/line\/\d+$/,'')};});
  await store.pool.query('UPDATE localizations SET entries=$2 WHERE id=$1',[prior.id,JSON.stringify(legacyEntries)]);
 }
 assert.equal((await request(`/api/quotes/${q.id}/localization`)).data.localization,null);
 const beforeUpgrade=calls;const upgrade=await Promise.all([request(`/api/quotes/${q.id}/localization`,'POST',{revision:3}),request(`/api/quotes/${q.id}/localization`,'POST',{revision:3})]);
 assert.equal(upgrade[0].data.version,legacyLoc.version+1);assert.equal(upgrade[1].data.version,legacyLoc.version+1);await processWork();
 assert.equal((await request(`/api/localizations/${legacyLoc.id}`)).data.status,'succeeded');assert.equal(calls,beforeUpgrade+1);results.push('legacy merged-term cache upgrades once; unchanged fields reused; concurrent upgrade shares version');
 // Real browser on owned isolated API host, same PostgreSQL and PDF renderer.
 const {chromium}=await import('/Users/yuri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs');browser=await chromium.launch({headless:true});const context=await browser.newContext({viewport:{width:1400,height:1000}});const [cookieName,cookieValue]=cookie.split('=');await context.addCookies([{name:cookieName,value:cookieValue,domain:'127.0.0.1',path:'/'}]);await context.route('**/api/**',async(route:any)=>{await verify();await route.continue();});const page=await context.newPage();const pageErrors:string[]=[];page.on('pageerror',(e:Error)=>pageErrors.push(e.message));workTimer=setInterval(()=>void processWork(),200);
 await page.goto(`${origin}/quotes/${multi.id}/preview`);await page.getByRole('button',{name:'越南语版',exact:true}).click();await page.getByRole('button',{name:'中越对照与修改'}).click();await page.locator('.translation-field textarea').first().fill('Example Glass Company');await page.getByRole('button',{name:'保存译文',exact:true}).click();await page.getByRole('button',{name:'生成越南语 PDF 预览'}).click();await page.getByRole('link',{name:'下载越南语 PDF',exact:true}).first().waitFor({timeout:30000});await page.screenshot({path:join(evidence,'vietnamese-preview.png'),fullPage:true});
 await page.goto(`${origin}/settings`);await page.getByRole('heading',{name:'越南语翻译',exact:true}).waitFor();await page.screenshot({path:join(evidence,'settings.png'),fullPage:true});assert.deepEqual(pageErrors,[]);results.push('real browser: Vietnamese tab, edit/save, rendered preview/download, settings; no page errors');
 await writeFile(join(evidence,'report.json'),JSON.stringify({isolation:{database,port,workspace:loaded.workspaceId},liveGemini:false,modelCalls:calls,results,pdfs:snapshots.map(x=>({number:x.quote.number,...x.pdf}))},null,2));console.log(JSON.stringify({evidence,results,pages:snapshots.map(x=>x.pdf.pageCount),liveGemini:false},null,2));
}catch(e){console.error(e);process.exitCode=1;}
finally{clearInterval(workTimer);await browser?.close();while(working)await new Promise(r=>setTimeout(r,50));globalThis.fetch=originalFetch;await app?.close();if(!app)await store?.close();await admin.end();execFileSync(join(bin,'pg_ctl'),['-D',cluster,'-m','fast','-w','stop'],{stdio:'ignore'});assert.equal(unexpectedFetches,0,'Unmocked external fetch in translation integration test');}

// All mutations use a new PostgreSQL cluster, random ports and synthetic data.
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import pg from 'pg';
import { seed } from '../../src/domain.ts';

const dir=await mkdtemp(join(tmpdir(),'trade-kit-budget-'));
const evidence=resolve('.local/translation-budget-check');await mkdir(evidence,{recursive:true});
const bin=process.env.QUOTE_PG_BIN||'/opt/homebrew/opt/postgresql@17/bin',cluster=join(dir,'cluster');
const socket=createServer();await new Promise<void>(r=>socket.listen(0,'127.0.0.1',r));
const port=(socket.address() as any).port;await new Promise<void>(r=>socket.close(()=>r()));assert.notEqual(port,55432);
execFileSync(join(bin,'initdb'),['-D',cluster,'--auth-local=trust','--auth-host=trust'],{stdio:'ignore'});
execFileSync(join(bin,'pg_ctl'),['-D',cluster,'-l',join(dir,'postgres.log'),'-o',`-h 127.0.0.1 -p ${port} -k ${dir}`,'-w','start'],{stdio:'ignore'});
const database='budget_'+randomUUID().replaceAll('-','');
const admin=new pg.Pool({connectionString:`postgresql://127.0.0.1:${port}/postgres`});
let app:any,store:any,browser:any;const originalFetch=globalThis.fetch;const results:string[]=[];
const savedEnv={...process.env};let modelCalls=0,unexpectedFetches=0;
try {
 await admin.query(`CREATE DATABASE ${database}`);
 process.env.DATABASE_URL=`postgresql://127.0.0.1:${port}/${database}`;
 process.env.QUOTE_WORKSPACE_ID='budget-integration';process.env.GEMINI_API_KEY='synthetic-budget-key';
 process.env.QUOTE_GEMINI_CONFIG=join(dir,'synthetic-config.json');
 process.env.QUOTE_DEEPSEEK_CONFIG=join(dir,'deepseek.json');
 globalThis.fetch=async()=>{unexpectedFetches++;throw new Error('Unmocked fetch in translation budget test');};
 process.env.QUOTE_PDF_ROOT=join(evidence,'pdf');
 process.env.QUOTE_GEMINI_DAILY_LIMIT='20';process.env.QUOTE_GEMINI_MONTHLY_LIMIT='200';
 const loaded=await import('../../server/store.ts');store=loaded.store;await store.migrate();
 assert.equal((await store.pool.query('SELECT current_database() AS db')).rows[0].db,database);
 const {TranslationBudget,translationBudget}=await import('../../server/translation-budget.ts');
 // Both independent Store pools and competing callers must share the same final allowance.
 const other=new loaded.Store(process.env.DATABASE_URL);
 try {
  process.env.QUOTE_GEMINI_DAILY_LIMIT='1';process.env.QUOTE_GEMINI_MONTHLY_LIMIT='3';
  let now=new Date('2027-01-30T23:59:59.999Z');
  const one=new TranslationBudget(store,'calendar',()=>now),two=new TranslationBudget(other,'calendar',()=>now);
  const concurrent=await Promise.allSettled(Array.from({length:16},(_,i)=>(i%2?one:two).reserve()));
  assert.equal(concurrent.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(concurrent.filter(x=>x.status==='rejected'&&(x.reason as any).status===429).length,15);
  assert.equal((await one.read()).daily.used,1);
  now=new Date('2027-01-31T00:00:00Z');let state=await one.read();
  assert.equal(state.daily.used,0);assert.equal(state.monthly.used,1);await one.reserve();
  process.env.QUOTE_GEMINI_DAILY_LIMIT='2';await two.reserve();
  state=await one.read();assert.equal(state.retryAt,'2027-02-01T00:00:00.000Z');
  await assert.rejects(two.reserve(),(e:any)=>e.status===429&&/月次数/.test(e.message));
  now=new Date('2027-02-01T00:00:00Z');state=await one.reserve();assert.equal(state.daily.used,1);assert.equal(state.monthly.used,1);
  process.env.QUOTE_GEMINI_DAILY_LIMIT='100';process.env.QUOTE_GEMINI_MONTHLY_LIMIT='1';
  const monthly=await Promise.allSettled(Array.from({length:12},(_,i)=>new TranslationBudget(i%2?other:store,'monthly-last').reserve()));
  assert.equal(monthly.filter(x=>x.status==='fulfilled').length,1);
  assert.equal((await new TranslationBudget(store,'monthly-last').read()).monthly.used,1);
  assert.equal((await new TranslationBudget(store,'another-workspace').read()).monthly.used,0);
  // A transaction waiting on the row must determine the UTC period after the wait.
  const lock=await store.pool.connect();await lock.query('BEGIN');
  await lock.query("SELECT 1 FROM translation_budgets WHERE workspace_id='calendar' FOR UPDATE");
  let clockRead=false;
  const waiting=new TranslationBudget(other,'calendar',()=>{clockRead=true;return now;}).reserve();
  await new Promise(r=>setTimeout(r,50));assert.equal(clockRead,false);
  now=new Date('2027-03-01T00:00:00Z');await lock.query('COMMIT');lock.release();
  assert.equal((await waiting).monthly.used,1);
  results.push('atomic last daily/monthly allowance across two pools; 16/12 concurrent callers; workspace isolation; UTC day/month reset; post-lock clock');
 } finally {await other.close();}

 // Removing caps must keep statistics, including counts above the old defaults.
 delete process.env.QUOTE_GEMINI_DAILY_LIMIT;delete process.env.QUOTE_GEMINI_MONTHLY_LIMIT;
 const unlimited=new TranslationBudget(store,'unlimited');await unlimited.reserve();
 await store.pool.query("UPDATE translation_budgets SET day_used=25,month_used=250 WHERE workspace_id='unlimited'");
 let uncapped=await unlimited.reserve();assert.equal(uncapped.daily.limit,null);assert.equal(uncapped.monthly.limit,null);
 assert.equal(uncapped.daily.used,26);assert.equal(uncapped.monthly.used,251);assert.equal(uncapped.blocked,false);assert.equal(uncapped.retryAt,null);
 process.env.QUOTE_GEMINI_DAILY_LIMIT='unlimited';process.env.QUOTE_GEMINI_MONTHLY_LIMIT='252';
 uncapped=await unlimited.reserve();assert.equal(uncapped.monthly.used,252);assert.equal(uncapped.blocked,true);assert.ok(uncapped.retryAt);
 await assert.rejects(unlimited.reserve(),/月次数已达上限/);
 process.env.QUOTE_GEMINI_DAILY_LIMIT='27';process.env.QUOTE_GEMINI_MONTHLY_LIMIT='unlimited';
 await assert.rejects(unlimited.reserve(),/日次数已达上限/);
 process.env.QUOTE_GEMINI_DAILY_LIMIT='unlimited';
 uncapped=await unlimited.reserve();assert.equal(uncapped.daily.used,28);assert.equal(uncapped.monthly.used,253);assert.equal(uncapped.blocked,false);
 results.push('unlimited default/explicit mode retains counts above previous caps; independently configured day/month limits still work');

 process.env.QUOTE_GEMINI_DAILY_LIMIT='100';process.env.QUOTE_GEMINI_MONTHLY_LIMIT='200';
 const {translateBatch}=await import('../../server/gemini.ts');
 const fields=[{id:'a',path:[],source:'玻璃瓶 500 ml',context:'测试产品',mode:'translate' as const}];
 const controlledResponse=(options:any)=>{
  const body=JSON.parse(options.body),items=JSON.parse(body.contents[0].parts[0].text);
  return new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(items.map((f:any)=>({id:f.id,text:'Bản dịch '+(f.text.match(/__K\d+__/g)||[]).join(' ')})))}]}}],usageMetadata:{promptTokenCount:5,candidatesTokenCount:3}}));
 };
 globalThis.fetch=async(_url,options)=>{modelCalls++;return controlledResponse(options);};
 await translateBatch(fields);assert.equal((await translationBudget.read()).daily.used,1);
 const cancelled=new AbortController();cancelled.abort();
 await assert.rejects(translateBatch(fields,cancelled.signal),/已取消，未外发/);
 assert.equal((await translationBudget.read()).daily.used,1);assert.equal(modelCalls,1);
 const errors=[
  async()=>{throw new Error('network test');},
  async()=>{throw new DOMException('timeout test','TimeoutError');},
  async()=>new Response('{}',{status:403}),async()=>new Response('{}',{status:429}),
  async()=>new Response('invalid JSON'),async()=>new Response(JSON.stringify({candidates:[{finishReason:'MAX_TOKENS'}]})),
  async()=>new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:'[]'}]}}]})),
  async()=>new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:'[{"id":"0","text":"missing literals"}]'}]}}]})),
 ];
 for(const fail of errors){globalThis.fetch=async()=>{modelCalls++;return fail();};await assert.rejects(translateBatch(fields),(e:any)=>e.usage.requests===1);}
 const interrupted=new AbortController();
 globalThis.fetch=async(_url,options)=>{modelCalls++;interrupted.abort();assert.ok(options?.signal?.aborted);throw new DOMException('abort test','AbortError');};
 await assert.rejects(translateBatch(fields,interrupted.signal),(e:any)=>e.usage.requests===1);
 assert.equal((await translationBudget.read()).daily.used,modelCalls);
 const beforeInvalid=modelCalls;process.env.QUOTE_GEMINI_DAILY_LIMIT='bad';
 await assert.rejects(translateBatch(fields),/配置无效/);assert.equal(modelCalls,beforeInvalid);
 process.env.QUOTE_GEMINI_DAILY_LIMIT='0';await assert.rejects(translateBatch(fields),/停用/);assert.equal(modelCalls,beforeInvalid);
 process.env.QUOTE_GEMINI_DAILY_LIMIT='100';
 const beforeNoKey=(await translationBudget.read()).daily.used;delete process.env.GEMINI_API_KEY;
 await assert.rejects(translateBatch(fields),/平台翻译服务暂不可用/);assert.equal((await translationBudget.read()).daily.used,beforeNoKey);
 process.env.GEMINI_API_KEY='synthetic-budget-key';
 const beforeCrash=(await translationBudget.read()).daily.used;
 execFileSync(process.execPath,['--experimental-strip-types','tests/translation-budget/probe.ts','interrupt'],{env:process.env,stdio:'pipe'});
 const persisted=JSON.parse(execFileSync(process.execPath,['--experimental-strip-types','tests/translation-budget/probe.ts','read'],{env:process.env,encoding:'utf8',stdio:['ignore','pipe','pipe']}));
 assert.equal(persisted.daily.used,beforeCrash+1);assert.equal(persisted.monthly.used,beforeCrash+1);
 results.push('success, network failure, timeout, HTTP 403/429, invalid JSON, truncation, missing fields/literals and abort count once; invalid/zero config stops fetch; missing key costs zero; abrupt process exit and fresh process preserve counters');

 // A two-batch task keeps its first batch when the second reservation fails.
 await store.pool.query('DELETE FROM translation_budgets WHERE workspace_id=$1',[loaded.workspaceId]);
 process.env.QUOTE_GEMINI_DAILY_LIMIT='1';process.env.QUOTE_GEMINI_MONTHLY_LIMIT='200';
 const data=seed();data.company={name:'Synthetic Co.',address:'',contact:'Test',phone:'',zalo:'',email:'',partner:'',partnerAddress:''};
 const q=data.quotes[0];q.id='budget-synthetic';q.company=structuredClone(data.company);q.customer='Synthetic Customer';q.demo=false;
 q.schemes=q.schemes.slice(0,1);const s=q.schemes[0];s.name='A';s.condition='';s.terms=Array.from({length:41},(_,i)=>`测试条款 ${i}`).join('\n');s.products=s.products.slice(0,1);s.products[0].name='测试玻璃瓶';s.products[0].spec='500 ml';s.products[0].image='';s.fees=[];data.quotes=[q];
 await store.save(0,data);
 const service=await import('../../server/localization-service.ts');
 globalThis.fetch=async(_url,options)=>{modelCalls++;return controlledResponse(options);};
 let loc=await service.enqueueLocalization(q.id,1),job=await service.claimLocalization();
 try{await service.runLocalization(job,new AbortController().signal);assert.fail('Expected second batch limit');}catch(e){await service.failLocalization(job,e);}
 loc=await service.localization(loc.id);assert.equal(loc.status,'failed');assert.match(loc.error!,/次数已达上限.*UTC.*已保留/);assert.ok(loc.entries.length>=40);assert.equal(loc.usage!.requests,1);assert.equal((await translationBudget.read()).daily.used,1);
 const held=loc.entries.filter(e=>e.origin==='gemini');const beforeRetry=modelCalls;
 assert.equal(await service.claimLocalization(),null);assert.equal(modelCalls,beforeRetry);
 process.env.QUOTE_GEMINI_DAILY_LIMIT='2';await service.enqueueLocalization(q.id,1);job=await service.claimLocalization();await service.runLocalization(job,new AbortController().signal);
 loc=await service.localization(loc.id);assert.equal(loc.status,'succeeded');assert.equal(modelCalls,beforeRetry+1);assert.ok(held.every(e=>loc.entries.some(x=>x.id===e.id&&x.text===e.text)));assert.equal(loc.usage!.requests,2);
 const revised=structuredClone(q);revised.revision=2;revised.schemes[0].products[0].price='0.75';
 await store.patchQuote(q.id,1,revised,'admin');const cacheBefore=modelCalls;loc=await service.enqueueLocalization(q.id,2);job=await service.claimLocalization();await service.runLocalization(job,new AbortController().signal);
 loc=await service.localization(loc.id);assert.equal(loc.status,'succeeded');assert.equal(loc.usage!.requests,0);assert.equal(modelCalls,cacheBefore);assert.equal((await translationBudget.read()).daily.used,2);
 assert.deepEqual((await store.quote(q.id)).quote,revised);
 const cachedLoc=loc;
 // A lost worker lease fails the job without releasing an already committed count.
 const third=structuredClone(revised);third.revision=3;third.schemes[0].products[0].name='新的测试瓶';await store.patchQuote(q.id,2,third,'admin');
 loc=await service.enqueueLocalization(q.id,3);job=await service.claimLocalization();
 process.env.QUOTE_GEMINI_DAILY_LIMIT='3';await translationBudget.reserve();
 await store.pool.query("UPDATE localizations SET lease_until=now()-interval '1 second' WHERE id=$1",[job.id]);await service.claimLocalization();
 assert.equal((await service.localization(loc.id)).status,'failed');assert.equal((await translationBudget.read()).daily.used,3);
 results.push('partial first batch persists at quota failure; explicit retry only translates remainder; price-only revision uses cache at exhausted limit; Chinese quote unchanged; expired worker retains reserved count');

 app=await (await import('../../server/api.ts')).createApi();
 const nonce=randomBytes(16).toString('hex');app.get('/__budget_identity',async()=>({nonce,database,workspace:loaded.workspaceId}));
 const origin=await app.listen({host:'127.0.0.1',port:0});assert.ok(![5173,4173,3000,55432].includes(Number(new URL(origin).port)));let cookie='';
 async function request(path:string,method='GET',body?:any,auth=cookie){
  const identity=await (await originalFetch(origin+'/__budget_identity')).json();assert.deepEqual(identity,{nonce,database,workspace:loaded.workspaceId});
  const r=await originalFetch(origin+path,{method,headers:{Cookie:auth,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};
 }
 const setup=await request('/api/setup','POST',{name:'Budget Admin',password:'Synthetic-Budget-2026'},'');assert.equal(setup.status,200);cookie=setup.cookie!;
 let response=await request('/api/translation-status');assert.equal(response.status,200);assert.equal(response.data.budget.daily.used,3);assert.equal(response.data.available,true);assert.deepEqual(Object.keys(response.data).sort(),['available','budget']);assert.ok(!JSON.stringify(response.data).includes(process.env.GEMINI_API_KEY!));
 assert.equal((await request('/api/translation-usage')).status,200);
 await request('/api/members','POST',{name:'Budget Member',password:'Synthetic-Member-2026',role:'member'});
 const member=(await request('/api/login','POST',{name:'Budget Member',password:'Synthetic-Member-2026'},'')).cookie!;
 // Production HTTP must not serve backend files, even to workspace admins.
 for(const auth of ['',cookie,member]){
  for(const path of ['/server/private/gemini-config.json','/server/private/gemini-config.json?raw','/@fs/server/private/gemini-config.json','/.local/gemini-config.json']){
   const response=await originalFetch(origin+path,{headers:{Cookie:auth}});
   assert.equal(response.status,404);assert.ok(!(await response.text()).includes('apiKey'));
  }
 }

 assert.equal((await request('/api/translation-status','GET',undefined,member)).data.available,true);
 assert.equal((await request('/api/translation-config','GET',undefined,member)).status,404);
 assert.equal((await request('/api/translation-config','PUT',{apiKey:'synthetic-budget-key'},member)).status,404);
 assert.equal((await request('/api/translation-usage','GET',undefined,member)).data.daily.used,3);
 assert.equal((await request('/api/translation-usage','POST',{},member)).status,405);
 for(const path of ['/api/translation-config','/api/translation-status','/api/translation-usage'])assert.equal((await request(path,'GET',undefined,'')).status,401);
 assert.equal((await request('/api/translation-config','PUT',{daily:30})).status,404);
 for(const method of ['POST','PUT','PATCH','DELETE'])assert.equal((await request('/api/translation-status',method,{apiKey:'synthetic-budget-key'})).status,405);
 process.env.QUOTE_GEMINI_DAILY_LIMIT='invalid';response=await request('/api/translation-usage');assert.equal(response.status,503);assert.match(response.data.error,/配置无效/);
 process.env.QUOTE_GEMINI_DAILY_LIMIT='3';
 // Only an operator file write can change credentials, including for workspace admins.
 delete process.env.GEMINI_API_KEY;
 response=await request('/api/translation-status');assert.equal(response.data.available,false);
 await writeFile(process.env.QUOTE_GEMINI_CONFIG!,JSON.stringify({apiKey:'synthetic-config-key-not-real'}),{mode:0o600});
 const privateConfig=await readFile(process.env.QUOTE_GEMINI_CONFIG!,'utf8');
 for(const auth of [cookie,member]){
  for(const method of ['GET','POST','PUT','PATCH','DELETE'])assert.equal((await request('/api/translation-config',method,method==='GET'?undefined:{apiKey:'synthetic-replacement-key'},auth)).status,404);
  response=await request('/api/translation-status','GET',undefined,auth);assert.equal(response.status,200);assert.equal(response.data.available,true);
  assert.ok(!JSON.stringify(response.data).includes('synthetic-config-key-not-real'));
 }
 assert.equal(await readFile(process.env.QUOTE_GEMINI_CONFIG!,'utf8'),privateConfig);
 process.env.GEMINI_API_KEY='synthetic-budget-key';
 // A member uses the platform key without any credential configuration.
 process.env.QUOTE_GEMINI_DAILY_LIMIT='4';
 response=await request(`/api/quotes/${q.id}/localization`,'POST',{revision:3},member);assert.equal(response.status,200);
 job=await service.claimLocalization();assert.ok(job);await service.runLocalization(job,new AbortController().signal);
 assert.equal((await service.localization(response.data.id)).status,'succeeded');
 process.env.QUOTE_GEMINI_DAILY_LIMIT='3';
 // Keep the remaining UI/limit scenarios at their original synthetic count.
 await store.pool.query('UPDATE translation_budgets SET day_used=3,month_used=3 WHERE workspace_id=$1',[loaded.workspaceId]);
 // Exhausted request limits do not block rendering or downloading a cached translation.
 const exportBefore=modelCalls,exportUsage=(await translationBudget.read()).daily.used;
 const jobs=await import('../../server/jobs.ts'),renderer=await import('../../server/render-service.ts');
 const queued=await request('/api/pdf','POST',{quote:revised,language:'vi',localizationId:cachedLoc.id,localizationVersion:cachedLoc.version});
 assert.equal(queued.status,202,JSON.stringify(queued));const pdfJob=await jobs.claim();assert.ok(pdfJob);
 await renderer.render(pdfJob.quote,pdfJob.cache_key,pdfJob.renderer_hash,{id:pdfJob.id,token:pdfJob.token},new AbortController().signal,pdfJob.localization);
 const pdfState=await jobs.jobState(pdfJob.id);assert.equal(pdfState.status,'succeeded');
 const downloaded=await originalFetch(origin+pdfState.result.downloadUrl,{headers:{Cookie:cookie}});
 assert.equal(downloaded.status,200);const pdfBytes=Buffer.from(await downloaded.arrayBuffer());assert.equal(pdfBytes.subarray(0,5).toString(),'%PDF-');
 await writeFile(join(evidence,'cached-at-limit.pdf'),pdfBytes);
 const repeated=await request('/api/pdf','POST',{quote:revised,language:'vi',localizationId:cachedLoc.id,localizationVersion:cachedLoc.version});assert.equal(repeated.status,200);
 assert.equal(modelCalls,exportBefore);assert.equal((await translationBudget.read()).daily.used,exportUsage);
 results.push('at exhausted request limit: cached Vietnamese translation renders, downloads a real PDF and repeats via PDF cache with zero Gemini calls/consumption');
 results.push('admin/member can read platform status but cannot write credentials; removed config endpoint 404; status mutations 405; anonymous 401; private operator file remains unchanged; member translates with platform credentials');
 const {chromium}=await import('/Users/yuri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs');
 browser=await chromium.launch({headless:true});const context=await browser.newContext({viewport:{width:1400,height:1000},reducedMotion:'reduce'});
 const [cookieName,cookieValue]=cookie.split('=');await context.addCookies([{name:cookieName,value:cookieValue,domain:'127.0.0.1',path:'/'}]);
 const page=await context.newPage();const pageErrors:string[]=[];page.on('pageerror',(e:Error)=>pageErrors.push(e.message));
 await page.goto(origin+'/settings');await page.getByText('工作空间翻译用量：',{exact:false}).waitFor();
 assert.match(await page.locator('.settings-translation').innerText(),/今日 3\/3 次/);
 assert.equal(await page.locator('.settings-translation input').count(),0);
 assert.ok(!/Gemini|API|密钥/.test(await page.locator('.settings-translation').innerText()));
 await page.screenshot({path:join(evidence,'settings-budget.png'),fullPage:true,animations:'disabled'});
 await page.goto(`${origin}/quotes/${q.id}/preview`);await page.getByRole('button',{name:'越南语版',exact:true}).click();
 await page.getByText('工作空间翻译用量：',{exact:false}).waitFor();
 assert.match(await page.locator('.translation-workspace').innerText(),/次数.*上限|已达上限/);
 const languageTabs=await page.locator('.preview-toolbar .tabs > button').evaluateAll((buttons:HTMLElement[])=>buttons.map(button=>({
  text:button.textContent?.trim(),active:button.classList.contains('active'),color:getComputedStyle(button).color,borderColor:getComputedStyle(button).borderBottomColor,
 })));
 assert.deepEqual(languageTabs.map((tab:any)=>[tab.text,tab.active]),[['中文版',false],['越南语版',true]]);
 assert.notEqual(languageTabs[0].color,languageTabs[1].color);
 await writeFile(join(evidence,'language-tabs.json'),JSON.stringify({reducedMotion:true,screenshotAnimations:'disabled',tabs:languageTabs},null,2));
 await page.screenshot({path:join(evidence,'preview-budget.png'),fullPage:true,animations:'disabled'});assert.deepEqual(pageErrors,[]);
 process.env.QUOTE_GEMINI_DAILY_LIMIT='4';await page.reload();await page.getByRole('button',{name:'越南语版',exact:true}).click();
 await page.getByText('工作空间翻译用量：',{exact:false}).waitFor();
 assert.equal(await page.getByRole('link',{name:'翻译设置'}).count(),0);
 const hint=await page.getByText('工作空间翻译用量：',{exact:false}).innerText();assert.match(hint,/今日 3\/4 次/);assert.ok(!/UTC|重置|环境变量/.test(hint));
 process.env.QUOTE_GEMINI_DAILY_LIMIT='0';await page.goto(origin+'/settings');await page.getByText('平台翻译服务已暂停',{exact:false}).waitFor();
 const disabled=await page.getByText('工作空间翻译用量：',{exact:false}).innerText();assert.ok(!/重置|后可重试/.test(disabled));
 await page.screenshot({path:join(evidence,'disabled-budget.png'),fullPage:true,animations:'disabled'});assert.deepEqual(pageErrors,[]);
 results.push('real isolated browser shows settings and preview counts/reset/limit guidance; Vietnamese tab active and Chinese tab inactive in DOM; screenshots disable motion; normal preview is concise; zero limit shows long-term stop without reset recovery; no page errors');
 await writeFile(join(evidence,'report.json'),JSON.stringify({date:new Date().toISOString(),isolation:{database,port,workspace:loaded.workspaceId},liveGemini:false,results,modelCalls},null,2));
 console.log(JSON.stringify({evidence,liveGemini:false,results},null,2));
} catch(error) {console.error(error);process.exitCode=1;}
finally {
 globalThis.fetch=originalFetch;await browser?.close();await app?.close();if(!app)await store?.close();await admin.end();
 execFileSync(join(bin,'pg_ctl'),['-D',cluster,'-m','fast','-w','stop'],{stdio:'ignore'});
 for(const name of ['DATABASE_URL','QUOTE_WORKSPACE_ID','QUOTE_PDF_ROOT','GEMINI_API_KEY','QUOTE_GEMINI_CONFIG','QUOTE_DEEPSEEK_CONFIG','QUOTE_GEMINI_DAILY_LIMIT','QUOTE_GEMINI_MONTHLY_LIMIT']){
  if(savedEnv[name]===undefined)delete process.env[name];else process.env[name]=savedEnv[name];
 }
 assert.equal(unexpectedFetches,0,'Unmocked fetch in translation budget test');
}

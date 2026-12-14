import '../tests/translation/unit-isolation.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,stat,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {seed} from '../src/domain.ts';
import {createOrder} from '../src/documents.ts';
import {translationFields,type TranslationEntry} from '../src/localization.ts';
import {runLocalization} from './localization-service.ts';
import {Readable} from 'node:stream';
import {translateBatch,translationRetry,translationBusy,translationPrompt} from './gemini.ts';
import {deepseekConfig,deepseekStatus,saveDeepseekConfig,translateDeepSeekBatch} from './deepseek.ts';
import {translationBudget} from './translation-budget.ts';
import {store} from './store.ts';
import {ApiError} from './validation.ts';
import {authMiddleware} from './auth.ts';
import {localizationMiddleware} from './localization-api.ts';
// The settings middleware test covers account roles, so open access is turned off.
process.env.QUOTE_OPEN_ACCESS='0';
const fields=[{id:'a',path:[],source:'透明500 ml',context:'规格',mode:'translate' as const}];
const items=[{id:'0',text:'Trong suốt __K0__'}];
const gemini=()=>new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(items)}]}}]}));
const deepseek=(translations=items)=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({translations})}}],usage:{prompt_tokens:10,completion_tokens:5}}));
async function setup(t:any){
 const dir=await mkdtemp(join(tmpdir(),'deepseek-test-'));
 const old=process.env.QUOTE_DEEPSEEK_CONFIG,oldGemini=process.env.GEMINI_API_KEY;
 process.env.QUOTE_DEEPSEEK_CONFIG=join(dir,'config.json');process.env.GEMINI_API_KEY='test-gemini';
 t.after(async()=>{if(old===undefined)delete process.env.QUOTE_DEEPSEEK_CONFIG;else process.env.QUOTE_DEEPSEEK_CONFIG=old;if(oldGemini===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=oldGemini;await rm(dir,{recursive:true,force:true});});
 t.mock.method(store.pool,'query',()=>{throw new Error('No database in unit tests');});
 t.mock.method(store.pool,'connect',()=>{throw new Error('No database in unit tests');});
 t.mock.method(translationRetry,'wait',async()=>{});
 let reservations=0;t.mock.method(translationBudget,'reserve',async()=>{reservations++;return {} as any;});
 return {reservations:()=>reservations};
}
test('Gemini exhausted 503 retries falls back with shared prompt, guards and combined usage',async t=>{
 const state=await setup(t);await saveDeepseekConfig({apiKey:'test-backup',model:'custom-model'});
 let primary=0,backup=0;
 t.mock.method(globalThis,'fetch',async(url:any,options:any)=>{
  if(String(url).includes('googleapis')){primary++;return new Response('{}',{status:503});}
  backup++;assert.equal(url,'https://api.deepseek.com/chat/completions');assert.equal(options.headers.Authorization,'Bearer test-backup');
  const body=JSON.parse(options.body);assert.equal(body.model,'custom-model');assert.equal(body.response_format.type,'json_object');assert.ok(body.messages[0].content.startsWith(translationPrompt));assert.equal(JSON.parse(body.messages[1].content)[0].text,'透明__K0__');return deepseek();
 });
 const result=await translateBatch(fields);assert.deepEqual(result.translations,['Trong suốt 500 ml']);assert.equal(result.provider,'deepseek');assert.equal(primary,6);assert.equal(backup,1);assert.equal(state.reservations(),7);assert.equal(result.usage.requests,7);assert.equal(result.usage.input,10);
});
test('Gemini success never calls configured backup',async t=>{
 await setup(t);await saveDeepseekConfig({apiKey:'test'});let calls=0;
 t.mock.method(globalThis,'fetch',async(url:any)=>{assert.match(String(url),/googleapis/);calls++;return gemini();});
 assert.equal((await translateBatch(fields)).provider,'gemini');assert.equal(calls,1);
});
test('missing backup key preserves primary failure and makes no backup call',async t=>{
 await setup(t);let calls=0;t.mock.method(globalThis,'fetch',async(url:any)=>{assert.match(String(url),/googleapis/);calls++;return new Response('{}',{status:503});});
 await assert.rejects(translateBatch(fields),(e:any)=>e.message===translationBusy&&e.usage.requests===6);assert.equal(calls,6);
});
test('malformed primary result switches, missing backup fields fail shared validation',async t=>{
 await setup(t);await saveDeepseekConfig({apiKey:'test'});
 t.mock.method(globalThis,'fetch',async(url:any)=>String(url).includes('googleapis')?new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:'[]'}]}}]})):deepseek([]));
 await assert.rejects(translateBatch(fields),(e:any)=>e.usage.requests===2&&e.message==='翻译服务这会儿都很忙，已译好的部分保留了，请过几分钟再试。');
 await assert.rejects(translateDeepSeekBatch(fields,{apiKey:'test',model:'deepseek-flash'}),/不完整/);
});
test('both services fail with plain message, three backup retries and all attempts counted',async t=>{
 const state=await setup(t);await saveDeepseekConfig({apiKey:'test'});const delays:number[]=[];
 t.mock.method(translationRetry,'wait',async(ms:number)=>{delays.push(ms);});
 t.mock.method(globalThis,'fetch',async()=>new Response('{}',{status:503}));
 await assert.rejects(translateBatch(fields),(e:any)=>e.usage.requests===10&&e.message==='翻译服务这会儿都很忙，已译好的部分保留了，请过几分钟再试。');
 assert.equal(state.reservations(),10);assert.deepEqual(delays.slice(-3),[2000,4000,8000]);
});
test('backup retries connection, timeout, 429 and any 5xx with fresh signals',async t=>{
 await setup(t);await saveDeepseekConfig({apiKey:'test'});
 for(const failure of [429,500,501,'connection','timeout']){
  let backup=0;const signals:unknown[]=[];
  t.mock.method(globalThis,'fetch',async(url:any,options:any)=>{
   if(String(url).includes('googleapis'))return new Response('{}',{status:500});
   signals.push(options.signal);if(++backup===1){if(typeof failure==='string')throw new Error(failure);return new Response('{}',{status:failure});}return deepseek();
  });
  assert.equal((await translateBatch(fields)).usage.requests,8);assert.equal(backup,2);assert.notEqual(signals[0],signals[1]);
 }
});
test('budget rejection and cancellation never invoke backup',async t=>{
 await setup(t);await saveDeepseekConfig({apiKey:'test'});
 t.mock.method(globalThis,'fetch',async()=>{throw new Error('must not fetch');});
 t.mock.method(translationBudget,'reserve',async()=>{throw new ApiError(429,'次数已达上限');});
 await assert.rejects(translateBatch(fields),/次数已达上限/);
 await assert.rejects(translateBatch(fields,AbortSignal.abort()),/取消/);
});
test('private config uses restrictive permissions and status never returns secrets',async t=>{
 await setup(t);assert.deepEqual(await deepseekStatus(),{configured:false,model:'deepseek-flash'});
 assert.deepEqual(await saveDeepseekConfig({apiKey:'secret-value'}),{configured:true,model:'deepseek-flash'});
 await saveDeepseekConfig({model:'other-model'});assert.equal((await deepseekConfig()).apiKey,'secret-value');
 if (process.platform === 'win32') {
   execFileSync(join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', `
     $ErrorActionPreference = 'Stop'
     $user = [Security.Principal.WindowsIdentity]::GetCurrent().User
     $acl = Get-Acl -LiteralPath $env:QUOTE_DEEPSEEK_CONFIG
     $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
     if (!$acl.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $user -or
         $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -band [Security.AccessControl.FileSystemRights]::ExecuteFile) {
       throw 'Config file is not private'
     }
   `], {windowsHide: true, timeout: 15_000});
 } else {
   assert.equal((await stat(process.env.QUOTE_DEEPSEEK_CONFIG!)).mode&0o777,0o600);
 }
 assert.ok((await readFile(process.env.QUOTE_DEEPSEEK_CONFIG!,'utf8')).includes('secret-value'));
 assert.ok(!JSON.stringify(await deepseekStatus()).includes('secret-value'));
 await assert.rejects(saveDeepseekConfig({model:'bad model'}));await saveDeepseekConfig({apiKey:''});assert.equal((await deepseekStatus()).configured,false);
});
test('settings middleware requires administrator and same-origin writes without PostgreSQL or ports',async t=>{
 await setup(t);t.mock.method(store,'migrate',async()=>{});
 let role:string|null='member';t.mock.method(store.pool,'query',async()=>({rows:role?[{id:'user',name:'Test',role}]:[]} as any));
 async function call(method:string,body?:unknown,origin='http://localhost'){
  const req=Readable.from(body===undefined?[]:[Buffer.from(JSON.stringify(body))]) as any;
  req.url='/api/deepseek-config';req.method=method;req.headers={host:'localhost',origin,'content-type':'application/json',cookie:'trade_kit_session='+ 'a'.repeat(64)};
  let data:any;const res={statusCode:200,setHeader(){},end(text:string){data=JSON.parse(text);}} as any;
  await authMiddleware()(req,res,()=>{});await localizationMiddleware()(req,res,()=>{});return {status:res.statusCode,data};
 }
 assert.equal((await call('PUT',{apiKey:'secret'})).status,403);
 role=null;assert.equal((await call('GET')).status,401);
 role='admin';assert.equal((await call('PUT',{apiKey:'secret'},'http://elsewhere')).status,403);
 const saved=await call('PUT',{apiKey:'secret'});assert.equal(saved.status,200);assert.deepEqual(saved.data,{configured:true,model:'deepseek-flash'});
 assert.deepEqual((await call('GET')).data,saved.data);
});

test('worker fallback only sends unfinished text and persists provider while preserving existing entries',async t=>{
 await setup(t);await saveDeepseekConfig({apiKey:'test'});
 const data=seed(),quote=createOrder(data.templates[0],data);quote.schemes[0].products[0].name='待翻译特殊玻璃瓶';
 const fields=translationFields(quote),pending=fields.find(f=>f.source==='待翻译特殊玻璃瓶')!;
 let saved:TranslationEntry[]=fields.filter(f=>f.id!==pending.id).map(f=>({...f,text:f.fixed||f.source,origin:'manual'}));
 const existing=structuredClone(saved);let usage:any,status='';
 t.mock.method(store, 'glossary', async () => ({}));
 t.mock.method(store.pool,'query',async(sql:string,args:any[])=>{
  if(sql.startsWith('SELECT entries'))return {rows:[{entries:saved}]};
  if(sql.startsWith('UPDATE localizations SET entries')){saved=JSON.parse(args[2]);usage=args[3];status=args[4];return {rowCount:1};}
  throw new Error(sql);
 });
 t.mock.method(globalThis,'fetch',async(url:any,options:any)=>{
  const primary=String(url).includes('googleapis'),body=JSON.parse(options.body);
  const batch=JSON.parse(primary?body.contents[0].parts[0].text:body.messages[1].content);
  assert.equal(batch.length,1);assert.equal(batch[0].text,pending.source);
  return primary?new Response('{}',{status:503}):deepseek([{id:'0',text:'chai'}]);
 });
 await runLocalization({id:'job',quote_id:quote.id,revision:1,quote,token:'token',usage:{}},new AbortController().signal);
 assert.equal(status,'succeeded');assert.equal(usage.requests,7);
 assert.equal(saved.find(e=>e.id===pending.id)?.origin,'deepseek');
 for(const entry of existing)assert.equal(saved.find(e=>e.id===entry.id)?.text,entry.text);
});

test('DeepSeek uses explicit path, otherwise Gemini volume, otherwise local private directory',async t=>{
 const {deepseekConfigPath}=await import('./deepseek.ts');
 const {resolve}=await import('node:path');
 await setup(t);
 const explicit=process.env.QUOTE_DEEPSEEK_CONFIG!;
 const old=process.env.QUOTE_GEMINI_CONFIG;
 t.after(()=>{if(old===undefined)delete process.env.QUOTE_GEMINI_CONFIG;else process.env.QUOTE_GEMINI_CONFIG=old;});
 process.env.QUOTE_GEMINI_CONFIG=join(explicit,'..','volume','gemini-config.json');
 assert.equal(deepseekConfigPath(),explicit);
 delete process.env.QUOTE_DEEPSEEK_CONFIG;
 const expected=resolve(explicit,'..','volume','deepseek-config.json');
 assert.equal(deepseekConfigPath(),expected);
 await saveDeepseekConfig({apiKey:'shared-volume-secret'});
 assert.equal(JSON.parse(await readFile(expected,'utf8')).apiKey,'shared-volume-secret');
 assert.equal((await deepseekConfig()).apiKey,'shared-volume-secret');
 assert.equal((await deepseekStatus()).model,'deepseek-flash');
 delete process.env.QUOTE_GEMINI_CONFIG;
 assert.equal(deepseekConfigPath(),resolve('server/private/deepseek-config.json'));
});

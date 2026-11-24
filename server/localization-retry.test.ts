import '../tests/translation/unit-isolation.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {seed} from '../src/domain.ts';
import {createOrder} from '../src/documents.ts';
import {translationFields, type TranslationEntry} from '../src/localization.ts';
import {runLocalization} from './localization-service.ts';
import {store} from './store.ts';
import {translationBudget} from './translation-budget.ts';
import {translationRetry} from './gemini.ts';

test('worker saves completed translations during 503 failures and retries only unfinished text',async(t)=>{
 const previous=process.env.GEMINI_API_KEY;process.env.GEMINI_API_KEY='unit-test-key';
 const data=seed(),quote=createOrder(data.templates[0],data);
 quote.schemes[0].products[0].name='待翻译特殊玻璃瓶';
 const fields=translationFields(quote),pending=fields.find(f=>f.source==='待翻译特殊玻璃瓶')!;
 let saved:TranslationEntry[]=fields.filter(f=>f.id!==pending.id).map(f=>({...f,text:f.fixed||f.source,origin:'manual'}));
 let calls=0,fail=true;const statuses:string[]=[];
 t.mock.method(store, 'glossary', async () => ({}));
 t.mock.method(store.pool,'query',async(sql:string,args:any[])=>{
  if(sql.startsWith('SELECT entries'))return {rows:[{entries:saved}]};
  if(sql.startsWith('UPDATE localizations SET entries')){saved=JSON.parse(args[2]);statuses.push(args[4]);return {rowCount:1};}
  throw new Error(sql);
 });
 t.mock.method(translationBudget,'reserve',async()=>({} as any));
 t.mock.method(translationRetry,'wait',async()=>{});
 t.mock.method(globalThis,'fetch',async(_url:unknown,options:any)=>{
  calls++;const body=JSON.parse(options.body);const batch=JSON.parse(body.contents[0].parts[0].text);
  assert.equal(batch.length,1);assert.equal(batch[0].text,'待翻译特殊玻璃瓶');
  return fail?new Response('{}',{status:503}):new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:'[{"id":"0","text":"chai"}]'}]}}]}));
 });
 const job={id:'job',quote_id:quote.id,revision:1,quote,token:'token',usage:{}};
 try{
  await assert.rejects(runLocalization(job,new AbortController().signal),/太忙/);
  assert.equal(calls,6);assert.equal(saved.length,fields.length-1);
  const completed=structuredClone(saved);fail=false;
  await runLocalization(job,new AbortController().signal);
  assert.equal(calls,7);assert.equal(statuses.at(-1),'succeeded');
  for(const entry of completed)assert.equal(saved.find(e=>e.id===entry.id)!.text,entry.text);
 }finally{if(previous===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=previous;}
});

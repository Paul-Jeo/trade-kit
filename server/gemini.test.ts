import '../tests/translation/unit-isolation.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {protectedText,restoreText,translateBatch,stripContextEcho,translationRetry,translationBusy} from './gemini.ts';
import {translationBudget} from './translation-budget.ts';
import {store} from './store.ts';
test('literal guards reject missing, duplicated, changed tokens and untranslated Chinese',()=>{
 const source='WB-500，500 ml，USD 50，预付30%';const p=protectedText(source);assert.deepEqual(p.values,['WB-500','500 ml','USD','50','30%']);
 assert.equal(restoreText('__K0__, __K1__, __K2__ __K3__, trả trước __K4__',source,p.values),'WB-500, 500 ml, USD 50, trả trước 30%');
 for(const s of ['thiếu','__K0__ __K0__ __K2__ __K3__ __K4__','__K0__ __K1__ __K2__ __K3__ __K4__ 99','型号 __K0__ __K1__ __K2__ __K3__ __K4__'])assert.throws(()=>restoreText(s,source,p.values));
});
test('Gemini adapter maps IDs independent of order, reports usage and rejects truncated or mismatched responses without PostgreSQL',async(t)=>{
 const original=globalThis.fetch;const old=process.env.GEMINI_API_KEY;process.env.GEMINI_API_KEY='test-not-a-real-secret';
 // Unit tests mock reservation; any accidental default-pool access fails before a connection.
 const denyDatabase=()=>{throw new Error('Gemini adapter unit test must not access PostgreSQL');};
 const queryGuard=t.mock.method(store.pool,'query',denyDatabase);
 const connectGuard=t.mock.method(store.pool,'connect',denyDatabase);
 let reservations=0;
 t.mock.method(translationBudget,'reserve',async()=>({
  daily:{used:++reservations,limit:20,resetsAt:'2026-10-14T00:00:00.000Z'},
  monthly:{used:reservations,limit:200,resetsAt:'2026-11-01T00:00:00.000Z'},blocked:false,retryAt:null,
 }));
 const fields=[{id:'a',path:[],source:'透明500 ml',context:'规格',mode:'translate' as const},{id:'b',path:[],source:'模具费 USD 50',context:'费用',mode:'translate' as const}];
 let reason='STOP';let calls=0;
 globalThis.fetch=async(_url,options)=>{calls++;const body=JSON.parse(options!.body as string);assert.ok(body.systemInstruction);assert.ok(!JSON.stringify(body).includes(process.env.GEMINI_API_KEY!));return new Response(JSON.stringify({candidates:[{finishReason:reason,content:{parts:[{text:JSON.stringify([{id:'1',text:'Phí khuôn __K0__ __K1__'},{id:'0',text:'Trong suốt __K0__'}])}]}}],usageMetadata:{promptTokenCount:120,candidatesTokenCount:30}}));};
 try{const r=await translateBatch(fields);assert.deepEqual(r.translations,['Trong suốt 500 ml','Phí khuôn USD 50']);assert.equal(r.usage.input,120);reason='MAX_TOKENS';await assert.rejects(translateBatch(fields),(e:any)=>e.usage.input===120&&/完整/.test(e.message));assert.equal(calls,2);assert.equal(reservations,2);assert.equal(queryGuard.mock.callCount(),0);assert.equal(connectGuard.mock.callCount(),0);}finally{globalThis.fetch=original;if(old===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=old;}
});
test('Chinese counts and ordinals preserve numeric identity, changed amounts still fail',()=>{
 for(const [source,result] of [['报价一：采购 5,000 个','Báo giá __K0__: __K1__ cái'],['第三款：350 ml','Mẫu __K0__: __K1__'],['十二个，二十天','__K0__ cái, __K1__ ngày']]){
  const p=protectedText(source);assert.doesNotThrow(()=>restoreText(result,source,p.values));assert.throws(()=>restoreText(result+' 99',source,p.values),/数字/);
 }
});
test('temporary upstream 503 retries the failed batch and accounts for calls',async(t)=>{
 t.mock.method(translationRetry,'wait',async()=>{});
 const previous=process.env.GEMINI_API_KEY;process.env.GEMINI_API_KEY='unit-test-key';let calls=0,reservations=0;
 t.mock.method(translationBudget,'reserve',async()=>{reservations++;return {} as any;});
 t.mock.method(globalThis,'fetch',async()=>{calls++;if(calls===1)return new Response('{}',{status:503});return new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify([{id:'0',text:'__K0__ chai'}])}]}}]}));});
 try{const result=await translateBatch([{id:'count',path:[],source:'三瓶',context:'数量',mode:'translate'}]);assert.equal(result.translations[0],'3 chai');assert.equal(result.usage.requests,2);assert.equal(reservations,2);assert.equal(calls,2);}finally{if(previous===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=previous;}
});

test('remove only model-added field context prefixes and keep source-authored labels',()=>{
 assert.equal(stripContextEcho('Tên sản phẩm: Hũ đựng ớt','装辣椒的食品储存罐','产品名称'),'Hũ đựng ớt');
 assert.equal(stripContextEcho('Thông số sản phẩm: Chiều cao:','高度：','产品规格'),'Chiều cao:');
 assert.equal(stripContextEcho('Quy cách sản phẩm: 500 ml','500 ml','产品规格'),'500 ml');
 assert.equal(stripContextEcho('Tên sản phẩm: Hũ','产品名称：罐','产品名称'),'Tên sản phẩm: Hũ');
 assert.equal(stripContextEcho('Thông số sản phẩm: 500 ml','产品规格：500 ml','产品规格'),'Thông số sản phẩm: 500 ml');
 assert.equal(stripContextEcho('Tên sản phẩm: Hũ','名称说明','报价条款'),'Tên sản phẩm: Hũ');
});

test('temporary failures use five backoffs, fresh timeouts, and a plain failure message',async(t)=>{
 const previous=process.env.GEMINI_API_KEY;process.env.GEMINI_API_KEY='unit-test-key';
 const delays:number[]=[];const signals:unknown[]=[];let reservations=0;
 t.mock.method(translationRetry,'wait',async(ms:number)=>{delays.push(ms);});
 t.mock.method(translationBudget,'reserve',async()=>{reservations++;return {} as any;});
 t.mock.method(globalThis,'fetch',async(_url:unknown,options:any)=>{signals.push(options.signal);return new Response('{}',{status:503});});
 const fields=[{id:'a',path:[],source:'瓶',context:'产品',mode:'translate' as const}];
 try{
  await assert.rejects(translateBatch(fields),(e:any)=>e.message===translationBusy&&e.usage.requests===6);
  assert.equal(reservations,6);assert.equal(new Set(signals).size,6);
  [2000,4000,8000,16000,30000].forEach((base,i)=>assert.ok(delays[i]>=base&&delays[i]<base+300));
  assert.equal(delays.length,5);
  for(const status of [429,504,'timeout']){
   let count=0;t.mock.method(globalThis,'fetch',async()=>{if(++count===1){if(status==='timeout')throw new DOMException('timeout','TimeoutError');return new Response('{}',{status:status as number});}return new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:'[{"id":"0","text":"chai"}]'}]}}]}));});
   assert.deepEqual((await translateBatch(fields)).translations,['chai']);assert.equal(count,2);
  }
 }finally{if(previous===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=previous;}
});

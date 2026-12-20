import '../tests/translation/unit-isolation.ts';
import {mockTranslationProxy} from '../tests/translation-budget/mock.ts';
import {test, type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {type ParamRow, type Quote} from '../src/domain.ts';
import {seed} from '../src/seed.fixture.ts';
import {createOrder} from '../src/documents.ts';
import {edit, lookup, restore, upsert} from '../src/glossary.ts';
import {sameField, translationFields, type Localization, type TranslationLanguage} from '../src/localization.ts';
import {create, pickIntoOrder, unlink} from '../src/customers.ts';
import {claimLocalization, editLocalization, enqueueLocalization, localization, localizationForPdf, runLocalization} from './localization-service.ts';
import {buildRenderInput} from './render-input.ts';
import {cacheKey} from './render-service.ts';
import {store} from './store.ts';
import {TranslationBudget} from './translation-budget.ts';
import {checkChangedGlossaryNumbers, validateData} from './validation.ts';

const libraryId='test-library';
const param=(name:string,value:string,id='parameter'):ParamRow=>({id,name,value});

async function fixture(t:TestContext) {
 let data=seed(),revision=1;
 const rows=new Map<string,any>(),requests:string[][]=[];
 const now=new Date('2026-11-24T00:00:00Z');
 const budget=new TranslationBudget(store,undefined,()=>now);
 let usage={day_start:'2026-11-24',month_start:'2026-11-01',day_used:0,month_used:0};
 let characterRow = {day_start:'', day_used:0};
 let beforeReply:(()=>void)|undefined;

 t.mock.method(store,'migrate',async()=>{});
 t.mock.method(store,'quote',async(id:string)=>{
  const quote=data.quotes.find(q=>q.id===id);
  assert.ok(quote);
  return {quote:structuredClone(quote),workspaceRevision:revision};
 });
 function query(sql:string,args:any[],locks?:Set<string>) {
  const result=(row?:unknown)=>({rows:row===undefined?[]:[structuredClone(row)],rowCount:row===undefined?0:1});
  const matching=()=>[...rows.values()].find(row=>row.quote_id===args[1]&&row.revision===args[2]&&row.strategy===args[3]);
  const row=rows.get(args?.[1]);
  if(sql.startsWith('INSERT INTO localizations')){
   const [id,,quote_id,revision,strategy,quote,,model]=args;
   rows.set(id,{id,quote_id,revision,strategy,quote,status:'queued',model,entries:[],usage:{},version:1});
   return result();
  }
  if(sql.includes("status='failed'")&&sql.includes('lease_until<now()'))return result();
  if(sql.startsWith('SELECT * FROM localizations')&&sql.includes('SKIP LOCKED'))return result([...rows.values()].find(r=>r.status==='queued'));
  if(sql.startsWith('SELECT * FROM localizations')){
   if(sql.endsWith('FOR UPDATE'))locks?.add('localization');
   return result(sql.includes('quote_id=$2')?matching():row);
  }
  if(sql.startsWith('SELECT id FROM localizations')){
   locks?.add('localization');
   return result(row);
  }
  if(sql.startsWith('SELECT entries FROM localizations'))return {
   rows:[...rows.values()].filter(r=>r.quote_id===args[1]&&r.strategy===args[2]&&r.revision<=args[3]).map(r=>({entries:structuredClone(r.entries)})),
  };
  if(sql.includes("SET status='queued'")&&sql.includes("AND status='failed'"))return result();
  if(sql.includes("SET status='running'"))return result(Object.assign(rows.get(args[0]),{status:'running',lease_token:args[1]}));
  if(sql.includes('SET entries=$3,usage=$4')){
   assert.equal(row.lease_token,args[5]);
   return result(Object.assign(row,{entries:JSON.parse(args[2]),usage:structuredClone(args[3]),status:args[4]}));
  }
  if(sql.includes('SET entries=$3,version=version+1'))return result(Object.assign(row,{entries:JSON.parse(args[2]),version:row.version+1,status:args[3],error:args[4]}));
  if(sql.startsWith("SELECT data->'glossary'")){
   if(sql.endsWith('FOR UPDATE')){assert.ok(locks && locks.has('localization'));locks.add('workspace');}
   return result({glossary:data.glossary,glossaryRevision:data.glossaryRevision});
  }
  if(sql.startsWith('UPDATE workspace_state')){
   assert.ok(locks?.has('workspace'));
   assert.match(sql,/revision=revision\+1,data=data\|\|/);
   assert.deepEqual(Object.keys(args[1]).sort(),['glossary','glossaryRevision']);
   data={...data,...structuredClone(args[1])};revision++;
   return result();
  }
  if(sql.startsWith('INSERT INTO translation_budgets')){
   if(args.length===3)characterRow={day_start:args[1],day_used:args[2]};
   return result();
  }
  if(sql.startsWith('SELECT day_start::text,day_used'))return result(characterRow);
  if(sql.startsWith('SELECT day_start'))return result(usage);
  if(sql.startsWith('SELECT clock_timestamp'))return result({now});
  if(sql.startsWith('UPDATE translation_budgets')){
   usage={day_start:args[1],month_start:args[2],day_used:args[3],month_used:args[4]};
   return result();
  }
  throw new Error(sql);
 }
 t.mock.method(store.pool,'query',async(sql:string,args:any[])=>query(sql,args));
 t.mock.method(store,'transaction',async (fn: Parameters<typeof store.transaction>[0])=>{
  const locks=new Set<string>();
  return fn({query:async(sql:string,args:any[])=>query(sql,args,locks)} as any);
 });
 await mockTranslationProxy(t, async(_url:unknown,options:any)=>{
  const batch: {id:string;text:string;context:string}[]=JSON.parse(JSON.parse(options.body).messages[1].content);
  requests.push(batch.map(item=>item.text));
  beforeReply?.();beforeReply=undefined;
  const items=batch.map(item=>({id:item.id,text:item.text.replace(/[\u3400-\u9fff]+/g,'Texto ')}));
  return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({translations:items})}}]}));
 });

 function order(...products:ParamRow[][]) {
  const q=createOrder(data.templates[0],data);
  Object.assign(q.company,{nameEn:'Example Co.',addressEn:'1 Example Road',partnerAddress:''});
  Object.assign(q.doc!,{incoterm:'FOB',payment:'T/T',leadTime:'',origin:'China'});
  for(const doc of Object.values(q.doc!.docs!))doc.terms=[];
  const s=q.schemes[0];
  s.products=products.map((params,i)=>({...s.products[0],id:`test-product-${i}`,libraryId,name:'Product',unit:'pcs',params}));
  for(const p of s.products)if(p.packing)p.packing={...p.packing,packing:'Carton'};
  s.terms='';
  data.quotes.push(q);
  return q;
 }
 async function translate(q:Quote,language:TranslationLanguage='es') {
  const queued=await enqueueLocalization(q.id,q.revision,language);
  assert.equal(queued.status,'queued');
  const job=await claimLocalization();
  assert.equal(job?.id,queued.id);
  await runLocalization(job,new AbortController().signal);
  const done=await localization(queued.id);
  assert.equal(done.status,'succeeded');
  return done;
 }
 return {
  order,translate,requests,budget,
  get data(){return data;},
  get revision(){return revision;},
  setData(next:typeof data){data=next;revision++;},
  beforeReply(fn:()=>void){beforeReply=fn;},
 };
}
const parameterEntries=(loc:Localization)=>loc.entries.filter(e=>e.id.includes('/param/'));
const pdfData=(q:Quote,loc:Localization)=>buildRenderInput(q,'formal',loc,'quotation');
const pdfParams=(q:Quote,loc:Localization)=>pdfData(q,loc).schemes[0].products[0].params!;

test('a second Spanish order reuses product memory with zero provider requests and unchanged daily usage',async t=>{
 const f=await fixture(t);
 const a=await f.translate(f.order([param('表面','磨砂')]));
 assert.equal(f.requests.length,1);
 assert.deepEqual(parameterEntries(a).map(e=>e.origin),['openai','openai']);
 const before=(await f.budget.read()).daily.used;
 assert.equal(before,1);
 const q=f.order([param('表面','磨砂')]);q.schemes[0].products[0].params![0].id='fresh-param';
 const b=await f.translate(q);
 assert.equal(f.requests.length,1);
 assert.equal((await f.budget.read()).daily.used,before);
 assert.equal(b.usage?.requests,0);
 assert.ok(parameterEntries(b).every(e=>e.origin==='glossary'&&e.glossaryId&&e.glossaryRevision===1));
});

test('a library product name and spec are remembered with its parameters',async t=>{
 const f=await fixture(t);
 const named=()=>{const q=f.order([param('表面','磨砂')]);Object.assign(q.schemes[0].products[0],{name:'刮刀钻头',spec:'三翼'});return q;};
 const pick=(loc:Localization)=>loc.entries.filter(e=>/\/(name|spec\/line\/0)$/.test(e.id)&&e.id.includes('/product/')).map(e=>e.text);
 const a=await f.translate(named());
 assert.equal(f.requests.length,1);
 const q=named();q.schemes[0].products[0].id='other-row';
 const b=await f.translate(q);
 assert.equal(f.requests.length,1);
 assert.deepEqual(pick(b),pick(a));
 assert.equal(pick(b).length,2);
});

test('650 parameter fields above the raw character limit can all resolve from memory',async t=>{
 const f=await fixture(t);
 const params=Array.from({length:325},(_,i)=>param('特'.repeat(100)+i,'值'.repeat(100)+i,`param-${i}`));
 const q=f.order(params.slice(0,200),params.slice(200));
 let data=f.data;
 for(const row of params)for(const source of [row.name,row.value]){
  data=upsert(data,{source,language:'es',text:`Texto ${source.slice(100)}`,scope:'product',productId:libraryId,origin:'manual'});
 }
 f.setData(data);
 const loc=await f.translate(q);
 assert.equal(parameterEntries(loc).length,650);
 assert.ok(parameterEntries(loc).every(e=>e.origin==='glossary'));
 assert.equal(f.requests.length,0);
 assert.equal((await f.budget.read()).daily.used,0);
 const print=await localizationForPdf(loc.id,loc.version,q,'es');
 assert.equal(pdfData(q,print).schemes[0].products.flatMap(p=>p.params??[]).length,325);
});

test('PDF refreshes changed terms, protects manual edits and keys only referenced revisions',async t=>{
 const f=await fixture(t);
 const source='浅色';
 const q=f.order([param(source,'plate','one'),param(source,'plate','two')]);
 f.setData(upsert(f.data,{source,language:'es',text:'Claro',scope:'term',origin:'manual'}));
 const term=lookup(f.data,source,'es')!;
 const loc=await f.translate(q);
 const one=parameterEntries(loc).find(e=>e.id.endsWith('/one/name'))!;
 assert.equal(one.glossaryId,term.id);
 const edited=await editLocalization(loc.id,loc.version,[{id:one.id,text:'Suave'}]);
 const preview=()=>localizationForPdf(edited.id,edited.version,q,'es');
 const before=await preview();
 const oldInput=pdfData(q,before);
 assert.deepEqual(pdfParams(q,before).map(p=>p.name),['Suave','Claro']);
 f.setData(upsert(f.data,{source:'未引用',language:'es',text:'Otro',scope:'term',origin:'manual'}));
 assert.equal(cacheKey(q,'renderer',await preview(),'quotation'),cacheKey(q,'renderer',before,'quotation'));
 f.setData(edit(f.data,term.id,'Pálido'));
 const after=await preview();
 assert.deepEqual(pdfParams(q,after).map(p=>p.name),['Suave','Pálido']);
 const corrupted = structuredClone(f.data);
 corrupted.glossary!.find(entry => entry.id === term.id)!.text = 'Pálido 123';
 f.setData(corrupted);
 assert.deepEqual(pdfParams(q,await preview()).map(p=>p.name),['Suave','Claro']);
 assert.deepEqual(oldInput.schemes[0].products[0].params!.map(p=>p.name),['Suave','Claro']);
 assert.notEqual(cacheKey(q,'renderer',after,'quotation'),cacheKey(q,'renderer',before,'quotation'));
 assert.equal(parameterEntries(await localization(loc.id)).find(e=>e.id.endsWith('/two/name'))?.text,'Claro');
 assert.equal(f.requests.length,0);
});

test('Vietnamese fixed wording takes precedence over both product memory and general terms',async t=>{
 const f=await fixture(t);
 const q=f.order([param('材质','纸箱')]);
 f.setData(upsert(upsert(f.data,{source:'材质',language:'vi',text:'term',scope:'term',origin:'manual'}),
  {source:'纸箱',language:'vi',text:'product',scope:'product',productId:libraryId,origin:'manual'}));
 const loc=await f.translate(q,'vi');
 assert.deepEqual(parameterEntries(loc).map(e=>[e.text,e.origin,e.glossaryId]),[
  ['Chất liệu','fixed',undefined],['Thùng carton','fixed',undefined],
 ]);
 assert.equal(f.requests.length,0);
});

test('a manual parameter edit becomes the next order’s product translation',async t=>{
 const f=await fixture(t);
 const q=f.order([param('浅色','plate')]);
 f.setData(upsert(f.data,{source:'浅色',language:'es',text:'Claro',scope:'term',origin:'manual'}));
 const a=await f.translate(q);
 const name=parameterEntries(a).find(e=>e.source==='浅色')!;
 const version=f.revision;
 await editLocalization(a.id,a.version,[{id:name.id,text:'Suave'}]);
 const memory=lookup(f.data,'浅色','es',libraryId)!;
 assert.deepEqual([memory.text,memory.origin,memory.scope],['Suave','manual','product']);
 assert.equal(f.revision,version+1);
 const b=await f.translate(f.order([param('浅色','plate')]));
 assert.equal(parameterEntries(b).find(e=>e.source==='浅色')?.glossaryId,memory.id);
 assert.equal(parameterEntries(b).find(e=>e.source==='浅色')?.text,'Suave');
 assert.equal(f.requests.length,0);
});

test('more than 600 unmatched fields are sent in provider-sized batches',async t=>{
 const f=await fixture(t);
 const params=Array.from({length:301},(_,i)=>param(`尺寸${i}`,`颜色${i}`,`param-${i}`));
 const q=f.order(params.slice(0,200),params.slice(200));
 const loc=await f.translate(q);
 assert.equal(parameterEntries(loc).length,602);
 assert.equal(f.requests.flat().length,602);
 assert.equal(f.requests.length,16);
 assert.ok(f.requests.every(batch=>batch.length<=40));
 assert.equal((await f.budget.read()).daily.used,16);
});

test('the 60000-character limit still rejects unresolved text before provider use',async t=>{
 const f=await fixture(t);
 const params=Array.from({length:5},(_,i)=>param('字'.repeat(13000)+i,'value',`param-${i}`));
 const q=f.order(params);
 await assert.rejects(enqueueLocalization(q.id,q.revision,'es'),{status:413,message:/60000/});
 assert.equal(f.requests.length,0);
});

test('writeback reads the latest workspace and preserves a newer manual translation',async t=>{
 const f=await fixture(t);
 const q=f.order([param('表面','磨砂')]);
 f.beforeReply(()=>{
  const latest=upsert(f.data,{source:'表面',language:'es',text:'Superficie',scope:'product',productId:libraryId,origin:'manual'});
  f.setData({...latest,company:{...latest.company,contact:'Concurrent edit'}});
 });
 const loc=await f.translate(q);
 const memory=lookup(f.data,'表面','es',libraryId)!;
 assert.equal(f.data.company.contact,'Concurrent edit');
 assert.deepEqual([memory.text,memory.origin,memory.revision],['Superficie','manual',1]);
 assert.equal(parameterEntries(loc).find(e=>e.source==='表面')?.text,'Superficie');
 assert.equal(lookup(f.data,'磨砂','es',libraryId)?.origin,'openai');
 assert.equal(f.data.glossaryRevision,2);
});

const address = '买方路 12 号';
const providerAddress = '买方路 __K0__ 号';
const buyer = () => create({name:'Example Buyer', address, contact:'', phone:'', registration:'', email:'', note:''});
const buyerAddress = (loc:Localization) => loc.entries.find(e=>e.id==='doc/buyerAddress')!;
function customerOrder(f:Awaited<ReturnType<typeof fixture>>, customer=buyer()) {
 const source=f.order();
 const {order}=pickIntoOrder(source,customer);
 Object.assign(source,order);
 return source;
}

test('a second order for the same customer and address reuses Spanish with zero requests or budget use',async t=>{
 const f=await fixture(t),customer=buyer();
 const a=await f.translate(customerOrder(f,customer));
 assert.deepEqual(f.requests,[[providerAddress]]);
 assert.equal(buyerAddress(a).customerId,customer.id);
 const memory=lookup(f.data,address,'es',undefined,customer.id)!;
 assert.equal(memory.scope,'customer');
 assert.equal(memory.origin,'openai');
 const before=(await f.budget.read()).daily.used;
 const q=customerOrder(f,customer);
 const b=await f.translate(q);
 assert.equal(b.usage?.requests,0);
 assert.equal(f.requests.length,1);
 assert.equal((await f.budget.read()).daily.used,before);
 assert.deepEqual([buyerAddress(b).text,buyerAddress(b).origin,buyerAddress(b).glossaryId],[buyerAddress(a).text,'glossary',memory.id]);
 assert.equal(lookup(f.data,address,'es',undefined,buyer().id),undefined);
 assert.equal(lookup(f.data,address,'de',undefined,customer.id),undefined);
 const field=(order:Quote)=>translationFields(order,'es').find(e=>e.id==='doc/buyerAddress')!;
 assert.equal(sameField(field(q),field(unlink(q))),false);
 assert.equal(sameField(field(q),field(pickIntoOrder(q,buyer()).order)),false);
});

test('a manual customer address edit becomes the next order’s translation and glossary edits refresh old PDFs',async t=>{
 const f=await fixture(t),customer=buyer();
 const term=upsert(f.data,{scope:'term',source:address,language:'es',text:'Calle de muestra 12',origin:'manual'});
 f.setData(term);
 const q=customerOrder(f,customer);
 const a=await f.translate(q);
 assert.equal(buyerAddress(a).text,'Calle de muestra 12');
 const manual=await editLocalization(a.id,a.version,[{id:buyerAddress(a).id,text:'Calle del cliente 12'}]);
 const memory=lookup(f.data,address,'es',undefined,customer.id)!;
 assert.deepEqual([memory.origin,memory.text],['manual','Calle del cliente 12']);
 const b=await f.translate(customerOrder(f,customer));
 assert.deepEqual([buyerAddress(b).text,buyerAddress(b).glossaryId],[memory.text,memory.id]);
 assert.equal(f.requests.length,0);
 const before=await localizationForPdf(manual.id,manual.version,q,'es');
 f.setData(edit(f.data,memory.id,'Avenida del cliente 12'));
 const after=await localizationForPdf(manual.id,manual.version,q,'es');
 assert.equal(pdfData(q,after).doc?.buyerAddress,'Avenida del cliente 12');
 assert.notEqual(cacheKey(q,'renderer',after,'quotation'),cacheKey(q,'renderer',before,'quotation'));
});

test('unlinked orders never read or write customer address memory, even after a manual edit',async t=>{
 const f=await fixture(t),customer=buyer();
 f.setData(upsert(f.data,{scope:'customer',customerId:customer.id,source:address,language:'es',text:'Calle privada 12',origin:'manual'}));
 const unlinked=()=>{const q=f.order();q.doc!.buyerAddress=address;return q;};
 const a=await f.translate(unlinked());
 assert.equal(Object.hasOwn(buyerAddress(a),'customerId'),false);
 assert.equal(buyerAddress(a).origin,'openai');
 const glossary=f.data.glossary;
 await editLocalization(a.id,a.version,[{id:buyerAddress(a).id,text:'Calle manual 12'}]);
 const b=await f.translate(unlinked());
 assert.equal(buyerAddress(b).text,buyerAddress(a).text);
 assert.deepEqual(f.requests,[[providerAddress],[providerAddress]]);
 assert.equal(f.data.glossary,glossary);
});

test('customer memory rejects changed address numbers in writes and ignores invalid stored translations',async t=>{
 const f=await fixture(t),customer=buyer();
 const input={scope:'customer',customerId:customer.id,source:address,language:'es',text:'Calle 12',origin:'manual'} as const;
 const valid=upsert(f.data,input);
 const entry=valid.glossary![0];
 assert.throws(()=>upsert(f.data,{...input,text:'Calle 13'}),/数字/);
 assert.throws(()=>edit(valid,entry.id,'Calle 13'),/数字/);
 const bad={...entry,text:'Calle 13',history:[{text:'Calle 14',origin:'manual' as const,at:entry.updated}]};
 const invalid={...valid,glossary:[bad]};
 assert.throws(()=>restore(invalid,entry.id,0),/数字/);
 assert.equal(lookup(invalid,address,'es',undefined,customer.id),undefined);
 assert.equal(lookup(upsert(invalid,{...input,scope:'term',text:'Term 12'}),address,'es',undefined,customer.id)?.scope,'term');
 f.setData(invalid);
 const q=customerOrder(f,customer);
 const loc=await f.translate(q);
 assert.deepEqual(f.requests,[[providerAddress]]);
 assert.equal(buyerAddress(loc).origin,'openai');
 assert.notEqual(buyerAddress(loc).text,bad.text);
 await assert.rejects(editLocalization(loc.id,loc.version,[{id:buyerAddress(loc).id,text:'Calle 99'}]),{status:400,message:/数字/});
 const saved=lookup(f.data,address,'es',undefined,customer.id)!;
 f.setData({...f.data,glossary:[{...saved,text:'Calle 13',revision:saved.revision+1}]});
 assert.equal(buyerAddress(await localizationForPdf(loc.id,loc.version,q,'es')).text,buyerAddress(loc).text);
});

test('workspace validation distinguishes customer glossary scope and rejects duplicate identities',()=>{
 const customer=buyer();
 const term={source:address,language:'es',text:'Calle 12',origin:'manual'} as const;
 const data=upsert(upsert(seed(),{...term,scope:'term'}),{...term,scope:'customer',customerId:customer.id});
 assert.equal(validateData(data),data);
 const entry=lookup(data,address,'es',undefined,customer.id)!;
 for(const patch of [{customerId:undefined},{customerId:''},{scope:'term'},{productId:'p'}]){
  assert.throws(()=>validateData({...data,glossary:[{...entry,...patch}]}),{status:400});
 }
 assert.throws(()=>validateData({...data,glossary:[entry,{...entry,id:'other'}]}),/术语重复/);
});

test('untouched legacy term glossary entries do not block order saves while edits and new bad terms fail and lookup ignores them',()=>{
 const legacyTerm = {
  id: 'legacy-term-1', source: 'A1', language: 'en' as const, text: 'A2',
  scope: 'term' as const, origin: 'manual' as const, updated: '2026-10-01T00:00:00.000Z', revision: 1, history: [],
 };
 const current = {...seed(), glossary: [legacyTerm], glossaryRevision: 1};
 const nextWithOrder = {...structuredClone(current), quotes: [...current.quotes, {...structuredClone(current.quotes[0]), id: 'order-2', number: 'QT-TEST-002'}]};
 assert.equal(validateData(nextWithOrder, true, {allowLegacyTermNumbers: true}), nextWithOrder);
 assert.doesNotThrow(() => checkChangedGlossaryNumbers(nextWithOrder, current));
 assert.equal(lookup(nextWithOrder, 'A1', 'en'), undefined);
 assert.throws(() => checkChangedGlossaryNumbers(nextWithOrder, null), {status: 400, message: /数字/});
 const modifiedLegacy = {...structuredClone(nextWithOrder), glossary: [{...legacyTerm, text: 'A3'}]};
 assert.throws(() => checkChangedGlossaryNumbers(modifiedLegacy, current), {status: 400, message: /数字/});
 const addedBad = {...structuredClone(nextWithOrder), glossary: [...current.glossary, {...legacyTerm, id: 'new-bad', source: 'B1', text: 'B2'}]};
 assert.throws(() => checkChangedGlossaryNumbers(addedBad, current), {status: 400, message: /数字/});
});

test('character budget is shared across requests and rejects excess before sending', async t => {
 const previous=process.env.QUOTE_TRANSLATION_DAILY_CHAR_LIMIT;
 t.after(()=>{
  if(previous===undefined)delete process.env.QUOTE_TRANSLATION_DAILY_CHAR_LIMIT;
  else process.env.QUOTE_TRANSLATION_DAILY_CHAR_LIMIT=previous;
 });
 process.env.QUOTE_TRANSLATION_DAILY_CHAR_LIMIT='5';
 const {budget}=await fixture(t);
 await budget.reserve(3);
 await assert.rejects(budget.reserve(3),/翻译字符额度不足/);
 assert.equal((await budget.read()).daily.used,1);
 await budget.reserve(2);
 assert.equal((await budget.read()).blocked,true);
 assert.equal((await budget.read()).daily.used,2);
});

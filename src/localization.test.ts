import {createOrder, documentView} from './documents.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {columnsFor, addProductColumn, setProductField} from './domain.ts';
import {seed} from './seed.fixture.ts';
import {translationFields,applyTranslations,sameField,entriesMatch,needsContractTranslation} from './localization.ts';
test('new products require translation and numbered legacy FOB clauses use the canonical translation',()=>{
 const q=seed().quotes[0];delete q.sharedTerms;
 q.schemes=q.schemes.slice(0,1);const s=q.schemes[0];s.trade='FOB';
 s.products[0].name='便携提手';s.terms='1. 贸易条款：FOB。以上产品价格均按 FOB 条款报价。\n2. FOB 深圳港，运费另计。';
 const fields=translationFields(q);
 assert.equal(fields.find(f=>f.context==='产品名称')?.fixed,undefined);
 const terms=fields.filter(f=>f.context==='报价条款');
 assert.equal(terms[0].fixed,'Điều kiện thương mại: FOB. Giá của tất cả sản phẩm trên được báo theo điều kiện FOB.');
 assert.equal(terms[1].fixed,undefined);
});
test('localization includes visible custom labels and selected values without translating numeric or identity fields',()=>{
 const q=seed().quotes[0];q.extras=[{id:'hidden',label:'秘密',type:'text',value:'不发送',showInPdf:false},{id:'option',type:'select',label:'颜色',value:'clear',options:[{code:'clear',label:'透明'},{code:'red',label:'红色'}]}];
 const fs=translationFields(q);assert.ok(fs.some(f=>f.source==='透明'));assert.ok(!fs.some(f=>['红色','秘密','不发送',q.phone,q.schemes[0].products[0].price].includes(f.source)&&f.source));
 const entries=fs.map(f=>({...f,text:f.fixed??f.source,origin:'manual' as const}));
 const translated=applyTranslations(q,entries);assert.equal(translated.schemes[0].products[0].price,q.schemes[0].products[0].price);assert.equal(translated.schemes[0].products[0].model,q.schemes[0].products[0].model);assert.equal(translated.extras[1].value,'clear');assert.equal(q.schemes[0].productColumns,undefined);
 assert.throws(()=>applyTranslations(q,entries.slice(1)),/不完整/);
});
test('stable field identity survives product reorder; changed product context invalidates dependent specs, prices do not',()=>{
 const q=seed().quotes[0];const p=q.schemes[0].products[0];q.schemes[0].products.push({...structuredClone(p),id:'other',name:'茶壶'});q.schemes[0].productColumns=columnsFor(q.schemes[0]);
 const original=translationFields(q);q.schemes[0].products.reverse();q.schemes[0].products[1].price='2.5';
 const after=translationFields(q);for(const f of original)assert.ok(sameField(f,after.find(x=>x.id===f.id)!));
 const entries=original.map(f=>({...f,text:f.source==='标准不锈钢保温杯'?'Cốc giữ nhiệt':f.source,origin:'gemini' as const}));assert.equal(applyTranslations(q,entries).schemes[0].products[1].name,'Cốc giữ nhiệt');
 q.schemes[0].products[1].name='新品';assert.throws(()=>applyTranslations(q,entries),/不一致/);
});

test('approved company fields are fixed and terms keep their source line boundaries',()=>{
 const q=seed().quotes[0];q.schemes[0].terms='含杯盖。\n\n不含杯子。\n预付款30%。';
 Object.assign(q.company,{nameVi:'Công ty Ví dụ',addressVi:'Số 1 đường Mẫu'});
 const fs=translationFields(q);const company=fs.filter(f=>f.id.startsWith('company/')&&f.fixed);assert.equal(company.length,2);
 assert.ok(company.every(f=>f.mode==='preserve'&&!/[\u3400-\u9fff]/.test(f.fixed!)));
 const terms=fs.filter(f=>f.context==='报价条款');assert.equal(terms.length,3);
 const vi=['Bao gồm nắp.','Không bao gồm cốc.','Thanh toán trước 30%.'];
 const entries=fs.map(f=>({...f,text:f.fixed??(f.context==='报价条款'?vi[terms.indexOf(f)]:f.source),origin:'fixed' as const}));
 const output=applyTranslations(q,entries);assert.equal(output.company.name,company.find(f=>f.id==='company/name')!.fixed);assert.equal(output.schemes[0].terms,vi[0]+'\n\n'+vi[1]+'\n'+vi[2]);
 assert.ok(entriesMatch(q,entries));
 const legacy=entries.filter(f=>f.line===undefined);legacy.push({id:`scheme/${q.schemes[0].id}/terms`,path:['schemes',0,'terms'],source:q.schemes[0].terms,context:'报价条款',mode:'translate',text:vi.join(' '),origin:'fixed'});assert.equal(entriesMatch(q,legacy),false);
 delete q.company.nameVi;delete q.company.addressVi;q.company.name='Another company';q.company.address='Different address';const changed=translationFields(q);assert.ok(!changed.find(f=>f.id==='company/name')!.fixed);assert.ok(!changed.find(f=>f.id==='company/address')!.fixed);
});

// Phase 001 (T016): one table of languages; Vietnamese keeps its strategy and wording.
test('language table keeps the Vietnamese strategy and adds formal foreign contracts',async()=>{
 const {languageTable,strategyOf,languageOfStrategy,translationStrategy}=await import('./localization.ts');
 assert.equal(translationStrategy,'gemini-vi-v3');assert.equal(strategyOf('vi'),'gemini-vi-v3');
 assert.deepEqual(languageTable.map(l=>l.code),['zh','vi','en','es','de','fr']);
 for(const code of ['en','es','de','fr'] as const){
  const l=languageTable.find(x=>x.code===code)!;
  assert.equal(l.strategy,`gemini-${code}-v1`);assert.equal(languageOfStrategy(l.strategy),code);
  assert.deepEqual(l.documents,['quotation','proforma','contract','commercial','packing']);assert.deepEqual(l.layouts,['formal']);
 }
 assert.equal(languageOfStrategy(undefined),undefined);assert.equal(languageOfStrategy('other'),undefined);
});
test('company name and address come from the order snapshot per language and never go to translation',async()=>{
 const {createOrder}=await import('./documents.ts');const {newCompany,saveCompany,upgradeCompanies}=await import('./companies.ts');
 const data=saveCompany(upgradeCompanies(seed()),{...newCompany(),id:'company-x',name:'虚构机械有限公司',address:'虚构市工业路 1 号',nameEn:'Example Machinery Co., Ltd.',addressEn:'1 Industry Road'});
 const q=createOrder(data.templates[0],data,'company-x');q.schemes[0].products[0].name='便携提手';
 Object.assign(q.doc!,{place:'河北邢台'});q.doc!.knownVi=[{zh:'河北邢台',vi:'Hình Đài, Hà Bắc'}];
 const company=(language:'vi'|'de',k:string)=>translationFields(q,language).find(f=>f.id===`company/${k}`)!;
 for(const language of ['de','vi'] as const){
  assert.equal(company(language,'name').fixed,'Example Machinery Co., Ltd.',`${language}: English when there is no Vietnamese`);
  assert.equal(company(language,'address').fixed,'1 Industry Road');assert.equal(company(language,'name').mode,'preserve');
 }
 q.company.nameVi='Công ty Ví dụ';assert.equal(company('vi','name').fixed,'Công ty Ví dụ');assert.equal(company('de','name').fixed,'Example Machinery Co., Ltd.');
 const de=translationFields(q,'de'),vi=translationFields(q);
 assert.equal(vi.find(f=>f.source==='便携提手')!.fixed,undefined);assert.equal(de.find(f=>f.source==='便携提手')!.fixed,undefined,'the Vietnamese wording table is Vietnamese only');
 assert.equal(vi.find(f=>f.id==='doc/place')!.fixed,'Hình Đài, Hà Bắc');
 assert.equal(de.find(f=>f.id==='doc/place')!.fixed,undefined,'German does not use a saved Vietnamese default');
 const entries=de.map(f=>({...f,text:f.fixed??'Text',origin:'manual' as const}));
 const out=applyTranslations(q,entries,'de');assert.equal(out.company.name,'Example Machinery Co., Ltd.');assert.equal(out.company.address,'1 Industry Road');
 assert.ok(entriesMatch(q,entries,'de'));assert.equal(entriesMatch(q,entries),false,'German entries do not count as Vietnamese');
});
test('the English name and address check names what is missing, spaces count as missing',async()=>{
 const {englishIdentityProblem}=await import('./localization.ts');const {createOrder}=await import('./documents.ts');
 const data=seed();const q=createOrder(data.templates[0],data);
 Object.assign(q.company,{nameEn:'Example Co.',addressEn:'1 Road'});
 for(const language of ['en','es','de','fr'] as const)assert.equal(englishIdentityProblem(q,language),undefined);
 assert.equal(englishIdentityProblem({...q,company:{...q.company,nameEn:''}},'de'),'这张订单还没有英文名称，请先补上，再出德语单据。');
 assert.equal(englishIdentityProblem({...q,company:{...q.company,addressEn:''}},'fr'),'这张订单还没有英文地址，请先补上，再出法语单据。');
 assert.equal(englishIdentityProblem({...q,company:{...q.company,nameEn:'  ',addressEn:' \n'}},'en'),'这张订单还没有英文名称和地址，请先补上，再出英语单据。');
 for(const language of ['zh','vi'] as const)assert.equal(englishIdentityProblem({...q,company:{...q.company,nameEn:'',addressEn:''}},language),undefined);
});

test('four foreign languages mark contract text separately and keep quantity-dependent units',async()=>{
 const {createOrder}=await import('./documents.ts');
 const data=seed();const q=createOrder(data.templates[0],data);
 Object.assign(q.doc!,{place:'河北邢台',latePolicy:'每日按万分之五支付违约金',law:'中国法律',forum:'仲裁委员会',supplement:'补充一\n补充二'});
 q.doc!.docs!.contract.terms=[{id:'c1',text:'合同备注'}];
 q.schemes[0].products=[{...q.schemes[0].products[0],id:'p1',unit:'只',quantity:'1200'},{...q.schemes[0].products[0],id:'p2',unit:'只',quantity:'1'}];
 const contract=(fs:ReturnType<typeof translationFields>)=>fs.filter(f=>/^doc\/(place|latePolicy|law|forum|supplement)|docs\/contract\//.test(f.id));
 for(const language of ['en','es','de','fr'] as const){
  const fs=translationFields(q,language);
  assert.equal(contract(fs).length,7,language);
  assert.deepEqual(fs.filter(f=>f.contractOnly),contract(fs));
  assert.ok(contract(fs).every(f=>!f.fixed),'Vietnamese defaults are not reused for other languages');
  const full=fs.map(f=>({...f,text:f.fixed??f.source,origin:'manual' as const}));
  const old=full.filter(e=>!e.contractOnly);
  assert.ok(needsContractTranslation(q,old,language));
  assert.ok(!needsContractTranslation(q,full,language));
  assert.throws(()=>applyTranslations(q,old,language,'contract'),/请补翻/);
  for(const view of ['quotation','proforma','commercial','packing'] as const){
   assert.ok(entriesMatch(q,old,language,view));
   assert.ok(entriesMatch(q,full,language,view));
   assert.deepEqual(applyTranslations(q,old,language,view),applyTranslations(q,full,language,view));
  }
  assert.equal(fs.find(f=>f.id.endsWith('p1/unit'))!.context,'计量单位（数量不是 1，用复数）');
  assert.equal(fs.find(f=>f.id.endsWith('p2/unit'))!.context,'计量单位（数量是 1，用单数）');
 }
 const vi=translationFields(q);
 assert.equal(contract(vi).length,7,'Vietnamese still translates the contract');
 assert.ok(vi.every(f=>!f.contractOnly),'saved Vietnamese entries keep their original shape');
 assert.ok(vi.filter(f=>f.id.endsWith('/unit')).every(f=>f.context==='计量单位'),'Vietnamese units unchanged');
});

test('company template orders reuse saved labels while legacy orders still translate columns', () => {
 const data=seed();const q=createOrder(data.templates[0],data);
 const s=q.schemes[0];
 const column=addProductColumn(s,'自定义名称','text');
 setProductField(s.products[0],column,'示例参数值');
 q.companyTemplate!.docs.proforma.columns.find(c=>c.key==='spec')!.label='参数';
 q.companyTemplate!.labels={'参数':{en:{text:'Parameters',manual:true}}};
 s.products[0].name='示例保温杯';
 const fields=translationFields(q,'en');
 assert.ok(fields.some(f=>f.source==='示例保温杯'));
 assert.ok(fields.some(f=>f.source==='示例参数值'));
 assert.ok(!fields.some(f=>f.id.includes('/column/')||['参数','自定义名称'].includes(f.source)||f.context.includes('自定义名称')));
 const entries=fields.map(f=>({...f,text:f.fixed??f.source,origin:'manual' as const}));
 const view=documentView(applyTranslations(q,entries,'en'),'proforma');
 assert.equal(view._labels?.['参数'].en?.text,'Parameters');
 delete q.companyTemplate;
 assert.ok(translationFields(q,'en').some(f=>f.id.includes('/column/')&&f.source==='自定义名称'));
});

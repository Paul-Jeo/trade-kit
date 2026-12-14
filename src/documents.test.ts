import {test} from 'node:test';
import assert from 'node:assert/strict';
import {columnsFor, addProductColumn, setProductField, moveColumn, reorderColumn, removeProductColumn, totals, schemeTotalLabel, seed, product, quoteIssues, company, quoteErrors} from './domain.ts';
import {boughtProducts, copyOrder, createOrder, docTypes, defaultDocumentSettings, orderDocumentTypes, orderProducts, orderRecordView, documentView, emptyPacking, formatMeasure, orderProduct, packingRow, packingSummary, orderLayout, orderLayoutIn, fillOrderZalo, fillSeller} from './documents.ts';
import {companiesOf, findCompany, newCompany, saveCompany, updateCompany} from './companies.ts';
import {companyVietnamese} from './company-vietnamese.ts';
import {translationFields, applyTranslations, languageTable} from './localization.ts';
import {phase4, phase5} from './features.ts';
import {buildPublicOrderShare} from './share-view.ts';
import {validateData} from '../server/validation.ts';
import {legacyStageBaseline} from './order-stage-legacy.fixture.ts';
import {orderRequirements} from './orders/required.ts';
import {orderProblems} from './orders/disclosure.ts';

function order() {
 const d=seed();d.documentSettings=defaultDocumentSettings(d.company);
 d.documentSettings.profiles.dongming.registration='91130582TEST';d.documentSettings.profiles.dongming.bank.account='6222';
 d.documentSettings.contract={place:{zh:'河北邢台',vi:'Hình Đài, Hà Bắc'},latePolicy:{zh:'按日万分之五',vi:''},law:{zh:'',vi:''},forum:{zh:'',vi:''},prepayment:'30',inspectionDays:'7'};
 const q=createOrder(d.templates[0],d);d.quotes.unshift(q);return {d,q};
}
function filled() {
 const {d,q}=order();q.customer='Buyer';Object.assign(q.doc!,{law:'中国法律',forum:'贸仲'});
 q.schemes[0].products=[{...orderProduct(),name:'瓶',quantity:'100',price:'1'},{...orderProduct(),name:'瓶',quantity:'500',price:'0.9',quoteOnly:true}];
 return {d,q};
}

const legacyCases=['blank','mixed','allQuoteOnly','packed'] as const;

function legacyStageFixture(kind: typeof legacyCases[number]) {
 const {q}=kind==='blank' ? order() : filled();
 Reflect.deleteProperty(q.doc!, 'stage');
 q.id='order';q.number='OR-2026112501';q.date='2026-11-25';q.updated='2026-11-25T00:00:00.000Z';
 q.company={name:'Seller',address:'Example Road',contact:'',phone:'',email:'',zalo:'',partner:'Partner',partnerAddress:'Example Street'};
 for(const entry of Object.values(q.doc!.docs!)){
  entry.number=entry.number.replace(/\d+$/, '2026112501');entry.date=q.date;
  entry.terms.forEach((term,i)=>{term.id=`term-${i+1}`;});
 }
 const s=q.schemes[0];s.id='scheme';
 s.products.forEach((p,i)=>{p.id=`row-${i+1}`;});
 if(kind==='allQuoteOnly')s.products.forEach(p=>{p.quoteOnly=true;});
 if(kind==='packed')s.products[0].packing={...emptyPacking(),perCarton:'50',grossPerCarton:'5'};
 return q;
}

test('new orders and added order products default to bottles',()=>{
 const {q}=order();
 assert.equal(q.schemes[0].products[0].unit,'瓶');
 assert.equal(orderProduct().unit,'瓶');
});
test('a new order copies its company profile; editing the order or the profile later keeps them apart',()=>{
 const {d,q}=order();
 assert.equal(q.docType,'order');assert.match(q.number,/^OR-\d{10}$/);const serial=q.number.slice(3);
 assert.deepEqual(Object.values(q.doc!.docs!).map(e=>e.number),['QT-','PI-','SC-','CI-','PL-'].map(p=>p+serial));
 assert.equal(q.companyId,'dongming');assert.equal(q.doc!.seller,'dongming');
 assert.equal(q.company.name,company.name);assert.equal(q.company.partner,company.partner);assert.equal(q.company.nameVi,companyVietnamese.name);assert.equal(q.company.nameEn,'');
 assert.equal(q.doc!.sellerRegistration,'91130582TEST');assert.equal(q.doc!.bank!.account,'6222');
 assert.deepEqual(q.doc!.knownVi,[{zh:'河北邢台',vi:'Hình Đài, Hà Bắc'}]);
 q.doc!.bank!.account='only this order';q.company.phone='+86 1';
 const next=createOrder(d.templates[0],d);
 assert.equal(next.number.slice(-2),'02','the serial continues per day');
 assert.equal(next.doc!.bank!.account,'6222','the profile, not the previous order, fills new orders');assert.equal(next.company.phone,company.phone);
 next.doc!.bank!.account='changed';assert.equal(findCompany(d,'dongming')!.bank.account,'6222','orders do not share objects with the profile');
 const before=structuredClone(q);const edited=updateCompany(d,'dongming',p=>{p.bank.account='new account';p.name='改名公司';});
 assert.deepEqual(q,before,'profile edits leave saved orders alone');assert.deepEqual(edited.quotes,d.quotes);
 assert.equal(createOrder(d.templates[0],edited).doc!.bank!.account,'new account');
});
test('a new order belongs to the chosen company and takes its terms, colour, logo and foreign names',()=>{
 const {d,q}=order();const logo='data:image/png;base64,iVBORw0KGgo=';
 const fresh={...newCompany(),name:'虚构机械有限公司',address:'虚构省虚构市 1 号',nameEn:'Example Machinery Co., Ltd.',addressEn:'1 Example Road',registration:'EX-001',accent:'#24513D',logo,
  bank:{beneficiary:'EXAMPLE MACHINERY',account:'1234',bank:'EXAMPLE BANK',swift:'EXAMPLEX',bankAddress:''},defaults:{quotationTerms:['付款方式：T/T 全款。',''],incoterm:'CIF',payment:'T/T 全款',leadTime:'30 天'}};
 const data=saveCompany(d,fresh);const next=createOrder(d.templates[0],data,fresh.id);
 assert.equal(next.companyId,fresh.id);assert.equal(next.doc!.seller,fresh.id);
 assert.deepEqual([next.company.name,next.company.nameEn,next.company.addressEn,next.company.zalo,next.company.partner],[fresh.name,fresh.nameEn,fresh.addressEn,'','']);
 assert.equal(next.doc!.sellerRegistration,'EX-001');assert.deepEqual(next.doc!.bank,fresh.bank);
 assert.equal(next.template.accent,'#24513D');assert.equal(next.template.logo,logo);assert.equal(q.template.logo,undefined);
 assert.deepEqual(next.doc!.docs!.quotation.terms.map(t=>t.text),['付款方式：T/T 全款。']);
 assert.deepEqual([next.doc!.incoterm,next.doc!.payment,next.doc!.leadTime],['CIF','T/T 全款','30 天']);
 data.quotes.unshift(next);assert.doesNotThrow(()=>validateData(data));
 assert.equal(createOrder(d.templates[0],data).companyId,fresh.id,'without a choice the latest order\'s company is used');
 // Refilling the seller details keeps the template order’s own account.
 next.company.name='手改';next.doc!.bank!.account='x';fillSeller(next,fresh);assert.equal(next.company.name,fresh.name);assert.equal(next.doc!.bank!.account,'x');
 assert.equal(companiesOf(data).length,2);
});
test('document views share the order data; quote-only rows stay on the quotation',()=>{
 const {q}=filled();
 const views=Object.fromEntries((['quotation','proforma','contract','commercial','packing'] as const).map(t=>[t,documentView(q,t)]));
 assert.equal(views.quotation.schemes[0].products.length,2);assert.equal(views.proforma.schemes[0].products.length,1);assert.equal(views.packing.schemes[0].products.length,1);assert.equal(views.contract.schemes[0].products.length,0);
 assert.equal(views.proforma.number,q.doc!.docs!.proforma.number);assert.equal(views.packing.doc!.refs!.ci,q.doc!.docs!.commercial.number);
 assert.equal(views.quotation.company.partner,company.partner);assert.equal(views.proforma.company.partner,'','only the quotation names the Vietnamese contact');
 assert.equal(views.contract.doc!.balance,'70');assert.equal(views.packing.doc!.bank,undefined);
 q.schemes[0].products[0].quantity='200';assert.equal(documentView(q,'commercial').schemes[0].products[0].quantity,'200','one edit reaches every document');
});
test('each view checks only what it prints; the order header alone is checked as a record',()=>{
 const {q}=order();
 assert.deepEqual(quoteErrors(q),[]);
 const contract=quoteIssues(documentView(q,'contract')).map(i=>i.message);
 assert.ok(contract.includes('请填写乙方名称'));assert.ok(contract.includes('请填写适用法律'));assert.ok(!contract.some(m=>m.includes('产品')));
 assert.ok(quoteIssues(documentView(q,'proforma')).some(i=>i.message.startsWith('产品 / 第 1 行')));
 const {q:ok}=filled();for(const t of ['quotation','proforma','contract','commercial','packing'] as const)assert.deepEqual(quoteIssues(documentView(ok,t)),[],t);
 ok.doc!.prepayment='120';assert.ok(quoteIssues(documentView(ok,'contract')).some(i=>i.message.includes('预付款比例')));
});
test('contract validation agrees with the exact balance at both limits and for incomplete percentages', () => {
 const {q}=filled();
 for(const [paid,balance] of [['0','100'],['33.33','66.67'],['100','0'],['100.01',''],['-1',''],['1e1',''],['','']]){
  q.doc!.prepayment=paid;
  const contract=documentView(q,'contract');
  assert.equal(contract.doc!.balance,balance,paid);
  assert.equal(quoteIssues(contract).some(i=>i.quoteField==='预付款比例 %'),balance==='',paid);
 }
});
test('packing rows round cartons up and derive weight and volume; overrides win',()=>{
 const p={...orderProduct(),quantity:'5001',packing:{...emptyPacking(),perCarton:'200',netPerCarton:'9.5',grossPerCarton:'11',length:'52',width:'42',height:'30'}};
 let r=packingRow(p);assert.equal(formatMeasure(r.value.cartons,'cartons'),'26');assert.equal(formatMeasure(r.value.netWeight,'netWeight'),'247.00');assert.equal(formatMeasure(r.value.volume,'volume'),'1.704');
 p.packing.cartons='25';r=packingRow(p);assert.equal(formatMeasure(r.auto.cartons,'cartons'),'26');assert.equal(formatMeasure(r.value.netWeight,'netWeight'),'237.50');
 const {q}=filled();q.schemes[0].products[0].packing={...emptyPacking(),perCarton:'50',netPerCarton:'5'};
 const t=packingSummary(documentView(q,'packing')).totals;assert.equal(t.cartons,'2');assert.equal(t.netWeight,'10.00');assert.equal(t.quantity,'100 瓶','quote-only rows are not packed');
});
test('server validation accepts orders and rejects malformed ones',()=>{
 const {d}=filled();assert.doesNotThrow(()=>validateData(d));
 const extra=structuredClone(d);(extra.quotes[0].doc as any).unknown='x';assert.throws(()=>validateData(extra),/未知字段/);
 const docs=structuredClone(d);delete (docs.quotes[0].doc!.docs as any).packing;assert.throws(()=>validateData(docs),/对象格式错误/);
 const legacy=structuredClone(d);legacy.quotes.push({...structuredClone(d.quotes[1]),id:'legacy'});legacy.quotes[1].schemes[0].products[0].hsCode='1';assert.throws(()=>validateData(legacy),/只有订单/);
 const old=structuredClone(d);(old.quotes[0] as any).docType='proforma';assert.throws(()=>validateData(old),/单据类型/);
});
test('order translation covers remarks of every document and keeps identifiers verbatim',()=>{
 const {q}=filled();q.doc!.docs!.proforma.terms=[{id:'t1',text:'请注明 PI 编号'}];Object.assign(q.doc!,{marks:'唛头 A',buyerAddress:'河内市'});
 const fields=Object.fromEntries(translationFields(q).map(f=>[f.id,f]));
 assert.equal(fields['doc/docs/proforma/term/t1'].mode,'translate');assert.equal(fields['doc/marks'].mode,'preserve');assert.equal(fields['doc/place'].fixed,'Hình Đài, Hà Bắc');
 assert.ok(!Object.keys(fields).some(id=>id.includes('/column/')));
 const entries=translationFields(q).map(f=>({...f,text:f.fixed||'VI',origin:'manual' as const}));
 assert.equal(documentView(applyTranslations(q,entries),'proforma').sharedTerms![0].text,'VI');
});
test('copying an order gives new numbers and identities but keeps the content',()=>{
 const {d,q}=filled();q.doc!.label='河内张总·春节补货';const c=copyOrder(q,d);
 assert.deepEqual(c.doc!.copiedFrom,{id:q.id,number:q.number});assert.equal(c.doc!.label,undefined);
 assert.equal(q.doc!.label,'河内张总·春节补货');
 assert.notEqual(c.id,q.id);assert.notEqual(c.number,q.number);assert.equal(c.doc!.docs!.proforma.number.slice(3),c.number.slice(3));
 assert.equal(c.schemes[0].products[0].name,'瓶');assert.notEqual(c.schemes[0].products[0].id,q.schemes[0].products[0].id);
 assert.doesNotThrow(()=>validateData({...d,quotes:[c,...d.quotes]}));
 assert.equal(product().hsCode,undefined,'legacy quote rows carry no order fields');
});

test('private order metadata is validated and excluded from translations and document views',()=>{
 const {d,q}=filled();q.doc!.label='河内张总';q.doc!.copiedFrom={id:'source',number:'OR-123'};
 assert.doesNotThrow(()=>validateData(d));
 assert.ok(!translationFields(q).some(f=>f.path.includes('label')||f.path.includes('copiedFrom')));
 for(const view of ['quotation','proforma','contract','commercial','packing'] as const){
  assert.equal(documentView(q,view).doc!.label,undefined);assert.equal(documentView(q,view).doc!.copiedFrom,undefined);
 }
 for(const value of [123,null,{},'x'.repeat(201)]){const bad=structuredClone(d);(bad.quotes[0].doc as any).label=value;assert.throws(()=>validateData(bad));}
 for(const value of ['source',null,{}, {id:1,number:'OR'}, {id:'id',number:1}, {id:'id',number:'x'.repeat(201)}, {id:'x'.repeat(201),number:'OR'}]){
  const bad=structuredClone(d);(bad.quotes[0].doc as any).copiedFrom=value;assert.throws(()=>validateData(bad));
 }
 const legacy=structuredClone(d);legacy.quotes[1].doc=q.doc;assert.throws(()=>validateData(legacy));
});
test('record product summary includes PI quantities and omits quote-only rows',()=>{
 const {q}=filled();q.schemes[0].products[0].quantity='5000';
 assert.equal(orderProducts(q),'瓶 5,000 瓶');
 assert.equal(orderRecordView(q).docType,'proforma');
 assert.equal(totals(orderRecordView(q).schemes[0],q.currency).total.toString(),'5000');
});
test('quotation-only order records include all products and quotation totals',()=>{
 const {q}=filled();const s=q.schemes[0];s.products.forEach(p=>p.quoteOnly=true);
 s.fees=[{id:'fee',name:'运费',amount:'30'}];s.discount='10';
 assert.equal(orderProducts(q),'瓶 100 瓶、瓶 500 瓶');
 const view=orderRecordView(q);
 assert.deepEqual(view,documentView(q,'quotation'));
 assert.equal(totals(view.schemes[0],q.currency).total.toString(),'570');
});
test('order records without quote-only products keep the PI view',()=>{
 const {q}=filled();q.schemes[0].products.forEach(p=>p.quoteOnly=false);
 assert.deepEqual(orderRecordView(q),documentView(q,'proforma'));
 assert.equal(orderProducts(q),'瓶 100 瓶、瓶 500 瓶');
 assert.equal(totals(orderRecordView(q).schemes[0],q.currency).total.toString(),'550');
});
test('record summary omits empty products and units without quantities',()=>{
 const {q}=filled();const p=q.schemes[0].products[0];
 p.name='';p.quantity='';assert.equal(orderProducts(q),'');
 p.name='透明玻璃水瓶';assert.equal(orderProducts(q),'透明玻璃水瓶');
 p.quantity='5000';p.unit='';assert.equal(orderProducts(q),'透明玻璃水瓶 5,000');
 p.name='';p.unit='瓶';assert.equal(orderProducts(q),'5,000 瓶');
});

test('quotation totals include every product while PI keeps only ordered products',()=>{
 const {q}=filled();q.schemes[0].fees=[{id:'fee',name:'运费',amount:'30'}];q.schemes[0].discount='10';
 const qt=documentView(q,'quotation').schemes[0],pi=documentView(q,'proforma').schemes[0];
 assert.equal(totals(qt,q.currency).subtotal.toString(),'550');
 assert.equal(totals(qt,q.currency).total.toString(),'570');
 assert.equal(totals(pi,q.currency).total.toString(),'120');
 qt.showQuantityTotal=pi.showQuantityTotal=true;
 assert.equal(schemeTotalLabel(qt,false),'报价合计（600 瓶）');
 assert.equal(schemeTotalLabel(pi,false),'报价合计（100 瓶）');
 assert.equal(qt.products.length,2);
});
test('public shares keep ordered rows and apply freight and discount once with stages on or off', t=>{
 const enabled=phase4.enabled;
 t.after(()=>{phase4.enabled=enabled;});
 for(const flag of [true,false]){
  phase4.enabled=flag;
  const {q}=filled(), s=q.schemes[0];
  s.freight='30';s.discount='10';
  const [first,second]=s.products;
  assert.deepEqual(boughtProducts(s.products),[first]);
  const share=(type:'quotation'|'proforma')=>{
   const {lines,total}=buildPublicOrderShare(q,type);
   return [lines.reduce((sum,line)=>sum+Number(line.quantity),0),total];
  };
  assert.deepEqual(share('quotation'),[600,'USD 570.00']);
  assert.deepEqual(share('proforma'),[100,'USD 120.00']);
  second.quoteOnly=false;
  assert.deepEqual(share('quotation'),[600,'USD 570.00']);
  assert.deepEqual(share('proforma'),[600,'USD 570.00']);
  first.quoteOnly=second.quoteOnly=true;
  assert.deepEqual(orderDocumentTypes(q),['quotation']);
  s.products=[];
  assert.deepEqual(orderDocumentTypes(q),docTypes);
 }
});
test('public line and fee rounding follows the currency and preserves incomplete amounts',()=>{
 const {q}=filled(), s=q.schemes[0];
 s.products[0].quantity='1';
 for(const [currency,price,amount,total] of [['USD','1.005','1.01','USD 2.02'],['VND','1000.5','1,001','VND 2,002']]){
  q.currency=currency;s.products[0].price=price;s.fees=[{id:'fee',name:'Fee',amount:price}];
  const share=buildPublicOrderShare(q,'proforma');
  assert.deepEqual([share.lines[0].amount,share.fees[0].amount,share.total],[amount,amount,total]);
 }
 s.products[0].price='';s.fees[0].amount=' 1. ';
 const incomplete=buildPublicOrderShare(q,'proforma');
 assert.deepEqual([incomplete.lines[0].amount,incomplete.fees[0].amount,incomplete.total],['—','1.','—']);
});
test('foreign contract availability follows the switch without changing the saved document list', t=>{
 const enabled=phase5.enabled;
 t.after(()=>{phase5.enabled=enabled;});
 for(const flag of [false,true]){
  phase5.enabled=flag;
  for(const language of languageTable){
   const expected=flag || language.code==='zh' || language.code==='vi' ? docTypes : ['quotation','proforma','commercial','packing'];
   assert.deepEqual(language.documents,expected,language.code);
  }
  assert.deepEqual(docTypes,['quotation','proforma','contract','commercial','packing']);
 }
});
test('workspace accent defaults affect new orders and validate strictly',()=>{
 const {d,q}=order();const original=structuredClone(q.template);
 d.documentSettings={...d.documentSettings!,layout:'dongming',accent:'#6B2737'};
 validateData(d);const next=createOrder(d.templates[0],d);
 assert.equal(next.template.layout,'dongming');assert.equal(next.template.accent,'#6B2737');assert.deepEqual(q.template,original);
 for(const bad of [{layout:'unknown'},{accent:'red'},{accent:123}]) {
  assert.throws(()=>validateData({...d,documentSettings:{...d.documentSettings,...bad}}));
 }
});

test('new order defaults remain editable and copies retain original terms',()=>{
 const {d,q}=filled();
 assert.equal(q.doc!.incoterm,'FOB');
 assert.equal(q.doc!.payment,'T/T，下单预付 50%，余款 50% 发货前付清');
 assert.equal(q.doc!.leadTime,'收到预付款后 25 天内发货');
 assert.deepEqual(q.doc!.docs!.quotation.terms.map(t=>t.text),[
  '贸易条款：FOB。以上价格均按 FOB 条款报价，不含海运费和保险费。',
  '有效期：自报价日期起 7 天内有效（含报价当日）。',
  '付款方式：T/T，下单预付 50%，余款 50% 发货前付清。',
 ]);
 assert.deepEqual(q.doc!.docs!.proforma.terms.map(t=>t.text),['请在付款时注明 PI 编号。','银行手续费由汇款方承担。','本形式发票经买方签字确认后生效。']);
 const sources=translationFields(q).map(f=>f.source);
 for(const type of ['quotation','proforma'] as const)for(const term of q.doc!.docs![type].terms)assert.ok(sources.includes(term.text));
 assert.deepEqual(q.doc!.docs!.commercial.terms,[]);assert.deepEqual(q.doc!.docs!.packing.terms,[]);
 q.doc!.payment='';q.doc!.incoterm='EXW';q.doc!.docs!.quotation.terms=[];
 const copy=copyOrder(q,d);assert.equal(copy.doc!.payment,'');assert.equal(copy.doc!.incoterm,'EXW');assert.deepEqual(copy.doc!.docs!.quotation.terms,[]);
 assert.deepEqual(copy.doc!.docs!.proforma.terms.map(t=>t.text),q.doc!.docs!.proforma.terms.map(t=>t.text));
});

test('new order defaults leave contract percentages blank and preserve saved settings',()=>{
 const d=seed();
 const q=createOrder(d.templates[0],d);
 assert.equal(q.doc!.prepayment,'');assert.equal(documentView(q,'contract').doc!.balance,'');
 const configured=order();
 assert.equal(configured.q.doc!.prepayment,'30');assert.equal(documentView(configured.q,'contract').doc!.balance,'70');
});

test('new order defaults do not rewrite old orders or their copies',()=>{
 const {d,q}=order();
 q.doc!.incoterm='FOB 天津';q.doc!.payment='T/T，下单预付 30%，余款 70% 发货前付清';
 q.doc!.docs!.quotation.terms[0].text='贸易条款：FOB 天津。以上价格均按 FOB 条款报价，不含海运费和保险费。';
 q.doc!.docs!.quotation.terms[2].text='付款方式：T/T，下单预付 30%，余款 70% 发货前付清。';
 const before=structuredClone(d);const next=createOrder(d.templates[0],d);const copy=copyOrder(q,d);
 assert.deepEqual(d,before);
 assert.equal(next.doc!.incoterm,'FOB');assert.equal(next.doc!.payment,'T/T，下单预付 50%，余款 50% 发货前付清');
 assert.equal(copy.doc!.incoterm,q.doc!.incoterm);assert.equal(copy.doc!.payment,q.doc!.payment);
 assert.deepEqual(copy.doc!.docs!.quotation.terms.map(t=>t.text),q.doc!.docs!.quotation.terms.map(t=>t.text));
});

test('orders keep the layout of their company when created; legacy quotes keep their template',()=>{
 const {d,q}=order();
 assert.equal(q.template.layout,'formal');assert.equal(orderLayoutIn(d,q),'formal');
 const data=updateCompany(d,q.companyId!,p=>{p.layout='dongming';});
 assert.equal(orderLayoutIn(data,q),'formal','a saved order keeps its layout');
 assert.equal(createOrder(data.templates[0],data,q.companyId).template.layout,'dongming','new orders take the new layout');
 delete q.docType;q.template.layout='standard';assert.equal(orderLayoutIn(data,q),'standard');
});
test('orders saved before company profiles follow the old workspace layout; legacy quotes do not',()=>{
 const {q,d}=order();delete q.companyId;delete q.companyTemplate;q.template.layout='formal';
 assert.equal(orderLayout(q,d.documentSettings),'formal');
 d.documentSettings!.layout='dongming';assert.equal(orderLayout(q,d.documentSettings),'dongming');
 delete q.template.layout;assert.equal(orderLayout(q,d.documentSettings),'dongming');
 delete q.docType;assert.equal(orderLayout(q,d.documentSettings),undefined);
});

test('orders retain Zalo and include freight and insurance for each document',()=>{
 const {d,q}=filled();const s=q.schemes[0];
 assert.equal(q.company.zalo,company.zalo);
 q.company.zalo='+84 123';assert.equal(createOrder(d.templates[0],d).company.zalo,company.zalo,'new orders take the company Zalo');
 s.freight='300.00';s.insurance='20.00';s.discount='10';s.fees=[{id:'fee',name:'包装',amount:'5'}];
 assert.equal(totals(s,'USD').total.toFixed(2),'865.00');
 for(const type of ['proforma','commercial'] as const)assert.equal(totals(documentView(q,type).schemes[0],'USD').total.toFixed(2),'415.00');
 assert.doesNotThrow(()=>validateData(d));
 for(const value of ['-1','NaN','Infinity','1e3',' ']){s.freight=value;assert.throws(()=>validateData(d));}
 s.freight='';s.insurance='';assert.equal(totals(s,'USD').total.toFixed(2),'545.00');
 const legacy=d.quotes.find(x=>!x.docType)!;legacy.schemes[0].freight='1';assert.throws(()=>validateData(d));
});

test('order columns support every custom type, ordering and removal',()=>{
 const {d,q}=filled();const s=q.schemes[0];
 assert.deepEqual(columnsFor(s).map(c=>c.key),['index','image','name','model','spec','hs','quantity','price','amount']);
 for(const type of ['text','number','date','select','image'] as const){
  const col=addProductColumn(s,'自定义',type,type==='select'?[{code:'red',label:'红色'}]:undefined);
  setProductField(s.products[0],col,type==='select'?'red':type==='number'?'42':type==='date'?'2026-10-23':'');
  moveColumn(s,columnsFor(s).length-1,-1);reorderColumn(s,col.key,'name');
  assert.equal(columnsFor(s)[2].key,col.key);assert.doesNotThrow(()=>validateData(d));
  removeProductColumn(s,col.key);assert.ok(!s.products[0].extras.some(f=>f.columnKey===col.key));
 }
});


test('missing Zalo on orders saved before company profiles inherits the company number; other orders stay intact',()=>{
 const {d,q}=order();d.company.zalo='+84 14783184703';q.company.zalo='';d.quotes=[q];
 assert.equal(createOrder(d.templates[0],d).company.zalo,d.company.zalo);
 fillOrderZalo(q,d.company);assert.equal(q.company.zalo,'','an order made from a company profile keeps its own Zalo');
 delete q.companyId;fillOrderZalo(q,d.company);assert.equal(q.company.zalo,d.company.zalo);
 q.company.zalo='custom';fillOrderZalo(q,d.company);assert.equal(q.company.zalo,'custom');
 delete q.docType;q.company.zalo='';fillOrderZalo(q,d.company);assert.equal(q.company.zalo,'');
});

test('all quote-only products remain valid and counted in the quotation',()=>{
 const {q}=filled();q.schemes[0].products.forEach(p=>p.quoteOnly=true);
 const qt=documentView(q,'quotation');qt.schemes[0].showQuantityTotal=true;
 assert.deepEqual(quoteIssues(qt),[]);
 assert.equal(totals(qt.schemes[0],q.currency).total.toString(),'550');
 assert.equal(totals(qt.schemes[0],q.currency).invalid,false);
 assert.equal(schemeTotalLabel(qt.schemes[0],false),'报价合计（600 瓶）');
 for(const type of ['proforma','commercial','packing','contract'] as const)assert.equal(documentView(q,type).schemes[0].products.length,0);
});

test('an order snapshots the selected template, terms and bank and applies its document appearance', async () => {
 const {upgradeCompanyWorkspace} = await import('./companies.ts');
 const {newCompanyTemplate, saveCompanyTemplate} = await import('./company-templates.ts');
 let data = upgradeCompanyWorkspace(seed());
 const profile = data.companies![0];
 profile.banks![0].account = 'EX-001';
 const template = newCompanyTemplate(profile.id, '专用');
 Object.assign(template, {bankId: profile.banks![0].id, accent:'#223344', paper:'landscape', layoutOptions:{fontSize:'large'}});
 template.trade.incoterm = 'CIF';
 template.contract.prepayment = '30';
 template.docs.proforma = {title:'预付款发票', columns:[{key:'spec', label:'参数', visible:true},{key:'price', label:'单价', visible:false}], terms:['先付预付款']};
 template.labels['参数'] = {en:{text:'Parameters', manual:true}};
 data = saveCompanyTemplate(data, template);
 const q = createOrder(data.templates[0], data, profile.id, template.id);
 const pi = documentView(q, 'proforma');
 assert.equal(q.template.paper, data.templates[0].paper);
 assert.deepEqual(q.template.layoutOptions, data.templates[0].layoutOptions);
 assert.equal(pi.template.paper, 'landscape');
 assert.equal(pi.template.layoutOptions!.fontSize, 'large');
 assert.equal(pi.template.accent, '#223344');
 assert.equal(pi._companyTemplate, true);
 assert.equal(pi.doc!.title, '预付款发票');
 assert.deepEqual(pi.schemes[0].productColumns, [{key:'spec', label:'参数'}]);
 assert.deepEqual(pi._labels, template.labels);
 assert.equal(pi.sharedTerms![0].text, '先付预付款');
 assert.equal(pi.doc!.incoterm, 'CIF');
 assert.equal(pi.doc!.bank!.account, 'EX-001');
 assert.equal(q.doc!.prepayment, '30');
 data.companyTemplates!.at(-1)!.docs.proforma.title = '已改标题';
 profile.banks![0].disabled = true;
 assert.deepEqual(documentView(q, 'proforma'), pi);
 const next = createOrder(data.templates[0], data, profile.id, template.id);
 assert.equal(next.doc!.bank, undefined);
 assert.ok(quoteIssues(documentView(next, 'proforma')).some(i => i.message === '请选择一个可用的收款账号'));
 data.quotes.push(next);
 assert.doesNotThrow(() => validateData(data));
});

test('a document template override isolates the affected PDF and resolves both layout directions', async () => {
 const {copyCompanyTemplate, presetCompanyTemplates} = await import('./company-templates.ts');
 const {checkPdfLanguage} = await import('../server/pdf-api.ts');
 const {buildRenderInput} = await import('../server/render-input.ts');
 const {pdfKey} = await import('./shared/pdf-client.ts');
 const {orderExportDocuments} = await import('./orders/export.ts');
 const {q,d} = order();
 Object.assign(q.company, {nameEn:'Example Seller', addressEn:'1 Industry Road'});
 const [formal, classic] = presetCompanyTemplates().map(t => copyCompanyTemplate(t, q.companyId!, t.name));
 const before = pdfKey(q, undefined, 'proforma');
 q.doc!.templates = {packing: classic};
 assert.equal(pdfKey(q, undefined, 'proforma'), before);
 assert.equal(orderLayoutIn(d, q, 'packing'), 'dongming');
 assert.equal(buildRenderInput(q, 'formal', undefined, 'packing').template.layout, 'dongming');
 await assert.rejects(checkPdfLanguage(q, 'packing', 'en'), /只有中文和越南文/);
 assert.deepEqual(orderExportDocuments(q,'en').filter(x => x.view === 'packing').map(x => x.language), ['zh','vi']);
 const savedBank = q.doc!.bank;
 q.companyTemplate = classic;
 q.doc!.templates = {proforma: formal};
 assert.equal(orderLayoutIn(d, q, 'proforma'), 'formal');
 assert.equal(buildRenderInput(q, 'dongming', undefined, 'proforma').template.layout, 'formal');
 assert.equal(await checkPdfLanguage(q, 'proforma', 'en'), 'en');
 assert.deepEqual(documentView(q, 'proforma').doc!.bank, savedBank);
 delete q.companyTemplate;
 delete q.doc!.templates;
 const old = documentView(q, 'proforma');
 assert.equal(old._companyTemplate, undefined);
 assert.equal(old.doc!.title, undefined);
 assert.deepEqual(old.schemes[0].productColumns, q.schemes[0].productColumns);
});

test('switching and refreshing order templates preserves order terms and bank details', async () => {
 const {documentTemplate, refreshOrderTemplates, setOrderTemplate} = await import('./documents.ts');
 const {copyCompanyTemplate,presetCompanyTemplates} = await import('./company-templates.ts');
 const {upgradeCompanyWorkspace} = await import('./companies.ts');
 const {q,d} = order();
 const original = structuredClone(q.companyTemplate!);
 const classic = copyCompanyTemplate(presetCompanyTemplates()[1], q.companyId!, '简洁装箱单');
 const formal = copyCompanyTemplate(presetCompanyTemplates()[0], q.companyId!, '正式发票');
 const termsAndBank = () => JSON.stringify({docs:q.doc!.docs, bank:q.doc!.bank, payment:q.doc!.payment});
 const before = termsAndBank();
 setOrderTemplate(q, classic, 'packing');
 assert.equal(documentTemplate(q, 'packing')?.id, classic.id);
 assert.deepEqual(documentTemplate(q, 'proforma'), original);
 const newer = {...original, revision: original.revision + 1, accent: '#AA3311', bankId: '', trade: {...original.trade, payment: '新付款方式'}};
 const newerClassic = {...classic, revision: classic.revision + 1, docs: {...classic.docs, packing: {...classic.docs.packing, title: '装货清单'}}};
 refreshOrderTemplates(q, [newer, newerClassic]);
 assert.equal(documentView(q, 'proforma').template.accent, '#AA3311');
 assert.equal(documentView(q, 'packing').doc!.title, '装货清单');
 assert.equal(termsAndBank(), before);
 setOrderTemplate(q, formal);
 assert.equal(q.doc!.templates, undefined);
 assert.equal(documentTemplate(q, 'packing')?.id, formal.id);
 assert.equal(termsAndBank(), before);
 // A bank missing at creation needs to be selected even if a later appearance has no bank set.
 delete q.doc!.bank;
 assert.ok(quoteIssues(documentView(q, 'proforma')).some(i => i.message === '请选择一个可用的收款账号'));
 assert.doesNotThrow(() => validateData({...upgradeCompanyWorkspace(d), quotes: [q]}));
});

for(const kind of legacyCases){
 test(`pre-stage order preserves all document views, requirements and problems (${kind})`,()=>{
  const q=legacyStageFixture(kind), expected=legacyStageBaseline[kind];
  assert.equal(Object.hasOwn(q.doc!, 'stage'),false);
  for(const [i,type] of docTypes.entries()){
   assert.deepEqual(documentView(q,type),expected.views[i],type);
   assert.deepEqual(orderRequirements(q,type),expected.requirements[i+1],type);
  }
  assert.deepEqual(orderRequirements(q),expected.requirements[0]);
  assert.deepEqual(orderProblems(q),new Map(expected.problems as [string,number][]));
 });
}

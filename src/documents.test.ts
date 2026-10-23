import {test} from 'node:test';
import assert from 'node:assert/strict';
import {seed, product, quoteIssues, company, quoteErrors} from './domain.ts';
import {copyOrder, createOrder, defaultDocumentSettings, sellerPreset, documentView, emptyPacking, formatMeasure, orderProduct, packingRow, packingSummary} from './documents.ts';
import {translationFields, applyTranslations} from './localization.ts';
import {companyVietnamese} from './company-vietnamese.ts';
import {validateData} from '../server/validation.ts';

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

test('the first order uses Dongming; later orders reuse the latest seller, bank and Vietnamese contact',()=>{
 const {d,q}=order();
 assert.equal(q.docType,'order');assert.match(q.number,/^OR-\d{10}$/);const serial=q.number.slice(3);
 assert.deepEqual(Object.values(q.doc!.docs!).map(e=>e.number),['QT-','PI-','SC-','CI-','PL-'].map(p=>p+serial));
 assert.equal(q.company.name,company.name);assert.equal(q.company.partner,company.partner);assert.equal(q.doc!.seller,'dongming');
 assert.deepEqual(q.doc!.knownVi,[{zh:'河北邢台',vi:'Hình Đài, Hà Bắc'}]);
 q.doc!.sellerRegistration='91130582TEST';q.doc!.bank!.account='6222';q.company.phone='+86 1';
 const next=createOrder(d.templates[0],d);
 assert.equal(next.number.slice(-2),'02','the serial continues per day');
 assert.equal(next.doc!.sellerRegistration,'91130582TEST');assert.equal(next.doc!.bank!.account,'6222');assert.equal(next.company.phone,'+86 1');
 next.doc!.bank!.account='changed';assert.equal(q.doc!.bank!.account,'6222','orders do not share objects');
});
test('the Huawang quick fill puts Huawang in the seller fields with its confirmed Vietnamese name',()=>{
 const {d,q}=order();const p=sellerPreset('huawang',d.company);Object.assign(q.doc!,{seller:p.seller,sellerRegistration:p.sellerRegistration});q.company=p.company;
 assert.equal(q.company.name,company.partner);assert.equal(q.company.partner,company.partner);
 const name=translationFields(q).find(f=>f.id==='company/name');assert.equal(name?.fixed,companyVietnamese.partner);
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
test('packing rows round cartons up and derive weight and volume; overrides win',()=>{
 const p={...orderProduct(),quantity:'5001',packing:{...emptyPacking(),perCarton:'200',netPerCarton:'9.5',grossPerCarton:'11',length:'52',width:'42',height:'30'}};
 let r=packingRow(p);assert.equal(formatMeasure(r.value.cartons,'cartons'),'26');assert.equal(formatMeasure(r.value.netWeight,'netWeight'),'247.00');assert.equal(formatMeasure(r.value.volume,'volume'),'1.704');
 p.packing.cartons='25';r=packingRow(p);assert.equal(formatMeasure(r.auto.cartons,'cartons'),'26');assert.equal(formatMeasure(r.value.netWeight,'netWeight'),'237.50');
 const {q}=filled();q.schemes[0].products[0].packing={...emptyPacking(),perCarton:'50',netPerCarton:'5'};
 const t=packingSummary(documentView(q,'packing')).totals;assert.equal(t.cartons,'2');assert.equal(t.netWeight,'10.00');assert.equal(t.quantity,'100 个','quote-only rows are not packed');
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
 const {d,q}=filled();const c=copyOrder(q,d);
 assert.notEqual(c.id,q.id);assert.notEqual(c.number,q.number);assert.equal(c.doc!.docs!.proforma.number.slice(3),c.number.slice(3));
 assert.equal(c.schemes[0].products[0].name,'瓶');assert.notEqual(c.schemes[0].products[0].id,q.schemes[0].products[0].id);
 assert.doesNotThrow(()=>validateData({...d,quotes:[c,...d.quotes]}));
 assert.equal(product().hsCode,undefined,'legacy quote rows carry no order fields');
});

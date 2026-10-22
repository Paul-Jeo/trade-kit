import {test} from 'node:test';
import assert from 'node:assert/strict';
import {seed, product, quoteIssues, company, createQuote, scheme, addProductColumn, setProductField} from './domain.ts';
import {createDocument, defaultDocumentSettings, generateDocument, generateDocuments, nextDocumentNumber, packingProduct, packingRow, packingSummary, formatMeasure} from './documents.ts';
import {translationFields} from './localization.ts';
import {companyVietnamese} from './company-vietnamese.ts';
import {validateData} from '../server/validation.ts';

function pi() {
 const d=seed();d.documentSettings=defaultDocumentSettings(d.company);d.documentSettings.profiles.dongming.registration='91130582TEST';d.documentSettings.profiles.dongming.bank.account='6222';
 const q=createDocument('proforma',d.templates[0],d);d.quotes.unshift(q);return {d,q};
}
test('a new PI snapshots the configured seller and bank, with one order-priced product group',()=>{
 const {d,q}=pi();
 assert.equal(q.docType,'proforma');assert.match(q.number,/^PI-\d{10}$/);assert.equal(q.mode,'order');
 assert.equal(q.schemes.length,1);assert.equal(q.schemes[0].kind,undefined);assert.deepEqual(q.sharedTerms,[]);
 assert.equal(q.company.name,d.company.name);assert.equal(q.company.partner,'');
 assert.equal(q.doc!.sellerRegistration,'91130582TEST');assert.equal(q.doc!.bank!.account,'6222');
 d.documentSettings!.profiles.dongming.bank.account='changed';assert.equal(q.doc!.bank!.account,'6222');
});
test('switching the seller setting makes new documents use Huawang',()=>{
 const d=seed();d.documentSettings=defaultDocumentSettings(d.company);d.documentSettings.seller='huawang';
 const q=createDocument('proforma',d.templates[0],d);
 assert.equal(q.doc!.seller,'huawang');assert.equal(q.company.name,company.partner);assert.equal(q.company.address,company.partnerAddress);
 // The confirmed Vietnamese company identity follows the firm, not the field it sits in.
 const name=translationFields(q).find(f=>f.id==='company/name');assert.equal(name?.fixed,companyVietnamese.partner);
});
test('document numbers continue the daily serial per type',()=>{
 const {d}=pi();assert.equal(nextDocumentNumber('proforma',d.quotes,d.quotes[0].date),d.quotes[0].number.replace(/01$/,'02'));
});
test('PI issues ask for the buyer and use document labels',()=>{
 const {q}=pi();const messages=quoteIssues(q).map(i=>i.message);
 assert.ok(messages.includes('请填写买方名称'));assert.ok(messages.some(m=>m.startsWith('产品明细 / 第 1 行')));
 q.number='';assert.ok(quoteIssues(q).some(i=>i.message==='请填写PI 编号'&&i.quoteField==='PI 编号'));
});
test('server validation accepts PI documents and settings and rejects malformed ones',()=>{
 const {d,q}=pi();q.customer='Buyer';q.schemes[0].products=[{...product(),name:'瓶',quantity:'1',price:'1'}];
 assert.doesNotThrow(()=>validateData(d));
 const extra=structuredClone(d);extra.quotes[0].doc={...extra.quotes[0].doc!,unknown:'x'} as any;assert.throws(()=>validateData(extra),/未知字段/);
 const multi=structuredClone(d);multi.quotes[0].schemes.push(structuredClone(multi.quotes[0].schemes[0]));multi.quotes[0].schemes[1].id='second';assert.throws(()=>validateData(multi),/一组/);
 const seller=structuredClone(d);(seller.documentSettings as any).seller='other';assert.throws(()=>validateData(seller),/卖方/);
 const orphan=structuredClone(d);delete orphan.quotes[0].docType;assert.throws(()=>validateData(orphan),/单证类型/);
});
test('PI translation covers buyer address and trade terms; names and bank stay preserved',()=>{
 const {q}=pi();Object.assign(q.doc!,{buyerAddress:'河内市',incoterm:'FOB 天津',payment:'T/T',leadTime:'25 天'});q.doc!.bank!.bank='中国银行';q.customer='越南客户';
 const fields=Object.fromEntries(translationFields(q).map(f=>[f.id,f]));
 assert.equal(fields['doc/buyerAddress'].mode,'translate');assert.equal(fields['doc/incoterm'].mode,'translate');assert.equal(fields['doc/leadTime'].mode,'translate');
 assert.equal(fields['doc/bank/bank'].mode,'preserve');assert.equal(fields['customer'].mode,'preserve');
});

const make=(type:'commercial'|'packing')=>{const d=seed();const q=createDocument(type,d.templates[0],d);d.quotes.unshift(q);return {d,q};};
test('CI and packing list carry only their own fields and default values',()=>{
 const ci=make('commercial').q;assert.match(ci.number,/^CI-/);assert.equal(ci.doc!.origin,'中国');assert.ok(ci.doc!.bank);assert.equal(ci.doc!.validUntil,undefined);assert.equal(ci.doc!.marks,'');
 const pl=make('packing').q;assert.match(pl.number,/^PL-/);assert.equal(pl.doc!.bank,undefined);assert.equal(pl.doc!.incoterm,undefined);assert.equal(pl.schemes[0].products[0].packing!.packing,'纸箱');
});
test('packing rows round cartons up and derive weight and volume; overrides win',()=>{
 const p={...packingProduct(),quantity:'5001',packing:{...packingProduct().packing!,perCarton:'200',netPerCarton:'9.5',grossPerCarton:'11',length:'52',width:'42',height:'30'}};
 let r=packingRow(p);assert.equal(formatMeasure(r.value.cartons,'cartons'),'26');assert.equal(formatMeasure(r.value.netWeight,'netWeight'),'247.00');assert.equal(formatMeasure(r.value.grossWeight,'grossWeight'),'286.00');assert.equal(formatMeasure(r.value.volume,'volume'),'1.704');
 p.packing.cartons='25';r=packingRow(p);assert.equal(formatMeasure(r.auto.cartons,'cartons'),'26');assert.equal(formatMeasure(r.value.netWeight,'netWeight'),'237.50');
 p.packing.grossWeight='300';assert.equal(formatMeasure(packingRow(p).value.grossWeight,'grossWeight'),'300.00');
 const empty=packingRow(packingProduct());assert.equal(empty.value.cartons,null);assert.equal(empty.value.volume,null);
});
test('packing totals sum rows and show quantity only for one unit',()=>{
 const {q}=make('packing');const base=packingProduct().packing!;
 q.schemes[0].products=[{...packingProduct(),name:'A',quantity:'1000',unit:'瓶',packing:{...base,perCarton:'100',netPerCarton:'5'}},{...packingProduct(),name:'B',quantity:'500',unit:'瓶',packing:{...base,perCarton:'100',netPerCarton:'5'}}];
 let t=packingSummary(q).totals;assert.equal(t.cartons,'15');assert.equal(t.netWeight,'75.00');assert.equal(t.quantity,'1,500 瓶');
 q.schemes[0].products[1].unit='个';t=packingSummary(q).totals;assert.equal(t.quantity,'');
});
test('packing lists skip price checks but reject unreadable packing numbers',()=>{
 const {q}=make('packing');q.customer='C';Object.assign(q.schemes[0].products[0],{name:'A',quantity:'10'});
 assert.deepEqual(quoteIssues(q),[]);
 q.schemes[0].products[0].packing!.perCarton='abc';assert.ok(quoteIssues(q).some(i=>i.message.includes('每箱数量应填写有效数字')));
});
test('server validation keeps packing data on packing lists and rejects fields of other types',()=>{
 const {d,q}=make('packing');q.customer='C';Object.assign(q.schemes[0].products[0],{name:'A',quantity:'10'});
 assert.doesNotThrow(()=>validateData(d));
 const wrong=structuredClone(d);(wrong.quotes[0].doc as any).incoterm='FOB';assert.throws(()=>validateData(wrong),/未知字段/);
 const ci=make('commercial');ci.q.customer='C';ci.q.schemes[0].products=[{...product(),name:'A',quantity:'1',price:'1',packing:packingProduct().packing}];assert.throws(()=>validateData(ci.d),/只有装箱单/);
 const missing=make('commercial');delete missing.q.doc!.marks;assert.throws(()=>validateData(missing.d),/缺失/);
});
test('shipping marks and vehicle numbers stay verbatim; places and packing kinds are translated',()=>{
 const {q}=make('packing');Object.assign(q.doc!,{marks:'唛头 A',vehicle:'冀E12345',loadingPlace:'河北邢台',transport:'陆运'});
 const fields=Object.fromEntries(translationFields(q).map(f=>[f.id,f]));
 assert.equal(fields['doc/marks'].mode,'preserve');assert.equal(fields['doc/vehicle'].mode,'preserve');assert.equal(fields['doc/loadingPlace'].mode,'translate');assert.equal(fields['doc/transport'].mode,'translate');
 assert.ok(Object.keys(fields).some(id=>id.endsWith('/packing')));
});

function contract() {
 const d=seed();d.documentSettings=defaultDocumentSettings(d.company);
 d.documentSettings.contract={place:{zh:'河北邢台',vi:'Hình Đài, Hà Bắc'},latePolicy:{zh:'按日万分之五',vi:''},law:{zh:'',vi:''},forum:{zh:'',vi:''},prepayment:'30',balance:'70',inspectionDays:'7'};
 const q=createDocument('contract',d.templates[0],d);d.quotes.unshift(q);return {d,q};
}
test('a contract takes the defaults and snapshots only confirmed Vietnamese',()=>{
 const {d,q}=contract();
 assert.match(q.number,/^SC-/);assert.deepEqual(q.schemes[0].products,[]);
 assert.equal(q.doc!.place,'河北邢台');assert.equal(q.doc!.prepayment,'30');assert.equal(q.doc!.law,'');
 assert.deepEqual(q.doc!.knownVi,[{zh:'河北邢台',vi:'Hình Đài, Hà Bắc'}]);
 d.documentSettings!.contract!.place.vi='changed';assert.equal(q.doc!.knownVi![0].vi,'Hình Đài, Hà Bắc');
});
test('contract issues require every blank and a 100% payment split',()=>{
 const {q}=contract();
 const messages=()=>quoteIssues(q).map(i=>i.message);
 assert.ok(messages().includes('请填写乙方名称'));assert.ok(messages().includes('请填写适用法律'));assert.ok(!messages().some(m=>m.includes('产品')));
 Object.assign(q.doc!,{law:'中国法律',forum:'贸仲'});q.customer='B';assert.deepEqual(messages(),[]);
 q.doc!.balance='60';assert.ok(messages().includes('预付款与余款比例合计应为 100%'));
 q.doc!.balance='70';q.doc!.inspectionDays='0';assert.ok(messages().some(m=>m.startsWith('请填写验收工作日')));
});
test('contract translation uses confirmed defaults and skips product columns',()=>{
 const {q}=contract();Object.assign(q.doc!,{law:'中国法律',supplement:'一式两份。\n各执一份。'});
 const fields=translationFields(q);const byId=Object.fromEntries(fields.map(f=>[f.id,f]));
 assert.equal(byId['doc/place'].fixed,'Hình Đài, Hà Bắc');assert.equal(byId['doc/law'].fixed,undefined);
 assert.ok(byId['doc/supplement/line/1']);assert.ok(!fields.some(f=>f.id.includes('/column/')));
});
test('server validation accepts contracts and rejects product rows or bad defaults',()=>{
 const {d,q}=contract();q.customer='B';assert.doesNotThrow(()=>validateData(d));
 const rows=structuredClone(d);rows.quotes[0].schemes[0].products=[product()];assert.throws(()=>validateData(rows),/不包含产品/);
 const bad=structuredClone(d);(bad.documentSettings!.contract as any).place='河北';assert.throws(()=>validateData(bad),/对象格式错误/);
});

test('a multi-scheme quote generates a PI from the chosen rows, merged into one order',()=>{
 const d=seed();const quote=createQuote(d.templates[0],d.company,[]);quote.customer='客户';quote.phone='1';
 const a={...scheme(),kind:'product' as const,image:'data:image/png;base64,AAAA',products:[{...product(),name:'瓶',quantity:'100',price:'1'},{...product(),name:'瓶',quantity:'500',price:'0.9'}]};
 const b={...scheme(),products:[{...product(),name:'杯',quantity:'10',price:'2'}]};
 const color=addProductColumn(b,'颜色','text');setProductField(b.products[0],color,'红');
 quote.schemes=[a,b];
 const pi=generateDocument(quote,'proforma',d.templates[0],d,[a.products[1].id,b.products[0].id]);
 assert.equal(pi.customer,'客户');assert.equal(pi.schemes.length,1);
 assert.deepEqual(pi.schemes[0].products.map(p=>[p.name,p.quantity]),[['瓶','500'],['杯','10']]);
 assert.equal(pi.schemes[0].products[0].image,a.image,'grouped scheme image moves onto the row');
 assert.ok(pi.schemes[0].productColumns!.some(c=>c.key===color.key));assert.equal(pi.schemes[0].products[1].extras[0].value,'红');
 assert.notEqual(pi.schemes[0].products[0].id,a.products[1].id);assert.deepEqual(pi.sharedTerms,[],'quote terms stay with the quote');
 pi.schemes[0].products[0].image='';const data={...d,quotes:[pi]};assert.doesNotThrow(()=>validateData(data));
});
test('PI to CI keeps the whole order, charges and trade terms; CI to packing keeps goods and shipping',()=>{
 const {d,q:pi}=pi_();
 const ci=generateDocument(pi,'commercial',d.templates[0],d);
 assert.equal(ci.doc!.incoterm,'FOB 天津');assert.equal(ci.schemes[0].discount,'5');assert.equal(ci.schemes[0].fees[0].name,'模具费');assert.equal(ci.doc!.buyerAddress,'河内');
 assert.equal(ci.doc!.reference,'','source numbers are not recorded');assert.equal(ci.sharedTerms![0].text,'备注');
 Object.assign(ci.doc!,{transport:'陆运',marks:'M'});
 const pl=generateDocument(ci,'packing',d.templates[0],d);
 assert.equal(pl.doc!.transport,'陆运');assert.equal(pl.doc!.marks,'M');assert.equal(pl.doc!.incoterm,undefined);
 assert.equal(pl.schemes[0].products[0].packing!.packing,'纸箱');assert.equal(pl.schemes[0].products[0].price,'');
 assert.doesNotThrow(()=>validateData({...d,quotes:[ci,pl]}));
 const back=generateDocument(pl,'proforma',d.templates[0],d);assert.equal(back.schemes[0].products[0].packing,undefined);
 const sc=generateDocument(ci,'contract',d.templates[0],d);assert.equal(sc.customer,'Buyer');assert.deepEqual(sc.schemes[0].products,[]);
 assert.doesNotThrow(()=>validateData({...d,quotes:[back,sc]}));
});
function pi_(){const {d,q}=pi();q.customer='Buyer';Object.assign(q.doc!,{incoterm:'FOB 天津',buyerAddress:'河内'});q.schemes[0].products=[{...product(),name:'瓶',quantity:'10',price:'1'}];q.schemes[0].discount='5';q.schemes[0].fees=[{id:'f',name:'模具费',amount:'1'}];q.sharedTerms=[{id:'t',text:'备注'}];return {d,q};}

test('one click makes several documents with their own numbers; the packing list follows the new CI',()=>{
 const {d,q:pi}=pi_();Object.assign(pi.doc!,{incoterm:'FOB 天津'});
 const docs=generateDocuments(pi,['packing','contract','commercial'],d.templates[0],{...d,quotes:[pi]});
 assert.deepEqual(docs.map(x=>x.docType),['contract','commercial','packing']);
 assert.equal(new Set(docs.map(x=>x.number)).size,3);assert.ok(docs.every(x=>x.customer==='Buyer'));
 assert.equal(docs[2].schemes[0].products[0].name,'瓶');assert.ok(docs[2].schemes[0].products[0].packing);
 const two=generateDocuments(pi,['commercial','commercial' as const],d.templates[0],{...d,quotes:[pi]});assert.equal(two.length,1);
 const quote=createQuote(d.templates[0],d.company,[]);quote.schemes[0].products=[{...product(),name:'A',quantity:'1',price:'1'},{...product(),name:'B',quantity:'2',price:'1'}];
 const fromQuote=generateDocuments(quote,['proforma','packing'],d.templates[0],d,[quote.schemes[0].products[1].id]);
 assert.deepEqual(fromQuote.map(x=>x.schemes[0].products.map(p=>p.name)),[['B'],['B']]);
 assert.notEqual(fromQuote[0].number.slice(0,3),fromQuote[1].number.slice(0,3));
});

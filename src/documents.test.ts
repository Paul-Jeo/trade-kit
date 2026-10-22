import {test} from 'node:test';
import assert from 'node:assert/strict';
import {seed, product, quoteIssues, company} from './domain.ts';
import {createDocument, defaultDocumentSettings, nextDocumentNumber} from './documents.ts';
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
 assert.equal(q.doc!.sellerRegistration,'91130582TEST');assert.equal(q.doc!.bank.account,'6222');
 d.documentSettings!.profiles.dongming.bank.account='changed';assert.equal(q.doc!.bank.account,'6222');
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
 const {q}=pi();Object.assign(q.doc!,{buyerAddress:'河内市',incoterm:'FOB 天津',payment:'T/T',leadTime:'25 天'});q.doc!.bank.bank='中国银行';q.customer='越南客户';
 const fields=Object.fromEntries(translationFields(q).map(f=>[f.id,f]));
 assert.equal(fields['doc/buyerAddress'].mode,'translate');assert.equal(fields['doc/incoterm'].mode,'translate');assert.equal(fields['doc/leadTime'].mode,'translate');
 assert.equal(fields['doc/bank/bank'].mode,'preserve');assert.equal(fields['customer'].mode,'preserve');
});

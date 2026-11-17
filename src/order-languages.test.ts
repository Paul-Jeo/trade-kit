// Phase 001 (T022, T023): choosing a language for an order's documents, downloading them,
// and filling a missing English name and address from the company profile.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {seed, type Quote} from './domain.ts';
import {createOrder, englishIdentityAction, fillEnglishIdentity} from './documents.ts';
import {newCompany, saveCompany, upgradeCompanies, findCompany} from './companies.ts';
import {buildOrderArchive, orderExportDocuments} from './order-export.ts';
import {previewJobs} from './order-preview.ts';
import type {Localization} from './localization.ts';

function workspace(english = {nameEn: 'Example Machinery Co., Ltd.', addressEn: '1 Industry Road'}) {
 const data = saveCompany(upgradeCompanies(seed()), {...newCompany(), id: 'company-x', name: '虚构机械有限公司', ...english});
 return {data, profile: findCompany(data, 'company-x')!};
}
function filled(q: Quote) {
 q.customer = 'Example Buyer'; Object.assign(q.doc!, {place: '邢台', latePolicy: '按约定处理', law: '中国法律', forum: '仲裁机构', prepayment: '30', inspectionDays: '7'});
 Object.assign(q.schemes[0].products[0], {name: '玻璃瓶', quantity: '100', price: '1.50'});
 return q;
}

test('the button fills only the missing English name and address and nothing else', () => {
 const {data, profile} = workspace();
 const q = createOrder(data.templates[0], data, 'company-x'); q.company.nameEn = ''; q.company.addressEn = '  ';
 assert.equal(englishIdentityAction(q, profile), 'fill');
 const before = structuredClone(q); fillEnglishIdentity(q, profile);
 assert.deepEqual({...q, company: {...q.company, nameEn: '', addressEn: '  '}}, before, 'no other content changes');
 assert.equal(q.company.nameEn, 'Example Machinery Co., Ltd.'); assert.equal(q.company.addressEn, '1 Industry Road');
 assert.equal(englishIdentityAction(q, profile), 'none');

 const own = createOrder(data.templates[0], data, 'company-x'); own.company.nameEn = 'Order Own Name'; own.company.addressEn = '';
 fillEnglishIdentity(own, profile);
 assert.equal(own.company.nameEn, 'Order Own Name', 'existing English is not replaced');
 assert.equal(own.company.addressEn, '1 Industry Road');
});

test('without the English in the company profile there is no button, only the way to the profile', () => {
 for (const english of [{nameEn: '', addressEn: ''}, {nameEn: 'Example Co.', addressEn: ''}, {nameEn: ' ', addressEn: '1 Road'}]) {
  const {data, profile} = workspace(english);
  const q = createOrder(data.templates[0], data, 'company-x');
  assert.equal(englishIdentityAction(q, profile), 'profile', JSON.stringify(english));
  const before = structuredClone(q); fillEnglishIdentity(q, profile);
  if (!english.nameEn.trim()) assert.equal(q.company.nameEn, before.company.nameEn);
 }
 const {data} = workspace();
 const q = createOrder(data.templates[0], data, 'company-x'); q.company.addressEn = '';
 assert.equal(englishIdentityAction(q, undefined), 'profile');
});

test('downloading all documents in German pairs Chinese with German and leaves out the contract', async () => {
 const {data} = workspace(); const q = filled(createOrder(data.templates[0], data, 'company-x'));
 assert.deepEqual(orderExportDocuments(q).map(d => `${d.view}/${d.language}`).filter(x => x.startsWith('contract')), ['contract/vi'], 'Vietnamese still includes the contract');
 const german = orderExportDocuments(q, 'de');
 assert.deepEqual(german.map(d => `${d.view}/${d.language}`), ['quotation/zh', 'quotation/de', 'proforma/zh', 'proforma/de', 'commercial/zh', 'commercial/de', 'packing/zh', 'packing/de']);
 const asked: unknown[] = [], made: unknown[] = [];
 const deps = {
  ensureTranslation: async (_q: Quote, language: unknown) => { asked.push(language); return {id: 'loc-de', version: 2, revision: q.revision, status: 'succeeded'} as Localization; },
  generatePdf: async (_q: Quote, _p: unknown, localization: any, view: any) => { made.push([view, localization?.language ?? 'zh']); return {downloadUrl: `/${view}/${localization?.language ?? 'zh'}`, filename: `${view}-${localization?.language ?? 'zh'}.pdf`} as any; },
  retryPdfJob: async () => { throw new Error('no retry'); },
  fetch: async () => new Response(new Uint8Array([1])),
 };
 await buildOrderArchive(q, () => {}, deps as any, 'de');
 assert.deepEqual(asked, ['de']); assert.equal(made.length, 8); assert.ok(!made.some(m => (m as any[])[0] === 'contract'));
 const missing = structuredClone(q); missing.company.nameEn = '';
 await assert.rejects(buildOrderArchive(missing, () => {}, deps as any, 'de'), /还没有英文名称/);
});

test('background previews use the translation of the chosen language; the contract only the Vietnamese one', () => {
 const {data} = workspace(); const q = filled(createOrder(data.templates[0], data, 'company-x'));
 const loc = (language?: 'vi' | 'fr') => ({id: `loc-${language}`, quoteId: q.id, revision: q.revision, version: 1, status: 'succeeded', entries: [], model: 'm', ...(language ? {language} : {})}) as Localization;
 const french = previewJobs(q, loc('fr'));
 assert.ok(!french.some(j => j.view === 'contract'));
 assert.equal(french.filter(j => j.localization?.language === 'fr').length, 4);
 const vietnamese = previewJobs(q, loc());
 assert.ok(vietnamese.some(j => j.view === 'contract' && j.localization?.id === 'loc-undefined'));
});

test('unfilled contract blanks do not stop a German download, but still stop the Vietnamese one', async () => {
 const {allDocumentIssues} = await import('./order-export.ts');
 const {data} = workspace(); const q = filled(createOrder(data.templates[0], data, 'company-x')); q.doc!.law = '';
 assert.ok(allDocumentIssues(q).some(i => i.view === 'contract'));
 assert.deepEqual(allDocumentIssues(q, 'de'), []);
});

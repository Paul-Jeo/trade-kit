// Phase 001 (T022, T023): choosing a language for an order's documents, downloading them,
// and filling a missing English name and address from the company profile.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {type Quote} from '../domain.ts';
import {seed} from '../seed.fixture.ts';
import {createOrder, englishIdentityAction, fillEnglishIdentity, setOrderTemplate} from '../documents.ts';
import {newCompany, saveCompany, upgradeCompanies, findCompany} from '../companies.ts';
import {allDocumentIssues, buildOrderArchive, orderExportDocuments} from './export.ts';
import {previewJobs, supportsDocumentTranslation} from './preview.ts';
import {contractLanguageName, languageTable, translationFields, entriesMatch, type Localization} from '../localization.ts';
import {phase5} from '../features.ts';
import {setPdfLayout} from '../shared/pdf-client.ts';
import {unzipSync} from 'fflate';

test('contract preview and file name describe the same language pair', () => {
  const languages = ['zh', 'vi', 'en', 'es', 'de', 'fr'] as const;
  assert.deepEqual(languages.map(contractLanguageName), ['中越对照', '中越对照', '中英对照', '中西对照', '中德对照', '中法对照']);
});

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

test('downloading all formal documents in German includes a single bilingual contract', async () => {
 const {data} = workspace(); const q = filled(createOrder(data.templates[0], data, 'company-x'));
 assert.deepEqual(orderExportDocuments(q).map(d => `${d.view}/${d.language}`).filter(x => x.startsWith('contract')), ['contract/vi'], 'Vietnamese still includes the contract');
 const german = orderExportDocuments(q, 'de');
 assert.deepEqual(german.map(d => `${d.view}/${d.language}`), ['quotation/zh', 'quotation/de', 'proforma/zh', 'proforma/de', 'contract/de', 'commercial/zh', 'commercial/de', 'packing/zh', 'packing/de']);
 const asked: unknown[] = [], made: unknown[] = [];
 const deps = {
  ensureTranslation: async (_q: Quote, language: unknown) => { asked.push(language); return {id: 'loc-de', version: 2, revision: q.revision, status: 'succeeded'} as Localization; },
  generatePdf: async (_q: Quote, _p: unknown, localization: any, view: any) => { made.push([view, localization?.language ?? 'zh']); return {downloadUrl: `/${view}/${localization?.language ?? 'zh'}`, filename: `${view}-${localization?.language ?? 'zh'}.pdf`} as any; },
  retryPdfJob: async () => { throw new Error('no retry'); },
  fetch: async () => new Response(new Uint8Array([1])),
 };
 await buildOrderArchive(q, () => {}, deps as any, 'de');
 assert.deepEqual(asked, ['de']); assert.equal(made.length, 9); assert.deepEqual(made.filter(m => (m as any[])[0] === 'contract'),[['contract','de']]);
 const missing = structuredClone(q); missing.company.nameEn = '';
 await assert.rejects(buildOrderArchive(missing, () => {}, deps as any, 'de'), /还没有英文名称/);
});

test('formal background previews include the selected foreign contract', () => {
 const {data} = workspace(); const q = filled(createOrder(data.templates[0], data, 'company-x'));
 const loc = (language?: 'vi' | 'fr') => ({id: `loc-${language}`, quoteId: q.id, revision: q.revision, version: 1, status: 'succeeded', entries: [], model: 'm', ...(language ? {language} : {})}) as Localization;
 const french = previewJobs(q, loc('fr'));
 assert.ok(french.some(j => j.view === 'contract' && j.localization?.language === 'fr'));
 assert.equal(french.filter(j => j.localization?.language === 'fr').length, 5);
 const vietnamese = previewJobs(q, loc());
 assert.ok(vietnamese.some(j => j.view === 'contract' && j.localization?.id === 'loc-undefined'));
});

test('phase five off restores Vietnamese-only contracts and accepts stored foreign translations', t => {
 const {data} = workspace(); const q = filled(createOrder(data.templates[0], data, 'company-x'));
 const entries = translationFields(q, 'en').map(f => ({...f,text:f.fixed??f.source,origin:'manual' as const}));
 assert.ok(entries.some(e=>e.contractOnly));
 t.mock.property(phase5,'enabled',false);
 assert.ok(translationFields(q, 'en').every(f=>!f.contractOnly));
 assert.ok(entriesMatch(q, entries, 'en', 'proforma'));
 assert.ok(!languageTable.find(l=>l.code==='en')!.documents.includes('contract'));
 assert.ok(!orderExportDocuments(q,'en').some(d=>d.view==='contract'));
 assert.ok(orderExportDocuments(q,'vi').some(d=>d.view==='contract'));
 const loc:Localization={id:'loc-en',quoteId:q.id,revision:q.revision,version:1,status:'succeeded',entries,model:'test',language:'en'};
 assert.ok(!previewJobs(q,loc).some(j=>j.view==='contract'));
 q.doc!.law='';
 assert.deepEqual(allDocumentIssues(q,'en'),[]);
 assert.ok(allDocumentIssues(q,'vi').some(i=>i.view==='contract'));
});

test('an English archive leaves out a classic contract and asks for no Vietnamese translation', async () => {
 const {data} = workspace(); const q = filled(createOrder(data.templates[0], data, 'company-x'));
 setOrderTemplate(q,{...q.companyTemplate!,layout:'dongming'},'contract');
 const english:Localization={id:'english',quoteId:q.id,revision:q.revision,version:1,status:'succeeded',entries:[],model:'test',language:'en'};
 const asked:unknown[] = [];
 const deps = {
  ensureTranslation: async (_q:Quote, language:'vi'|'en', includeContract:boolean) => {asked.push([language,includeContract]);return {...english,id:language,language};},
  generatePdf: async (_q:Quote,_p:unknown,loc?:{id:string},view?:string) => ({filename:`${view}-${loc?.id??'zh'}.pdf`,downloadUrl:'/pdf'}) as any,
  retryPdfJob: async () => {throw new Error('no retry');},
  fetch: async () => new Response('%PDF-test'),
 };
 assert.ok(!previewJobs(q,english).some(j=>j.view==='contract'));
 assert.ok(previewJobs(q,{...english,language:'vi'}).some(j=>j.view==='contract'));
 const bytes = await buildOrderArchive(q,()=>{},deps as any,'en');
 assert.deepEqual(Object.keys(unzipSync(bytes)).sort(),[
  'commercial-en.pdf','commercial-zh.pdf','packing-en.pdf','packing-zh.pdf',
  'proforma-en.pdf','proforma-zh.pdf','quotation-en.pdf','quotation-zh.pdf',
 ]);
 // A classic contract cannot pair Chinese with English, so it stays out and no Vietnamese is requested.
 assert.deepEqual(asked,[['en',false]]);
 q.doc!.law='';
 assert.deepEqual(allDocumentIssues(q,'en'),[]);
});

test('effective contract layout uses the order snapshot then the legacy workspace setting', t => {
 const {data} = workspace(); const q = filled(createOrder(data.templates[0],data,'company-x'));
 delete q.companyTemplate;
 setPdfLayout('formal');
 t.after(()=>setPdfLayout());
 q.template.layout='dongming';
 assert.equal(supportsDocumentTranslation(q,'contract','en'),false);
 assert.equal(orderExportDocuments(q,'en').find(d=>d.view==='contract'),undefined);
 delete q.companyId;
 assert.equal(supportsDocumentTranslation(q,'contract','en'),true);
 assert.equal(orderExportDocuments(q,'en').find(d=>d.view==='contract')?.language,'en');
 setPdfLayout('dongming');
 assert.equal(supportsDocumentTranslation(q,'contract','en'),false);
 assert.equal(orderExportDocuments(q,'en').find(d=>d.view==='contract'),undefined);
});

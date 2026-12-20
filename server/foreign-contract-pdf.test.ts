import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cpSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {phase5} from '../src/features.ts';
import {newCompanyTemplate} from '../src/company-templates.ts';
import {quoteErrors, type Quote} from '../src/domain.ts';
import {documentView} from '../src/documents.ts';
import {contractTranslationCode, strategyOf, translationFields, type Localization, type TranslationLanguage} from '../src/localization.ts';
import {buildRenderInput} from './render-input.ts';
import {currentLocalization, localizationForPdf} from './localization-service.ts';
import {store} from './store.ts';
import {currentRenderer, fakeLocalization, pdfText, readJson, render} from '../tests/freeze/helpers.ts';

const languages = ['en', 'es', 'de', 'fr'] as const;
const source = readJson('vietnamese-order.json');
const clausePath = 'server/pdf/contract-clauses.json';
const clauses = JSON.parse(readFileSync(clausePath, 'utf8'));
const classicMessage = '这种版式只有中文和越南文，换成正式版式可以出其他语言';
const compact = (text: string) => text.replace(/\s+/g, '');

function order() {
 const q: Quote = structuredClone(source.order);
 q.companyId = 'company-test';
 q.template.layout = 'formal';
 Object.assign(q.company, {name: '虚构机械有限公司', address: '虚构工业路一号', nameEn: 'Example Machinery Ltd.', addressEn: '1 Industry Road'});
 Object.assign(q.doc!, {prepayment: '12.50', inspectionDays: '7', law: '虚构法律', forum: '虚构机构', place: '虚构市', latePolicy: '协商解决', supplement: '补充约定'});
 q.doc!.docs!.contract.terms = [{id: 'contract-note', text: '合同备注'}];
 q.currency = 'EUR';
 return q;
}

function localization(q: Quote, language: TranslationLanguage): Localization {
 const texts: Record<string, string> = {'doc/law':'Example law', 'doc/place':'Example City', 'doc/supplement/line/0':'Supplement text',
  'doc/forum':'Example court', 'doc/latePolicy':'Example late policy', 'doc/docs/contract/term/contract-note':'Contract note', 'customer':'Example Buyer'};
 const entries = translationFields(q, language).map(f => ({...f, origin:'manual' as const, text:f.fixed ?? texts[f.id] ?? f.source}));
 return {id:`test-${language}`, quoteId:q.id, revision:q.revision, version:1, status:'succeeded', model:'test', language, entries};
}

test('contract clause JSON has eight sections and the expected placeholders in each language', () => {
 const placeholders = [[], ['currency'], ['balance','prepayment'], [], ['inspectionDays'], ['latePolicy'], ['forum','law'], []];
 assert.deepEqual(Object.keys(clauses).filter(k => k !== '_note').sort(), ['zh', ...languages].sort());
 assert.deepEqual(Object.keys(clauses.zh.languageName).sort(), [...languages].sort());
 assert.deepEqual(clauses.zh.currencies, ['CNY', 'USD', 'EUR']);
 for (const lang of ['zh', ...languages]) {
  const data = clauses[lang];
  assert.equal(data.sections.length, 8, lang);
  assert.deepEqual(Object.keys(data.labels).sort(), Object.keys(clauses.zh.labels).sort());
  for (const value of [data.title, data.supplement, data.notes, ...Object.values(data.labels)]) assert.ok((value as string).trim());
  data.sections.forEach(({heading, lines}: {heading:string; lines:string[]}, i: number) => {
   assert.match(heading, lang === 'zh' ? new RegExp('^' + '一二三四五六七八'[i] + '、') : new RegExp(`^${i+1}\\. `));
   assert.equal(lines.length, i === 0 ? 0 : 1, `${lang} section ${i+1}`);
   const found = lines.flatMap(line => [...line.matchAll(/\{([^{}]+)\}/g)].map(m => m[1])).sort();
   assert.deepEqual(found, lang === 'zh' && i === 7 ? ['languageName'] : placeholders[i], `${lang} section ${i+1}`);
  });
 }
});

test('four formal contracts print localized clauses, parties, numbers and notes within the page limit', () => {
 const q = order();
 const dir = mkdtempSync(join(tmpdir(), 'foreign-contract-'));
 const precedence = ['the Chinese text shall prevail', 'prevalecerá la versión en chino', 'ist die chinesische Fassung maßgeblich', 'la version chinoise prévaut'];
 const vi = buildRenderInput(source.order, 'formal', fakeLocalization(source.order, source.vi), 'contract');
 try {
  render(currentRenderer, vi, dir, 'vi');
  const viPages = pdfText(join(dir, 'vi', 'quote.pdf')).length;
  for (const [i, language] of languages.entries()) {
   const input = buildRenderInput(q, 'formal', localization(q, language), 'contract');
   assert.ok('_foreign' in input);
   assert.equal(input._language, language);
   assert.equal(input._foreign?.company.name, q.company.nameEn);
   assert.equal(input._foreign?.company.address, q.company.addressEn);
   assert.deepEqual(input._companyZh, q.company);
   assert.ok(!('_vi' in input));
   render(currentRenderer, input, dir, language);
   const pages = pdfText(join(dir, language, 'quote.pdf'));
   assert.ok(pages.length <= viPages + 1, `${language}: ${pages.length} pages vs VI ${viPages}`);
   assert.ok(pages.length <= 2, `${language}: compact sample uses ${pages.length} pages`);
   const text = pages.join('\n'), flat = compact(text);
   for (const label of [clauses.zh.title, clauses[language].title, q.company.name, q.company.nameEn!, q.company.addressEn!,
    'Example Buyer', 'Example City', 'Example law', 'Example court', 'Example late policy', 'Supplement text', 'Contract note',
    `本合同以中文和${clauses.zh.languageName[language]}书就`, '以中文文本为准', precedence[i], '■ EUR', 'Incoterms®',
    clauses[language].labels.signaturePage, clauses[language].labels.seal]) {
    assert.ok(flat.includes(compact(label)), `${language}: missing ${label}`);
   }
   for (const lang of ['zh', language]) for (const section of clauses[lang].sections) {
    const heading = compact(section.heading.replace(/^(?:[一二三四五六七八]、|\d+\. )/, '')).toUpperCase();
    assert.ok(flat.toUpperCase().includes(heading), `${language}: ${section.heading}`);
   }
   assert.ok(!flat.includes('中国发货至越南') && !flat.includes('Trang') && !flat.includes('{'));
   assert.match(text, language === 'en' ? /12\.50%/ : /12,50 %/);
   assert.match(flat, language === 'en' ? /7workingdays/ : language === 'es' ? /7díashábiles/ : language === 'de' ? /7Werktagen/ : /7joursouvrés/);
  }
 } finally {rmSync(dir, {recursive:true, force:true});}
});

test('foreign contract rendering fills blanks, keeps number separators and rejects the classic layout', () => {
 const dir = mkdtempSync(join(tmpdir(), 'foreign-contract-'));
 try {
  const q = order();
  Object.assign(q.doc!, {prepayment:'', latePolicy:'', law:'', forum:'', place:'', inspectionDays:'1500.00'});
  for (const language of ['de', 'fr'] as const) {
   const input = buildRenderInput(q, 'formal', localization(q, language), 'contract');
   render(currentRenderer, input, dir, language);
   const text = pdfText(join(dir, language, 'quote.pdf')).join('\n');
   assert.match(text, /_{16}/);
   assert.match(text, language === 'de' ? /1\.500,00/ : /1\u202f500,00/);
   assert.throws(() => render(currentRenderer, {...input, template:{...input.template, layout:'dongming'}}, dir, 'classic'), new RegExp(classicMessage));
  }
 } finally {rmSync(dir, {recursive:true, force:true});}
});

test('foreign contracts keep customized titles and paginate long bilingual remarks', () => {
 const q = order();
 const template = q.companyTemplate = newCompanyTemplate(q.companyId!);
 template.layoutOptions = {fontSize:'compact'};
 template.docs.contract.title = '定制购销合同';
 template.labels = {'定制购销合同':{en:{text:'CUSTOM SALES CONTRACT',manual:true}}};
 q.doc!.docs!.contract.terms[0].text = '合同备注 '.repeat(600)+'中文结束';
 const loc = localization(q,'en');
 loc.entries.find(e=>e.id==='doc/docs/contract/term/contract-note')!.text = 'Extra contract note '.repeat(400)+'End marker';
 const dir = mkdtempSync(join(tmpdir(), 'foreign-contract-'));
 try {
  render(currentRenderer,buildRenderInput(q,'formal',loc,'contract'),dir,'long');
  const pages = pdfText(join(dir,'long','quote.pdf'));
  const text = compact(pages.join(''));
  assert.ok(compact(pages[0]).includes('定制购销合同CUSTOMSALESCONTRACT'));
  assert.ok(pages.length>2);
  assert.equal(text.match(/合同备注/g)?.length,600);
  assert.equal(text.match(/Extra/g)?.length,400);
  assert.equal(text.match(/note/g)?.length,400);
  assert.ok(text.includes('中文结束')&&text.includes('Endmarker'));
 } finally {rmSync(dir,{recursive:true,force:true});}
});

test('changing only the clause text invalidates contract cache keys and changes the next PDF', () => {
 const dir = mkdtempSync(join(tmpdir(), 'contract-fingerprint-'));
 try {
  const pdfDir = join(dir, 'server', 'pdf');
  cpSync('server/pdf', pdfDir, {recursive:true, filter: p => !p.includes('__pycache__')});
  const script = `import {rendererFingerprint, cacheKey} from './server/render-service.ts';
  import {readFileSync, writeFileSync} from 'node:fs';
  const [dir, path] = process.argv.slice(1); const q = JSON.parse(readFileSync(0, 'utf8'));
  process.chdir(dir);
  const before = await rendererFingerprint(q, 'contract');
  const other = await rendererFingerprint(q, 'proforma');
  const text = readFileSync(path, 'utf8');
  writeFileSync(path, text.replace('SALES CONTRACT', 'EXAMPLE SALES CONTRACT'));
  console.log(JSON.stringify([cacheKey(q, before, undefined, 'contract') !== cacheKey(q, await rendererFingerprint(q, 'contract'), undefined, 'contract'), other === await rendererFingerprint(q, 'proforma')]));`;
  const q = order();
  const input = buildRenderInput(q, 'formal', localization(q, 'en'), 'contract');
  const renderer = join(pdfDir, 'render.py');
  const before = render(renderer, input, dir, 'before');
  const changed = execFileSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script, dir, clausePath], {input: JSON.stringify(q), encoding:'utf8'});
  assert.deepEqual(JSON.parse(changed), [true, true]);
  const after = render(renderer, input, dir, 'after');
  assert.ok(!before.equals(after));
  assert.ok(compact(pdfText(join(dir, 'after', 'quote.pdf')).join('')).includes('EXAMPLESALESCONTRACT'));
 } finally {rmSync(dir, {recursive:true, force:true});}
});

test('PDF POST queues each foreign contract and the phase switch blocks new jobs and retry', async t => {
 const {createApi} = await import('./api.ts');
 const app = await createApi();
 t.after(() => app.close());
 const previousAccess = process.env.QUOTE_OPEN_ACCESS;
 process.env.QUOTE_OPEN_ACCESS = '1';
 t.after(() => {
  if (previousAccess === undefined) delete process.env.QUOTE_OPEN_ACCESS;
  else process.env.QUOTE_OPEN_ACCESS = previousAccess;
 });
 const q = order();
 assert.deepEqual(quoteErrors(documentView(q, 'contract')), []);
 let selected = localization(q, 'en');
 const jobId = '11111111-1111-4111-8111-111111111111';
 const queued: string[] = [];
 t.mock.method(store, 'migrate', async () => {});
 t.mock.method(store, 'freeze', async () => {});
 t.mock.method(store.pool, 'query', async (sql: string) => {
  if(sql.startsWith('SELECT * FROM localizations')) return {rowCount:1, rows:[{...selected, quote:q, quote_id:q.id, strategy:strategyOf(selected.language!)}]};
  if(sql.startsWith('SELECT id AS "jobId"')) return {rowCount:1, rows:[{status:'failed'}]};
  if(sql.startsWith('SELECT quote,renderer_hash,localization,view')) return {rowCount:1, rows:[{quote:q, localization:selected, view:'contract'}]};
  throw new Error(sql);
 });
 t.mock.method(store, 'transaction', async (run: Function) => run({query: async (sql: string, args: unknown[]) => {
  if(sql.startsWith("SELECT data->'companies'")) return {rowCount:0, rows:[]};
  if(sql.startsWith('SELECT manifest')) return {rowCount:0};
  if(sql.startsWith('INSERT INTO pdf_jobs')) {queued.push((args[7] as Localization).language!); return {};}
  if(sql.startsWith('SELECT id,status,attempts')) return {rows:[{id:jobId,status:'queued'}]};
  throw new Error(sql);
 }}));
 const post = (quote: Quote = q, loc: Localization | null = selected) => app.inject({method:'POST', url:'/api/pdf',
  payload:{quote, view:'contract', ...(loc ? {language:loc.language, localizationId:loc.id, localizationVersion:loc.version} : {})}});
 for (const language of languages) {
  selected = localization(q, language);
  const response = await post();
  assert.equal(response.statusCode, 202, response.body);
  assert.equal(response.json().jobId, jobId);
 }
 assert.deepEqual(queued, [...languages]);
 const chinese = await post(q, null);
 assert.equal(chinese.statusCode, 400);
 assert.match(chinese.json().error, /请先选一种外语/);
 const classic = await post({...q, template:{...q.template, layout:'dongming'}});
 assert.equal(classic.statusCode, 400);
 assert.equal(classic.json().error, classicMessage);
 selected.entries = selected.entries.filter(e => !e.contractOnly);
 const incomplete = await post();
 assert.equal(incomplete.statusCode, 409);
 assert.equal(incomplete.json().code, contractTranslationCode);
 t.mock.property(phase5, 'enabled', false);
 const disabled = await post();
 assert.equal(disabled.statusCode, 400);
 const retry = await app.inject({method:'POST', url:`/api/jobs/${jobId}/retry`, payload:{}});
 assert.equal(retry.statusCode, 400);
 assert.match(retry.json().error, /只有中文越南文/);
 assert.deepEqual(queued, [...languages]);
});

test('saved pre-phase-005 English translations still produce the other four PDFs', async t => {
 const q = order();
 const full = localization(q, 'en');
 const old = {...full, entries:full.entries.filter(e=>!e.contractOnly)};
 const row = {...old, quote:q, quote_id:q.id, strategy:strategyOf('en')};
 t.mock.method(store,'migrate',async()=>{});
 t.mock.method(store.pool,'query',async()=>({rowCount:1,rows:[row]}));
 assert.equal((await currentLocalization(q,'en'))?.id, old.id);
 const dir = mkdtempSync(join(tmpdir(), 'foreign-contract-'));
 try {
  for (const view of ['quotation','proforma','commercial','packing'] as const) {
   const loc = await localizationForPdf(old.id,old.version,q,'en',view);
   const input = buildRenderInput(q,'formal',loc,view);
   assert.deepEqual(input,buildRenderInput(q,'formal',full,view));
   const pdf = render(currentRenderer,input,dir,view);
   assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
  }
 } finally {rmSync(dir,{recursive:true,force:true});}
});

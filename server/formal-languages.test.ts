// Phase 001 (T020): English, Spanish, German and French print in the formal layout of the
// quotation, PI, CI and packing list, with complete fixed labels and locale-specific numbers.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {type DocType, type Quote} from '../src/domain.ts';
import {seed} from '../src/seed.fixture.ts';
import {createOrder} from '../src/documents.ts';
import {newCompany, saveCompany, upgradeCompanies} from '../src/companies.ts';
import {translationFields, type Localization, type TranslationLanguage} from '../src/localization.ts';
import {buildRenderInput} from './render-input.ts';
import {currentRenderer, pdfText, python, render} from '../tests/freeze/helpers.ts';

const languages = ['en', 'es', 'de', 'fr'] as const;
const views: DocType[] = ['quotation', 'proforma', 'commercial', 'packing'];
const longWord = 'Hochtemperaturglasaufbewahrungsbehälterdeckelverschlusssystem';

function order() {
 const data = saveCompany(upgradeCompanies(seed()), {...newCompany(), id: 'company-test', name: '虚构机械有限公司', address: '虚构省虚构市工业路 1 号',
  nameEn: 'Example Machinery Co., Ltd.', addressEn: 'No. 1 Industry Road, Example City', contact: 'Test Contact', email: 'sales@example.test'});
 const q = createOrder(data.templates[0], data, 'company-test');
 q.customer = 'Example Buyer GmbH'; q.doc!.buyerAddress = 'Musterstraße 1, Example Town';
 Object.assign(q.doc!, {origin: '中国', transport: '海运', loadingPlace: '天津', destination: '汉堡', shipDate: '2026-11-20', marks: 'EXAMPLE/2026'});
 q.doc!.bank = {beneficiary: 'EXAMPLE MACHINERY CO LTD', account: '0000 1111 2222', bank: 'EXAMPLE BANK', swift: 'EXAMPLEX', bankAddress: '1 EXAMPLE ROAD'};
 Object.assign(q.schemes[0].products[0], {name: '不锈钢储物罐', model: 'GJ-500/A', spec: '容量 500 ml', quantity: '1200', price: '1.25', hsCode: '7013370000',
  packing: {packing: '纸箱', perCarton: '24', netPerCarton: '9.6', grossPerCarton: '10.8', length: '40', width: '30', height: '25', cartons: '', netWeight: '', grossWeight: '', volume: ''}});
 return q;
}
// A made-up translation: each Chinese text becomes a marked Latin text without digits.
const words: Record<string, string> = {'不锈钢储物罐': longWord, '容量 500 ml': 'Capacity 500 ml', '中国': 'China', '海运': 'Sea', '天津': 'Tianjin', '汉堡': 'Hamburg', '件': 'pcs', '纸箱': 'Carton'};
function localization(q: Quote, language: TranslationLanguage): Localization {
 const entries = translationFields(q, language).map((f, i) => ({...f, text: f.fixed ?? (f.mode === 'preserve' || !/[㐀-鿿]/.test(f.source) ? f.source : words[f.source] ?? `${language} text ${'abcdefghijklmnopqrstuvwxyz'[i % 26]}`), origin: 'manual' as const}));
 return {id: `test-${language}`, quoteId: q.id, revision: q.revision, version: 1, status: 'succeeded', model: 'test', entries, language};
}
const flat = (pages: string[]) => pages.join('\n').replace(/\s+/g, '');
const printedNumbers = {
 zh: {quantity: '1,200', price: '1.25', amount: '1,500.00'},
 en: {quantity: '1,200', price: '1.25', amount: '1,500.00'},
 es: {quantity: '1.200', price: '1,25', amount: '1.500,00'},
 de: {quantity: '1.200', price: '1,25', amount: '1.500,00'},
 fr: {quantity: '1200', price: '1,25', amount: '1500,00'},
};
function printedValues(view: DocType, language: keyof typeof printedNumbers) {
 const {quantity, price, amount} = printedNumbers[language];
 return ['GJ-500/A', quantity, ...(view === 'packing' ? ['50', 'EXAMPLE/2026'] : [price, amount]), ...(view === 'commercial' ? ['EXAMPLE/2026'] : [])];
}

test('each new language has every fixed label of the formal layout and no Chinese in it', () => {
 const code = `import importlib.util,json,sys
spec=importlib.util.spec_from_file_location('render',${JSON.stringify(currentRenderer)});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
used=[k for k in m.FORMAL_KEYS if k in m.VI_LABELS]
print(json.dumps({'keys':list(m.FORMAL_KEYS),'vi':list(m.FORMAL_VI),'viUsed':used,'tables':m.FORMAL_FOREIGN,'titles':m.FORMAL_TITLES}))`;
 const r = spawnSync(python, ['-c', code], {encoding: 'utf8', timeout: 60000});
 assert.equal(r.status, 0, r.stderr);
 const {keys, vi, viUsed, tables, titles} = JSON.parse(r.stdout);
 for (const key of [...vi, '运费', '保险费']) assert.ok(keys.includes(key), `formal label list includes ${key}`);
 assert.ok(viUsed.length > 40, 'most formal labels come from the Vietnamese table');
 assert.deepEqual(Object.keys(tables).sort(), [...languages].sort());
 for (const language of languages) {
  assert.deepEqual(Object.keys(tables[language]).sort(), [...keys].sort(), `${language}: one entry for every label`);
  for (const [key, value] of Object.entries(tables[language]) as [string, string][]) assert.ok(value.trim() && !/[㐀-鿿]/.test(value), `${language}: ${key}`);
  assert.deepEqual(Object.keys(titles[language]).sort(), [...views].sort());
 }
});

test('four languages print four documents with localized numbers and the same models as Chinese', () => {
 const q = order(); const dir = mkdtempSync(join(tmpdir(), 'formal-languages-'));
 try {
  for (const view of views) {
   render(currentRenderer, buildRenderInput(q, 'formal', undefined, view), dir, `zh-${view}`);
   const zh = flat(pdfText(join(dir, `zh-${view}`, 'quote.pdf')));
   for (const value of printedValues(view, 'zh')) assert.ok(zh.includes(value), `zh ${view}: ${value}`);
   for (const language of languages) {
    const name = `${language}-${view}`;
    render(currentRenderer, buildRenderInput(q, 'formal', localization(q, language), view), dir, name);
    const text = flat(pdfText(join(dir, name, 'quote.pdf')));
    for (const value of printedValues(view, language)) assert.ok(text.includes(value), `${name}: ${value}`);
    if (view === 'packing') assert.equal(text.split(printedNumbers[language].quantity+'pcs').length - 1, 2, `${name}: row and total quantities`);
    assert.ok(text.includes('ExampleMachineryCo.,Ltd.'), `${name}: English seller name`);
    if (view !== 'packing') assert.ok(text.includes(longWord), `${name}: a long word wraps without being cut`);
    if (view === 'proforma' || view === 'commercial') assert.ok(text.includes('SAYUSDOLLARSONETHOUSANDFIVEHUNDREDONLY.'), `${name}: English amount in words`);
    assert.ok(!/[㐀-鿿]{2,}/.test(text.replace('虚构机械有限公司', '')), `${name}: no Chinese labels besides the Chinese company name`);
   }
  }
 } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('the classic layout and legacy quotations refuse new languages; a missing letter stops the PDF', () => {
 const q = order(); const dir = mkdtempSync(join(tmpdir(), 'formal-languages-'));
 const fails = (input: unknown) => { const r = spawnSync(python, [currentRenderer, join(dir, 'out.pdf')], {input: JSON.stringify(input), encoding: 'utf8', timeout: 60000}); return r.status !== 0 ? r.stderr : ''; };
 try {
  const classic = structuredClone(q);
  delete classic.companyTemplate;
  assert.match(fails(buildRenderInput(classic, 'dongming', localization(classic, 'de'), 'proforma')), /只有中文和越南文/);
  const legacy = seed().quotes[0];
  assert.match(fails({...legacy, _language: 'fr'}), /只有中文和越南文/);
  const odd = structuredClone(q); odd.schemes[0].products[0].model = 'GJ-500☃';
  assert.match(fails(buildRenderInput(odd, 'formal', localization(odd, 'es'), 'quotation')), /字体里缺少这些字母：☃/);
 } finally { rmSync(dir, {recursive: true, force: true}); }
});

// Decision of 2026-11-16 (main session): only the two original sellers keep 越南业务联系方.
test('the contact title stays for the original sellers; other companies print a local contact', () => {
 const dir = mkdtempSync(join(tmpdir(), 'formal-languages-'));
 const text = (q: Quote, layout: 'formal' | 'dongming', language?: TranslationLanguage) => {
  const name = `${layout}-${language ?? 'zh'}-${q.doc!.seller}`;
  render(currentRenderer, buildRenderInput(q, layout, language ? localization(q, language) : undefined, 'quotation'), dir, name);
  return flat(pdfText(join(dir, name, 'quote.pdf')));
 };
 try {
  const other = order(); Object.assign(other.company, {partner: '虚构当地代理', partnerAddress: '当地某路 2 号'});
  for (const layout of ['formal', 'dongming'] as const) {
   const own = text(other, layout); assert.ok(own.includes('当地联系方') && !own.includes('越南业务联系方'), layout);
  }
  assert.ok(text(other, 'formal', 'vi').includes('Đầumốiliênhệtạiđịaphương'));
  assert.ok(text(other, 'formal', 'de').includes('AnsprechpartnervorOrt'));
  assert.ok(text(other, 'formal', 'en').includes('Localcontact'));
  const original = order(); delete original.companyId; original.doc!.seller = 'huawang';
  Object.assign(original.company, {partner: '虚构当地代理', partnerAddress: '当地某路 2 号'});
  for (const layout of ['formal', 'dongming'] as const) {
   const own = text(original, layout); assert.ok(own.includes('越南业务联系方') && !own.includes('当地联系方'), layout);
  }
 } finally { rmSync(dir, {recursive: true, force: true}); }
});

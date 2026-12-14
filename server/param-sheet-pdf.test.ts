import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';
import sharp from 'sharp';
import {copyCompanyTemplate, companyTemplateProblems, presetCompanyTemplates} from '../src/company-templates.ts';
import {newCompany} from '../src/companies.ts';
import {createOrder, docTypes, documentView, orderLayout, orderProduct, setOrderTemplate} from '../src/documents.ts';
import {initialWorkspace, type Language, type Product, type Quote} from '../src/domain.ts';
import {translationFields, type Localization} from '../src/localization.ts';
import {currentRenderer, pdfText, python, render} from '../tests/freeze/helpers.ts';
import {readImageAssets} from './asset-store.ts';
import {imageId} from './images.ts';
import {buildRenderInput, loadParamSheetImages} from './render-input.ts';
import {previewCompanyTemplate} from './templates/preview-api.ts';
import {validateData} from './validation.ts';
import {phase2} from '../src/features.ts';
import {upsert} from '../src/glossary.ts';

function fixture() {
  const company = {...newCompany(), id: 'seller-a', name: '供应商甲', nameEn: 'Seller A', nameVi: 'Bên bán A',
    address: '甲路 1 号', addressEn: '1 Road A', addressVi: 'Số 1 đường A'};
  const template = copyCompanyTemplate(presetCompanyTemplates()[0], company.id, 'Template A');
  template.docs.quotation.layout = 'paramSheet';
  template.docs.quotation.terms = [];
  const data = {...initialWorkspace(), companies: [{...company, defaultTemplateId: template.id}], companyTemplates: [template]};
  const q = createOrder(data.templates[0], data, company.id);
  q.customer = 'Buyer B';
  q.currency = 'USD';
  Object.assign(q.doc!, {incoterm: 'CIF Port A', leadTime: 'Delivery within 10 days', payment: '50% deposit'});
  q.doc!.docs!.quotation.terms.push({id: 'remark-a', text: 'Standard wooden crate'});
  return {data: {...data, quotes: [q]}, q, template};
}

const row = (name: string, price: string, fields: Partial<Product> = {}): Product =>
  ({...orderProduct(), name, quantity: '1', unit: 'pcs', price, ...fields});
const param = (id: string, name: string, value: string) => ({id, name, value});
const specifications = [
  ['Model', 'Rig A-200'], ['Engine', 'Diesel rated at 60 kW (80 HP)'], ['Depth', '200 m'],
  ['Bore', '130–254 mm'], ['Pipe diameter', '76/89 mm'], ['Pipe length', '1.5/2/3 m'],
  ['Lift', '12 tonnes'], ['Fast lift', '0.5–5 m/min'], ['Feed', '23 m/min'],
  ['Torque', '4,000–4,600 N·m'], ['Rotation', '40–65 rpm'], ['Pressure', '1.45–2.5 MPa'],
  ['Air use', '15–29 m³/min'], ['Penetration', '10–35 m/h'],
  ['Dimensions', '3800 × 1700 × 2250 mm'],
  ['Weight and transport notes', '4500 kg including standard crawler equipment with protective transport fittings and a complete field maintenance kit for work in remote locations'],
].map(([name, value], i) => param(`rig-${i}`, name, value));
const compressor = [
  ['Model', 'Compressor B-22'], ['Air delivery', '24 m³/min'], ['Discharge limit', '22 bar'],
  ['Motor', 'Diesel 221 kW'], ['Dimensions', '3560 × 1830 × 2050 mm'], ['Weight', '3560 kg'],
].map(([name, value], i) => param(`air-${i}`, name, value));
const imageData = async (color: string) => 'data:image/png;base64,' + (await sharp(Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="#e8edf5"/><path fill="${color}" d="M10 63h140v14H10zM27 58V42h16V14h15v44zM63 58V46h65l13 12z"/><circle cx="41" cy="72" r="10" fill="#233041"/><circle cx="120" cy="72" r="10" fill="#233041"/></svg>`,
)).png().toBuffer()).toString('base64');

function outputDir(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'param-sheet-test-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

function localization(q: Quote, language: Language): Localization | undefined {
  if (language === 'zh') return;
  return {id: 'param-test', quoteId: q.id, revision: q.revision, version: 1, status: 'succeeded', language, model: 'test',
    entries: translationFields(q, language).map(f => ({...f, text: f.fixed ?? f.source, origin: 'manual'}))};
}

const compact = (text: string) => text.replace(/\s/g, '');
const assertPrinted = (text: string, values: string[]) =>
  values.forEach(value => assert.ok(compact(text).includes(compact(value)), `PDF should print "${value}"`));
const pdfDetails = (path: string) => JSON.parse(execFileSync(python, ['-c', `
import json, sys
from pypdf import PdfReader
pages=PdfReader(sys.argv[1]).pages
print(json.dumps([{'text': p.extract_text(extraction_mode='layout'), 'images': len(p.images)} for p in pages]))
`, path], {encoding: 'utf8'})) as {text: string; images: number}[];

test('only quotation may override the company layout, including saved order snapshots', () => {
  const {data, q, template} = fixture();
  template.layout = 'dongming';
  setOrderTemplate(q, template, 'quotation');
  assert.equal(validateData(data), data);
  assert.equal(orderLayout(q, undefined, 'quotation'), 'paramSheet');
  assert.equal(documentView(q, 'quotation').template.layout, 'paramSheet');
  for (const type of docTypes.filter(type => type !== 'quotation')) {
    assert.equal(orderLayout(q, undefined, type), 'formal');
    assert.equal(buildRenderInput(q, 'formal', undefined, type).template.layout, 'formal');
    const invalid = structuredClone(data);
    Object.assign(invalid.companyTemplates[0].docs[type], {layout: 'paramSheet'});
    assert.match(companyTemplateProblems(invalid.companyTemplates[0]).join(' '), /只有报价单/);
    assert.throws(() => validateData(invalid), {status: 400});
  }
  const invalid = structuredClone(data);
  Object.assign(invalid.quotes[0].doc!.templates!.quotation!.docs.quotation, {layout: 'modern'});
  assert.throws(() => validateData(invalid), {status: 400});
  Object.assign(template, {layout: 'paramSheet'});
  assert.throws(() => validateData(data), {status: 400});
});

test('rollback switch: with phase 2 off the quotation falls back to the base layout and phase 2 data stays valid', t => {
  const {data, q} = fixture();
  q.schemes[0].products = [row('Rig A', '15300', {params: [param('depth', 'Depth', '200 m')], libraryId: 'lib-a'})];
  const withData = {...upsert(data, {source: '钻孔深度', language: 'es', text: 'Profundidad de perforación', scope: 'term', origin: 'manual'}),
    productLibrary: []};
  assert.equal(orderLayout(q, undefined, 'quotation'), 'paramSheet');
  phase2.enabled = false;
  t.after(() => { phase2.enabled = true; });
  assert.equal(orderLayout(q, undefined, 'quotation'), 'formal');
  assert.equal(documentView(q, 'quotation').template.layout, 'formal');
  assert.equal(validateData(withData), withData);
  const dir = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'phase2-off-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  render(currentRenderer, buildRenderInput(q, 'formal', undefined, 'quotation'), dir, 'zh');
  assert.match(pdfText(join(dir, 'zh', 'quote.pdf')).join('\n'), /Rig A/);
});

test('template preview renders the parameter table in English with a classic base template', async () => {
  const template = presetCompanyTemplates()[1];
  template.docs.quotation.layout = 'paramSheet';
  const pdf = await previewCompanyTemplate({template, docType: 'quotation', language: 'en'}, new AbortController().signal);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
});

test('parameter quotation prints the sample structure, image assets and totals in six languages', async t => {
  const dir = outputDir(t);
  const {data, q} = fixture();
  const urls = await Promise.all(['#da9a21', '#32659a', '#56936b', '#de754a', '#917bb2'].map(imageData));
  const ids = urls.map(imageId);
  const [a, b, c, shared, drill] = ids;
  const sharedBlock = {id: 'shared-block'};
  const drillBlock = {id: 'drill-block'};
  const ignored = 'a'.repeat(64);
  q.schemes[0].products = [
    row('Rig A', '15300', {params: specifications, images: [a,b,c], printImages: [a,b,c]}),
    row('Compressor B', '26000', {params: compressor}),
    row('Rods C', '85', {quantity: '67', block: sharedBlock, images: [shared], printImages: [shared],
      params: [param('dimensions', 'Size', 'API 2 3/8 IF, 76 mm × 3 m')]}),
    row('Hammer D', '1400', {block: sharedBlock, images: [ignored], printImages: [ignored],
      params: [param('fit', 'Impact fit', 'H-6')]}),
    row('Bit E', '450', {spec: '6″', block: drillBlock, variantOf: 'variants', images: [drill], printImages: [drill],
      params: [param('grade', 'Grade', 'Carbide A'), param('finish', 'Finish', 'Matte only')]}),
    row('Bit E', '760', {spec: '7″', block: drillBlock, variantOf: 'variants',
      params: [param('buttons', 'Buttons', '12 buttons'), param('grade', 'Grade', 'Carbide B')]}),
    row('Drag Bit F', '210'),
    row('Hose G', '520'),
  ];
  q.schemes[0].freight = '5165';
  assert.equal(validateData(data), data);

  // Stub the asset table read. The production reader still converts the original bytea to a data URL.
  const db = {query: async (sql: string, values: unknown[]) => {
    assert.match(sql, /FROM assets WHERE workspace_id=\$1 AND hash=ANY/);
    assert.deepEqual(values, ['test-workspace', ids]);
    return {rows: ids.map((hash, i) => ({hash, mime: 'image/png', bytes: Buffer.from(urls[i].split(',')[1], 'base64')}))};
  }} as Parameters<typeof readImageAssets>[0];
  const images = await loadParamSheetImages(q, selected => readImageAssets(db, 'test-workspace', selected));
  assert.deepEqual([...images.values()], urls);
  const totals = {zh: ['50,335.00', '55,500.00'], vi: ['50,335.00', '55,500.00'], en: ['50,335.00', '55,500.00'],
    es: ['50.335,00', '55.500,00'], de: ['50.335,00', '55.500,00'], fr: ['50\u202f335,00', '55\u202f500,00']};
  const headers = {zh:'参数名', vi:'Thông số', en:'Parameter', es:'Parámetro', de:'Parameter', fr:'Paramètre'};
  for (const language of Object.keys(totals) as Language[]) {
    const input = buildRenderInput(q, orderLayout(q, undefined, 'quotation'), localization(q, language), 'quotation', images);
    assert.deepEqual(input.schemes[0].products[0].printImages, urls.slice(0, 3));
    assert.deepEqual(input.schemes[0].products[0].params, specifications);
    assert.deepEqual(input.schemes[0].products[3].printImages, []);
    assert.deepEqual(q.schemes[0].products[0].printImages, [a,b,c]);
    render(currentRenderer, input, dir, language);
    const file = join(dir, language, 'quote.pdf');
    const pages = pdfText(file);
    const text = pages.join('\n');
    assertPrinted(text, [headers[language], '供应商甲', ...totals[language], '50% deposit', 'Delivery within 10 days', 'Standard wooden crate']);
    if (language === 'en') {
      assertPrinted(text, [...specifications.flatMap(p => [p.name, p.value]), ...compressor.flatMap(p => [p.name, p.value]),
        'Rods C', 'Hammer D', 'Impact fit', '85.00 × 67 = 5,695.00', 'Drag Bit F', '210.00', 'Hose G', '520.00', 'Freight', '5,165.00']);
      const laidOut = pdfDetails(file);
      assert.equal(laidOut.reduce((sum, p) => sum + p.images, 0), 5);
      const products = laidOut.map(p => p.text).join('\n');
      assert.match(products, /Parameter +6″ +7″/);
      assert.match(products, /Grade +Carbide A +Carbide B/);
      assert.match(products, /Unit price \(USD\) +450\.00 +760\.00/);
      assert.match(products, /Drag Bit F\s+Unit price \(USD\) +210\.00/);
      assert.match(products, /Hose G\s+Unit price \(USD\) +520\.00/);
      assert.ok(pages.some(page => page.includes('Rods C') && page.includes('Impact fit')));
    }
    if (process.env.PARAM_SHEET_EVIDENCE_DIR && (language === 'en' || language === 'es'))
      copyFileSync(file, join(process.env.PARAM_SHEET_EVIDENCE_DIR, `param-sheet-${language}.pdf`));
  }
});

test('missing assets warn and leave the quotation printable; hiding photos skips asset reads', async t => {
  const {q} = fixture();
  const id = 'f'.repeat(64);
  q.schemes[0].products = [row('Unit A', '1', {images: [id], printImages: [id]})];
  const images = await loadParamSheetImages(q, async ids => {
    assert.deepEqual(ids, [id]);
    return new Map();
  });
  const dir = outputDir(t);
  const input = buildRenderInput(q, 'paramSheet', undefined, 'quotation', images);
  assert.deepEqual(input.schemes[0].products[0].printImages, []);
  const file = join(dir, 'missing', 'quote.pdf');
  mkdirSync(join(dir, 'missing'));
  const result = execFileSync(python, [currentRenderer, file], {input: JSON.stringify(input), encoding: 'utf8'});
  assert.deepEqual(JSON.parse(result).warnings, ['有些产品图片无法显示，已跳过。']);
  assertPrinted(pdfText(file).join(' '), ['Unit A', '1.00']);
  q.doc!.showImages = false;
  await loadParamSheetImages(q, async () => assert.fail('hidden images must not be loaded'));
  const hidden = buildRenderInput(q, 'paramSheet', undefined, 'quotation', images);
  assert.ok('_missingPrintImages' in hidden);
  assert.equal(hidden._missingPrintImages, false);
});

test('a whole block moves to the next page and a 150-row product repeats headings without losing rows', t => {
  const {q} = fixture();
  const dir = outputDir(t);
  const parameters = (prefix: string, count: number) => Array.from({length: count}, (_, i) =>
    param(`id-${i}`, `${prefix}Key${String(i).padStart(3, '0')}`, `${prefix}Value${String(i).padStart(3, '0')}`));
  const first = parameters('First', 21);
  const second = parameters('Second', 22);
  const extended = parameters('Long', 150);
  q.schemes[0].products = [row('First A', '3', {params: first}), row('Second B', '4', {params: second}), row('Long C', '5', {params: extended})];
  render(currentRenderer, buildRenderInput(q, 'paramSheet', localization(q, 'en'), 'quotation'), dir, 'pagination');
  const file = join(dir, 'pagination', 'quote.pdf');
  const pages = pdfText(file);
  assert.ok(pages[0].includes('FirstKey020') && !pages[0].includes('SecondKey000'));
  assert.ok(pages[1].includes('SecondKey000') && pages[1].includes('SecondKey021'));
  const continuations = pages.filter(page => page.includes('LongKey'));
  assert.ok(continuations.length > 1);
  for (const page of continuations) assertPrinted(page, ['Long C', 'Parameter', 'Value']);
  const text = pages.join('\n');
  for (const p of extended) {
    assert.equal(text.split(p.name).length, 2, p.name);
    assert.equal(text.split(p.value).length, 2, p.value);
  }
  if (process.env.PARAM_SHEET_EVIDENCE_DIR)
    copyFileSync(file, join(process.env.PARAM_SHEET_EVIDENCE_DIR, 'param-sheet-pagination.pdf'));
});

test('a single parameter taller than a page wraps across pages with large template text', t => {
  const {q} = fixture();
  q.companyTemplate!.layoutOptions.fontSize = 'large';
  const dir = outputDir(t);
  const detail = Array.from({length: 750}, (_, i) => `part${String(i).padStart(4, '0')}`).join(' ');
  q.schemes[0].products = [row('Oversize A', '1', {params: [param('detail', 'Full detail', detail)]})];
  render(currentRenderer, buildRenderInput(q, 'paramSheet', localization(q, 'en'), 'quotation'), dir, 'tall');
  const pages = pdfText(join(dir, 'tall', 'quote.pdf'));
  const detailPages = pages.filter(page => /part\d{4}/.test(page));
  assert.ok(detailPages.length > 1);
  detailPages.forEach(page => assertPrinted(page, ['Oversize A', 'Parameter', 'Value']));
  assert.deepEqual(pages.join(' ').match(/part\d{4}/g), detail.split(' '));
});

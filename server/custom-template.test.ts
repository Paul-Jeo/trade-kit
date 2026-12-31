import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, join, resolve} from 'node:path';
import {test, type TestContext} from 'node:test';
import {unzipSync, zipSync} from 'fflate';
import {presetCompanyTemplates, saveCompanyTemplate} from '../src/company-templates.ts';
import {upgradeCompanyWorkspace} from '../src/companies.ts';
import {type CompanyTemplate, type DocType} from '../src/domain.ts';
import {seed} from '../src/seed.fixture.ts';
import {createOrder, setOrderTemplate} from '../src/documents.ts';
import {authMiddleware} from './auth.ts';
import {buildCustomTemplateContext} from './templates/context.ts';
import {compileCustomHtml, customTemplateHtml, officePdf, renderCustomTemplate, runTemplateProgram} from './templates/engine.ts';
import {sanitizeCustomHtml, validCustomTemplate} from './templates/validation.ts';
import {buildRenderInput} from './render-input.ts';
import {cacheKey, pdfRoot, python, render, rendererFingerprint, runPdfRenderer} from './render-service.ts';
import {hash, quoteHash, store, Store, workspaceId} from './store.ts';
import {templateXlsxHash, templateXlsxMime} from './asset-store.ts';
import {importCompanyTemplate, prepareCompanyTemplateImport, templateImportMiddleware} from './templates/import-api.ts';
import {mockTranslationProxy} from '../tests/translation-budget/mock.ts';
import {sampleOrder} from './templates/preview-api.ts';
import {mapWorkbook, type WorkbookCell} from './templates/import-mapping.ts';
import {validateData} from './validation.ts';

const signal = () => new AbortController().signal;
const presets = presetCompanyTemplates();
const factory = (id: string) => presets.find(t => t.id === 'preset-factory-' + id)!;
const script = (code: string, args: string[]) => runTemplateProgram(python, ['-c', code, ...args], signal());
const extract = (file: string) => script(`
from pypdf import PdfReader
import sys
for page in PdfReader(sys.argv[1]).pages:
    print(page.extract_text())
`, [file]);

async function testDir(t: TestContext) {
  await mkdir(pdfRoot, {recursive: true});
  const dir = await mkdtemp(join(pdfRoot, 'factory-test-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  return dir;
}
async function testRender(t: TestContext, template: CompanyTemplate, view: DocType, dir: string, products = 1, seal = false) {
  const order = await sampleOrder(template);
  order.company.name = 'Example Factory Ltd.';
  Object.assign(order.doc!, {transport: 'Ocean freight', vehicle: 'Example Vessel V123', shipDate: '2026-02-12', marks: 'CRATES-EXAMPLE'});
  order.schemes[0].products = Array.from({length: products}, (_, i) => ({
    ...structuredClone(order.schemes[0].products[0]), name: 'Dynamic machine ' + (i + 1),
    quantity: '2', price: '12.50', params: [{id: 'p', name: 'Motor power', value: '5.5 kW'}],
  }));
  const sealAsset = seal ? 'data:image/png;base64,' + (await readFile('server/pdf/template-preview-product.png')).toString('base64') : '';
  const input = {...buildRenderInput(order, template.layout, undefined, view, undefined, true), seal: sealAsset};
  const file = join(dir, view + '.pdf');
  const result = await renderCustomTemplate(input, view, template, file, signal(), '1');
  assert.equal(result.pageCount, result.pages.length);
  assert.ok(result.pages.length > 0);
  assert.equal((await readFile(file)).subarray(0, 5).toString(), '%PDF-');
  for (const page of result.pages) {
    assert.equal((await readFile(join(dir, page.file))).subarray(1, 4).toString(), 'PNG');
    if (template.paper === 'landscape') assert.ok(page.width > page.height);
    else assert.ok(page.width < page.height);
  }
  const content = await extract(file);
  assert.match(content, /Dynamic\s+machine 1/);
  assert.doesNotMatch(content, /\{\{/);
  t.diagnostic(`${template.customTemplate?.builtinId ?? 'xlsx'} ${view}: ${result.pageCount} page(s), ${result.pages[0].width}×${result.pages[0].height} PNG`);
  return {content, input, pageCount: result.pageCount};
}

test('factory templates produce real A4 PDFs and PNGs, including shipping and bank rules', async t => {
  const dir = await testDir(t);
  const {content: grid} = await testRender(t, factory('grid'), 'commercial', dir, 1, true);
  assert.match(grid, /COMMERCIAL INVOICE/);
  assert.match(grid, /SHIPPER/);
  assert.match(grid, /CONSIGNEE/);
  assert.match(grid, /NOTIFY PARTY/);
  assert.match(grid, /EXAMPLE0/);
  assert.match(grid, /SAY US DOLLARS TWENTY FIVE ONLY/);
  const {content: packing} = await testRender(t, factory('grid'), 'packing', dir);
  assert.match(packing, /PACKING LIST/);
  assert.doesNotMatch(packing, /EXAMPLE0|UNIT PRICE|SAY US DOLLARS/);
  const {content: pi} = await testRender(t, factory('pi'), 'proforma', dir);
  assert.match(pi, /PROFORMA INVOICE/);
  assert.match(pi, /AUTHORIZED SIGNATURE/);
  assert.match(pi, /Example Bank/);
  const template = {...factory('spec'), paper: 'landscape'} as const;
  const {content: spec} = await testRender(t, template, 'quotation', dir);
  assert.match(spec, /QUOTATION/);
  assert.match(spec, /TECHNICAL SPECIFICATIONS/);
  assert.match(spec, /5\.5 kW/);
});

test('F3: invoice and packing totals stay under their corresponding detail columns', () => {
  const row = (number: number, values: string[]) => values.flatMap((value, col): WorkbookCell[] => value ? [
    {cell: String.fromCharCode(65 + col) + number, row: number, col: col + 1, text: value},
  ] : []);
  for (const [docType, headers, details, footer, expected] of [
    ['commercial', ['Product', 'Quantity', 'Unit Price', 'Amount'], ['Glass', '3', '5.00', '15.00'],
      ['Total', '3', '', '15.00'], {B3: '{{totals.quantitySummary}}', D3: '{{totals.total}}'}],
    ['commercial', ['Product', 'Quantity', 'Unit Price / USD', 'Amount / USD'], ['Glass', '3', '5.00', '15.00'],
      ['', '', '', 'Total: 15.00'], {C1: 'Unit Price / {{totals.currency}}', D1: 'Amount / {{totals.currency}}', D3: 'Total: {{totals.total}}'}],
    ['packing', ['Product', 'Quantity', 'Cartons', 'Net Weight', 'Gross Weight', 'CBM'], ['Glass', '20', '2', '4.5', '5.5', '.125'],
      ['Total', '20', '2', '4.5', '5.5', '.125'], {B3: '{{packing.quantity}}', C3: '{{packing.totalCartons}}',
        D3: '{{packing.totalNetWeight}}', E3: '{{packing.totalGrossWeight}}', F3: '{{packing.totalVolume}}'}],
  ] as const) {
    const cells = [...row(1, [...headers]), ...row(2, [...details]), ...row(3, [...footer])];
    const result = mapWorkbook({truncated: false, sheets: [{name: 'Original', cells, merges: []}]},
      [{sheet: 'Original', cell: 'B3', placeholder: 'totals.total'}], false, docType);
    if (footer[0]) assert.equal(result.edits.Original.cells.A3, 'Total');
    for (const [cell, value] of Object.entries(expected)) assert.equal(result.edits.Original.cells[cell], value);
    assert.deepEqual(result.edits.Original.removeRows, []);
  }
});

test('F4: both factory layouts print shipment details and related numbers, and grid PI stays on one A4 page', async t => {
  const dir = await testDir(t);
  for (const id of ['grid', 'pi']) {
    for (const view of ['commercial', 'packing'] as const) {
      const {content} = await testRender(t, factory(id), view, dir);
      for (const value of ['Ocean freight', 'Example Vessel V123', '2026-02-12', 'CRATES-EXAMPLE', 'SC-EXAMPLE',
        'PI-EXAMPLE', ...(view === 'packing' ? ['CI-EXAMPLE'] : [])]) assert.ok(content.replace(/\s+/g, ' ').includes(value), content);
      if (view === 'packing') assert.doesNotMatch(content, /UNIT PRICE/);
    }
  }
  for (const count of [2, 3, 4]) assert.equal((await testRender(t, factory('grid'), 'proforma', dir, count)).pageCount, 1);
});

test('F4: shipment layouts show the correct reference numbers and live logistics fields', async () => {
  for (const id of ['grid', 'pi']) {
    const template = factory(id);
    const order = await sampleOrder(template);
    const shipment = {transport: 'Ocean freight', vehicle: 'Example Vessel V123', shipDate: '2026-02-12', marks: 'CRATES-EXAMPLE'};
    Object.assign(order.doc!, shipment);
    for (const view of ['commercial', 'packing', 'proforma'] as const) {
      const html = customTemplateHtml(buildRenderInput(order, template.layout, undefined, view, undefined, true), view, template);
      if (view === 'proforma') {
        assert.doesNotMatch(html, /SC-EXAMPLE|CI-EXAMPLE|Example Vessel V123/);
        continue;
      }
      for (const value of Object.values(shipment)) assert.ok(html.includes(value), value);
      assert.ok(html.includes('SC-EXAMPLE'));
      assert.ok(html.includes('PI-EXAMPLE'));
      if (view === 'packing') assert.ok(html.includes('CI-EXAMPLE'));
      assert.doesNotMatch(html, view === 'commercial' ? /CI NO\./ : /UNIT PRICE/);
    }
  }
});

test('F6: all factory quotation layouts print unit totals, including quote-only items', async () => {
  for (const id of ['grid', 'pi', 'spec']) {
    const template = factory(id);
    const order = await sampleOrder(template);
    const product = order.schemes[0].products[0];
    Object.assign(product, {quantity: '2', unit: '箱'});
    order.schemes[0].products.push({...product, id: 'quote-only', quantity: '3', quoteOnly: true});
    const context = (view: DocType) => buildCustomTemplateContext(buildRenderInput(order, template.layout, undefined, view, undefined, true), view, template);
    assert.equal(context('quotation').totals.quantitySummary, '5 箱');
    assert.equal(context('commercial').totals.quantitySummary, '2 箱');
    order.schemes[0].products[1].unit = '件';
    const mixed = context('quotation');
    assert.equal(mixed.totals.quantitySummary, '2 箱 / 3 件');
    const {builtinHtml} = await import('./templates/builtins.ts');
    assert.match(compileCustomHtml(builtinHtml[('factory-' + id) as keyof typeof builtinHtml])(mixed), /合计[^<]*(?:<[^>]+>[^<]*){0,5}2 箱 \/ 3 件/);
  }
});

test('F8: workspace saves deduplicate a large legacy workbook in all 15 order snapshots', async t => {
  const db = new Store();
  t.after(() => db.close());
  t.mock.method(db, 'migrate', async () => {});
  const dir = await testDir(t);
  const source = join(dir, 'large.xlsx');
  await script('from openpyxl import Workbook\nimport sys\nWorkbook().save(sys.argv[1])', [source]);
  const bytes = Buffer.from(zipSync({...unzipSync(await readFile(source)), 'test-padding.bin': new Uint8Array(4_300_000)}, {level: 0}));
  const id = templateXlsxHash(bytes);
  const data = upgradeCompanyWorkspace({...seed(), quotes: []});
  const company = data.companies![0];
  const legacy = {...data.companyTemplates!.find(item => item.id === company.defaultTemplateId)!,
    customTemplate: {engine: 'xlsx', sourceKind: 'imported-xlsx', xlsxBase64: bytes.toString('base64')} as const};
  data.companyTemplates = [legacy];
  data.quotes = Array.from({length: 15}, () => {
    const order = createOrder(data.templates[0], data, company.id);
    setOrderTemplate(order, legacy);
    setOrderTemplate(order, legacy, 'quotation');
    return order;
  });
  assert.ok(bytes.toString('base64').length * data.quotes.length > 80 * 1024 * 1024);
  let inserts = 0, upgraded = 0, workspacePayload = '';
  const first = data.quotes[0];
  const {updated: _updated, previewRevision: _preview, ...oldContent} = first;
  const revisions = new Map([[first.id, {content_hash: hash(oldContent), quote: first}]]);
  const client = {
    async query(sql: string, args: unknown[]) {
      if (sql.startsWith('INSERT INTO assets')) {
        assert.deepEqual(args, [workspaceId, id, templateXlsxMime, bytes]);
        inserts++;
      } else if (sql.startsWith('SELECT revision,data')) return {rows: [{revision: 0, data: null}]};
      else if (sql.startsWith('SELECT content_hash FROM template_versions')) {
        const {status: _status, ...template} = data.templates.find(t => t.id === args[1] && t.version === args[2])!;
        return {rowCount: 1, rows: [{content_hash: hash(template)}]};
      } else if (sql.startsWith('SELECT data FROM template_versions')) return {rowCount: 1, rows: [{data: data.templates[0]}]};
      else if (sql.startsWith('INSERT INTO quote_revisions') || sql.startsWith('UPDATE quote_revisions')) {
        const [, orderId, , contentHash, quote] = args as [string, string, number, string, typeof first];
        if (sql.startsWith('UPDATE')) upgraded++;
        else if (revisions.has(orderId)) return {rows: []};
        revisions.set(orderId, {content_hash: contentHash, quote});
      }
      else if (sql.startsWith('SELECT content_hash FROM quote_revisions')) return {rows: [revisions.get(args[1] as string)]};
      else if (sql.startsWith('SELECT data FROM quote_revisions')) return {rows: [{data: revisions.get(args[1] as string)?.quote}]};
      else if (sql.startsWith('UPDATE workspace_state SET')) workspacePayload = JSON.stringify(args[2]);
      return {rows: []};
    },
  };
  t.mock.method(db, 'transaction', async (action: (c: typeof client) => Promise<unknown>) => action(client));
  const saved = await db.save(0, data);
  assert.equal(inserts, 1);
  assert.equal(upgraded, 1);
  assert.equal(revisions.size, 15);
  const normalized = saved.data.companyTemplates![0].customTemplate!;
  assert.deepEqual(normalized, {engine: 'xlsx', sourceKind: 'imported-xlsx', xlsxAssetId: id});
  assert.ok(validCustomTemplate(normalized));
  for (const [index, order] of saved.data.quotes.entries()) {
    assert.deepEqual(order.companyTemplate!.customTemplate, normalized);
    assert.deepEqual(order.doc!.templates!.quotation!.customTemplate, normalized);
    assert.equal(quoteHash(order), quoteHash(data.quotes[index]));
    assert.deepEqual(revisions.get(order.id)?.quote, order);
  }
  assert.doesNotMatch(workspacePayload, /xlsxBase64/);
  assert.ok(Buffer.byteLength(workspacePayload) < 1024 * 1024);
  t.diagnostic(`15 orders, ${bytes.length} workbook bytes stored once, ${Buffer.byteLength(workspacePayload)} workspace bytes`);
});

test('HTML templates escape order data, restrict images and reject active or external content', () => {
  const image = 'data:image/png;base64,YQ==';
  const html = '<p>{{seller.name}}</p>{{#if terms}}{{#each terms}}{{term.text}}{{/each}}{{else}}empty{{/if}}' +
    '{{#unless doc.isPacking}}{{{logoImg}}}{{/unless}}';
  const compile = compileCustomHtml(sanitizeCustomHtml(html));
  const output = compile({seller: {name: '<b>x</b>'}, terms: [{text: 'A & B'}], doc: {isPacking: false}, logoImg: image});
  assert.match(output, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(output, /A &amp; B/);
  assert.match(output, /<img /);
  assert.equal(compile({seller: {}, terms: [], doc: {isPacking: true}, logoImg: image}), '<p></p>empty');
  assert.equal(compileCustomHtml('{{seller.toString}}')({seller: {}}), '');
  assert.throws(() => compileCustomHtml('{{{seller.name}}}'));
  assert.throws(() => compileCustomHtml('{{#if x}}{{/unless}}'));
  for (const source of ['<script>1</script>', '<iframe src="data:text/html,x"></iframe>', '<object></object>', '<embed>',
    '<img src="https://example.invalid/a.png">', '<style>div{background:url(http://example.invalid/i)}</style>',
    '<style>@import "https://example.invalid/a.css";</style>', '<p OnClick ="javascript:foo()">x</p>',
    '<img src="//example.invalid/a.png">', '<img src="data:image/svg+xml;base64,AA==">', '<p title="javascript:foo()">x</p>',
    '<style>p{background:image-set("https://example.invalid/a.png" 1x)}</style>']) {
    assert.throws(() => sanitizeCustomHtml(source), Error, source);
  }
  assert.doesNotThrow(() => sanitizeCustomHtml(`<style>div{background:url(${image})}</style><img src="${image}">`));
  assert.equal(validCustomTemplate({engine: 'html', sourceKind: 'imported-pdf', html: 'x'.repeat(300 * 1024 + 1)}), false);
  assert.equal(validCustomTemplate({engine: 'xlsx', sourceKind: 'imported-xlsx', xlsxBase64: 'YWJj'}), false);
  assert.equal(validCustomTemplate({engine: 'html', sourceKind: {toString: null}, html: '<p>test</p>'}), false);
});

test('company templates and both order snapshot paths accept custom layouts', () => {
  let state = upgradeCompanyWorkspace({...seed(), quotes: []});
  const owner = state.companies![0].id;
  const template = {...factory('grid'), id: 'saved-grid', companyId: owner};
  state = saveCompanyTemplate(state, template);
  const order = createOrder(state.templates[0], state, owner, template.id);
  setOrderTemplate(order, state.companyTemplates!.find(t => t.id === template.id)!, 'packing');
  state.quotes = [order];
  assert.equal(validateData(state), state);
  order.doc!.templates!.packing!.customTemplate!.builtinId = 'unknown';
  assert.throws(() => validateData(state), {status: 400});
});

test('the PDF worker registers the selected custom document snapshot and its preview files', async t => {
  const order = await sampleOrder(factory('grid'));
  const custom = {...factory('pi'), id: 'chosen-pi', companyId: order.companyId!};
  setOrderTemplate(order, custom, 'proforma');
  const fingerprint = await rendererFingerprint(order, 'proforma');
  const key = cacheKey(order, fingerprint, undefined, 'proforma');
  const checkFiles: Store['register'] = async (actualKey, _order, manifest, files, role) => {
    assert.equal(actualKey, key);
    assert.equal(role, 'worker');
    assert.equal(manifest.rendererHash, fingerprint);
    assert.equal(manifest.rendererVersion, 'trade-kit-custom-1');
    assert.equal(manifest.view, 'proforma');
    assert.ok(manifest.downloadUrl.endsWith('/quote.pdf?download=1'));
    assert.equal(files['quote.pdf'].subarray(0, 5).toString(), '%PDF-');
    assert.equal(files['page-1.png'].subarray(1, 4).toString(), 'PNG');
    assert.ok(files['manifest.json']);
    return manifest;
  };
  const register = t.mock.method(store, 'register', checkFiles);
  const manifest = await render(order, key, fingerprint, {id: 'test-job', token: 'test-lease'}, signal(), undefined, 'proforma');
  t.after(() => rm(join(pdfRoot, manifest.id), {recursive: true, force: true}));
  assert.equal(register.mock.callCount(), 1);
});

test('Excel import clears old values and prints five product rows above merged terms and bank cells', async t => {
  const dir = await testDir(t);
  const source = join(dir, 'source.xlsx');
  await script(`
from openpyxl import Workbook
from openpyxl.styles import Border, Side, PatternFill, Font, Alignment
from openpyxl.drawing.image import Image
import sys
workbook = Workbook()
s = workbook.active
s.title = 'Original'
s.column_dimensions['A'].width = 23
s.column_dimensions['B'].width = 24
s.column_dimensions['C'].width = 15
s.column_dimensions['D'].width = 15
s['A1'] = 'PROFORMA INVOICE'
s['A2'], s['B2'] = 'Seller', 'Former Supplier Pvt Ltd'
s['A3'], s['B3'] = 'Buyer', 'Former Buyer Ltd'
s['A4'], s['B4'] = 'Invoice No.', 'PREVIOUS-0199'
s['A5'], s['B5'] = 'Date', '2022-09-15'
s['D2'] = 'Logo'
s.add_image(Image('server/pdf/template-preview-product.png'), 'D2')
s['E6'] = 'Seal'
for col, value in enumerate(['Product', 'Quantity', 'Unit Price', 'Amount'], 1):
    cell = s.cell(8, col, value)
    cell.fill = PatternFill('solid', fgColor='D9E1F2')
    cell.font = Font(bold=True)
for col, value in enumerate(['Former Gizmo', 25, 44, '=B9*C9'], 1):
    cell = s.cell(9, col, value)
    cell.border = Border(bottom=Side(style='thin'))
    cell.alignment = Alignment(vertical='top')
s['C9'].number_format = '0.00'
s.row_dimensions[9].height = 22
s['A11'], s['B11'] = 'Grand Total', '=SUM(D9:D9)'
s.merge_cells('B11:D11')
s['A12'], s['B12'] = 'Remarks', 'Previous payment terms'
s.merge_cells('B12:D12')
s['A13'], s['B13'] = 'Account Number', 'OLD-BANK-000000'
s.merge_cells('B13:D13')
s.print_area = 'A1:E13'
s.print_title_rows = '1:8'
workbook.save(sys.argv[1])
`, [source]);
  const request = {filename: 'fixture.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    docType: 'proforma', dataBase64: (await readFile(source)).toString('base64')};
  const converted = await importCompanyTemplate(request, signal());
  const template = converted.template;
  assert.equal(template.customTemplate?.engine, 'xlsx');
  assert.ok(converted.fieldMappings.some(mapping => mapping.placeholder === 'item.name' && mapping.originalText === 'Former Gizmo'));
  assert.ok(converted.fieldMappings.some(mapping => mapping.placeholder === 'bank.account'));
  assert.ok(template.customTemplate!.fieldMappings!.every(mapping => !mapping.originalText));
  assert.match(converted.previewPages[0].src, /^data:image\/png;base64,/);
  const blank = join(dir, 'blank.xlsx'), filled = join(dir, 'filled.xlsx');
  await writeFile(blank, Buffer.from(template.customTemplate!.xlsxBase64!, 'base64'));
  await script(`
from openpyxl import load_workbook
import sys
book = load_workbook(sys.argv[1])
s = book.active
assert s['A9'].value == '{{item.name}}'
assert s['B13'].value == '{{bank.account}}'
assert s['A8'].fill.fgColor.rgb.endswith('D9E1F2')
assert not any('Former' in str(c.value) or 'PREVIOUS' in str(c.value) or 'OLD-BANK' in str(c.value)
               for row in s.iter_rows() for c in row)
assert len(s._images) == 0
# Exercise a workbook author’s safe sum as well as the standard total placeholder in the earlier preview.
s['B11'] = '=SUM(D9:D9)'
book.save(sys.argv[1])
`, [blank]);
  template.customTemplate!.xlsxBase64 = (await readFile(blank)).toString('base64');
  const {content, input} = await testRender(t, template, 'proforma', dir, 5, true);
  for (let i = 1; i <= 5; i++) assert.match(content, new RegExp('Dynamic machine ' + i));
  assert.match(content, /125(?:\.00)?/);
  assert.match(content, /0000000000/);
  assert.doesNotMatch(content, /Former|PREVIOUS|OLD-BANK/);
  const context = buildCustomTemplateContext(input, 'proforma', template);
  await runTemplateProgram(python, [resolve('server/pdf/xlsx_template.py'), blank, filled], signal(), {context, orientation: 'portrait'});
  await script(`
from openpyxl import load_workbook
import sys
s = load_workbook(sys.argv[1]).active
assert s['B15'].value == '=SUM(D9:D13)', s['B15'].value
assert 'B16:D16' in s.merged_cells and 'B17:D17' in s.merged_cells
assert s['C13'].number_format == '#,##0.00'
assert s['C13'].alignment.vertical == 'top'
assert s['C13'].border.bottom.style == 'thin'
assert s.row_dimensions[13].height == 22
assert s.column_dimensions['B'].width == 24
assert 'A\u00241:\u0024E\u002417' in s.print_area, s.print_area
assert len(s._images) == 1
`, [filled]);
});

async function importedInvoiceFixture(t: TestContext) {
  const dir = await testDir(t);
  const source = join(dir, 'source.xlsx'), blank = join(dir, 'blank.xlsx');
  const image = 'server/pdf/template-preview-product.png';
  await script(`
from openpyxl import Workbook
from openpyxl.drawing.image import Image
import sys
b = Workbook()
s = b.active
s.append(['Commercial Invoice'])
s.append(['', '', '', '', ''])
s.append(['Product', 'Quantity', 'Unit Price (USD)', 'Amount (USD)'])
s.append(['Old Product', 2, 12, 24])
s.append(['Old Product 2', 3, 12, 36])
s.append(['Total', 5, None, 60])
s.append(['Remarks', 'Old remarks'])
s.merge_cells('B7:D7')
for col in 'ABCD':
    s.column_dimensions[col].width = 23
s['B4'].number_format = '0'
for address in ['C4', 'D4', 'D6']:
    s[address].number_format = '"USD" #,##0.00'
s.add_image(Image(sys.argv[2]), 'D2')
s.add_image(Image(sys.argv[2]), 'D8')
hidden = b.create_sheet('Source pictures')
hidden.sheet_state = 'hidden'
hidden.add_image(Image(sys.argv[2]), 'A1')
b.save(sys.argv[1])
`, [source, image]);
  const {template} = await prepareCompanyTemplateImport({filename: 'source.xlsx', mimeType: '', docType: 'commercial',
    dataBase64: (await readFile(source)).toString('base64')}, signal());
  await writeFile(blank, Buffer.from(template.customTemplate!.xlsxBase64!, 'base64'));
  const order = await sampleOrder(template);
  order.currency = 'EUR';
  Object.assign(order.schemes[0].products[0], {quantity: '2.5', price: '12.50', image: ''});
  order.doc!.docs!.commercial.terms = [{id: 'a', text: 'First complete remark'}, {id: 'blank', text: ' '},
    {id: 'b', text: 'Second complete remark'}];
  const input = buildRenderInput(order, template.layout, undefined, 'commercial', undefined, true);
  return {dir, blank, image, template, input};
}

test('F1/F2/F7: blank and filled Excel files contain no old pictures and preserve live values and remarks', async t => {
  const {dir, blank, image, template, input} = await importedInvoiceFixture(t);
  const filled = join(dir, 'filled.xlsx'), legacy = join(dir, 'legacy.xlsx'), legacyFilled = join(dir, 'legacy-filled.xlsx');
  const payload = {context: buildCustomTemplateContext(input, 'commercial', template), orientation: 'portrait'};
  const fill = (from: string, to: string) => runTemplateProgram(python, [resolve('server/pdf/xlsx_template.py'), from, to], signal(), payload);
  await fill(blank, filled);
  await script(`
from openpyxl import load_workbook
from openpyxl.drawing.image import Image
import sys
s = load_workbook(sys.argv[1])
s.active.add_image(Image(sys.argv[3]), 'D2')
s.active.add_image(Image(sys.argv[3]), 'D7')
s.save(sys.argv[2])
`, [blank, legacy, image]);
  await fill(legacy, legacyFilled);
  await script(`
from pathlib import Path
from zipfile import ZipFile
from openpyxl import load_workbook
import sys
original = Path(sys.argv[1]).read_bytes()
for file in sys.argv[2:]:
    with ZipFile(file) as archive:
        assert not any(name.startswith(('xl/drawings/', 'xl/media/')) for name in archive.namelist())
        assert all(original not in archive.read(name) for name in archive.namelist())
        assert not any(b'/drawing' in archive.read(name) or b'USD' in archive.read(name)
                       for name in archive.namelist() if name.endswith(('.rels', '.xml')) and '/worksheets/' in name)
    assert all(not sheet._images for sheet in load_workbook(file).worksheets)
blank = load_workbook(sys.argv[2]).active
assert blank['D2'].value == '{{logo}}' and blank['D7'].value == '{{seal}}'
for file in sys.argv[3:]:
    with ZipFile(file) as archive:
        assert b'USD' not in archive.read('xl/styles.xml')
s = load_workbook(sys.argv[3]).active
assert s['B4'].value == 2.5 and s['B4'].number_format != '0'
assert s['D4'].value == s['D5'].value == 31.25 and '"EUR"' in s['D4'].number_format
assert 'USD' not in s['D4'].number_format and 'USD' not in str(s['C3'].value)
assert s['B6'].value == '1. First complete remark\\n2. Second complete remark'
assert s['B6'].alignment.wrap_text and s['B6'].alignment.vertical == 'top' and s.row_dimensions[6].height > 15
`, [image, blank, filled, legacyFilled]);
});

test('F2/F7: the Excel PDF prints EUR values and both complete remarks', async t => {
  const {dir, template, input} = await importedInvoiceFixture(t);
  const pdf = join(dir, 'invoice.pdf');
  await renderCustomTemplate(input, 'commercial', template, pdf, signal(), '1');
  const content = await extract(pdf);
  for (const value of [/\b2\.5\b/, /\b31\.25\b/, /1\. First complete remark/, /2\. Second complete remark/]) assert.match(content, value);
  assert.doesNotMatch(content, /USD/);
});

test('Word, PDF and image imports build real visual previews in offline and simulated-model paths', async t => {
  const dir = await testDir(t);
  const docx = join(dir, 'source.docx'), pdf = join(dir, 'source.pdf');
  await script(`
from docx import Document
from reportlab.pdfgen.canvas import Canvas
import sys
doc = Document()
doc.add_heading('Former Exporter', 0)
doc.add_table(rows=2, cols=2).cell(1, 0).text = 'Former Product'
doc.save(sys.argv[1])
c = Canvas(sys.argv[2]); c.drawString(50, 700, 'Former Exporter'); c.save()
`, [docx, pdf]);
  for (const [file, type] of [[docx, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'], [pdf, 'application/pdf'],
    ['server/pdf/template-preview-product.png', 'image/png']]) {
    const data = {filename: basename(file), mimeType: type, dataBase64: (await readFile(file)).toString('base64'), docType: 'quotation'};
    if (type === 'application/pdf') {
      const offline = await importCompanyTemplate(data, signal());
      assert.equal(offline.template.customTemplate?.builtinId, 'factory-grid');
      assert.match(offline.warnings.join(), /已换用工厂模板/);
      assert.match(offline.previewPages[0].src, /^data:image\/png/);
    }
    const visual = await importCompanyTemplate(data, signal(), async (_prompt, parts) => {
      assert.ok(parts.some(part => 'inlineData' in part && part.inlineData.mimeType === 'image/png'));
      return '```html\n<style>th{background:#d9e1f2}tr{justify-content:start}</style><h1>{{doc.title}}</h1><table><tbody>{{#each items}}' +
        '<tr><td>{{@index}}</td><td>{{item.name}}</td><td>{{item.quantity}}</td><td>{{item.price}}</td><td>{{item.amount}}</td></tr>' +
        '{{/each}}</tbody></table><p>{{totals.total}}</p>\n```';
    });
    assert.ok(visual.template.customTemplate?.html, type + ' · ' + visual.warnings.join());
    assert.match(visual.previewPages[0].src, /^data:image\/png/);
    assert.ok(visual.fieldMappings.some(item => item.placeholder === 'item.name'));
    assert.match(visual.template.customTemplate!.html!, /\{\{item.index\}\}/);
  }
});

test('F5: visual import checks required placeholders by document type before printing', async () => {
  const data = {filename: 'fixture.png', mimeType: 'image/png',
    dataBase64: (await readFile('server/pdf/template-preview-product.png')).toString('base64')};
  const quantity = '<h1>{{doc.title}}</h1>{{#each items}}<p>{{item.name}} {{item.quantity}}</p>{{/each}}';
  for (const docType of ['quotation', 'proforma', 'commercial', 'packing']) {
    const result = await prepareCompanyTemplateImport({...data, docType}, signal(), async () => quantity);
    assert.equal(result.template.customTemplate?.html, docType === 'packing' ? quantity : undefined);
    if (docType !== 'packing') assert.match(result.warnings.join(), /已换用工厂模板/);
  }
  const packing = await prepareCompanyTemplateImport({...data, docType: 'packing'}, signal(), async () =>
    '```html\n<style>p{justify-content:start}</style>' +
    quantity.replace('{{item.quantity}}', '{{@index}} {{item.packing.cartons}}') + '\n```');
  assert.match(packing.template.customTemplate?.html ?? '', /justify-content:start.*\{\{item.index\}\} \{\{item.packing.cartons\}\}/);
});

test('F5: visual invoice import falls back when amounts are missing or invisible in the printed preview', async () => {
  const data = {filename: 'fixture.png', mimeType: 'image/png', docType: 'commercial',
    dataBase64: (await readFile('server/pdf/template-preview-product.png')).toString('base64')};
  const products = '<h1>{{doc.title}}</h1>{{#each items}}<p>{{item.name}} {{item.quantity}}</p>{{/each}}';
  for (const html of [products, '<style>.hide{display:none}</style>' +
    '<h1>{{doc.title}}</h1>{{#each items}}<p>{{item.name}} <span class="hide">{{item.price}} {{item.amount}}</span></p>{{/each}}' +
    '<p class="hide">{{totals.total}}</p>']) {
    const result = await importCompanyTemplate(data, signal(), async () => html);
    assert.equal(result.template.customTemplate?.builtinId, 'factory-grid');
    assert.match(result.warnings.join(), /已换用工厂模板/);
    assert.match(result.previewPages[0].src, /^data:image\/png/);
    assert.deepEqual(result.fieldMappings, []);
  }
});

test('POST template import enforces login, administrator access, same-origin JSON and input limits', async t => {
  const previous = process.env.QUOTE_OPEN_ACCESS;
  process.env.QUOTE_OPEN_ACCESS = '0';
  t.after(() => {if (previous === undefined) delete process.env.QUOTE_OPEN_ACCESS; else process.env.QUOTE_OPEN_ACCESS = previous;});
  t.mock.method(store, 'migrate', async () => {});
  let role: 'member' | 'admin' = 'member';
  t.mock.method(store.pool, 'query', async () => ({rows: [{id: 'example-user', role, name: 'Example'}]}));
  const auth = authMiddleware(), importTemplate = templateImportMiddleware();
  const server = createServer((req, res) => auth(req, res, () => importTemplate(req, res, () => {res.statusCode = 404; res.end();})));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(done => server.close(() => done())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/api/template-import`;
  const request = (value: unknown, headers: Record<string, string> = {}, authenticated = true) => fetch(url, {
    method: 'POST', body: JSON.stringify(value),
    headers: {'Content-Type': 'application/json', ...(authenticated ? {Cookie: 'trade_kit_session=' + 'a'.repeat(64)} : {}), ...headers},
  });
  assert.equal((await request({}, {}, false)).status, 401);
  assert.equal((await request({})).status, 403);
  role = 'admin';
  assert.equal((await request({}, {Origin: 'https://example.invalid'})).status, 403);
  assert.equal((await request({}, {'Content-Type': 'text/plain'})).status, 415);
  assert.equal((await request({})).status, 400);
  assert.equal((await request({filename: 'old.xls', mimeType: '', dataBase64: 'UEtTVA=='})).status, 415);
  assert.equal((await request({filename: 'old.pdf', mimeType: 'application/pdf', dataBase64: 'UEtTVA=='})).status, 400);
  assert.equal((await request({filename: 'big.pdf', mimeType: 'application/pdf', dataBase64: 'a'.repeat(20_000_004)})).status, 413);
});

test('Python uses UTF-8 for Chinese and Vietnamese even with legacy Windows defaults', async t => {
  const previous = {...process.env};
  t.after(() => { process.env = previous; });
  process.env.PYTHONUTF8 = '0';
  delete process.env.PYTHONIOENCODING;
  const text = '报价单 · Đơn hàng';
  const output = await runTemplateProgram(python, ['-c',
    'import os, sys, json; assert sys.flags.utf8_mode and os.environ["PYTHONUTF8"] == "1"; print(json.load(sys.stdin))'],
    signal(), text);
  assert.equal(output.trim(), text);
});

test('vision model retries unsupported thinking and explains a text-only fallback', async t => {
  const previous = {...process.env};
  t.after(() => { process.env = previous; });
  const dir = await mkdtemp(join(tmpdir(), 'vision-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  process.env.QUOTE_TRANSLATION_API_CONFIG = join(dir, 'config.json');
  process.env.QUOTE_TRANSLATION_API_KEY = 'test-only';
  delete process.env.QUOTE_CHAT_OPENAI_CONFIG;
  const attempts: unknown[] = [];
  await mockTranslationProxy(t, async (_url, options) => {
    const body = JSON.parse(options.body);
    attempts.push(body.enable_thinking);
    assert.equal(body.messages[1].content.at(-1).type, 'image_url');
    return attempts.length === 1 ? new Response('unknown enable_thinking', {status:400})
      : new Response('vision unavailable', {status:422});
  });
  const result = await prepareCompanyTemplateImport({filename:'preview.png', mimeType:'image/png', docType:'quotation',
    dataBase64:(await readFile('server/pdf/template-preview-product.png')).toString('base64')}, signal());
  assert.deepEqual(attempts, [false, undefined]);
  assert.equal(result.template.customTemplate?.builtinId, 'factory-grid');
  assert.match(result.warnings.join(), /当前翻译模型不支持看图识别版式.*支持视觉的模型.*Excel 模板/);
});

test('officePdf converts Excel workbooks inside deep ASCII and Unicode output directories', async t => {
  const root = await mkdtemp(join(tmpdir(), 'office-deep-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const deepAscii = join(root, 'nested-workspace-assets', '472d01e3-2f6c-4cd0-b442-e713f1674d17', 'render-job-long-segment-0123456789abcdef', 'custom-output');
  const unicodeDir = join(root, '外贸单证导出-Đơn-hàng', '报价单目录');
  for (const dir of [deepAscii, unicodeDir]) {
    await mkdir(dir, {recursive: true});
    const xlsx = join(dir, 'filled.xlsx');
    await script(`
from openpyxl import Workbook
import sys
book = Workbook()
sheet = book.active
sheet.column_dimensions['A'].width = 35
sheet.append(['Vela Office PDF Regression', '128.00'])
book.save(sys.argv[1])
`, [xlsx]);
    await officePdf(xlsx, dir, signal());
    const text = await extract(join(dir, 'filled.pdf'));
    assert.match(text, /Vela Office PDF Regression/);
    assert.match(text, /128/);
  }
});

const foodlineCleanHtml = `<!-- docType: proforma -->
<meta name="viewport" content="width=device-width, initial-scale=1">
<style type="text/css">
/* Foodline PI non-overlapping grid layout */
* { box-sizing: border-box; }
body { margin: 0; font-family: Arial, "Microsoft YaHei", sans-serif; color: #111; font-size: 9pt; line-height: 1.3; }
.sheet { border: 1px solid #000; }
.hdr { display: flex; align-items: center; gap: 12px; padding: 8px 10px; border-bottom: 1px solid #000; }
.hdr-logo { flex: 0 0 110px; }
.hdr-info { flex: 1; text-align: center; }
.hdr-info h2 { margin: 0 0 2px; font-size: 13pt; }
.hdr-info p { margin: 1px 0; font-size: 8.5pt; }
.title-row { text-align: center; padding: 6px; border-bottom: 1px solid #000; }
.title-row h1 { display: inline-block; margin: 0; font-size: 13pt; border-bottom: 2px solid #000; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
th, td { border: 1px solid #000; padding: 4px 6px; vertical-align: top; overflow-wrap: anywhere; }
.meta-table td { border-top: 0; }
.motto { text-align: center; font-style: italic; padding: 4px 8px; border-bottom: 1px solid #000; }
.green { color: #008040; font-weight: bold; }
.num { text-align: right; }
.discount-row { color: #d00; font-weight: bold; }
.term-section { padding: 6px 8px; border-top: 1px solid #000; }
.term-line { margin: 2px 0; }
.term-line.important { color: #d00; font-weight: bold; }
.bank-row { display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; padding: 6px 8px; border-top: 1px solid #000; }
.bank-info { flex: 1; }
.bank-seal { flex: 0 0 170px; text-align: right; }
</style>
<main class="sheet">
  <header class="hdr">
    <div class="hdr-logo">{{{logoImg}}}</div>
    <div class="hdr-info">
      <h2>{{seller.name}}</h2>
      <p>{{seller.address}}</p>
      <p>{{labels.contact}}: {{seller.contact}} &nbsp; {{labels.email}}: {{seller.email}} &nbsp; {{labels.mobile}}: {{seller.phone}}</p>
    </div>
  </header>
  <div class="title-row"><h1>{{doc.title}}</h1></div>
  <table class="meta-table">
    <colgroup><col style="width:16%"><col style="width:48%"><col style="width:12%"><col style="width:24%"></colgroup>
    <tr><td>{{labels.to}}:</td><td>{{buyer.name}}</td><td>{{labels.number}}:</td><td>{{doc.number}}</td></tr>
    <tr><td>{{labels.contact}}:</td><td>{{buyer.contact}}<br><span class="green">{{labels.phone}}:</span> {{buyer.phone}}<br><span class="green">{{labels.buyerEmail}}:</span> {{buyer.email}}</td><td>{{labels.date}}:</td><td>{{doc.date}}</td></tr>
    <tr><td>{{labels.incoterm}}:</td><td colspan="3">{{trade.incoterm}}</td></tr>
    <tr><td>{{labels.productionTime}}:</td><td colspan="3">{{trade.leadTime}}</td></tr>
  </table>
  {{#if doc.declaration}}<div class="motto">{{doc.declaration}}</div>{{/if}}
  <table>
    <colgroup><col style="width:8%"><col style="width:44%"><col style="width:16%"><col style="width:14%"><col style="width:18%"></colgroup>
    <thead><tr><th>{{labels.index}}</th><th>{{labels.name}}</th><th class="num">{{labels.price}}</th><th class="num">{{labels.quantity}}</th><th class="num">{{labels.amount}} ({{totals.currency}})</th></tr></thead>
    <tbody>{{#each items}}<tr><td>{{item.index}}</td><td>{{item.name}}</td><td class="num">{{item.price}}</td><td class="num">{{item.quantity}} {{item.unit}}</td><td class="num">{{item.amount}}</td></tr>{{/each}}</tbody>
    {{#if totals.discount}}<tr class="discount-row"><td colspan="4" class="num">{{labels.discount}}</td><td class="num">-{{totals.discount}}</td></tr>{{/if}}
    <tr><th colspan="4" class="num">{{labels.total}} ({{trade.incoterm}}{{#if trade.validUntil}}, {{labels.validUntil}} {{trade.validUntil}}{{/if}})</th><th class="num">{{totals.currency}} {{totals.total}}</th></tr>
  </table>
  <section class="term-section">
    <div><strong>{{labels.payment}}:</strong> {{trade.payment}}</div>
    {{#each terms}}<div class="term-line {{#if term.important}}important{{/if}}">{{term.text}}</div>{{/each}}
  </section>
  {{#if doc.showBank}}<section class="bank-row">
    <div class="bank-info">
      <div><strong>{{labels.bank}}:</strong></div>
      <div>{{labels.beneficiary}}: {{bank.beneficiary}}</div>
      <div>{{labels.bankName}}: {{bank.bankName}}</div>
      <div>{{labels.account}}: {{bank.account}}</div>
      {{#if bank.beneficiaryAddress}}<div>{{labels.beneficiaryAddress}}: {{bank.beneficiaryAddress}}</div>{{/if}}
      {{#if bank.bankAddress}}<div>{{labels.bankAddress}}: {{bank.bankAddress}}</div>{{/if}}
      <div>{{labels.swift}}: {{bank.swift}}</div>
      {{#if trade.paymentMethods}}<div><strong>{{labels.paymentMethods}}:</strong> {{trade.paymentMethods}}</div>{{/if}}
    </div>
    <div class="bank-seal">{{{sealImg}}}</div>
  </section>{{/if}}
</main>`;

test('PAUL-29: 1-step self-repair recovers from PII leak and renders 1-page Henan Foodline PI cleanly', async t => {
  const dir = await testDir(t);
  const data = {
    filename: 'enterprise-quote-sample.png',
    mimeType: 'image/png',
    docType: 'auto',
    dataBase64: (await readFile('server/pdf/template-preview-product.png')).toString('base64'),
  };
  const calls: string[] = [];
  const imported = await importCompanyTemplate(data, signal(), async (_prompt, parts) => {
    const joined = parts.filter((p): p is {text: string} => 'text' in p).map(p => p.text).join('\n');
    calls.push(joined);
    if (calls.length === 1) {
      // Attempt 1 leaks old PII (email + invoice number) -> must trigger 1-step self-repair with exact error reason
      return foodlineCleanHtml.replace('{{seller.email}}', 'evelyn.ding@foodlinecn.com').replace('{{doc.number}}', 'FL20261021EVE');
    }
    return foodlineCleanHtml;
  });

  assert.equal(calls.length, 2, 'expected exactly 1 self-repair attempt after PII leak');
  assert.match(calls[1], /邮箱|单号/, 'repair prompt must carry the exact validation rejection reason');
  assert.equal(imported.detectedDocType, 'proforma');
  assert.deepEqual(imported.template.customTemplate?.docTypes, ['proforma']);
  assert.ok(imported.template.customTemplate?.html, imported.warnings.join(' | '));
  assert.equal(imported.template.customTemplate?.builtinId, undefined);
  assert.equal(imported.previewPages.length, 1);
  assert.match(imported.previewPages[0].src, /^data:image\/png;base64,/);
  assert.ok(imported.fieldMappings.some(m => m.placeholder === 'bank.bankName' && m.label === '开户银行'));
  assert.ok(imported.fieldMappings.some(m => m.placeholder === 'totals.currency' && m.label === '币种'));
  assert.ok(imported.fieldMappings.some(m => m.placeholder === 'buyer.email' && m.label === '买方邮箱'));
  assert.ok(imported.fieldMappings.some(m => m.placeholder === 'bank.beneficiaryAddress' && m.label === '收款人地址'));

  // Full realistic Henan Foodline PI render via Chrome headless
  const template = imported.template;
  const order = await sampleOrder(template, {richPreview: true, docType: 'proforma'});
  order.company.name = 'Henan Foodline Machinery Co., Ltd.';
  order.company.address = 'Room 2702, South Tower, Block B, Jingsha Plaza, No. 8, South Jingguang Road, Erqi District, Zhengzhou, Henan';
  order.company.contact = 'Evelyn.Ding';
  order.company.email = 'evelyn.ding@foodlinecn.com';
  order.company.phone = '0086-13838598509';
  order.customer = 'Global Food Corp.';
  order.customerContact = 'John Smith';
  order.phone = '+1-555-0199';
  order.doc!.buyerEmail = 'john@globalfood.example';
  order.doc!.incoterm = 'CIF';
  order.doc!.leadTime = '20 working days for production, 45-60 working days for delivery to door';
  order.doc!.payment = '50% down payment; the remaining 50% balance is due prior to shipment.';
  order.doc!.paymentMethods = 'Bank transfer.';
  order.doc!.declaration = 'Buyer And Seller Agree On The Terms Below In Line With The Principle Of Honesty And Trust.';
  order.doc!.bank = {
    beneficiary: 'Henan FoodLine Machinery Co., Ltd.',
    bank: 'Bank of China Limited, Zhengzhou Zhongyuan Branch',
    account: '253398449268',
    bankAddress: 'No. 8 South Jingguang Road, Zhengzhou, China',
    beneficiaryAddress: 'Room 1001, Block A, Jingsha Plaza, No. 8, South Jingguang Road, Zhengzhou, China',
    swift: 'BKCHCNBJ530',
  };
  order.doc!.docs!.proforma.number = 'FL20261021EVE';
  order.doc!.docs!.proforma.validUntil = '2026-10-23';
  order.doc!.docs!.proforma.terms = [
    {id: 'ins', text: '! The company promises to purchase transportation insurance for customers.'},
  ];
  order.schemes[0].products = [{
    ...structuredClone(order.schemes[0].products[0]),
    name: 'Commercial Dough Mixer FL-500', quantity: '1', unit: 'Set', price: '8500.00',
  }];
  order.schemes[0].discount = '500.00';

  const sealImg = 'data:image/png;base64,' + (await readFile('server/pdf/template-preview-product.png')).toString('base64');
  const templateWithLogo = {...template, logo: sealImg};
  const input = {...buildRenderInput(order, template.layout, undefined, 'proforma', undefined, true), seal: sealImg};
  const pdfFile = join(dir, 'foodline-pi.pdf');
  const rendered = await renderCustomTemplate(input, 'proforma', templateWithLogo, pdfFile, signal(), '1');
  assert.equal(rendered.pageCount, 1, 'Henan Foodline PI must fit on 1 A4 page');
  const text = (await extract(pdfFile)).replace(/\s+/g, ' ');
  for (const expected of [
    'Henan Foodline Machinery Co., Ltd.',
    'FL20261021EVE',
    'john@globalfood.example',
    'Buyer And Seller Agree On The Terms Below',
    'Commercial Dough Mixer FL-500',
    '500.00',
    '8,000.00',
    'transportation insurance for customers',
    '253398449268',
    'Room 1001, Block A, Jingsha Plaza',
    'BKCHCNBJ530',
    'Bank transfer.',
  ]) {
    assert.ok(text.includes(expected), `missing expected Foodline PI text: ${expected}\nactual: ${text}`);
  }
});

test('PAUL-29: 1-step self-repair recovers when initial preview hides amounts from checkVisualPreview', async () => {
  const data = {
    filename: 'pi-hidden.png',
    mimeType: 'image/png',
    docType: 'proforma',
    dataBase64: (await readFile('server/pdf/template-preview-product.png')).toString('base64'),
  };
  let calls = 0;
  const imported = await importCompanyTemplate(data, signal(), async (_prompt, parts) => {
    calls++;
    if (calls === 1) {
      return '<style>.hide{display:none}</style><h1>{{doc.title}}</h1>{{#each items}}<p>{{item.name}} <span class="hide">{{item.price}} {{item.amount}}</span></p>{{/each}}<p class="hide">{{totals.total}}</p>';
    }
    const promptText = parts.filter((p): p is {text: string} => 'text' in p).map(p => p.text).join('\n');
    assert.match(promptText, /预览缺少商品资料/);
    return foodlineCleanHtml;
  });
  assert.equal(calls, 2);
  assert.ok(imported.template.customTemplate?.html);
  assert.equal(imported.template.customTemplate?.builtinId, undefined);
});

test('PAUL-29: repairPreview preserves explicit manual docType and refreshes static-text warnings', async () => {
  const data = {
    filename: 'manual-quote.png',
    mimeType: 'image/png',
    docType: 'quotation',
    dataBase64: (await readFile('server/pdf/template-preview-product.png')).toString('base64'),
  };
  let calls = 0;
  const imported = await importCompanyTemplate(data, signal(), async () => {
    calls++;
    if (calls === 1) {
      return '<style>.hide{display:none}</style><h1>{{doc.title}}</h1><p>Draft One Stale Boilerplate</p>{{#each items}}<p>{{item.name}} <span class="hide">{{item.price}} {{item.amount}}</span></p>{{/each}}<p class="hide">{{totals.total}}</p>';
    }
    return '<!-- docType: proforma --><h1>{{doc.title}}</h1><p>Repaired Boilerplate Motto</p>{{#each items}}<p>{{item.name}} {{item.price}} {{item.amount}}</p>{{/each}}<p>{{totals.total}}</p>';
  });
  assert.equal(calls, 2);
  assert.deepEqual(imported.template.customTemplate?.docTypes, ['quotation']);
  assert.equal(imported.detectedDocType, undefined);
  assert.ok(imported.template.customTemplate?.html);
  assert.equal(imported.template.customTemplate?.builtinId, undefined);
  const joinedWarnings = imported.warnings.join('\n');
  assert.match(joinedWarnings, /Repaired Boilerplate Motto/);
  assert.doesNotMatch(joinedWarnings, /Draft One Stale Boilerplate/);
});

test('PAUL-29 Batch 2: all 5 modern commercial layouts render real A4 PDFs across all 5 document types', async t => {
  const dir = await testDir(t);
  const cases: readonly [string, DocType, RegExp][] = [
    ['preset-modern-linear', 'quotation', /QUOTATION/],
    ['preset-modern-sidebar', 'proforma', /PROFORMA INVOICE/],
    ['preset-modern-bold-header', 'contract', /SALES CONTRACT|销售合同/],
    ['preset-modern-catalog', 'commercial', /COMMERCIAL INVOICE/],
    ['preset-modern-bordered', 'packing', /PACKING LIST/],
  ];
  for (const [presetId, view, expectedHeading] of cases) {
    const template = presets.find(item => item.id === presetId)!;
    assert.ok(template, `missing ${presetId}`);
    const order = await sampleOrder(template, {richPreview: true, docType: view});
    order.company.name = 'Modern Trade Co., Ltd.';
    order.company.whatsapp = '+86-138-0000-9999';
    order.doc!.buyerEmail = 'buyer@modern.example';
    order.doc!.prepayment = '30';
    order.doc!.inspectionDays = '7';
    order.doc!.place = 'Shanghai';
    order.doc!.latePolicy = 'Mutual consultation';
    order.doc!.law = 'PRC Law';
    order.doc!.forum = 'CIETAC';
    const input = {...buildRenderInput(order, template.layout, undefined, view, undefined, true)};
    const file = join(dir, `${presetId}-${view}.pdf`);
    const result = await renderCustomTemplate(input, view, template, file, signal(), '1');
    assert.ok(result.pageCount >= 1);
    assert.equal((await readFile(file)).subarray(0, 5).toString(), '%PDF-');
    const content = (await extract(file)).replace(/\s+/g, ' ');
    assert.match(content, expectedHeading, `${presetId} ${view} missing heading`);
    assert.doesNotMatch(content, /\{\{/, `${presetId} ${view} leaked mustache token`);
    assert.ok(content.includes('buyer@modern.example'), `${presetId} ${view} missing buyerEmail`);
    assert.ok(content.includes('+86-138-0000-9999'), `${presetId} ${view} missing whatsapp`);
  }
});

test('PAUL-29 Batch 3: ReportLab legacy formal PI renders 0-decimal JPY and 2-decimal GBP with English amount_in_words', async t => {
  const dir = await testDir(t);
  const data = upgradeCompanyWorkspace({...seed(), quotes: []});
  const company = data.companies![0];
  const formalPreset = presets.find(item => item.id === 'preset-formal')!;
  const formalTpl = {...structuredClone(formalPreset), id: 'tpl-formal-cur', companyId: company.id, bankId: company.banks![0].id};
  data.companyTemplates = [...(data.companyTemplates ?? []), formalTpl];

  for (const [currency, qty, price, expectedTotal, unexpectedDecimal, expectedWords] of [
    ['JPY', '2', '12500', '25,000', '25,000.00', 'SAY JAPANESE YEN TWENTY FIVE THOUSAND ONLY.'],
    ['GBP', '3', '100.5', '301.50', '', 'SAY BRITISH POUNDS THREE HUNDRED AND ONE AND CENTS FIFTY ONLY.'],
  ] as const) {
    const order = createOrder(data.templates[0], data, company.id, formalTpl.id);
    order.currency = currency;
    order.customer = 'London Tokyo Imports Ltd.';
    Object.assign(order.schemes[0].products[0], {name: 'Industrial Valve', model: 'IV-10', quantity: qty, unit: 'pcs', price});
    const input = buildRenderInput(order, 'formal', undefined, 'proforma', undefined, false);
    const pdfFile = join(dir, `pi-${currency}.pdf`);
    await runPdfRenderer(input, pdfFile, signal(), '1');
    const text = (await extract(pdfFile)).replace(/\s+/g, ' ');
    assert.ok(text.includes(expectedTotal), `${currency} PI missing ${expectedTotal}\n${text}`);
    if (unexpectedDecimal) assert.ok(!text.includes(unexpectedDecimal), `${currency} PI should not print ${unexpectedDecimal}`);
    assert.ok(text.includes(expectedWords), `${currency} PI missing ${expectedWords}\n${text}`);
  }
});

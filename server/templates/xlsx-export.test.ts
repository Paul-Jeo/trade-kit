import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {QUICK_CUSTOMER_CURRENCY_OPTIONS} from '../../src/chat/chat-right-panel-state.ts';
import {presetCompanyTemplates} from '../../src/company-templates.ts';
import {upgradeCompanyWorkspace} from '../../src/companies.ts';
import {create as createCustomer, pickIntoOrder} from '../../src/customers.ts';
import {createOrder} from '../../src/documents.ts';
import {addProductColumn, lineAmount, setProductField} from '../../src/domain.ts';
import {seed} from '../../src/seed.fixture.ts';
import {setTemplateShowBankOnQuotation} from '../../src/templates/thumbnails.ts';
import {authMiddleware} from '../auth.ts';
import {pdfMiddleware} from '../pdf-api.ts';
import {buildRenderInput} from '../render-input.ts';
import {runPdfRenderer} from '../render-service.ts';
import {store} from '../store.ts';
import {validateData} from '../validation.ts';
import {buildSafeXlsxPayload, generateOrderXlsx} from '../xlsx-export-api.ts';
import {runTemplateProgram, templatePython} from './engine.ts';

const signal = () => new AbortController().signal;

function makeOrder(currency = 'USD') {
  const data = upgradeCompanyWorkspace({...seed(), quotes: []});
  const company = data.companies![0];
  company.whatsapp = '+86-138-3859-8509';
  Object.assign(company.banks![0], {
    beneficiary: 'Henan Foodline Machinery Co., Ltd.',
    account: '253398449268',
    bank: 'Bank of China Limited',
    swift: 'BKCHCNBJ530',
    bankAddress: 'No. 8 South Jingguang Road, Zhengzhou',
    beneficiaryAddress: 'Room 1001, Block A, Jingsha Plaza',
  });
  const modern = presetCompanyTemplates().find(t => t.id === 'preset-modern-linear')!;
  const template = {
    ...structuredClone(modern),
    id: 'tpl-xlsx-test',
    companyId: company.id,
    accent: '#0F3D5E',
    customTemplate: {...modern.customTemplate!, showBankOnQuotation: true},
    themeConfig: {
      accent: '#0F3D5E',
      density: 'standard' as const,
      fontSize: 'standard' as const,
      showLogo: true,
      showSeal: true,
      showBank: true,
      showDeclaration: true,
      highlightWarningTerms: true,
    },
  };
  data.companyTemplates = [...(data.companyTemplates ?? []), template];
  const order = createOrder(data.templates[0], data, company.id, template.id);
  order.id = 'ord-xlsx-test';
  order.revision = 4;
  order.currency = currency;
  const buyer = createCustomer({
    name: 'Global Buyer Ltd.',
    address: '88 Market St, Sydney',
    contact: 'Alex',
    phone: '+61-400-111-222',
    registration: 'ABN-998877',
    email: 'alex@globalbuyer.example',
    note: 'INTERNAL-CUSTOMER-NOTE',
  });
  const picked = pickIntoOrder(order, buyer).order;
  picked.doc!.label = 'INTERNAL-COST-PRICE-SECRET-999';
  picked.doc!.declaration = 'Buyer and Seller confirm all specifications and prices.';
  const s = picked.schemes[0];
  s.discount = '500';
  s.freight = '300';
  s.fees = [
    {id: 'f1', name: '模具费', amount: '120'},
    {id: 'f2', name: '打样费', amount: '80'},
  ];
  const powerCol = addProductColumn(s, '功率', 'text');
  const secretCol = addProductColumn(s, 'costPrice', 'text');
  const p1 = s.products[0];
  Object.assign(p1, {
    name: 'Foodline Mixer',
    model: 'FL-800',
    spec: '380V / 50Hz',
    hsCode: '84381000',
    quantity: '2',
    unit: 'Set',
    price: '4250',
  });
  setProductField(p1, powerCol, '5.5 kW');
  setProductField(p1, secretCol, 'COST_MARGIN_SECRET_2100');
  p1.extras.find(e => e.columnKey === secretCol.key)!.showInPdf = false;
  Object.assign(p1.packing!, {packing: 'Wooden Case', perCarton: '1', length: '120', width: '80', height: '95', netPerCarton: '180', grossPerCarton: '210'});

  const p2 = structuredClone(p1);
  p2.id = 'prod-2';
  p2.name = '=HYPERLINK("http://evil.example","Click")';
  p2.model = 'FL-900';
  p2.quantity = '3';
  p2.price = '1500';
  s.products.push(p2);
  picked.doc!.docs!.quotation.terms.push({id: 'w1', text: '! Verify wooden crate seal upon arrival.'});
  return picked;
}

async function inspectWorkbook(buffer: Buffer) {
  const dir = await mkdtemp(join(tmpdir(), 'trade-kit-xlsx-inspect-'));
  try {
    const file = join(dir, 'out.xlsx');
    await writeFile(file, buffer);
    const out = await runTemplateProgram(templatePython, ['-c', `
import json, sys
from openpyxl import load_workbook
wb = load_workbook(sys.argv[1], data_only=False)
ws = wb.active
cells = {}
formats = {}
for row in ws.iter_rows():
    for c in row:
        if c.value is not None:
            cells[c.coordinate] = c.value
            formats[c.coordinate] = c.number_format
print(json.dumps({"title": ws.title, "cells": cells, "formats": formats, "creator": wb.properties.creator}, ensure_ascii=False))
`, file], signal());
    return JSON.parse(out) as {title: string; cells: Record<string, unknown>; formats: Record<string, string>; creator: string | null};
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}

test('native formula .xlsx export produces real =D*E and =SUM formulas, currency formats, and zero cost/formula leaks', async () => {
  const order = makeOrder('USD');
  const {buffer, filename} = await generateOrderXlsx(order, 'quotation', signal());
  assert.equal(buffer.subarray(0, 2).toString(), 'PK');
  assert.match(filename, /\.xlsx$/);

  const info = await inspectWorkbook(buffer);
  assert.ok(!info.creator || info.creator === 'openpyxl');
  const entries = Object.entries(info.cells);
  const values = entries.map(([, v]) => String(v));

  // Verify real line-item formulas (=ROUND(D{row}*E{row},2)) and =SUM(...) formulas for subtotal & grand total.
  const lineFormulas = entries.filter(([coord, v]) => coord.startsWith('F') && typeof v === 'string' && /^=ROUND\(D\d+\*E\d+,2\)$/.test(v));
  assert.equal(lineFormulas.length, 2, `expected 2 =ROUND(D*E,2) line formulas, got ${JSON.stringify(lineFormulas)}`);
  const sumFormulas = entries.filter(([coord, v]) => coord.startsWith('F') && typeof v === 'string' && /^=SUM\(F\d+:F\d+\)$/.test(v));
  assert.equal(sumFormulas.length, 2, `expected Subtotal & Grand Total =SUM formulas, got ${JSON.stringify(sumFormulas)}`);

  // Verify currency formatting on price & amount cells.
  const [firstFormulaCoord] = lineFormulas[0];
  assert.equal(info.formats[firstFormulaCoord], '"$"#,##0.00');

  // Verify itemized fees, freight, and negative discount cell.
  assert.ok(values.some(v => v.includes('模具费')));
  assert.ok(values.some(v => v.includes('打样费')));
  assert.ok(entries.some(([coord, v]) => coord.startsWith('F') && v === -500));

  // Verify formula injection neutralization on malicious product name.
  const evilCell = values.find(v => v.includes('HYPERLINK'));
  assert.ok(evilCell?.startsWith("'="), `expected leading quote neutralization, got ${evilCell}`);

  // Verify strict security redline: no costPrice, internal label, or customer notes.
  const joined = values.join('\n');
  assert.ok(!joined.includes('INTERNAL-COST-PRICE-SECRET-999'));
  assert.ok(!joined.includes('COST_MARGIN_SECRET_2100'));
  assert.ok(!joined.includes('INTERNAL-CUSTOMER-NOTE'));
  assert.ok(joined.includes('5.5 kW'));
  assert.ok(joined.includes('BKCHCNBJ530'));
  assert.ok(joined.includes('alex@globalbuyer.example'));
});

test('native formula .xlsx supports 0-decimal JPY/VND and Packing List =SUM totals', async () => {
  const jpyOrder = makeOrder('JPY');
  const {buffer: jpyBuf} = await generateOrderXlsx(jpyOrder, 'proforma', signal());
  const jpyInfo = await inspectWorkbook(jpyBuf);
  const lineFormula = Object.entries(jpyInfo.cells).find(([c, v]) => c.startsWith('F') && typeof v === 'string' && /^=ROUND\(D\d+\*E\d+,0\)$/.test(v));
  assert.ok(lineFormula, 'JPY line formula must round to 0 decimals');
  assert.equal(jpyInfo.formats[lineFormula[0]], '"¥"#,##0');

  const packingOrder = makeOrder('VND');
  const {buffer: packBuf} = await generateOrderXlsx(packingOrder, 'packing', signal());
  const packInfo = await inspectWorkbook(packBuf);
  const packSums = Object.entries(packInfo.cells).filter(([, v]) => typeof v === 'string' && v.startsWith('=SUM('));
  assert.equal(packSums.length, 5, 'packing list must sum qty, cartons, netWeight, grossWeight, volume');
  assert.ok(!Object.values(packInfo.cells).join('\n').includes('BKCHCNBJ530'));

  assert.throws(() => buildSafeXlsxPayload(jpyOrder, 'contract'), /销售合同请使用 PDF 导出/);
});

test('POST /api/orders/:id/export-xlsx enforces auth, CSRF, docType, revision check, and streams .xlsx', async t => {
  const prevOpen = process.env.QUOTE_OPEN_ACCESS;
  process.env.QUOTE_OPEN_ACCESS = '0';
  t.after(() => {
    if (prevOpen === undefined) delete process.env.QUOTE_OPEN_ACCESS;
    else process.env.QUOTE_OPEN_ACCESS = prevOpen;
  });

  const order = makeOrder('EUR');
  t.mock.method(store, 'migrate', async () => {});
  t.mock.method(store.pool, 'query', async () => ({rows: [{id: 'example-user', role: 'admin', name: 'Example'}]}));
  t.mock.method(store, 'quote', async (id: string) => {
    assert.equal(id, order.id);
    return {quote: order, revision: order.revision};
  });

  const auth = authMiddleware();
  const handler = pdfMiddleware();
  const server = createServer((req, res) => {
    auth(req, res, () => {
      handler(req, res, () => {
        res.statusCode = 404;
        res.end();
      });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const {port} = server.address() as {port: number};
  const base = `http://127.0.0.1:${port}`;
  const cookie = 'trade_kit_session=' + 'a'.repeat(64);

  // Unauthenticated blocked
  const unauth = await fetch(`${base}/api/orders/${order.id}/export-xlsx`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({docType: 'quotation', expectedRevision: 4}),
  });
  assert.equal(unauth.status, 401);

  const crossSite = await fetch(`${base}/api/orders/${order.id}/export-xlsx`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Cookie: cookie, Origin: 'http://attacker.example'},
    body: JSON.stringify({docType: 'quotation', expectedRevision: 4}),
  });
  assert.equal(crossSite.status, 403);

  const stale = await fetch(`${base}/api/orders/${order.id}/export-xlsx`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Cookie: cookie},
    body: JSON.stringify({docType: 'quotation', expectedRevision: 2}),
  });
  assert.equal(stale.status, 409);

  const badDoc = await fetch(`${base}/api/orders/${order.id}/export-xlsx`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Cookie: cookie},
    body: JSON.stringify({docType: 'contract', expectedRevision: 4}),
  });
  assert.equal(badDoc.status, 400);

  const ok = await fetch(`${base}/api/orders/${order.id}/export-xlsx`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Cookie: cookie},
    body: JSON.stringify({docType: 'proforma', expectedRevision: 4}),
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  const bytes = Buffer.from(await ok.arrayBuffer());
  assert.equal(bytes.subarray(0, 2).toString(), 'PK');
});

test('every QUICK_CUSTOMER_CURRENCY_OPTIONS code passes server customer validation', () => {
  const base = upgradeCompanyWorkspace({...seed(), quotes: []});
  assert.ok(QUICK_CUSTOMER_CURRENCY_OPTIONS.length > 0);
  for (const option of QUICK_CUSTOMER_CURRENCY_OPTIONS) {
    const customer = createCustomer({
      name: `Quick Customer ${option.code}`,
      address: '1 Trade Road',
      contact: 'Alex',
      phone: '+86-138-0000-0000',
      registration: '',
      email: 'alex@example.invalid',
      note: '',
      currency: option.code,
    });
    assert.doesNotThrow(
      () => validateData({...base, customers: [customer]}),
      `currency ${option.code} from QUICK_CUSTOMER_CURRENCY_OPTIONS must pass server validation`,
    );
  }
});

test('high-precision unit price ($0.045 x 10,000) preserves raw decimals, adaptive format, and ROUND formula parity in .xlsx', async () => {
  const order = makeOrder('USD');
  order.schemes[0].fees = [];
  order.schemes[0].freight = '';
  order.schemes[0].discount = '';
  order.schemes[0].products = [order.schemes[0].products[0]];
  const item = order.schemes[0].products[0];
  item.name = 'Precision Connector Pin';
  item.quantity = '10000';
  item.price = '0.045';

  // Also confirm unchecking showBankOnQuotation hides Quote bank but preserves PI bank in .xlsx.
  setTemplateShowBankOnQuotation(order.companyTemplate!, false);
  assert.equal(buildSafeXlsxPayload(order, 'quotation').doc.showBank, false);
  assert.equal(buildSafeXlsxPayload(order, 'proforma').doc.showBank, true);

  const {buffer} = await generateOrderXlsx(order, 'proforma', signal());
  const info = await inspectWorkbook(buffer);
  const formulaEntry = Object.entries(info.cells).find(([c, v]) => c.startsWith('F') && typeof v === 'string' && /^=ROUND\(D\d+\*E\d+,2\)$/.test(v));
  assert.ok(formulaEntry, `expected =ROUND(D*E,2) formula, got ${JSON.stringify(info.cells)}`);
  const rowNum = formulaEntry[0].slice(1);
  assert.equal(info.cells[`D${rowNum}`], 10000);
  assert.equal(info.cells[`E${rowNum}`], 0.045);
  assert.equal(info.formats[`E${rowNum}`], '"$"#,##0.000');
  assert.equal(info.formats[`F${rowNum}`], '"$"#,##0.00');
  assert.equal(lineAmount(item, 'USD')?.toFixed(2), '450.00');
  assert.equal(Math.round(Number(info.cells[`D${rowNum}`]) * Number(info.cells[`E${rowNum}`]) * 100) / 100, 450);
});

test('ReportLab legacy formal PI renders 0-decimal JPY and 2-decimal GBP with English amount_in_words', async () => {
  const data = upgradeCompanyWorkspace({...seed(), quotes: []});
  const company = data.companies![0];
  const formalPreset = presetCompanyTemplates().find(t => t.id === 'preset-formal')!;
  const formalTpl = {...structuredClone(formalPreset), id: 'tpl-formal-cur', companyId: company.id, bankId: company.banks![0].id};
  data.companyTemplates = [...(data.companyTemplates ?? []), formalTpl];

  const dir = await mkdtemp(join(tmpdir(), 'trade-kit-rl-currency-'));
  try {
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
      const text = (await runTemplateProgram(templatePython, ['-c', `
from pypdf import PdfReader
import sys
print(" ".join((p.extract_text() or "") for p in PdfReader(sys.argv[1]).pages))
`, pdfFile], signal())).replace(/\s+/g, ' ');
      assert.ok(text.includes(expectedTotal), `${currency} PI missing ${expectedTotal}\n${text}`);
      if (unexpectedDecimal) assert.ok(!text.includes(unexpectedDecimal), `${currency} PI should not print ${unexpectedDecimal}`);
      assert.ok(text.includes(expectedWords), `${currency} PI missing ${expectedWords}\n${text}`);
    }
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

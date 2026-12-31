import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {test} from 'node:test';
import {presetCompanyTemplates} from '../../src/company-templates.ts';
import {upgradeCompanyWorkspace} from '../../src/companies.ts';
import {create as createCustomer, pickIntoOrder} from '../../src/customers.ts';
import {createOrder, documentView} from '../../src/documents.ts';
import {addProductColumn, setProductField, type CompanyTemplate} from '../../src/domain.ts';
import {translationFields} from '../../src/localization.ts';
import {seed} from '../../src/seed.fixture.ts';
import {buildRenderInput} from '../render-input.ts';
import {validateData} from '../validation.ts';
import {buildCustomTemplateContext} from './context.ts';
import {compileCustomHtml, customTemplateHtml, runTemplateProgram, templatePython} from './engine.ts';
import {detectDocType, visualTemplate} from './import-api.ts';
import {templateMappingLabel} from './import-mapping.ts';
import {samplePreviewLogo} from './preview-api.ts';
import {normalizeCustomHtml, sanitizeCustomHtml, validCustomTemplate} from './validation.ts';

const factory = (id: string) => presetCompanyTemplates().find(t => t.id === 'preset-factory-' + id)!;

function makeOrder(customOverride: Partial<NonNullable<CompanyTemplate['customTemplate']>> = {}) {
  const data = upgradeCompanyWorkspace({...seed(), quotes: []});
  const company = data.companies![0];
  company.whatsapp = '+86-138-3859-8509';
  company.zalo = '0901234567';
  company.partner = 'Vietnam Local Partner Co.';
  company.partnerAddress = '123 Nguyen Hue, Ho Chi Minh City';
  Object.assign(company.banks![0], {
    beneficiary: 'Henan Foodline Machinery Co., Ltd.',
    account: '253398449268',
    bank: 'Bank of China Limited, Zhengzhou Zhongyuan Branch',
    swift: 'BKCHCNBJ530',
    bankAddress: 'No. 8 South Jingguang Road, Zhengzhou, China',
    beneficiaryAddress: 'Room 1001, Block A, Jingsha Plaza, Zhengzhou, China',
  });
  const base = factory('pi');
  const template: CompanyTemplate = {
    ...base,
    id: 'custom-parity',
    companyId: company.id,
    customTemplate: {
      ...base.customTemplate!,
      ...customOverride,
    },
  };
  data.companyTemplates = [...(data.companyTemplates ?? []), template];
  const order = createOrder(data.templates[0], data, company.id, template.id);
  const buyer = createCustomer({
    name: 'Global Buyer Ltd.',
    address: '88 Market St, Sydney',
    contact: 'Alex',
    phone: '+61-400-111-222',
    registration: 'ABN-998877',
    email: 'alex@globalbuyer.example',
    note: 'internal note',
  });
  const picked = pickIntoOrder(order, buyer).order;
  picked.doc!.declaration = 'Buyer And Seller Agree On The Terms Below In Line With The Principle Of Honesty And Trust.';
  picked.doc!.paymentMethods = 'Bank transfer.';
  picked.doc!.origin = '中国';
  const s = picked.schemes[0];
  s.discount = '500.00';
  s.hideTotal = true;
  s.fees = [
    {id: 'f1', name: '模具费', amount: '120.00'},
    {id: 'f2', name: '打样费', amount: '80.00'},
  ];
  const colColor = addProductColumn(s, '颜色', 'select', [{code: 'red', label: '中国红'}]);
  const colPower = addProductColumn(s, '功率', 'text');
  const colHidden = addProductColumn(s, '内部成本', 'text');
  const p = s.products[0];
  Object.assign(p, {name: 'Foodline Mixer', model: 'FL-800', spec: '380V / 50Hz', quantity: '2', unit: '台', price: '4250.00'});
  setProductField(p, colColor, 'red');
  setProductField(p, colPower, '5.5 kW');
  setProductField(p, colHidden, 'secret');
  p.extras.find(e => e.columnKey === colHidden.key)!.showInPdf = false;
  p.extras.push({id: 'w1', columnKey: 'wattPrice', label: '每瓦单价', type: 'text', value: '0.18'});
  Object.assign(p.packing!, {perCarton: '1', length: '120', width: '80', height: '95'});
  picked.doc!.docs!.proforma.terms.push({id: 'imp1', text: '! The company promises to purchase transportation insurance.'});
  return {data, order: picked, template};
}

test('buildCustomTemplateContext exposes all Yuri + Foodline enterprise fields and captions', () => {
  const {order, template} = makeOrder();
  const proformaInput = buildRenderInput(order, template.layout, undefined, 'proforma', undefined, true);
  const pi = buildCustomTemplateContext(proformaInput, 'proforma', template);

  assert.equal(pi.buyer.email, 'alex@globalbuyer.example');
  assert.equal(pi.buyer.phone, '+61-400-111-222');
  assert.equal(pi.buyer.registration, 'ABN-998877');
  assert.equal(pi.seller.whatsapp, '+86-138-3859-8509');
  assert.equal(pi.seller.zalo, '0901234567');
  assert.equal(pi.seller.partner, '');
  assert.equal(pi.doc.declaration, 'Buyer And Seller Agree On The Terms Below In Line With The Principle Of Honesty And Trust.');
  assert.equal(pi.doc.hideTotal, true);
  assert.equal(pi.doc.showBank, true);
  assert.equal(pi.trade.paymentMethods, 'Bank transfer.');
  assert.equal(pi.bank.beneficiaryAddress, 'Room 1001, Block A, Jingsha Plaza, Zhengzhou, China');
  assert.equal(pi.totals.discount, '500.00');
  assert.equal(pi.totals.fees, '200.00');
  assert.deepEqual(pi.totals.feeItems, [
    {name: '模具费', amount: '120.00'},
    {name: '打样费', amount: '80.00'},
  ]);
  assert.equal(pi.items[0].packing.size, '120×80×95');
  assert.equal(pi.items[0].packing.perCarton, '1');
  assert.equal(pi.items[0].wattPrice, '0.18');
  assert.ok(pi.items[0].extras.some(e => e.label === '颜色' && e.value === '中国红'));
  assert.ok(pi.items[0].extras.some(e => e.label === '功率' && e.value === '5.5 kW'));
  assert.ok(!pi.items[0].extras.some(e => e.label === '内部成本'));
  assert.equal(pi.items[0].extrasMap.wattPrice, '0.18');
  assert.ok(pi.terms.some(t => t.important && t.text.includes('transportation insurance')));
  assert.ok(pi.columns.length > 0 && pi.visibleColumns.name === true);
  assert.equal(pi.shipping.originStatement, '');
  for (const key of ['mobile', 'whatsapp', 'zalo', 'partner', 'paymentMethods', 'productionTime', 'beneficiaryAddress', 'buyerEmail', 'declaration']) {
    assert.ok(pi.labels[key], `missing caption label ${key}`);
  }

  // Commercial invoice exposes Certificate of Origin statement
  const ciInput = buildRenderInput(order, template.layout, undefined, 'commercial', undefined, true);
  const ci = buildCustomTemplateContext(ciInput, 'commercial', template);
  assert.match(ci.shipping.originStatement, /中国/);
  assert.match(ci.shipping.originStatement, /originate in China/);

  // Quotation strips bank by default, preserves seller.partner, and opts into bank ONLY when showBankOnQuotation=true
  const defaultQtView = documentView(order, 'quotation');
  assert.equal(defaultQtView.doc!.bank, undefined);
  const qtInput = buildRenderInput(order, template.layout, undefined, 'quotation', undefined, true);
  const qtDefault = buildCustomTemplateContext(qtInput, 'quotation', template);
  assert.equal(qtDefault.doc.showBank, false);
  assert.equal(qtDefault.seller.partner, 'Vietnam Local Partner Co.');
  assert.equal(qtDefault.seller.partnerAddress, '123 Nguyen Hue, Ho Chi Minh City');

  const bankOptIn = makeOrder({showBankOnQuotation: true});
  const optInQtView = documentView(bankOptIn.order, 'quotation');
  assert.ok(optInQtView.doc!.bank?.account);
  const optInQtCtx = buildCustomTemplateContext(
    buildRenderInput(bankOptIn.order, bankOptIn.template.layout, undefined, 'quotation', undefined, true),
    'quotation',
    bankOptIn.template,
  );
  assert.equal(optInQtCtx.doc.showBank, true);
  assert.equal(optInQtCtx.bank.beneficiaryAddress, 'Room 1001, Block A, Jingsha Plaza, Zhengzhou, China');
});

test('backwards-compatible validation and translationFields stay unchanged when optional enterprise fields are absent', () => {
  const data = upgradeCompanyWorkspace({...seed(), quotes: []});
  const order = createOrder(data.templates[0], data);
  const baseFields = translationFields(order, 'vi');
  assert.ok(!baseFields.some(f => f.id === 'doc/declaration' || f.id === 'doc/paymentMethods' || f.id === 'doc/bank/beneficiaryAddress'));

  // Legacy 5-key customerPick.fields passes validation
  order.doc!.customerPick = {
    customerId: 'legacy-cust',
    version: 1,
    fields: {name: 'Old Buyer', address: '', contact: '', phone: '', registration: ''},
  };
  assert.equal(validateData({...data, quotes: [order]}).quotes.length, 1);

  // Adding non-empty optional fields adds them to translationFields and validates cleanly
  order.doc!.buyerEmail = 'legacy@example.com';
  order.doc!.declaration = '诚信交易声明';
  order.doc!.paymentMethods = '银行转账';
  order.doc!.bank!.beneficiaryAddress = 'Zhengzhou, China';
  assert.equal(validateData({...data, quotes: [order]}).quotes.length, 1);
  const enrichedFields = translationFields(order, 'vi');
  assert.ok(enrichedFields.some(f => f.id === 'doc/declaration'));
  assert.ok(enrichedFields.some(f => f.id === 'doc/paymentMethods'));
  assert.ok(enrichedFields.some(f => f.id === 'doc/bank/beneficiaryAddress'));

  // CustomTemplate showBankOnQuotation & staticLabels validation
  assert.equal(validCustomTemplate({engine: 'html', sourceKind: 'builtin', builtinId: 'factory-pi', showBankOnQuotation: true, staticLabels: {motto: 'Honesty and Trust'}}), true);
  assert.equal(validCustomTemplate({engine: 'html', sourceKind: 'builtin', builtinId: 'factory-pi', showBankOnQuotation: 'yes'}), false);
  assert.equal(validCustomTemplate({engine: 'html', sourceKind: 'builtin', builtinId: 'factory-pi', staticLabels: {'bad key!': 'x'}}), false);
});

test('all 5 former sanitizer/validator traps are fixed while strict security and PII guards hold', () => {
  const foodlineDraft = `<!-- docType: proforma -->
<meta name="viewport" content="width=device-width, initial-scale=1">
<style type="text/css">
/* Header & grid styles */
.hdr::after { content: ""; }
.important { color: #d00; font-weight: bold; }
</style>
<div title="header" class="doc">
  {{{logoImg}}}
  <h1>{{doc.title}}</h1>
  <p>Buyer And Seller Agree On The Terms Below In Line With The Principle Of Honesty And Trust.</p>
  <table><tbody>{{#each items}}
    <tr><td>{{item.index}}</td><td>{{item.name}}</td><td>{{item.price}}</td><td>{{item.quantity}}</td><td>{{item.amount}}</td></tr>
  {{/each}}</tbody></table>
  <p>{{totals.total}}</p>
  <div class="terms">{{#each terms}}<div class="term-line {{#if term.important}}important{{/if}}">{{term.text}}</div>{{/each}}</div>
  <p>Payment methods: Bank transfer.</p>
</div>`;

  const parsed = visualTemplate(foodlineDraft, 'auto');
  assert.equal(parsed.docType, 'proforma');
  assert.equal(parsed.detectedDocType, 'proforma');
  assert.ok(parsed.staticTextWarnings.some(w => w.includes('Buyer And Seller Agree')));
  assert.ok(parsed.staticTextWarnings.some(w => w.includes('Payment methods: Bank transfer.')));

  // Compile and verify scoped class mustache works at runtime
  const rendered = compileCustomHtml(parsed.html)({
    doc: {title: 'PROFORMA INVOICE'},
    items: [{index: 1, name: 'Mixer', price: '100.00', quantity: '1', amount: '100.00'}],
    totals: {total: '100.00'},
    terms: [{text: 'Normal clause', important: false}, {text: 'Insurance clause', important: true}],
  });
  assert.match(rendered, /class="term-line "/);
  assert.match(rendered, /class="term-line important"/);

  // normalizeCustomHtml cleans CSS comments, <style type="text/css">, <meta name="viewport">
  assert.doesNotMatch(normalizeCustomHtml('<style type="text/css">/* note */p{color:red}</style>'), /\/\*|type=/);

  // STRICT SECURITY NEGATIVE TESTS: Mustache in non-class attributes or unsafe class syntax MUST be rejected
  for (const unsafe of [
    '<p style="color:{{accentColor}}">x</p>',
    '<img src="{{logoImg}}">',
    '<a href="{{doc.url}}">x</a>',
    '<div onclick="{{seller.name}}">x</div>',
    '<p title="javascript:alert(1)">x</p>',
    '<div class="{{{logoImg}}}">x</div>',
    '<div class="{{#if term.important}}a\\" onclick=\\"alert(1){{/if}}">x</div>',
  ]) {
    assert.throws(() => sanitizeCustomHtml(unsafe), Error, `expected sanitizeCustomHtml to reject: ${unsafe}`);
  }

  // STRICT PII / OLD-DATA LEAK NEGATIVE TESTS: real old-doc PII MUST still be rejected
  const baseBody = '<h1>{{doc.title}}</h1>{{#each items}}<p>{{item.name}} {{item.price}} {{item.amount}}</p>{{/each}}<p>{{totals.total}}</p>';
  for (const [label, leak] of [
    ['email', '<p>evelyn.ding@foodlinecn.com</p>'],
    ['bank account digits', '<p>253398449268</p>'],
    ['phone digits', '<p>0086-13838598509</p>'],
    ['date ISO', '<p>2026.10.21</p>'],
    ['date prose', '<p>valid until October 23th, 2026</p>'],
    ['invoice number', '<p>FL20261021EVE</p>'],
    ['SWIFT code', '<p>BKCHCNBJ530</p>'],
    ['currency amount', '<p>USD 8,000.00</p>'],
    ['dollar amount', '<p>$500.00</p>'],
    ['company suffix EN', '<p>Henan Foodline Machinery Co., Ltd.</p>'],
    ['company suffix ZH', '<p>河南富来机械有限公司</p>'],
    ['non-empty pseudo content', '<style>.x::after{content:"Old Corp"}</style>'],
  ] as const) {
    assert.throws(() => visualTemplate(baseBody + leak, 'proforma'), Error, `expected PII guard to reject ${label}`);
  }
});

test('customTemplateHtml prepends print-color-adjust and default image bounds CSS', () => {
  const {order, template} = makeOrder({
    sourceKind: 'imported-image',
    builtinId: undefined,
    html: '<style>.custom{color:#111}</style><div class="custom">{{{logoImg}}}<h1>{{doc.title}}</h1>{{#each items}}<p>{{item.name}} {{item.price}} {{item.amount}}</p>{{/each}}<p>{{totals.total}}</p></div>',
  });
  const html = customTemplateHtml(buildRenderInput(order, template.layout, undefined, 'proforma', undefined, true), 'proforma', template);
  assert.match(html, /print-color-adjust:exact/);
  assert.match(html, /\.logo\{max-width:180px;max-height:56px;object-fit:contain\}/);
  assert.match(html, /\.seal\{max-width:180px;max-height:80px;object-fit:contain\}/);
  assert.match(html, /\.product-image\{max-width:72px;max-height:72px;object-fit:contain\}/);
});

test('detectDocType and templateMappingLabel resolve enterprise PI documents and fields accurately', () => {
  assert.equal(detectDocType({html: '<!-- docType: proforma --><h1>{{doc.title}}</h1>'}), 'proforma');
  assert.equal(detectDocType({text: 'Henan Foodline PROFORMA INVOICE No. FL2026'}), 'proforma');
  assert.equal(detectDocType({text: 'COMMERCIAL INVOICE'}), 'commercial');
  assert.equal(detectDocType({text: 'PACKING LIST'}), 'packing');
  assert.equal(detectDocType({filename: 'customer-quotation.pdf'}), 'quotation');
  assert.equal(detectDocType({filename: 'PI-2026-sample.png'}), 'proforma');

  for (const [path, expected] of [
    ['bank.bankName', '开户银行'],
    ['bank.beneficiaryAddress', '收款人地址'],
    ['totals.currency', '币种'],
    ['totals.discount', '折扣'],
    ['buyer.email', '买方邮箱'],
    ['doc.declaration', '交易声明'],
    ['trade.paymentMethods', '付款渠道'],
    ['seller.whatsapp', '卖方 WhatsApp'],
    ['seller.zalo', '卖方 Zalo'],
  ] as const) {
    assert.equal(templateMappingLabel(path), expected, path);
    assert.notEqual(templateMappingLabel(path), '单据内容');
  }
});

test('inspect_upload.py normalize-image does not import openpyxl at top level', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'inspect-lazy-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const imgPath = join(dir, 'sample.png');
  const pngBytes = Buffer.from(samplePreviewLogo().replace(/^data:image\/png;base64,/, ''), 'base64');
  await writeFile(imgPath, pngBytes);
  const output = await runTemplateProgram(templatePython, ['-c', `
import importlib.util, json, sys
from pathlib import Path
sys.modules['openpyxl'] = None
sys.path.insert(0, sys.argv[1])
import inspect_upload
result = inspect_upload.normalize_image(Path(sys.argv[2]), Path(sys.argv[3]))
assert 'openpyxl' not in {k for k, v in sys.modules.items() if v is not None}
print(json.dumps(result))
`, resolve('server/pdf'), imgPath, dir], new AbortController().signal);
  const parsed = JSON.parse(output) as {images: string[]; orientation: string};
  assert.deepEqual(parsed.images, ['source-1.png']);
  assert.equal(parsed.orientation, 'landscape');
});

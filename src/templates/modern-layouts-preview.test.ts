import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  customTemplateFor,
  docTypes,
  modernTemplates,
  presetCompanyTemplates,
  type ModernTemplateId,
} from '../company-templates.ts';
import {upgradeCompanyWorkspace} from '../companies.ts';
import {create as createCustomer, pickIntoOrder} from '../customers.ts';
import {createOrder, documentView} from '../documents.ts';
import {
  addProductColumn,
  CURRENCY_CATALOG,
  CUSTOMER_CURRENCIES,
  currencyNames,
  currencySymbol,
  digits,
  isCustomerCurrency,
  money,
  setProductField,
  type CompanyTemplate,
} from '../domain.ts';
import {QUICK_CUSTOMER_CURRENCY_OPTIONS} from '../chat/chat-right-panel-state.ts';
import {fallbackXlsxFilename, parseContentDispositionFilename} from '../orders/export.ts';
import {seed} from '../seed.fixture.ts';
import {buildPublicOrderShare} from '../share-view.ts';
import {buildBrowserOrderPreviewInput, buildBrowserTemplatePreviewHtml, canRenderBrowserSandboxPreview} from '../template-browser-preview.ts';
import {amountInWords, buildCustomTemplateContext} from '../template-context.ts';
import {customTemplateHtml} from '../template-engine.ts';
import {customHtmlLimit, sanitizeCustomHtml, utf8ByteLength, validCustomTemplate, validThemeConfig} from '../template-validation.ts';
import {setTemplateShowBankOnQuotation, supportsTemplateThemeCustomizer} from './thumbnails.ts';

const modernIds = Object.keys(modernTemplates) as ModernTemplateId[];

function buildRichOrder(templateId: ModernTemplateId = 'modern-linear', currency = 'USD') {
  const data = upgradeCompanyWorkspace({...seed(), quotes: []});
  const company = data.companies![0];
  company.whatsapp = '+86-138-3859-8509';
  company.zalo = '0901234567';
  Object.assign(company.banks![0], {
    beneficiary: 'Henan Foodline Machinery Co., Ltd.',
    account: '253398449268',
    bank: 'Bank of China Limited',
    swift: 'BKCHCNBJ530',
    bankAddress: 'No. 8 South Jingguang Road, Zhengzhou',
    beneficiaryAddress: 'Room 1001, Block A, Jingsha Plaza',
  });
  const preset = presetCompanyTemplates().find(t => t.id === `preset-${templateId}`)!;
  const template: CompanyTemplate = {
    ...structuredClone(preset),
    id: `tpl-${templateId}`,
    companyId: company.id,
    accent: '#0F3D5E',
    customTemplate: {
      ...preset.customTemplate!,
      showBankOnQuotation: true,
    },
    themeConfig: {
      accent: '#0F3D5E',
      density: 'standard',
      fontSize: 'standard',
      showLogo: true,
      showSeal: true,
      showBank: true,
      showDeclaration: true,
      highlightWarningTerms: true,
    },
  };
  data.companyTemplates = [...(data.companyTemplates ?? []), template];
  const order = createOrder(data.templates[0], data, company.id, template.id);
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
  picked.doc!.label = 'INTERNAL-COST-PRICE-3200';
  picked.doc!.declaration = 'Buyer And Seller Agree On The Terms Below In Line With Honesty.';
  picked.doc!.paymentMethods = 'T/T Bank Transfer.';
  picked.doc!.origin = '中国';
  picked.doc!.place = '郑州';
  picked.doc!.prepayment = '30';
  picked.doc!.inspectionDays = '7';
  picked.doc!.latePolicy = '双方友好协商解决';
  picked.doc!.law = '中华人民共和国法律';
  picked.doc!.forum = '中国国际经济贸易仲裁委员会';
  const s = picked.schemes[0];
  s.discount = '500';
  s.fees = [
    {id: 'f1', name: '模具费', amount: '120'},
    {id: 'f2', name: '木箱包装费', amount: '80'},
  ];
  const powerCol = addProductColumn(s, '功率', 'text');
  const hiddenCol = addProductColumn(s, '内部底价', 'text');
  const p = s.products[0];
  Object.assign(p, {
    name: 'Foodline Mixer',
    model: 'FL-800',
    spec: '380V / 50Hz',
    hsCode: '84381000',
    quantity: '2',
    unit: '台',
    price: '4250',
  });
  setProductField(p, powerCol, '5.5 kW');
  setProductField(p, hiddenCol, 'SECRET_COST_1999');
  p.extras.find(e => e.columnKey === hiddenCol.key)!.showInPdf = false;
  p.params = [{id: 'p1', name: 'Capacity', value: '800 L'}];
  Object.assign(p.packing!, {perCarton: '1', length: '120', width: '80', height: '95', netPerCarton: '180', grossPerCarton: '210'});
  for (const dt of docTypes) {
    picked.doc!.docs![dt].terms.push({id: `imp-${dt}`, text: '! Transit insurance is covered by seller.'});
  }
  return {order: picked, template};
}

test('all 5 modern layouts render cleanly across all 5 document types with Batch 1 Yuri & Foodline fields', () => {
  const presets = presetCompanyTemplates();
  assert.equal(presets[0].id, 'preset-formal');
  assert.equal(presets[1].id, 'preset-dongming');
  for (const id of modernIds) {
    const preset = presets.find(t => t.id === `preset-${id}`);
    assert.ok(preset, `missing preset-${id}`);
    assert.equal(validCustomTemplate(preset.customTemplate), true);
    assert.equal(validThemeConfig(preset.themeConfig), true);
  }

  for (const id of modernIds) {
    const {order, template} = buildRichOrder(id);
    for (const view of docTypes) {
      assert.ok(customTemplateFor(template, view), `${id} must cover ${view}`);
      assert.equal(canRenderBrowserSandboxPreview(template, view), true);
      const input = buildBrowserOrderPreviewInput(order, view, view === 'contract' ? 'en' : 'zh');
      const html = customTemplateHtml(input, view, template);

      assert.match(html, /Content-Security-Policy/);
      assert.doesNotMatch(html, /\{\{/);
      assert.doesNotMatch(html, /SECRET_COST_1999/);
      assert.doesNotMatch(html, /INTERNAL-COST-PRICE-3200/);
      assert.ok(html.includes('alex@globalbuyer.example'), `${id}/${view} missing buyerEmail`);
      assert.ok(html.includes('+86-138-3859-8509'), `${id}/${view} missing seller whatsapp`);
      assert.ok(html.includes('Buyer And Seller Agree On The Terms Below In Line With Honesty.'), `${id}/${view} missing declaration`);
      assert.ok(html.includes('class="important"'), `${id}/${view} missing red warning term class`);

      if (view === 'contract') {
        assert.ok(html.includes('30%'), `${id}/contract missing prepayment`);
        assert.ok(html.includes('70%'), `${id}/contract missing balance`);
        assert.ok(html.includes('1. Products, Quantity and Price'), `${id}/contract missing contract clauses`);
      } else if (view === 'packing') {
        assert.ok(html.includes('120×80×95'), `${id}/packing missing carton size`);
        assert.ok(!html.includes('BKCHCNBJ530'), `${id}/packing must not render bank`);
      } else {
        assert.ok(html.includes('5.5 kW'), `${id}/${view} missing p.extras dynamic param`);
        assert.ok(html.includes('模具费'), `${id}/${view} missing itemized fee`);
        assert.ok(html.includes('500.00'), `${id}/${view} missing discount`);
        assert.ok(html.includes('BKCHCNBJ530'), `${id}/${view} missing bank SWIFT`);
        assert.ok(html.includes('Room 1001, Block A, Jingsha Plaza'), `${id}/${view} missing beneficiaryAddress`);
      }
    }
  }
});

test('themeConfig customizer controls apply to both 5 modern layouts and scanned custom HTML templates', () => {
  const {order, template} = buildRichOrder('modern-bold-header');
  const toggled: CompanyTemplate = {
    ...structuredClone(template),
    themeConfig: {
      accent: '#166534',
      density: 'compact',
      fontSize: 'large',
      showLogo: false,
      showSeal: false,
      showBank: false,
      showDeclaration: false,
      highlightWarningTerms: false,
    },
  };
  const input = {
    ...buildBrowserOrderPreviewInput(order, 'proforma', 'zh'),
    seal: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  };
  toggled.logo = input.seal;

  const modernHtml = customTemplateHtml(input, 'proforma', toggled);
  assert.ok(modernHtml.includes('--accent:#166534'));
  assert.ok(modernHtml.includes('--pad-y:3.5px'));
  assert.ok(modernHtml.includes('font-size:11pt'));
  assert.ok(!modernHtml.includes('class="logo"'));
  assert.ok(!modernHtml.includes('class="seal"'));
  assert.ok(!modernHtml.includes('BKCHCNBJ530'));
  assert.ok(!modernHtml.includes('Buyer And Seller Agree'));
  assert.ok(!modernHtml.includes('<strong class="important">Transit insurance'));

  // Imported custom HTML template also honors themeConfig toggles & density/accent CSS.
  const scanned: CompanyTemplate = {
    ...structuredClone(toggled),
    customTemplate: {
      engine: 'html',
      sourceKind: 'imported-image',
      docTypes: ['proforma'],
      html: '<main><h1>{{doc.title}}</h1>{{{logoImg}}}{{{sealImg}}}{{#if doc.declaration}}<p>{{doc.declaration}}</p>{{/if}}{{#if doc.showBank}}<p>{{bank.swift}}</p>{{/if}}</main>',
    },
  };
  const scannedHtml = customTemplateHtml(input, 'proforma', scanned);
  assert.ok(scannedHtml.includes('--accent:#166534'));
  assert.ok(scannedHtml.includes('h1{color:#166534 !important}'));
  assert.ok(scannedHtml.includes('padding:3px 5px !important'));
  assert.ok(!scannedHtml.includes('class="logo"'));
  assert.ok(!scannedHtml.includes('class="seal"'));
  assert.ok(!scannedHtml.includes('BKCHCNBJ530'));
  assert.ok(!scannedHtml.includes('Buyer And Seller Agree'));

  // 0ms browser preview executes synchronously and injects CSP.
  const previewHtml = buildBrowserTemplatePreviewHtml(template, 'quotation', 'en');
  assert.match(previewHtml, /Content-Security-Policy/);
  assert.match(previewHtml, /Industrial Food Mixer/);
  assert.doesNotMatch(previewHtml, /<script/i);
});

test('isomorphic validation uses TextEncoder byte length accurately and validates themeConfig', () => {
  const cjk = '<div>' + '中'.repeat(100) + '</div>';
  assert.equal(utf8ByteLength(cjk), 5 + 300 + 6);
  assert.equal(sanitizeCustomHtml(cjk), cjk);
  const oversized = '<div>' + '中'.repeat(Math.ceil(customHtmlLimit / 3) + 10) + '</div>';
  assert.throws(() => sanitizeCustomHtml(oversized));

  assert.equal(validThemeConfig({accent: '#2563eb', density: 'compact', fontSize: 'large', showLogo: false}), true);
  assert.equal(validThemeConfig({accent: 'not-a-hex'}), false);
  assert.equal(validThemeConfig({density: 'ultra'}), false);
  assert.equal(validThemeConfig({showLogo: 'yes'}), false);
  assert.equal(validThemeConfig({unknownFlag: true}), false);
});

test('13 foreign-trade currencies format properly with 0 decimals for JPY & VND and full words support', () => {
  const required = ['USD', 'EUR', 'GBP', 'CNY', 'JPY', 'VND', 'AED', 'SAR', 'BRL', 'MXN', 'AUD', 'CAD', 'THB'];
  assert.ok(CURRENCY_CATALOG.length >= 13);
  for (const code of required) {
    assert.ok(Object.hasOwn(currencyNames, code), `missing currency ${code}`);
    assert.ok(currencySymbol(code).length > 0, `missing symbol for ${code}`);
  }
  assert.equal(digits('JPY'), 0);
  assert.equal(digits('VND'), 0);
  assert.equal(digits('USD'), 2);
  assert.equal(digits('EUR'), 2);
  assert.equal(digits('AED'), 2);

  assert.equal(money('12500.6', 'JPY'), '12,501');
  assert.equal(money('2500000', 'VND'), '2,500,000');
  assert.equal(money('1250.5', 'EUR'), '1,250.50');
  assert.equal(money('999.9', 'GBP'), '999.90');

  assert.match(amountInWords('12,501', 'JPY'), /^SAY JAPANESE YEN TWELVE THOUSAND FIVE HUNDRED AND ONE ONLY\.$/);
  assert.match(amountInWords('1,250.50', 'AED'), /^SAY UAE DIRHAMS ONE THOUSAND TWO HUNDRED AND FIFTY AND CENTS FIFTY ONLY\.$/);
  assert.match(amountInWords('800.00', 'THB'), /^SAY THAI BAHT EIGHT HUNDRED ONLY\.$/);
  assert.match(amountInWords('450.25', 'SAR'), /^SAY SAUDI RIYALS FOUR HUNDRED AND FIFTY AND CENTS TWENTY FIVE ONLY\.$/);

  const {order, template} = buildRichOrder('modern-linear', 'JPY');
  const ctx = buildCustomTemplateContext(buildBrowserOrderPreviewInput(order, 'quotation', 'en'), 'quotation', template);
  assert.equal(ctx.currencyDigits, 0);
  assert.equal(ctx.totals.total, '8,200');
  assert.match(ctx.totals.amountInWords, /JAPANESE YEN/);
});

test('public share syncs modern layout & themeConfig while strictly redacting internal secrets', () => {
  const {order} = buildRichOrder('modern-sidebar', 'EUR');
  const share = buildPublicOrderShare(order, 'quotation');
  assert.equal(share.currency, 'EUR');
  assert.equal(share.currencySymbol, '€');
  assert.equal(share.theme?.layout, 'sidebar');
  assert.equal(share.theme?.accent, '#0F3D5E');
  assert.equal(share.theme?.showBank, true);
  assert.equal(share.theme?.showDeclaration, true);
  assert.equal(share.theme?.highlightWarningTerms, true);
  assert.equal(share.declaration, 'Buyer And Seller Agree On The Terms Below In Line With Honesty.');
  assert.equal(share.bank?.swift, 'BKCHCNBJ530');
  assert.equal(share.termImportant?.some(Boolean), true);

  const serialized = JSON.stringify(share);
  assert.ok(!serialized.includes('INTERNAL-COST-PRICE-3200'));
  assert.ok(!serialized.includes('INTERNAL-CUSTOMER-NOTE'));
  assert.ok(!serialized.includes('SECRET_COST_1999'));

  // Toggling showBank & showDeclaration off suppresses them in public share too.
  order.companyTemplate!.themeConfig = {
    ...order.companyTemplate!.themeConfig,
    showBank: false,
    showDeclaration: false,
    highlightWarningTerms: false,
  };
  const redacted = buildPublicOrderShare(order, 'quotation');
  assert.equal(redacted.bank, undefined);
  assert.equal(redacted.declaration, undefined);
  assert.equal(redacted.termImportant, undefined);
  assert.equal(documentView(order, 'quotation').doc?.declaration, 'Buyer And Seller Agree On The Terms Below In Line With Honesty.');
});

test('public share termImportant stays aligned when empty exclamation-only terms are filtered out', () => {
  const {order} = buildRichOrder('modern-linear', 'USD');
  order.doc!.docs!.quotation.terms = [
    {id: 't1', text: '!  '},
    {id: 't2', text: 'Normal term'},
    {id: 't3', text: '!Red term'},
  ];
  const share = buildPublicOrderShare(order, 'quotation');
  assert.deepEqual(share.terms, ['Normal term', 'Red term']);
  assert.deepEqual(share.termImportant, [false, true]);
});

test('theme customizer is hidden on legacy ReportLab and xlsx templates, and quick customer currencies match CUSTOMER_CURRENCIES', () => {
  const presets = presetCompanyTemplates();
  const formal = presets.find(t => t.id === 'preset-formal')!;
  const dongming = presets.find(t => t.id === 'preset-dongming')!;
  const modern = presets.find(t => t.id === 'preset-modern-linear')!;
  const factoryGrid = presets.find(t => t.id === 'preset-factory-grid')!;
  const xlsxTemplate: CompanyTemplate = {
    ...structuredClone(formal),
    id: 'tpl-xlsx-check',
    customTemplate: {engine: 'xlsx', sourceKind: 'imported-xlsx', xlsxAssetId: 'a'.repeat(64)},
  };
  assert.equal(supportsTemplateThemeCustomizer(formal), false);
  assert.equal(supportsTemplateThemeCustomizer(dongming), false);
  assert.equal(supportsTemplateThemeCustomizer(xlsxTemplate), false);
  assert.equal(supportsTemplateThemeCustomizer(modern), true);
  assert.equal(supportsTemplateThemeCustomizer(factoryGrid), true);

  assert.deepEqual(
    QUICK_CUSTOMER_CURRENCY_OPTIONS.map(o => o.code),
    [...CUSTOMER_CURRENCIES],
  );
  assert.equal(CUSTOMER_CURRENCIES.length, 13);
  for (const option of QUICK_CUSTOMER_CURRENCY_OPTIONS) {
    assert.equal(isCustomerCurrency(option.code), true);
  }
  assert.equal(isCustomerCurrency('GBP'), true);
  assert.equal(isCustomerCurrency('KWD'), false);
});

test('toggling showBankOnQuotation on and off never hides PI or CI bank details', () => {
  const {order} = buildRichOrder('modern-linear', 'USD');
  const template = order.companyTemplate!;

  // Checked: Quote, PI, and CI all show bank details.
  setTemplateShowBankOnQuotation(template, true);
  for (const view of ['quotation', 'proforma', 'commercial'] as const) {
    const ctx = buildCustomTemplateContext(buildBrowserOrderPreviewInput(order, view, 'en'), view, template);
    assert.equal(ctx.doc.showBank, true, `checked should show bank on ${view}`);
    assert.equal(buildPublicOrderShare(order, view).bank?.swift, 'BKCHCNBJ530', `checked share should show bank on ${view}`);
  }

  // Unchecked: Quote hides bank details while PI and CI still show bank details by default.
  setTemplateShowBankOnQuotation(template, false);
  assert.equal(template.themeConfig?.showBank, undefined);
  assert.equal(template.customTemplate?.showBankOnQuotation, undefined);

  const quoteCtx = buildCustomTemplateContext(buildBrowserOrderPreviewInput(order, 'quotation', 'en'), 'quotation', template);
  assert.equal(quoteCtx.doc.showBank, false);
  assert.equal(buildPublicOrderShare(order, 'quotation').bank, undefined);

  for (const view of ['proforma', 'commercial'] as const) {
    const ctx = buildCustomTemplateContext(buildBrowserOrderPreviewInput(order, view, 'en'), view, template);
    assert.equal(ctx.doc.showBank, true, `unchecked must keep bank visible on ${view}`);
    assert.equal(ctx.bank.swift, 'BKCHCNBJ530');
    assert.equal(buildPublicOrderShare(order, view).bank?.swift, 'BKCHCNBJ530', `unchecked share must keep bank visible on ${view}`);
  }
});

test('xlsx download filename prefers Content-Disposition UTF-8 filename* with language-aware fallback', () => {
  assert.equal(
    parseContentDispositionFilename('attachment; filename="export.xlsx"; filename*=UTF-8\'\'Proforma_Invoice_PI-001_EN.xlsx'),
    'Proforma_Invoice_PI-001_EN.xlsx',
  );
  assert.equal(
    parseContentDispositionFilename(`attachment; filename="export.xlsx"; filename*=UTF-8''${encodeURIComponent('报价单_QT-001.xlsx')}`),
    '报价单_QT-001.xlsx',
  );
  assert.equal(parseContentDispositionFilename('attachment; filename="quote.xlsx"'), 'quote.xlsx');
  assert.equal(parseContentDispositionFilename(null), undefined);
  assert.equal(fallbackXlsxFilename('proforma', 'PI-2026011501', 'en'), 'Proforma_Invoice_PI-2026011501_EN.xlsx');
  assert.equal(fallbackXlsxFilename('quotation', 'QT-2026011501', 'zh'), '报价单_QT-2026011501.xlsx');
});

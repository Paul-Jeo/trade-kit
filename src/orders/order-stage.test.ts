import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateData} from '../../server/validation.ts';
import {create as createCustomer, pickIntoOrder as pickCustomer} from '../customers.ts';
import {copyOrder, createOrder, defaultDocumentSettings, docTypes, documentView, emptyPacking, orderProduct} from '../documents.ts';
import {totals, type DocType} from '../domain.ts';
import {seed} from '../seed.fixture.ts';
import {phase4} from '../features.ts';
import {orderProblems, sectionOf} from './disclosure.ts';
import {allDocumentIssues} from './export.ts';
import {advanceToDeal, advanceToShipping, backTo, inferStage, orderStage, reachedStageDocs, setBought, stageDocs, stageNewRow, stageProblems, stageScopedIssues} from './stage.ts';
import {orderRequirements, stageOrderRequirements} from './required.ts';
import {sellerDefaultOpen} from './disclosure.ts';
import {create as createLibraryProduct, pickIntoOrder as pickProducts} from '../product-library.ts';

function order() {
  const data = seed();
  return createOrder(data.templates[0], data);
}

function legacyOrder() {
  const q = order();
  delete q.doc!.stage;
  return q;
}

test('legacy inference uses each shipping field and each packing value other than the package type', () => {
  const q = legacyOrder();
  const row = q.schemes[0].products[0];
  row.packing = {...emptyPacking(), packing: '托盘'};
  assert.equal(orderStage(q), 'quote');
  for (const key of ['transport', 'loadingPlace', 'destination', 'vehicle', 'shipDate', 'marks'] as const) {
    assert.equal(inferStage({...q, doc: {...q.doc!, [key]: '填写'}}), 'shipping', key);
  }
  for (const key of Object.keys(row.packing).filter(key => key !== 'packing')) {
    row.packing = {...emptyPacking(), [key]: '0'};
    assert.equal(inferStage(q), 'shipping', key);
  }
  row.quoteOnly = true;
  assert.equal(inferStage(q), 'shipping', 'shipping information takes precedence');
});

test('legacy inference uses each deal field and ignores quote defaults and the bank', () => {
  const q = legacyOrder();
  Object.assign(q.doc!, {incoterm: 'FOB', payment: 'T/T', leadTime: '30 天', bank: {...q.doc!.bank, account: '1234'}});
  assert.equal(inferStage(q), 'quote');
  // A tax number arrives with a saved customer during the quote, so it says nothing about a deal.
  assert.equal(inferStage({...q, doc: {...q.doc!, buyerRegistration: 'TAX-01'}}), 'quote');
  for (const key of ['place', 'prepayment', 'balance', 'inspectionDays', 'latePolicy', 'law', 'forum', 'supplement'] as const) {
    assert.equal(inferStage({...q, doc: {...q.doc!, [key]: '填写'}}), 'deal', key);
    assert.equal(inferStage({...q, doc: {...q.doc!, [key]: '  '}}), 'quote', key);
  }
  q.schemes[0].products.length = 0;
  q.doc!.place = 'TEST';
  assert.equal(inferStage(q), 'deal', 'an empty product list is not all quote-only');
});

test('legacy inference distinguishes mixed and all quote-only orders', () => {
  const q = legacyOrder();
  const products = q.schemes[0].products;
  products.push({...orderProduct(), quoteOnly: true});
  assert.equal(orderStage(q), 'deal');
  products[0].quoteOnly = true;
  q.doc!.buyerRegistration = 'TEST';
  assert.equal(orderStage(q), 'quote');
  assert.equal(orderStage(seed().quotes[0]), undefined);
});

test('new orders stay in quote with template contract defaults and a customer tax ID', () => {
  const data = seed();
  data.documentSettings = defaultDocumentSettings(data.company);
  data.documentSettings.contract = {
    place: {zh: '约定地点', vi: ''}, latePolicy: {zh: '', vi: ''},
    law: {zh: '', vi: ''}, forum: {zh: '', vi: ''}, prepayment: '30', inspectionDays: '7',
  };
  const q = createOrder(data.templates[0], data);
  assert.equal(q.doc!.place, '约定地点');
  assert.equal(q.doc!.stage, 'quote');
  assert.equal(inferStage(q), 'deal');
  const customer = createCustomer({name: 'Buyer', address: '', contact: '', phone: '', registration: 'TAX-01', email: '', note: ''});
  const picked = pickCustomer(order(), customer).order;
  assert.equal(picked.doc!.buyerRegistration, 'TAX-01');
  // Even without a saved stage, a customer's tax number alone keeps the order in quote.
  assert.equal(inferStage(picked), 'quote');
  assert.equal(orderStage(picked), 'quote');
});

test('advancing and returning preserve entered content and the last selection', () => {
  const q = order();
  q.doc!.supplement = '双方另行约定';
  q.doc!.marks = 'CASE A';
  q.schemes[0].products[0].packing!.perCarton = '24';
  q.schemes[0].products.push(orderProduct());
  const before = structuredClone(q);
  const [first, second] = q.schemes[0].products;
  assert.throws(() => advanceToDeal(q, []), {message: '请至少选一款'});
  const deal = advanceToDeal(q, [first.id]);
  assert.deepEqual(deal, {...q, doc: {...q.doc, stage: 'deal'}, schemes: [
    {...q.schemes[0], products: [{...first, quoteOnly: false}, {...second, quoteOnly: true}]},
  ]});
  assert.deepEqual(q, before);
  const shipping = advanceToShipping(deal);
  assert.deepEqual(shipping, {...deal, doc: {...deal.doc, stage: 'shipping'}});
  assert.deepEqual(backTo(shipping, 'deal'), deal);
  assert.deepEqual(backTo(shipping, 'quote'), {...deal, doc: {...deal.doc, stage: 'quote'}});
  const adjusted = setBought(deal, [second.id]);
  assert.deepEqual(adjusted.schemes[0].products, [{...first, quoteOnly: true}, {...second, quoteOnly: false}]);
  assert.deepEqual(adjusted.doc, deal.doc);
});

test('deal selection limits proforma rows and totals while quotation retains all rows', () => {
  const q = order();
  const [first] = q.schemes[0].products;
  Object.assign(first, {name: 'A', quantity: '10', price: '2'});
  const second = {...orderProduct(), name: 'B', quantity: '20', price: '3'};
  q.schemes[0].products.push(second);
  const deal = advanceToDeal(q, [first.id]);
  const pi = documentView(deal, 'proforma').schemes[0];
  const quotation = documentView(deal, 'quotation').schemes[0];
  assert.deepEqual(pi.products.map(p => p.id), [first.id]);
  assert.deepEqual(quotation.products.map(p => p.id), [first.id, second.id]);
  assert.equal(totals(pi, q.currency).total.toString(), '20');
  assert.equal(totals(quotation, q.currency).total.toString(), '80');
});

test('manual, duplicated and library rows enter all documents regardless of stage', () => {
  const q = order();
  const [first] = q.schemes[0].products;
  const deal = advanceToDeal(q, [first.id]);
  const libraryItem = createLibraryProduct({name: 'C', model: '', unit: '瓶', price: '3', images: [], params: []});
  const rows = [orderProduct(), {...deal.schemes[0].products[0], id: 'duplicate'}, ...pickProducts(libraryItem)];
  for (const row of rows) {
    assert.deepEqual(stageNewRow(q, row), {...row, quoteOnly: false});
    assert.deepEqual(stageNewRow(deal, row), {...row, quoteOnly: false});
    assert.deepEqual(stageNewRow(advanceToShipping(deal), row), {...row, quoteOnly: false});
  }
  deal.schemes[0].products.push(...rows.map(row => stageNewRow(deal, row)));
  assert.deepEqual(documentView(deal, 'proforma').schemes[0].products.map(p => p.id), [first.id, ...rows.map(p => p.id)]);
  assert.deepEqual(documentView(deal, 'quotation').schemes[0].products.map(p => p.id), [first.id, ...rows.map(p => p.id)]);
});

test('stage problems count distinct issues from the stage and retain every document total', () => {
  const q = order();
  q.company.name = '';
  delete q.doc!.bank;
  const issues = allDocumentIssues(q);
  assert.deepEqual(stageDocs, {quote: ['quotation'], deal: ['proforma', 'contract'], shipping: ['commercial', 'packing']});
  const buyerIn = (documents: DocType[]) => issues.filter(({view, issue}) => documents.includes(view) && sectionOf(issue, view) === 'buyer');
  assert.ok(buyerIn(['proforma', 'contract']).length > buyerIn(['quotation']).length);
  assert.ok(issues.some(({view, issue}) => view === 'contract' && issue.quoteField === '签订地点'));
  assert.equal(stageProblems(q).get('buyer'), buyerIn(['quotation']).length);
  for (const stage of ['quote', 'deal', 'shipping'] as const) {
    const staged = backTo(q, stage);
    const counts = stageProblems(staged);
    const stageIssues = issues.filter(({view}) => stageDocs[stage].includes(view));
    for (const section of ['buyer', 'products', 'terms', 'preview'] as const) {
      // The same missing item in two documents of the stage counts once.
      const count = new Set(stageIssues.filter(({view, issue}) => sectionOf(issue, view) === section).map(({issue}) => issue.message)).size;
      assert.equal(counts.get(section), count || undefined, `${stage}/${section}`);
    }
    for (const type of docTypes) assert.equal(counts.get(type), orderProblems(q).get(type));
  }
  assert.equal(documentView(q, 'quotation').doc!.stage, undefined);
});

test('copying resets stage and removes product flags only while phase four is enabled', () => {
  const data = seed();
  const q = advanceToShipping(order());
  q.schemes[0].products[0].quoteOnly = true;
  q.schemes[0].products.push({...orderProduct(), quoteOnly: false});
  const before = structuredClone(q);
  const copied = copyOrder(q, data);
  assert.equal(copied.doc!.stage, 'quote');
  assert.ok(copied.schemes[0].products.every(p => !Object.hasOwn(p, 'quoteOnly')));
  assert.deepEqual(q, before);
  const enabled = phase4.enabled;
  try {
    phase4.enabled = false;
    const legacyCopy = copyOrder(q, data);
    assert.equal(legacyCopy.doc!.stage, 'shipping');
    assert.deepEqual(legacyCopy.schemes[0].products.map(p => p.quoteOnly), [true, false]);
    assert.equal(Object.hasOwn(createOrder(data.templates[0], data).doc!, 'stage'), false);
  } finally {
    phase4.enabled = enabled;
  }
});

test('server accepts only supported stage values or a missing stage', () => {
  const data = seed(), q = legacyOrder();
  data.quotes.push(q);
  assert.doesNotThrow(() => validateData(data));
  for (const stage of Object.keys(stageDocs)) {
    Reflect.set(q.doc!, 'stage', stage);
    assert.doesNotThrow(() => validateData(data), stage);
  }
  for (const stage of ['', 'pending', null, false, 1, ['quote']]) {
    Reflect.set(q.doc!, 'stage', stage);
    assert.throws(() => validateData(data), /订单阶段无效/);
  }
});

test('stage-scoped order requirements and default-open issues stay quiet about bank details during quote stage', () => {
  const q = order();
  delete q.doc!.bank;
  assert.deepEqual(reachedStageDocs(q, true), ['quotation']);
  assert.deepEqual(reachedStageDocs(q, false), docTypes);
  const quoteReqs = stageOrderRequirements(q);
  assert.equal(quoteReqs['银行账号'], undefined);
  assert.equal(quoteReqs['适用法律'], undefined);
  assert.deepEqual(quoteReqs['买方名称'], ['quotation']);
  const quoteActiveIssues = stageScopedIssues(q, allDocumentIssues(q), true);
  assert.equal(sellerDefaultOpen(q, false, quoteActiveIssues), false);

  const dealOrder = advanceToDeal(q, [q.schemes[0].products[0].id]);
  assert.deepEqual(reachedStageDocs(dealOrder, true), ['quotation', 'proforma', 'contract']);
  const dealReqs = stageOrderRequirements(dealOrder);
  assert.ok(dealReqs['银行账号']?.includes('proforma'));
  assert.deepEqual(stageOrderRequirements(q, 'proforma')['银行账号'], ['proforma']);
  assert.ok(orderRequirements(q)['银行账号']?.includes('proforma'));

  const allQuoteOnly = {...dealOrder, schemes: [{...dealOrder.schemes[0], products: dealOrder.schemes[0].products.map(p => ({...p, quoteOnly: true}))}]};
  assert.deepEqual(reachedStageDocs(allQuoteOnly, true), ['quotation']);
});

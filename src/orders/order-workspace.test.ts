import assert from 'node:assert/strict';
import {test} from 'node:test';
import {initialWorkspace, orderStages, totals} from '../domain.ts';
import {boughtProducts, createOrder, docTypes, documentView, orderProduct, packingSummary} from '../documents.ts';
import {newCompany, saveCompany, upgradeCompanyWorkspace} from '../companies.ts';
import {editQuote} from './interactions.ts';
import {markOrderPreviewed, previewJobs} from './preview.ts';
import {documentSections, orderProblems, orderSection} from './disclosure.ts';
import {stageDocs, stageOrder, stageProblems} from './stage.ts';
import {allDocumentIssues} from './export.ts';

function workspace() {
  const data = saveCompany(upgradeCompanyWorkspace(initialWorkspace()), {
    ...newCompany(), id: 'company-main', name: '示例贸易有限公司',
  });
  data.quotes = Array.from({length: 2}, () => createOrder(data.templates[0], data, data.companies![0].id));
  return data;
}

test('editing isolates the target snapshot, updates timestamp and revision once, and leaves other orders untouched', () => {
  const data = workspace();
  const [original, other] = data.quotes;
  original.updated = '2026-01-01T00:00:00.000Z';
  other.updated = '2026-01-02T00:00:00.000Z';
  const before = structuredClone(data);
  const next = editQuote(data, original.id, q => {
    Object.assign(q.schemes[0].products[0], {quantity: '14', price: '9.85'});
    q.doc!.docs!.quotation.terms.push({id: 'test', text: 'one order only'});
  });
  assert.deepEqual(data, before);
  assert.notEqual(next.quotes[0].schemes[0], original.schemes[0]);
  assert.equal(next.quotes[0].revision, original.revision + 1);
  assert.notEqual(next.quotes[0].updated, original.updated);
  assert.ok(!Number.isNaN(Date.parse(next.quotes[0].updated)));
  assert.equal(totals(next.quotes[0].schemes[0], 'USD').total.toFixed(2), '137.90');
  assert.equal(next.quotes[1], other);
  assert.equal(next.quotes[1].revision, other.revision);
  assert.equal(next.quotes[1].updated, '2026-01-02T00:00:00.000Z');
  assert.equal(next.companyTemplates, data.companyTemplates);
  assert.equal(editQuote(next, 'missing', () => assert.fail('must not edit a deleted order')), next);
  assert.throws(() => editQuote(next, original.id, q => { q.customer = 'broken'; throw new Error('abort'); }));
  assert.equal(next.quotes[0].customer, original.customer);
});

test('a late PDF cannot mark a newer revision or another order as previewed', () => {
  const data = workspace();
  const [order, other] = data.quotes;
  const changed = editQuote(data, order.id, q => { q.customer = 'New buyer'; });
  assert.equal(markOrderPreviewed(changed, order.id, order.revision), changed);
  assert.equal(markOrderPreviewed(changed, 'missing', order.revision), changed);
  const next = markOrderPreviewed(changed, order.id, changed.quotes[0].revision);
  assert.equal(next.quotes[0].previewRevision, next.quotes[0].revision);
  assert.equal(next.quotes[0].revision, changed.quotes[0].revision);
  assert.equal(next.quotes[1], other);
  assert.equal(markOrderPreviewed(next, order.id, next.quotes[0].revision), next);
});

test('precomputed same-render issues match fresh checks across stages and never cache stale mutations', () => {
  assert.deepEqual(documentSections.map(([type]) => orderSection(type)), docTypes);
  assert.deepEqual(stageOrder, ['quote', 'deal', 'shipping']);
  assert.equal(stageOrder, orderStages);
  assert.deepEqual(stageOrder.flatMap(stage => stageDocs[stage]), docTypes);
  assert.equal(orderSection('seller'), 'buyer');
  const [q] = workspace().quotes;
  q.schemes[0].products[0].quoteOnly = false;
  const issues = allDocumentIssues(q);
  assert.ok(issues.length > 0);
  assert.deepEqual(orderProblems(q, undefined, issues), orderProblems(q));
  assert.deepEqual(previewJobs(q, null, '', issues), previewJobs(q, null, ''));
  for (const stage of stageOrder) {
    q.doc!.stage = stage;
    const counts = stageProblems(q);
    assert.deepEqual(stageProblems(q, issues), counts);
    for (const doc of docTypes) assert.equal(counts.get(doc), issues.filter(({view}) => view === doc).length);
    const productMessages = issues
      .filter(({view, issue}) => stageDocs[stage].includes(view) && (issue.rowId || issue.quoteField === '产品'))
      .map(({issue}) => issue.message);
    assert.equal(counts.get('products') ?? 0, new Set(productMessages).size);
    if (stage === 'deal') assert.ok((counts.get('products') ?? 0) < (orderProblems(q).get('products') ?? 0));
  }
  const beforeCount = orderProblems(q).get('buyer') ?? 0;
  q.customer = 'Fresh Buyer';
  assert.ok((orderProblems(q).get('buyer') ?? 0) < beforeCount);
});

test('mixed quote-only order totals keep quotation at 570 and PI at 120 until quote-only is cleared', () => {
  const data = workspace();
  const edited = editQuote(data, data.quotes[0].id, q => {
    const s = q.schemes[0];
    s.products = [
      {...orderProduct(), quantity: '100', price: '1', quoteOnly: false},
      {...orderProduct(), quantity: '500', price: '0.9', quoteOnly: true},
    ];
    s.freight = '30';
    s.discount = '10';
  });
  const [order] = edited.quotes;
  const boughtScheme = {...order.schemes[0], products: boughtProducts(order.schemes[0].products)};
  assert.equal(totals(documentView(order, 'quotation').schemes[0], 'USD').total.toFixed(2), '570.00');
  assert.equal(totals(documentView(order, 'proforma').schemes[0], 'USD').total.toFixed(2), '120.00');
  assert.equal(totals(boughtScheme, 'USD').total.toFixed(2), '120.00');
  assert.deepEqual(packingSummary({...order, schemes: [boughtScheme]}), packingSummary(documentView(order, 'packing')));
  const cleared = editQuote(edited, order.id, q => { q.schemes[0].products[1].quoteOnly = false; });
  assert.equal(totals(documentView(cleared.quotes[0], 'quotation').schemes[0], 'USD').total.toFixed(2), '570.00');
  assert.equal(totals(documentView(cleared.quotes[0], 'proforma').schemes[0], 'USD').total.toFixed(2), '570.00');
});

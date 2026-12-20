import test from 'node:test';
import assert from 'node:assert/strict';
import {type Quote} from '../domain.ts';
import {seed} from '../seed.fixture.ts';
import {createOrder} from '../documents.ts';
import {upgradeCompanyWorkspace} from '../companies.ts';
import {create as createCustomer, pickIntoOrder} from '../customers.ts';
import {advanceToDeal, advanceToShipping, backTo} from '../orders/stage.ts';
import {computeOverviewMetrics, formatCurrencyBuckets, orderStageAmount} from './overview-metrics.ts';
import {filterCustomerSummaries, summarizeCustomers} from '../crm/customer-views.ts';

test('overview metrics aggregate current company orders accurately by stage and month', () => {
  const data = upgradeCompanyWorkspace(seed());
  const tpl = data.templates[0];
  const companyId = data.companies?.[0]?.id ?? 'dongming';
  const c1 = createCustomer({name: 'Cebu SunGrid', address: 'Cebu', contact: 'Rodel', phone: '123', registration: '', email: '', note: 'internal note'});
  const c2 = createCustomer({name: 'Davao Solar', address: 'Davao', contact: 'Maria', phone: '456', registration: '', email: '', note: ''});
  data.customers = [c1, c2];

  const o1 = pickIntoOrder(createOrder(tpl, data, companyId), c1).order;
  o1.date = '2026-12-10';
  o1.currency = 'USD';
  o1.schemes[0].products[0].name = 'JA Solar 715W';
  o1.schemes[0].products[0].quantity = '100';
  o1.schemes[0].products[0].price = '58.63';

  data.quotes = [o1];
  let o2: Quote = pickIntoOrder(createOrder(tpl, data, companyId), c1).order;
  o2.date = '2026-12-08';
  o2.currency = 'USD';
  o2.schemes[0].products[0].name = 'JA Solar 720W';
  o2.schemes[0].products[0].quantity = '200';
  o2.schemes[0].products[0].price = '60';
  o2 = advanceToDeal(o2, [o2.schemes[0].products[0].id]);

  data.quotes = [o1, o2];
  let o3 = createOrder(tpl, data, companyId);
  o3.date = '2026-11-20';
  o3.currency = 'CNY';
  o3.schemes[0].products[0].name = 'Growatt 6kW';
  o3.schemes[0].products[0].quantity = '10';
  o3.schemes[0].products[0].price = '1680';
  o3 = advanceToShipping(advanceToDeal(o3, [o3.schemes[0].products[0].id]));

  // Order from another company must not leak into current company metrics
  data.quotes = [o1, o2, o3];
  const other = createOrder(tpl, data, companyId);
  other.companyId = 'other-company';
  other.date = '2026-12-10';
  other.schemes[0].products[0].quantity = '999';
  other.schemes[0].products[0].price = '999';

  data.quotes = [o1, o2, o3, other];
  const m = computeOverviewMetrics(data, companyId, new Date('2026-12-10T04:00:00Z'));

  assert.equal(m.totalOrders, 3);
  assert.equal(m.monthOrders, 2);
  assert.equal(formatCurrencyBuckets(m.monthTotals), 'USD 17,863.00');
  assert.equal(m.stages.find(s => s.stage === 'quote')?.count, 1);
  assert.equal(m.stages.find(s => s.stage === 'deal')?.count, 1);
  assert.equal(m.stages.find(s => s.stage === 'shipping')?.count, 1);
  assert.equal(m.totalCustomers, 2);
  assert.equal(m.activeCustomers, 1);
  assert.equal(m.attentionList.length, 3);
});

test('customer views split active ordered buyers from prospects and compute totals cleanly', () => {
  const data = upgradeCompanyWorkspace(seed());
  const tpl = data.templates[0];
  const c1 = createCustomer({name: 'Cebu SunGrid', address: 'Cebu', contact: 'Rodel', phone: '123', registration: '', email: '', note: ''});
  const c2 = createCustomer({name: 'Davao Solar', address: 'Davao', contact: 'Maria', phone: '456', registration: '', email: '', note: ''});
  data.customers = [c1, c2];

  const o1 = pickIntoOrder(createOrder(tpl, data), c1).order;
  o1.date = '2026-12-10';
  o1.currency = 'USD';
  o1.schemes[0].products[0].quantity = '10';
  o1.schemes[0].products[0].price = '100';
  data.quotes = [o1];

  const summaries = summarizeCustomers(data);
  const active = filterCustomerSummaries(summaries, {view: 'active', query: '', showDisabled: false});
  const prospect = filterCustomerSummaries(summaries, {view: 'prospect', query: '', showDisabled: false});

  assert.equal(active.length, 1);
  assert.equal(active[0].customer.id, c1.id);
  assert.equal(active[0].totalSummary, 'USD 1,000.00');
  assert.equal(prospect.length, 1);
  assert.equal(prospect[0].customer.id, c2.id);
});

test('deal stage totals exclude quoteOnly unbought rows to match orderRecordView', () => {
  const data = upgradeCompanyWorkspace(seed());
  const tpl = data.templates[0];
  const companyId = data.companies?.[0]?.id ?? 'dongming';
  const c1 = createCustomer({name: 'Cebu SunGrid', address: 'Cebu', contact: 'Rodel', phone: '123', registration: '', email: '', note: ''});
  data.customers = [c1];

  let o: Quote = pickIntoOrder(createOrder(tpl, data, companyId), c1).order;
  o.date = '2026-12-10';
  o.currency = 'USD';
  const bought = o.schemes[0].products[0];
  bought.name = 'JA 715W';
  bought.quantity = '100';
  bought.price = '50';
  const unbought = {...structuredClone(bought), id: 'unbought-row', name: 'Option B', quantity: '100', price: '99'};
  o.schemes[0].products.push(unbought);
  o = advanceToDeal(o, [bought.id]);
  data.quotes = [o];

  const m = computeOverviewMetrics(data, companyId, new Date('2026-12-10T04:00:00Z'));
  assert.equal(formatCurrencyBuckets(m.activeTotals), 'USD 5,000.00');
  const summaries = summarizeCustomers(data);
  assert.equal(summaries[0].totalSummary, 'USD 5,000.00');

  // Unchecking the last purchased item in deal stage must NOT leak unbought quotation totals
  // and must flag the order as needing attention pointing to products.
  o.schemes[0].products[0].quoteOnly = true;
  assert.equal(orderStageAmount(o), null);
  const mEmptyDeal = computeOverviewMetrics(data, companyId, new Date('2026-12-10T04:00:00Z'));
  assert.equal(mEmptyDeal.activeTotals.length, 0);
  assert.equal(mEmptyDeal.attentionList[0].amountText, '待填金额');
  assert.equal(mEmptyDeal.pendingIssueOrders, 1);
  assert.ok(mEmptyDeal.attentionList[0].issueCount >= 1);
  assert.equal(mEmptyDeal.attentionList[0].targetSection, 'products');

  // Returning to quote stage with partial quoteOnly marks must show the full quotation total
  o.schemes[0].products[0].quoteOnly = false;
  o = backTo(o, 'quote');
  data.quotes = [o];
  const mBackQuote = computeOverviewMetrics(data, companyId, new Date('2026-12-10T04:00:00Z'));
  assert.equal(formatCurrencyBuckets(mBackQuote.activeTotals), 'USD 14,900.00');
});

test('valid zero and negative net totals are preserved, and company-scoped customer summaries stay isolated', () => {
  const data = upgradeCompanyWorkspace(seed());
  const tpl = data.templates[0];
  const companyId = data.companies?.[0]?.id ?? 'dongming';
  const c1 = createCustomer({name: 'Zero Discount Buyer', address: 'Manila', contact: 'Alex', phone: '111', registration: '', email: '', note: ''});
  data.customers = [c1];

  const o1 = pickIntoOrder(createOrder(tpl, data, companyId), c1).order;
  o1.date = '2026-12-10'; o1.currency = 'USD';
  o1.schemes[0].products[0].quantity = '10'; o1.schemes[0].products[0].price = '10'; // 100

  data.quotes = [o1];
  const o2 = pickIntoOrder(createOrder(tpl, data, companyId), c1).order;
  o2.date = '2026-12-10'; o2.currency = 'USD';
  o2.schemes[0].products[0].quantity = '1'; o2.schemes[0].products[0].price = '10';
  o2.schemes[0].discount = '20'; // -10

  data.quotes = [o1, o2];
  const o3 = pickIntoOrder(createOrder(tpl, data, companyId), c1).order;
  o3.date = '2026-12-10'; o3.currency = 'USD';
  o3.schemes[0].products[0].quantity = '1'; o3.schemes[0].products[0].price = '10';
  o3.schemes[0].discount = '10'; // 0

  // Cross-company order must not appear in company-scoped customer summaries
  data.quotes = [o1, o2, o3];
  const oOther = pickIntoOrder(createOrder(tpl, data, companyId), c1).order;
  oOther.companyId = 'other-company';
  oOther.date = '2026-12-10'; oOther.currency = 'USD';
  oOther.schemes[0].products[0].quantity = '100'; oOther.schemes[0].products[0].price = '500';

  data.quotes = [o1, o2, o3, oOther];
  const m = computeOverviewMetrics(data, companyId, new Date('2026-12-10T04:00:00Z'));
  assert.equal(formatCurrencyBuckets(m.activeTotals), 'USD 90.00');
  const zeroOrderRow = m.attentionList.find(x => x.id === o3.id);
  assert.equal(zeroOrderRow?.amountText, 'USD 0.00');

  const scoped = summarizeCustomers(data, companyId);
  assert.equal(scoped[0].orderCount, 3);
  assert.equal(scoped[0].totalSummary, 'USD 90.00');
  const scopedOther = summarizeCustomers(data, 'empty-company');
  assert.equal(scopedOther[0].orderCount, 0);
});

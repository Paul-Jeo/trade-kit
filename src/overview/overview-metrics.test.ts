import test from 'node:test';
import assert from 'node:assert/strict';
import {type Quote} from '../domain.ts';
import {seed} from '../seed.fixture.ts';
import {createOrder} from '../documents.ts';
import {upgradeCompanyWorkspace} from '../companies.ts';
import {create as createCustomer, pickIntoOrder, unlink} from '../customers.ts';
import {advanceToDeal, advanceToShipping, backTo} from '../orders/stage.ts';
import {computeOverviewMetrics, formatCurrencyBuckets, orderStageAmount} from './overview-metrics.ts';
import {filterCustomerSummaries, summarizeCustomers} from '../crm/customer-views.ts';
import {computeOverviewBi, type OverviewSession} from '../overview-domain.ts';
import {
  buildMonotonePath, buildTrendChartGeometry, computeChartScale, computeMoMDelta,
  filterOverviewOrders, formatCompactAxis, overviewMonthOptions, previousDayPlotValue,
  priorityCustomersOf, splitMoneyParts,
} from './overview-view.ts';
import {DEFAULT_CRM_TAG_CATALOG, type CrmOpportunity} from '../crm-domain.ts';
import type {CrmDashboardSnapshotInput} from '../crm-dashboard.ts';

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

const admin: OverviewSession = {user: {id: 'admin', name: 'Lin', role: 'admin'}, openAccess: false};
const member: OverviewSession = {user: {id: 'member', name: 'Lin', role: 'member'}, openAccess: false};

function biFixture() {
  const data = upgradeCompanyWorkspace(seed());
  const companyId = data.companies![0].id;
  data.quotes = [];
  data.customers = ['Mine', 'Other', 'Unknown'].map(name => createCustomer({
    name, address: '', contact: '', phone: '', registration: '', email: '', note: '',
  }));
  const [mine, other, unknown] = data.customers;
  function order(date: string, price: string, currency = 'USD', customer = mine) {
    const q = pickIntoOrder(createOrder(data.templates[0], data, companyId), customer).order;
    q.date = date;
    q.currency = currency;
    q.doc!.stage = 'quote';
    Object.assign(q.schemes[0].products[0], {name: 'Sample', unit: '件', quantity: '1', price, quoteOnly: true});
    data.quotes.push(q);
    return q;
  }
  const profiles = data.customers.map(({id, name}, i) => ({
    customerId: id, name, owner: [' Lin ，Lee, Lin ', 'Lina,lin', '  '][i], disabled: false,
    tier: 'A' as const, doNotContact: false, legacySilentActivate: false, stageNeedsConfirm: false, version: 1,
  }));
  const opportunities: CrmOpportunity[] = profiles.map(({customerId}, i) => ({
    id: 'opp-' + i, customerId, title: 'Business', stage: 'S1', isPrimary: true, status: 'open',
    historicalWon: false, lossReasonTagIds: [], linkedOrderIds: [], version: 1,
  }));
  const snapshot: CrmDashboardSnapshotInput = {
    profiles, opportunities, catalog: DEFAULT_CRM_TAG_CATALOG,
    tagLinks: [
      {entityType: 'customer', entityId: mine.id, tagId: 'volume:large', acceptance: 'confirmed', source: 'manual', evidenceVersion: '1'},
      {entityType: 'opportunity', entityId: 'opp-0', tagId: 'interest:sample', acceptance: 'confirmed', source: 'manual', evidenceVersion: '1'},
      {entityType: 'customer', entityId: other.id, tagId: 'concern:price', acceptance: 'confirmed', source: 'manual', evidenceVersion: '1'},
    ],
    signalsByCustomer: Object.fromEntries(profiles.map(p => [p.customerId, {mustReply: true, dueFollowup: true, silentDays: 7}])),
  };
  return {data, companyId, mine, other, unknown, snapshot, order};
}

test('BI keeps current stages, valid zero and missing amounts separate in each currency and day', () => {
  const {data, companyId, order, snapshot} = biFixture();
  const date = '2026-12-09';
  const quote = order(date, '12.34', '');
  const deal = order(date, '20');
  const shipping = order(date, '30');
  for (const q of [quote, deal, shipping]) {
    const p = q.schemes[0].products[0];
    p.quoteOnly = false;
    q.schemes[0].products.push({...p, id: 'option', price: '7', quoteOnly: true});
  }
  deal.doc!.stage = 'deal';
  shipping.doc!.stage = 'shipping';
  const empty = order(date, '80');
  empty.doc!.stage = 'deal';
  order('2026-12-10', 'invalid');
  order('2026-12-11', '0');
  order(date, '99999', 'CNY');
  order(date, '100000', 'EUR').companyId = 'elsewhere';
  order('2026-12-32', '500');
  order(date + 'T12:00:00', '500');
  const bi = computeOverviewBi(data, companyId, snapshot, admin, {now: new Date(2026, 11, 12)});
  assert.deepEqual(bi.currencies, ['USD', 'CNY']);
  assert.equal(bi.currency, 'USD');
  assert.equal(bi.monthTotals.amount?.toString(), '69.34');
  assert.equal(bi.monthTotals.validAmountCount, 4);
  assert.equal(bi.monthTotals.missingAmountCount, 2);
  assert.equal(bi.orders.length, 6);
  assert.deepEqual(bi.daily[8].stages.map(s => [s.stage, s.count, s.amount?.toString()]),
    [['quote', 1, '19.34'], ['deal', 2, '20'], ['shipping', 1, '30']]);
  assert.equal(bi.daily[8].date, date);
  assert.equal(bi.daily[9].amount, null);
  assert.equal(bi.daily[10].amount?.toString(), '0');
  assert.equal(bi.orders.find(o => o.id === empty.id)?.targetSection, 'products');
  const cny = computeOverviewBi(data, companyId, snapshot, admin, {month: '2026-12', currency: 'CNY'});
  assert.equal(cny.monthTotals.amount?.toString(), '99999');
  assert.equal(cny.orders.length, 1);
  assert.equal(cny.crm?.totalActive, bi.crm?.totalActive);
});

test('BI chooses the primary currency by valid count then amount and preserves missing-only months', () => {
  const {data, companyId, order, snapshot} = biFixture();
  const month = '2026-12';
  order('2026-12-01', '2', 'USD');
  order('2026-12-01', '3', 'EUR');
  order('2026-12-01', '', 'CNY');
  order('2026-12-02', '', 'CNY');
  order('2026-11-01', '99', 'USD');
  assert.equal(computeOverviewBi(data, companyId, snapshot, admin, {month}).currency, 'EUR');
  const bi = computeOverviewBi(data, companyId, snapshot, admin, {month, currency: 'CNY'});
  assert.deepEqual(bi.monthTotals, {count: 2, amount: null, validAmountCount: 0, missingAmountCount: 2});
  assert.equal(bi.previousTotals.count, 0);
});

test('BI aligns previous calendar days without rolling into another month or truncating its total', () => {
  for (const [month, previous, days, priorDays] of [
    ['2025-03', '2025-02', 31, 28], ['2024-03', '2024-02', 31, 29], ['2024-02', '2024-01', 29, 31],
    ['2025-02', '2025-01', 28, 31], ['2025-05', '2025-04', 31, 30], ['2025-01', '2024-12', 31, 31],
  ] as const) {
    const {data, companyId, order, snapshot} = biFixture();
    order(month + '-' + days, '8');
    order(previous + '-' + priorDays, '4');
    order(previous + '-01', '2');
    order(previous + '-01', '999', 'CNY');
    const bi = computeOverviewBi(data, companyId, snapshot, admin, {month});
    assert.equal(bi.daily.length, days);
    assert.equal(bi.daily.at(-1)?.amount?.toString(), '8');
    assert.equal(bi.previousMonth, previous);
    assert.equal(bi.previousTotals.amount?.toString(), '6');
    assert.equal(bi.daily[0].previous?.amount?.toString(), '2');
    if (days >= priorDays) assert.equal(bi.daily[priorDays - 1].previous?.amount?.toString(), '4');
    if (days > priorDays) assert.equal(bi.daily[priorDays].previous, null);
  }
});

test('BI completeness uses exactly the legacy issue check, with no rate for an empty month', () => {
  const {data, companyId, order, snapshot} = biFixture();
  const read = () => computeOverviewBi(data, companyId, snapshot, admin, {month: '2026-12'});
  assert.equal(read().completeRate, null);
  assert.equal(read().currency, 'USD');
  order('2026-12-01', '10');
  order('2026-12-02', '10').customer = '';
  order('2026-12-03', '10').schemes[0].products[0].name = '';
  const bi = read();
  assert.equal(bi.completeRate, 1 / 3);
  assert.equal(bi.stages[0].completeCount, 1);
  assert.equal(bi.missingOrders.length, 2);
  const legacy = computeOverviewMetrics(data, companyId);
  assert.equal(legacy.pendingIssueOrders, bi.missingOrders.length);
  for (const row of legacy.attentionList) {
    const current = bi.orders.find(o => o.id === row.id)!;
    assert.equal(current.issueCount, row.issueCount);
    assert.equal(current.targetSection, row.targetSection);
  }
});

test('BI constrains every drilldown to exact CRM owner tokens and linked customer IDs', () => {
  const {data, companyId, mine, other, unknown, order, snapshot} = biFixture();
  const date = '2026-12-01';
  const own = order(date, '9');
  order('2026-11-01', '11');
  order('2026-11-01', '100', 'USD', other);
  order(date, '100', 'USD', other);
  order(date, '200', 'EUR', other);
  order(date, '100', 'USD', unknown);
  const unlinked = order(date, '100');
  data.quotes[data.quotes.indexOf(unlinked)] = unlink(unlinked);
  order(date, '100').doc!.customerPick!.customerId = 'missing';
  const team = computeOverviewBi(data, companyId, snapshot, admin, {scope: 'team', month: '2026-12'});
  assert.deepEqual(team.scopeSupport.availableScopes, ['team', 'mine']);
  assert.equal(team.orders.length, 5);
  assert.equal(team.crm?.totalActive, 3);
  assert.deepEqual(team.unassigned, {orders: 3, customers: 1});
  assert.equal(team.crm?.byOwner.find(o => o.label === 'Lin')?.count, 1);
  for (const session of [admin, member]) {
    const bi = computeOverviewBi(data, companyId, snapshot, session, {scope: session === admin ? 'mine' : 'team', month: '2026-12'});
    assert.equal(bi.scope, 'mine');
    assert.deepEqual(bi.orders.map(o => o.id), [own.id]);
    assert.deepEqual(bi.currencies, ['USD']);
    assert.equal(bi.monthTotals.count, 1);
    assert.equal(bi.monthTotals.amount?.toString(), '9');
    assert.equal(bi.daily[0].previous?.amount?.toString(), '11');
    assert.equal(bi.daily[0].count, 1);
    assert.equal(bi.stages[0].count, 1);
    assert.equal(bi.completeRate, 1);
    assert.equal(bi.missingOrders.length, 0);
    assert.deepEqual(bi.unassigned, team.unassigned);
    const crm = bi.crm!;
    assert.deepEqual([crm.totalActive, crm.mustReply, crm.dueFollowup, crm.silentActivate, crm.tierA], [1, 1, 1, 1, 1]);
    assert.deepEqual(crm.customers.map(c => c.customerId), [mine.id]);
    assert.deepEqual(crm.byStage[0].opportunities.map(o => o.customerId), [mine.id]);
    assert.equal(crm.boardOpportunities, 1);
    assert.deepEqual(crm.byVolume.map(v => v.tagId), ['volume:large']);
    assert.deepEqual(crm.byPopularTag.map(t => t.tagId), ['interest:sample']);
    assert.deepEqual(crm.byOwner.map(o => [o.label, o.count, o.mustReply, o.dueFollowup]), [['Lin', 1, 1, 1]]);
    assert.deepEqual(crm.byOwner[0].customers.map(c => c.customerId), [mine.id]);
    assert.deepEqual(crm.mustReplyCustomers.map(c => c.customerId), [mine.id]);
    if (session === member) {
      assert.deepEqual(bi.scopeSupport.availableScopes, ['mine']);
      assert.equal(bi.scopeSupport.canViewTeam, false);
      assert.ok(bi.scopeNotice);
    }
  }
});

test('BI CRM drilldowns count active customers and each open or won opportunity independently of order filters', () => {
  const {data, companyId, snapshot, mine} = biFixture();
  const [first, second, third] = snapshot.profiles;
  const [opp] = snapshot.opportunities;
  const crm = computeOverviewBi(data, companyId, {
    ...snapshot,
    profiles: [first, {...second, disabled: true}, {...third, archivedAt: '2026-11-01'}],
    opportunities: [...snapshot.opportunities,
      {...opp, id: 'won', status: 'won', isPrimary: false},
      {...opp, id: 'paused', status: 'paused', isPrimary: false}],
  }, admin, {month: '2026-12'}).crm!;
  assert.equal(crm.totalActive, 1);
  assert.equal(crm.boardOpportunities, 2);
  assert.equal(crm.byStage.find(s => s.key === 'won')?.opportunities[0].customerId, mine.id);
  assert.equal(crm.byStage[0].opportunities.length, 1);
  assert.deepEqual(crm.dueCustomers.map(c => c.customerId), [mine.id]);
});

test('BI fails closed without ownership and never treats open-access Vela as a member', () => {
  const {data, companyId, order, snapshot} = biFixture();
  order('2026-12-01', '1');
  const opts = {month: '2026-12', scope: 'mine'} as const;
  const unavailable = computeOverviewBi(data, companyId, null, member, opts);
  assert.equal(unavailable.orders.length, 0);
  assert.equal(unavailable.crm, null);
  assert.ok(unavailable.scopeNotice);
  const unmatched = computeOverviewBi(data, companyId, snapshot,
    {...member, user: {...member.user, name: 'Li'}}, opts);
  assert.equal(unmatched.orders.length, 0);
  assert.equal(unmatched.crm?.totalActive, 0);
  assert.ok(unmatched.scopeNotice);
  const shared = computeOverviewBi(data, companyId, snapshot,
    {openAccess: true, user: {id: 'open-access', role: 'admin', name: 'Vela'}}, opts);
  assert.deepEqual(shared.scopeSupport.availableScopes, ['team']);
  assert.equal(shared.scope, 'team');
  assert.ok(shared.scopeNotice);
  assert.equal(shared.orders.length, 1);
  assert.equal(shared.crm?.mustReply, 0);
  assert.equal(shared.crm?.silentActivate, 0);
  assert.equal(shared.crm?.dueFollowup, 3);
});

test('overview view helpers format months, scales, MoM deltas, filters, and priority customers without turning null into zero', () => {
  const {data, companyId, order, snapshot} = biFixture();
  order('2026-12-09', '1200.50');
  order('2026-12-10', 'invalid');
  order('2026-06-15', '500');
  order('2026-11-09', '1000');

  const months = overviewMonthOptions(data.quotes, companyId, '2026-12');
  assert.equal(months[0].value, '2026-12');
  assert.equal(months[0].label, '2026 年 12 月');
  assert.ok(months.some(m => m.value === '2026-06'));

  const bi = computeOverviewBi(data, companyId, snapshot, admin, {month: '2026-12'});
  assert.deepEqual(splitMoneyParts(bi.monthTotals.amount, 'USD'), {integer: '1,200', fraction: '.50'});
  assert.equal(splitMoneyParts(null, 'USD'), null);

  const deltaAmt = computeMoMDelta(bi.monthTotals, bi.previousTotals, 'amount');
  assert.equal(deltaAmt.direction, 'up');
  assert.ok(deltaAmt.rate !== null && Math.abs(deltaAmt.rate - 20.05) < 0.01);
  assert.deepEqual(computeMoMDelta({count: 1, amount: null}, bi.previousTotals, 'amount'), {rate: null, direction: null});
  assert.deepEqual(computeMoMDelta(bi.monthTotals, {count: 0, amount: null}, 'count'), {rate: null, direction: null});

  const scale = computeChartScale(bi.daily, 'amount');
  assert.ok(scale.max >= 1200.5 && scale.step > 0);
  assert.equal(formatCompactAxis(0), '0');
  assert.equal(formatCompactAxis(1500), '1.5k');
  assert.equal(formatCompactAxis(2_000_000), '2M');
  assert.ok(buildMonotonePath([{x: 0, y: 10}, {x: 10, y: 20}, {x: 20, y: 15}]).startsWith('M0.00 10.00 C'));

  const dayFiltered = filterOverviewOrders(bi.orders, {day: '2026-12-09', stage: null, onlyMissing: false});
  assert.equal(dayFiltered.length, 1);
  assert.equal(dayFiltered[0].date, '2026-12-09');
  const stageFiltered = filterOverviewOrders(bi.orders, {day: null, stage: 'shipping', onlyMissing: false});
  assert.equal(stageFiltered.length, 0);

  const priority = priorityCustomersOf(bi.crm);
  assert.equal(priority.length, 3);
  assert.equal(priority[0].mustReply, true);
});

test('trend chart geometry separates missing amounts, real zero, negative net, and positive net without dropping missing to zero', () => {
  const {data, companyId, order, snapshot} = biFixture();
  // Current month (2026-12):
  // Day 05: quote +100 AND deal -10 on the same day -> positive above zero, negative below zero
  const pos = order('2026-12-05', '100');
  pos.doc!.stage = 'quote';
  const neg = order('2026-12-05', '10');
  neg.doc!.stage = 'deal';
  neg.schemes[0].products[0].quoteOnly = false;
  neg.schemes[0].discount = '20'; // 10 - 20 = -10
  // Day 06: real zero amount
  const realZero = order('2026-12-06', '10');
  realZero.schemes[0].discount = '10'; // 0
  // Day 07: missing amount (count > 0, amount === null)
  order('2026-12-07', 'invalid');

  // Previous month (2026-11):
  // Day 04: +40, Day 05: missing amount (must BREAK line!), Day 06: real zero (0), Day 07: -10
  order('2026-11-04', '40');
  order('2026-11-05', 'invalid');
  const prevZero = order('2026-11-06', '10');
  prevZero.schemes[0].discount = '10';
  const prevNeg = order('2026-11-07', '10');
  prevNeg.schemes[0].discount = '20';

  const bi = computeOverviewBi(data, companyId, snapshot, admin, {month: '2026-12'});
  // Previous day plot value contract
  assert.equal(previousDayPlotValue(bi.daily[3].previous, 'amount'), 40);
  assert.equal(previousDayPlotValue(bi.daily[4].previous, 'amount'), null); // missing amount -> gap, never 0
  assert.equal(previousDayPlotValue(bi.daily[5].previous, 'amount'), 0);    // real zero -> 0
  assert.equal(previousDayPlotValue(bi.daily[6].previous, 'amount'), -10);  // negative -> -10

  const geom = buildTrendChartGeometry(bi.daily, 'amount', {width: 600, height: 220, hasPreviousSeries: true});
  // Signed Y-axis includes negative ticks and exact 0 tick
  assert.ok(geom.scale.min < 0);
  assert.ok(geom.scale.max >= 100);
  assert.ok(geom.scale.ticks.includes(0));
  assert.equal(formatCompactAxis(-10), '-10');
  assert.equal(formatCompactAxis(-1500), '-1.5k');

  // Day 05: both +100 (above zeroY) and -10 (below zeroY) blocks rendered independently
  const day5 = geom.bars[4];
  const quoteBlock = day5.blocks.find(b => b.stage === 'quote');
  const dealBlock = day5.blocks.find(b => b.stage === 'deal');
  assert.ok(quoteBlock && quoteBlock.value === 100);
  assert.ok(dealBlock && dealBlock.value === -10);
  assert.ok(quoteBlock.y + quoteBlock.height <= geom.zeroY + 0.01);
  assert.ok(dealBlock.y >= geom.zeroY);

  // Day 06: real zero plots at zeroY without fake bars
  assert.equal(geom.bars[5].blocks.length, 0);
  assert.ok(geom.bars[5].netY !== null && Math.abs(geom.bars[5].netY - geom.zeroY) < 0.01);

  // Day 07: missing amount produces no bar and null netY (not 0)
  assert.equal(geom.bars[6].blocks.length, 0);
  assert.equal(geom.bars[6].netY, null);

  // Previous month dashed line breaks at day 05 -> 2 distinct segments; day 05 is absent from all segments
  assert.equal(geom.previousSegments.length, 2);
  assert.equal(geom.previousPaths.length, 2);
  assert.equal(geom.previousSegments.flat().some(p => p.day === 5), false);
  const day6Prev = geom.previousSegments.flat().find(p => p.day === 6);
  const day7Prev = geom.previousSegments.flat().find(p => p.day === 7);
  assert.ok(day6Prev && Math.abs(day6Prev.y - geom.zeroY) < 0.01);
  assert.ok(day7Prev && day7Prev.y > geom.zeroY);

  // Count mode stays continuous (missing-amount order still counts as 1 order)
  const countGeom = buildTrendChartGeometry(bi.daily, 'count', {width: 600, height: 220, hasPreviousSeries: true});
  assert.equal(countGeom.scale.min, 0);
  assert.equal(countGeom.previousSegments.length, 1);
  assert.equal(countGeom.previousSegments[0].length, 30);
});

test('BI latestActiveMonth strictly respects personal scope ownership and selected currency', () => {
  // Case 1: Member only has USD in 2026-10, colleague has USD in 2026-11, viewing 2026-12 -> 2026-10
  {
    const {data, companyId, mine, other, order, snapshot} = biFixture();
    order('2026-10-15', '100', 'USD', mine);
    order('2026-11-20', '500', 'USD', other);
    const bi = computeOverviewBi(data, companyId, snapshot, member, {month: '2026-12', currency: 'USD'});
    assert.equal(bi.orders.length, 0);
    assert.equal(bi.latestActiveMonth, '2026-10');
  }

  // Case 2: Admin selects USD, has USD in 2026-10, only EUR in 2026-11, viewing 2026-12 -> 2026-10
  {
    const {data, companyId, mine, order, snapshot} = biFixture();
    order('2026-10-12', '100', 'USD', mine);
    order('2026-11-18', '900', 'EUR', mine);
    const bi = computeOverviewBi(data, companyId, snapshot, admin, {month: '2026-12', currency: 'USD'});
    assert.equal(bi.orders.length, 0);
    assert.equal(bi.latestActiveMonth, '2026-10');
    const eurBi = computeOverviewBi(data, companyId, snapshot, admin, {month: '2026-12', currency: 'EUR'});
    assert.equal(eurBi.latestActiveMonth, '2026-11');
  }

  // Case 3: No orders in scope/currency -> null
  {
    const {data, companyId, snapshot} = biFixture();
    const bi = computeOverviewBi(data, companyId, snapshot, admin, {month: '2026-12', currency: 'USD'});
    assert.equal(bi.latestActiveMonth, null);
  }
});

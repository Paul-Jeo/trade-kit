import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dateRange, filterOrders, filterOrdersByStage, summarizeOrders, defaultDateFilter, readDateFilter, saveDateFilter} from './records.ts';
import {columnsFor, addProductColumn, removeProductColumn, setProductField, reorderColumn, today} from '../domain.ts';
import {seed} from '../seed.fixture.ts';
import {createOrder, orderProduct, documentView} from '../documents.ts';
const now = new Date('2026-10-23T23:30:00+08:00');
function order(date: string, number: string) { const data = seed(); const q = createOrder(data.templates[0], data); q.date = date; q.number = number; return q; }
test('date ranges use Beijing calendar days, Monday weeks and month boundaries', () => {
  assert.deepEqual(dateRange(defaultDateFilter, now), ['2026-10-23', '2026-10-23']);
  assert.deepEqual(dateRange({...defaultDateFilter, period: 'week'}, new Date('2026-11-01T00:00:00+08:00')), ['2026-10-26', '2026-11-01']);
  assert.deepEqual(dateRange({...defaultDateFilter, period: 'month'}, new Date('2024-02-15T00:00:00+08:00')), ['2024-02-01', '2024-02-29']);
});
test('local user timezone determines default order dates and date filters at midnight', t => {
  const original = process.env.TZ;
  process.env.TZ = 'Etc/GMT+4';
  try {
    const instant = new Date('2026-06-01T00:30:00+08:00');
    assert.equal(instant.getTimezoneOffset(), 240);
    assert.equal(instant.getDate(), 31);
    assert.equal(instant.getDay(), 0);
    assert.equal(today(instant), '2026-05-31');
    assert.equal(today(instant, 'Asia/Shanghai'), '2026-06-01');
    const week = {...defaultDateFilter, period: 'week' as const};
    const month = {...defaultDateFilter, period: 'month' as const};
    assert.deepEqual(dateRange(defaultDateFilter, instant), ['2026-05-31', '2026-05-31']);
    assert.deepEqual(dateRange(week, instant), ['2026-05-25', '2026-05-31']);
    assert.deepEqual(dateRange(month, instant), ['2026-05-01', '2026-05-31']);

    t.mock.timers.enable({apis: ['Date'], now: instant});
    const data = seed();
    const fresh = createOrder(data.templates[0], data);
    assert.equal(fresh.date, '2026-05-31');
    assert.equal(fresh.number, 'OR-2026053101');
    const qs = [fresh, order('2026-04-30', 'OLD')];
    for (const filter of [defaultDateFilter, week, month]) {
      assert.deepEqual(filterOrders(qs, filter, '', false, instant).map(q => q.number), [fresh.number]);
    }
  } finally { if (original === undefined) delete process.env.TZ; else process.env.TZ = original; }
});
test('records filter order dates inclusively and sort dates then numbers without mutating input', () => {
  const qs = [order('2026-10-22', 'OR-03'), order('2026-10-23', 'OR-01'), order('2026-10-23', 'OR-02')];
  assert.deepEqual(filterOrders(qs, defaultDateFilter, '', false, now).map(q => q.number), ['OR-02', 'OR-01']);
  const range = {...defaultDateFilter, period: 'range' as const, from: '2026-10-22', to: '2026-10-23'};
  assert.deepEqual(filterOrders(qs, range, '', true, now).map(q => q.number), ['OR-03', 'OR-01', 'OR-02']);
  assert.equal(qs[0].number, 'OR-03');
  assert.equal(filterOrders(qs, {...range, from: '2026-10-24'}, '', false, now).length, 0);
});
test('search spans all dates and clearing it restores the selected period', () => {
  const qs = [order('2026-10-22', 'OLD'), order('2026-10-23', 'NEW')]; qs[0].customer = 'Buyer';
  assert.deepEqual(filterOrders(qs, defaultDateFilter, 'buyer', false, now).map(q => q.number), ['OLD']);
  assert.deepEqual(filterOrders(qs, defaultDateFilter, '', false, now).map(q => q.number), ['NEW']);
});
test('date preference persists and blocked or malformed storage falls back to today', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage'); let saved = '';
  try {
    Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: {getItem: () => saved, setItem: (_: string, value: string) => { saved = value; }}});
    assert.deepEqual(readDateFilter(), defaultDateFilter);
    const range = {...defaultDateFilter, period: 'range' as const, from: '2026-10-01', to: '2026-10-10'};
    saveDateFilter(range); assert.deepEqual(readDateFilter(), range);
    saved = '{broken'; assert.deepEqual(readDateFilter(), defaultDateFilter);
    Object.defineProperty(globalThis, 'localStorage', {configurable: true, get() { throw new Error('blocked'); }});
    assert.doesNotThrow(() => saveDateFilter(range)); assert.deepEqual(readDateFilter(), defaultDateFilter);
  } finally { if (original) Object.defineProperty(globalThis, 'localStorage', original); else Reflect.deleteProperty(globalThis, 'localStorage'); }
});
test('shared product columns support upward/downward moves, typed additions and deletion across products and PDF views', () => {
  const q = order('2026-10-23', 'OR-01'), s = q.schemes[0]; s.products = [orderProduct(), orderProduct()];
  delete q.companyTemplate; // Shared column order on existing orders without a company template.
  reorderColumn(s, 'spec', 'image'); assert.equal(columnsFor(s)[1].key, 'spec');
  reorderColumn(s, 'spec', 'price'); assert.equal(columnsFor(s)[7].key, 'spec');
  const before = structuredClone(columnsFor(s)); reorderColumn(s, 'missing', 'image'); assert.deepEqual(columnsFor(s), before);
  for (const type of ['text', 'number', 'date', 'select', 'image'] as const) {
    const c = addProductColumn(s, ' 自填 ', type, [{code: 'a', label: '甲'}]);
    s.products.forEach(p => setProductField(p, c, type === 'select' ? 'a' : 'value'));
    assert.equal(c.label, '自填');
    for (const kind of ['quotation', 'proforma', 'commercial'] as const) assert.deepEqual(columnsFor(documentView(q, kind).schemes[0]), columnsFor(s));
    removeProductColumn(s, c.key); assert.ok(s.products.every(p => !p.extras.some(f => f.columnKey === c.key)));
  }
  removeProductColumn(s, 'name'); assert.ok(columnsFor(s).some(c => c.key === 'name'));
});
test('records list only the current company\'s orders; old orders follow their seller', async () => {
  const {companyOrders} = await import('./records.ts');
  const {upgradeCompanies, newCompany, saveCompany} = await import('../companies.ts');
  const data = saveCompany(upgradeCompanies(seed()), {...newCompany(), id: 'company-x', name: '虚构机械有限公司'});
  const glass = createOrder(data.templates[0], data, 'dongming'), trading = createOrder(data.templates[0], data, 'dongming'), machine = createOrder(data.templates[0], data, 'company-x');
  trading.companyId = 'huawang'; trading.doc!.seller = 'huawang';
  const old = createOrder(data.templates[0], data, 'dongming'); delete old.companyId; old.doc!.seller = 'huawang';
  const quotes = [glass, trading, machine, old, ...data.quotes];
  assert.deepEqual(companyOrders(quotes, 'dongming').map(q => q.id), [glass.id, trading.id, old.id], 'legacy quotations are not orders');
  assert.deepEqual(companyOrders(quotes, 'company-x').map(q => q.id), [machine.id]);
});
test('the remembered company is used unless it was disabled or removed', async () => {
  const {resolveCurrentCompany} = await import('../shared/current-company.ts');
  const {upgradeCompanies, updateCompany} = await import('../companies.ts');
  const data = upgradeCompanies(seed());
  assert.equal(resolveCurrentCompany(data, 'huawang').company?.id, 'dongming');
  assert.deepEqual(resolveCurrentCompany(data, ''), {notice: ''});
  assert.deepEqual(resolveCurrentCompany(data, 'missing'), {notice: '上次用的公司已停用，请重新选择'});
  const disabled = updateCompany(data, 'dongming', p => { p.disabled = true; });
  assert.equal(resolveCurrentCompany(disabled, 'huawang').company, undefined);
  assert.equal(resolveCurrentCompany(disabled, 'huawang').notice, '上次用的公司已停用，请重新选择');
});

test('filterOrdersByStage and summarizeOrders compute exact stage counts, percentages and multi-currency totals', () => {
  const empty = summarizeOrders([]);
  assert.equal(empty.total, 0);
  assert.deepEqual(empty.byStage, {
    quote: {count: 0, pct: 0},
    deal: {count: 0, pct: 0},
    shipping: {count: 0, pct: 0},
  });
  assert.deepEqual(empty.totals, []);
  assert.deepEqual(filterOrdersByStage([], 'quote'), []);

  const makeOrder = (number: string, stage: 'quote' | 'deal' | 'shipping', currency: 'USD' | 'CNY', price: string, qty = '2') => {
    const q = order('2026-10-23', number);
    q.currency = currency;
    q.doc!.stage = stage;
    q.schemes[0].products = [{...orderProduct(), name: `Item ${number}`, quantity: qty, price}];
    return q;
  };

  const q1 = makeOrder('OR-Q1', 'quote', 'USD', '100.25', '2'); // 200.50 USD
  const q2 = makeOrder('OR-D1', 'deal', 'USD', '50.10', '3');  // 150.30 USD
  const q3 = makeOrder('OR-S1', 'shipping', 'CNY', '300.00', '1'); // 300.00 CNY
  const q4 = makeOrder('OR-Q2', 'quote', 'USD', 'invalid-price', '1'); // invalid total skipped safely

  const list = [q1, q2, q3, q4];
  assert.deepEqual(filterOrdersByStage(list, 'all').map(q => q.number), ['OR-Q1', 'OR-D1', 'OR-S1', 'OR-Q2']);
  assert.deepEqual(filterOrdersByStage(list, 'quote').map(q => q.number), ['OR-Q1', 'OR-Q2']);
  assert.deepEqual(filterOrdersByStage(list, 'deal').map(q => q.number), ['OR-D1']);
  assert.deepEqual(filterOrdersByStage(list, 'shipping').map(q => q.number), ['OR-S1']);

  const summary = summarizeOrders(list);
  assert.equal(summary.total, 4);
  assert.deepEqual(summary.byStage, {
    quote: {count: 2, pct: 50},
    deal: {count: 1, pct: 25},
    shipping: {count: 1, pct: 25},
  });
  assert.deepEqual(summary.totals.map(b => ({currency: b.currency, amount: b.amount})), [
    {currency: 'USD', amount: '350.80'},
    {currency: 'CNY', amount: '300.00'},
  ]);

  const quoteOnly = summarizeOrders(filterOrdersByStage(list, 'quote'));
  assert.equal(quoteOnly.total, 2);
  assert.deepEqual(quoteOnly.byStage.quote, {count: 2, pct: 100});
  assert.deepEqual(quoteOnly.totals.map(b => ({currency: b.currency, amount: b.amount})), [
    {currency: 'USD', amount: '200.50'},
  ]);
});

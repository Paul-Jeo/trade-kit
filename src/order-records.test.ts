import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dateRange, filterOrders, defaultDateFilter, readDateFilter, saveDateFilter} from './order-records.ts';
import {seed, columnsFor, addProductColumn, removeProductColumn, setProductField, reorderColumn} from './domain.ts';
import {createOrder, orderProduct, documentView} from './documents.ts';
const now = new Date(2026, 9, 23, 23, 30);
function order(date: string, number: string) { const data = seed(); const q = createOrder(data.templates[0], data); q.date = date; q.number = number; return q; }
test('date ranges use local calendar days, Monday weeks and month boundaries', () => {
  assert.deepEqual(dateRange(defaultDateFilter, now), ['2026-10-23', '2026-10-23']);
  assert.deepEqual(dateRange({...defaultDateFilter, period: 'week'}, new Date(2026, 10, 1)), ['2026-10-26', '2026-11-01']);
  assert.deepEqual(dateRange({...defaultDateFilter, period: 'month'}, new Date(2024, 1, 15)), ['2024-02-01', '2024-02-29']);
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
  const {companyOrders} = await import('./order-records.ts');
  const {upgradeCompanies, newCompany, saveCompany} = await import('./companies.ts');
  const data = saveCompany(upgradeCompanies(seed()), {...newCompany(), id: 'company-x', name: '虚构机械有限公司'});
  const glass = createOrder(data.templates[0], data, 'dongming'), trading = createOrder(data.templates[0], data, 'dongming'), machine = createOrder(data.templates[0], data, 'company-x');
  trading.companyId = 'huawang'; trading.doc!.seller = 'huawang';
  const old = createOrder(data.templates[0], data, 'dongming'); delete old.companyId; old.doc!.seller = 'huawang';
  const quotes = [glass, trading, machine, old, ...data.quotes];
  assert.deepEqual(companyOrders(quotes, 'dongming').map(q => q.id), [glass.id, trading.id, old.id], 'legacy quotations are not orders');
  assert.deepEqual(companyOrders(quotes, 'company-x').map(q => q.id), [machine.id]);
});
test('the remembered company is used unless it was disabled or removed', async () => {
  const {resolveCurrentCompany} = await import('./current-company.ts');
  const {upgradeCompanies, updateCompany} = await import('./companies.ts');
  const data = upgradeCompanies(seed());
  assert.equal(resolveCurrentCompany(data, 'huawang').company?.id, 'dongming');
  assert.deepEqual(resolveCurrentCompany(data, ''), {notice: ''});
  assert.deepEqual(resolveCurrentCompany(data, 'missing'), {notice: '上次用的公司已停用，请重新选择'});
  const disabled = updateCompany(data, 'dongming', p => { p.disabled = true; });
  assert.equal(resolveCurrentCompany(disabled, 'huawang').company, undefined);
  assert.equal(resolveCurrentCompany(disabled, 'huawang').notice, '上次用的公司已停用，请重新选择');
});

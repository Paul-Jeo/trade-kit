import { test } from 'node:test';
import assert from 'node:assert/strict';
import {company, initialWorkspace, today, totals, copyScheme, quoteErrors, createQuote, lineAmount, money, columnsFor, addProductColumn, setProductField, moveColumn, reorderColumn, removeProductColumn} from './domain.ts';
import {seed} from './seed.fixture.ts';

test('fixed fee and discount apply once, per scheme', () => {
  const d = seed(); const s = d.quotes[0].schemes[0];
  assert.equal(totals(s, 'USD').total.toFixed(2), '1800.00');
  const other = copyScheme(s); other.products[0].quantity = '20000';
  assert.equal(totals(other, 'USD').total.toFixed(2), '7050.00');
  assert.equal(s.products[0].quantity, '5000');
  assert.notEqual(other.products[0].id, s.products[0].id);
});
test('sum displayed rounded lines rather than unrounded totals', () => {
  const s = seed().quotes[0].schemes[0];
  s.discount = ''; s.fees = []; s.products[0].price = '0.005'; s.products[0].quantity = '1';
  s.products.push({ ...s.products[0], id: 'other' });
  assert.equal(totals(s, 'USD').total.toFixed(2), '0.02');
});
test('blank unit price never becomes zero; custom numbers never affect totals', () => {
  const q = seed().quotes[0]; const s = q.schemes[0];
  s.extras.push({ id: 'x', label: '装箱数量', type: 'number', value: '999999' });
  assert.equal(totals(s, 'USD').total.toFixed(2), '1800.00');
  s.products[0].price = '';
  assert.equal(lineAmount(s.products[0], 'USD'), null);
  assert.ok(quoteErrors(q).some(x => x.includes('单价')));
  s.products[0].price = '0'; assert.equal(lineAmount(s.products[0], 'USD')?.toFixed(2), '0.00');
});
test('company and template snapshots stay independent', () => {
  const d = seed(); const q = createQuote(d.templates[0], d.company, d.quotes);
  q.company.contact = '本单联系人'; q.template.name = '本单模板';
  assert.equal(d.company.contact, '示例联系人'); assert.notEqual(d.templates[0].name, '本单模板');
});
test('currency precision changes display only, not unit prices', () => {
  const q = seed().quotes[0];
  assert.equal(money('1.5', 'VND'), '2'); assert.equal(q.schemes[0].products[0].price, '0.35');
});
test('unit-only quotes accept empty quantity but require valid price', () => {
  const q = seed().quotes[0]; q.mode = 'unit'; q.schemes[0].products[0].quantity = '';
  assert.deepEqual(quoteErrors(q), []);
});

test('unnamed schemes can preview; new quotes do not invent a scheme name', () => {
  const data = seed(); const q = data.quotes[0]; q.schemes[0].name = '';
  assert.deepEqual(quoteErrors(q), []);
  assert.equal(createQuote(data.templates[0], data.company, []).schemes[0].name, '');
  assert.equal(copyScheme(q.schemes[0]).name, '');
});
test('product columns retain identity and values through reordering, copy and persistence', () => {
  const s = seed().quotes[0].schemes[0];
  const field = addProductColumn(s, '每箱件数', 'number');
  setProductField(s.products[0], field, '24');
  moveColumn(s, columnsFor(s).length - 1, -1);
  const saved = JSON.parse(JSON.stringify(s)); const copy = copyScheme(saved);
  assert.deepEqual(columnsFor(copy), columnsFor(s));
  assert.equal(copy.products[0].extras.find(f => f.columnKey === field.key)?.value, '24');
  assert.equal(totals(copy, 'USD').total.toFixed(2), '1800.00');
  setProductField(copy.products[0], field, '48');
  assert.equal(s.products[0].extras.find(f => f.columnKey === field.key)?.value, '24');
  assert.notEqual(copy.products[0].extras[0].id, s.products[0].extras[0].id);
});

test('drag reorder and custom-field removal preserve unrelated data and calculation fields', () => {
  const s = seed().quotes[0].schemes[0];
  const field = addProductColumn(s, '测试字段', 'number');
  setProductField(s.products[0], field, '24');
  reorderColumn(s, field.key, 'name');
  assert.equal(columnsFor(s)[1].key, field.key);
  assert.equal(s.products[0].extras[0].value, '24');
  removeProductColumn(s, 'price');
  assert.ok(columnsFor(s).some(c => c.key === 'price'));
  removeProductColumn(s, field.key);
  assert.ok(!columnsFor(s).some(c => c.key === field.key));
  assert.equal(s.products[0].extras.length, 0);
  assert.equal(totals(s,'USD').total.toFixed(2), '1800.00');
});

test('a fresh workspace is empty and independently editable', () => {
  const data = initialWorkspace();
  assert.deepEqual(data.companies, []);
  assert.deepEqual(data.companyTemplates, []);
  assert.deepEqual(data.quotes, []);
  assert.ok(Object.values(company).every(v => v === ''));
  assert.deepEqual(data.company, company);
  assert.equal(data.templates[0].name, '经典双栏报价');
  data.company.name = data.templates[0].name = 'edited';
  assert.equal(initialWorkspace().company.name, '');
  assert.equal(initialWorkspace().templates[0].name, '经典双栏报价');
});
test('today uses local calendar dates and supports an explicit time zone', () => {
  const now = new Date('2026-12-31T18:00Z');
  assert.equal(today(now, 'America/New_York'), '2026-12-31');
  assert.equal(today(now, 'Asia/Shanghai'), '2027-01-01');
  assert.equal(today(now), today(now, Intl.DateTimeFormat().resolvedOptions().timeZone));
});

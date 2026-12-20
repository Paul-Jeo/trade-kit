import {test} from 'node:test';
import assert from 'node:assert/strict';
import {type QuoteIssue} from '../domain.ts';
import {seed} from '../seed.fixture.ts';
import {createOrder, documentView, emptyPacking, packingSummary, docTypes} from '../documents.ts';
import {allDocumentIssues} from './export.ts';
import {linkedSections, sectionOf, orderProblems, orderSection, orderIssueTarget, sellerDefaultOpen, tradeDefaultOpen, moreProductColumn, productDefaultOpen, productMoreDefaultOpen, packingDefaultOpen, productQuantity, feeVisible, feeBlurValue, findOrderControl, revealOrderControl} from './disclosure.ts';

const order = () => { const d = seed(); return createOrder(d.templates[0], d); };
const issue = (props: Omit<QuoteIssue, 'message'>): QuoteIssue => ({message: '请填写', ...props});

test('four wizard steps use buyer as the default and accept the legacy seller address', () => {
 assert.deepEqual(linkedSections.map(([key]) => key), ['buyer', 'products', 'terms', 'preview']);
 for (const raw of [undefined, '', 'seller', 'unknown']) assert.equal(orderSection(raw), 'buyer');
 for (const [key] of linkedSections) assert.equal(orderSection(key), key);
 for (const doc of docTypes) assert.equal(orderSection(doc), doc);
});

test('seller, bank and buyer problems share the buyer step; document blanks keep their own page', () => {
 for (const quoteField of ['公司名称', '卖方名称', '甲方名称', '卖方地址', '收款人户名', '银行账号', '开户银行', 'SWIFT', '银行地址', '买方名称', '乙方名称', '买方地址']) {
  assert.equal(sectionOf(issue({quoteField}), 'commercial'), 'buyer');
 }
 assert.equal(sectionOf(issue({}), 'contract'), 'buyer');
 for (const quoteField of ['币种', '贸易术语', '地点', '付款方式', '交货期']) assert.equal(sectionOf(issue({quoteField}), 'proforma'), 'terms');
 assert.equal(sectionOf(issue({groupId: 'scheme', field: '折扣金额'}), 'quotation'), 'terms');
 for (const field of ['name', 'unit', 'hsCode', 'height', 'volume', 'custom']) assert.equal(sectionOf(issue({rowId: 'row', field}), 'packing'), 'products');
 assert.equal(sectionOf(issue({quoteField: '签订地点'}), 'contract'), 'contract');
 assert.equal(sectionOf(issue({quoteField: 'PI 编号'}), 'proforma'), 'proforma');
});

test('buyer pending counts include seller and buyer issues without a seller step', () => {
 const q = order(); q.company.name = '';
 const issues = allDocumentIssues(q);
 const messages = new Set(issues.filter(({view, issue}) => sectionOf(issue, view) === 'buyer').map(({issue}) => issue.message));
 assert.ok(issues.some(({issue}) => orderIssueTarget(issue).area === 'seller'));
 assert.ok(issues.some(({issue}) => orderIssueTarget(issue).area === 'buyer'));
 assert.equal(orderProblems(q).get('buyer'), messages.size);
 assert.equal(orderProblems(q).has('seller' as never), false);
 for (const type of docTypes) assert.equal(orderProblems(q).get(type), issues.filter(({view}) => view === type).length);
});

test('seller opens for the old address or missing requirements; optional empty values do not add requirements', () => {
 const q = order();
 assert.equal(sellerDefaultOpen(q), false);
 assert.equal(sellerDefaultOpen(q, true), true);
 q.doc!.bank!.account = '';
 assert.equal(sellerDefaultOpen(q), false);
 assert.equal(sellerDefaultOpen(q, false, [issue({quoteField: '银行账号'})]), true);
 q.company.name = ' ';
 assert.equal(sellerDefaultOpen(q), true);
 assert.equal(tradeDefaultOpen(q), false);
 assert.equal(tradeDefaultOpen(q, [issue({quoteField: '付款方式'})]), true);
 assert.equal(tradeDefaultOpen(q, [issue({quoteField: '签订地点'})]), false);
});

test('incomplete and newly added or copied products open; complete products fold, including a zero price', () => {
 const q = order(), p = q.schemes[0].products[0];
 const issues = () => allDocumentIssues(q).map(({issue}) => issue);
 assert.equal(productDefaultOpen(p, issues()), true);
 p.name = '玻璃瓶'; p.quantity = '100'; p.price = '0';
 assert.equal(productDefaultOpen(p, issues()), false);
 assert.equal(productDefaultOpen(p, issues(), true), true);
 const copied = {...structuredClone(p), id: 'copy'};
 assert.equal(productDefaultOpen(copied, issues(), true), true);
 assert.equal(productDefaultOpen(p, [issue({rowId: 'other', field: 'name'})]), false);
 p.price = '0.1234567';
 assert.equal(productDefaultOpen(p, issues()), true);
 p.quoteOnly = true;
 assert.equal(productDefaultOpen(p, issues()), true);
});

test('more content keeps filled custom values in view and opens for specs, HS codes or pending extras', () => {
 const q = order(), p = q.schemes[0].products[0];
 assert.equal(productMoreDefaultOpen(p, []), false);
 for (const key of ['image', 'name', 'model', 'quantity', 'price']) assert.equal(moreProductColumn(p, {key, label: key}), false);
 for (const key of ['spec', 'hs']) assert.equal(moreProductColumn(p, {key, label: key}), true);
 const column = {key: 'custom', label: '颜色', type: 'text' as const};
 assert.equal(moreProductColumn(p, column), true);
 p.extras.push({id: 'extra', columnKey: 'custom', label: '颜色', type: 'text', value: '蓝色'});
 assert.equal(moreProductColumn(p, column), false);
 p.spec = '500 ml'; assert.equal(productMoreDefaultOpen(p, []), true);
 p.spec = ''; p.hsCode = '7010'; assert.equal(productMoreDefaultOpen(p, []), true);
 p.hsCode = '';
 assert.equal(productMoreDefaultOpen(p, [issue({rowId: p.id, field: 'custom'})]), true);
 assert.equal(productMoreDefaultOpen(p, [issue({rowId: p.id, field: 'height'})]), false);
 assert.equal(productMoreDefaultOpen(p, [issue({rowId: 'other', field: 'custom'})]), false);
 p.extras[0].value = ''; p.extras[0].required = true;
 const issues = allDocumentIssues(q).map(({issue}) => issue);
 assert.equal(productDefaultOpen(p, issues), true);
 assert.equal(productMoreDefaultOpen(p, issues), true);
});

test('packing ignores packaging names and opens only for numeric content or pending packing values', () => {
 const p = order().schemes[0].products[0];
 p.packing = undefined;
 assert.equal(packingDefaultOpen(p, []), false);
 for (const packing of ['', '纸箱', '木箱', '托盘']) {
  p.packing = {...emptyPacking(), packing};
  assert.equal(packingDefaultOpen(p, []), false);
 }
 for (const field of ['perCarton', 'netPerCarton', 'grossPerCarton', 'length', 'width', 'height', 'cartons', 'netWeight', 'grossWeight', 'volume'] as const) {
  for (const value of ['0', '12.5']) {
   p.packing = {...emptyPacking(), [field]: value};
   assert.equal(packingDefaultOpen(p, []), true, `${field}: ${value}`);
  }
  p.packing = {...emptyPacking(), [field]: ' '};
  assert.equal(packingDefaultOpen(p, []), false);
 }
 p.packing = emptyPacking();
 for (const field of ['packing', 'perCarton', 'netPerCarton', 'grossPerCarton', 'length', 'width', 'height', 'cartons', 'netWeight', 'grossWeight', 'volume']) {
  assert.equal(packingDefaultOpen(p, [issue({rowId: p.id, field})]), true);
  assert.equal(packingDefaultOpen(p, [issue({rowId: 'other', field})]), false);
 }
 assert.equal(packingDefaultOpen(p, [issue({rowId: p.id, field: 'name'})]), false);
});

test('product summary quantities use the same thousands separators as totals', () => {
 const q = order(), p = q.schemes[0].products[0];
 for (const [value, expected] of [['76580', '76,580'], ['1234567.25', '1,234,567.25'], ['100', '100'], ['', '—'], ['invalid', 'invalid']]) {
  assert.equal(productQuantity(value), expected);
  if (value && value !== 'invalid') {
   p.quantity = value;
   assert.equal(`${productQuantity(value)} ${p.unit}`, packingSummary(q).totals.quantity);
  }
 }
});

test('empty costs fold, while zero and invalid stored costs remain visible', () => {
 for (const value of [undefined, '']) assert.equal(feeVisible(value), false);
 for (const value of [' ', '\t\n', 'invalid', '-1', ' 10 ']) assert.equal(feeVisible(value), true);
 assert.equal(feeVisible('0'), true);
 assert.equal(feeVisible('100'), true);
 assert.equal(feeVisible('', true), true);
});

test('leaving blank optional costs clears stored whitespace before folding', () => {
 const q = order(), s = q.schemes[0];
 for (const key of ['discount', 'freight', 'insurance'] as const) {
  for (const value of [' ', '\t\n', '\u3000']) {
   s[key] = value;
   assert.equal(feeVisible(s[key]), true);
   assert.ok(allDocumentIssues(q).some(({issue}) => issue.groupId === s.id));
   s[key] = feeBlurValue(s[key]);
   assert.equal(s[key], '');
   assert.equal(feeVisible(s[key]), false);
   assert.equal(allDocumentIssues(q).some(({issue}) => issue.groupId === s.id && !issue.rowId), false);
  }
 }
 for (const value of ['', '0', '12.5', 'invalid', '-1', ' 10 ']) assert.equal(feeBlurValue(value), value);
});

test('other fee rows clear whitespace without discarding amounts or hiding incomplete rows', () => {
 const q = order(), s = q.schemes[0];
 s.fees = [{id: 'other-fee', name: '物流费', amount: ' \t'}];
 s.fees[0].amount = feeBlurValue(s.fees[0].amount);
 assert.equal(s.fees[0].amount, '');
 assert.equal(s.fees.length, 1);
 assert.ok(allDocumentIssues(q).some(({issue}) => issue.field === '费用 1'));
 s.fees[0].amount = feeBlurValue('0');
 assert.equal(allDocumentIssues(q).some(({issue}) => issue.field === '费用 1'), false);
 assert.equal(feeBlurValue('物流费'), '物流费');
 assert.equal(feeBlurValue(' \t'), '');
});

test('default disclosure calculations leave the order and all document views unchanged', () => {
 const q = order(), before = structuredClone(q), views = docTypes.map(t => documentView(q, t));
 const issues = allDocumentIssues(q).map(({issue}) => issue);
 sellerDefaultOpen(q); tradeDefaultOpen(q);
 for (const p of q.schemes[0].products) { productDefaultOpen(p, issues); productMoreDefaultOpen(p, issues); packingDefaultOpen(p, issues); }
 assert.deepEqual(q, before);
 assert.deepEqual(docTypes.map(t => documentView(q, t)), views);
});

// A small DOM fixture exercises target selection without a browser dependency.
class ElementFixture {
 tagName: string; parentElement: ElementFixture | null = null; children: ElementFixture[] = []; open = false;
 dataset: Record<string, string> = {}; firstChild: {textContent: string} | null = null;
 constructor(tag: string, data: Record<string, string> = {}, text?: string) { this.tagName = tag.toUpperCase(); this.dataset = data; if (text !== undefined) this.firstChild = {textContent: text}; }
 add(...children: ElementFixture[]) { for (const child of children) { child.parentElement = this; this.children.push(child); } return this; }
 matches(selector: string): boolean {
  if (selector === '[data-row-id]') return this.dataset.rowId !== undefined;
  if (selector === '[data-field]') return this.dataset.field !== undefined;
  const area = selector.match(/^\[data-order-area="(.*)"\]$/)?.[1];
  if (area) return this.dataset.orderArea === area;
  return selector.split(',').some(tag => this.tagName === tag.toUpperCase());
 }
 querySelectorAll(selector: string): ElementFixture[] { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
 querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
}
const el = (tag: string, data: Record<string, string> = {}) => new ElementFixture(tag, data);
const control = (label: string) => el('label').add(new ElementFixture('span', {}, label), el('input'));
const find = (root: ElementFixture, props: Omit<QuoteIssue, 'message'>) => findOrderControl(root as unknown as ParentNode, issue(props)) as unknown as ElementFixture;

test('locate distinguishes seller, bank and buyer controls with repeated labels', () => {
 const sellerName = control('公司名称'), sellerAddress = control('地址'), bank = control('银行账号'), buyerName = control('买方名称'), buyerAddress = control('地址');
 const seller = el('details', {orderArea: 'seller'}).add(sellerName, sellerAddress, bank);
 const root = el('div').add(seller, el('div', {orderArea: 'buyer'}).add(buyerName, buyerAddress));
 for (const [quoteField, expected] of [['甲方名称', sellerName], ['卖方地址', sellerAddress], ['银行账号', bank], ['乙方名称', buyerName], ['买方地址', buyerAddress]] as const) {
  assert.equal(find(root, {quoteField}), expected.children[1]);
 }
 assert.equal(find(root, {}), sellerName.children[1]);
 assert.equal(orderIssueTarget(issue({quoteField: 'SWIFT'})).area, 'seller');
});

test('locate opens every nested product, more-content, packing and manual-total disclosure', () => {
 for (const field of ['spec', 'hsCode', 'custom', 'unit', 'length', 'width', 'height', 'volume']) {
  const input = el('input', {field});
  const inner = el('details').add(el('label').add(input));
  const packing = el('details').add(inner);
  const card = el('details').add(packing);
  const row = el('section', {rowId: 'row'}).add(card);
  const otherInput = el('input', {field});
  const root = el('div').add(el('section', {rowId: 'other'}).add(otherInput), row);
  const target = find(root, {rowId: 'row', field});
  assert.equal(target, input);
  revealOrderControl(target as unknown as HTMLElement);
  assert.ok(card.open && packing.open && inner.open);
  assert.equal(find(root, {rowId: 'missing', field}), null);
 }
});

test('locate finds trade inputs and opens their disclosure, including custom trade terms', () => {
 const terms = ['付款方式', '交货期', '地点', '贸易术语'].map(control);
 const trade = el('details', {orderArea: 'trade'}).add(...terms);
 const root = el('div').add(trade);
 for (const field of terms) {
  const target = find(root, {quoteField: field.children[0].firstChild!.textContent});
  assert.equal(target, field.children[1]);
  revealOrderControl(target as unknown as HTMLElement);
  assert.equal(trade.open, true); trade.open = false;
 }
 trade.children = [control('自填贸易术语与地点')];
 assert.equal(find(root, {quoteField: '地点'}), trade.children[0].children[1]);
});

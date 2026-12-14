import {docTypeNames, validDecimal, type DocType, type Product, type ProductColumn, type Quote, type QuoteIssue} from './domain.ts';
import {Decimal} from 'decimal.js';
import {allDocumentIssues} from './order-export.ts';
import {docTypes} from './documents.ts';

export type Section = 'buyer' | 'products' | 'terms' | 'preview' | DocType;
export const linkedSections: [Section, string][] = [['buyer', '买方信息'], ['products', '产品明细'], ['terms', '条款与费用'], ['preview', '预览与导出']];
const sellerFields = ['公司名称', '卖方名称', '甲方名称', '卖方地址', '收款人户名', '银行账号', '开户银行', 'SWIFT', '银行地址'];
const tradeFields = ['币种', '贸易术语', '贸易术语与地点', '自填贸易术语与地点', '地点', '付款方式', '交货期'];
const packingFields = ['packing', 'perCarton', 'netPerCarton', 'grossPerCarton', 'length', 'width', 'height', 'cartons', 'netWeight', 'grossWeight', 'volume'];

export function sectionOf(issue: QuoteIssue, kind: DocType): Section {
  if (issue.rowId || issue.quoteField === '产品') return 'products';
  const field = issue.quoteField ?? issue.field ?? '';
  if (sellerFields.includes(field) || ['买方名称', '乙方名称', '买方地址', '订单编号', '订单日期'].includes(field)) return 'buyer';
  if (tradeFields.includes(field) || issue.groupId && !issue.rowId) return 'terms';
  if (!issue.quoteField) return 'buyer';
  return kind;
}

// A shared field counts once in the active steps. Document badges always show their own totals.
export function orderProblems(q: Quote, activeDocuments: readonly DocType[] = docTypes, issues = allDocumentIssues(q)) {
  const found = new Map<Section, Set<string>>();
  const totals = new Map<DocType, number>(docTypes.map(type => [type, 0]));
  for (const {view, issue} of issues) {
    totals.set(view, (totals.get(view) ?? 0) + 1);
    if (!activeDocuments.includes(view)) continue;
    const section = sectionOf(issue, view);
    found.set(section, (found.get(section) ?? new Set()).add(issue.message));
  }
  const counts = new Map([...found].map(([key, messages]) => [key, messages.size]));
  for (const [type, count] of totals) counts.set(type, count);
  return counts;
}

export const documentSections: [DocType, string][] = docTypes.map(type => [type, docTypeNames[type]]);

export function orderSection(raw?: string): Section {
  return [...linkedSections, ...documentSections].find(([key]) => key === raw)?.[0] ?? 'buyer';
}

export function orderIssueTarget(issue: QuoteIssue) {
  const field = issue.quoteField ?? issue.field ?? '公司名称';
  const label = field === '乙方名称' ? '买方名称' : field === '买方地址' || field === '卖方地址' ? '地址' : ['卖方名称', '甲方名称'].includes(field) ? '公司名称' : field;
  const area = !issue.rowId && (sellerFields.includes(field) || !issue.quoteField && !issue.field && !issue.groupId) ? 'seller' : ['买方名称', '乙方名称', '买方地址'].includes(field) ? 'buyer' : tradeFields.includes(field) ? 'trade' : '';
  return {field: issue.field ?? field, label, area};
}

export function sellerDefaultOpen(q: Quote, legacy = false, issues = allDocumentIssues(q).map(({issue}) => issue)) {
  return legacy || !q.company.name.trim() || issues.some(issue => orderIssueTarget(issue).area === 'seller');
}
export function tradeDefaultOpen(q: Quote, issues = allDocumentIssues(q).map(({issue}) => issue)) {
  return issues.some(issue => orderIssueTarget(issue).area === 'trade');
}
export function moreProductColumn(p: Product, c: ProductColumn) {
  return ['spec', 'hs'].includes(c.key) || !!c.type && !p.extras.find(f => f.columnKey === c.key)?.value.trim();
}
export function productDefaultOpen(p: Product, issues: QuoteIssue[], added = false) {
  return added || issues.some(issue => issue.rowId === p.id);
}
export function productMoreDefaultOpen(p: Product, issues: QuoteIssue[]) {
  return !!(p.spec.trim() || p.hsCode?.trim()) || issues.some(issue => issue.rowId === p.id && !['name', 'model', 'quantity', 'unit', 'price', ...packingFields].includes(issue.field ?? ''));
}
export function packingDefaultOpen(p: Product, issues: QuoteIssue[]) {
  return Object.entries(p.packing ?? {}).some(([key, value]) => key !== 'packing' && !!value.trim()) || issues.some(issue => issue.rowId === p.id && packingFields.includes(issue.field ?? ''));
}
export function productQuantity(value: string) {
  return validDecimal(value, true) ? new Decimal(value).toFixed().replace(/^\d+/, n => n.replace(/\B(?=(\d{3})+$)/g, ',')) : value || '—';
}
export function feeVisible(value?: string, added = false) { return added || !!value; }
export function feeBlurValue(value: string) { return value.trim() ? value : ''; }

// Open every ancestor, including manual packing totals, before scrolling and focusing.
export function revealOrderControl(target: HTMLElement) {
  for (let parent = target.parentElement; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS') (parent as HTMLDetailsElement).open = true;
}
export function findOrderControl(root: ParentNode, issue: QuoteIssue): HTMLElement | null {
  const {field, label, area} = orderIssueTarget(issue);
  const row = issue.rowId ? [...root.querySelectorAll<HTMLElement>('[data-row-id]')].find(el => el.dataset.rowId === issue.rowId) : null;
  if (issue.rowId && !row) return null;
  const scope = row ?? (area ? root.querySelector(`[data-order-area="${area}"]`) : root) ?? root;
  const cell = row ? [...row.querySelectorAll<HTMLElement>('[data-field]')].find(el => el.dataset.field === field) : null;
  if (cell) return cell.matches('input,textarea,select') ? cell : cell.querySelector<HTMLElement>('input,textarea,select');
  const labels = [...scope.querySelectorAll('label')];
  const text = (el: Element) => el.querySelector('span')?.firstChild?.textContent?.trim() ?? '';
  const match = labels.find(el => text(el) === label) ?? labels.find(el => text(el).startsWith(label)) ?? (['地点', '贸易术语与地点'].includes(label) ? labels.find(el => text(el) === '自填贸易术语与地点') : null);
  return match?.querySelector<HTMLElement>('input,textarea,select') ?? null;
}

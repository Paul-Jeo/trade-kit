import {today, totals, type Quote} from '../domain.ts';
import {orderCompanyId} from '../companies.ts';
import {orderRecordView} from '../documents.ts';
import {addAmount, currencyBuckets, type CurrencyBucket, type CurrencyTotals} from '../shared/currency-metrics.ts';
import {orderStage, type Stage} from './stage.ts';

export type RecordStageFilter = 'all' | Stage;
export type OrdersSummary = {
  total: number;
  byStage: Record<Stage, {count: number; pct: number}>;
  totals: CurrencyBucket[];
};
export type DateFilter = {period: 'today' | 'week' | 'month' | 'all' | 'range'; from: string; to: string};
export const defaultDateFilter: DateFilter = {period: 'today', from: '', to: ''};
const key = 'trade-kit-record-dates';
export function readDateFilter(): DateFilter {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (v && ['today', 'week', 'month', 'all', 'range'].includes(v.period) && typeof v.from === 'string' && typeof v.to === 'string' && [v.from, v.to].every(d => !d || /^\d{4}-\d{2}-\d{2}$/.test(d))) return v;
  } catch { /* storage may be blocked */ }
  return {...defaultDateFilter};
}
export function saveDateFilter(value: DateFilter) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage may be blocked */ } }
const dateText = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
export function dateRange(filter: DateFilter, now = new Date()): [string, string] {
  if (filter.period === 'all') return ['', ''];
  if (filter.period === 'range') return [filter.from, filter.to];
  const start = new Date(`${today(now)}T00:00:00Z`), end = new Date(start);
  if (filter.period === 'week') {
    start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
    end.setTime(start.getTime());
    end.setUTCDate(end.getUTCDate() + 6);
  }
  if (filter.period === 'month') { start.setUTCDate(1); end.setUTCMonth(end.getUTCMonth() + 1, 0); }
  return [dateText(start), dateText(end)];
}
export function filterOrders(quotes: Quote[], filter: DateFilter, search: string, oldest = false, now = new Date()) {
  const query = search.trim().toLowerCase(), [from, to] = dateRange(filter, now);
  return quotes.filter(q => q.docType === 'order').filter(q => query
    ? `${q.number} ${q.customer} ${q.doc?.label ?? ''} ${q.schemes[0].products.map(p => p.name).join(' ')}`.toLowerCase().includes(query)
    : (!from || q.date >= from) && (!to || q.date <= to))
    .sort((a, b) => (a.date.localeCompare(b.date) || a.number.localeCompare(b.number)) * (oldest ? 1 : -1));
}
// Records show only the current company's orders.
export const companyOrders = (quotes: Quote[], companyId: string) => quotes.filter(q => q.docType === 'order' && orderCompanyId(q) === companyId);

export function filterOrdersByStage(orders: readonly Quote[], stage: RecordStageFilter): Quote[] {
  if (stage === 'all') return [...orders];
  return orders.filter(q => (orderStage(q) ?? 'quote') === stage);
}

export function summarizeOrders(orders: readonly Quote[]): OrdersSummary {
  const counts: Record<Stage, number> = {quote: 0, deal: 0, shipping: 0};
  const moneyTotals: CurrencyTotals = new Map();
  for (const q of orders) {
    const stage = orderStage(q) ?? 'quote';
    counts[stage] += 1;
    const scheme = orderRecordView(q).schemes?.[0];
    if (scheme) {
      const currency = q.currency || 'USD';
      const t = totals(scheme, currency);
      if (!t.invalid && t.total.isFinite()) addAmount(moneyTotals, currency, t.total);
    }
  }
  const total = orders.length;
  const pct = (count: number) => (total > 0 ? Math.round((count / total) * 100) : 0);
  return {
    total,
    byStage: {
      quote: {count: counts.quote, pct: pct(counts.quote)},
      deal: {count: counts.deal, pct: pct(counts.deal)},
      shipping: {count: counts.shipping, pct: pct(counts.shipping)},
    },
    totals: currencyBuckets(moneyTotals),
  };
}

const CURRENT = 'trade-kit-current-order';
export function currentOrderId(quotes: Quote[]) {
  let saved = ''; try { saved = localStorage.getItem(CURRENT) ?? ''; } catch { /* storage may be blocked */ }
  return quotes.find(q => q.id === saved && q.docType === 'order')?.id ?? quotes.find(q => q.docType === 'order')?.id ?? '';
}
export const rememberOrder = (id: string) => { try { localStorage.setItem(CURRENT, id); } catch { /* storage may be blocked */ } };

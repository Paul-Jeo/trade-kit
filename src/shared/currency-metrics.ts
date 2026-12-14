import Decimal from 'decimal.js';
import {money, totals, type OrderStage, type Quote} from '../domain.ts';
import {documentView} from '../documents.ts';

export type CurrencyBucket = {currency: string; amount: string; raw: Decimal};
export type CurrencyTotals = Map<string, Decimal>;

/**
 * Compute an order's authoritative monetary total strictly according to the given stage:
 * - quote stage: full quotation view (all quoted items)
 * - deal / shipping stage: proforma view (purchased items only; returns null when no purchased items remain)
 */
export function stageAmount(q: Quote, stage: OrderStage): Decimal | null {
  const view = documentView(q, stage === 'quote' ? 'quotation' : 'proforma');
  const s = view.schemes?.[0];
  if (!s || !s.products.length) return null;
  const t = totals(s, q.currency || 'USD');
  if (t.invalid || !t.total.isFinite()) return null;
  return t.total;
}

export function addAmount(map: CurrencyTotals, currency: string, amount: Decimal | null) {
  if (amount !== null) map.set(currency, (map.get(currency) ?? new Decimal(0)).plus(amount));
}

export function currencyBuckets(map: CurrencyTotals): CurrencyBucket[] {
  return [...map.entries()]
    .sort((a, b) => b[1].comparedTo(a[1]) || a[0].localeCompare(b[0]))
    .map(([currency, raw]) => ({currency, raw, amount: money(raw, currency)}));
}

export function formatCurrencyBuckets(buckets: readonly CurrencyBucket[]): string {
  if (!buckets.length) return '0';
  return buckets.map(b => `${b.currency} ${b.amount}`).join(' · ');
}

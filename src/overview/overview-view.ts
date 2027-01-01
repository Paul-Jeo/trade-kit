/**
 * Pure view-model helpers for Overview BI (Scheme B).
 * Keeps formatting, axis scaling, filtering, and calendar option generation
 * testable in Node without DOM dependencies.
 */
import type Decimal from 'decimal.js';
import {isCrmDate} from '../crm-domain.ts';
import {money, type OrderStage, type Quote} from '../domain.ts';
import {companyOrders, type OverviewBi, type OverviewBiOrder} from '../overview-domain.ts';

export type OverviewUnit = 'amount' | 'count';
export type OverviewWorkTab = 'orders' | 'customers';
export type OverviewCrmTab = 'volume' | 'tags';
export type OverviewOrderTab = 'all' | 'missing';

export type OverviewMonthOption = {
  value: string;
  label: string;
};

export type OverviewOrderFilter = {
  day: string | null;
  stage: OrderStage | null;
  onlyMissing: boolean;
};

export type OverviewMoMDelta = {
  rate: number | null;
  direction: 'up' | 'down' | null;
};

export type OverviewBiCustomer = NonNullable<OverviewBi['crm']>['customers'][number];

function shiftMonth(month: string, delta: number): string {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + delta);
  return d.toISOString().slice(0, 7);
}

export function formatMonthLabel(month: string): string {
  const [y, m] = month.split('-');
  if (!y || !m) return month;
  return `${y} 年 ${Number(m)} 月`;
}

export function formatShortMonthDay(date: string): string {
  if (!isCrmDate(date)) return date || '未设日期';
  const [, m, d] = date.split('-');
  return `${Number(m)}月${Number(d)}日`;
}

export function overviewMonthOptions(
  quotes: readonly Quote[],
  companyId: string,
  currentMonth: string,
  selectedMonth?: string,
): OverviewMonthOption[] {
  const months = new Set<string>();
  const base = /^\d{4}-\d{2}$/.test(currentMonth) ? currentMonth : '2026-12';
  for (let i = 0; i < 6; i++) months.add(shiftMonth(base, -i));
  if (selectedMonth && /^\d{4}-\d{2}$/.test(selectedMonth)) months.add(selectedMonth);
  for (const q of companyOrders(quotes, companyId)) {
    if (isCrmDate(q.date)) months.add(q.date.slice(0, 7));
  }
  return [...months]
    .sort((a, b) => b.localeCompare(a))
    .map(value => ({value, label: formatMonthLabel(value)}));
}

export function filterOverviewOrders(
  orders: readonly OverviewBiOrder[],
  filter: OverviewOrderFilter,
): OverviewBiOrder[] {
  return orders.filter(order => {
    if (filter.day && order.date !== filter.day) return false;
    if (filter.stage && order.stage !== filter.stage) return false;
    if (filter.onlyMissing && order.issueCount <= 0) return false;
    return true;
  });
}

export function splitMoneyParts(amount: Decimal | null, currency: string): {integer: string; fraction: string | null} | null {
  if (amount === null) return null;
  const formatted = money(amount, currency);
  const dot = formatted.indexOf('.');
  if (dot < 0) return {integer: formatted, fraction: null};
  return {integer: formatted.slice(0, dot), fraction: formatted.slice(dot)};
}

export function computeMoMDelta(
  current: Pick<OverviewBi['monthTotals'], 'count' | 'amount'>,
  previous: Pick<OverviewBi['previousTotals'], 'count' | 'amount'>,
  unit: OverviewUnit,
): OverviewMoMDelta {
  if (unit === 'count') {
    if (previous.count <= 0) return {rate: null, direction: null};
    const rate = ((current.count - previous.count) / previous.count) * 100;
    return {rate, direction: rate >= 0 ? 'up' : 'down'};
  }
  if (current.amount === null || previous.amount === null || previous.amount.isZero()) {
    return {rate: null, direction: null};
  }
  const curNum = current.amount.toNumber();
  const prevNum = previous.amount.toNumber();
  if (!Number.isFinite(curNum) || !Number.isFinite(prevNum) || prevNum === 0) {
    return {rate: null, direction: null};
  }
  const rate = ((curNum - prevNum) / Math.abs(prevNum)) * 100;
  return {rate, direction: rate >= 0 ? 'up' : 'down'};
}

export function dayPositiveAmount(amount: Decimal | null): number {
  if (amount === null) return 0;
  const val = amount.toNumber();
  return Number.isFinite(val) && val > 0 ? val : 0;
}

export function computeChartScale(
  daily: OverviewBi['daily'],
  unit: OverviewUnit,
): {step: number; max: number} {
  let peak = 0;
  for (const d of daily) {
    if (unit === 'count') {
      peak = Math.max(peak, d.count, d.previous?.count ?? 0);
    } else {
      const stageSum = d.stages.reduce((acc, s) => acc + dayPositiveAmount(s.amount), 0);
      peak = Math.max(peak, stageSum, dayPositiveAmount(d.amount), dayPositiveAmount(d.previous?.amount ?? null));
    }
  }
  if (peak <= 0) return {step: 1, max: 4};
  if (unit === 'count') {
    const step = Math.max(1, Math.ceil(peak / 4));
    return {step, max: step * 4};
  }
  const raw = peak / 4;
  const scale = 10 ** Math.floor(Math.log10(raw));
  const nice = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(n => n * scale * 4 >= peak) ?? 10;
  const step = nice * scale;
  return {step, max: step * 4};
}

export function formatCompactAxis(value: number): string {
  if (value === 0) return '0';
  if (value >= 1_000_000) {
    const m = value / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (value >= 1_000) {
    const k = value / 1_000;
    return `${Number.isInteger(k) ? k : k.toFixed(1)}k`;
  }
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function buildMonotonePath(points: readonly {x: number; y: number}[]): string {
  if (!points.length) return '';
  if (points.length === 1) return `M${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  let d = `M${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  const tangent = (j: number) => {
    const prev = points[j - 1]?.y ?? points[j].y;
    const next = points[j + 1]?.y ?? points[j].y;
    const s = points[j].y - prev;
    const u = next - points[j].y;
    return s * u > 0 ? (2 * s * u) / (s + u) : 0;
  };
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const dx = (b.x - a.x) / 3;
    const c1x = a.x + dx;
    const c1y = a.y + tangent(i - 1) / 3;
    const c2x = b.x - dx;
    const c2y = b.y - tangent(i) / 3;
    d += ` C${c1x.toFixed(2)} ${c1y.toFixed(2)} ${c2x.toFixed(2)} ${c2y.toFixed(2)} ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
  }
  return d;
}

export function priorityCustomersOf(crm: OverviewBi['crm']): OverviewBiCustomer[] {
  if (!crm) return [];
  const rank = (c: OverviewBiCustomer) => {
    if (c.mustReply) return 0;
    if (c.dueFollowup) return 1;
    if (c.silentActivate) return 2;
    if (c.tier === 'A') return 3;
    return 4;
  };
  return crm.customers
    .filter(c => c.mustReply || c.dueFollowup || c.silentActivate || c.tier === 'A')
    .slice()
    .sort((a, b) => rank(a) - rank(b) || Number(b.tier === 'A') - Number(a.tier === 'A') || (a.name || '').localeCompare(b.name || '', 'zh-CN'));
}

export function customerPrimaryStageLabel(
  crm: OverviewBi['crm'],
  customerId: string,
): string {
  if (!crm) return '暂无商机';
  for (const col of crm.byStage) {
    if (col.opportunities.some(o => o.customerId === customerId && o.isPrimary)) {
      return col.label;
    }
  }
  for (const col of crm.byStage) {
    if (col.opportunities.some(o => o.customerId === customerId)) {
      return col.label;
    }
  }
  return '暂无商机';
}

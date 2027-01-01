/**
 * Pure view-model helpers for Overview BI (Scheme B).
 * Keeps formatting, signed axis scaling, segmented curve & stacked bar geometry,
 * filtering, and calendar option generation testable in Node without DOM dependencies.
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

export type ChartScale = {
  min: number;
  max: number;
  step: number;
  ticks: number[];
};

export type ChartBarBlock = {
  stage: OrderStage;
  y: number;
  height: number;
  value: number;
};

export type ChartDayGeometry = {
  day: number;
  date: string;
  cx: number;
  netY: number | null;
  blocks: ChartBarBlock[];
};

export type ChartPreviousPoint = {
  day: number;
  date: string;
  x: number;
  y: number;
  value: number;
};

export type TrendChartGeometry = {
  scale: ChartScale;
  leftPad: number;
  topPad: number;
  baseY: number;
  rightX: number;
  dx: number;
  dy: number;
  zeroY: number;
  barWidth: number;
  bars: ChartDayGeometry[];
  previousSegments: ChartPreviousPoint[][];
  previousPaths: string[];
  previousIsolatedDots: ChartPreviousPoint[];
};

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

export function finiteAmount(amount: Decimal | null): number | null {
  if (amount === null) return null;
  const val = amount.toNumber();
  return Number.isFinite(val) ? val : null;
}

/**
 * Resolve a previous-month day's plotted value:
 * - No calendar day in prior month (`null`) -> gap (`null`)
 * - Amount mode with orders present but all amounts missing (`count > 0 && amount === null`) -> gap (`null`, NEVER 0)
 * - Real zero amount (`amount === 0`) or empty day (`count === 0`) -> `0`
 * - Positive or negative net amount -> signed numeric value
 */
export function previousDayPlotValue(
  previous: OverviewBi['daily'][number]['previous'],
  unit: OverviewUnit,
): number | null {
  if (!previous) return null;
  if (unit === 'count') return previous.count;
  if (previous.count === 0) return 0;
  return finiteAmount(previous.amount);
}

const NICE_MULTIPLIERS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10] as const;

export function computeChartScale(
  daily: OverviewBi['daily'],
  unit: OverviewUnit,
): ChartScale {
  let maxVal = 0;
  let minVal = 0;
  for (const d of daily) {
    const prevVal = previousDayPlotValue(d.previous, unit);
    if (prevVal !== null) {
      if (prevVal > maxVal) maxVal = prevVal;
      if (prevVal < minVal) minVal = prevVal;
    }
    if (unit === 'count') {
      if (d.count > maxVal) maxVal = d.count;
      continue;
    }
    let posSum = 0;
    let negSum = 0;
    for (const s of d.stages) {
      const v = finiteAmount(s.amount);
      if (v === null) continue;
      if (v > 0) posSum += v;
      else if (v < 0) negSum += v;
    }
    const net = finiteAmount(d.amount);
    maxVal = Math.max(maxVal, posSum, net ?? 0);
    minVal = Math.min(minVal, negSum, net ?? 0);
  }

  if (minVal >= 0) {
    if (maxVal <= 0) {
      return {min: 0, max: 4, step: 1, ticks: [0, 1, 2, 3, 4]};
    }
    if (unit === 'count') {
      const step = Math.max(1, Math.ceil(maxVal / 4));
      return {min: 0, max: step * 4, step, ticks: [0, step, step * 2, step * 3, step * 4]};
    }
    const scale = 10 ** Math.floor(Math.log10(maxVal / 4));
    const nice = NICE_MULTIPLIERS.find(n => n * scale * 4 >= maxVal) ?? 10;
    const step = nice * scale;
    return {min: 0, max: step * 4, step, ticks: [0, step, step * 2, step * 3, step * 4]};
  }

  const posExtent = Math.max(0, maxVal);
  const negExtent = Math.abs(minVal);
  const span = posExtent + negExtent;
  let exponent = Math.floor(Math.log10(span / 4));
  let step = 10 ** exponent;
  let posSteps = Math.ceil(posExtent / step);
  let negSteps = Math.max(1, Math.ceil(negExtent / step));

  let found = false;
  for (let pass = 0; pass < 3 && !found; pass++) {
    const base = 10 ** (exponent + pass);
    for (const m of NICE_MULTIPLIERS) {
      const candidate = m * base;
      const pSteps = Math.ceil(posExtent / candidate);
      const nSteps = Math.max(1, Math.ceil(negExtent / candidate));
      if (pSteps + nSteps <= 5) {
        step = candidate;
        posSteps = pSteps;
        negSteps = nSteps;
        found = true;
        break;
      }
    }
  }

  const ticks = Array.from({length: posSteps + negSteps + 1}, (_, i) => {
    const raw = (i - negSteps) * step;
    const rounded = Number(raw.toPrecision(12));
    return rounded === 0 ? 0 : rounded;
  });
  return {
    min: ticks[0],
    max: ticks[ticks.length - 1],
    step,
    ticks,
  };
}

export function formatCompactAxis(value: number): string {
  if (value === 0) return '0';
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  if (abs >= 1_000_000) {
    const m = abs / 1_000_000;
    return `${sign}${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (abs >= 1_000) {
    const k = abs / 1_000;
    return `${sign}${Number.isInteger(k) ? k : k.toFixed(1)}k`;
  }
  return `${sign}${Number.isInteger(abs) ? String(abs) : Number(abs.toFixed(1))}`;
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

export function buildTrendChartGeometry(
  daily: OverviewBi['daily'],
  unit: OverviewUnit,
  opts: {width: number; height: number; hasPreviousSeries: boolean},
): TrendChartGeometry {
  const scale = computeChartScale(daily, unit);
  const ticks = Math.max(1, daily.length);
  const leftPad = unit === 'count' ? 26 : (scale.min < 0 ? 48 : 42);
  const topPad = 16;
  const baseY = opts.height - 26;
  const rightX = opts.width - 12;
  const dx = Math.max(40, rightX - leftPad);
  const dy = Math.max(40, baseY - topPad);
  const span = Math.max(1e-9, scale.max - scale.min);

  const xAt = (i: number) => leftPad + dx * ((i + 0.5) / ticks);
  const yAt = (v: number) => baseY - ((v - scale.min) / span) * dy;
  const zeroY = yAt(0);
  const barWidth = Math.max(2.5, (dx / ticks) * 0.64);

  const bars: ChartDayGeometry[] = daily.map((d, i) => {
    const cx = xAt(i);
    let posAcc = 0;
    let negAcc = 0;
    const blocks: ChartBarBlock[] = [];
    for (const st of d.stages) {
      const val = unit === 'count' ? st.count : finiteAmount(st.amount);
      if (val === null || val === 0) continue;
      if (val > 0) {
        const prevTop = yAt(posAcc);
        const nextTop = yAt(posAcc + val);
        const height = Math.max(1.5, prevTop - nextTop - 0.8);
        const y = prevTop - height;
        posAcc += val;
        blocks.push({stage: st.stage, y, height, value: val});
      } else {
        const prevBottom = yAt(negAcc);
        const nextBottom = yAt(negAcc + val);
        const height = Math.max(1.5, nextBottom - prevBottom - 0.8);
        const y = prevBottom + 0.8;
        negAcc += val;
        blocks.push({stage: st.stage, y, height, value: val});
      }
    }

    let netY: number | null;
    if (unit === 'count') {
      netY = yAt(d.count);
    } else if (d.count === 0) {
      netY = zeroY;
    } else {
      const net = finiteAmount(d.amount);
      netY = net === null ? null : yAt(net);
    }

    return {day: d.day, date: d.date, cx, netY, blocks};
  });

  const previousSegments: ChartPreviousPoint[][] = [];
  if (opts.hasPreviousSeries) {
    let run: ChartPreviousPoint[] = [];
    for (let i = 0; i < daily.length; i++) {
      const val = previousDayPlotValue(daily[i].previous, unit);
      if (val === null) {
        if (run.length) {
          previousSegments.push(run);
          run = [];
        }
        continue;
      }
      run.push({
        day: daily[i].day,
        date: daily[i].date,
        x: xAt(i),
        y: yAt(val),
        value: val,
      });
    }
    if (run.length) previousSegments.push(run);
  }

  const previousPaths = previousSegments
    .filter(seg => seg.length >= 2)
    .map(seg => buildMonotonePath(seg));
  const previousIsolatedDots = previousSegments
    .filter(seg => seg.length === 1)
    .map(seg => seg[0]);

  return {
    scale,
    leftPad,
    topPad,
    baseY,
    rightX,
    dx,
    dy,
    zeroY,
    barWidth,
    bars,
    previousSegments,
    previousPaths,
    previousIsolatedDots,
  };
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

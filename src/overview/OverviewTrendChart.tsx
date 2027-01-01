import {useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent} from 'react';
import {money, type OrderStage} from '../domain';
import {stageNames} from '../orders/OrderStage';
import type {OverviewBi} from './overview-metrics';
import {
  buildMonotonePath, computeChartScale, computeMoMDelta, dayPositiveAmount,
  formatCompactAxis, splitMoneyParts, type OverviewUnit,
} from './overview-view';
import {OverviewArrowDownRightIcon, OverviewArrowUpRightIcon, OverviewInfoIcon} from './OverviewIcons';

const STAGE_COLOR: Record<OrderStage, string> = {
  quote: 'var(--brand)',
  deal: 'var(--tone-indigo-bar)',
  shipping: 'var(--tone-teal-bar)',
};

const STAGE_ORDER: readonly OrderStage[] = ['quote', 'deal', 'shipping'];

interface OverviewTrendChartProps {
  bi: OverviewBi;
  unit: OverviewUnit;
  selectedDay: string | null;
  selectedStage: OrderStage | null;
  onUnitChange: (unit: OverviewUnit) => void;
  onSelectDay: (date: string | null) => void;
  onSelectStage: (stage: OrderStage | null) => void;
  onViewAllOrders: () => void;
  onOpenBasis: () => void;
}

export function OverviewTrendChart({
  bi,
  unit,
  selectedDay,
  selectedStage,
  onUnitChange,
  onSelectDay,
  onSelectStage,
  onViewAllOrders,
  onOpenBasis,
}: OverviewTrendChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({width: 560, height: 210});
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let raf = 0;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.max(220, Math.round(rect.width));
      const h = Math.max(154, Math.round(rect.height));
      setSize(prev => (Math.abs(prev.width - w) < 1 && Math.abs(prev.height - h) < 1 ? prev : {width: w, height: h}));
    };
    measure();
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);

  const delta = useMemo(
    () => computeMoMDelta(bi.monthTotals, bi.previousTotals, unit),
    [bi.monthTotals, bi.previousTotals, unit],
  );

  const moneyParts = useMemo(
    () => splitMoneyParts(bi.monthTotals.amount, bi.currency),
    [bi.monthTotals.amount, bi.currency],
  );

  const {step, max} = useMemo(() => computeChartScale(bi.daily, unit), [bi.daily, unit]);
  const ticks = Math.max(1, bi.daily.length);
  const w = size.width;
  const h = size.height;
  const leftPad = unit === 'count' ? 26 : 42;
  const topPad = 16;
  const baseY = h - 26;
  const rightX = w - 12;
  const dx = Math.max(40, rightX - leftPad);
  const dy = Math.max(40, baseY - topPad);

  const xAt = (i: number) => leftPad + dx * ((i + 0.5) / ticks);
  const yAt = (v: number) => baseY - (Math.max(0, v) / max) * dy;
  const barWidth = Math.max(2.5, (dx / ticks) * 0.64);

  const tickDays = useMemo(() => {
    const last = ticks - 1;
    if (w > 450) {
      return [...new Set([0, 5, 10, 15, 20, 25, last].filter(i => i >= 0 && i <= last))];
    }
    return [...new Set([0, Math.floor(ticks / 4), Math.floor(ticks / 2), Math.floor((3 * ticks) / 4), last].filter(i => i >= 0 && i <= last))];
  }, [ticks, w]);

  const hasPreviousSeries = unit === 'count'
    ? bi.previousTotals.count > 0
    : bi.previousTotals.validAmountCount > 0;

  const previousPath = useMemo(() => {
    if (!hasPreviousSeries) return '';
    const pts: {x: number; y: number}[] = [];
    for (let i = 0; i < bi.daily.length; i++) {
      const prev = bi.daily[i].previous;
      if (!prev) continue;
      const val = unit === 'count' ? prev.count : dayPositiveAmount(prev.amount);
      pts.push({x: xAt(i), y: yAt(val)});
    }
    return buildMonotonePath(pts);
  }, [bi.daily, hasPreviousSeries, unit, leftPad, dx, baseY, dy, max, ticks]);

  const prevMonthNum = Number(bi.previousMonth.split('-')[1] || 0);
  const currentMonthNum = Number(bi.month.split('-')[1] || 0);

  const selectedIdx = useMemo(
    () => (selectedDay ? bi.daily.findIndex(d => d.date === selectedDay) : -1),
    [bi.daily, selectedDay],
  );

  const activeIdx = hoverIdx !== null && hoverIdx >= 0 && hoverIdx < bi.daily.length ? hoverIdx : null;
  const activeDay = activeIdx !== null ? bi.daily[activeIdx] : null;

  const indexFromClientX = (clientX: number) => {
    const el = containerRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const raw = Math.round(((clientX - rect.left - leftPad) / dx) * ticks - 0.5);
    return Math.min(Math.max(0, raw), bi.daily.length - 1);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!bi.daily.length) return;
    setHoverIdx(indexFromClientX(e.clientX));
  };

  const handleChartClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!bi.daily.length) return;
    const idx = indexFromClientX(e.clientX);
    setHoverIdx(idx);
    const targetDate = bi.daily[idx].date;
    onSelectDay(selectedDay === targetDate ? null : targetDate);
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!bi.daily.length) return;
    if (e.key === 'Escape') {
      setHoverIdx(null);
      return;
    }
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const base = hoverIdx ?? (selectedIdx >= 0 ? selectedIdx : bi.daily.length - 1);
      const next = Math.min(Math.max(0, base + (e.key === 'ArrowRight' ? 1 : -1)), bi.daily.length - 1);
      setHoverIdx(next);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const idx = hoverIdx ?? (selectedIdx >= 0 ? selectedIdx : bi.daily.length - 1);
      const targetDate = bi.daily[idx].date;
      onSelectDay(selectedDay === targetDate ? null : targetDate);
    }
  };

  const formatMetric = (bucket: {count: number; amount: typeof bi.monthTotals.amount} | null) => {
    if (!bucket) return '—';
    if (unit === 'count') return `${bucket.count.toLocaleString('en-US')} 单`;
    if (bucket.amount === null) return bucket.count > 0 ? '待填金额' : '—';
    return money(bucket.amount, bi.currency);
  };

  const activeY = useMemo(() => {
    if (!activeDay) return baseY;
    const val = unit === 'count'
      ? activeDay.count
      : activeDay.stages.reduce((acc, s) => acc + dayPositiveAmount(s.amount), 0);
    return yAt(val);
  }, [activeDay, unit, baseY, dy, max]);

  const tipStyle = useMemo(() => {
    if (activeIdx === null) return undefined;
    const cx = xAt(activeIdx);
    const estimatedW = 166;
    const estimatedH = 132;
    const rawLeft = cx > w * 0.56 ? cx - estimatedW - 12 : cx + 12;
    const left = Math.max(4, Math.min(w - estimatedW - 4, rawLeft));
    const top = Math.max(4, Math.min(h - estimatedH - 4, activeY - estimatedH / 2));
    return {left: `${Math.round(left)}px`, top: `${Math.round(top)}px`};
  }, [activeIdx, activeY, w, h, leftPad, dx, ticks]);

  const secondaryReadout = unit === 'count'
    ? (bi.monthTotals.amount !== null ? `${bi.currency} ${money(bi.monthTotals.amount, bi.currency)}` : `${bi.currency} —`)
    : `${bi.monthTotals.count} 单`;

  return (
    <section className="ov-trend" aria-labelledby="ov-trend-heading">
      <div>
        <div className="ov-between ov-wrap">
          <div className="ov-measure">
            <h2 id="ov-trend-heading">{unit === 'count' ? '订单数' : '单证总额'}</h2>
            <button
              type="button"
              className="ov-icon-ghost"
              aria-label="查看统计口径"
              title="查看统计口径"
              onClick={onOpenBasis}
            >
              <OverviewInfoIcon size={15}/>
            </button>
          </div>
          <div className="ov-tabset" role="group" aria-label="统计单位">
            <button
              type="button"
              aria-pressed={unit === 'amount'}
              onClick={() => onUnitChange('amount')}
            >
              金额
            </button>
            <button
              type="button"
              aria-pressed={unit === 'count'}
              onClick={() => onUnitChange('count')}
            >
              单数
            </button>
          </div>
        </div>

        <div className="ov-summary">
          <button
            type="button"
            className="ov-sum-btn"
            title="查看本期订单明细"
            onClick={onViewAllOrders}
          >
            {unit === 'count' ? (
              <>
                <span className="ov-sum">{bi.monthTotals.count.toLocaleString('en-US')}</span>
                <span className="ov-cur">单</span>
              </>
            ) : moneyParts ? (
              <>
                <span className="ov-sum">
                  {moneyParts.integer}
                  {moneyParts.fraction && <small>{moneyParts.fraction}</small>}
                </span>
                <span className="ov-cur">{bi.currency}</span>
              </>
            ) : (
              <>
                <span className="ov-sum">—</span>
                <span className="ov-cur">{bi.currency}</span>
              </>
            )}
          </button>
        </div>

        <div className="ov-row ov-wrap ov-numsm">
          <span>较上月</span>
          {delta.rate !== null && delta.direction ? (
            <span className={`ov-inline ${delta.direction === 'up' ? 'ov-positive' : 'ov-negative'}`}>
              {delta.direction === 'up' ? <OverviewArrowUpRightIcon size={14}/> : <OverviewArrowDownRightIcon size={14}/>}
              {Math.abs(delta.rate).toFixed(1)}%
            </span>
          ) : (
            <span className="ov-dim">—</span>
          )}
          <span className="ov-divide ov-divide-sm" aria-hidden="true"/>
          <span>{secondaryReadout}</span>
          {bi.monthTotals.missingAmountCount > 0 && (
            <>
              <span className="ov-divide ov-divide-sm" aria-hidden="true"/>
              <span className="ov-dim">含 {bi.monthTotals.missingAmountCount} 单待填金额</span>
            </>
          )}
        </div>
      </div>

      <div
        ref={containerRef}
        className="ov-chart"
        tabIndex={0}
        role="group"
        aria-label={activeDay
          ? `${currentMonthNum} 月 ${activeDay.day} 日，当日 ${formatMetric(activeDay)}，回车筛选当日订单`
          : `按订单日期显示${unit === 'count' ? '单数' : '单证金额'}，左右键切换日期，点击或回车筛选当日订单`}
        onPointerMove={handlePointerMove}
        onPointerLeave={() => setHoverIdx(null)}
        onFocus={() => setHoverIdx(prev => prev ?? (selectedIdx >= 0 ? selectedIdx : bi.daily.length - 1))}
        onBlur={() => setHoverIdx(null)}
        onClick={handleChartClick}
        onKeyDown={handleKeyDown}
      >
        <svg viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
          {[0, 1, 2, 3, 4].map(i => {
            const yy = yAt(i * step);
            return (
              <g key={i}>
                <path
                  d={`M${leftPad} ${yy.toFixed(1)}H${rightX}`}
                  stroke="var(--sep-strong)"
                  opacity={i === 0 ? 0.9 : 0.47}
                  strokeDasharray={i === 0 ? undefined : '3 5'}
                />
                <text x={leftPad - 8} y={yy + 4} textAnchor="end">
                  {formatCompactAxis(i * step)}
                </text>
              </g>
            );
          })}

          {tickDays.map(j => (
            <text key={j} x={xAt(j)} y={h - 4} textAnchor="middle">
              {String(j + 1).padStart(2, '0')}
            </text>
          ))}

          {selectedIdx >= 0 && (
            <rect
              className="ov-day-selected-band"
              x={xAt(selectedIdx) - Math.max(barWidth * 0.72, 6)}
              y={topPad}
              width={Math.max(barWidth * 1.44, 12)}
              height={dy}
              rx={3}
            />
          )}

          {bi.daily.map((d, i) => {
            const cx = xAt(i);
            let sum = 0;
            const isDimmed = selectedDay !== null && selectedDay !== d.date;
            return (
              <g
                key={d.date}
                className={`ov-col${selectedDay === d.date ? ' is-selected' : ''}${isDimmed ? ' is-dimmed' : ''}`}
                data-day={d.date}
                style={{animationDelay: `${i * 3}ms`}}
              >
                {d.stages.map(st => {
                  const val = unit === 'count' ? st.count : dayPositiveAmount(st.amount);
                  if (val <= 0) return null;
                  sum += val;
                  const blockH = Math.max(1.5, (val * dy) / max - 0.8);
                  return (
                    <rect
                      key={st.stage}
                      x={cx - barWidth / 2}
                      y={yAt(sum)}
                      width={barWidth}
                      height={blockH}
                      rx={1.4}
                      fill={STAGE_COLOR[st.stage]}
                    />
                  );
                })}
              </g>
            );
          })}

          {previousPath && (
            <path
              className="ov-prev-line"
              d={previousPath}
              stroke="var(--tone-slate-bar)"
              strokeWidth={1.55}
              strokeDasharray="4 4"
              opacity={0.85}
              fill="none"
            />
          )}

          {activeIdx !== null && (
            <g className="ov-crosshair">
              <path
                d={`M${xAt(activeIdx).toFixed(2)} ${topPad}V${baseY}`}
                stroke="var(--brand)"
                strokeDasharray="3 3"
                opacity={0.8}
              />
              <circle
                cx={xAt(activeIdx)}
                cy={activeY}
                r={4.5}
                fill="var(--brand)"
                stroke="var(--surface)"
                strokeWidth={2}
              />
            </g>
          )}
        </svg>

        {activeDay && tipStyle && (
          <div className="ov-tip" style={tipStyle} role="status">
            <div className="ov-dim">
              {currentMonthNum} 月 {activeDay.day} 日 · {unit === 'count' ? '单数' : bi.currency}
            </div>
            <div className="ov-between">
              <span>当日</span>
              <strong>{formatMetric(activeDay)}</strong>
            </div>
            {activeDay.stages.map(st => (
              <div className="ov-between" key={st.stage}>
                <span>{stageNames[st.stage]}</span>
                <span>{formatMetric(st)}</span>
              </div>
            ))}
            <div className="ov-between ov-dim">
              <span>上月同日</span>
              <span>{formatMetric(activeDay.previous)}</span>
            </div>
          </div>
        )}
      </div>

      <div className="ov-legend-wrap">
        <div className="ov-legend">
          {STAGE_ORDER.map(stage => (
            <span className="ov-key" key={stage}>
              <i className="ov-swatch" style={{background: STAGE_COLOR[stage]}}/>
              {stageNames[stage]}
            </span>
          ))}
          <span className="ov-key">
            <i className="ov-swatch ov-dash"/>
            {prevMonthNum} 月对比
          </span>
        </div>
        <span className="ov-basis-inline">单证额（含报价，非实收）· 按当前阶段，非历史转化</span>
      </div>

      <div className="ov-stagefoot">
        {bi.stages.map(st => {
          const active = selectedStage === st.stage;
          const amountLabel = st.amount !== null ? money(st.amount, bi.currency) : '—';
          return (
            <button
              type="button"
              key={st.stage}
              className={`ov-stage-sum${active ? ' is-active' : ''}`}
              aria-pressed={active}
              onClick={() => onSelectStage(active ? null : st.stage)}
            >
              <span className="ov-key">
                <i className="ov-dot" style={{background: STAGE_COLOR[st.stage]}}/>
                {stageNames[st.stage]} <span className="ov-dim">{st.count} 单</span>
              </span>
              <b>{amountLabel}</b>
            </button>
          );
        })}
      </div>
    </section>
  );
}

import type {OrderStage} from '../domain';
import {stageNames} from '../orders/OrderStage';
import type {OverviewBi} from './overview-metrics';

const STAGE_COLOR: Record<OrderStage, string> = {
  quote: 'var(--brand)',
  deal: 'var(--tone-indigo-bar)',
  shipping: 'var(--tone-teal-bar)',
};

const TICKS = Array.from({length: 72}, (_, i) => i);

interface OverviewGaugeProps {
  bi: OverviewBi;
  selectedStage: OrderStage | null;
  onShowMissing: () => void;
  onSelectStage: (stage: OrderStage | null) => void;
}

export function OverviewGauge({
  bi,
  selectedStage,
  onShowMissing,
  onSelectStage,
}: OverviewGaugeProps) {
  if (bi.completeRate === null) {
    return (
      <section className="ov-gauge" aria-labelledby="ov-gauge-heading">
        <h2 id="ov-gauge-heading">订单资料齐全率</h2>
        <div className="ov-gauge-empty">
          <strong className="ov-empty-rate">—</strong>
          <span className="ov-dim">当前范围没有订单</span>
        </div>
      </section>
    );
  }

  const pct = bi.completeRate * 100;

  return (
    <section className="ov-gauge" aria-labelledby="ov-gauge-heading">
      <h2 id="ov-gauge-heading">订单资料齐全率</h2>
      <button
        type="button"
        className="ov-gbox"
        aria-label={`资料齐全率 ${pct.toFixed(1)}%，查看缺项订单`}
        onClick={onShowMissing}
      >
        <svg viewBox="0 0 192 192" aria-hidden="true">
          {TICKS.map(i => {
            const angle = i * 5;
            const lit = (i * 100) / 72 < pct;
            const major = i % 6 === 0;
            return (
              <line
                key={i}
                x1={96}
                y1={5}
                x2={96}
                y2={major ? 14 : 10}
                transform={`rotate(${angle} 96 96)`}
                stroke={lit ? 'var(--brand)' : 'var(--sep-strong)'}
                strokeWidth={major ? 2 : 1}
                opacity={0.65}
              />
            );
          })}
          <circle
            cx={96}
            cy={96}
            r={72}
            fill="none"
            stroke="var(--surface-2)"
            strokeWidth={12}
          />
          <circle
            className="ov-meter"
            cx={96}
            cy={96}
            r={72}
            stroke="var(--brand)"
            strokeLinecap="round"
            fill="none"
            pathLength={100}
            strokeDasharray={`${pct.toFixed(2)} 100`}
            strokeWidth={12}
            transform="rotate(-90 96 96)"
          />
        </svg>
        <span className="ov-gtext">
          <strong>{pct.toFixed(1)}%</strong>
          <small>{bi.completeCount} / {bi.orders.length} 单</small>
        </span>
      </button>

      <div className="ov-grows">
        {bi.stages.map(st => {
          const active = selectedStage === st.stage;
          return (
            <button
              type="button"
              key={st.stage}
              className={`ov-grow${active ? ' is-active' : ''}`}
              aria-pressed={active}
              onClick={() => onSelectStage(active ? null : st.stage)}
            >
              <span className="ov-key">
                <i className="ov-swatch" style={{background: STAGE_COLOR[st.stage]}}/>
                {stageNames[st.stage]}
              </span>
              <span>{st.completeCount} / {st.count} 单</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

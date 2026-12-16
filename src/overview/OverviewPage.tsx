import {useMemo} from 'react';
import {Link, useNavigate} from 'react-router-dom';
import {ArrowRight, ChatCircleDots, ClockCountdown, CrownSimple, CurrencyDollar, MoonStars, Plus} from '@phosphor-icons/react';
import {useCompany} from '../shared/current-company';
import {useStore} from '../shared/store-context';
import {stageNames} from '../orders/OrderStage';
import {computeOverviewMetrics} from './overview-metrics';
import {computeCrmDashboard} from '../crm/model';
import {brandTone, stageTone, TONE_HEX, volumeTone} from '../crm/palette';
import {usePresentationMode} from '../shared/presentation-mode';
import {Btn, Empty} from '../shared/ui';

export function OverviewPage() {
  const {data} = useStore();
  const {company} = useCompany();
  const {clientMode, setClientMode} = usePresentationMode();
  const navigate = useNavigate();
  const metrics = useMemo(() => computeOverviewMetrics(data, company.id), [data, company.id]);
  const crm = useMemo(() => computeCrmDashboard(data.customers ?? []), [data.customers]);

  const maxCrmStage = Math.max(1, ...crm.byStage.map(s => s.count));
  const maxBrand = Math.max(1, ...crm.byBrand.slice(0, 8).map(b => b.count));

  if (clientMode) {
    return (
      <div className="page overview-page">
        <div className="page-heading overview-heading">
          <div>
            <h1>生意概览</h1>
            <p>对外展示模式 · 内部客户与跟进数据已隐藏</p>
          </div>
          <div className="overview-head-actions">
            <Link className="btn" to="/records">打开订单与单证</Link>
            <Link className="btn" to="/library">打开产品库</Link>
            <Btn quiet onClick={() => setClientMode(false)}>退出展示模式</Btn>
          </div>
        </div>
        <div className="ov-section">
          <div className="ov-empty-wrap">
            <Empty title="对外展示模式已开启">
              <p>内部客户分级、销售漏斗与跟进记录已隐藏。</p>
              <div className="row-actions">
                <Link className="btn primary" to="/records">去查看单据</Link>
                <Btn onClick={() => setClientMode(false)}>退出展示模式</Btn>
              </div>
            </Empty>
          </div>
        </div>
      </div>
    );
  }

  // SVG Donut geometry for ALL active customer volume tiers (zero truncation, 100% exact share)
  const volRows = crm.byVolume;
  const volTotal = Math.max(1, crm.totalActive);
  const donutRadius = 54;
  const donutCircum = 2 * Math.PI * donutRadius;
  let donutOffset = 0;
  const donutSegments = volRows.map(v => {
    const tone = volumeTone(v.label);
    const frac = v.count / volTotal;
    const len = frac * donutCircum;
    const seg = {
      label: v.label,
      count: v.count,
      pct: Math.round(frac * 100),
      tone,
      color: TONE_HEX[tone],
      dashArray: `${len.toFixed(2)} ${(donutCircum - len).toFixed(2)}`,
      dashOffset: (-donutOffset).toFixed(2),
    };
    donutOffset += len;
    return seg;
  });

  const drillTo = (params: Record<string, string>) => {
    const qs = new URLSearchParams({view: 'list', ...params});
    navigate(`/customers?${qs.toString()}`);
  };

  return (
    <div className="page overview-page">
      <div className="page-heading overview-heading">
        <div>
          <h1>生意概览</h1>
        </div>
        <div className="overview-head-actions">
          <Link className="btn" to="/customers?view=kanban">7 阶段看板</Link>
          <Link className="btn" to="/records">全部订单</Link>
          <Link className="btn primary" to="/orders/new"><Plus size={16} aria-hidden />新建订单</Link>
        </div>
      </div>

      <section className="ov-kpi-strip ov-kpi-5" aria-label="核心经营指标">
        <Link className="ov-kpi-cell" to="/customers?filter=must_reply">
          <span className="kpi-icon-badge is-rose"><ChatCircleDots size={18} aria-hidden="true" /></span>
          <span className="ov-kpi-body">
            <span className="ov-kpi-label">客户刚回 · 必回</span>
            <strong className={`ov-kpi-value${crm.mustReply > 0 ? ' is-danger' : ''}`}>{crm.mustReply}</strong>
          </span>
        </Link>
        <Link className="ov-kpi-cell" to="/customers?filter=due_followup">
          <span className="kpi-icon-badge is-amber"><ClockCountdown size={18} aria-hidden="true" /></span>
          <span className="ov-kpi-body">
            <span className="ov-kpi-label">今日到期 / 超期</span>
            <strong className="ov-kpi-value">{crm.dueFollowup}</strong>
          </span>
        </Link>
        <Link className="ov-kpi-cell" to="/customers?filter=tier_a">
          <span className="kpi-icon-badge is-orange"><CrownSimple size={18} aria-hidden="true" /></span>
          <span className="ov-kpi-body">
            <span className="ov-kpi-label">A 档重点客户</span>
            <strong className="ov-kpi-value">{crm.tierA}</strong>
          </span>
        </Link>
        <Link className="ov-kpi-cell" to="/customers?filter=silent_activate">
          <span className="kpi-icon-badge is-violet"><MoonStars size={18} aria-hidden="true" /></span>
          <span className="ov-kpi-body">
            <span className="ov-kpi-label">静默 ≥7 天待激活</span>
            <strong className="ov-kpi-value">{crm.silentActivate}</strong>
          </span>
        </Link>
        <Link className="ov-kpi-cell" to="/records">
          <span className="kpi-icon-badge is-sky"><CurrencyDollar size={18} aria-hidden="true" /></span>
          <span className="ov-kpi-body">
            <span className="ov-kpi-label">本月单证总额</span>
            <strong className="ov-kpi-value ov-kpi-money">
              {metrics.monthTotals.length
                ? metrics.monthTotals.map((b, i) => (
                    <span key={b.currency} className="kpi-money-part">
                      {i > 0 && <span className="kpi-money-sep" aria-hidden="true">·</span>}
                      <span className="kpi-money-cur">{b.currency}</span>{' '}
                      <span className="kpi-money-amt">{b.amount}</span>
                    </span>
                  ))
                : '—'}
            </strong>
            <span className="ov-kpi-sub">本月 {metrics.monthOrders} 单 · 缺项 {metrics.pendingIssueOrders} 单</span>
          </span>
        </Link>
      </section>

      <div className="ov-grid">
        <div className="ov-main-stack">
          <section className="ov-section" aria-labelledby="ov-crm-funnel-heading">
            <header className="ov-section-head">
              <h2 id="ov-crm-funnel-heading">7 阶段销售漏斗</h2>
              <Link className="ov-section-link" to="/customers?view=kanban">打开看板</Link>
            </header>
            <div className="ov-funnel-list">
              {crm.byStage.map(s => {
                const pct = s.count > 0 ? Math.max(4, Math.round((s.count / maxCrmStage) * 100)) : 0;
                const tone = stageTone(s.stage);
                return (
                  <button
                    type="button"
                    className="ov-drill-row"
                    key={s.stage}
                    onClick={() => drillTo({stage: s.stage})}
                  >
                    <div className="ov-funnel-top">
                      <span className={`crm-pill is-${tone}`}>{s.stage}</span>
                      <strong className="ov-amount">{s.count} 位</strong>
                    </div>
                    <div className="ov-funnel-track" aria-hidden="true">
                      <div
                        className={`ov-funnel-bar is-tone-${tone}`}
                        style={{transform: `scaleX(${pct / 100})`}}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="ov-section internal-only" aria-labelledby="ov-owner-heading">
            <header className="ov-section-head">
              <h2 id="ov-owner-heading">跟进人工作量与待回</h2>
            </header>
            {!crm.byOwner.length ? (
              <p className="ov-muted-empty">暂无分配跟进人记录。</p>
            ) : (
              <table className="ov-mini-table ov-clickable-table">
                <thead>
                  <tr>
                    <th>跟进人</th>
                    <th className="ov-num">活跃客户</th>
                    <th className="ov-num">刚回必回</th>
                  </tr>
                </thead>
                <tbody>
                  {crm.byOwner.slice(0, 8).map(o => (
                    <tr key={o.label}>
                      <td>
                        <button
                          type="button"
                          className="ov-owner-link"
                          onClick={() => drillTo({owner: o.label})}
                        >
                          {o.label}
                        </button>
                      </td>
                      <td className="ov-num">{o.count}</td>
                      <td className={`ov-num${o.mustReply > 0 ? ' is-danger' : ''}`}>
                        {o.mustReply > 0 ? <span className="crm-pill is-rose">{o.mustReply} 必回</span> : '0'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>

        <div className="ov-side-stack">
          <section className="ov-section" aria-labelledby="ov-volume-heading">
            <header className="ov-section-head">
              <h2 id="ov-volume-heading">客户体量分级</h2>
            </header>
            {!volRows.length ? (
              <p className="ov-muted-empty">暂无客户体量数据。</p>
            ) : (
              <div className="ov-donut-wrap">
                <div className="ov-donut-svg-box">
                  <svg viewBox="0 0 148 148" width="148" height="148" role="img" aria-label={`客户体量分布，共 ${crm.totalActive} 位活跃客户`}>
                    <circle cx="74" cy="74" r={donutRadius} fill="none" stroke="var(--surface-muted)" strokeWidth="18" />
                    {donutSegments.map(seg => (
                      <circle
                        key={seg.label}
                        cx="74"
                        cy="74"
                        r={donutRadius}
                        fill="none"
                        stroke={seg.color}
                        strokeWidth="18"
                        strokeDasharray={seg.dashArray}
                        strokeDashoffset={seg.dashOffset}
                        transform="rotate(-90 74 74)"
                        className="ov-donut-slice"
                        onClick={() => drillTo({volume: seg.label})}
                      >
                        <title>{`${seg.label}：${seg.count} 位 (${seg.pct}%)`}</title>
                      </circle>
                    ))}
                  </svg>
                  <div className="ov-donut-center" aria-hidden="true">
                    <strong>{crm.totalActive}</strong>
                    <span>活跃客户</span>
                  </div>
                </div>
                <div className="ov-donut-legend">
                  {donutSegments.map(seg => (
                    <button
                      type="button"
                      key={seg.label}
                      className="ov-donut-legend-row"
                      onClick={() => drillTo({volume: seg.label})}
                    >
                      <span className={`crm-pill is-${seg.tone}`}>{seg.label}</span>
                      <span className="ov-donut-val">
                        <strong>{seg.count}</strong>
                        <small>{seg.pct}%</small>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </section>

          <section className="ov-section" aria-labelledby="ov-brand-heading">
            <header className="ov-section-head">
              <h2 id="ov-brand-heading">意向品牌分布</h2>
            </header>
            {!crm.byBrand.length ? (
              <p className="ov-muted-empty">客户填写意向品牌后将自动统计。</p>
            ) : (
              <div className="ov-funnel-list ov-compact-bars">
                {crm.byBrand.slice(0, 8).map(b => {
                  const tone = brandTone(b.label);
                  const pct = Math.max(5, Math.round((b.count / maxBrand) * 100));
                  return (
                    <button
                      type="button"
                      className="ov-drill-row"
                      key={b.label}
                      onClick={() => drillTo({brand: b.label})}
                    >
                      <div className="ov-funnel-top">
                        <span className={`crm-pill is-${tone}`}>{b.label}</span>
                        <strong className="ov-amount">{b.count} 位</strong>
                      </div>
                      <div className="ov-funnel-track" aria-hidden="true">
                        <div className={`ov-funnel-bar is-tone-${tone}`} style={{transform: `scaleX(${pct / 100})`}} />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>

      <section className="ov-section ov-orders-section" aria-labelledby="ov-attention-heading">
        <header className="ov-section-head">
          <h2 id="ov-attention-heading">优先推进的订单与单证</h2>
        </header>
        {!metrics.attentionList.length ? (
          <div className="ov-empty-wrap">
            <Empty title="当前公司还没有订单">
              <Link className="btn primary" to="/orders/new"><Plus size={16} aria-hidden />新建第一张订单</Link>
            </Empty>
          </div>
        ) : (
          <ul className="ov-action-list">
            {metrics.attentionList.map(item => (
              <li key={item.id}>
                <Link className="ov-action-row" to={`/orders/${item.id}/${item.targetSection}`}>
                  <div className="ov-action-main">
                    <div className="ov-action-top">
                      <strong>{item.customer}</strong>
                      <span className="ov-order-no">{item.number}</span>
                      <span className="ov-stage-tag">{stageNames[item.stage]}</span>
                    </div>
                    <div className="ov-action-meta">
                      <span>{item.date || '未设日期'}</span>
                      <span className="ov-amount">{item.amountText}</span>
                    </div>
                  </div>
                  <span className={`ov-action-flag${item.issueCount > 0 ? ' is-warn' : ''}`}>
                    {item.issueCount > 0 ? `缺 ${item.issueCount} 项` : '查看单据'}
                    <ArrowRight size={14} aria-hidden />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

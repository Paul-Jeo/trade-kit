import {useEffect, useMemo, useRef, useState} from 'react';
import {Link, useNavigate} from 'react-router-dom';
import {ArrowRight, ArrowsClockwise, Plus} from '@phosphor-icons/react';
import {useCompany} from './current-company';
import {useStore} from './store-context';
import {stageNames} from './OrderStage';
import {computeOverviewMetrics, formatCurrencyBuckets} from './overview-metrics';
import {computeCrmDashboard, mergeFeishuCustomers, mergeFeishuLogs} from './crm-model';
import {brandTone, stageTone, TONE_HEX, volumeTone} from './crm-palette';
import {getFeishuSyncEpoch, isClientModeActive, nextCustomerOpSeq, setLatestWorkspaceCustomers} from './feishu-sync-state';
import {usePresentationMode} from './presentation-mode';
import {Btn, Empty} from './ui';

const FEISHU_META_KEY = 'trade-kit-feishu-sync-meta';

function readMeta(): {live: boolean; fetchedAt: string} | null {
  try {
    const raw = sessionStorage.getItem(FEISHU_META_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function formatSyncTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function OverviewPage() {
  const {data, setData, flush, notify} = useStore();
  const {company} = useCompany();
  const {clientMode, setClientMode} = usePresentationMode();
  const navigate = useNavigate();
  const [syncing, setSyncing] = useState(false);
  const [meta, setMeta] = useState<{live: boolean; fetchedAt: string} | null>(readMeta);
  const syncingRef = useRef(false);

  const metrics = useMemo(() => computeOverviewMetrics(data, company.id), [data, company.id]);
  const crm = useMemo(() => computeCrmDashboard(data.customers ?? []), [data.customers]);
  setLatestWorkspaceCustomers(data.customers ?? []);

  const maxCrmStage = Math.max(1, ...crm.byStage.map(s => s.count));
  const maxBrand = Math.max(1, ...crm.byBrand.slice(0, 8).map(b => b.count));

  async function pullLiveFeishu(force = false, silent = false) {
    if (syncingRef.current || clientMode || isClientModeActive()) return;
    syncingRef.current = true;
    setSyncing(true);
    const startEpoch = getFeishuSyncEpoch();
    try {
      const res = await fetch(force ? '/api/crm/feishu-records?refresh=1' : '/api/crm/feishu-records');
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body?.stale || getFeishuSyncEpoch() !== startEpoch || isClientModeActive()) {
        if (!silent && !res.ok && !isClientModeActive()) notify({text: body?.error || '暂时无法刷新飞书大看板', kind: 'error'});
        return;
      }
      const savedBefore = await flush();
      if (!savedBefore || getFeishuSyncEpoch() !== startEpoch || isClientModeActive()) return;
      const nextMeta = {live: Boolean(body?.live), fetchedAt: String(body?.fetchedAt || new Date().toISOString())};
      setMeta(nextMeta);
      try { sessionStorage.setItem(FEISHU_META_KEY, JSON.stringify({...nextMeta, mode: body?.mode || 'cache'})); } catch { /* ignore */ }
      let changed = false;
      setData(d => {
        if (getFeishuSyncEpoch() !== startEpoch) return d;
        const merged = mergeFeishuCustomers(
          d.customers ?? [],
          Array.isArray(body?.records) ? body.records : [],
          {offlineFallback: !nextMeta.live},
        );
        const mergedLogs = mergeFeishuLogs(d.crmLogs ?? [], Array.isArray(body?.logs) ? body.logs : [], merged.customers);
        if (merged.added === 0 && merged.updated === 0 && mergedLogs.added === 0) return d;
        for (const id of merged.stageOrTierChangedIds) nextCustomerOpSeq(id);
        setLatestWorkspaceCustomers(merged.customers);
        changed = true;
        return {...d, customers: merged.customers, crmLogs: mergedLogs.logs};
      });
      if (changed && getFeishuSyncEpoch() === startEpoch) await flush();
      if (!silent && !isClientModeActive()) {
        notify(nextMeta.live ? '已从飞书实时更新大看板数据' : '已读取本机飞书档案');
      }
    } catch {
      if (!silent && !isClientModeActive()) notify({text: '暂时无法连接飞书刷新大看板', kind: 'error'});
    } finally {
      syncingRef.current = false;
      setSyncing(false);
    }
  }

  useEffect(() => {
    if (clientMode) return;
    const lastTs = meta?.fetchedAt ? Date.parse(meta.fetchedAt) : 0;
    if (!meta?.live || !Number.isFinite(lastTs) || Date.now() - lastTs > 2 * 60 * 1000) {
      void pullLiveFeishu(false, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientMode]);

  if (clientMode) {
    return (
      <div className="page overview-page">
        <div className="page-heading overview-heading">
          <div>
            <h1>{company.name}</h1>
            <p>对外展示视图 · 已自动隐藏内部客户分级、销售阶段、跟进记录与待回统计。</p>
          </div>
          <div className="overview-head-actions">
            <Link className="btn" to="/records">打开订单与单证</Link>
            <Link className="btn" to="/library">打开产品库</Link>
            <Btn quiet onClick={() => setClientMode(false)}>退出展示模式</Btn>
          </div>
        </div>
        <div className="ov-section">
          <div className="ov-empty-wrap">
            <Empty title="当前处于对外展示模式">
              <p>如需查看或编辑内部客户 CRM、销售漏斗与跟进记录，请先退出展示模式。</p>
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
          <h1>生意概览 · 大看板</h1>
          <p>
            {company.name} · 活跃客户 {crm.totalActive} 位（已归档 {crm.archived} 位），在手单证 {metrics.totalOrders} 张
            {meta && (
              <>
                {' · '}
                {meta.live
                  ? `飞书实时已连（${formatSyncTime(meta.fetchedAt)}）`
                  : `本机飞书档案（${formatSyncTime(meta.fetchedAt) || '离线'}）`}
              </>
            )}
          </p>
        </div>
        <div className="overview-head-actions">
          <Btn quiet disabled={syncing} onClick={() => void pullLiveFeishu(true, false)}>
            <ArrowsClockwise size={15} aria-hidden />
            {syncing ? '刷新中…' : '刷新飞书'}
          </Btn>
          <Link className="btn" to="/customers?view=kanban">7 阶段看板</Link>
          <Link className="btn" to="/records">全部订单</Link>
          <Link className="btn primary" to="/orders/new"><Plus size={16} aria-hidden />新建订单</Link>
        </div>
      </div>

      <section className="ov-kpi-strip ov-kpi-5" aria-label="核心经营指标">
        <Link className="ov-kpi-cell" to="/customers?filter=must_reply">
          <span className="ov-kpi-label"><i className="crm-dot is-rose" aria-hidden="true" />客户刚回 · 必回</span>
          <strong className={`ov-kpi-value${crm.mustReply > 0 ? ' is-danger' : ''}`}>{crm.mustReply}</strong>
          <span className="ov-kpi-sub">共 {crm.customerLast} 位对方最后发言</span>
        </Link>
        <Link className="ov-kpi-cell" to="/customers?filter=due_followup">
          <span className="ov-kpi-label"><i className="crm-dot is-amber" aria-hidden="true" />今日到期 / 超期</span>
          <strong className="ov-kpi-value">{crm.dueFollowup}</strong>
          <span className={`ov-kpi-sub${crm.dueFollowup > 0 ? ' is-warn' : ''}`}>点击直达今日待跟清单</span>
        </Link>
        <Link className="ov-kpi-cell" to="/customers?filter=tier_a">
          <span className="ov-kpi-label"><i className="crm-dot is-orange" aria-hidden="true" />A 档重点客户</span>
          <strong className="ov-kpi-value">{crm.tierA}</strong>
          <span className="ov-kpi-sub">1–2 天高频跟进重点池</span>
        </Link>
        <Link className="ov-kpi-cell" to="/customers?filter=silent_activate">
          <span className="ov-kpi-label"><i className="crm-dot is-violet" aria-hidden="true" />静默 ≥7 天待激活</span>
          <strong className="ov-kpi-value">{crm.silentActivate}</strong>
          <span className="ov-kpi-sub">建议轻问候二次激活</span>
        </Link>
        <Link className="ov-kpi-cell" to="/records">
          <span className="ov-kpi-label"><i className="crm-dot is-sky" aria-hidden="true" />本月单证总额</span>
          <strong className="ov-kpi-value ov-kpi-money">
            {metrics.monthTotals.length ? formatCurrencyBuckets(metrics.monthTotals) : '—'}
          </strong>
          <span className="ov-kpi-sub">本月 {metrics.monthOrders} 单 · 缺项 {metrics.pendingIssueOrders} 单</span>
        </Link>
      </section>

      <div className="ov-grid">
        <div className="ov-main-stack">
          <section className="ov-section" aria-labelledby="ov-crm-funnel-heading">
            <header className="ov-section-head">
              <h2 id="ov-crm-funnel-heading">7 阶段销售漏斗</h2>
              <span className="ov-section-note">点击任意阶段直达该批客户 · <Link className="ov-section-link" to="/customers?view=kanban">打开拖拽看板</Link></span>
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
              <span className="ov-section-note">点击姓名筛选名下客户</span>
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
              <span className="ov-section-note">点击任意分级直达名单</span>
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
              <span className="ov-section-note">点击品牌直接筛选对应询盘客户</span>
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
          <span className="ov-section-note">缺项订单置顶，点击直接进入补全</span>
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

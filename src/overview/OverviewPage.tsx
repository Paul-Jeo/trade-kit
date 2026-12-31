import {useCallback, useEffect, useEffectEvent, useMemo, useRef, useState} from 'react';
import {Link, useNavigate} from 'react-router-dom';
import type {CrmTagTone} from '../crm-domain';
import type {OverviewPriorityQueue} from '../overview-domain';
import {stageNames} from '../orders/OrderStage';
import {useSession} from '../shared/Accounts';
import {botDesktopClient} from '../shared/bot-desktop-client';
import {startOverviewSync} from './overview-sync';
import {OverviewPriorityQueueSection} from './OverviewPriorityQueueSection';
import {fetchOverviewPriorityQueue} from './priority-queue-client';
import {isAbortError, useCrmSnapshot} from '../shared/crm-store';
import {
  CRM_BOARD_COLUMNS, computeSnapshotDashboard, type CrmSnapshotDashboard,
} from '../shared/crm-view-model';
import {useCompany} from '../shared/current-company';
import {
  LinearCalPinIcon, LinearChatsIcon, LinearDocsIcon, LinearGridIcon,
  LinearNextIcon, LinearPlusIcon, LinearSyncIcon, LinearUnreadIcon, LinearUsersIcon,
} from '../shared/LinearIcons';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {useStore} from '../shared/store-context';
import {Btn, Empty, IconBtn} from '../shared/ui';
import {computeOverviewMetrics} from './overview-metrics';

const DONUT_TOKEN_COLOR: Record<CrmTagTone, string> = {
  sky: 'var(--brand)',
  indigo: 'var(--brand)',
  teal: 'var(--brand)',
  emerald: 'var(--ok)',
  amber: 'var(--warn)',
  orange: 'var(--warn)',
  rose: 'var(--danger)',
  violet: 'var(--ink-2)',
  slate: 'var(--sep-strong)',
};

const EMPTY_CRM: CrmSnapshotDashboard = {
  totalActive: 0,
  archived: 0,
  disabled: 0,
  mustReply: 0,
  dueFollowup: 0,
  tierA: 0,
  silentActivate: 0,
  boardOpportunities: 0,
  byStage: CRM_BOARD_COLUMNS.map(col => ({key: col.key, label: col.label, tone: col.tone, count: 0})),
  byVolume: [],
  byPopularTag: [],
  byOwner: [],
  owners: [],
};

export function OverviewPage() {
  const {data, notify, syncExternalCustomer, syncExternalWorkspace} = useStore();
  const {openAccess} = useSession();
  const {company} = useCompany();
  const navigate = useNavigate();
  const {snapshot, loading: crmLoading, error: crmError, refresh: refreshCrm} = useCrmSnapshot();
  const [priorityQueue, setPriorityQueue] = useState<OverviewPriorityQueue | null>(null);
  const [priorityLoading, setPriorityLoading] = useState(true);
  const [priorityError, setPriorityError] = useState('');
  const priorityAbortRef = useRef<AbortController | null>(null);
  const [syncing, setSyncing] = useState(false);

  const refreshPriorityQueue = useCallback(async () => {
    priorityAbortRef.current?.abort();
    if (openAccess) {
      priorityAbortRef.current = null;
      setPriorityQueue(null);
      setPriorityError('');
      setPriorityLoading(false);
      return null;
    }
    const controller = new AbortController();
    priorityAbortRef.current = controller;
    setPriorityLoading(true);
    setPriorityError('');
    try {
      const next = await fetchOverviewPriorityQueue({companyId: company.id}, controller.signal);
      if (controller.signal.aborted) return null;
      setPriorityQueue(next);
      return next;
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) return null;
      setPriorityError(error instanceof Error ? error.message : '加载失败，请重试');
      return null;
    } finally {
      if (!controller.signal.aborted) setPriorityLoading(false);
    }
  }, [company.id, openAccess]);

  useEffect(() => {
    void refreshPriorityQueue();
    return () => {
      priorityAbortRef.current?.abort();
      priorityAbortRef.current = null;
    };
  }, [refreshPriorityQueue]);

  const refreshWorkspace = useEffectEvent((focused: boolean) => {
    if (syncing) return;
    void syncExternalCustomer?.();
    // useCrmSnapshot already refreshes on entry.
    if (focused) {
      void refreshCrm();
      void refreshPriorityQueue();
    }
  });

  useEffect(() => {
    let timer = window.setTimeout(() => refreshWorkspace(false), 0);
    const onFocus = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => refreshWorkspace(true), 200);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  async function syncOverview() {
    if (syncing) return;
    setSyncing(true);
    try {
      const message = await startOverviewSync(openAccess ? null : botDesktopClient);
      const workspace = await syncExternalWorkspace();
      const [latest] = await Promise.all([refreshCrm(), refreshPriorityQueue()]);
      if (workspace === 'dirty_blocked') {
        notify({text: '已保留本地修改，请先保存再刷新概览', kind: 'error'});
      } else if (workspace === 'failed' || !latest) {
        notify({text: workspace === 'failed' ? '概览未能完整刷新，请重试' : '客户统计未能刷新，请重试', kind: 'error'});
      } else {
        notify({text: message, kind: 'info'});
      }
    } finally {
      setSyncing(false);
    }
  }

  const metrics = useMemo(() => computeOverviewMetrics(data, company.id), [data, company.id]);
  const crm = useMemo(() => (snapshot ? computeSnapshotDashboard(snapshot) : EMPTY_CRM), [snapshot]);

  const maxCrmStage = Math.max(1, ...crm.byStage.map(s => s.count));
  const popularTags = crm.byPopularTag.slice(0, 8);
  const maxTagCount = Math.max(1, ...popularTags.map(t => t.count));

  // SVG Donut geometry for ALL active customer volume tags (sum strictly equals totalActive)
  const volRows = crm.byVolume;
  const volTotal = Math.max(1, crm.totalActive);
  const donutRadius = 54;
  const donutCircum = 2 * Math.PI * donutRadius;
  let donutOffset = 0;
  const donutSegments = volRows.map(v => {
    const frac = v.count / volTotal;
    const len = frac * donutCircum;
    const seg = {
      tagId: v.tagId,
      label: v.label,
      count: v.count,
      pct: Math.round(frac * 100),
      tone: v.tone,
      color: DONUT_TOKEN_COLOR[v.tone],
      dashArray: `${len.toFixed(2)} ${(donutCircum - len).toFixed(2)}`,
      dashOffset: (-donutOffset).toFixed(2),
    };
    donutOffset += len;
    return seg;
  });

  const drillTo = (params: Record<string, string>, view: 'list' | 'kanban' = 'list') => {
    const qs = new URLSearchParams({view, ...params});
    navigate(`/customers?${qs.toString()}`);
  };

  return (
    <div className="page overview-page">
      <header className="page-heading overview-heading">
        <div className="overview-head-title">
          <LinearGridIcon size={16} />
          <h1>生意概览</h1>
        </div>
        <div className="overview-head-actions">
          <IconBtn
            compact
            label="同步刷新"
            disabled={syncing}
            onClick={() => void syncOverview()}
          >
            <LinearSyncIcon size={16} className={syncing ? 'ov-spin' : undefined} />
          </IconBtn>
          <Link className="btn" to="/customers?view=kanban">商机看板</Link>
          <Link className="btn" to="/records">全部订单</Link>
          <Link className="btn primary" to="/orders/new"><LinearPlusIcon size={14} />新建订单</Link>
          <ShellRightPanelToggle placement="header"/>
        </div>
      </header>

      <section className="ov-kpi-strip" aria-label="核心经营指标">
        <Link className="ov-kpi-cell" to="/customers?filter=must_reply">
          <span className="ov-kpi-top">
            <span className="ov-kpi-label">客户刚回 · 必回</span>
            <LinearChatsIcon size={14} className="ov-kpi-icon" />
          </span>
          <strong className={`ov-kpi-value${crm.mustReply > 0 ? ' is-danger' : ''}`}>
            {crmLoading && !snapshot ? '—' : crm.mustReply}
          </strong>
        </Link>
        <Link className="ov-kpi-cell" to="/customers?filter=due_followup">
          <span className="ov-kpi-top">
            <span className="ov-kpi-label">今日到期 / 超期</span>
            <LinearCalPinIcon size={14} className="ov-kpi-icon" />
          </span>
          <strong className="ov-kpi-value">{crmLoading && !snapshot ? '—' : crm.dueFollowup}</strong>
        </Link>
        <Link className="ov-kpi-cell" to="/customers?filter=tier_a">
          <span className="ov-kpi-top">
            <span className="ov-kpi-label">A 档重点客户</span>
            <LinearUsersIcon size={14} className="ov-kpi-icon" />
          </span>
          <strong className="ov-kpi-value">{crmLoading && !snapshot ? '—' : crm.tierA}</strong>
        </Link>
        <Link className="ov-kpi-cell" to="/customers?filter=silent_activate">
          <span className="ov-kpi-top">
            <span className="ov-kpi-label">静默 ≥7 天</span>
            <LinearUnreadIcon size={14} className="ov-kpi-icon" />
          </span>
          <strong className="ov-kpi-value">{crmLoading && !snapshot ? '—' : crm.silentActivate}</strong>
        </Link>
        <Link className="ov-kpi-cell" to="/records">
          <span className="ov-kpi-top">
            <span className="ov-kpi-label">本月单证总额</span>
            <LinearDocsIcon size={14} className="ov-kpi-icon" />
          </span>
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
        </Link>
      </section>

      <div className="ov-body">
        {crmError && !snapshot && (
          <div className="ov-crm-notice" role="alert">
            <span>客户统计暂时无法加载：{crmError}</span>
            <Btn quiet onClick={() => void refreshCrm()}>重试</Btn>
          </div>
        )}

        {!openAccess && (
          <OverviewPriorityQueueSection
            queue={priorityQueue}
            loading={priorityLoading}
            error={priorityError}
            onRetry={() => void refreshPriorityQueue()}
          />
        )}

        <div className="ov-grid">
          <div className="ov-main-stack">
            <section className="ov-section" aria-labelledby="ov-crm-funnel-heading">
              <header className="ov-section-head">
                <div className="ov-section-title-group">
                  <h2 id="ov-crm-funnel-heading">商机阶段分布</h2>
                  <span className="ov-section-note">{crm.boardOpportunities}</span>
                </div>
                <Link className="ov-section-link" to="/customers?view=kanban">商机看板</Link>
              </header>
              <div className="ov-funnel-list">
                {crm.byStage.map(s => {
                  const pct = s.count > 0 ? Math.max(4, Math.round((s.count / maxCrmStage) * 100)) : 0;
                  return (
                    <button
                      type="button"
                      className="ov-drill-row"
                      key={s.key}
                      onClick={() => drillTo({stage: s.key}, 'kanban')}
                    >
                      <div className="ov-funnel-top">
                        <span className={`crm-pill is-${s.tone}`}>{s.label}</span>
                        <strong className="ov-amount">{s.count} 个商机</strong>
                      </div>
                      <div className="ov-funnel-track" aria-hidden="true">
                        <div
                          className={`ov-funnel-bar is-tone-${s.tone}`}
                          style={{transform: `scaleX(${pct / 100})`}}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="ov-section" aria-labelledby="ov-owner-heading">
              <header className="ov-section-head">
                <h2 id="ov-owner-heading">跟进人工作量</h2>
              </header>
              {!crm.byOwner.length ? (
                <p className="ov-muted-empty">—</p>
              ) : (
                <table className="ov-mini-table">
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
                          {o.mustReply > 0 ? <span className="crm-pill is-rose">{o.mustReply}</span> : '0'}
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
                <h2 id="ov-volume-heading">体量分布</h2>
                <span className="ov-section-note">{crm.totalActive}</span>
              </header>
              {!volRows.length ? (
                <p className="ov-muted-empty">—</p>
              ) : (
                <div className="ov-donut-wrap">
                  <div className="ov-donut-svg-box">
                    <svg viewBox="0 0 148 148" width="144" height="144" role="img" aria-label={`体量分布，共 ${crm.totalActive} 位活跃客户`}>
                      <circle cx="74" cy="74" r={donutRadius} fill="none" stroke="var(--surface-2)" strokeWidth="14" />
                      {donutSegments.map(seg => (
                        <circle
                          key={seg.tagId}
                          cx="74"
                          cy="74"
                          r={donutRadius}
                          fill="none"
                          stroke={seg.color}
                          strokeWidth="14"
                          strokeDasharray={seg.dashArray}
                          strokeDashoffset={seg.dashOffset}
                          transform="rotate(-90 74 74)"
                          className="ov-donut-slice"
                          onClick={() => drillTo({tag: seg.tagId})}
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
                        key={seg.tagId}
                        className="ov-donut-legend-row"
                        onClick={() => drillTo({tag: seg.tagId})}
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

            <section className="ov-section" aria-labelledby="ov-tag-heading">
              <header className="ov-section-head">
                <h2 id="ov-tag-heading">热门标签</h2>
              </header>
              {!popularTags.length ? (
                <p className="ov-muted-empty">—</p>
              ) : (
                <div className="ov-funnel-list">
                  {popularTags.map(tag => {
                    const pct = Math.max(5, Math.round((tag.count / maxTagCount) * 100));
                    return (
                      <button
                        type="button"
                        className="ov-drill-row"
                        key={tag.tagId}
                        onClick={() => drillTo({tag: tag.tagId})}
                      >
                        <div className="ov-funnel-top">
                          <span className={`crm-pill is-${tag.tone}`}>{tag.label}</span>
                          <strong className="ov-amount">{tag.count} 位</strong>
                        </div>
                        <div className="ov-funnel-track" aria-hidden="true">
                          <div className={`ov-funnel-bar is-tone-${tag.tone}`} style={{transform: `scaleX(${pct / 100})`}} />
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </div>

        <section className="ov-section" aria-labelledby="ov-attention-heading">
          <header className="ov-section-head">
            <h2 id="ov-attention-heading">优先推进的订单与单证</h2>
          </header>
          {!metrics.attentionList.length ? (
            <div className="ov-empty-wrap">
              <Empty title="当前公司还没有订单" variant="tray">
                <Link className="btn primary" to="/orders/new"><LinearPlusIcon size={14} />新建第一张订单</Link>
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
                      <LinearNextIcon size={14} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

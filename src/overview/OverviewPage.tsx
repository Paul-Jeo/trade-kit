import {useEffect, useEffectEvent, useMemo, useRef, useState} from 'react';
import {Link, useNavigate} from 'react-router-dom';
import {today, type OrderStage} from '../domain';
import {stageNames} from '../orders/OrderStage';
import {useSession} from '../shared/Accounts';
import {botDesktopClient} from '../shared/bot-desktop-client';
import {BrandMark} from '../shared/BrandMark';
import {useCrmSnapshot} from '../shared/crm-store';
import {useCompany} from '../shared/current-company';
import {
  LinearChevronRightIcon, LinearCloseIcon, LinearPlusIcon, LinearSyncIcon,
} from '../shared/LinearIcons';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {useStore} from '../shared/store-context';
import {Btn, Empty, IconBtn, Modal} from '../shared/ui';
import {companyOrders, computeOverviewBi, type OverviewScope, type OverviewSession} from './overview-metrics';
import {startOverviewSync} from './overview-sync';
import {
  customerPrimaryStageLabel, filterOverviewOrders, formatShortMonthDay,
  overviewMonthOptions, priorityCustomersOf, type OverviewCrmTab,
  type OverviewOrderTab, type OverviewUnit, type OverviewWorkTab,
} from './overview-view';
import {OverviewCrmPanels} from './OverviewCrmPanels';
import {OverviewGauge} from './OverviewGauge';
import {OverviewArrowUpRightIcon, OverviewInfoIcon, OverviewWarnIcon} from './OverviewIcons';
import {OverviewTrendChart} from './OverviewTrendChart';

const ORDER_TABLE_INITIAL_LIMIT = 10;

export function OverviewPage() {
  const {data, notify, syncExternalCustomer, syncExternalWorkspace} = useStore();
  const {user, openAccess} = useSession();
  const {company} = useCompany();
  const navigate = useNavigate();
  const {snapshot, loading: crmLoading, error: crmError, refresh: refreshCrm} = useCrmSnapshot();

  const [syncing, setSyncing] = useState(false);
  const [requestedScope, setRequestedScope] = useState<OverviewScope | undefined>(undefined);
  const [selectedMonth, setSelectedMonth] = useState<string | undefined>(undefined);
  const [selectedCurrency, setSelectedCurrency] = useState<string | undefined>(undefined);
  const [unit, setUnit] = useState<OverviewUnit>('amount');
  const [workTabOverride, setWorkTabOverride] = useState<OverviewWorkTab | null>(null);
  const [crmTab, setCrmTab] = useState<OverviewCrmTab>('volume');
  const [orderTab, setOrderTab] = useState<OverviewOrderTab>('all');
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [selectedStage, setSelectedStage] = useState<OrderStage | null>(null);
  const [showAllOrders, setShowAllOrders] = useState(false);
  const [basisOpen, setBasisOpen] = useState(false);

  const ordersSectionRef = useRef<HTMLElement>(null);

  const refreshWorkspace = useEffectEvent((focused: boolean) => {
    if (syncing) return;
    void syncExternalCustomer?.();
    if (focused) void refreshCrm();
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
      const latest = await refreshCrm();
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

  const currentMonth = useMemo(() => today().slice(0, 7), []);

  const overviewSession = useMemo<OverviewSession>(() => ({
    user: {id: user.id, name: user.name, role: user.role},
    openAccess,
  }), [user.id, user.name, user.role, openAccess]);

  const monthOptions = useMemo(
    () => overviewMonthOptions(data.quotes, company.id, currentMonth, selectedMonth),
    [data.quotes, company.id, currentMonth, selectedMonth],
  );

  const bi = useMemo(
    () => computeOverviewBi(data, company.id, snapshot, overviewSession, {
      scope: requestedScope,
      month: selectedMonth,
      currency: selectedCurrency,
    }),
    [data, company.id, snapshot, overviewSession, requestedScope, selectedMonth, selectedCurrency],
  );

  const latestOrderMonth = useMemo(() => {
    const months = companyOrders(data.quotes, company.id)
      .filter(q => /^\d{4}-\d{2}-\d{2}$/.test(q.date || ''))
      .map(q => q.date.slice(0, 7))
      .sort((a, b) => b.localeCompare(a));
    return months[0] ?? null;
  }, [data.quotes, company.id]);

  const workTab: OverviewWorkTab = workTabOverride ?? (bi.scope === 'mine' ? 'customers' : 'orders');

  const filteredOrders = useMemo(
    () => filterOverviewOrders(bi.orders, {
      day: selectedDay,
      stage: selectedStage,
      onlyMissing: orderTab === 'missing',
    }),
    [bi.orders, selectedDay, selectedStage, orderTab],
  );

  const priorityCustomers = useMemo(() => priorityCustomersOf(bi.crm), [bi.crm]);

  const hasOrderFilters = selectedDay !== null || selectedStage !== null || orderTab === 'missing';

  const scrollToOrders = () => {
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    ordersSectionRef.current?.scrollIntoView({behavior: reduced ? 'auto' : 'smooth', block: 'nearest'});
  };

  const clearOrderFilters = () => {
    setSelectedDay(null);
    setSelectedStage(null);
    setOrderTab('all');
    setShowAllOrders(false);
  };

  const handleScopeChange = (next: OverviewScope) => {
    if (!bi.scopeSupport.availableScopes.includes(next)) return;
    setRequestedScope(next);
    setWorkTabOverride(null);
    clearOrderFilters();
  };

  const handleMonthChange = (nextMonth: string) => {
    setSelectedMonth(nextMonth);
    clearOrderFilters();
  };

  const handleCurrencyChange = (nextCurrency: string) => {
    setSelectedCurrency(nextCurrency);
    clearOrderFilters();
  };

  const drillUrl = (params: Record<string, string>, view: 'list' | 'kanban' = 'list') => {
    const qs = new URLSearchParams({view});
    if (bi.scope === 'mine' && !params.owner && user.name.trim()) {
      qs.set('owner', user.name.trim());
    }
    for (const [k, v] of Object.entries(params)) {
      if (v) qs.set(k, v);
    }
    return `/customers?${qs.toString()}`;
  };

  const drillTo = (params: Record<string, string>, view: 'list' | 'kanban' = 'list') => {
    navigate(drillUrl(params, view));
  };

  const crm = bi.crm;
  const crmPending = crmLoading && !snapshot;
  const shippingCount = bi.stages.find(s => s.stage === 'shipping')?.count ?? 0;
  const mustTierA = crm ? crm.mustReplyCustomers.filter(c => c.tier === 'A').length : 0;
  const dueTierA = crm ? crm.dueCustomers.filter(c => c.tier === 'A').length : 0;
  const silentShare = crm && crm.totalActive > 0
    ? `占活跃客户 ${((crm.silentActivate / crm.totalActive) * 100).toFixed(1)}%`
    : '暂无活跃客户';

  const canTeam = bi.scopeSupport.availableScopes.includes('team');
  const canMine = bi.scopeSupport.availableScopes.includes('mine');

  const unassignedText = bi.unassigned && (bi.unassigned.orders > 0 || bi.unassigned.customers > 0)
    ? `未归属统计：当月 ${bi.unassigned.orders} 单订单、${bi.unassigned.customers} 位活跃客户未关联负责人`
    : null;

  const orderKpis = (
    <>
      <button
        type="button"
        className="ov-kpi"
        data-kpi="month-orders"
        onClick={() => {
          clearOrderFilters();
          scrollToOrders();
        }}
      >
        <span className="ov-key">
          <i className="ov-dot" style={{background: 'var(--brand)'}}/>
          当月订单
        </span>
        <span className="ov-val">
          <b>{bi.monthTotals.count}</b>
          <small>单</small>
        </span>
        <OverviewArrowUpRightIcon size={16} className="ov-kpi-arrow"/>
        <span className="ov-caption">发货阶段 {shippingCount} 单</span>
      </button>

      <button
        type="button"
        className="ov-kpi"
        data-kpi="missing-orders"
        onClick={() => {
          setSelectedDay(null);
          setSelectedStage(null);
          setOrderTab('missing');
          setShowAllOrders(false);
          scrollToOrders();
        }}
      >
        <span className="ov-key">
          <i className="ov-dot" style={{background: 'var(--warn)'}}/>
          资料待补
        </span>
        <span className="ov-val">
          <b className={bi.missingOrders.length > 0 ? 'ov-attention' : undefined}>
            {bi.missingOrders.length}
          </b>
          <small>单</small>
        </span>
        <OverviewArrowUpRightIcon size={16} className="ov-kpi-arrow"/>
        <span className="ov-caption">{bi.completeCount} 单资料齐全</span>
      </button>
    </>
  );

  const crmKpis = (
    <>
      <Link className="ov-kpi" data-kpi="active-customers" to={drillUrl({})}>
        <span className="ov-key">
          <i className="ov-dot" style={{background: 'var(--tone-teal-bar)'}}/>
          活跃客户
        </span>
        <span className="ov-val">
          <b>{crmPending || !crm ? '—' : crm.totalActive}</b>
          <small>人</small>
        </span>
        <OverviewArrowUpRightIcon size={16} className="ov-kpi-arrow"/>
        <span className="ov-caption">
          {crmPending ? '加载中…' : crm ? `A 档重点 ${crm.tierA} 人` : '客户统计暂不可用'}
        </span>
      </Link>

      <Link className="ov-kpi" data-kpi="must-reply" to={drillUrl({filter: 'must_reply'})}>
        <span className="ov-key">
          <i className="ov-dot" style={{background: 'var(--danger)'}}/>
          待回复客户
        </span>
        <span className="ov-val">
          <b className={crm && crm.mustReply > 0 ? 'ov-negative' : undefined}>
            {crmPending || !crm ? '—' : crm.mustReply}
          </b>
          <small>人</small>
        </span>
        <OverviewArrowUpRightIcon size={16} className="ov-kpi-arrow"/>
        <span className="ov-caption">
          {crmPending ? '加载中…' : crm ? `A 档重点 ${mustTierA} 人` : '客户统计暂不可用'}
        </span>
      </Link>

      <Link className="ov-kpi" data-kpi="due-followup" to={drillUrl({filter: 'due_followup'})}>
        <span className="ov-key">
          <i className="ov-dot" style={{background: 'var(--warn)'}}/>
          到期跟进
        </span>
        <span className="ov-val">
          <b>{crmPending || !crm ? '—' : crm.dueFollowup}</b>
          <small>人</small>
        </span>
        <OverviewArrowUpRightIcon size={16} className="ov-kpi-arrow"/>
        <span className="ov-caption">
          {crmPending ? '加载中…' : crm ? (dueTierA > 0 ? `A 档重点 ${dueTierA} 人` : '到期需联系') : '客户统计暂不可用'}
        </span>
      </Link>

      <Link className="ov-kpi" data-kpi="silent-customers" to={drillUrl({filter: 'silent_activate'})}>
        <span className="ov-key">
          <i className="ov-dot" style={{background: 'var(--tone-slate-bar)'}}/>
          静默 ≥7 天
        </span>
        <span className="ov-val">
          <b>{crmPending || !crm ? '—' : crm.silentActivate}</b>
          <small>人</small>
        </span>
        <OverviewArrowUpRightIcon size={16} className="ov-kpi-arrow"/>
        <span className="ov-caption">
          {crmPending ? '加载中…' : crm ? silentShare : '客户统计暂不可用'}
        </span>
      </Link>
    </>
  );

  const visibleOrders = showAllOrders ? filteredOrders : filteredOrders.slice(0, ORDER_TABLE_INITIAL_LIMIT);

  return (
    <div className="page overview-page">
      <div className="ov-app">
        <header className="ov-bar">
          <div className="ov-row ov-title-block">
            <div className="ov-row ov-identity">
              <BrandMark size={24} className="ov-wordmark"/>
              <h1>生意概览</h1>
            </div>
            <span className="ov-divide" aria-hidden="true"/>
            <div className="ov-tabset" role="group" aria-label="统计范围">
              <button
                type="button"
                aria-pressed={bi.scope === 'team'}
                disabled={!canTeam}
                title={!canTeam ? (bi.scopeSupport.unsupportedReason ?? '当前账号仅可查看本人范围') : undefined}
                onClick={() => handleScopeChange('team')}
              >
                团队
              </button>
              <button
                type="button"
                aria-pressed={bi.scope === 'mine'}
                disabled={!canMine}
                title={!canMine ? (bi.scopeSupport.unsupportedReason ?? '当前工作区不支持个人范围') : undefined}
                onClick={() => handleScopeChange('mine')}
              >
                我的
              </button>
            </div>
          </div>

          <div className="ov-row ov-filters">
            <select
              className="ov-select"
              aria-label="订单月份"
              value={bi.month}
              onChange={e => handleMonthChange(e.target.value)}
            >
              {monthOptions.map(opt => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>

            <select
              className="ov-select"
              aria-label="单证币种"
              value={bi.currency}
              onChange={e => handleCurrencyChange(e.target.value)}
            >
              {bi.currencies.map(cur => (
                <option key={cur} value={cur}>{cur}</option>
              ))}
            </select>

            <IconBtn
              compact
              label="同步刷新"
              disabled={syncing}
              onClick={() => void syncOverview()}
            >
              <LinearSyncIcon size={16} className={syncing ? 'ov-spin' : undefined}/>
            </IconBtn>

            <Link className="btn ov-extra" to={drillUrl({}, 'kanban')}>商机看板</Link>
            <Link className="btn ov-extra" to="/records">全部订单</Link>
            <Link className="btn primary ov-primary-btn" to="/orders/new">
              <LinearPlusIcon size={14}/>
              新建订单
            </Link>
            <ShellRightPanelToggle placement="header"/>
          </div>
        </header>

        {crmError && !snapshot && (
          <div className="ov-alert" role="alert">
            <span className="ov-row">
              <OverviewWarnIcon size={16} className="ov-attention"/>
              <span>客户统计暂时无法加载：{crmError}</span>
            </span>
            <Btn onClick={() => void refreshCrm()}>重试</Btn>
          </div>
        )}

        {(bi.scopeNotice || unassignedText) && (
          <div className="ov-scope-notice" role="status">
            <OverviewInfoIcon size={14} className="ov-scope-icon"/>
            <span>
              {[bi.scopeNotice, unassignedText].filter(Boolean).join(' · ')}
            </span>
          </div>
        )}

        <section className="ov-strip" aria-label="订单指标与当前客户跟进">
          {bi.scope === 'mine' ? (
            <>
              {crmKpis}
              {orderKpis}
            </>
          ) : (
            <>
              {orderKpis}
              {crmKpis}
            </>
          )}
        </section>

        <div className="ov-hero">
          <OverviewTrendChart
            bi={bi}
            unit={unit}
            selectedDay={selectedDay}
            selectedStage={selectedStage}
            onUnitChange={setUnit}
            onSelectDay={date => {
              setSelectedDay(date);
              setShowAllOrders(false);
            }}
            onSelectStage={stage => {
              setSelectedStage(stage);
              setShowAllOrders(false);
            }}
            onViewAllOrders={() => {
              clearOrderFilters();
              scrollToOrders();
            }}
            onOpenBasis={() => setBasisOpen(true)}
          />

          <OverviewGauge
            bi={bi}
            selectedStage={selectedStage}
            onShowMissing={() => {
              setSelectedDay(null);
              setSelectedStage(null);
              setOrderTab('missing');
              setShowAllOrders(false);
              scrollToOrders();
            }}
            onSelectStage={stage => {
              setSelectedStage(stage);
              setShowAllOrders(false);
              scrollToOrders();
            }}
          />

          <section className="ov-work" aria-labelledby="ov-work-heading">
            <div className="ov-section-head">
              <div className="ov-row">
                <h2 id="ov-work-heading">优先处理</h2>
              </div>
              <div className="ov-tabset" role="group" aria-label="优先处理对象">
                <button
                  type="button"
                  aria-pressed={workTab === 'orders'}
                  onClick={() => setWorkTabOverride('orders')}
                >
                  订单
                </button>
                <button
                  type="button"
                  aria-pressed={workTab === 'customers'}
                  onClick={() => setWorkTabOverride('customers')}
                >
                  客户
                </button>
              </div>
            </div>

            {workTab === 'orders' ? (
              bi.orders.length ? (
                <>
                  <div className="ov-task-list">
                    {bi.orders.slice(0, 4).map(o => (
                      <Link
                        key={o.id}
                        className="ov-task"
                        to={`/orders/${o.id}/${o.targetSection}`}
                      >
                        <b>{o.customer}</b>
                        <span className={o.issueCount > 0 ? 'ov-attention' : 'ov-dim'}>
                          {o.issueCount > 0 ? `缺 ${o.issueCount} 项` : stageNames[o.stage]}
                        </span>
                        <span className="ov-dim">
                          {o.number} · {formatShortMonthDay(o.date)}
                        </span>
                        <span className="ov-task-amount">{o.amountText}</span>
                      </Link>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="ov-link ov-work-foot"
                    onClick={() => {
                      clearOrderFilters();
                      scrollToOrders();
                    }}
                  >
                    查看全部 {bi.orders.length} 单
                    <LinearChevronRightIcon size={14}/>
                  </button>
                </>
              ) : (
                <p className="ov-empty-inline">当前范围暂无订单</p>
              )
            ) : !crm ? (
              <p className="ov-empty-inline">{crmPending ? '正在加载客户数据…' : '客户数据暂不可用'}</p>
            ) : priorityCustomers.length ? (
              <>
                <div className="ov-task-list">
                  {priorityCustomers.slice(0, 4).map(c => {
                    const flag = c.mustReply
                      ? {text: '待回复', cls: 'ov-negative'}
                      : c.dueFollowup
                        ? {text: '到期跟进', cls: 'ov-attention'}
                        : c.silentActivate
                          ? {text: '静默 ≥7 天', cls: 'ov-dim'}
                          : {text: 'A 档重点', cls: 'ov-dim'};
                    return (
                      <Link
                        key={c.customerId}
                        className="ov-task"
                        to={`/customers?customer=${encodeURIComponent(c.customerId)}`}
                      >
                        <b>{c.name || '未命名客户'}</b>
                        <span className={flag.cls}>{flag.text}</span>
                        <span className="ov-dim">
                          {[c.owners.join('、') || '未分配', c.tags[0]?.label].filter(Boolean).join(' · ')}
                        </span>
                        <span className="ov-dim">{customerPrimaryStageLabel(crm, c.customerId)}</span>
                      </Link>
                    );
                  })}
                </div>
                <Link
                  className="ov-link ov-work-foot"
                  to={drillUrl(crm.mustReply > 0 ? {filter: 'must_reply'} : {})}
                >
                  查看全部 {priorityCustomers.length} 位
                  <LinearChevronRightIcon size={14}/>
                </Link>
              </>
            ) : (
              <p className="ov-empty-inline">当前没有待跟进客户</p>
            )}
          </section>
        </div>

        <OverviewCrmPanels
          bi={bi}
          crmTab={crmTab}
          onCrmTabChange={setCrmTab}
          drillTo={drillTo}
          drillUrl={drillUrl}
        />

        <div className="ov-bottom">
          <section ref={ordersSectionRef} className="ov-box" aria-labelledby="ov-orders-heading">
            <div className="ov-section-head">
              <div className="ov-row ov-wrap">
                <h2 id="ov-orders-heading">优先推进的订单</h2>
                <span className="ov-count">
                  {hasOrderFilters
                    ? `筛选 ${filteredOrders.length} / ${bi.orders.length} 单`
                    : `${bi.orders.length} 单 · ${bi.missingOrders.length} 单缺项`}
                </span>
              </div>
              <div className="ov-row ov-wrap">
                <div className="ov-tabset" role="group" aria-label="订单筛选">
                  <button
                    type="button"
                    aria-pressed={orderTab === 'all'}
                    onClick={() => {
                      setOrderTab('all');
                      setShowAllOrders(false);
                    }}
                  >
                    全部
                  </button>
                  <button
                    type="button"
                    aria-pressed={orderTab === 'missing'}
                    onClick={() => {
                      setOrderTab('missing');
                      setShowAllOrders(false);
                    }}
                  >
                    仅缺项
                  </button>
                </div>
                <Link className="ov-link" to="/records">
                  查看全部
                  <LinearChevronRightIcon size={14}/>
                </Link>
              </div>
            </div>

            {hasOrderFilters && (
              <div className="ov-filter-bar" role="region" aria-label="已选订单筛选条件">
                {selectedDay && (
                  <button
                    type="button"
                    className="ov-filter-chip"
                    title="点击移除日期筛选"
                    onClick={() => setSelectedDay(null)}
                  >
                    日期：{selectedDay}
                    <LinearCloseIcon size={12}/>
                  </button>
                )}
                {selectedStage && (
                  <button
                    type="button"
                    className="ov-filter-chip"
                    title="点击移除阶段筛选"
                    onClick={() => setSelectedStage(null)}
                  >
                    阶段：{stageNames[selectedStage]}
                    <LinearCloseIcon size={12}/>
                  </button>
                )}
                {orderTab === 'missing' && (
                  <button
                    type="button"
                    className="ov-filter-chip"
                    title="点击移除缺项筛选"
                    onClick={() => setOrderTab('all')}
                  >
                    仅缺项
                    <LinearCloseIcon size={12}/>
                  </button>
                )}
                <button
                  type="button"
                  className="ov-link ov-clear-filters"
                  onClick={clearOrderFilters}
                >
                  清除筛选
                </button>
              </div>
            )}

            {!bi.orders.length ? (
              <div className="ov-empty-wrap">
                <Empty title="当前范围暂无订单" variant="tray">
                  <div className="ov-row ov-wrap ov-empty-actions">
                    {latestOrderMonth && latestOrderMonth !== bi.month && (
                      <Btn onClick={() => handleMonthChange(latestOrderMonth)}>
                        查看 {latestOrderMonth}
                      </Btn>
                    )}
                    <Link className="btn primary" to="/orders/new">
                      <LinearPlusIcon size={14}/>
                      新建订单
                    </Link>
                  </div>
                </Empty>
              </div>
            ) : !filteredOrders.length ? (
              <div className="ov-filtered-empty">
                <p className="ov-dim">当前筛选条件下没有订单。</p>
                <Btn onClick={clearOrderFilters}>清除筛选</Btn>
              </div>
            ) : (
              <>
                <div className="ov-tablegrid">
                  <div className="ov-trow ov-ord ov-th">
                    <span>客户</span>
                    <span className="ov-wide-col">订单号</span>
                    <span className="ov-wide-col">跟进人</span>
                    <span className="ov-orddate">订单日期</span>
                    <span>阶段</span>
                    <span>单证金额</span>
                    <span>待补资料</span>
                    <span aria-hidden="true"/>
                  </div>
                  {visibleOrders.map(o => (
                    <Link
                      key={o.id}
                      className="ov-trow ov-ord"
                      to={`/orders/${o.id}/${o.targetSection}`}
                    >
                      <span className="ov-ell">{o.customer}</span>
                      <span className="ov-wide-col ov-dim ov-mono">{o.number}</span>
                      <span className="ov-wide-col ov-ell">{o.owners.length ? o.owners.join('、') : '未分配'}</span>
                      <span className="ov-orddate ov-dim">{o.date || '—'}</span>
                      <span className="ov-stage-label">{stageNames[o.stage]}</span>
                      <span className="ov-cash">{o.amountText}</span>
                      <span className={`ov-flag${o.issueCount > 0 ? ' ov-attention' : ' ov-dim'}`}>
                        {o.issueCount > 0 ? `缺 ${o.issueCount} 项` : '齐全'}
                      </span>
                      <LinearChevronRightIcon size={14} className="ov-row-chevron"/>
                    </Link>
                  ))}
                </div>
                {filteredOrders.length > ORDER_TABLE_INITIAL_LIMIT && (
                  <div className="ov-more-row">
                    <Btn quiet onClick={() => setShowAllOrders(v => !v)}>
                      {showAllOrders ? '收起列表' : `展开全部 ${filteredOrders.length} 单`}
                    </Btn>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      </div>

      {basisOpen && (
        <Modal title="统计口径" onClose={() => setBasisOpen(false)}>
          <dl className="ov-basis-list">
            <div className="ov-basis-pair">
              <dt>月份与币种</dt>
              <dd>按订单日期与单一币种筛选，不跨币种合计。</dd>
            </div>
            <div className="ov-basis-pair">
              <dt>单证总额</dt>
              <dd>单证额（含报价，非实收）。报价阶段按报价单统计，成交或发货阶段按已购项目统计；金额缺失时显示 —，不计作 0。</dd>
            </div>
            <div className="ov-basis-pair">
              <dt>订单阶段</dt>
              <dd>按当前阶段分组，非历史转化。</dd>
            </div>
            <div className="ov-basis-pair">
              <dt>资料齐全率</dt>
              <dd>当月无单证缺项的订单占比；当月无订单时显示 —。</dd>
            </div>
            <div className="ov-basis-pair">
              <dt>客户与商机</dt>
              <dd>当前工作区快照，与所选统计范围一致，不随订单月份和币种变化。</dd>
            </div>
          </dl>
        </Modal>
      )}
    </div>
  );
}

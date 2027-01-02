import {useState, type CSSProperties, type FormEvent} from 'react';
import type {
  FollowupQueue,
  LeadSummary,
  MarketResearchReport,
  ProspectBatchSummary,
  ProspectContactLog,
  ProspectOutreachDraft,
  ProspectSource,
} from '../prospect-types';
import {
  LinearBoxIcon,
  LinearBuildingIcon,
  LinearChevronRightIcon,
  LinearClockIcon,
  LinearEditIcon,
  LinearGuardIcon,
  LinearInfoIcon,
  LinearPlusIcon,
  LinearRadarIcon,
  LinearRobotIcon,
} from './ProspectingIcons';
import {
  buildProspectingBotPrompt,
  computeProspectingOverviewMetrics,
  formatPct,
  isDraftPendingApproval,
  leadNeedsVerification,
  type BotSearchFormValues,
  type ProspectingViewId,
} from './prospecting-b1-state';
import {formatShortTimestamp, sourceModeLabel} from './prospecting-state';

function MicroTickChart({values, label}: {values: readonly number[]; label: string}) {
  const safeValues = values.length > 0 ? values : [0];
  const width = 160;
  const height = 24;
  const step = width / safeValues.length;
  const max = Math.max(...safeValues, 1);

  return (
    <svg
      className="p-u-svg"
      viewBox={`0 0 ${width} ${height}`}
      height={height}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
    >
      {safeValues.map((v, i) => {
        const hh = v > 0 ? Math.max(4, (v / max) * height) : 2;
        const x = Number((i * step + step / 2).toFixed(1));
        const y2 = Number((height - hh).toFixed(1));
        const active = v > 0 && i < 4;
        return (
          <line
            key={i}
            x1={x}
            x2={x}
            y1={height}
            y2={y2}
            stroke={active ? 'var(--brand)' : 'var(--sep-strong)'}
            strokeWidth="4"
            strokeLinecap="round"
          />
        );
      })}
    </svg>
  );
}

function MicroProgressBar({
  value,
  color = 'var(--brand)',
  label,
}: {
  value: number;
  color?: string;
  label: string;
}) {
  const pct = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div
      className="p-u-bar"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-label={label}
    >
      <i style={{'--p-v': pct, '--p-c': color} as CSSProperties}/>
    </div>
  );
}

export interface ProspectingFailedScopes {
  workspace?: boolean;
  leads?: boolean;
  drafts?: boolean;
  followups?: boolean;
  analytics?: boolean;
}

export function ProspectingOverview({
  mode,
  leads,
  drafts,
  followups,
  logs,
  batches,
  reports,
  selectedBatchId,
  failedScopes,
  showForm,
  onToggleForm,
  onSubmitBotSearch,
  onAskBot,
  onDrilldown,
  onSelectSource,
  onOpenBatchReport,
  onOpenMethod,
  onSelectHs,
}: {
  mode: 'home' | 'jobs';
  leads: readonly LeadSummary[];
  drafts: readonly ProspectOutreachDraft[];
  followups: readonly FollowupQueue['followups'][number][];
  logs: readonly ProspectContactLog[];
  batches: readonly ProspectBatchSummary[];
  reports: readonly MarketResearchReport[];
  selectedBatchId: string | null;
  failedScopes?: ProspectingFailedScopes;
  showForm: boolean;
  onToggleForm: (open: boolean) => void;
  onSubmitBotSearch: (prompt: string) => void;
  onAskBot: () => void;
  onDrilldown: (view: ProspectingViewId, filter?: string) => void;
  onSelectSource: (source: ProspectSource) => void;
  onOpenBatchReport: (batchId: string) => void;
  onOpenMethod: () => void;
  onSelectHs: (reportId: string, code: string, hsVersion: number) => Promise<void>;
}) {
  const [chartTab, setChartTab] = useState<'flow' | 'source'>('flow');
  const [formValues, setFormValues] = useState<BotSearchFormValues>({
    product: '',
    region: '',
    buyerType: '',
    exclude: '',
  });
  const [formError, setFormError] = useState('');
  const [switchingHsId, setSwitchingHsId] = useState<string | null>(null);

  const metrics = computeProspectingOverviewMetrics({
    leads,
    drafts,
    followups,
    logs,
    batches,
  });

  const visibleBatches = selectedBatchId
    ? batches.filter(b => b.id === selectedBatchId)
    : batches;

  const draftByLead = new Map<string, ProspectOutreachDraft>();
  for (const d of drafts) draftByLead.set(d.leadId, d);
  const logsByLead = new Map<string, ProspectContactLog[]>();
  for (const l of logs) {
    const arr = logsByLead.get(l.leadId) ?? [];
    arr.push(l);
    logsByLead.set(l.leadId, arr);
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    if (!formValues.product.trim() || !formValues.region.trim()) {
      setFormError('请填写产品和目标市场后再交给 Bot');
      return;
    }
    setFormError('');
    onSubmitBotSearch(buildProspectingBotPrompt(formValues));
  }

  const checkedPct = metrics.totalLeads > 0
    ? Math.round((metrics.verifiedLeads * 100) / metrics.totalLeads)
    : 0;
  const uncontactedBase = Math.max(1, metrics.pendingDraftCount + metrics.toVerifyCount);
  const draftReadyPct = Math.round((metrics.pendingDraftCount * 100) / uncontactedBase);

  const funnelStages = [
    {id: 'all' as const, filter: 'any', label: '候选企业', val: metrics.totalLeads, prev: metrics.totalLeads, color: 'var(--brand)'},
    {id: 'all' as const, filter: 'checked', label: '背调通过', val: metrics.verifiedLeads, prev: metrics.totalLeads, color: 'var(--tone-indigo-bar)'},
    {id: 'all' as const, filter: 'sent', label: '已联系', val: metrics.contactedCount, prev: metrics.verifiedLeads, color: 'var(--tone-teal-bar)'},
    {id: 'feedback' as const, filter: 'reply', label: '已回复', val: metrics.repliedCount, prev: metrics.contactedCount, color: 'var(--tone-emerald-bar)'},
  ];
  const maxFunnel = Math.max(1, metrics.totalLeads);

  const otherContacted = Math.max(
    0,
    metrics.contactedCount - metrics.repliedCount - metrics.dueTotal - metrics.bouncedCount - metrics.dncCount,
  );
  const replySegments = [
    {val: metrics.repliedCount, color: 'var(--tone-emerald-bar)'},
    {val: metrics.dueTotal + otherContacted, color: 'var(--sep-strong)'},
    {val: metrics.bouncedCount, color: 'var(--tone-amber-bar)'},
    {val: metrics.dncCount, color: 'var(--tone-rose-bar)'},
  ].filter(seg => seg.val > 0);

  const replyBreakdown = [
    {view: 'feedback' as const, filter: 'reply', label: '已回复', val: metrics.repliedCount, color: 'var(--tone-emerald-bar)'},
    {view: 'due' as const, filter: 'any', label: '跟进中', val: metrics.dueTotal, color: 'var(--sep-strong)'},
    {view: 'feedback' as const, filter: 'bounce', label: '硬退信', val: metrics.bouncedCount, color: 'var(--tone-amber-bar)'},
    {view: 'dnc' as const, filter: 'any', label: '禁联 / 拒绝', val: metrics.dncCount, color: 'var(--tone-rose-bar)'},
  ];

  const leadsFailed = Boolean(failedScopes?.leads);
  const draftsFailed = Boolean(failedScopes?.drafts);
  const followupsFailed = Boolean(failedScopes?.followups);
  const replyFailed = Boolean(failedScopes?.followups && failedScopes?.analytics);
  const allCoreFailed = Boolean(failedScopes?.workspace && failedScopes?.leads);
  const isEmpty = leads.length === 0 && batches.length === 0 && !allCoreFailed;

  return (
    <div className="p-stack">
      {showForm && (
        <form className="p-form" onSubmit={handleFormSubmit} data-prospecting-bot-form="true">
          <label className="p-field">
            <span>产品</span>
            <input
              name="product"
              value={formValues.product}
              onChange={e => {
                setFormValues(prev => ({...prev, product: e.target.value}));
                if (formError) setFormError('');
              }}
              placeholder="例如：包装设备、LED 投光灯…"
              maxLength={64}
              autoComplete="off"
            />
          </label>
          <label className="p-field">
            <span>目标市场</span>
            <input
              name="region"
              value={formValues.region}
              onChange={e => {
                setFormValues(prev => ({...prev, region: e.target.value}));
                if (formError) setFormError('');
              }}
              placeholder="例如：越南、泰国…"
              maxLength={64}
              autoComplete="off"
            />
          </label>
          <label className="p-field">
            <span>客户类型</span>
            <input
              name="buyerType"
              value={formValues.buyerType}
              onChange={e => setFormValues(prev => ({...prev, buyerType: e.target.value}))}
              placeholder="例如：经销商、进口商…"
              maxLength={64}
              autoComplete="off"
            />
          </label>
          <label className="p-field">
            <span>排除项</span>
            <input
              name="exclude"
              value={formValues.exclude}
              onChange={e => setFormValues(prev => ({...prev, exclude: e.target.value}))}
              placeholder="选填，如零售门店…"
              maxLength={64}
              autoComplete="off"
            />
          </label>
          <button type="submit" className="p-btn-primary">
            <LinearRobotIcon size={15}/>
            <span>交给 Bot</span>
          </button>
          {formError && (
            <p className="p-form-error" role="alert">
              {formError}
            </p>
          )}
        </form>
      )}

      {allCoreFailed && leads.length === 0 && batches.length === 0 ? (
        <section className="p-plane p-zerobox" role="alert" data-prospecting-error-empty="true">
          <LinearRadarIcon size={28}/>
          <h2>暂无法读取获客数据</h2>
          <p className="p-minor">请点击上方「重试」重新拉取任务与企业列表，系统不会将读取失败显示为 0。</p>
        </section>
      ) : isEmpty ? (
        <section className="p-plane p-zerobox" data-prospecting-empty="true">
          <LinearRadarIcon size={28}/>
          <h2>还没有获客任务</h2>
          <p className="p-minor">在右侧告诉 Bot 想找的客户，或点上方手动填写四项条件；Bot 只生成待审草稿，绝不会自动发信。</p>
          <div className="p-flex">
            <button type="button" className={showForm ? 'p-btn' : 'p-btn-primary'} onClick={onAskBot}>
              告诉 Bot
            </button>
            {!showForm && (
              <button type="button" className="p-btn" onClick={() => onToggleForm(true)}>
                手动填写
              </button>
            )}
          </div>
        </section>
      ) : (
        <>
          {mode === 'home' && (
            <>
              <section className="p-kpi-grid" aria-label="核心获客指标" data-prospecting-kpis="true">
                <button
                  type="button"
                  className="p-kpi-card"
                  onClick={() => onDrilldown('all')}
                  aria-label={`候选企业 ${metrics.totalLeads}，背调通过 ${metrics.verifiedLeads} 家`}
                >
                  <div className="p-kpi-top">
                    <span className="p-kpi-label">
                      <LinearBuildingIcon size={14}/>
                      <span>候选企业</span>
                    </span>
                    <LinearChevronRightIcon size={14} className="p-kpi-arrow"/>
                  </div>
                  <div className="p-kpi-num p-tabular" data-kpi-metric="totalLeads">
                    {leadsFailed ? '—' : metrics.totalLeads}
                  </div>
                  <div className="p-kpi-sub">
                    {leadsFailed
                      ? '企业库读取失败，请重试'
                      : `背调通过 ${metrics.verifiedLeads} 家 · ${formatPct(metrics.verifiedLeads, metrics.totalLeads)}`}
                  </div>
                  <div className="p-kpi-chart">
                    <MicroTickChart
                      values={metrics.distributionSeries}
                      label="各市场与来源候选分布"
                    />
                  </div>
                </button>

                <button
                  type="button"
                  className="p-kpi-card"
                  onClick={() => onDrilldown('verify')}
                  aria-label={`待核验 ${metrics.toVerifyCount}`}
                >
                  <div className="p-kpi-top">
                    <span className="p-kpi-label">
                      <LinearGuardIcon size={14}/>
                      <span>待核验</span>
                    </span>
                    {metrics.mismatchCount > 0 ? (
                      <span className="p-kpi-delta is-rose">{metrics.mismatchCount} 冲突</span>
                    ) : (
                      <LinearChevronRightIcon size={14} className="p-kpi-arrow"/>
                    )}
                  </div>
                  <div className="p-kpi-num p-tabular" data-kpi-metric="toVerify">
                    {leadsFailed ? '—' : metrics.toVerifyCount}
                  </div>
                  <div className="p-kpi-sub">
                    {leadsFailed
                      ? '企业库读取失败，请重试'
                      : metrics.mismatchCount > 0 || metrics.missingEmailCount > 0
                        ? `地址冲突 ${metrics.mismatchCount} · 缺邮箱 ${metrics.missingEmailCount}`
                        : '全部已完成基础核验'}
                  </div>
                  <div className="p-kpi-chart">
                    <MicroProgressBar
                      value={checkedPct}
                      color={metrics.mismatchCount > 0 ? 'var(--tone-amber-bar)' : 'var(--brand)'}
                      label={`背调完成进度 ${checkedPct}%`}
                    />
                  </div>
                </button>

                <button
                  type="button"
                  className="p-kpi-card"
                  onClick={() => onDrilldown('draft')}
                  aria-label={`待审草稿 ${metrics.pendingDraftCount}`}
                >
                  <div className="p-kpi-top">
                    <span className="p-kpi-label">
                      <LinearEditIcon size={14}/>
                      <span>待审草稿</span>
                    </span>
                    <LinearChevronRightIcon size={14} className="p-kpi-arrow"/>
                  </div>
                  <div className="p-kpi-num p-tabular" data-kpi-metric="pendingDrafts">
                    {draftsFailed ? '—' : metrics.pendingDraftCount}
                  </div>
                  <div className="p-kpi-sub">
                    {draftsFailed
                      ? '草稿读取失败，请重试'
                      : metrics.pendingDraftCount > 0
                        ? `占未联系 ${draftReadyPct}% · 0 自动外发`
                        : '暂无待审草稿'}
                  </div>
                  <div className="p-kpi-chart">
                    <MicroProgressBar
                      value={draftReadyPct}
                      color="var(--brand)"
                      label={`可审发草稿占比 ${draftReadyPct}%`}
                    />
                  </div>
                </button>

                <button
                  type="button"
                  className="p-kpi-card"
                  onClick={() => onDrilldown('due')}
                  aria-label={`待跟进 ${metrics.dueTotal}`}
                >
                  <div className="p-kpi-top">
                    <span className="p-kpi-label">
                      <LinearClockIcon size={14}/>
                      <span>待跟进</span>
                    </span>
                    {metrics.dueOverdue > 0 ? (
                      <span className="p-kpi-delta is-rose">{metrics.dueOverdue} 逾期</span>
                    ) : (
                      <LinearChevronRightIcon size={14} className="p-kpi-arrow"/>
                    )}
                  </div>
                  <div className="p-kpi-num p-tabular" data-kpi-metric="dueTotal">
                    {followupsFailed ? '—' : metrics.dueTotal}
                  </div>
                  <div className="p-kpi-sub">
                    {followupsFailed
                      ? '跟进队列读取失败，请重试'
                      : `已逾期 ${metrics.dueOverdue} · 今天到期 ${metrics.dueToday}`}
                  </div>
                  <div className="p-kpi-chart">
                    <div
                      className="p-seg-bar"
                      role="img"
                      aria-label={`逾期 ${metrics.dueOverdue}，今天 ${metrics.dueToday}，之后 ${metrics.dueUpcoming}`}
                    >
                      {metrics.dueOverdue > 0 && (
                        <span style={{flex: metrics.dueOverdue, '--p-c': 'var(--tone-rose-bar)'} as CSSProperties}/>
                      )}
                      {metrics.dueToday > 0 && (
                        <span style={{flex: metrics.dueToday, '--p-c': 'var(--tone-amber-bar)'} as CSSProperties}/>
                      )}
                      {metrics.dueUpcoming > 0 && (
                        <span style={{flex: metrics.dueUpcoming, '--p-c': 'var(--sep-strong)'} as CSSProperties}/>
                      )}
                      {metrics.dueTotal === 0 && (
                        <span style={{flex: 1, '--p-c': 'var(--surface-2)'} as CSSProperties}/>
                      )}
                    </div>
                  </div>
                </button>
              </section>

              <div className="p-bi-split">
                <section className="p-bi-card" aria-label="获客漏斗">
                  <div className="p-card-head">
                    <h2>获客漏斗</h2>
                    <div className="p-segments" role="group" aria-label="漏斗维度切换">
                      <button
                        type="button"
                        aria-pressed={chartTab === 'flow'}
                        onClick={() => setChartTab('flow')}
                      >
                        推进
                      </button>
                      <button
                        type="button"
                        aria-pressed={chartTab === 'source'}
                        onClick={() => setChartTab('source')}
                      >
                        来源
                      </button>
                    </div>
                  </div>

                  {chartTab === 'flow' ? (
                    <div className="p-funnel-list">
                      {funnelStages.map((stage, i) => {
                        const widthPct = stage.val > 0 ? Math.max(4, (stage.val * 100) / maxFunnel) : 0;
                        return (
                          <button
                            key={stage.label}
                            type="button"
                            className="p-funnel-row"
                            onClick={() => onDrilldown(stage.id, stage.filter)}
                            aria-label={`${stage.label} ${stage.val} 家`}
                          >
                            <span className="p-fname">
                              <i className="p-dot" style={{'--p-c': stage.color} as CSSProperties}/>
                              <span>{stage.label}</span>
                            </span>
                            <div className="p-ftrack">
                              <div
                                className="p-ffill"
                                style={{width: `${widthPct}%`, '--p-c': stage.color} as CSSProperties}
                              />
                            </div>
                            <span className="p-fcount p-tabular">{stage.val}</span>
                            <span className="p-frate p-tabular">
                              {i === 0 ? (stage.val > 0 ? '100%' : '—') : formatPct(stage.val, stage.prev)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="p-funnel-list">
                      {metrics.sourceBreakdown.length === 0 ? (
                        <div className="p-zerobox">
                          <span className="p-minor">暂无来源分布数据</span>
                        </div>
                      ) : (
                        metrics.sourceBreakdown.map((item, rank) => {
                          const widthPct = Math.max(4, (item.count * 100) / Math.max(1, metrics.totalLeads));
                          return (
                            <button
                              key={item.source}
                              type="button"
                              className="p-src-row"
                              onClick={() => onSelectSource(item.source)}
                            >
                              <span>{item.label}</span>
                              <div className="p-ftrack">
                                <div
                                  className="p-ffill"
                                  style={{
                                    width: `${widthPct}%`,
                                    '--p-c': rank === 0 ? 'var(--brand)' : 'var(--sep-strong)',
                                  } as CSSProperties}
                                />
                              </div>
                              <b className="p-tabular">{item.count}</b>
                              <small className="p-frate p-tabular">
                                {formatPct(item.count, metrics.totalLeads)}
                              </small>
                            </button>
                          );
                        })
                      )}
                    </div>
                  )}
                </section>

                <section className="p-bi-card" aria-label="企业回复率" data-prospecting-reply-card="true">
                  <div className="p-card-head">
                    <h2>企业回复率</h2>
                    <button
                      type="button"
                      className="p-ico"
                      title="查看计算口径"
                      aria-label="查看计算口径"
                      onClick={onOpenMethod}
                    >
                      <LinearInfoIcon size={15}/>
                    </button>
                  </div>
                  <div className="p-reply-hero">
                    <strong className="p-tabular" data-kpi-metric="replyRate">
                      {replyFailed ? '—' : formatPct(metrics.repliedCount, metrics.contactedCount)}
                    </strong>
                    <span className="p-tabular">
                      {replyFailed
                        ? '统计读取失败'
                        : metrics.contactedCount > 0
                          ? `${metrics.repliedCount} / ${metrics.contactedCount} 家已联系`
                          : '尚未联系'}
                    </span>
                  </div>
                  <div
                    className="p-seg-bar is-tall"
                    role="img"
                    aria-label={`已联系企业分布：已回复 ${metrics.repliedCount}，跟进中 ${metrics.dueTotal}，退信 ${metrics.bouncedCount}，禁联 ${metrics.dncCount}`}
                  >
                    {replySegments.length > 0 ? (
                      replySegments.map((seg, i) => (
                        <span key={i} style={{flex: seg.val, '--p-c': seg.color} as CSSProperties}/>
                      ))
                    ) : (
                      <span style={{flex: 1, '--p-c': 'var(--surface-2)'} as CSSProperties}/>
                    )}
                  </div>
                  <div className="p-outcome-list">
                    {replyBreakdown.map(row => (
                      <button
                        key={row.label}
                        type="button"
                        className="p-outcome-row"
                        onClick={() => onDrilldown(row.view, row.filter)}
                      >
                        <span className="p-oleft">
                          <i className="p-dot" style={{'--p-c': row.color} as CSSProperties}/>
                          <span>{row.label}</span>
                        </span>
                        <span className="p-oright">
                          <b className="p-tabular">{row.val}</b>
                          <small className="p-tabular">
                            {formatPct(row.val, metrics.contactedCount)}
                          </small>
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className="p-open-note">
                    <span>打开 / 点击</span>
                    <span>— / —（未接入）</span>
                  </div>
                </section>
              </div>
            </>
          )}

          <section className="p-table-card" aria-label="搜客任务">
            <div className="p-table-card-head">
              <h2>搜客任务</h2>
              {mode === 'jobs' ? (
                <button type="button" className="p-btn" onClick={() => onToggleForm(!showForm)}>
                  <LinearPlusIcon size={14}/>
                  <span>{showForm ? '收起表单' : '新建任务'}</span>
                </button>
              ) : (
                <button type="button" className="p-link" onClick={() => onDrilldown('jobs')}>
                  <span>查看全部</span>
                  <LinearChevronRightIcon size={14}/>
                </button>
              )}
            </div>

            <div role="table" aria-label="搜客任务列表">
              <div className="p-lrow p-task-row p-lhead" role="row">
                <span role="columnheader">任务</span>
                <span className="p-num-col p-hide-sm" role="columnheader">候选</span>
                <span className="p-num-col" role="columnheader">待核验</span>
                <span className="p-num-col p-hide-sm" role="columnheader">待审</span>
                <span className="p-last" role="columnheader">操作</span>
              </div>
              {visibleBatches.length === 0 ? (
                <div className="p-zerobox">
                  <LinearBoxIcon size={24}/>
                  <span>还没有搜客任务</span>
                </div>
              ) : (
                visibleBatches.map(batch => {
                  const batchLeads = leads.filter(l => l.sourceBatchId === batch.id);
                  const toVerify = batchLeads.filter(l =>
                    leadNeedsVerification(l, draftByLead.get(l.id), logsByLead),
                  ).length;
                  const batchDrafts = batchLeads.filter(l =>
                    isDraftPendingApproval(draftByLead.get(l.id)),
                  ).length;
                  return (
                    <div key={batch.id} className="p-lrow p-task-row" role="row">
                      <div role="cell">
                        <button
                          type="button"
                          className="p-plain"
                          onClick={() => onOpenBatchReport(batch.id)}
                        >
                          {batch.query}
                        </button>
                        <small>
                          {sourceModeLabel(batch.effectiveSource)} · 命中 {batch.rawHitCount} 条 · {formatShortTimestamp(batch.createdAt)}
                        </small>
                      </div>
                      <span className="p-num-col p-hide-sm p-tabular" role="cell">
                        {batchLeads.length} 家
                      </span>
                      <span className="p-num-col p-tabular" role="cell">
                        {toVerify}
                      </span>
                      <span className="p-num-col p-hide-sm p-tabular" role="cell">
                        {batchDrafts}
                      </span>
                      <div className="p-last" role="cell">
                        <button
                          type="button"
                          className="p-link"
                          onClick={() => onOpenBatchReport(batch.id)}
                        >
                          <span>查看结果</span>
                          <LinearChevronRightIcon size={14}/>
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
            <div className="p-pager">
              <span className="p-tabular">共 {visibleBatches.length} 个任务</span>
              <span className="p-tabular">1 / 1</span>
            </div>
          </section>

          {mode === 'jobs' && reports.length > 0 && (
            <section className="p-table-card" aria-label="市场调研简报">
              <div className="p-table-card-head">
                <h2>市场调研与 HS 口径</h2>
                <span className="p-minor p-tabular">共 {reports.length} 份简报</span>
              </div>
              <div className="p-report-rows">
                {reports.map(report => (
                  <div key={report.id} className="p-report-item">
                    <div className="p-between">
                      <strong>{report.productName}</strong>
                      <span className={`p-pill ${report.stale ? 'amber' : 'emerald'}`}>
                        {report.stale ? '旧口径待重算' : report.selectedHsCode ? `HS ${report.selectedHsCode}` : '待选 HS'}
                      </span>
                    </div>
                    <p className="p-minor">
                      {[report.region, report.customerProfile].filter(Boolean).join(' · ') || '通用外贸目标市场'}
                      {report.summary ? ` — ${report.summary}` : ''}
                    </p>
                    {report.hsCandidates.length > 0 && (
                      <div className="p-flexwrap">
                        {report.hsCandidates.map(hs => {
                          const selected = report.selectedHsCode === hs.code;
                          return (
                            <button
                              key={hs.code}
                              type="button"
                              className={selected ? 'p-btn is-selected' : 'p-btn'}
                              disabled={selected || switchingHsId === report.id}
                              onClick={async () => {
                                setSwitchingHsId(report.id);
                                try {
                                  await onSelectHs(report.id, hs.code, report.hsVersion);
                                } finally {
                                  setSwitchingHsId(null);
                                }
                              }}
                            >
                              {hs.code} · {hs.label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

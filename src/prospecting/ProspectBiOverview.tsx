import {useMemo, useState} from 'react';
import {
  ArrowUpRight,
  ClockCountdown,
  EnvelopeSimple,
  Info,
  ShieldCheck,
  UserCheck,
  Warning,
} from '@phosphor-icons/react';
import type {
  FollowupQueue,
  LeadSummary,
  ProspectAnalyticsSummary,
  ProspectBatchSummary,
  ProspectOutreachDraft,
} from '../prospect-types';
import {LinearChevronRightIcon, LinearPlusIcon} from '../shared/LinearIcons';
import {Btn, Empty, IconBtn, Modal} from '../shared/ui';
import {
  buildProspectBiView,
  formatBiPercent,
  type BiLeadMetricKey,
  type BiSourceRow,
} from './prospect-bi-view';
import {formatShortTimestamp, sourceModeLabel} from './prospecting-state';

const METRIC_LABELS: Record<BiLeadMetricKey, string> = {
  candidates: '候选企业',
  listed: '已入清单',
  verified: '通过背调',
  contacted: '已联系',
  replied: '收到回复',
  due: '待跟进',
  review: '资料待核验',
  draft_pending: '开发信待确认',
  bounced: '退信',
  dnc: '退订禁联',
  converted: '已转入客户库',
};

const RIVER_STROKE_VARS = [
  'var(--brand)',
  'var(--tone-indigo-bar)',
  'var(--tone-teal-bar)',
  'var(--tone-violet-bar)',
] as const;

const SOURCE_BAR_VARS = [
  'var(--brand)',
  'var(--tone-indigo-bar)',
  'var(--tone-teal-bar)',
  'var(--tone-violet-bar)',
  'var(--tone-amber-bar)',
] as const;

function SourceDistributionBars({
  rows,
  total,
  onPickSource,
}: {
  rows: readonly BiSourceRow[];
  total: number;
  onPickSource: (row: BiSourceRow) => void;
}) {
  const maxCount = Math.max(1, rows[0]?.count ?? 1);
  if (rows.length === 0) {
    return (
      <div className="pr-empty-inline">
        暂无去重来源数据，新建搜客任务后将按企业首个有效来源统计。
      </div>
    );
  }
  return (
    <div>
      {rows.map((row, idx) => (
        <button
          key={row.source}
          type="button"
          className="pr-metricline"
          onClick={() => onPickSource(row)}
        >
          <span className="pr-ellipsis">{row.label}</span>
          <span className="pr-rail" aria-hidden="true">
            <span
              className="pr-rail-fill"
              style={{
                width: `${(row.count / maxCount) * 100}%`,
                background: SOURCE_BAR_VARS[idx % SOURCE_BAR_VARS.length],
              }}
            />
          </span>
          <b className="prospecting-num">{row.count}</b>
          <small className="prospecting-num">{formatBiPercent(row.count, total)}</small>
        </button>
      ))}
      <div className="pr-mini-info">
        <span>首个有效来源 · 共 <b className="prospecting-num">{total} 家</b></span>
        <span>打开 / 点击：<b className="prospecting-num">—（未接入）</b></span>
      </div>
    </div>
  );
}

export function ProspectBiOverview({
  batches,
  leads,
  drafts,
  followupsQueue,
  analytics,
  selectedBatchId,
  loading,
  biLoading = false,
  error,
  followupsError = '',
  onReload,
  onOpenNewTask,
  onOpenBasis,
  onJumpToResearch,
  onJumpToFlow,
  onJumpToList: _onJumpToList,
  onJumpToOutreach,
  onJumpToFollowups,
  onJumpToDossierLead,
}: {
  batches: readonly ProspectBatchSummary[];
  leads: readonly LeadSummary[];
  drafts: readonly ProspectOutreachDraft[];
  followupsQueue: FollowupQueue | null;
  analytics: ProspectAnalyticsSummary | null;
  selectedBatchId: string | null;
  loading: boolean;
  biLoading?: boolean;
  error: string;
  followupsError?: string;
  onReload: () => void;
  onOpenNewTask: () => void;
  onOpenBasis: () => void;
  onJumpToResearch: () => void;
  onJumpToFlow: (batchId: string) => void;
  onJumpToList: (stage?: 'pending_review' | 'replied' | 'contacted') => void;
  onJumpToOutreach: (leadId?: string) => void;
  onJumpToFollowups: (leadId?: string) => void;
  onJumpToDossierLead: (leadId: string) => void;
}) {
  const [chartTab, setChartTab] = useState<'progress' | 'source'>('progress');
  const [drilldown, setDrilldown] = useState<{title: string; metric?: BiLeadMetricKey; leadIds: string[]} | null>(null);

  const view = useMemo(
    () =>
      buildProspectBiView({
        batches,
        leads,
        drafts,
        followupsQueue,
        analytics,
        selectedBatchId,
      }),
    [batches, leads, drafts, followupsQueue, analytics, selectedBatchId],
  );

  const leadById = useMemo(() => {
    const map = new Map<string, LeadSummary>();
    for (const l of leads) map.set(l.id, l);
    return map;
  }, [leads]);

  const drilldownLeads = useMemo(() => {
    if (!drilldown) return [];
    return drilldown.leadIds
      .map(id => leadById.get(id))
      .filter((item): item is LeadSummary => Boolean(item));
  }, [drilldown, leadById]);

  if (loading && batches.length === 0 && leads.length === 0) {
    return (
      <div className="pr-box pr-waiting" role="status">
        正在汇总获客数据与真实进度…
      </div>
    );
  }

  if (view.isEmpty && !error) {
    return (
      <section className="pr-box pr-zero" aria-label="获客空状态">
        <Empty title="还没有搜客任务">
          <p className="pr-subline">
            用一句话描述想找的客户，也可以先做市场调研确认 HS 编码与区域行情。
          </p>
          <div className="pr-row pr-wrap pr-empty-btns">
            <Btn onClick={onJumpToResearch}>市场调研</Btn>
            <Btn primary onClick={onOpenNewTask}>
              <LinearPlusIcon size={14}/>
              新建搜客任务
            </Btn>
          </div>
        </Empty>
      </section>
    );
  }

  const {counts, funnel, trendDays, sourceBreakdown, batchRows} = view;
  const followupsUnavailable = Boolean(followupsError) || followupsQueue === null;
  const bouncedUnavailable = followupsUnavailable && counts.bounced === 0;
  const followupsLoading = Boolean(biLoading) && followupsQueue === null && !followupsError;
  const maxFunnel = Math.max(1, funnel[0].count);
  const riverXs = [1, 168, 335, 502];
  const riverBarW = 8;
  const riverCy = 83;
  const riverHeights = funnel.map(step =>
    step.count > 0 ? Math.max(10, (step.count / maxFunnel) * 58) : 2.5,
  );

  const replyRatioPct = view.replyRate === null ? 0 : view.replyRate * 100;
  const trendPeak = Math.max(1, ...trendDays.map(d => Math.max(d.contactedCount, d.repliedCount)));

  const kpiCards: {
    key: BiLeadMetricKey;
    label: string;
    value: number | string;
    sub: string;
    dotColor: string;
    attention?: boolean;
    disabled?: boolean;
  }[] = [
    {
      key: 'candidates',
      label: '候选企业',
      value: counts.candidates,
      sub: `去重后 · ${view.scopedBatchCount} 个任务`,
      dotColor: 'var(--brand)',
    },
    {
      key: 'listed',
      label: '已入清单',
      value: counts.listed,
      sub: `${counts.review} 家待核验`,
      dotColor: 'var(--tone-indigo-bar)',
    },
    {
      key: 'verified',
      label: '通过背调',
      value: counts.verified,
      sub: `${counts.draftPending} 份待核稿`,
      dotColor: 'var(--tone-teal-bar)',
    },
    {
      key: 'contacted',
      label: '已联系',
      value: counts.contacted,
      sub: '草稿不计入已联系',
      dotColor: 'var(--tone-violet-bar)',
    },
    {
      key: 'replied',
      label: '有回复',
      value: counts.replied,
      sub: `转客户 ${counts.converted} 家`,
      dotColor: 'var(--ok)',
    },
    {
      key: 'due',
      label: '待跟进',
      value: followupsUnavailable ? '—' : counts.due,
      sub: followupsLoading
        ? '正在加载跟进日志…'
        : followupsUnavailable
          ? '跟进数据暂不可用'
          : `第 3 天 ${counts.day3Due} 家 · 第 7 天 ${counts.day7Due} 家`,
      dotColor: 'var(--warn)',
      attention: !followupsUnavailable && counts.due > 0,
      disabled: followupsUnavailable,
    },
  ];

  function openMetricDrilldown(key: BiLeadMetricKey) {
    if (key === 'due' && followupsUnavailable) return;
    setDrilldown({
      title: METRIC_LABELS[key],
      metric: key,
      leadIds: view.leadIdsByMetric[key],
    });
  }

  return (
    <div className="pr-stack">
      {error && (
        <div className="pr-alert" role="alert">
          <span className="pr-row">
            <Warning size={15} weight="fill" aria-hidden="true"/>
            <span>{error}</span>
          </span>
          <Btn className="prospecting-sm-btn" onClick={onReload}>重试</Btn>
        </div>
      )}

      {/* 1. 首行 6 指标横带 */}
      <section className="pr-strip" aria-label="获客关键指标">
        {kpiCards.map(card => (
          <button
            key={card.key}
            type="button"
            className="pr-kpi"
            data-bi-kpi={card.key}
            disabled={card.disabled}
            onClick={() => openMetricDrilldown(card.key)}
          >
            <span className="pr-key">
              <i className="pr-dot" style={{background: card.dotColor}} aria-hidden="true"/>
              {card.label}
            </span>
            <span className="pr-kpi-val">
              <b className={`prospecting-num${card.attention ? ' is-attention' : ''}`}>
                {card.value}
              </b>
              {card.value !== '—' && <em>家</em>}
            </span>
            <ArrowUpRight size={14} className="pr-kpi-arrow" aria-hidden="true"/>
            <small>{card.sub}</small>
          </button>
        ))}
      </section>

      {/* 2. 主区三栏：企业推进河流图 | 企业回复率仪表 | 优先处理 */}
      <div className="pr-box pr-business">
        {/* Col 1: 企业推进河流图 / 来源分布 */}
        <section className="pr-sales" aria-label="企业推进">
          <div className="pr-section-head">
            <div className="pr-row">
              <h2>企业推进</h2>
            </div>
            <div className="pr-tabset" role="group" aria-label="推进视图切换">
              <button
                type="button"
                aria-pressed={chartTab === 'progress'}
                onClick={() => setChartTab('progress')}
              >
                进度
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

          {chartTab === 'source' ? (
            <SourceDistributionBars
              rows={sourceBreakdown}
              total={counts.candidates}
              onPickSource={row =>
                setDrilldown({title: `来源 · ${row.label}`, leadIds: row.leadIds})
              }
            />
          ) : (
            <>
              <div className="pr-hintrow">
                <span className="pr-big prospecting-num">{view.contactCoverageLabel}</span>
                <span className="pr-silent">候选企业中已联系（同批去重）</span>
              </div>
              <div className="pr-charts">
                <svg
                  className="pr-river"
                  role="img"
                  aria-label={`企业推进数量 ${funnel.map(s => s.count).join('、')}`}
                  viewBox="0 0 512 166"
                  preserveAspectRatio="none"
                >
                  <defs>
                    <pattern id="pr-river-stripe" width="5" height="5" patternUnits="userSpaceOnUse">
                      <path
                        d="M0 2.5h5"
                        stroke="var(--brand)"
                        strokeOpacity="0.24"
                        strokeWidth="0.8"
                      />
                    </pattern>
                  </defs>
                  {[0, 1, 2].map(idx => {
                    const x = riverXs[idx] + riverBarW;
                    const y = riverXs[idx + 1];
                    const mid = (x + y) / 2;
                    const s = riverHeights[idx];
                    const d = riverHeights[idx + 1];
                    const bothZero = funnel[idx].count === 0 && funnel[idx + 1].count === 0;
                    if (bothZero) {
                      return (
                        <line
                          key={idx}
                          x1={x}
                          y1={riverCy}
                          x2={y}
                          y2={riverCy}
                          stroke="var(--sep-strong)"
                          strokeWidth="1.2"
                          strokeDasharray="4 4"
                          opacity="0.7"
                        />
                      );
                    }
                    const upper = `M${x},${riverCy - s} C${mid},${riverCy - s} ${mid},${riverCy - d} ${y},${riverCy - d}`;
                    const lower = `L${y},${riverCy + d} C${mid},${riverCy + d} ${mid},${riverCy + s} ${x},${riverCy + s} Z`;
                    const lowerCurve = `M${x},${riverCy + s} C${mid},${riverCy + s} ${mid},${riverCy + d} ${y},${riverCy + d}`;
                    const color = RIVER_STROKE_VARS[idx];
                    return (
                      <g key={idx} className="pr-rband">
                        <path d={upper + lower} fill={color} opacity="0.14"/>
                        <path d={upper + lower} fill="url(#pr-river-stripe)" opacity="0.4"/>
                        <path
                          d={upper}
                          pathLength={100}
                          className="pr-curve"
                          strokeDasharray="100"
                          strokeWidth="1.5"
                          stroke={color}
                          fill="none"
                        />
                        <path
                          d={lowerCurve}
                          stroke={color}
                          strokeWidth="1"
                          opacity="0.6"
                          fill="none"
                        />
                      </g>
                    );
                  })}
                  {riverXs.map((x, idx) => {
                    const active = funnel[idx].count > 0;
                    const halfH = active ? riverHeights[idx] : 6;
                    return (
                      <rect
                        key={idx}
                        x={x}
                        y={riverCy - halfH}
                        width={riverBarW}
                        height={Math.max(4, 2 * halfH)}
                        rx="3"
                        fill={active ? RIVER_STROKE_VARS[idx] : 'var(--sep-strong)'}
                      />
                    );
                  })}
                </svg>
              </div>
              <div className="pr-fsteps">
                {funnel.map((step, idx) => (
                  <button
                    key={step.key}
                    type="button"
                    onClick={() => openMetricDrilldown(step.key)}
                  >
                    <span className="pr-key">
                      <i
                        className="pr-dot"
                        style={{background: RIVER_STROKE_VARS[idx]}}
                        aria-hidden="true"
                      />
                      {step.label}
                    </span>
                    <b className="prospecting-num">{step.count}</b>
                    <span className="pr-dim">{step.stepRatioLabel}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </section>

        {/* Col 2: 72 刻度企业回复率仪表 */}
        <section className="pr-ringbox" aria-label="企业回复率">
          <div className="pr-section-head">
            <div className="pr-row">
              <h2>企业回复率</h2>
            </div>
            <IconBtn compact label="查看统计口径" onClick={onOpenBasis}>
              <Info size={15} aria-hidden="true"/>
            </IconBtn>
          </div>

          <button
            type="button"
            className="pr-art"
            data-bi-reply-gauge="true"
            aria-label={`企业回复率 ${view.replyRateLabel}，${counts.replied} / ${counts.contacted} 家`}
            onClick={() => openMetricDrilldown('replied')}
          >
            <svg viewBox="0 0 192 192" aria-hidden="true">
              {Array.from({length: 72}, (_, i) => {
                const active = counts.contacted > 0 && (i * 100) / 72 < replyRatioPct;
                return (
                  <line
                    key={i}
                    x1="96"
                    y1="5"
                    x2="96"
                    y2={i % 6 === 0 ? 14 : 10}
                    transform={`rotate(${i * 5} 96 96)`}
                    stroke={active ? 'var(--brand)' : 'var(--sep-strong)'}
                    strokeWidth={i % 6 === 0 ? 2 : 1}
                    opacity="0.82"
                  />
                );
              })}
              <circle
                cx="96"
                cy="96"
                r="72"
                fill="none"
                stroke="var(--surface-2)"
                strokeWidth="12"
              />
              {counts.replied > 0 && counts.contacted > 0 && (
                <circle
                  className="pr-meter"
                  cx="96"
                  cy="96"
                  r="72"
                  stroke="var(--brand)"
                  strokeLinecap="round"
                  fill="none"
                  pathLength={100}
                  strokeDasharray={`${replyRatioPct} 100`}
                  strokeWidth="12"
                  transform="rotate(-90 96 96)"
                />
              )}
            </svg>
            <span className="pr-art-center">
              <strong className="prospecting-num" data-bi-reply-rate="true">
                {view.replyRateLabel}
              </strong>
              <small className="prospecting-num">
                {counts.replied} / {counts.contacted} 家
              </small>
            </span>
          </button>

          <div className="pr-stats">
            <button type="button" onClick={() => openMetricDrilldown('replied')}>
              <span className="pr-tag">
                <i className="pr-dot" style={{background: 'var(--ok)'}} aria-hidden="true"/>
                收到回复
              </span>
              <span className="prospecting-num">{counts.replied} 家</span>
            </button>
            <button
              type="button"
              data-bi-bounced="true"
              disabled={bouncedUnavailable}
              onClick={() => {
                if (bouncedUnavailable) return;
                openMetricDrilldown('bounced');
              }}
            >
              <span className="pr-tag">
                <i className="pr-dot" style={{background: 'var(--warn)'}} aria-hidden="true"/>
                退信
              </span>
              <span className="prospecting-num">
                {followupsError || followupsQueue === null
                  ? counts.bounced > 0
                    ? `至少 ${counts.bounced} 家`
                    : '—'
                  : `${counts.bounced} 家`}
              </span>
            </button>
            <button type="button" onClick={() => openMetricDrilldown('dnc')}>
              <span className="pr-tag">
                <i className="pr-dot" style={{background: 'var(--danger)'}} aria-hidden="true"/>
                退订禁联
              </span>
              <span className="prospecting-num">{counts.dnc} 家</span>
            </button>
            <div className="pr-stat-muted" data-bi-untracked="true">
              <span className="pr-dim">打开 / 点击</span>
              <span className="pr-dim prospecting-num">—（未接入）</span>
            </div>
          </div>
        </section>

        {/* Col 3: 优先处理 4 项 */}
        <section aria-label="优先处理">
          <div className="pr-section-head">
            <div className="pr-row">
              <h2>优先处理</h2>
            </div>
            <button type="button" className="pr-link" onClick={() => onJumpToFollowups()}>
              去跟进
              <LinearChevronRightIcon size={13}/>
            </button>
          </div>
          <div className="pr-todos">
            <button
              type="button"
              className="pr-act"
              data-bi-priority="review"
              onClick={() => openMetricDrilldown('review')}
            >
              <span className="pr-chip-ic is-warn" aria-hidden="true">
                <ShieldCheck size={16}/>
              </span>
              <span className="pr-act-copy">
                <strong>资料待核验</strong>
                <small>核对企业、匹配度和联系方式</small>
              </span>
              <b className="prospecting-num">{counts.review}</b>
              <LinearChevronRightIcon size={14}/>
            </button>

            <button
              type="button"
              className="pr-act"
              data-bi-priority="draft_pending"
              onClick={() => openMetricDrilldown('draft_pending')}
            >
              <span className="pr-chip-ic is-brand" aria-hidden="true">
                <EnvelopeSimple size={16}/>
              </span>
              <span className="pr-act-copy">
                <strong>开发信待确认</strong>
                <small>核查 9 项门禁与收件人</small>
              </span>
              <b className="prospecting-num">{counts.draftPending}</b>
              <LinearChevronRightIcon size={14}/>
            </button>

            <button
              type="button"
              className="pr-act"
              data-bi-priority="due"
              disabled={followupsUnavailable}
              onClick={() => openMetricDrilldown('due')}
            >
              <span className="pr-chip-ic is-violet" aria-hidden="true">
                <ClockCountdown size={16}/>
              </span>
              <span className="pr-act-copy">
                <strong>跟进提醒</strong>
                <small>
                  {followupsLoading
                    ? '正在加载跟进日志…'
                    : followupsUnavailable
                      ? '跟进数据暂不可用'
                      : `第 3 天 ${counts.day3Due} 家 · 第 7 天 ${counts.day7Due} 家`}
                </small>
              </span>
              <b className="prospecting-num">
                {followupsUnavailable ? '—' : counts.due}
              </b>
              <LinearChevronRightIcon size={14}/>
            </button>

            <button
              type="button"
              className="pr-act"
              data-bi-priority="replied"
              onClick={() => openMetricDrilldown('replied')}
            >
              <span className="pr-chip-ic is-ok" aria-hidden="true">
                <UserCheck size={16}/>
              </span>
              <span className="pr-act-copy">
                <strong>收到回复</strong>
                <small>{counts.converted} 家已转入客户库</small>
              </span>
              <b className="prospecting-num">{counts.replied}</b>
              <LinearChevronRightIcon size={14}/>
            </button>
          </div>
        </section>
      </div>

      {/* 3. 搜客任务表（真实 batches） */}
      <section className="pr-box" aria-label="搜客任务">
        <div className="pr-section-head">
          <div className="pr-row">
            <h2>搜客任务</h2>
            <span className="pr-count prospecting-num">{batchRows.length} 个</span>
          </div>
          <button type="button" className="pr-link" onClick={onOpenNewTask}>
            新建任务
            <LinearChevronRightIcon size={13}/>
          </button>
        </div>

        {batchRows.length === 0 ? (
          <div className="pr-empty-inline">
            暂无搜客批次记录，点击「新建搜客任务」开始检索公开来源。
          </div>
        ) : (
          <div className="pr-table pr-jobgrid">
            <div className="pr-tr pr-th">
              <span>任务 / 搜索词</span>
              <span>当前进度</span>
              <span className="pr-num pr-mobile-hide">候选</span>
              <span className="pr-num pr-mobile-hide">有效线索</span>
              <span className="pr-num pr-mobile-hide pr-low">已联系</span>
              <span className="pr-num pr-more-col">有回复</span>
              <span className="pr-right">操作</span>
            </div>
            {batchRows.map(row => (
              <div key={row.batch.id} className="pr-tr" data-bi-batch-id={row.batch.id}>
                <span className="pr-label">
                  <button
                    type="button"
                    className="pr-textlink"
                    onClick={() => onJumpToFlow(row.batch.id)}
                  >
                    {row.batch.query}
                  </button>
                  <span className="pr-dim">
                    {sourceModeLabel(row.batch.effectiveSource)} · 原始命中 {row.batch.rawHitCount} · {formatShortTimestamp(row.batch.createdAt)}
                  </span>
                </span>
                <div className="pr-label">
                  <span className="pr-tag">
                    <i
                      className="pr-dot"
                      style={{
                        background:
                          row.stepIndex >= 4
                            ? 'var(--ok)'
                            : row.stepIndex === 3
                              ? 'var(--warn)'
                              : 'var(--brand)',
                      }}
                      aria-hidden="true"
                    />
                    {row.statusLabel}
                  </span>
                  <span className="pr-rail" aria-hidden="true">
                    <span
                      className="pr-rail-fill"
                      style={{
                        width: `${(row.progress / 5) * 100}%`,
                        background: 'var(--brand)',
                      }}
                    />
                  </span>
                </div>
                <span className="pr-num pr-mobile-hide prospecting-num">{row.candidateCount}</span>
                <span className="pr-num pr-mobile-hide prospecting-num">{row.listedCount}</span>
                <span className="pr-num pr-mobile-hide pr-low prospecting-num">{row.contactedCount}</span>
                <span className="pr-num pr-more-col prospecting-num">{row.repliedCount}</span>
                <button
                  type="button"
                  className="pr-go"
                  onClick={() => onJumpToFlow(row.batch.id)}
                >
                  {row.stepIndex >= 4 ? '看监控' : '继续'}
                  <LinearChevronRightIcon size={13}/>
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 4. 下方双栏：7日联系与回复柱图 + 候选来源分布 */}
      <div className="pr-twocol">
        <section className="pr-box" aria-label="联系与回复">
          <div className="pr-section-head">
            <div className="pr-row">
              <h2>联系与回复</h2>
              <span className="pr-count">按首次联系日分组</span>
            </div>
            <div className="pr-row pr-legend">
              <span className="pr-key">
                <i className="pr-sw" style={{background: 'var(--brand)'}} aria-hidden="true"/>
                已联系
              </span>
              <span className="pr-key">
                <i className="pr-sw" style={{background: 'var(--tone-teal-bar)'}} aria-hidden="true"/>
                有回复
              </span>
            </div>
          </div>

          {followupsError ? (
            <div className="pr-trend-unavailable" role="alert" data-bi-trend-error="true">
              <span>跟进日志加载失败（{followupsError}），7 日联系与回复趋势暂不可用。</span>
              <Btn quiet className="prospecting-sm-btn" onClick={onReload}>重试</Btn>
            </div>
          ) : followupsLoading ? (
            <div className="pr-empty-inline" role="status">正在加载跟进日志…</div>
          ) : (
            <div className="pr-trend" data-bi-trend="true">
              {trendDays.map(day => (
                <button
                  key={day.dateKey}
                  type="button"
                  title={`查看 ${day.dateKey} 首次联系的企业`}
                  onClick={() =>
                    setDrilldown({
                      title: `${day.dateKey} 首次联系`,
                      leadIds: day.contactedLeadIds,
                    })
                  }
                >
                  <small className="prospecting-num">
                    {day.contactedCount} / {day.repliedCount}
                  </small>
                  <div className="pr-bars">
                    <i
                      style={{
                        height: `${(day.contactedCount / trendPeak) * 100}%`,
                        background: 'var(--brand)',
                      }}
                    />
                    <i
                      style={{
                        height: `${(day.repliedCount / trendPeak) * 100}%`,
                        background: 'var(--tone-teal-bar)',
                      }}
                    />
                  </div>
                  <small className="prospecting-num">{day.shortLabel}</small>
                </button>
              ))}
            </div>
          )}
        </section>

        <section className="pr-box" aria-label="候选来源">
          <div className="pr-section-head">
            <div className="pr-row">
              <h2>候选来源</h2>
              <span className="pr-count">按企业去重</span>
            </div>
          </div>
          <SourceDistributionBars
            rows={sourceBreakdown}
            total={counts.candidates}
            onPickSource={row =>
              setDrilldown({title: `来源 · ${row.label}`, leadIds: row.leadIds})
            }
          />
        </section>
      </div>

      {drilldown && (
        <Modal
          title={`${drilldown.title} · ${drilldownLeads.length} 家`}
          subtitle="仅展示当前登录范围下的真实企业记录"
          onClose={() => setDrilldown(null)}
        >
          {drilldownLeads.length === 0 ? (
            <p className="pr-note">当前筛选下暂无符合条件的企业。</p>
          ) : (
            <div className="pr-modal-list">
              {drilldownLeads.map(lead => (
                <button
                  key={lead.id}
                  type="button"
                  className="pr-task-row"
                  data-drilldown-lead={lead.id}
                  onClick={() => {
                    const metric = drilldown.metric;
                    setDrilldown(null);
                    if (metric === 'draft_pending') onJumpToOutreach(lead.id);
                    else if (metric === 'due') onJumpToFollowups(lead.id);
                    else onJumpToDossierLead(lead.id);
                  }}
                >
                  <b>{lead.companyName}</b>
                  <span className="pr-dim">
                    {lead.dnc ? '永久禁联' : lead.hasReplied ? '已回复' : lead.hasContacted ? '已联系' : lead.outreachEligibility.eligible ? '背调通过' : '待核验'}
                  </span>
                  <small className="pr-dim">
                    {[lead.country, lead.domain || lead.email].filter(Boolean).join(' · ') || '—'}
                  </small>
                  <LinearChevronRightIcon size={14}/>
                </button>
              ))}
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}

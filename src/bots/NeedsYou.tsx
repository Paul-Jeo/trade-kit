import {useEffect, useMemo, useRef, useState, type RefObject} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowSquareOut,
  CaretDown,
  CaretUp,
  ChatCircleText,
  Check,
  Clock,
  FileText,
  NotePencil,
  PaperPlaneTilt,
  Pause,
  Play,
  Quotes,
  Sparkle,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import {RecentAutomation, customerDetailUrl, threadChatUrl} from './RecentAutomation';
import {CRM_STAGE_LABELS} from '../crm-domain';
import type {
  BotCrmUpdate,
  BotDecisionRecord,
  BotInboxItem,
  BotOrchestrationPlan,
  BotOrderPrefillProposal,
  BotReviewItem,
  BotSilentFollowupHint,
} from '../bot-types';
import {botDesktopClient} from '../shared/bot-desktop-client';
import {
  formatPlanPermissionError,
  isBotPermissionError,
  resolveDecisionByRoute,
} from '../shared/bot-orchestration-state';
import {
  executeBotPlan,
  generateBotOperationId,
  markBotInboxItem,
  updateBotReplyDraftText,
} from '../shared/bots-client';
import {readableError} from '../shared/ui-errors';
import {extractProfileHintEntries, formatAutoSendCountdown, formatRelativeBotTime} from './bots-layout';
import {
  computeNeedsYouCounts,
  crmReviewCardKey,
  mergeNeedsYouItems,
  type NeedsYouFilter,
  type ReplyDraftView,
} from './needs-you-helpers';

export interface NeedsYouAutoSendControl {
  paused: boolean;
  idleSeconds: number;
  busy: boolean;
  lastError?: string;
  onTogglePaused: (paused: boolean) => Promise<void> | void;
}

export interface NeedsYouProps {
  sectionRef?: RefObject<HTMLElement | null>;
  botId: string;
  botName: string;
  botMemory?: string;
  companies?: readonly {id: string; name: string}[];
  crmUpdates: readonly BotCrmUpdate[];
  appliedPrefills: readonly BotOrderPrefillProposal[];
  reviewItems: readonly BotReviewItem[];
  silentHints: readonly BotSilentFollowupHint[];
  prefills: readonly BotOrderPrefillProposal[];
  inboxItems: readonly BotInboxItem[];
  decisions: readonly BotDecisionRecord[];
  decidingCrm: boolean;
  desktopAvailable?: boolean;
  browserAutomationEnabled?: boolean;
  generatingSilentDrafts?: boolean;
  autoSendControl?: NeedsYouAutoSendControl | null;
  loadError?: string;
  hasMoreInbox?: boolean;
  loadingMoreInbox?: boolean;
  highlightedItemKey?: string | null;
  nowMs: number;
  onDecideReview: (items: BotReviewItem[], status: 'accepted' | 'rejected') => Promise<void>;
  onRefresh: () => Promise<void>;
  onLoadMoreInbox?: () => Promise<void>;
  onDecisionApproved?: (kind: BotDecisionRecord['kind']) => Promise<void> | void;
  onPlanResolved?: (plan: BotOrchestrationPlan) => void;
  onGenerateSilentDrafts?: () => Promise<void> | void;
  onNotify?: (notice: {text: string; kind: 'info' | 'success' | 'error'}) => void;
}

const FILTER_TABS: readonly {id: NeedsYouFilter; label: string}[] = [
  {id: 'all', label: '全部'},
  {id: 'decision', label: '提案'},
  {id: 'reply', label: '草稿'},
  {id: 'crm', label: '客户'},
  {id: 'prefill', label: '报价'},
];

export function NeedsYou({
  sectionRef,
  botId,
  botName,
  botMemory,
  companies,
  crmUpdates,
  appliedPrefills,
  reviewItems,
  silentHints,
  prefills,
  inboxItems,
  decisions,
  decidingCrm,
  desktopAvailable = false,
  browserAutomationEnabled = true,
  generatingSilentDrafts = false,
  autoSendControl = null,
  loadError,
  hasMoreInbox,
  loadingMoreInbox,
  highlightedItemKey,
  nowMs,
  onDecideReview,
  onRefresh,
  onLoadMoreInbox,
  onDecisionApproved,
  onPlanResolved,
  onGenerateSilentDrafts,
  onNotify,
}: NeedsYouProps) {
  const [filter, setFilter] = useState<NeedsYouFilter>('all');
  const [silentExpanded, setSilentExpanded] = useState(false);
  const [busyKeys, setBusyKeys] = useState<Record<string, boolean>>({});
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [dismissedKeys, setDismissedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [approvedPlans, setApprovedPlans] = useState<BotOrchestrationPlan[]>([]);
  const [editingDrafts, setEditingDrafts] = useState<
    Record<string, {text: string; zhReference: string; saving: boolean}>
  >({});
  const opIdsRef = useRef<Map<string, string>>(new Map());
  const cardRefs = useRef<Map<string, HTMLElement>>(new Map());

  const companiesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of companies ?? []) {
      if (c.id && c.name) map.set(c.id, c.name);
    }
    return map;
  }, [companies]);

  const {replyDrafts: allDrafts, decisionViews, extraPrefillItems} = useMemo(
    () =>
      mergeNeedsYouItems({
        botId,
        botMemory,
        companiesById,
        inboxItems,
        decisions,
        prefills,
        dismissedKeys,
      }),
    [botId, botMemory, companiesById, inboxItems, decisions, prefills, dismissedKeys],
  );

  const {replyDrafts, activationDrafts, proactiveKeys} = useMemo(() => {
    const proactiveKeys = new Set(inboxItems.filter(i => i.sourceKind === 'silent_outbox' && i.meta.proactive === true).map(i => i.key));
    const activationDrafts = allDrafts.filter(d => d.sourceKind === 'silent_outbox' && d.platform && d.threadId &&
      !proactiveKeys.has(d.key) && !d.autoSendEligible && !d.riskLabels.length && !d.autoSendStatus);
    return {proactiveKeys, activationDrafts, replyDrafts: allDrafts.filter(d => !activationDrafts.includes(d))};
  }, [allDrafts, inboxItems]);
  const counts = useMemo(
    () =>
      computeNeedsYouCounts({
        reviewItems,
        silentHints,
        prefills,
        extraPrefillItems,
        replyDrafts,
        decisions: decisionViews,
      }),
    [reviewItems, silentHints, prefills, extraPrefillItems, replyDrafts, decisionViews],
  );

  useEffect(() => {
    if (!highlightedItemKey) return;
    setFilter('all');
    requestAnimationFrame(() => {
      const el = cardRefs.current.get(highlightedItemKey);
      el?.scrollIntoView({behavior: 'smooth', block: 'nearest'});
    });
  }, [highlightedItemKey]);

  const setCardRef = (key: string) => (el: HTMLElement | null) => {
    if (el) cardRefs.current.set(key, el);
    else cardRefs.current.delete(key);
  };

  const getStableOpId = (opKey: string, prefix: string): string => {
    const existing = opIdsRef.current.get(opKey);
    if (existing) return existing;
    const created = generateBotOperationId(prefix);
    opIdsRef.current.set(opKey, created);
    return created;
  };

  const clearCardError = (key: string) =>
    setCardErrors(prev => {
      if (!prev[key]) return prev;
      const next = {...prev};
      delete next[key];
      return next;
    });

  const setCardBusy = (key: string, on: boolean) =>
    setBusyKeys(prev => {
      if (on) return {...prev, [key]: true};
      const next = {...prev};
      delete next[key];
      return next;
    });

  const dismissCard = (key: string) =>
    setDismissedKeys(prev => new Set(prev).add(key));

  const handleResolveDecision = async (
    decisionId: string,
    kind: BotDecisionRecord['kind'],
    cardKey: string,
    version: number,
    action: 'approve' | 'reject',
    planId?: string | null,
  ) => {
    if (busyKeys[cardKey]) return;
    const opKey = `dec:${decisionId}:${action}`;
    const opId = getStableOpId(opKey, 'dec');
    setCardBusy(cardKey, true);
    clearCardError(cardKey);
    try {
      const outcome = await resolveDecisionByRoute({decisionId, version, planId}, action, opId);
      opIdsRef.current.delete(opKey);
      dismissCard(cardKey);
      if (outcome.route === 'plan') {
        onPlanResolved?.(outcome.plan);
        if (outcome.plan.status === 'approved') {
          setApprovedPlans(prev => [outcome.plan, ...prev.filter(p => p.id !== outcome.plan.id)]);
        }
        onNotify?.({text: action === 'approve' ? '编排计划已核准，可立即执行' : '已驳回该编排计划', kind: 'success'});
      } else {
        onNotify?.({text: action === 'approve' ? '已批准并执行提案' : '已忽略该提案', kind: 'success'});
      }
      await onRefresh();
      if (action === 'approve') await onDecisionApproved?.(kind);
    } catch (err) {
      setCardErrors(prev => ({
        ...prev,
        [cardKey]: isBotPermissionError(err)
          ? formatPlanPermissionError(err)
          : readableError(err instanceof Error ? err.message : '', '处理失败，请稍后重试。'),
      }));
    } finally {
      setCardBusy(cardKey, false);
    }
  };

  const handleExecuteApprovedPlan = async (plan: BotOrchestrationPlan) => {
    const cardKey = `plan:${plan.id}`;
    if (busyKeys[cardKey]) return;
    setCardBusy(cardKey, true);
    clearCardError(cardKey);
    try {
      const updated = await executeBotPlan(plan.id);
      onPlanResolved?.(updated);
      setApprovedPlans(prev => prev.filter(p => p.id !== plan.id));
      onNotify?.({
        text: updated.status === 'completed' ? '编排计划已执行完成' : '计划执行存在待重试步骤，已在编排计划区展开',
        kind: updated.status === 'completed' ? 'success' : 'info',
      });
      await onRefresh();
    } catch (err) {
      setCardErrors(prev => ({...prev, [cardKey]: formatPlanPermissionError(err)}));
    } finally {
      setCardBusy(cardKey, false);
    }
  };

  const handleMarkReplyDraft = async (
    sourceKind: ReplyDraftView['sourceKind'],
    cardKey: string,
    sourceVersion: string,
    action: 'read' | 'reject',
    wasAutoSendEligible = false,
  ) => {
    if (busyKeys[cardKey]) return;
    setCardBusy(cardKey, true);
    clearCardError(cardKey);
    try {
      await markBotInboxItem({
        sourceKind,
        sourceKey: cardKey,
        sourceVersion,
        ...(action === 'read' ? {read: true} : {resolution: 'rejected'}),
      });
      if (action === 'reject') {
        dismissCard(cardKey);
        setEditingDrafts(prev => {
          if (!prev[cardKey]) return prev;
          const next = {...prev};
          delete next[cardKey];
          return next;
        });
        onNotify?.({text: wasAutoSendEligible ? '已取消自动发送并移出待发队列' : '已忽略该回复草稿', kind: 'info'});
      }
      await onRefresh();
    } catch (err) {
      if (action === 'reject') {
        setCardErrors(prev => ({...prev, [cardKey]: readableError(err instanceof Error ? err.message : '', '未能忽略该草稿，请重试。')}));
      }
    } finally {
      setCardBusy(cardKey, false);
    }
  };

  const handleSendDraftNow = async (draft: ReplyDraftView) => {
    const cardKey = draft.key;
    if (busyKeys[cardKey]) return;
    if (!draft.accountId || !draft.platform || !draft.draftText.trim()) {
      setCardErrors(prev => ({...prev, [cardKey]: '缺少账号或草稿正文，请前往聊天页核对发送。'}));
      return;
    }
    setCardBusy(cardKey, true);
    clearCardError(cardKey);
    try {
      const res = await botDesktopClient.sendReplyDraftNow({
        sourceKind: draft.sourceKind,
        id: draft.reminderId,
        accountId: draft.accountId,
        platform: draft.platform,
        ...(draft.waJid ? {waJid: draft.waJid} : {}),
        ...(draft.peerJid ? {peerJid: draft.peerJid} : {}),
        text: draft.draftText,
        expectedDraftVersion: draft.draftVersion,
        expectedActivityEpoch: draft.activityEpoch,
        allowAutoSwitchChat: true,
      });
      if (res.ok) {
        dismissCard(cardKey);
        onNotify?.({text: '已通过浏览器原生发出回复', kind: 'success'});
        await onRefresh();
      } else {
        setCardErrors(prev => ({...prev, [cardKey]: res.error || '浏览器发送未确认完成，请前往聊天页核对。'}));
        await onRefresh();
      }
    } catch (err) {
      setCardErrors(prev => ({
        ...prev,
        [cardKey]: readableError(err instanceof Error ? err.message : '', '浏览器发送失败，请重试或前往聊天页核对。'),
      }));
    } finally {
      setCardBusy(cardKey, false);
    }
  };

  const handleSaveDraftEdit = async (draft: ReplyDraftView) => {
    const cardKey = draft.key;
    const editing = editingDrafts[cardKey];
    if (!editing || editing.saving) return;
    const trimmed = editing.text.trim();
    if (!trimmed) {
      setCardErrors(prev => ({...prev, [cardKey]: '草稿内容不能为空，请输入后再保存。'}));
      return;
    }
    setEditingDrafts(prev => ({
      ...prev,
      [cardKey]: {...editing, saving: true},
    }));
    setCardErrors(prev => {
      if (!prev[cardKey]) return prev;
      const next = {...prev};
      delete next[cardKey];
      return next;
    });
    try {
      await updateBotReplyDraftText(draft.reminderId, {
        sourceKind: draft.sourceKind,
        expectedVersion: draft.draftVersion,
        draftText: trimmed,
        ...(editing.zhReference.trim() ? {zhReference: editing.zhReference.trim()} : {}),
      });
      setEditingDrafts(prev => {
        const next = {...prev};
        delete next[cardKey];
        return next;
      });
      onNotify?.({text: '草稿已保存', kind: 'success'});
      await onRefresh();
    } catch (err) {
      setEditingDrafts(prev => ({
        ...prev,
        [cardKey]: {...editing, saving: false},
      }));
      setCardErrors(prev => ({
        ...prev,
        [cardKey]: readableError(
          err instanceof Error ? err.message : '',
          '保存草稿失败，你的修改已保留，请重试。',
        ),
      }));
    }
  };

  useEffect(() => {
    if (filter !== 'all' && counts[filter] === 0) {
      setFilter('all');
    }
  }, [filter, counts]);

  const visibleTabs = useMemo(
    () => FILTER_TABS.filter(tab => tab.id === 'all' || counts[tab.id] > 0),
    [counts],
  );

  const showCrm = filter === 'all' || filter === 'crm';
  const showReply = filter === 'all' || filter === 'reply';
  const showPrefill = filter === 'all' || filter === 'prefill';
  const showDecision = filter === 'all' || filter === 'decision';

  const visibleCount =
    (showCrm ? counts.crm : 0) +
    (showReply ? counts.reply : 0) +
    (showPrefill ? counts.prefill : 0) +
    (showDecision ? counts.decision + approvedPlans.length : 0);

  const visibleActionCount =
    (showReply ? replyDrafts.length : 0) +
    (showDecision ? decisionViews.length + approvedPlans.length : 0) +
    (showPrefill ? prefills.length + extraPrefillItems.length : 0) +
    (showCrm ? reviewItems.length : 0);

  // At most 1 emphasized primary action per viewport (DESIGN.md + Plan A).
  let primarySlotUsed = false;
  const takePrimaryClass = (): string => {
    if (!primarySlotUsed) {
      primarySlotUsed = true;
      return 'btn bots-ny-ink-btn';
    }
    return 'btn';
  };

  const summary = <RecentAutomation crmUpdates={crmUpdates} activationDrafts={activationDrafts} appliedPrefills={appliedPrefills}/>;
  if (!counts.all && !approvedPlans.length && !autoSendControl && !loadError && !hasMoreInbox) return summary;

  return (
    <>{summary}
    <section ref={sectionRef} className="bots-home-section bots-needs-you">
      <div className="bots-home-section-head">
        <div className="bots-home-section-title-group">
          <h3>需要你</h3>
          {counts.all > 0 && (
            <span className="bots-home-count is-warn bot-tabular">{counts.all}</span>
          )}
        </div>
        {showCrm && reviewItems.length > 1 && (
          <button
            type="button"
            className="btn quiet bots-adopt-all"
            disabled={decidingCrm}
            title={`采纳当前显示的 ${reviewItems.length} 条客户建议`}
            onClick={() => void onDecideReview([...reviewItems], 'accepted')}
          >
            批量采纳建议
          </button>
        )}
      </div>

      {autoSendControl && (
        <div className={`bots-autosend-bar${autoSendControl.paused ? ' is-paused' : ''}`} role="status">
          <div className="bots-autosend-bar-copy">
            <span className={`st-status-pill ${autoSendControl.paused ? 'is-warn' : 'is-ok'}`}>
              {autoSendControl.paused ? '自动发送已暂停' : '自动发送运行中'}
            </span>
            {!autoSendControl.paused && autoSendControl.idleSeconds > 0 && (
              <span className="bots-ny-meta bot-tabular">空闲 {autoSendControl.idleSeconds}s</span>
            )}
          </div>
          <button
            type="button"
            className="btn quiet"
            disabled={autoSendControl.busy}
            onClick={() => void autoSendControl.onTogglePaused(!autoSendControl.paused)}
          >
            {autoSendControl.paused ? <Play size={12} aria-hidden="true"/> : <Pause size={12} aria-hidden="true"/>}
            <span>{autoSendControl.paused ? '恢复' : '暂停'}</span>
          </button>
        </div>
      )}

      {counts.all > 0 && visibleTabs.length > 1 && (
        <div className="bots-ny-filters" role="tablist" aria-label="需要你分类筛选">
          {visibleTabs.map(tab => {
            const cnt = counts[tab.id];
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`bots-ny-filter-btn${active ? ' is-active' : ''}`}
                onClick={() => setFilter(tab.id)}
              >
                <span>{tab.label}</span>
                {cnt > 0 && <span className="bots-ny-filter-cnt bot-tabular">{cnt}</span>}
              </button>
            );
          })}
        </div>
      )}

      {showCrm && silentHints.length > 0 && (
        <div className="bots-ny-silent-wrap">
          <div className="bots-ny-silent-bar">
            <button
              type="button"
              className="bots-ny-silent-toggle"
              aria-expanded={silentExpanded}
              onClick={() => setSilentExpanded(prev => !prev)}
            >
              <span>
                沉默客户 <span className="bot-tabular">{silentHints.length}</span> 位待激活
              </span>
              {silentExpanded ? <CaretUp size={12} aria-hidden="true"/> : <CaretDown size={12} aria-hidden="true"/>}
            </button>
            {browserAutomationEnabled && onGenerateSilentDrafts && (
              <button
                type="button"
                className="btn bots-ny-silent-btn"
                disabled={generatingSilentDrafts}
                onClick={() => void onGenerateSilentDrafts()}
              >
                {generatingSilentDrafts ? '生成中…' : '批量生草稿'}
              </button>
            )}
          </div>
          {silentExpanded && (
            <ul className="bots-ny-silent-list">
              {silentHints.map(hint => (
                <li key={hint.id} className="bots-ny-silent-item">
                  <span className="bots-ny-silent-copy">
                    <strong>{hint.customerName}</strong>
                    {hint.reason && <span className="bots-ny-silent-reason"> · {hint.reason}</span>}
                  </span>
                  {hint.platform && hint.threadId ? (
                    <Link className="bots-item-link" to={threadChatUrl(hint.platform, hint.threadId)}>
                      去聊
                    </Link>
                  ) : (
                    <Link className="bots-item-link" to={customerDetailUrl(hint.customerId)}>
                      查看
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {loadError && (
        <div className="bot-inline-alert is-danger" role="alert">
          <WarningCircle size={14} aria-hidden="true"/>
          <span>{loadError}</span>
          <button type="button" className="btn quiet" onClick={() => void onRefresh()}>
            重试
          </button>
        </div>
      )}

      {visibleCount === 0 && !hasMoreInbox ? (
        <div className="bots-items-empty">
          <p>
            {counts.all === 0
              ? `${botName} 暂无待确认事项`
              : '当前分类暂无事项，切换「全部」可查看其余待处理项。'}
          </p>
        </div>
      ) : visibleActionCount > 0 || hasMoreInbox ? (
        <div className="bots-items-list">
          {showReply &&
            replyDrafts.map(draft => {
              const busy = Boolean(busyKeys[draft.key]);
              const editing = editingDrafts[draft.key] ?? null;
              const errMsg = cardErrors[draft.key];
              const highlighted = highlightedItemKey === draft.key || highlightedItemKey === draft.reminderId;
              const chatHref =
                draft.platform && draft.threadId
                  ? threadChatUrl(
                      draft.platform,
                      draft.threadId,
                      draft.sourceKind === 'reply_reminder' ? draft.reminderId : undefined,
                    )
                  : '/chat';
              const isSilentOutbox = draft.sourceKind === 'silent_outbox';
              const proactive = proactiveKeys.has(draft.key);
              const isUnconfirmed =
                draft.autoSendStatus === 'dispatched_unconfirmed' || draft.autoSendStatus === 'unknown';
              const isBlockedRisk = draft.autoSendStatus === 'blocked_risk';
              const countdownTarget = draft.scheduledSendAt ?? draft.dueAt;
              const countdownText =
                draft.autoSendEligible && countdownTarget
                  ? formatAutoSendCountdown(countdownTarget, nowMs)
                  : null;
              const canSendNow = Boolean(
                !proactive &&
                desktopAvailable &&
                draft.platform === 'whatsapp' &&
                draft.accountId &&
                draft.draftText.trim() &&
                !isUnconfirmed &&
                !editing,
              );
              return (
                <article
                  key={draft.key}
                  ref={setCardRef(draft.key)}
                  className={`bots-item-card bots-ny-card is-reply${highlighted ? ' is-highlighted' : ''}`}
                >
                  <div className="bots-item-top">
                    <span className={`bots-item-badge${isSilentOutbox ? '' : ' is-warn'}`}>
                      <ChatCircleText size={12} aria-hidden="true"/>
                      <span>{proactive ? '主动跟进' : isSilentOutbox ? '沉默激活' : '超时未回'}</span>
                    </span>
                    {countdownText ? (
                      <span className="bots-ny-countdown bot-tabular">
                        <Clock size={11} aria-hidden="true"/>
                        <span>{countdownText}</span>
                      </span>
                    ) : (
                      <span className="bots-ny-meta bot-tabular">{proactive ? '待确认' : draft.overdueLabel}</span>
                    )}
                  </div>

                  <strong className="bots-item-title">
                    {draft.customerName}
                    {draft.peerName && draft.peerName !== draft.customerName && (
                      <span className="bots-ny-subname"> · {draft.peerName}</span>
                    )}
                  </strong>

                  {isUnconfirmed && (
                    <div className="bots-ny-status-banner is-warn" role="alert">
                      <WarningCircle size={13} aria-hidden="true"/>
                      <span>
                        已派发按键但未确认发出，请前往聊天核对（已停止自动重试）
                        {draft.autoSendReason ? `：${draft.autoSendReason}` : ''}
                      </span>
                    </div>
                  )}

                  {!isUnconfirmed && isBlockedRisk && (
                    <div className="bots-ny-status-banner is-warn" role="status">
                      <WarningCircle size={13} aria-hidden="true"/>
                      <span>
                        触发价格或收款等商业敏感词，已转人工确认（不会自动发送）
                        {draft.autoSendReason ? `：${draft.autoSendReason}` : ''}
                      </span>
                    </div>
                  )}

                  {editing ? (
                    <div className="bots-ny-draft-edit-wrap">
                      <textarea
                        className="bots-ny-draft-editor"
                        rows={3}
                        value={editing.text}
                        disabled={editing.saving}
                        aria-label="编辑回复草稿正文"
                        onChange={e =>
                          setEditingDrafts(prev => ({
                            ...prev,
                            [draft.key]: {...editing, text: e.target.value},
                          }))
                        }
                      />
                      {editing.zhReference && (
                        <p className="bots-ny-draft-zh">中文对照：{editing.zhReference}</p>
                      )}
                      <div className="bots-item-actions">
                        <button
                          type="button"
                          className="btn primary"
                          disabled={editing.saving}
                          onClick={() => void handleSaveDraftEdit(draft)}
                        >
                          <Check size={12} aria-hidden="true"/>
                          <span>{editing.saving ? '保存中…' : '保存草稿'}</span>
                        </button>
                        <button
                          type="button"
                          className="btn quiet"
                          disabled={editing.saving}
                          onClick={() =>
                            setEditingDrafts(prev => {
                              const next = {...prev};
                              delete next[draft.key];
                              return next;
                            })
                          }
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : (
                    draft.draftText && (
                      <div className="bots-ny-draft-box">
                        <p className="bots-ny-draft-foreign">{draft.draftText}</p>
                        {draft.zhReference && (
                          <p className="bots-ny-draft-zh">中文对照：{draft.zhReference}</p>
                        )}
                      </div>
                    )
                  )}

                  {draft.riskLabels.length > 0 && (
                    <div className="bots-ny-risks">
                      {draft.riskLabels.map(label => (
                        <span key={label} className="bots-ny-risk-pill">
                          <WarningCircle size={11} aria-hidden="true"/>
                          <span>{label}</span>
                        </span>
                      ))}
                    </div>
                  )}

                  {errMsg && (
                    <p className="bots-ny-card-err" role="alert">
                      <WarningCircle size={12} aria-hidden="true"/>
                      <span>{errMsg}</span>
                    </p>
                  )}

                  {!editing && (
                    <div className="bots-item-actions">
                      {canSendNow && (
                        <button
                          type="button"
                          className={takePrimaryClass()}
                          disabled={busy}
                          onClick={() => void handleSendDraftNow(draft)}
                        >
                          <PaperPlaneTilt size={12} aria-hidden="true"/>
                          <span>{busy ? '发送中…' : '立即发送'}</span>
                        </button>
                      )}
                      {!proactive && <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        onClick={() =>
                          setEditingDrafts(prev => ({
                            ...prev,
                            [draft.key]: {
                              text: draft.draftText,
                              zhReference: draft.zhReference,
                              saving: false,
                            },
                          }))
                        }
                      >
                        <NotePencil size={12} aria-hidden="true"/>
                        <span>编辑草稿</span>
                      </button>}
                      <Link
                        className={canSendNow ? 'btn quiet' : takePrimaryClass()}
                        to={chatHref}
                        onClick={() =>
                          void handleMarkReplyDraft(draft.sourceKind, draft.key, draft.sourceVersion, 'read')
                        }
                      >
                        <span>打开聊天</span>
                        <ArrowSquareOut size={12} aria-hidden="true"/>
                      </Link>
                      <button
                        type="button"
                        className="btn quiet"
                        disabled={busy}
                        onClick={() =>
                          void handleMarkReplyDraft(
                            draft.sourceKind,
                            draft.key,
                            draft.sourceVersion,
                            'reject',
                            draft.autoSendEligible,
                          )
                        }
                      >
                        {busy ? '处理中…' : draft.autoSendEligible ? '取消自动发' : '忽略'}
                      </button>
                    </div>
                  )}
                </article>
              );
            })}

          {showDecision &&
            decisionViews.map(dec => {
              const busy = Boolean(busyKeys[dec.key]);
              const errMsg = cardErrors[dec.key];
              const highlighted = highlightedItemKey === dec.key || highlightedItemKey === dec.id;
              return (
                <article
                  key={dec.key}
                  ref={setCardRef(dec.key)}
                  className={`bots-item-card bots-ny-card is-decision${highlighted ? ' is-highlighted' : ''}`}
                >
                  <div className="bots-item-top">
                    <span className={`bots-item-badge${dec.severity === 'high' ? ' is-danger' : dec.severity === 'warn' ? ' is-warn' : ''}`}>
                      <Sparkle size={12} aria-hidden="true"/>
                      <span>{dec.kindLabel}</span>
                    </span>
                    <span className="bots-ny-meta bot-tabular">
                      {formatRelativeBotTime(dec.occurredAt, nowMs)}
                    </span>
                  </div>

                  <strong className="bots-item-title">{dec.title}</strong>
                  {dec.reason && dec.reason !== dec.title && (
                    <p className="bots-item-desc">{dec.reason}</p>
                  )}

                  {dec.lines.length > 0 && (
                    <ul className="bots-ny-change-list">
                      {dec.lines.map((line, idx) => (
                        <li key={`${line.label}-${idx}`}>
                          <span className="bots-ny-change-tag">{line.label}</span>
                          <span>{line.detail}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {dec.kind === 'memory_tidy' && dec.proposedMemory !== undefined && (
                    <details className="bots-conflict-details">
                      <summary>核对拟写入记忆差异与全文（{dec.proposedMemory.length} 字）</summary>
                      {dec.memoryDiff && dec.memoryDiff.some(d => d.type !== 'same') && (
                        <div className="bots-diff-view">
                          {dec.memoryDiff
                            .filter(d => d.type !== 'same')
                            .slice(0, 60)
                            .map((line, i) => (
                              <div key={i} className={`bots-diff-line is-${line.type}`}>
                                {line.type === 'add' ? '+ ' : '- '}
                                {line.text}
                              </div>
                            ))}
                        </div>
                      )}
                      <pre className="bots-conflict-pre">{dec.proposedMemory}</pre>
                    </details>
                  )}

                  {!dec.detailsLoaded && (
                    <p className="bots-ny-card-err" role="alert">
                      <WarningCircle size={12} aria-hidden="true"/>
                      <span>未能加载完整变更详情，请先重新加载核对后再批准。</span>
                    </p>
                  )}

                  {dec.evidenceQuotes.length > 0 && (
                    <div className="bots-ny-evidence">
                      {dec.evidenceQuotes.map((q, idx) => (
                        <p key={idx} className="bots-ny-quote">
                          <Quotes size={11} aria-hidden="true"/>
                          <span>{q}</span>
                        </p>
                      ))}
                    </div>
                  )}

                  {errMsg && (
                    <p className="bots-ny-card-err" role="alert">
                      <WarningCircle size={12} aria-hidden="true"/>
                      <span>{errMsg}</span>
                    </p>
                  )}

                  <div className="bots-item-actions">
                    {!dec.detailsLoaded ? (
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        onClick={() => void onRefresh()}
                      >
                        重新加载详情
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={takePrimaryClass()}
                        disabled={busy}
                        onClick={() => void handleResolveDecision(dec.id, dec.kind, dec.key, dec.version, 'approve', dec.planId)}
                      >
                        <Check size={12} aria-hidden="true"/>
                        <span>
                          {busy
                            ? '执行中…'
                            : dec.planId
                              ? '核准计划'
                              : dec.kind === 'decision_propose'
                                ? '已知悉确认'
                                : '批准执行'}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn quiet"
                      disabled={busy}
                      onClick={() => void handleResolveDecision(dec.id, dec.kind, dec.key, dec.version, 'reject', dec.planId)}
                    >
                      <X size={12} aria-hidden="true"/>
                      <span>{dec.planId ? '驳回' : '忽略'}</span>
                    </button>
                  </div>
                </article>
              );
            })}

          {showDecision && approvedPlans.map(plan => {
            const cardKey = `plan:${plan.id}`;
            const busy = Boolean(busyKeys[cardKey]);
            const errMsg = cardErrors[cardKey];
            return (
              <article key={cardKey} className="bots-item-card bots-ny-card is-decision">
                <div className="bots-item-top">
                  <span className="bots-item-badge"><Play size={12} aria-hidden="true"/><span>计划已核准</span></span>
                  <span className="bots-ny-meta bot-tabular">共 {plan.steps.length} 步</span>
                </div>
                <strong className="bots-item-title">{plan.goal}</strong>
                {errMsg && <p className="bots-ny-card-err" role="alert"><WarningCircle size={12} aria-hidden="true"/><span>{errMsg}</span></p>}
                <div className="bots-item-actions">
                  <button type="button" className={takePrimaryClass()} disabled={busy} onClick={() => void handleExecuteApprovedPlan(plan)}>
                    <Play size={12} aria-hidden="true"/><span>{busy ? '执行中…' : '立即执行'}</span>
                  </button>
                </div>
              </article>
            );
          })}

          {showPrefill &&
            prefills.map(proposal => {
              const cardKey = `order_prefill:${proposal.runId}`;
              const highlighted = highlightedItemKey === cardKey || highlightedItemKey === proposal.runId;
              return (
                <article
                  key={proposal.runId}
                  ref={setCardRef(cardKey)}
                  className={`bots-item-card${highlighted ? ' is-highlighted' : ''}`}
                >
                  <div className="bots-item-top">
                    <span className="bots-item-badge">
                      <FileText size={12} aria-hidden="true"/>
                      <span>报价预填</span>
                    </span>
                    <Link
                      className="bots-item-link"
                      to={`/bots/prefill/${encodeURIComponent(proposal.runId)}`}
                    >
                      <span>去核对</span>
                      <ArrowSquareOut size={12} aria-hidden="true"/>
                    </Link>
                  </div>
                  <strong className="bots-item-title">{proposal.customerName || proposal.peerName}</strong>
                  <p className="bots-item-desc">
                    {proposal.payload?.items?.length
                      ? `提取到 ${proposal.payload.items.length} 行产品，确认后新建报价单`
                      : '点击查看预填详情'}
                  </p>
                </article>
              );
            })}

          {showPrefill &&
            extraPrefillItems.map(item => {
              const highlighted = highlightedItemKey === item.key || highlightedItemKey === item.sourceId;
              return (
                <article
                  key={item.key}
                  ref={setCardRef(item.key)}
                  className={`bots-item-card${highlighted ? ' is-highlighted' : ''}`}
                >
                  <div className="bots-item-top">
                    <span className="bots-item-badge">
                      <FileText size={12} aria-hidden="true"/>
                      <span>报价预填</span>
                    </span>
                    <Link
                      className="bots-item-link"
                      to={`/bots/prefill/${encodeURIComponent(item.sourceId)}`}
                    >
                      <span>去核对</span>
                      <ArrowSquareOut size={12} aria-hidden="true"/>
                    </Link>
                  </div>
                  <strong className="bots-item-title">{item.title}</strong>
                  {item.summary && <p className="bots-item-desc">{item.summary}</p>}
                </article>
              );
            })}

          {showCrm &&
            reviewItems.map(item => {
              const hints = extractProfileHintEntries(item.profileHints);
              const tag = item.tagSuggestion;
              const cardKey = crmReviewCardKey(item);
              const highlighted = highlightedItemKey === cardKey || highlightedItemKey === item.id;
              return (
                <article
                  key={item.id}
                  ref={setCardRef(cardKey)}
                  className={`bots-item-card${highlighted ? ' is-highlighted' : ''}`}
                >
                  <div className="bots-item-top">
                    <span className="bots-item-badge">
                      <span>
                        {item.kind === 'tag_suggestion'
                          ? '客户标签'
                          : item.kind === 'stage_hint'
                            ? '商机阶段'
                            : item.kind === 'followup_draft'
                              ? '跟进草稿'
                              : '客户画像'}
                      </span>
                    </span>
                    <Link className="bots-item-link" to={customerDetailUrl(item.customerId)}>
                      <span>查看客户</span>
                    </Link>
                  </div>
                  <strong className="bots-item-title">{item.customerName || item.peerName}</strong>
                  {tag ? (
                    <p className="bots-item-desc">
                      建议打标「{tag.payload.tagLabel}」：{tag.payload.reason}
                    </p>
                  ) : item.stageHint ? (
                    <p className="bots-item-desc">
                      建议推进至：{CRM_STAGE_LABELS[item.stageHint] ?? item.stageHint}
                    </p>
                  ) : item.followupDraft ? (
                    <p className="bots-item-desc">{item.followupDraft.summary}</p>
                  ) : (
                    <p className="bots-item-desc">
                      {hints.map(h => `${h.label}：${h.value}`).join(' · ') || '有可补充的客户信息'}
                    </p>
                  )}
                  <div className="bots-item-actions">
                    <button
                      type="button"
                      className={takePrimaryClass()}
                      disabled={decidingCrm}
                      onClick={() => void onDecideReview([item], 'accepted')}
                    >
                      <Check size={12} aria-hidden="true"/>
                      <span>采纳</span>
                    </button>
                    <button
                      type="button"
                      className="btn quiet"
                      disabled={decidingCrm}
                      onClick={() => void onDecideReview([item], 'rejected')}
                    >
                      忽略
                    </button>
                  </div>
                </article>
              );
            })}

          {hasMoreInbox && onLoadMoreInbox && (
            <div className="bots-item-actions bots-ny-more-row">
              <button
                type="button"
                className="btn quiet"
                disabled={loadingMoreInbox}
                onClick={() => void onLoadMoreInbox()}
              >
                {loadingMoreInbox ? '正在加载更多…' : '加载更多待办'}
              </button>
            </div>
          )}
        </div>
      ) : null}
    </section>
    </>
  );
}

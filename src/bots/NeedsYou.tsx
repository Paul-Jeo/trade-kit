import {useEffect, useMemo, useRef, useState, type RefObject} from 'react';
import {Pause, Play, WarningCircle} from '@phosphor-icons/react';
import {RecentAutomation} from './RecentAutomation';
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
import {
  computeNeedsYouCounts,
  crmReviewCardKey,
  mergeNeedsYouItems,
  type NeedsYouFilter,
  type ReplyDraftView,
} from './needs-you-helpers';
import {
  NeedsYouCrmReviewCard,
  NeedsYouExtraPrefillCard,
  NeedsYouPrefillCard,
  NeedsYouSilentHintsBar,
} from './NeedsYouCrmPrefillCards';
import {NeedsYouApprovedPlanCard, NeedsYouDecisionCard} from './NeedsYouDecisionCard';
import {NeedsYouReplyDraftCard, type NeedsYouDraftEditState} from './NeedsYouReplyDraftCard';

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
  const [editingDrafts, setEditingDrafts] = useState<Record<string, NeedsYouDraftEditState>>({});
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
        <NeedsYouSilentHintsBar
          silentHints={silentHints}
          expanded={silentExpanded}
          browserAutomationEnabled={browserAutomationEnabled}
          generatingSilentDrafts={generatingSilentDrafts}
          onToggleExpanded={() => setSilentExpanded(prev => !prev)}
          onGenerateSilentDrafts={onGenerateSilentDrafts}
        />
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
              const editing = editingDrafts[draft.key] ?? null;
              const primaryBtnClass = !editing ? takePrimaryClass() : 'btn';
              return (
                <NeedsYouReplyDraftCard
                  key={draft.key}
                  draft={draft}
                  cardRef={setCardRef(draft.key)}
                  busy={Boolean(busyKeys[draft.key])}
                  editing={editing}
                  errorMessage={cardErrors[draft.key]}
                  highlighted={highlightedItemKey === draft.key || highlightedItemKey === draft.reminderId}
                  proactive={proactiveKeys.has(draft.key)}
                  desktopAvailable={desktopAvailable}
                  nowMs={nowMs}
                  primaryBtnClass={primaryBtnClass}
                  onStartEdit={() =>
                    setEditingDrafts(prev => ({
                      ...prev,
                      [draft.key]: {
                        text: draft.draftText,
                        zhReference: draft.zhReference,
                        saving: false,
                      },
                    }))
                  }
                  onChangeEditText={text =>
                    setEditingDrafts(prev => {
                      const current = prev[draft.key];
                      return current ? {...prev, [draft.key]: {...current, text}} : prev;
                    })
                  }
                  onCancelEdit={() =>
                    setEditingDrafts(prev => {
                      const next = {...prev};
                      delete next[draft.key];
                      return next;
                    })
                  }
                  onSaveEdit={() => void handleSaveDraftEdit(draft)}
                  onSendNow={() => void handleSendDraftNow(draft)}
                  onMarkRead={() =>
                    void handleMarkReplyDraft(draft.sourceKind, draft.key, draft.sourceVersion, 'read')
                  }
                  onReject={() =>
                    void handleMarkReplyDraft(
                      draft.sourceKind,
                      draft.key,
                      draft.sourceVersion,
                      'reject',
                      draft.autoSendEligible,
                    )
                  }
                />
              );
            })}

          {showDecision &&
            decisionViews.map(dec => {
              const primaryBtnClass = dec.detailsLoaded ? takePrimaryClass() : 'btn';
              return (
                <NeedsYouDecisionCard
                  key={dec.key}
                  decision={dec}
                  cardRef={setCardRef(dec.key)}
                  busy={Boolean(busyKeys[dec.key])}
                  errorMessage={cardErrors[dec.key]}
                  highlighted={highlightedItemKey === dec.key || highlightedItemKey === dec.id}
                  nowMs={nowMs}
                  primaryBtnClass={primaryBtnClass}
                  onRefresh={() => void onRefresh()}
                  onApprove={() =>
                    void handleResolveDecision(dec.id, dec.kind, dec.key, dec.version, 'approve', dec.planId)
                  }
                  onReject={() =>
                    void handleResolveDecision(dec.id, dec.kind, dec.key, dec.version, 'reject', dec.planId)
                  }
                />
              );
            })}

          {showDecision &&
            approvedPlans.map(plan => {
              const cardKey = `plan:${plan.id}`;
              return (
                <NeedsYouApprovedPlanCard
                  key={cardKey}
                  plan={plan}
                  busy={Boolean(busyKeys[cardKey])}
                  errorMessage={cardErrors[cardKey]}
                  primaryBtnClass={takePrimaryClass()}
                  onExecute={() => void handleExecuteApprovedPlan(plan)}
                />
              );
            })}

          {showPrefill &&
            prefills.map(proposal => {
              const cardKey = `order_prefill:${proposal.runId}`;
              return (
                <NeedsYouPrefillCard
                  key={proposal.runId}
                  proposal={proposal}
                  cardRef={setCardRef(cardKey)}
                  highlighted={highlightedItemKey === cardKey || highlightedItemKey === proposal.runId}
                />
              );
            })}

          {showPrefill &&
            extraPrefillItems.map(item => (
              <NeedsYouExtraPrefillCard
                key={item.key}
                item={item}
                cardRef={setCardRef(item.key)}
                highlighted={highlightedItemKey === item.key || highlightedItemKey === item.sourceId}
              />
            ))}

          {showCrm &&
            reviewItems.map(item => {
              const cardKey = crmReviewCardKey(item);
              return (
                <NeedsYouCrmReviewCard
                  key={item.id}
                  item={item}
                  cardRef={setCardRef(cardKey)}
                  highlighted={highlightedItemKey === cardKey || highlightedItemKey === item.id}
                  decidingCrm={decidingCrm}
                  primaryBtnClass={takePrimaryClass()}
                  onAccept={() => void onDecideReview([item], 'accepted')}
                  onReject={() => void onDecideReview([item], 'rejected')}
                />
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

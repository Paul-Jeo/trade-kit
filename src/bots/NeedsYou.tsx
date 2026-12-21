import {useEffect, useMemo, useRef, useState, type RefObject} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowSquareOut,
  ChatCircleText,
  Check,
  FileText,
  Quotes,
  Sparkle,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import {CRM_STAGE_LABELS} from '../crm-domain';
import type {
  BotDecisionRecord,
  BotInboxItem,
  BotOrderPrefillProposal,
  BotReviewItem,
  BotSilentFollowupHint,
} from '../bot-types';
import {
  generateBotOperationId,
  markBotInboxItem,
  resolveBotDecision,
} from '../shared/bots-client';
import {readableError} from '../shared/ui-errors';
import {extractProfileHintEntries, formatRelativeBotTime} from './bots-layout';
import {
  computeNeedsYouCounts,
  crmReviewCardKey,
  mergeNeedsYouItems,
  type NeedsYouFilter,
} from './needs-you-helpers';

export interface NeedsYouProps {
  sectionRef?: RefObject<HTMLElement | null>;
  botId: string;
  botName: string;
  botMemory?: string;
  companies?: readonly {id: string; name: string}[];
  reviewItems: readonly BotReviewItem[];
  silentHints: readonly BotSilentFollowupHint[];
  prefills: readonly BotOrderPrefillProposal[];
  inboxItems: readonly BotInboxItem[];
  decisions: readonly BotDecisionRecord[];
  decidingCrm: boolean;
  loadError?: string;
  hasMoreInbox?: boolean;
  loadingMoreInbox?: boolean;
  highlightedItemKey?: string | null;
  nowMs: number;
  onDecideReview: (items: BotReviewItem[], status: 'accepted' | 'rejected') => Promise<void>;
  onRefresh: () => Promise<void>;
  onLoadMoreInbox?: () => Promise<void>;
  onDecisionApproved?: (kind: BotDecisionRecord['kind']) => Promise<void> | void;
  onNotify?: (notice: {text: string; kind: 'info' | 'success' | 'error'}) => void;
}

function threadChatUrl(platform: string, threadId: string, reminderId?: string): string {
  const params = new URLSearchParams({platform, thread: threadId});
  if (reminderId) params.set('reminder', reminderId);
  return `/chat?${params.toString()}`;
}

function customerDetailUrl(customerId: string): string {
  return `/customers?customer=${encodeURIComponent(customerId)}`;
}

const FILTER_TABS: readonly {id: NeedsYouFilter; label: string}[] = [
  {id: 'all', label: '全部'},
  {id: 'crm', label: '客户建议'},
  {id: 'reply', label: '回复草稿'},
  {id: 'prefill', label: '报价预填'},
  {id: 'decision', label: 'Bot 提案'},
];

export function NeedsYou({
  sectionRef,
  botId,
  botName,
  botMemory,
  companies,
  reviewItems,
  silentHints,
  prefills,
  inboxItems,
  decisions,
  decidingCrm,
  loadError,
  hasMoreInbox,
  loadingMoreInbox,
  highlightedItemKey,
  nowMs,
  onDecideReview,
  onRefresh,
  onLoadMoreInbox,
  onDecisionApproved,
  onNotify,
}: NeedsYouProps) {
  const [filter, setFilter] = useState<NeedsYouFilter>('all');
  const [busyKeys, setBusyKeys] = useState<Record<string, boolean>>({});
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [dismissedKeys, setDismissedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const opIdsRef = useRef<Map<string, string>>(new Map());
  const cardRefs = useRef<Map<string, HTMLElement>>(new Map());

  const companiesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of companies ?? []) {
      if (c.id && c.name) map.set(c.id, c.name);
    }
    return map;
  }, [companies]);

  const {replyDrafts, decisionViews, extraPrefillItems} = useMemo(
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

  // When a desktop notification highlights a specific card, switch to 'all' and scroll it into view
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

  const handleResolveDecision = async (
    decisionId: string,
    kind: BotDecisionRecord['kind'],
    cardKey: string,
    version: number,
    action: 'approve' | 'reject',
  ) => {
    if (busyKeys[cardKey]) return;
    const opKey = `dec:${decisionId}:${action}`;
    const opId = getStableOpId(opKey, 'dec');
    setBusyKeys(prev => ({...prev, [cardKey]: true}));
    setCardErrors(prev => {
      if (!prev[cardKey]) return prev;
      const next = {...prev};
      delete next[cardKey];
      return next;
    });
    try {
      await resolveBotDecision(decisionId, {
        action,
        expectedVersion: version,
        opId,
      });
      opIdsRef.current.delete(opKey);
      setDismissedKeys(prev => {
        const next = new Set(prev);
        next.add(cardKey);
        return next;
      });
      onNotify?.({
        text: action === 'approve' ? '已批准并执行提案' : '已忽略该提案',
        kind: 'success',
      });
      await onRefresh();
      if (action === 'approve') {
        await onDecisionApproved?.(kind);
      }
    } catch (err) {
      setCardErrors(prev => ({
        ...prev,
        [cardKey]: readableError(err instanceof Error ? err.message : '', '处理失败，请稍后重试。'),
      }));
    } finally {
      setBusyKeys(prev => {
        const next = {...prev};
        delete next[cardKey];
        return next;
      });
    }
  };

  const handleMarkReplyDraft = async (
    cardKey: string,
    sourceVersion: string,
    action: 'read' | 'reject',
  ) => {
    if (busyKeys[cardKey]) return;
    setBusyKeys(prev => ({...prev, [cardKey]: true}));
    setCardErrors(prev => {
      if (!prev[cardKey]) return prev;
      const next = {...prev};
      delete next[cardKey];
      return next;
    });
    try {
      await markBotInboxItem({
        sourceKind: 'reply_reminder',
        sourceKey: cardKey,
        sourceVersion,
        ...(action === 'read' ? {read: true} : {resolution: 'rejected'}),
      });
      if (action === 'reject') {
        setDismissedKeys(prev => {
          const next = new Set(prev);
          next.add(cardKey);
          return next;
        });
        onNotify?.({text: '已忽略该回复草稿', kind: 'info'});
      }
      await onRefresh();
    } catch (err) {
      if (action === 'reject') {
        setCardErrors(prev => ({
          ...prev,
          [cardKey]: readableError(err instanceof Error ? err.message : '', '未能忽略该草稿，请重试。'),
        }));
      }
    } finally {
      setBusyKeys(prev => {
        const next = {...prev};
        delete next[cardKey];
        return next;
      });
    }
  };

  const showCrm = filter === 'all' || filter === 'crm';
  const showReply = filter === 'all' || filter === 'reply';
  const showPrefill = filter === 'all' || filter === 'prefill';
  const showDecision = filter === 'all' || filter === 'decision';

  const visibleCount =
    (showCrm ? counts.crm : 0) +
    (showReply ? counts.reply : 0) +
    (showPrefill ? counts.prefill : 0) +
    (showDecision ? counts.decision : 0);

  return (
    <section ref={sectionRef} className="bots-home-section bots-needs-you">
      <div className="bots-home-section-head">
        <h3>需要你</h3>
        {showCrm && reviewItems.length > 1 && (
          <button
            type="button"
            className="btn quiet bots-adopt-all"
            disabled={decidingCrm}
            title={`采纳当前显示的 ${reviewItems.length} 条客户建议`}
            onClick={() => void onDecideReview([...reviewItems], 'accepted')}
          >
            一键全部采纳
          </button>
        )}
        {counts.all > 0 && (
          <span className="bots-home-count bot-tabular">{counts.all}</span>
        )}
      </div>

      {/* Category filter pills with tabular counts */}
      <div className="bots-ny-filters" role="tablist" aria-label="需要你分类筛选">
        {FILTER_TABS.map(tab => {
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

      {loadError && (
        <div className="bot-inline-alert is-danger" role="alert">
          <WarningCircle size={14} aria-hidden="true"/>
          <span>{loadError}</span>
          <button type="button" className="btn quiet" onClick={() => void onRefresh()}>
            重新加载
          </button>
        </div>
      )}

      {visibleCount === 0 ? (
        <div className="bots-items-empty">
          <strong className="bots-items-empty-title">
            {counts.all === 0 ? '暂无待确认事项' : '当前分类暂无事项'}
          </strong>
          <p>
            {counts.all === 0
              ? `当 ${botName} 提炼客户建议、生成超时回复草稿或提交中台变更提案时，会在这里等你确认`
              : '切换「全部」可查看其余待处理项'}
          </p>
        </div>
      ) : (
        <div className="bots-items-list">
          {/* 1. 10-minute unanswered reply drafts (reply_reminder) */}
          {showReply &&
            replyDrafts.map(draft => {
              const busy = Boolean(busyKeys[draft.key]);
              const errMsg = cardErrors[draft.key];
              const highlighted = highlightedItemKey === draft.key || highlightedItemKey === draft.reminderId;
              const chatHref =
                draft.platform && draft.threadId
                  ? threadChatUrl(draft.platform, draft.threadId, draft.reminderId)
                  : '/chat';
              return (
                <article
                  key={draft.key}
                  ref={setCardRef(draft.key)}
                  className={`bots-item-card bots-ny-card is-reply${highlighted ? ' is-highlighted' : ''}`}
                >
                  <div className="bots-item-top">
                    <span className="bots-item-badge is-warn">
                      <ChatCircleText size={12} aria-hidden="true"/>
                      <span>回复草稿</span>
                    </span>
                    <span className="bots-ny-meta bot-tabular">{draft.overdueLabel}</span>
                  </div>

                  <strong className="bots-item-title">
                    {draft.customerName}
                    {draft.peerName && draft.peerName !== draft.customerName && (
                      <span className="bots-ny-subname"> · {draft.peerName}</span>
                    )}
                  </strong>

                  {draft.draftText && (
                    <div className="bots-ny-draft-box">
                      <p className="bots-ny-draft-foreign">{draft.draftText}</p>
                      {draft.zhReference && (
                        <p className="bots-ny-draft-zh">中文对照：{draft.zhReference}</p>
                      )}
                    </div>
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

                  <div className="bots-item-actions">
                    <Link
                      className="btn primary"
                      to={chatHref}
                      onClick={() => void handleMarkReplyDraft(draft.key, draft.sourceVersion, 'read')}
                    >
                      <span>去聊天核对填入</span>
                      <ArrowSquareOut size={12} aria-hidden="true"/>
                    </Link>
                    <button
                      type="button"
                      className="btn quiet"
                      disabled={busy}
                      onClick={() => void handleMarkReplyDraft(draft.key, draft.sourceVersion, 'reject')}
                    >
                      {busy ? '处理中…' : '忽略'}
                    </button>
                  </div>
                </article>
              );
            })}

          {/* 2. Bot Proposals (bot_decisions) */}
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
                        className="btn primary"
                        disabled={busy}
                        onClick={() => void handleResolveDecision(dec.id, dec.kind, dec.key, dec.version, 'approve')}
                      >
                        <Check size={12} aria-hidden="true"/>
                        <span>{busy ? '执行中…' : dec.kind === 'decision_propose' ? '已知悉确认' : '批准执行'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn quiet"
                      disabled={busy}
                      onClick={() => void handleResolveDecision(dec.id, dec.kind, dec.key, dec.version, 'reject')}
                    >
                      <X size={12} aria-hidden="true"/>
                      <span>忽略</span>
                    </button>
                  </div>
                </article>
              );
            })}

          {/* 3. Order Prefill Proposals */}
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

          {/* 4. CRM Review Suggestions & Profile Hints (existing functionality preserved) */}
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
                      className="btn primary"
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

          {showCrm &&
            silentHints.map(hint => (
              <article key={hint.id} className="bots-item-card">
                <div className="bots-item-top">
                  <span className="bots-item-badge">沉默跟进</span>
                  {hint.platform && hint.threadId ? (
                    <Link className="bots-item-link" to={threadChatUrl(hint.platform, hint.threadId)}>
                      <span>去聊天</span>
                    </Link>
                  ) : (
                    <Link className="bots-item-link" to={customerDetailUrl(hint.customerId)}>
                      <span>查看</span>
                    </Link>
                  )}
                </div>
                <strong className="bots-item-title">{hint.customerName}</strong>
                <p className="bots-item-desc">{hint.reason}</p>
              </article>
            ))}
          {hasMoreInbox && onLoadMoreInbox && (
            <div className="bots-item-actions">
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
      )}
    </section>
  );
}

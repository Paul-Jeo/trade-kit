import {useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowLeft,
  ArrowSquareIn,
  Check,
  Copy,
  LinkBreak,
  LinkSimple,
  UserPlus,
} from '@phosphor-icons/react';
import type {
  DesktopActiveChat,
  DesktopFillComposerResult,
  DesktopSyncStatus,
} from '../chat-desktop-bridge';
import type {
  ChatCustomerContextResponse,
  ChatSuggestionRecord,
  ChatThread,
} from '../chat-types';
import type {Language} from '../domain';
import {phase3} from '../features';
import {Btn, isImeComposing} from '../shared/ui';
import {
  desktopActiveChatDisplayTitle,
  evaluateFillComposerResult,
  getDesktopFillComposer,
} from './chat-desktop-state';
import {
  MAX_QUICK_CUSTOMER_NAME_CODE_POINTS,
  MAX_QUICK_CUSTOMER_NOTE_LENGTH,
  MAX_SUGGESTION_INTENT_CODE_POINTS,
  QUICK_CUSTOMER_CURRENCY_OPTIONS,
  QUICK_CUSTOMER_LANGUAGE_OPTIONS,
  canSubmitQuickCustomer,
  formatOrderDate,
  orderStagePresentation,
  orderTargetPath,
  resolveLinkedCustomerForThread,
  resolveVisibleSuggestion,
  shouldApplySuggestionActionOutcome,
  type QuickCustomerDraftState,
  type QuickCustomerFieldPatch,
  type SuggestionActionToken,
  type SuggestionDraftState,
} from './chat-right-panel-state';
import {
  CHAT_FOREIGN_LANGUAGE_OPTIONS,
  chatLanguageLabel,
  countCodePoints,
  formatMessageTime,
  stripJid,
  threadDisplayTitle,
  type ChatForeignLanguage,
} from './chat-utils';

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback for non-HTTPS local preview contexts.
    }
  }
  if (typeof document === 'undefined') return false;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  area.style.pointerEvents = 'none';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(area);
  }
  return ok;
}

function formatSuggestionHistoryLabel(record: ChatSuggestionRecord, index: number): string {
  const time = formatMessageTime(record.createdAt);
  const lang = chatLanguageLabel(record.targetLang) || record.targetLang;
  const prefix = index === 0 ? '最新' : `历史 ${index}`;
  return [prefix, time, lang].filter(Boolean).join(' · ');
}

export function ChatRightPanel({
  thread,
  context,
  contextLoading,
  contextError,
  linkingCustomer,
  canFillDesktopComposer,
  quickCustomerDraft,
  suggestionDraft,
  targetLang,
  refreshingBinding = false,
  bindingRefreshError = '',
  isLiveMode = false,
  liveActiveChat = null,
  liveSyncStatus = null,
  refreshingLiveSync = false,
  onRefreshLiveSync,
  onFillDesktopComposer,
  onRetryContext,
  onRetryBindingRefresh,
  onOpenLinkModal,
  onQuickLinkCandidate,
  onUnlinkCustomer,
  onOpenQuickCustomer,
  onCloseQuickCustomer,
  onQuickCustomerChange,
  onSubmitQuickCustomer,
  onIntentChange,
  onTargetLangChange,
  onSelectSuggestion,
  onGenerateSuggestions,
  onCancelGenerate,
  onAdoptSuggestion,
  onBackToConvo,
  onNotify,
}: {
  thread: ChatThread | null;
  context: ChatCustomerContextResponse | null;
  contextLoading: boolean;
  contextError: string;
  linkingCustomer: boolean;
  canFillDesktopComposer: boolean;
  quickCustomerDraft: QuickCustomerDraftState;
  suggestionDraft: SuggestionDraftState;
  targetLang: ChatForeignLanguage;
  refreshingBinding?: boolean;
  bindingRefreshError?: string;
  isLiveMode?: boolean;
  liveActiveChat?: DesktopActiveChat | null;
  liveSyncStatus?: DesktopSyncStatus | null;
  refreshingLiveSync?: boolean;
  onRefreshLiveSync?: () => void;
  onFillDesktopComposer?: (params: {
    threadId: string;
    peerJid: string;
    text: string;
    targetLang: string;
    isStillCurrent: () => boolean;
  }) => Promise<DesktopFillComposerResult | null>;
  onRetryContext: () => void;
  onRetryBindingRefresh?: () => void;
  onOpenLinkModal: (thread: ChatThread) => void;
  onQuickLinkCandidate: (threadId: string, customerId: string) => void;
  onUnlinkCustomer: (threadId: string) => void;
  onOpenQuickCustomer: (threadId: string, defaultPhone: string) => void;
  onCloseQuickCustomer: (threadId: string) => void;
  onQuickCustomerChange: (threadId: string, patch: QuickCustomerFieldPatch, defaultPhone: string) => void;
  onSubmitQuickCustomer: (threadId: string) => void;
  onIntentChange: (threadId: string, intent: string) => void;
  onTargetLangChange: (threadId: string, lang: ChatForeignLanguage) => void;
  onSelectSuggestion: (threadId: string, suggestionId: string) => void;
  onGenerateSuggestions: (threadId: string, targetLang: ChatForeignLanguage) => void;
  onCancelGenerate: (threadId: string) => void;
  onAdoptSuggestion: (
    suggestionId: string,
    index: number,
    isStillCurrent: () => boolean,
  ) => void;
  onBackToConvo?: () => void;
  onNotify: (toast: {text: string; kind?: 'info' | 'success' | 'error'}) => void;
}) {
  const [copiedKey, setCopiedKey] = useState('');
  const [fillingKey, setFillingKey] = useState('');
  const [noteExpanded, setNoteExpanded] = useState(false);
  const [noteOverflows, setNoteOverflows] = useState(false);

  const mountedRef = useRef(true);
  const opSeqRef = useRef(0);
  const fillTaskIdRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noteRef = useRef<HTMLParagraphElement | null>(null);

  const threadId = thread?.id ?? null;
  const contextMatchesThread = Boolean(threadId && context && context.threadId === threadId);
  const effectiveContext = contextMatchesThread ? context : null;
  const isThreadLinked = Boolean(thread?.customerId);
  const linkedCustomer = resolveLinkedCustomerForThread(effectiveContext, thread);
  const candidates = isThreadLinked
    ? []
    : effectiveContext?.candidates ?? thread?.customerCandidates ?? [];
  const recentSuggestions = effectiveContext?.recentSuggestions ?? [];
  const visibleSuggestion = resolveVisibleSuggestion(
    recentSuggestions,
    suggestionDraft.selectedSuggestionId,
  );
  const visibleSuggestionId = visibleSuggestion?.id ?? null;

  const latestRef = useRef({threadId, suggestionId: visibleSuggestionId});
  latestRef.current = {threadId, suggestionId: visibleSuggestionId};

  const desktopFillFn = canFillDesktopComposer ? getDesktopFillComposer() : null;
  const canShowFillAction = Boolean(canFillDesktopComposer && (onFillDesktopComposer || desktopFillFn));
  const intentCodePoints = countCodePoints(suggestionDraft.intent);
  const intentOverLimit = intentCodePoints > MAX_SUGGESTION_INTENT_CODE_POINTS;
  const intentNearLimit = !intentOverLimit && intentCodePoints >= 900;
  const bindingBlocked = refreshingBinding || Boolean(bindingRefreshError);
  const canGenerate =
    Boolean(threadId) && !suggestionDraft.generating && !intentOverLimit && !bindingBlocked;

  const nameCodePoints = countCodePoints(quickCustomerDraft.name.trim());
  const nameOverLimit = nameCodePoints > MAX_QUICK_CUSTOMER_NAME_CODE_POINTS;
  const noteLength = quickCustomerDraft.note.length;
  const noteOverLimit = noteLength > MAX_QUICK_CUSTOMER_NOTE_LENGTH;
  const noteNearLimit = !noteOverLimit && noteLength >= 3600;
  const canSubmitCreate = canSubmitQuickCustomer(quickCustomerDraft) && !linkingCustomer;
  const linkedCustomerId = linkedCustomer?.id ?? null;
  const linkedNote = linkedCustomer?.note.trim() ?? '';

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      opSeqRef.current += 1;
      fillTaskIdRef.current += 1;
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    opSeqRef.current += 1;
    fillTaskIdRef.current += 1;
    setCopiedKey('');
    setFillingKey('');
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [threadId, visibleSuggestionId]);

  useEffect(() => {
    setNoteExpanded(false);
  }, [threadId, linkedCustomerId]);

  useLayoutEffect(() => {
    const el = noteRef.current;
    if (!linkedNote || !el) {
      setNoteOverflows(false);
      return;
    }
    const measure = () => {
      if (!noteExpanded) {
        setNoteOverflows(el.scrollHeight > el.clientHeight + 1);
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [threadId, linkedCustomerId, linkedNote, noteExpanded]);

  function makeActionGuard(token: SuggestionActionToken) {
    return () =>
      shouldApplySuggestionActionOutcome(token, {
        mounted: mountedRef.current,
        threadId: latestRef.current.threadId,
        suggestionId: latestRef.current.suggestionId,
        latestOpSeq: opSeqRef.current,
      });
  }

  async function handleCopyOption(record: ChatSuggestionRecord, index: number, text: string) {
    if (!threadId) return;
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setCopiedKey('');
    const token: SuggestionActionToken = {
      threadId,
      suggestionId: record.id,
      index,
      opSeq: ++opSeqRef.current,
    };
    const isCurrent = makeActionGuard(token);
    const ok = await copyTextToClipboard(text);
    if (!isCurrent()) return;
    if (!ok) {
      onNotify({text: '复制失败，请手动选中复制。', kind: 'error'});
      return;
    }
    const key = `${record.id}:${index}`;
    setCopiedKey(key);
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      if (mountedRef.current && opSeqRef.current === token.opSeq) {
        setCopiedKey('');
      }
    }, 1800);
    onNotify({text: '已复制外语建议', kind: 'success'});
    onAdoptSuggestion(record.id, index, isCurrent);
  }

  async function handleFillOption(record: ChatSuggestionRecord, index: number, text: string) {
    if (!canShowFillAction || !thread || fillingKey) return;
    const key = `${record.id}:${index}`;
    const fillTaskId = ++fillTaskIdRef.current;
    const token: SuggestionActionToken = {
      threadId: thread.id,
      suggestionId: record.id,
      index,
      opSeq: ++opSeqRef.current,
    };
    const isCurrent = makeActionGuard(token);
    setFillingKey(key);
    try {
      const result = onFillDesktopComposer
        ? await onFillDesktopComposer({
            threadId: thread.id,
            peerJid: thread.peerJid,
            text,
            targetLang: record.targetLang,
            isStillCurrent: isCurrent,
          })
        : desktopFillFn
          ? await desktopFillFn({
              ...(thread.peerJid ? {peerJid: thread.peerJid} : {}),
              text,
              targetLang: record.targetLang,
            })
          : null;
      if (result === null || !mountedRef.current) return;
      const outcome = evaluateFillComposerResult(result);
      if (!outcome.ok) {
        onNotify(outcome.toast);
        return;
      }
      if (!isCurrent()) return;
      onNotify(outcome.toast);
      if (outcome.shouldAdopt) {
        onAdoptSuggestion(record.id, index, isCurrent);
      }
    } catch {
      if (!isCurrent()) return;
      onNotify({text: '未能填入发送框，请改用复制。', kind: 'error'});
    } finally {
      if (mountedRef.current && fillTaskIdRef.current === fillTaskId) {
        setFillingKey('');
      }
    }
  }

  function handleIntentKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (isImeComposing(e)) return;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (canGenerate && threadId) {
        onGenerateSuggestions(threadId, targetLang);
      }
    }
  }

  function handleQuickCreateFormSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (threadId && canSubmitCreate) {
      onSubmitQuickCustomer(threadId);
    }
  }

  if (!thread) {
    if (isLiveMode && liveActiveChat) {
      const peerTitle = desktopActiveChatDisplayTitle(liveActiveChat);
      const peerPhone = liveActiveChat.peerPhone.trim() || stripJid(liveActiveChat.peerJid);
      const statusText = liveActiveChat.isGroup
        ? '群聊暂不关联客户档案与回复建议。'
        : liveSyncStatus?.accountStatus === 'pending'
          ? '等待管理员启用同步，启用后自动匹配客户档案与回复建议。'
          : liveSyncStatus?.accountStatus === 'disabled'
            ? '当前账号同步已停用，请联系管理员启用。'
            : '该对话尚未入库，同步后将自动匹配客户档案与回复建议。';
      return (
        <aside className="chat-right-panel" aria-label="客户信息与回复建议">
          <div className="chat-rp-narrow-head">
            {onBackToConvo && (
              <button
                type="button"
                className="icon-btn"
                aria-label="返回实时聊天"
                onClick={onBackToConvo}
              >
                <ArrowLeft size={16} aria-hidden/>
              </button>
            )}
            <span className="chat-rp-narrow-title" title={peerTitle}>
              {peerTitle}
            </span>
          </div>

          <div className="chat-rp-scroll">
            <section className="chat-rp-section chat-rp-live-peer" aria-label="当前对话">
              <header className="chat-rp-section-head">
                <h2>当前对话</h2>
                {liveActiveChat.isGroup ? (
                  <span className="chat-tag is-neutral">群聊</span>
                ) : (
                  <span className="chat-tag is-warn">待同步</span>
                )}
              </header>

              <div className="chat-rp-linked">
                <div className="chat-rp-customer-name-row">
                  <strong className="chat-rp-customer-name" title={peerTitle}>
                    {peerTitle}
                  </strong>
                </div>

                {peerPhone && peerPhone !== peerTitle && (
                  <dl className="chat-rp-meta-list">
                    <div className="chat-rp-meta-row">
                      <dt>号码</dt>
                      <dd className="mono">{peerPhone}</dd>
                    </div>
                  </dl>
                )}

                <p className="chat-rp-empty-line">{statusText}</p>

                {!liveActiveChat.isGroup &&
                  liveSyncStatus?.accountStatus !== 'pending' &&
                  liveSyncStatus?.accountStatus !== 'disabled' &&
                  onRefreshLiveSync && (
                    <div className="chat-rp-unlinked-actions">
                      <Btn quiet disabled={refreshingLiveSync} onClick={onRefreshLiveSync}>
                        {refreshingLiveSync ? '同步中…' : '立即同步'}
                      </Btn>
                    </div>
                  )}
              </div>
            </section>
          </div>
        </aside>
      );
    }

    if (isLiveMode) {
      const emptyMessage =
        liveSyncStatus?.waState === 'qr'
          ? '请先在左侧扫码登录 WhatsApp'
          : liveSyncStatus?.waState === 'loading' || liveSyncStatus?.waState === 'idle'
            ? '正在打开 WhatsApp…'
            : '请在左侧选择对话';
      return (
        <aside className="chat-right-panel" aria-label="客户信息与回复建议">
          <div className="chat-rp-narrow-head">
            {onBackToConvo && (
              <button
                type="button"
                className="icon-btn"
                aria-label="返回实时聊天"
                onClick={onBackToConvo}
              >
                <ArrowLeft size={16} aria-hidden/>
              </button>
            )}
            <span className="chat-rp-narrow-title">客户与建议</span>
          </div>
          <div className="chat-pane-state">
            <p>{emptyMessage}</p>
          </div>
        </aside>
      );
    }

    return (
      <aside className="chat-right-panel" aria-label="客户信息与回复建议">
        <div className="chat-pane-state">
          <p>请选择会话</p>
        </div>
      </aside>
    );
  }

  const linkedLangLabel = linkedCustomer?.language
    ? chatLanguageLabel(linkedCustomer.language) || linkedCustomer.language
    : '';
  const linkedPreference = [linkedCustomer?.currency, linkedLangLabel].filter(Boolean).join(' · ');
  const showNoteToggle = noteOverflows || noteExpanded;

  return (
    <aside className="chat-right-panel" aria-label="客户信息与回复建议">
      <div className="chat-rp-narrow-head">
        {onBackToConvo && (
          <button
            type="button"
            className="icon-btn"
            aria-label="返回对话"
            onClick={onBackToConvo}
          >
            <ArrowLeft size={16} aria-hidden/>
          </button>
        )}
        <span className="chat-rp-narrow-title" title={threadDisplayTitle(thread)}>
          {threadDisplayTitle(thread)}
        </span>
      </div>

      <div className="chat-rp-scroll">
        <section className="chat-rp-section chat-rp-customer" aria-label="客户信息">
          <header className="chat-rp-section-head">
            <h2>客户信息</h2>
            {isThreadLinked && (
              <div className="chat-rp-head-actions">
                <Btn
                  quiet
                  disabled={linkingCustomer}
                  onClick={() => onOpenLinkModal(thread)}
                >
                  更换
                </Btn>
                <Btn
                  quiet
                  disabled={linkingCustomer}
                  onClick={() => onUnlinkCustomer(thread.id)}
                  title="解除客户关联"
                >
                  <LinkBreak size={13} aria-hidden/>
                  解绑
                </Btn>
              </div>
            )}
          </header>

          {contextError && (
            <div className="chat-rp-alert" role="alert">
              <span>{contextError}</span>
              <Btn quiet onClick={onRetryContext}>
                重试
              </Btn>
            </div>
          )}

          {contextLoading && !linkedCustomer && (isThreadLinked || !effectiveContext) ? (
            <div className="chat-rp-muted-state" role="status">
              正在读取客户信息…
            </div>
          ) : isThreadLinked ? (
            linkedCustomer ? (
              <div className="chat-rp-linked">
                <div className="chat-rp-customer-name-row">
                  {phase3.enabled ? (
                    <Link className="chat-rp-customer-name" to="/customers" title={linkedCustomer.name}>
                      {linkedCustomer.name}
                    </Link>
                  ) : (
                    <strong className="chat-rp-customer-name" title={linkedCustomer.name}>
                      {linkedCustomer.name}
                    </strong>
                  )}
                </div>

                {(linkedCustomer.contact ||
                  linkedCustomer.phone ||
                  linkedCustomer.email ||
                  linkedCustomer.address ||
                  linkedPreference) && (
                  <dl className="chat-rp-meta-list">
                    {linkedCustomer.contact && (
                      <div className="chat-rp-meta-row">
                        <dt>联系人</dt>
                        <dd>{linkedCustomer.contact}</dd>
                      </div>
                    )}
                    {linkedCustomer.phone && (
                      <div className="chat-rp-meta-row">
                        <dt>电话</dt>
                        <dd className="mono">{linkedCustomer.phone}</dd>
                      </div>
                    )}
                    {linkedCustomer.email && (
                      <div className="chat-rp-meta-row">
                        <dt>邮箱</dt>
                        <dd>{linkedCustomer.email}</dd>
                      </div>
                    )}
                    {linkedCustomer.address && (
                      <div className="chat-rp-meta-row">
                        <dt>地址</dt>
                        <dd>{linkedCustomer.address}</dd>
                      </div>
                    )}
                    {linkedPreference && (
                      <div className="chat-rp-meta-row">
                        <dt>偏好</dt>
                        <dd>{linkedPreference}</dd>
                      </div>
                    )}
                  </dl>
                )}

                {linkedNote && (
                  <div className="chat-rp-note">
                    <span className="chat-rp-note-label">内部备注</span>
                    <p
                      ref={noteRef}
                      className={`chat-rp-note-text pre-wrap${noteExpanded ? '' : ' is-clamped'}`}
                    >
                      {linkedNote}
                    </p>
                    {showNoteToggle && (
                      <button
                        type="button"
                        className="chat-rp-inline-toggle"
                        onClick={() => setNoteExpanded(prev => !prev)}
                      >
                        {noteExpanded ? '收起' : '展开全部'}
                      </button>
                    )}
                  </div>
                )}

                <div className="chat-rp-orders">
                  <div className="chat-rp-subhead">
                    <span>最近订单</span>
                    {linkedCustomer.recentOrders.length > 0 && (
                      <span className="chat-rp-subcount">{linkedCustomer.recentOrders.length} 笔</span>
                    )}
                  </div>
                  {linkedCustomer.recentOrders.length === 0 ? (
                    <p className="chat-rp-empty-line">暂无历史订单</p>
                  ) : (
                    <ul className="chat-rp-order-list">
                      {linkedCustomer.recentOrders.slice(0, 3).map(order => {
                        const stage = orderStagePresentation(order.stage);
                        const dateText = formatOrderDate(order.updated);
                        return (
                          <li key={order.id} className="chat-rp-order-item">
                            <div className="chat-rp-order-top">
                              <Link
                                to={orderTargetPath(order)}
                                className="chat-rp-order-link mono"
                                title={order.number || order.id}
                              >
                                {order.number || '未编号'}
                              </Link>
                              <span className={`crm-pill-sm is-${stage.tone}`}>{stage.label}</span>
                            </div>
                            <div className="chat-rp-order-bottom">
                              <span className="chat-rp-order-meta">
                                {dateText}
                                {order.itemCount > 0 ? ` · ${order.itemCount} 项` : ''}
                              </span>
                              <span className="chat-rp-order-amount">
                                {order.total ? `${order.currency} ${order.total}` : `${order.currency} —`}
                              </span>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>
            ) : (
              <div className="chat-rp-linked">
                {thread.customer?.name && (
                  <div className="chat-rp-customer-name-row">
                    {phase3.enabled ? (
                      <Link className="chat-rp-customer-name" to="/customers" title={thread.customer.name}>
                        {thread.customer.name}
                      </Link>
                    ) : (
                      <strong className="chat-rp-customer-name" title={thread.customer.name}>
                        {thread.customer.name}
                      </strong>
                    )}
                  </div>
                )}
                {!contextError && (
                  <p className="chat-rp-empty-line">暂未读取到客户详情</p>
                )}
              </div>
            )
          ) : (
            <div className="chat-rp-unlinked">
              {candidates.length > 0 && (
                <div className="chat-rp-candidates">
                  <div className="chat-rp-subhead">
                    <span>号码匹配</span>
                    <span className="chat-rp-subcount">{candidates.length} 位</span>
                  </div>
                  <ul className="chat-rp-candidate-list">
                    {candidates.map(candidate => (
                      <li key={candidate.id} className="chat-rp-candidate-item">
                        <div className="chat-rp-candidate-info">
                          <strong title={candidate.name}>{candidate.name}</strong>
                          {(candidate.contact || candidate.phone) && (
                            <span>
                              {[candidate.contact, candidate.phone].filter(Boolean).join(' · ')}
                            </span>
                          )}
                        </div>
                        <Btn
                          disabled={linkingCustomer || quickCustomerDraft.submitting}
                          onClick={() => onQuickLinkCandidate(thread.id, candidate.id)}
                        >
                          关联
                        </Btn>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {!quickCustomerDraft.open ? (
                <div className="chat-rp-unlinked-actions">
                  <Btn
                    disabled={linkingCustomer}
                    onClick={() => onOpenQuickCustomer(thread.id, thread.peerPhone)}
                  >
                    <UserPlus size={14} aria-hidden/>
                    一键建档
                  </Btn>
                  <Btn
                    quiet
                    disabled={linkingCustomer}
                    onClick={() => onOpenLinkModal(thread)}
                  >
                    <LinkSimple size={14} aria-hidden/>
                    关联已有客户
                  </Btn>
                </div>
              ) : (
                <form
                  className="chat-rp-quick-form"
                  onSubmit={handleQuickCreateFormSubmit}
                  aria-label="快速建档"
                >
                  <div className="chat-rp-subhead">
                    <span>新建并关联客户</span>
                    <button
                      type="button"
                      className="chat-rp-inline-toggle"
                      disabled={quickCustomerDraft.submitting}
                      onClick={() => onCloseQuickCustomer(thread.id)}
                    >
                      收起
                    </button>
                  </div>

                  {quickCustomerDraft.error && (
                    <div className="chat-rp-alert" role="alert">
                      <span>{quickCustomerDraft.error}</span>
                      {quickCustomerDraft.duplicateConflict && (
                        <Btn
                          quiet
                          disabled={linkingCustomer}
                          onClick={() => onOpenLinkModal(thread)}
                        >
                          关联已有客户
                        </Btn>
                      )}
                    </div>
                  )}

                  <label className="chat-rp-field">
                    <span>客户名称</span>
                    <input
                      type="text"
                      required
                      value={quickCustomerDraft.name}
                      disabled={quickCustomerDraft.submitting}
                      onChange={e =>
                        onQuickCustomerChange(thread.id, {name: e.target.value}, thread.peerPhone)
                      }
                      placeholder="输入客户或公司名称"
                      autoComplete="off"
                    />
                    {nameOverLimit && (
                      <small className="chat-rp-field-error">
                        客户名称最多 {MAX_QUICK_CUSTOMER_NAME_CODE_POINTS} 个字
                      </small>
                    )}
                  </label>

                  <div className="chat-rp-field-grid">
                    <label className="chat-rp-field">
                      <span>联系人</span>
                      <input
                        type="text"
                        value={quickCustomerDraft.contact}
                        disabled={quickCustomerDraft.submitting}
                        onChange={e =>
                          onQuickCustomerChange(
                            thread.id,
                            {contact: e.target.value},
                            thread.peerPhone,
                          )
                        }
                        placeholder="选填"
                        autoComplete="off"
                      />
                    </label>
                    <label className="chat-rp-field">
                      <span>电话</span>
                      <input
                        type="tel"
                        value={quickCustomerDraft.phone}
                        disabled={quickCustomerDraft.submitting}
                        onChange={e =>
                          onQuickCustomerChange(
                            thread.id,
                            {phone: e.target.value},
                            thread.peerPhone,
                          )
                        }
                        placeholder="选填"
                        autoComplete="off"
                      />
                    </label>
                  </div>

                  <div className="chat-rp-field-grid">
                    <label className="chat-rp-field">
                      <span>常用语种</span>
                      <select
                        value={quickCustomerDraft.language}
                        disabled={quickCustomerDraft.submitting}
                        onChange={e =>
                          onQuickCustomerChange(
                            thread.id,
                            {language: e.target.value as '' | Language},
                            thread.peerPhone,
                          )
                        }
                      >
                        <option value="">不指定</option>
                        {QUICK_CUSTOMER_LANGUAGE_OPTIONS.map(option => (
                          <option key={option.code} value={option.code}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="chat-rp-field">
                      <span>常用币种</span>
                      <select
                        value={quickCustomerDraft.currency}
                        disabled={quickCustomerDraft.submitting}
                        onChange={e =>
                          onQuickCustomerChange(
                            thread.id,
                            {currency: e.target.value},
                            thread.peerPhone,
                          )
                        }
                      >
                        <option value="">不指定</option>
                        {QUICK_CUSTOMER_CURRENCY_OPTIONS.map(option => (
                          <option key={option.code} value={option.code}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <label className="chat-rp-field">
                    <span>内部备注</span>
                    <textarea
                      rows={2}
                      value={quickCustomerDraft.note}
                      disabled={quickCustomerDraft.submitting}
                      onChange={e =>
                        onQuickCustomerChange(thread.id, {note: e.target.value}, thread.peerPhone)
                      }
                      placeholder="选填客户来源、偏好等"
                    />
                    {noteOverLimit ? (
                      <small className="chat-rp-field-error" role="alert">
                        备注最多 {MAX_QUICK_CUSTOMER_NOTE_LENGTH} 字，当前 {noteLength} /{' '}
                        {MAX_QUICK_CUSTOMER_NOTE_LENGTH}（超出{' '}
                        {noteLength - MAX_QUICK_CUSTOMER_NOTE_LENGTH}）
                      </small>
                    ) : noteNearLimit ? (
                      <small className="chat-rp-field-count">
                        {noteLength} / {MAX_QUICK_CUSTOMER_NOTE_LENGTH}
                      </small>
                    ) : null}
                  </label>

                  <div className="chat-rp-form-actions">
                    <Btn
                      quiet
                      disabled={quickCustomerDraft.submitting}
                      onClick={() => onOpenLinkModal(thread)}
                    >
                      关联已有客户
                    </Btn>
                    <Btn
                      type="submit"
                      className="chat-rp-outline-btn"
                      disabled={!canSubmitCreate}
                    >
                      {quickCustomerDraft.submitting ? '保存中…' : '建档并关联'}
                    </Btn>
                  </div>
                </form>
              )}
            </div>
          )}
        </section>

        <section className="chat-rp-section chat-rp-suggest" aria-label="回复建议">
          <header className="chat-rp-section-head">
            <h2>回复建议</h2>
            {recentSuggestions.length > 1 && visibleSuggestion && (
              <select
                className="chat-rp-history-select"
                aria-label="切换历史建议"
                value={visibleSuggestion.id}
                onChange={e => onSelectSuggestion(thread.id, e.target.value)}
              >
                {recentSuggestions.map((record, index) => (
                  <option key={record.id} value={record.id}>
                    {formatSuggestionHistoryLabel(record, index)}
                  </option>
                ))}
              </select>
            )}
          </header>

          <div className="chat-rp-suggest-composer">
            <textarea
              className="chat-rp-intent-input"
              rows={2}
              value={suggestionDraft.intent}
              onChange={e => onIntentChange(thread.id, e.target.value)}
              onKeyDown={handleIntentKeyDown}
              placeholder="可选：说交期 12 天，问要多少数量…"
              aria-label="回复意图"
            />

            {intentCodePoints > 0 && (
              <div
                className={`chat-rp-intent-count${intentOverLimit ? ' is-over' : intentNearLimit ? ' is-near' : ''}`}
                aria-live={intentOverLimit ? 'polite' : undefined}
              >
                {intentOverLimit
                  ? `${intentCodePoints} / ${MAX_SUGGESTION_INTENT_CODE_POINTS}，已超出上限`
                  : `${intentCodePoints} / ${MAX_SUGGESTION_INTENT_CODE_POINTS}`}
              </div>
            )}

            <div className="chat-rp-suggest-controls">
              <select
                className="chat-rp-lang-select"
                aria-label="建议目标语种"
                value={targetLang}
                disabled={suggestionDraft.generating}
                onChange={e =>
                  onTargetLangChange(thread.id, e.target.value as ChatForeignLanguage)
                }
              >
                {CHAT_FOREIGN_LANGUAGE_OPTIONS.map(option => (
                  <option key={option.code} value={option.code}>
                    {option.label}
                  </option>
                ))}
              </select>

              <div className="chat-rp-suggest-btns">
                {suggestionDraft.generating ? (
                  <>
                    <span className="chat-rp-generating-label" role="status">
                      生成中…
                    </span>
                    <Btn quiet onClick={() => onCancelGenerate(thread.id)}>
                      取消
                    </Btn>
                  </>
                ) : (
                  <Btn
                    className="chat-rp-ink-btn"
                    disabled={!canGenerate}
                    onClick={() => onGenerateSuggestions(thread.id, targetLang)}
                    title="生成建议（Ctrl+Enter）"
                  >
                    生成建议
                  </Btn>
                )}
              </div>
            </div>
          </div>

          {bindingRefreshError ? (
            <div className="chat-rp-alert" role="alert">
              <span>{bindingRefreshError}</span>
              {onRetryBindingRefresh && (
                <Btn quiet onClick={onRetryBindingRefresh}>
                  重新读取
                </Btn>
              )}
            </div>
          ) : suggestionDraft.error ? (
            <div className="chat-rp-alert" role="alert">
              <span>{suggestionDraft.error}</span>
              <Btn
                quiet
                disabled={!canGenerate}
                onClick={() => onGenerateSuggestions(thread.id, targetLang)}
              >
                {refreshingBinding ? '同步中…' : '重试'}
              </Btn>
            </div>
          ) : null}

          {visibleSuggestion ? (
            <div className="chat-rp-suggestions-wrap" aria-live="polite">
              <div className="chat-rp-suggestion-record-meta">
                <span>
                  {chatLanguageLabel(visibleSuggestion.targetLang) || visibleSuggestion.targetLang}
                  {visibleSuggestion.createdAt
                    ? ` · ${formatMessageTime(visibleSuggestion.createdAt)}`
                    : ''}
                </span>
                {visibleSuggestion.userIntent.trim() && (
                  <span
                    className="chat-rp-record-intent"
                    title={visibleSuggestion.userIntent.trim()}
                  >
                    意图：{visibleSuggestion.userIntent.trim()}
                  </span>
                )}
              </div>

              <ol className="chat-rp-suggestion-list">
                {visibleSuggestion.suggestions.map((option, index) => {
                  const key = `${visibleSuggestion.id}:${index}`;
                  const isAdopted = visibleSuggestion.adoptedIndex === index;
                  const isCopied = copiedKey === key;
                  const isFilling = fillingKey === key;
                  return (
                    <li
                      key={key}
                      className={`chat-rp-suggestion-item${isAdopted ? ' is-adopted' : ''}`}
                    >
                      <div className="chat-rp-suggestion-top">
                        <div className="chat-rp-suggestion-tags">
                          <span className="chat-tag is-neutral">{option.strategy}</span>
                          {isAdopted && <span className="chat-tag is-ok">已采用</span>}
                        </div>

                        <div className="chat-rp-suggestion-actions">
                          {canShowFillAction ? (
                            <>
                              <Btn
                                quiet
                                disabled={Boolean(fillingKey)}
                                onClick={() =>
                                  void handleFillOption(visibleSuggestion, index, option.foreignText)
                                }
                              >
                                <ArrowSquareIn size={13} aria-hidden/>
                                {isFilling ? '填入中…' : '填入发送框'}
                              </Btn>
                              <Btn
                                quiet
                                onClick={() =>
                                  void handleCopyOption(visibleSuggestion, index, option.foreignText)
                                }
                              >
                                {isCopied ? <Check size={13} aria-hidden/> : <Copy size={13} aria-hidden/>}
                                {isCopied ? '已复制' : '复制'}
                              </Btn>
                            </>
                          ) : (
                            <Btn
                              quiet
                              onClick={() =>
                                void handleCopyOption(visibleSuggestion, index, option.foreignText)
                              }
                            >
                              {isCopied ? <Check size={13} aria-hidden/> : <Copy size={13} aria-hidden/>}
                              {isCopied ? '已复制' : '复制外语'}
                            </Btn>
                          )}
                        </div>
                      </div>

                      <div className="chat-rp-suggestion-foreign pre-wrap">
                        {option.foreignText}
                      </div>
                      <div className="chat-rp-suggestion-zh pre-wrap">
                        {option.chineseMeaning}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </div>
          ) : (
            !suggestionDraft.generating && (
              <p className="chat-rp-empty-line">暂无回复建议</p>
            )
          )}
        </section>
      </div>
    </aside>
  );
}

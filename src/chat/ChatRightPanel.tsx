import {useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent} from 'react';
import {Link, useNavigate} from 'react-router-dom';
import {
  ArrowLeft,
  Check,
  LinkSimple,
  Minus,
  Moon,
  Sun,
  UserPlus,
} from '@phosphor-icons/react';
import {
  LinearCopyIcon,
  LinearExpandOutIcon,
  LinearPhoneIcon,
  LinearPlusIcon,
} from '../shared/LinearIcons';
import type {
  DesktopActiveChat,
  DesktopFillComposerResult,
  DesktopSyncStatus,
} from '../chat-desktop-bridge';
import {
  CHAT_PLATFORMS,
  DEFAULT_CHAT_PLATFORM,
  isMetaKey,
  isZaloKey,
  type ChatCustomerContextResponse,
  type ChatPlatform,
  type ChatSuggestionRecord,
  type ChatThread,
} from '../chat-types';
import type {Language} from '../domain';
import {useGlobalBot} from '../shared/GlobalBotContext';
import {buildExpandToBotsUrl} from '../shared/global-bot-state';
import {ModulePendingBadge} from '../shared/ModulePendingBadge';
import {Btn} from '../shared/ui';
import {SilentDraft} from './SilentDraft';
import {ChatBotTab} from './ChatBotTab';
import {ChatCrmSection} from './ChatCrmSection';
import {ChatFilingStatusBar} from './ChatFilingStatusBar';
import {
  deriveChatFilingViewModel,
  type ThreadFilingRuntime,
} from './chat-filing-state';
import {
  desktopActiveChatDisplayTitle,
  desktopActiveChatKey,
  evaluateFillComposerResult,
  getDesktopFillComposer,
  resolveLiveFillTarget,
} from './chat-desktop-state';
import {resolveCustomerLocalTimeForChat} from './chat-phone-tz';
import {
  CHAT_TRANSLATE_TONE_OPTIONS,
  addQuickReply,
  avatarInitials,
  avatarToneIndex,
  formatTranslateDuration,
  formatTranslateSettingsSummary,
  removeQuickReply,
  type ChatDefaultSendLang,
  type ChatQuickReply,
  type ChatTranslateTone,
  type ChatWorkbenchPrefs,
} from './chat-prefs';
import {
  lineUsageKey,
  markLinesUsed,
  optionGroupKey,
  resolveDisplayLines,
  wholeGroupActionKey,
  type ReplyCardInlineFailure,
  type RevisionQuoteTarget,
  type UsedReplyLinesMap,
} from './chat-reply-cards-state';
import {
  MAX_QUICK_CUSTOMER_NAME_CODE_POINTS,
  MAX_QUICK_CUSTOMER_NOTE_LENGTH,
  QUICK_CUSTOMER_CURRENCY_OPTIONS,
  QUICK_CUSTOMER_LANGUAGE_OPTIONS,
  canSubmitQuickCustomer,
  formatOrderDate,
  orderStagePresentation,
  orderTargetPath,
  resolveLinkedCustomerForThread,
  shouldApplyContactCopyOutcome,
  shouldApplySuggestionActionOutcome,
  type ContactCopyToken,
  type QuickCustomerDraftState,
  type QuickCustomerFieldPatch,
  type SuggestionActionToken,
  type SuggestionDraftState,
  type SuggestionGenerateOptions,
} from './chat-right-panel-state';
import {
  CHAT_FOREIGN_LANGUAGE_OPTIONS,
  chatLanguageLabel,
  countCodePoints,
  formatAccountIdentifier,
  stripJid,
  threadDisplayTitle,
  type ChatForeignLanguage,
} from './chat-utils';

type InspectorTab = 'contact' | 'bot';
type AccordionKey = 'orders' | 'settings';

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

export function ChatRightPanel({
  platform = DEFAULT_CHAT_PLATFORM,
  thread,
  accountWaJid = '',
  accountLabel = '',
  context,
  contextLoading,
  contextError,
  linkingCustomer,
  filingRuntime = null,
  canFillDesktopComposer,
  hasDesktopFillTarget = false,
  usePrimaryGenerateBtn = false,
  quickCustomerDraft,
  suggestionDraft,
  showTranslations,
  chatPrefs,
  lastTranslateMs = null,
  nowMs,
  refreshingBinding = false,
  bindingRefreshError = '',
  isLiveMode = false,
  liveActiveChat = null,
  liveSyncStatus = null,
  refreshingLiveSync = false,
  onToggleShowTranslations,
  onUpdateChatPrefs,
  reminderSetting = null,
  onRefreshLiveSync,
  onFillDesktopComposer,
  onFillQuickReply,
  onRetryContext,
  onRetryBindingRefresh,
  onOpenLinkModal,
  onQuickLinkCandidate,
  onOneClickFileThread,
  onUnlinkCustomer,
  onOpenQuickCustomer,
  onCloseQuickCustomer,
  onQuickCustomerChange,
  onSubmitQuickCustomer,
  onIntentChange,
  onRevisionQuoteChange,
  onRestoreSuggestionSnapshot,
  onDismissSuggestionSnapshot,
  onGenerateSuggestions,
  onCancelGenerate,
  onAdoptSuggestion,
  onBackToConvo,
  onNotify,
}: {
  platform?: ChatPlatform;
  thread: ChatThread | null;
  accountWaJid?: string;
  accountLabel?: string;
  context: ChatCustomerContextResponse | null;
  contextLoading: boolean;
  contextError: string;
  linkingCustomer: boolean;
  filingRuntime?: ThreadFilingRuntime | null;
  canFillDesktopComposer: boolean;
  hasDesktopFillTarget?: boolean;
  usePrimaryGenerateBtn?: boolean;
  quickCustomerDraft: QuickCustomerDraftState;
  suggestionDraft: SuggestionDraftState;
  showTranslations: boolean;
  chatPrefs: ChatWorkbenchPrefs;
  lastTranslateMs?: number | null;
  nowMs: number;
  refreshingBinding?: boolean;
  bindingRefreshError?: string;
  isLiveMode?: boolean;
  liveActiveChat?: DesktopActiveChat | null;
  liveSyncStatus?: DesktopSyncStatus | null;
  refreshingLiveSync?: boolean;
  onToggleShowTranslations: () => void;
  onUpdateChatPrefs: (
    patch: Partial<ChatWorkbenchPrefs>,
    options?: {requirePersistence?: boolean},
  ) => boolean;
  reminderSetting?: {
    enabled: boolean;
    delayLabel: string;
    accountTitle: string;
    busy: boolean;
    onToggle: () => void;
  } | null;
  onRefreshLiveSync?: () => void;
  onFillDesktopComposer?: (params: {
    threadId: string;
    peerJid: string;
    text: string;
    targetLang: string;
    isStillCurrent: () => boolean;
  }) => Promise<DesktopFillComposerResult | null>;
  onFillQuickReply?: (params: {
    peerJid: string;
    text: string;
  }) => Promise<DesktopFillComposerResult | null>;
  onRetryContext: () => void;
  onRetryBindingRefresh?: () => void;
  onOpenLinkModal: (thread: ChatThread) => void;
  onQuickLinkCandidate: (threadId: string, customerId: string) => void;
  onOneClickFileThread?: (threadId: string) => void;
  onUnlinkCustomer: (threadId: string) => void;
  onOpenQuickCustomer: (threadId: string, defaultPhone: string) => void;
  onCloseQuickCustomer: (threadId: string) => void;
  onQuickCustomerChange: (threadId: string, patch: QuickCustomerFieldPatch, defaultPhone: string) => void;
  onSubmitQuickCustomer: (threadId: string) => void;
  onIntentChange: (threadId: string, intent: string) => void;
  onRevisionQuoteChange: (threadId: string, quote: RevisionQuoteTarget | null) => void;
  onRestoreSuggestionSnapshot: (threadId: string) => void;
  onDismissSuggestionSnapshot: (threadId: string) => void;
  onGenerateSuggestions: (
    threadId: string,
    targetLang?: ChatForeignLanguage,
    options?: SuggestionGenerateOptions,
  ) => void;
  onCancelGenerate: (threadId: string) => void;
  onAdoptSuggestion: (
    suggestionId: string,
    index: number,
    isStillCurrent: () => boolean,
  ) => void;
  onBackToConvo?: () => void;
  onNotify: (toast: {text: string; kind?: 'info' | 'success' | 'error'}) => void;
}) {
  const platformLabel = CHAT_PLATFORMS[platform];
  const navigate = useNavigate();
  const globalBot = useGlobalBot();
  const [activeTab, setActiveTab] = useState<InspectorTab>('contact');
  const [openAccordions, setOpenAccordions] = useState<Record<AccordionKey, boolean>>({
    orders: false,
    settings: false,
  });
  const [copiedFieldKey, setCopiedFieldKey] = useState('');
  const [usedLinesByKey, setUsedLinesByKey] = useState<UsedReplyLinesMap>({});
  const [justUsedKey, setJustUsedKey] = useState('');
  const [inlineActionFailure, setInlineActionFailure] = useState<ReplyCardInlineFailure | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const [activeFill, setActiveFill] = useState<{
    kind: 'suggestion' | 'quickReply';
    key: string;
  } | null>(null);
  const [noteExpanded, setNoteExpanded] = useState(false);
  const [noteOverflows, setNoteOverflows] = useState(false);

  const [addingReply, setAddingReply] = useState(false);
  const [newReplyTitle, setNewReplyTitle] = useState('');
  const [newReplyContent, setNewReplyContent] = useState('');
  const [quickReplyError, setQuickReplyError] = useState('');

  const mountedRef = useRef(true);
  const opSeqRef = useRef(0);
  const fillTaskIdRef = useRef(0);
  const activeFillRef = useRef<{kind: 'suggestion' | 'quickReply'; key: string} | null>(null);
  const fieldCopySeqRef = useRef(0);
  const justUsedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fieldCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noteRef = useRef<HTMLParagraphElement | null>(null);

  const threadId = thread?.id ?? null;
  const liveActiveKey = desktopActiveChatKey(liveActiveChat);
  const liveFillTarget = resolveLiveFillTarget(liveActiveChat);
  const contextMatchesThread = Boolean(threadId && context && context.threadId === threadId);
  const effectiveContext = contextMatchesThread ? context : null;
  const isThreadLinked = Boolean(thread?.customerId);
  const linkedCustomer = resolveLinkedCustomerForThread(effectiveContext, thread);
  const candidates = isThreadLinked
    ? []
    : effectiveContext?.candidates ?? thread?.customerCandidates ?? [];
  const recentSuggestions = effectiveContext?.recentSuggestions ?? [];
  const displayedSuggestionIds = useMemo(
    () => new Set(recentSuggestions.map(item => item.id)),
    [recentSuggestions],
  );

  const latestRef = useRef({threadId, displayedSuggestionIds});
  latestRef.current = {threadId, displayedSuggestionIds};

  const desktopFillFn = canFillDesktopComposer ? getDesktopFillComposer() : null;
  const canShowFillAction = Boolean(canFillDesktopComposer && (onFillDesktopComposer || desktopFillFn));
  const canFillQuickReplyTarget = Boolean(
    canShowFillAction && (hasDesktopFillTarget || liveFillTarget),
  );
  const nameCodePoints = countCodePoints(quickCustomerDraft.name.trim());
  const nameOverLimit = nameCodePoints > MAX_QUICK_CUSTOMER_NAME_CODE_POINTS;
  const noteLength = quickCustomerDraft.note.length;
  const noteOverLimit = noteLength > MAX_QUICK_CUSTOMER_NOTE_LENGTH;
  const noteNearLimit = !noteOverLimit && noteLength >= 3600;
  const canSubmitCreate = canSubmitQuickCustomer(quickCustomerDraft) && !linkingCustomer;
  const linkedCustomerId = linkedCustomer?.id ?? null;
  const linkedNote = linkedCustomer?.note.trim() ?? '';
  const contactPhoneValue = thread
    ? linkedCustomer?.phone?.trim() ||
      thread.peerPhone.trim() ||
      (isMetaKey(thread.peerJid) || isZaloKey(thread.peerJid) ? '' : stripJid(thread.peerJid))
    : isLiveMode && liveActiveChat
      ? liveActiveChat.peerPhone.trim() ||
        (isMetaKey(liveActiveChat.peerJid) || isZaloKey(liveActiveChat.peerJid) ? '' : stripJid(liveActiveChat.peerJid))
      : '';
  const contactEmailValue = linkedCustomer?.email?.trim() ?? '';
  const contactAddressValue = linkedCustomer?.address?.trim() ?? '';

  const contactContextRef = useRef({
    threadId,
    customerId: linkedCustomerId,
    liveKey: liveActiveKey,
    phone: contactPhoneValue,
    email: contactEmailValue,
    address: contactAddressValue,
  });
  contactContextRef.current = {
    threadId,
    customerId: linkedCustomerId,
    liveKey: liveActiveKey,
    phone: contactPhoneValue,
    email: contactEmailValue,
    address: contactAddressValue,
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      opSeqRef.current += 1;
      fillTaskIdRef.current += 1;
      activeFillRef.current = null;
      fieldCopySeqRef.current += 1;
      if (justUsedTimerRef.current) {
        clearTimeout(justUsedTimerRef.current);
        justUsedTimerRef.current = null;
      }
      if (fieldCopyTimerRef.current) {
        clearTimeout(fieldCopyTimerRef.current);
        fieldCopyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    opSeqRef.current += 1;
    setUsedLinesByKey({});
    setJustUsedKey('');
    setInlineActionFailure(null);
    setLiveAnnouncement('');
    setCopiedFieldKey(prev => (prev.startsWith('asset:') ? '' : prev));
    if (justUsedTimerRef.current) {
      clearTimeout(justUsedTimerRef.current);
      justUsedTimerRef.current = null;
    }
  }, [threadId, thread?.waAccountId, accountWaJid, liveActiveKey, globalBot.sessionKey]);

  useEffect(() => {
    fillTaskIdRef.current += 1;
    activeFillRef.current = null;
    setActiveFill(null);
  }, [threadId, thread?.waAccountId, accountWaJid, liveActiveKey, globalBot.sessionKey]);

  useEffect(() => {
    fieldCopySeqRef.current += 1;
    setCopiedFieldKey('');
    if (fieldCopyTimerRef.current) {
      clearTimeout(fieldCopyTimerRef.current);
      fieldCopyTimerRef.current = null;
    }
  }, [threadId, linkedCustomerId, liveActiveKey]);

  useEffect(() => {
    setNoteExpanded(false);
  }, [threadId, linkedCustomerId]);

  useLayoutEffect(() => {
    const el = noteRef.current;
    if (!linkedNote || !el || activeTab !== 'contact' || !openAccordions.settings) {
      if (!linkedNote) setNoteOverflows(false);
      return;
    }
    const measure = () => {
      if (!noteExpanded && el.clientHeight > 0) {
        setNoteOverflows(el.scrollHeight > el.clientHeight + 1);
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [threadId, linkedCustomerId, linkedNote, noteExpanded, activeTab, openAccordions.settings]);

  function toggleAccordion(key: AccordionKey) {
    setOpenAccordions(prev => ({...prev, [key]: !prev[key]}));
  }

  function makeActionGuard(token: SuggestionActionToken) {
    return () =>
      shouldApplySuggestionActionOutcome(token, {
        mounted: mountedRef.current,
        threadId: latestRef.current.threadId,
        displayedSuggestionIds: latestRef.current.displayedSuggestionIds,
        latestOpSeq: opSeqRef.current,
      });
  }

  function beginFillLock(kind: 'suggestion' | 'quickReply', key: string): number | null {
    if (activeFillRef.current !== null) return null;
    const fillTaskId = ++fillTaskIdRef.current;
    const next = {kind, key};
    activeFillRef.current = next;
    setActiveFill(next);
    return fillTaskId;
  }

  function releaseFillLock(fillTaskId: number) {
    if (mountedRef.current && fillTaskIdRef.current === fillTaskId) {
      activeFillRef.current = null;
      setActiveFill(null);
    }
  }

  async function handleCopyField(fieldKey: string, text: string, label: string) {
    const clean = text.trim();
    if (!clean) return;
    if (fieldCopyTimerRef.current) {
      clearTimeout(fieldCopyTimerRef.current);
      fieldCopyTimerRef.current = null;
    }
    const token: ContactCopyToken = {
      threadId: contactContextRef.current.threadId,
      customerId: contactContextRef.current.customerId,
      liveKey: contactContextRef.current.liveKey,
      field: fieldKey,
      value: clean,
      seq: ++fieldCopySeqRef.current,
    };
    const ok = await copyTextToClipboard(clean);
    const currentCtx = contactContextRef.current;
    const currentValue =
      fieldKey === 'phone'
        ? currentCtx.phone
        : fieldKey === 'email'
          ? currentCtx.email
          : fieldKey === 'address'
            ? currentCtx.address
            : clean;
    if (
      !shouldApplyContactCopyOutcome(token, {
        mounted: mountedRef.current,
        threadId: currentCtx.threadId,
        customerId: currentCtx.customerId,
        liveKey: currentCtx.liveKey,
        value: currentValue,
        latestSeq: fieldCopySeqRef.current,
      })
    ) {
      return;
    }
    if (!ok) {
      onNotify({text: '复制失败，请手动选中复制。', kind: 'error'});
      return;
    }
    setCopiedFieldKey(fieldKey);
    fieldCopyTimerRef.current = setTimeout(() => {
      fieldCopyTimerRef.current = null;
      if (mountedRef.current && fieldCopySeqRef.current === token.seq) {
        setCopiedFieldKey('');
      }
    }, 1800);
    onNotify({text: `已复制${label}`, kind: 'success'});
  }

  function scheduleJustUsed(key: string, seq: number) {
    if (justUsedTimerRef.current) {
      clearTimeout(justUsedTimerRef.current);
      justUsedTimerRef.current = null;
    }
    setJustUsedKey(key);
    justUsedTimerRef.current = setTimeout(() => {
      justUsedTimerRef.current = null;
      if (mountedRef.current && opSeqRef.current === seq) {
        setJustUsedKey('');
      }
    }, 320);
  }

  function clearMatchingInlineFailure(recordId: string, optionIndex: number, lineIdx: number | 'all') {
    const groupPrefix = `${optionGroupKey(recordId, optionIndex)}:`;
    const targetKey =
      lineIdx === 'all'
        ? wholeGroupActionKey(recordId, optionIndex)
        : lineUsageKey(recordId, optionIndex, lineIdx);
    setInlineActionFailure(prev => {
      if (!prev) return null;
      if (lineIdx === 'all' && prev.key.startsWith(groupPrefix)) return null;
      if (prev.key === targetKey) return null;
      return prev;
    });
  }

  function resolveAffectedLineIndices(
    record: ChatSuggestionRecord,
    optionIndex: number,
    lineIdx: number | 'all',
  ): number[] {
    const lines = resolveDisplayLines(record.suggestions[optionIndex]);
    if (lineIdx === 'all') {
      return lines.map((_, idx) => idx);
    }
    return lineIdx >= 0 && lineIdx < Math.max(1, lines.length) ? [lineIdx] : [];
  }

  async function handleCopyOption(
    record: ChatSuggestionRecord,
    index: number,
    text: string,
    lineIdx: number | 'all',
  ) {
    if (!threadId || !text.trim()) return;
    const actionKey =
      lineIdx === 'all'
        ? wholeGroupActionKey(record.id, index)
        : lineUsageKey(record.id, index, lineIdx);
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
      setInlineActionFailure({
        key: actionKey,
        action: 'copy',
        message: '复制失败，原稿已保留',
        suggestionId: record.id,
        optionIndex: index,
        lineIdx,
        text,
      });
      onNotify({text: '复制失败，请重试或手动选中复制。', kind: 'error'});
      return;
    }
    const lineIndices = resolveAffectedLineIndices(record, index, lineIdx);
    setUsedLinesByKey(prev =>
      markLinesUsed(prev, {
        suggestionId: record.id,
        optionIndex: index,
        lineIndices,
        action: 'copy',
      }),
    );
    clearMatchingInlineFailure(record.id, index, lineIdx);
    scheduleJustUsed(actionKey, token.opSeq);
    const strategy = record.suggestions[index]?.strategy || '回复建议';
    setLiveAnnouncement(
      `${strategy} · ${lineIdx === 'all' ? '整段' : `第 ${lineIdx + 1} 句`}已复制，尚未发送。`,
    );
    onNotify({
      text: lineIdx === 'all' ? '已复制整段外文' : `已复制第 ${lineIdx + 1} 句`,
      kind: 'success',
    });
    onAdoptSuggestion(record.id, index, isCurrent);
  }

  async function handleFillOption(
    record: ChatSuggestionRecord,
    index: number,
    text: string,
    lineIdx: number | 'all',
  ) {
    if (!canShowFillAction || !thread || activeFillRef.current || !text.trim()) return;
    const peerJid = thread.peerJid.trim();
    const actionKey =
      lineIdx === 'all'
        ? wholeGroupActionKey(record.id, index)
        : lineUsageKey(record.id, index, lineIdx);
    if (!peerJid) {
      setInlineActionFailure({
        key: actionKey,
        action: 'fill',
        message: '填入失败，原稿已保留',
        suggestionId: record.id,
        optionIndex: index,
        lineIdx,
        text,
      });
      onNotify({text: `请确认当前 ${platformLabel} 会话`, kind: 'error'});
      return;
    }
    const fillTaskId = beginFillLock('suggestion', actionKey);
    if (fillTaskId === null) return;
    const token: SuggestionActionToken = {
      threadId: thread.id,
      suggestionId: record.id,
      index,
      opSeq: ++opSeqRef.current,
    };
    const isCurrent = makeActionGuard(token);
    try {
      const result = onFillDesktopComposer
        ? await onFillDesktopComposer({
            threadId: thread.id,
            peerJid,
            text,
            targetLang: record.targetLang,
            isStillCurrent: isCurrent,
          })
        : desktopFillFn
          ? await desktopFillFn({
              peerJid,
              text,
              targetLang: record.targetLang,
            })
          : null;
      if (result === null || !mountedRef.current || fillTaskIdRef.current !== fillTaskId) return;
      const outcome = evaluateFillComposerResult(result);
      if (!isCurrent()) return;
      if (!outcome.ok) {
        setInlineActionFailure({
          key: actionKey,
          action: 'fill',
          message: '填入失败，原稿已保留',
          suggestionId: record.id,
          optionIndex: index,
          lineIdx,
          text,
        });
        onNotify(outcome.toast);
        return;
      }
      const lineIndices = resolveAffectedLineIndices(record, index, lineIdx);
      setUsedLinesByKey(prev =>
        markLinesUsed(prev, {
          suggestionId: record.id,
          optionIndex: index,
          lineIndices,
          action: 'fill',
        }),
      );
      clearMatchingInlineFailure(record.id, index, lineIdx);
      scheduleJustUsed(actionKey, token.opSeq);
      const strategy = record.suggestions[index]?.strategy || '回复建议';
      setLiveAnnouncement(
        `${strategy} · ${lineIdx === 'all' ? '整段' : `第 ${lineIdx + 1} 句`}已填入，尚未发送。`,
      );
      onNotify(
        lineIdx === 'all'
          ? {text: '已将整段填入发送框', kind: 'success'}
          : {text: `已将第 ${lineIdx + 1} 句填入发送框`, kind: 'success'},
      );
      if (outcome.shouldAdopt) {
        onAdoptSuggestion(record.id, index, isCurrent);
      }
    } catch {
      if (!mountedRef.current || fillTaskIdRef.current !== fillTaskId || !isCurrent()) return;
      setInlineActionFailure({
        key: actionKey,
        action: 'fill',
        message: '填入失败，原稿已保留',
        suggestionId: record.id,
        optionIndex: index,
        lineIdx,
        text,
      });
      onNotify({text: '未能填入发送框，请重试或改用复制。', kind: 'error'});
    } finally {
      releaseFillLock(fillTaskId);
    }
  }

  function handleRetryInlineAction(failure: ReplyCardInlineFailure) {
    const record = recentSuggestions.find(item => item.id === failure.suggestionId);
    if (!record) {
      setInlineActionFailure(null);
      return;
    }
    if (failure.action === 'fill') {
      void handleFillOption(record, failure.optionIndex, failure.text, failure.lineIdx);
    } else {
      void handleCopyOption(record, failure.optionIndex, failure.text, failure.lineIdx);
    }
  }

  async function handleFillReply(reply: Pick<ChatQuickReply, 'id' | 'content'>) {
    if (!canFillQuickReplyTarget || activeFillRef.current) return;
    const targetPeerJid = liveFillTarget?.peerJid ?? '';
    if (!targetPeerJid) {
      onNotify({text: `请先选择 ${platformLabel} 会话`, kind: 'error'});
      return;
    }
    const fillTaskId = beginFillLock('quickReply', reply.id);
    if (fillTaskId === null) return;
    try {
      const result = onFillQuickReply
        ? await onFillQuickReply({peerJid: targetPeerJid, text: reply.content})
        : desktopFillFn
          ? await desktopFillFn({peerJid: targetPeerJid, text: reply.content})
          : null;
      if (result === null || !mountedRef.current || fillTaskIdRef.current !== fillTaskId) return;
      const outcome = evaluateFillComposerResult(result);
      onNotify(outcome.toast);
    } catch {
      if (!mountedRef.current || fillTaskIdRef.current !== fillTaskId) return;
      onNotify({text: '未能填入发送框，请改用复制。', kind: 'error'});
    } finally {
      releaseFillLock(fillTaskId);
    }
  }

  function handleAddQuickReplySubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const title = newReplyTitle.trim();
    const content = newReplyContent.trim();
    if (!title || !content) return;
    const next = addQuickReply(chatPrefs.quickReplies, {title, content});
    const saved = onUpdateChatPrefs({quickReplies: next}, {requirePersistence: true});
    if (!saved) {
      const message = '本地存储写入失败，请清理空间后重试。';
      setQuickReplyError(message);
      onNotify({text: message, kind: 'error'});
      return;
    }
    setQuickReplyError('');
    setNewReplyTitle('');
    setNewReplyContent('');
    setAddingReply(false);
    onNotify({text: '已保存快捷话术', kind: 'success'});
  }

  function handleDeleteQuickReply(id: string) {
    const next = removeQuickReply(chatPrefs.quickReplies, id);
    const saved = onUpdateChatPrefs({quickReplies: next}, {requirePersistence: true});
    if (!saved) {
      const message = '本地存储写入失败，未能删除话术，请重试。';
      setQuickReplyError(message);
      onNotify({text: message, kind: 'error'});
      return;
    }
    setQuickReplyError('');
    onNotify({text: '已删除话术', kind: 'info'});
  }

  function handleQuickCreateFormSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (threadId && canSubmitCreate) {
      onSubmitQuickCustomer(threadId);
    }
  }

  const localTime = thread
    ? resolveCustomerLocalTimeForChat(
        {
          isGroup: thread.isGroup,
          peerPhone: thread.peerPhone,
          peerJid: thread.peerJid,
          customerPhone: linkedCustomer?.phone,
        },
        new Date(nowMs),
      )
    : isLiveMode && liveActiveChat
      ? resolveCustomerLocalTimeForChat(
          {
            isGroup: liveActiveChat.isGroup,
            peerPhone: liveActiveChat.peerPhone,
            peerJid: liveActiveChat.peerJid,
          },
          new Date(nowMs),
        )
      : null;
  const linkedLangLabel = linkedCustomer?.language
    ? chatLanguageLabel(linkedCustomer.language) || linkedCustomer.language
    : '';
  const linkedPreference = [linkedCustomer?.currency, linkedLangLabel].filter(Boolean).join(' · ');
  const showNoteToggle = noteOverflows || noteExpanded;
  const rawAccountJid = accountWaJid.trim() || liveSyncStatus?.waJid?.trim() || '';
  const effectiveAccountName =
    isMetaKey(rawAccountJid) || isZaloKey(rawAccountJid)
      ? liveSyncStatus?.accountName?.trim() || accountLabel.trim()
      : liveSyncStatus?.accountName?.trim() || '';
  const effectiveAccountDisplay =
    effectiveAccountName || formatAccountIdentifier(rawAccountJid);
  const translateSummary = formatTranslateSettingsSummary(chatPrefs, showTranslations);
  const translateShortSummary = showTranslations && chatPrefs.sendRealtimeTranslate
    ? '双向译开'
    : showTranslations
      ? '收译开'
      : chatPrefs.sendRealtimeTranslate
        ? '发译开'
        : '翻译已关';
  const translateDurationText = formatTranslateDuration(lastTranslateMs);
  const ordersSummary = linkedCustomer
    ? linkedCustomer.recentOrders.length > 0
      ? `${linkedCustomer.recentOrders.length} 笔`
      : '暂无'
    : '暂无';
  const settingsSummary = linkedNote
    ? `${translateShortSummary} · 有备注`
    : translateShortSummary;
  const settingsSummaryTitle = linkedNote
    ? `${translateSummary} · 有备注`
    : translateSummary;

  const profileName = linkedCustomer?.name
    ? linkedCustomer.name
    : thread
      ? threadDisplayTitle(thread)
      : liveActiveChat
        ? desktopActiveChatDisplayTitle(liveActiveChat)
        : '';

  const profileSubtitle = linkedCustomer?.contact
    ? linkedCustomer.contact
    : thread?.customer?.contact
      ? thread.customer.contact
      : thread && thread.peerName && thread.peerName !== profileName
        ? thread.peerName
        : '';

  const narrowTitle = profileName || '客户信息与 Bot';

  const renderContactAccordions = () => (
    <div className="chat-rp-accordions">
      {/* 1. 近期订单 */}
      <div className="chat-accordion">
        <button
          type="button"
          className="chat-accordion-trigger"
          aria-expanded={openAccordions.orders}
          onClick={() => toggleAccordion('orders')}
        >
          <span className="chat-accordion-title">近期订单</span>
          <span className="chat-accordion-summary">{ordersSummary}</span>
          <span className="chat-accordion-icon" aria-hidden>
            {openAccordions.orders ? <Minus size={14}/> : <LinearPlusIcon size={14}/>}
          </span>
        </button>
        {openAccordions.orders && (
          <div className="chat-accordion-body">
            {linkedCustomer && linkedCustomer.recentOrders.length > 0 ? (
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
            ) : (
              <p className="chat-rp-empty-line">
                {isThreadLinked ? '暂无历史订单' : '关联客户后展示近期订单'}
              </p>
            )}
          </div>
        )}
      </div>

      {/* 2. 翻译与会话设置（合并原翻译设置 + 会话与备注，默认收起 1 行） */}
      <div className="chat-accordion">
        <button
          type="button"
          className="chat-accordion-trigger"
          aria-expanded={openAccordions.settings}
          onClick={() => toggleAccordion('settings')}
        >
          <span className="chat-accordion-title">翻译与会话设置</span>
          <span className="chat-accordion-summary" title={settingsSummaryTitle}>
            {settingsSummary}
          </span>
          <span className="chat-accordion-icon" aria-hidden>
            {openAccordions.settings ? <Minus size={14}/> : <LinearPlusIcon size={14}/>}
          </span>
        </button>
        {openAccordions.settings && (
          <div className="chat-accordion-body chat-rp-pref-list">
            <div className="chat-rp-pref-row">
              <span className="chat-rp-pref-label">接收消息实时翻译</span>
              <button
                type="button"
                role="switch"
                aria-checked={showTranslations}
                aria-label="接收消息实时翻译"
                className={`chat-switch${showTranslations ? ' is-on' : ''}`}
                onClick={onToggleShowTranslations}
              >
                <span className="chat-switch-thumb"/>
              </button>
            </div>

            <div className="chat-rp-pref-row">
              <span className="chat-rp-pref-label">发送消息实时翻译（回车译发）</span>
              <button
                type="button"
                role="switch"
                aria-checked={chatPrefs.sendRealtimeTranslate}
                aria-label="发送消息实时翻译（回车译发）"
                className={`chat-switch${chatPrefs.sendRealtimeTranslate ? ' is-on' : ''}`}
                onClick={() =>
                  onUpdateChatPrefs({sendRealtimeTranslate: !chatPrefs.sendRealtimeTranslate})
                }
              >
                <span className="chat-switch-thumb"/>
              </button>
            </div>

            {reminderSetting && (
              <div
                className="chat-rp-pref-row"
                title={reminderSetting.accountTitle ? `账号：${reminderSetting.accountTitle}` : undefined}
              >
                <span className="chat-rp-pref-label">{reminderSetting.delayLabel}未回复提醒</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={reminderSetting.enabled}
                  aria-label={`${reminderSetting.delayLabel}未回复提醒`}
                  className={`chat-switch${reminderSetting.enabled ? ' is-on' : ''}`}
                  disabled={reminderSetting.busy}
                  onClick={reminderSetting.onToggle}
                >
                  <span className="chat-switch-thumb"/>
                </button>
              </div>
            )}

            <label className="chat-rp-pref-row">
              <span className="chat-rp-pref-label">默认发送语种</span>
              <select
                className="chat-rp-pref-select"
                value={chatPrefs.defaultSendLang}
                onChange={e =>
                  onUpdateChatPrefs({
                    defaultSendLang: e.target.value as ChatDefaultSendLang,
                  })
                }
              >
                <option value="follow">跟随客户语种</option>
                {CHAT_FOREIGN_LANGUAGE_OPTIONS.map(option => (
                  <option key={option.code} value={option.code}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="chat-rp-pref-row">
              <span className="chat-rp-pref-label">翻译语气</span>
              <select
                className="chat-rp-pref-select"
                value={chatPrefs.translateTone}
                onChange={e =>
                  onUpdateChatPrefs({
                    translateTone: e.target.value as ChatTranslateTone,
                  })
                }
              >
                {CHAT_TRANSLATE_TONE_OPTIONS.map(option => (
                  <option key={option.code} value={option.code}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            {translateDurationText && (
              <div className="chat-rp-pref-row is-meta">
                <span className="chat-rp-pref-label">最近翻译耗时</span>
                <span className="chat-rp-pref-latency">{translateDurationText}</span>
              </div>
            )}

            {(linkedNote || effectiveAccountDisplay || thread?.memberName || thread?.detectedLang) && (
              <div className="chat-rp-session-divider">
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

                <dl className="chat-rp-meta-list">
                  {effectiveAccountDisplay && (
                    <div className="chat-rp-meta-row">
                      <dt>账号</dt>
                      <dd
                        className={effectiveAccountName ? 'chat-rp-jid-value' : 'mono chat-rp-jid-value'}
                        title={effectiveAccountDisplay}
                      >
                        {effectiveAccountDisplay}
                      </dd>
                    </div>
                  )}
                  {thread?.memberName && (
                    <div className="chat-rp-meta-row">
                      <dt>业务员</dt>
                      <dd>{thread.memberName}</dd>
                    </div>
                  )}
                  {thread?.detectedLang && (
                    <div className="chat-rp-meta-row">
                      <dt>语种</dt>
                      <dd>{chatLanguageLabel(thread.detectedLang) || thread.detectedLang}</dd>
                    </div>
                  )}
                </dl>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  const renderContactTab = () => {
    if (!thread) {
      if (isLiveMode && liveActiveChat) {
        const peerTitle = desktopActiveChatDisplayTitle(liveActiveChat);
        const peerPhone =
          liveActiveChat.peerPhone.trim() ||
          (isMetaKey(liveActiveChat.peerJid) || isZaloKey(liveActiveChat.peerJid) ? '' : stripJid(liveActiveChat.peerJid));
        const statusText = liveActiveChat.isGroup
          ? '群聊暂不关联客户档案与回复建议。'
          : liveSyncStatus?.accountStatus === 'pending'
            ? '等待管理员启用同步，启用后自动匹配客户档案与回复建议。'
            : liveSyncStatus?.accountStatus === 'disabled'
              ? '当前账号同步已停用，请联系管理员启用。'
              : '该对话尚未入库，同步后将自动匹配客户档案与回复建议。';

        return (
          <>
            <section className="chat-rp-profile" aria-label="当前对话">
              <div className="chat-rp-profile-top">
                <span
                  className={`chat-avatar is-lg is-tone-${avatarToneIndex(peerTitle)}`}
                  aria-hidden
                >
                  {avatarInitials(peerTitle)}
                </span>
                <div className="chat-rp-profile-heading">
                  <div className="chat-rp-profile-name-row">
                    <strong className="chat-rp-customer-name" title={peerTitle}>
                      {peerTitle}
                    </strong>
                    {liveActiveChat.isGroup ? (
                      <span className="chat-tag is-neutral">群聊</span>
                    ) : (
                      <span className="chat-tag is-warn">待同步</span>
                    )}
                  </div>
                  {localTime && (
                    <div className="chat-tz-pill" title={`当地时区：${localTime.timeZone}`}>
                      {localTime.isDaytime ? <Sun size={13} aria-hidden/> : <Moon size={13} aria-hidden/>}
                      <span>{localTime.fullLabel}</span>
                    </div>
                  )}
                </div>
              </div>

              {peerPhone && (
                <div className="chat-rp-contact-rows">
                  <div className="chat-rp-contact-row">
                    <LinearPhoneIcon size={14} className="chat-rp-contact-icon"/>
                    <span className="chat-rp-contact-val mono">{peerPhone}</span>
                    <button
                      type="button"
                      className="icon-btn chat-rp-copy-btn"
                      aria-label="复制号码"
                      onClick={() => void handleCopyField('phone', peerPhone, '号码')}
                    >
                      {copiedFieldKey === 'phone' ? (
                        <Check size={13} aria-hidden/>
                      ) : (
                        <LinearCopyIcon size={13}/>
                      )}
                    </button>
                  </div>
                </div>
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
            </section>
            {renderContactAccordions()}
          </>
        );
      }

      const emptyMessage = isLiveMode
        ? liveSyncStatus?.waState === 'qr'
          ? `请先在左侧扫码登录 ${platformLabel}`
          : liveSyncStatus?.waState === 'login'
            ? `请先在左侧登录 ${platformLabel}`
            : liveSyncStatus?.waState === 'loading' || liveSyncStatus?.waState === 'idle'
              ? `正在打开 ${platformLabel}…`
              : `请在左侧 ${platformLabel} 中选中对话`
        : '请选择会话';

      return (
        <>
          <div className="chat-rp-empty-box">
            <p className="chat-rp-empty-line">{emptyMessage}</p>
          </div>
          {renderContactAccordions()}
        </>
      );
    }

    const displayPhone =
      linkedCustomer?.phone?.trim() ||
      thread.peerPhone.trim() ||
      (isMetaKey(thread.peerJid) || isZaloKey(thread.peerJid) ? '' : stripJid(thread.peerJid));

    if (thread.customerId) {
      const linkedName = linkedCustomer?.name || thread.customer?.name || profileName;
      return (
        <>
          <ChatCrmSection
            key={`${thread.id}:${thread.customerId}`}
            platform={platform}
            thread={thread}
            customerId={thread.customerId}
            customerName={linkedName}
            subtitle={profileSubtitle}
            localTime={localTime}
            linkedCustomer={linkedCustomer}
            displayPhone={displayPhone}
            linkedPreference={linkedPreference}
            contextLoading={contextLoading}
            contextError={contextError}
            copiedFieldKey={copiedFieldKey}
            linkingCustomer={linkingCustomer}
            filingRuntime={filingRuntime}
            onRetryContext={onRetryContext}
            onCopyField={(fieldKey, text, label) => void handleCopyField(fieldKey, text, label)}
            onOpenLinkModal={onOpenLinkModal}
            onUnlinkCustomer={onUnlinkCustomer}
            onNotify={onNotify}
          />
          {renderContactAccordions()}
        </>
      );
    }

    const unlinkedFilingViewModel = deriveChatFilingViewModel({
      thread,
      runtime: filingRuntime,
      candidates,
    });
    const effectiveCandidates =
      unlinkedFilingViewModel.conflictCandidates.length > 0
        ? unlinkedFilingViewModel.conflictCandidates
        : candidates;

    return (
      <>
        <section className="chat-rp-profile" aria-label="客户信息">
          <ChatFilingStatusBar
            viewModel={unlinkedFilingViewModel}
            disabled={linkingCustomer || quickCustomerDraft.submitting}
            onOneClickFile={() =>
              onOneClickFileThread
                ? onOneClickFileThread(thread.id)
                : onOpenQuickCustomer(thread.id, thread.peerPhone)
            }
            onLinkExisting={() => onOpenLinkModal(thread)}
            onResolveConflict={() => onOpenLinkModal(thread)}
          />

          {contextError && (
            <div className="chat-rp-alert" role="alert">
              <span>{contextError}</span>
              <Btn quiet onClick={onRetryContext}>
                重试
              </Btn>
            </div>
          )}

          <div className="chat-rp-profile-top">
            <span
              className={`chat-avatar is-lg is-tone-${avatarToneIndex(profileName)}`}
              aria-hidden
            >
              {avatarInitials(profileName)}
            </span>
            <div className="chat-rp-profile-heading">
              <div className="chat-rp-profile-name-row">
                <strong className="chat-rp-customer-name" title={profileName}>
                  {profileName}
                </strong>
              </div>
              {profileSubtitle && <span className="chat-rp-profile-sub">{profileSubtitle}</span>}
              {localTime && (
                <div className="chat-tz-pill" title={`当地时区：${localTime.timeZone}`}>
                  {localTime.isDaytime ? <Sun size={13} aria-hidden/> : <Moon size={13} aria-hidden/>}
                  <span>{localTime.fullLabel}</span>
                </div>
              )}
            </div>
          </div>

          {contextLoading && !effectiveContext && (
            <div className="chat-rp-muted-state" role="status">
              正在读取客户信息…
            </div>
          )}

          {displayPhone && (
            <div className="chat-rp-contact-rows">
              <div className="chat-rp-contact-row">
                <LinearPhoneIcon size={14} className="chat-rp-contact-icon"/>
                <span className="chat-rp-contact-val mono" title={displayPhone}>
                  {displayPhone}
                </span>
                <button
                  type="button"
                  className="icon-btn chat-rp-copy-btn"
                  aria-label="复制电话"
                  onClick={() => void handleCopyField('phone', displayPhone, '电话')}
                >
                  {copiedFieldKey === 'phone' ? (
                    <Check size={13} aria-hidden/>
                  ) : (
                    <LinearCopyIcon size={13}/>
                  )}
                </button>
              </div>
            </div>
          )}

          <div className="chat-rp-quick-actions is-three" role="group" aria-label="快捷操作">
            <button
              type="button"
              className={`chat-rp-action-tile${quickCustomerDraft.open ? ' is-active' : ''}`}
              disabled={linkingCustomer || unlinkedFilingViewModel.state === 'processing'}
              onClick={() =>
                quickCustomerDraft.open
                  ? onCloseQuickCustomer(thread.id)
                  : onOpenQuickCustomer(thread.id, thread.peerPhone)
              }
            >
              <UserPlus size={15} aria-hidden/>
              <span>手动建档</span>
            </button>
            <button
              type="button"
              className="chat-rp-action-tile"
              disabled={linkingCustomer || unlinkedFilingViewModel.state === 'processing'}
              onClick={() => onOpenLinkModal(thread)}
            >
              <LinkSimple size={15} aria-hidden/>
              <span>关联客户</span>
            </button>
            <button
              type="button"
              className="chat-rp-action-tile"
              disabled={!displayPhone}
              onClick={() => void handleCopyField('phone', displayPhone, '号码')}
            >
              {copiedFieldKey === 'phone' ? (
                <Check size={15} aria-hidden/>
              ) : (
                <LinearCopyIcon size={15}/>
              )}
              <span>复制号码</span>
            </button>
          </div>

          {!isThreadLinked && effectiveCandidates.length > 0 && (
            <div className="chat-rp-candidates">
              <div className="chat-rp-subhead">
                <span>{effectiveCandidates.length > 1 ? '存在身份冲突' : '号码匹配'}</span>
                <span className="chat-rp-subcount">{effectiveCandidates.length} 位</span>
              </div>
              <ul className="chat-rp-candidate-list">
                {effectiveCandidates.map(candidate => (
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

          {!isThreadLinked && quickCustomerDraft.open && (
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
                      onQuickCustomerChange(thread.id, {contact: e.target.value}, thread.peerPhone)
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
                      onQuickCustomerChange(thread.id, {phone: e.target.value}, thread.peerPhone)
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
                      onQuickCustomerChange(thread.id, {currency: e.target.value}, thread.peerPhone)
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
        </section>

        {renderContactAccordions()}
      </>
    );
  };

  const botFilingViewModel = thread
    ? deriveChatFilingViewModel({
        thread,
        runtime: filingRuntime,
        candidates,
      })
    : null;

  const baseChatScopeKey = threadId ? `chat:${threadId}` : 'page:chat';
  const chatDetached = globalBot.isDetached(baseChatScopeKey);
  const currentScopedBotChat = globalBot.resolveChatForScope(
    threadId && !chatDetached ? baseChatScopeKey : null,
  );

  function handleExpandToBots() {
    navigate(buildExpandToBotsUrl(globalBot.activeBot?.id, currentScopedBotChat?.id));
  }

  return (
    <aside className="chat-right-panel" aria-label="客户信息与 Bot">
      <div className="chat-rp-narrow-head">
        {onBackToConvo && (
          <button
            type="button"
            className="icon-btn"
            aria-label={isLiveMode ? '返回实时聊天' : '返回对话'}
            onClick={onBackToConvo}
          >
            <ArrowLeft size={16} aria-hidden/>
          </button>
        )}
        <span className="chat-rp-narrow-title" title={narrowTitle}>
          {narrowTitle}
        </span>
      </div>

      <div className="chat-rp-tabs-bar">
        <div className="chat-rp-segmented" role="tablist" aria-label="右侧面板视图">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'contact'}
            className={`chat-rp-tab${activeTab === 'contact' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('contact')}
          >
            客户信息
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'bot'}
            className={`chat-rp-tab${activeTab === 'bot' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('bot')}
          >
            Bot
          </button>
        </div>

        {globalBot.enabled && (
          <>
            <ModulePendingBadge
              module="chat"
              objectId={threadId ?? undefined}
              compact
              onNotify={onNotify}
            />
            <button
              type="button"
              className="icon-btn chat-rp-expand-btn"
              title="展开到 Bots 工作台承接同一会话"
              aria-label="展开到 Bots 工作台"
              onClick={handleExpandToBots}
            >
              <LinearExpandOutIcon size={14}/>
            </button>
          </>
        )}
      </div>

      {isLiveMode && thread && !thread.isGroup && liveFillTarget?.peerJid === thread.peerJid && (
        <SilentDraft key={thread.id} threadId={thread.id} disabled={!canFillQuickReplyTarget || !!activeFill}
          onLoad={(content, id) => void handleFillReply({id, content})}/>
      )}
      {activeTab === 'contact' ? (
        <div className="chat-rp-scroll">{renderContactTab()}</div>
      ) : (
        <ChatBotTab
          platform={platform}
          platformLabel={platformLabel}
          thread={thread}
          isLiveMode={isLiveMode}
          liveActiveChat={liveActiveChat}
          filingViewModel={botFilingViewModel}
          filingDisabled={linkingCustomer || quickCustomerDraft.submitting}
          onOneClickFile={
            thread
              ? () =>
                  onOneClickFileThread
                    ? onOneClickFileThread(thread.id)
                    : onOpenQuickCustomer(thread.id, thread.peerPhone)
              : undefined
          }
          onLinkExisting={thread ? () => onOpenLinkModal(thread) : undefined}
          onResolveConflict={thread ? () => onOpenLinkModal(thread) : undefined}
          recentSuggestions={recentSuggestions}
          suggestionDraft={suggestionDraft}
          contextLoading={contextLoading}
          hasEffectiveContext={Boolean(effectiveContext)}
          refreshingBinding={refreshingBinding}
          bindingRefreshError={bindingRefreshError}
          canShowFillAction={canShowFillAction}
          canFillQuickReplyTarget={canFillQuickReplyTarget}
          usePrimaryGenerateBtn={usePrimaryGenerateBtn}
          activeFill={activeFill}
          copiedFieldKey={copiedFieldKey}
          usedLinesByKey={usedLinesByKey}
          justUsedKey={justUsedKey}
          inlineActionFailure={inlineActionFailure}
          liveAnnouncement={liveAnnouncement}
          chatPrefs={chatPrefs}
          quickReplyError={quickReplyError}
          addingReply={addingReply}
          newReplyTitle={newReplyTitle}
          newReplyContent={newReplyContent}
          onSetAddingReply={setAddingReply}
          onSetNewReplyTitle={setNewReplyTitle}
          onSetNewReplyContent={setNewReplyContent}
          onClearQuickReplyError={() => setQuickReplyError('')}
          onAddQuickReplySubmit={handleAddQuickReplySubmit}
          onDeleteQuickReply={handleDeleteQuickReply}
          onFillReply={reply => void handleFillReply(reply)}
          onCopyField={(k, t, l) => void handleCopyField(k, t, l)}
          onCopyOption={(r, i, t, li) => void handleCopyOption(r, i, t, li)}
          onFillOption={(r, i, t, li) => void handleFillOption(r, i, t, li)}
          onRetryInlineAction={handleRetryInlineAction}
          onIntentChange={onIntentChange}
          onRevisionQuoteChange={onRevisionQuoteChange}
          onRestoreSuggestionSnapshot={onRestoreSuggestionSnapshot}
          onDismissSuggestionSnapshot={onDismissSuggestionSnapshot}
          onGenerateSuggestions={onGenerateSuggestions}
          onCancelGenerate={onCancelGenerate}
          onRetryBindingRefresh={onRetryBindingRefresh}
        />
      )}
    </aside>
  );
}

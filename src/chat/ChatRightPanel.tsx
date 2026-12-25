import {useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowLeft,
  ArrowSquareIn,
  ArrowUp,
  Check,
  Copy,
  LinkSimple,
  Minus,
  Moon,
  Phone,
  Plus,
  ShieldWarning,
  Stop,
  Sun,
  Trash,
  UserPlus,
  Warning,
  WarningCircle,
} from '@phosphor-icons/react';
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
import {botDesktopClient} from '../shared/bot-desktop-client';
import {
  ProviderAccountBadge,
  ProviderModelPicker,
  loadCopilotModelPreference,
  resolveEffectiveCopilotSelection,
  saveCopilotModelPreference,
  type CopilotModelPreference,
} from '../shared/ProviderModelPicker';
import {usePresentationMode} from '../shared/presentation-mode';
import {Btn, isImeComposing} from '../shared/ui';
import {clearSavedAiDrafts} from './ChatAiReviewModal';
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
  MAX_QUICK_REPLIES,
  MAX_QUICK_REPLY_CONTENT_LENGTH,
  MAX_QUICK_REPLY_TITLE_LENGTH,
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
  MAX_QUICK_CUSTOMER_NAME_CODE_POINTS,
  MAX_QUICK_CUSTOMER_NOTE_LENGTH,
  MAX_SUGGESTION_INTENT_CODE_POINTS,
  QUICK_CUSTOMER_CURRENCY_OPTIONS,
  QUICK_CUSTOMER_LANGUAGE_OPTIONS,
  canSubmitQuickCustomer,
  canTakeoverBlockedSuggestion,
  citationTierPresentation,
  formatBlockedLastSentAt,
  formatOrderDate,
  formatSuggestionMetricsSummary,
  normalizeRecommendedAssets,
  normalizeSuggestionTextList,
  orderStagePresentation,
  orderTargetPath,
  resolveLinkedCustomerForThread,
  resolveOptionForeignText,
  resolveSuggestionBlocked,
  resolveSuggestionLines,
  resolveTakeoverGenerateOptions,
  resolveVisibleSuggestion,
  shouldApplyContactCopyOutcome,
  shouldApplySuggestionActionOutcome,
  suggestionGeneratingLabel,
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
  formatMessageTime,
  stripJid,
  threadDisplayTitle,
  type ChatForeignLanguage,
} from './chat-utils';

const COPILOT_QUICK_INTENTS = [
  '问数量与规格',
  '报交期与付款',
  '发样品测试',
  '礼貌跟进',
] as const;

type InspectorTab = 'contact' | 'copilot';
type AccordionKey = 'orders' | 'quickReplies' | 'settings';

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
  targetLang,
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
  onTargetLangChange,
  onSelectSuggestion,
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
  targetLang: ChatForeignLanguage;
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
  onTargetLangChange: (threadId: string, lang: ChatForeignLanguage) => void;
  onSelectSuggestion: (threadId: string, suggestionId: string) => void;
  onGenerateSuggestions: (
    threadId: string,
    targetLang: ChatForeignLanguage,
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
  const {clientMode} = usePresentationMode();
  const [activeTab, setActiveTab] = useState<InspectorTab>('contact');
  const [openAccordions, setOpenAccordions] = useState<Record<AccordionKey, boolean>>({
    orders: false,
    quickReplies: false,
    settings: false,
  });
  const [copiedKey, setCopiedKey] = useState('');
  const [copiedFieldKey, setCopiedFieldKey] = useState('');
  const [usedLineKeys, setUsedLineKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [activeFill, setActiveFill] = useState<{
    kind: 'suggestion' | 'quickReply';
    key: string;
  } | null>(null);
  const [copilotModelPref, setCopilotModelPref] = useState<CopilotModelPreference | null>(() =>
    loadCopilotModelPreference(),
  );
  const botDesktopState = useSyncExternalStore(
    botDesktopClient.subscribe,
    botDesktopClient.getSnapshot,
  );
  const copilotSelection = useMemo(
    () => resolveEffectiveCopilotSelection(botDesktopState.providerAccounts.providers, copilotModelPref),
    [botDesktopState.providerAccounts.providers, copilotModelPref],
  );
  const copilotSelectionRef = useRef(copilotSelection);
  copilotSelectionRef.current = copilotSelection;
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
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
  const visibleSuggestion = resolveVisibleSuggestion(
    recentSuggestions,
    suggestionDraft.selectedSuggestionId,
  );
  const visibleSuggestionId = visibleSuggestion?.id ?? null;

  const latestRef = useRef({threadId, suggestionId: visibleSuggestionId});
  latestRef.current = {threadId, suggestionId: visibleSuggestionId};

  const desktopFillFn = canFillDesktopComposer ? getDesktopFillComposer() : null;
  const canShowFillAction = Boolean(canFillDesktopComposer && (onFillDesktopComposer || desktopFillFn));
  const canFillQuickReplyTarget = Boolean(
    canShowFillAction && (hasDesktopFillTarget || liveFillTarget),
  );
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
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      if (fieldCopyTimerRef.current) {
        clearTimeout(fieldCopyTimerRef.current);
        fieldCopyTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    opSeqRef.current += 1;
    setCopiedKey('');
    setUsedLineKeys(new Set());
    setCopiedFieldKey(prev => (prev.startsWith('asset:') ? '' : prev));
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, [threadId, visibleSuggestionId, liveActiveKey]);

  useEffect(() => {
    if (
      activeTab === 'copilot' &&
      botDesktopState.bridgePresent &&
      botDesktopState.providerAccountsSupported &&
      botDesktopState.providerAccounts.providers.length === 0
    ) {
      void botDesktopClient.getProviderAccounts();
    }
  }, [
    activeTab,
    botDesktopState.bridgePresent,
    botDesktopState.providerAccountsSupported,
    botDesktopState.providerAccounts.providers.length,
  ]);

  useEffect(() => {
    fillTaskIdRef.current += 1;
    activeFillRef.current = null;
    setActiveFill(null);
  }, [threadId, liveActiveKey]);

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

  useEffect(() => {
    if (clientMode) clearSavedAiDrafts();
  }, [clientMode]);

  useLayoutEffect(() => {
    const el = noteRef.current;
    if (!linkedNote || clientMode || !el || activeTab !== 'contact' || !openAccordions.settings) {
      if (!linkedNote || clientMode) setNoteOverflows(false);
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
  }, [threadId, linkedCustomerId, linkedNote, clientMode, noteExpanded, activeTab, openAccordions.settings]);

  function toggleAccordion(key: AccordionKey) {
    setOpenAccordions(prev => ({...prev, [key]: !prev[key]}));
  }

  function makeActionGuard(token: SuggestionActionToken) {
    return () =>
      shouldApplySuggestionActionOutcome(token, {
        mounted: mountedRef.current,
        threadId: latestRef.current.threadId,
        suggestionId: latestRef.current.suggestionId,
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

  async function handleCopyOption(
    record: ChatSuggestionRecord,
    index: number,
    text: string,
    lineIdx?: number,
  ) {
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
    const key = lineIdx !== undefined ? `${record.id}:${index}:line:${lineIdx}` : `${record.id}:${index}`;
    setCopiedKey(key);
    if (lineIdx !== undefined) {
      setUsedLineKeys(prev => {
        const next = new Set(prev);
        next.add(key);
        return next;
      });
    }
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      if (mountedRef.current && opSeqRef.current === token.opSeq) {
        setCopiedKey('');
      }
    }, 1800);
    onNotify({text: lineIdx !== undefined ? `已复制第 ${lineIdx + 1} 句` : '已复制外语建议', kind: 'success'});
    onAdoptSuggestion(record.id, index, isCurrent);
  }

  async function handleFillOption(
    record: ChatSuggestionRecord,
    index: number,
    text: string,
    lineIdx?: number,
  ) {
    if (!canShowFillAction || !thread || activeFillRef.current) return;
    const peerJid = thread.peerJid.trim();
    if (!peerJid) {
      onNotify({text: `请确认当前 ${platformLabel} 会话`, kind: 'error'});
      return;
    }
    const key = lineIdx !== undefined ? `${record.id}:${index}:line:${lineIdx}` : `${record.id}:${index}`;
    const fillTaskId = beginFillLock('suggestion', key);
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
      if (!outcome.ok) {
        onNotify(outcome.toast);
        return;
      }
      if (!isCurrent()) return;
      if (lineIdx !== undefined) {
        setUsedLineKeys(prev => {
          const next = new Set(prev);
          next.add(key);
          return next;
        });
      }
      onNotify(
        lineIdx !== undefined
          ? {text: `已将第 ${lineIdx + 1} 句填入发送框`, kind: 'success'}
          : outcome.toast,
      );
      if (outcome.shouldAdopt) {
        onAdoptSuggestion(record.id, index, isCurrent);
      }
    } catch {
      if (!mountedRef.current || fillTaskIdRef.current !== fillTaskId || !isCurrent()) return;
      onNotify({text: '未能填入发送框，请改用复制。', kind: 'error'});
    } finally {
      releaseFillLock(fillTaskId);
    }
  }

  async function handleFillReply(reply: ChatQuickReply) {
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

  function triggerCopilotGenerate(
    targetThreadId: string,
    lang: ChatForeignLanguage,
    extra: SuggestionGenerateOptions = {},
  ) {
    const sel = copilotSelectionRef.current;
    onGenerateSuggestions(targetThreadId, lang, {
      provider: sel.provider,
      model: sel.modelCap.id,
      accountId: sel.activeAccount?.id ?? null,
      effort: sel.effort,
      thinkingEnabled: sel.thinkingEnabled,
      ...extra,
    });
  }

  function handleCopilotModelChange(next: CopilotModelPreference) {
    setCopilotModelPref(next);
    saveCopilotModelPreference(next);
  }

  function handleIntentKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (isImeComposing(e)) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      if (canGenerate && threadId) {
        triggerCopilotGenerate(threadId, targetLang);
      }
    }
  }

  function handleQuickIntentPill(pill: string) {
    if (!threadId) return;
    const current = suggestionDraft.intent.trim();
    if (!current) {
      onIntentChange(threadId, pill);
      return;
    }
    if (current.includes(pill)) return;
    onIntentChange(threadId, `${current}，${pill}`);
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
  const settingsSummary = linkedNote && !clientMode
    ? `${translateShortSummary} · 有备注`
    : translateShortSummary;
  const settingsSummaryTitle = linkedNote && !clientMode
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

  const narrowTitle = profileName || '客户与助手';

  const renderQuickRepliesAccordion = () => (
    <div className="chat-rp-accordions chat-rp-copilot-accordions">
      <div className="chat-accordion">
        <button
          type="button"
          className="chat-accordion-trigger"
          aria-expanded={openAccordions.quickReplies}
          onClick={() => toggleAccordion('quickReplies')}
        >
          <span className="chat-accordion-title">快捷话术</span>
          <span className="chat-accordion-summary">{chatPrefs.quickReplies.length} 条</span>
          <span className="chat-accordion-icon" aria-hidden>
            {openAccordions.quickReplies ? <Minus size={14}/> : <Plus size={14}/>}
          </span>
        </button>
        {openAccordions.quickReplies && (
          <div className="chat-accordion-body chat-rp-qr-body">
            {quickReplyError && (
              <div className="chat-rp-alert" role="alert">
                <span>{quickReplyError}</span>
              </div>
            )}
            {chatPrefs.quickReplies.length === 0 ? (
              <p className="chat-rp-empty-line">暂无快捷话术</p>
            ) : (
              <ul className="chat-rp-qr-list">
                {chatPrefs.quickReplies.map(reply => {
                  const copied = copiedFieldKey === `qr:${reply.id}`;
                  const filling =
                    activeFill?.kind === 'quickReply' && activeFill.key === reply.id;
                  return (
                    <li key={reply.id} className="chat-rp-qr-item">
                      <div className="chat-rp-qr-top">
                        <strong className="chat-rp-qr-title" title={reply.title}>
                          {reply.title}
                        </strong>
                        <div className="chat-rp-qr-actions">
                          {canShowFillAction && (
                            <button
                              type="button"
                              className="chat-rp-mini-btn"
                              disabled={Boolean(activeFill) || !canFillQuickReplyTarget}
                              title={
                                !canFillQuickReplyTarget
                                  ? `请先在左侧选择 ${platformLabel} 对话`
                                  : undefined
                              }
                              onClick={() => void handleFillReply(reply)}
                            >
                              {filling ? '填入中…' : '填入'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="chat-rp-mini-btn"
                            onClick={() =>
                              void handleCopyField(`qr:${reply.id}`, reply.content, '话术')
                            }
                          >
                            {copied ? '已复制' : '复制'}
                          </button>
                          <button
                            type="button"
                            className="icon-btn chat-rp-qr-del"
                            aria-label={`删除话术 ${reply.title}`}
                            title="删除"
                            onClick={() => handleDeleteQuickReply(reply.id)}
                          >
                            <Trash size={13} aria-hidden/>
                          </button>
                        </div>
                      </div>
                      <p className="chat-rp-qr-preview">{reply.content}</p>
                    </li>
                  );
                })}
              </ul>
            )}

            {addingReply ? (
              <form className="chat-rp-qr-form" onSubmit={handleAddQuickReplySubmit}>
                <label className="chat-rp-field">
                  <span>标题</span>
                  <input
                    type="text"
                    required
                    maxLength={MAX_QUICK_REPLY_TITLE_LENGTH}
                    value={newReplyTitle}
                    onChange={e => setNewReplyTitle(e.target.value)}
                    placeholder="如：确认付款方式"
                    autoComplete="off"
                  />
                </label>
                <label className="chat-rp-field">
                  <span>内容</span>
                  <textarea
                    rows={2}
                    required
                    maxLength={MAX_QUICK_REPLY_CONTENT_LENGTH}
                    value={newReplyContent}
                    onChange={e => setNewReplyContent(e.target.value)}
                    placeholder="输入常用回复内容…"
                  />
                </label>
                <div className="chat-rp-form-actions">
                  <Btn
                    quiet
                    onClick={() => {
                      setAddingReply(false);
                      setNewReplyTitle('');
                      setNewReplyContent('');
                      setQuickReplyError('');
                    }}
                  >
                    取消
                  </Btn>
                  <Btn
                    type="submit"
                    className="chat-rp-outline-btn"
                    disabled={!newReplyTitle.trim() || !newReplyContent.trim()}
                  >
                    保存话术
                  </Btn>
                </div>
              </form>
            ) : (
              chatPrefs.quickReplies.length < MAX_QUICK_REPLIES && (
                <button
                  type="button"
                  className="chat-rp-add-qr-btn"
                  onClick={() => setAddingReply(true)}
                >
                  <Plus size={13} aria-hidden/>
                  <span>新增话术</span>
                </button>
              )
            )}
          </div>
        )}
      </div>
    </div>
  );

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
            {openAccordions.orders ? <Minus size={14}/> : <Plus size={14}/>}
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
            {openAccordions.settings ? <Minus size={14}/> : <Plus size={14}/>}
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

            {((linkedNote && !clientMode) || effectiveAccountDisplay || thread?.memberName || thread?.detectedLang) && (
              <div className="chat-rp-session-divider">
                {linkedNote && !clientMode && (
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
                    <Phone size={14} className="chat-rp-contact-icon" aria-hidden/>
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
                        <Copy size={13} aria-hidden/>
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
      if (clientMode) {
        return (
          <>
            <section className="chat-rp-profile" aria-label="客户信息">
              <div className="chat-rp-profile-top">
                <span
                  className={`chat-avatar is-lg is-tone-${avatarToneIndex(linkedName)}`}
                  aria-hidden
                >
                  {avatarInitials(linkedName)}
                </span>
                <div className="chat-rp-profile-heading">
                  <div className="chat-rp-profile-name-row">
                    <strong className="chat-rp-customer-name" title={linkedName}>
                      {linkedName}
                    </strong>
                  </div>
                  {localTime && (
                    <div className="chat-tz-pill" title={`当地时区：${localTime.timeZone}`}>
                      {localTime.isDaytime ? <Sun size={13} aria-hidden/> : <Moon size={13} aria-hidden/>}
                      <span>{localTime.fullLabel}</span>
                    </div>
                  )}
                </div>
              </div>
              <p className="chat-rp-empty-line">对外展示模式已开启，客户管理与内部信息已隐藏。</p>
            </section>
            {renderContactAccordions()}
          </>
        );
      }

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
      clientMode,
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
          {!clientMode && (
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
          )}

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
                <Phone size={14} className="chat-rp-contact-icon" aria-hidden/>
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
                    <Copy size={13} aria-hidden/>
                  )}
                </button>
              </div>
            </div>
          )}

          {!clientMode && (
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
                  <Copy size={15} aria-hidden/>
                )}
                <span>复制号码</span>
              </button>
            </div>
          )}

          {clientMode && (
            <p className="chat-rp-empty-line">对外展示模式已开启，客户建档与内部信息已隐藏。</p>
          )}

          {!clientMode && !isThreadLinked && effectiveCandidates.length > 0 && (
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

          {!clientMode && !isThreadLinked && quickCustomerDraft.open && (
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

  const renderCopilotTab = () => {
    if (!thread) {
      const msg =
        isLiveMode && liveActiveChat
          ? liveActiveChat.isGroup
            ? '群聊暂不提供外贸回复建议。'
            : '当前对话尚未入库，同步完成后自动启用外贸回复建议。'
          : '请在左侧选择会话后使用回复建议。';
      return (
        <>
          <div className="chat-pane-state">
            <p>{msg}</p>
          </div>
          {renderQuickRepliesAccordion()}
        </>
      );
    }

    const metadata = visibleSuggestion?.metadata;
    const blockedInfo = resolveSuggestionBlocked(visibleSuggestion);
    const blockedLastSentText = blockedInfo ? formatBlockedLastSentAt(blockedInfo.lastSentAt) : '';
    const canTakeover = canTakeoverBlockedSuggestion(visibleSuggestion, canGenerate);
    const cardId = metadata?.cardId?.trim() ?? '';
    const cardTitle = metadata?.cardTitle?.trim() ?? '';
    const diagnosis = metadata?.diagnosis?.trim() ?? '';
    const hasDiagnosis = Boolean(cardId || cardTitle || diagnosis);
    const citations = (metadata?.citations ?? []).filter(
      item => Boolean(item && (item.label?.trim() || item.detail?.trim())),
    );
    const unverifiedItems = normalizeSuggestionTextList(metadata?.unverifiedItems);
    const postCheckWarnings = normalizeSuggestionTextList(metadata?.postCheckWarnings);
    const recommendedAssets = normalizeRecommendedAssets(metadata?.recommendedAssets);
    const metricsSummary = formatSuggestionMetricsSummary(metadata?.metrics, visibleSuggestion?.provider);
    const generatingLabel = suggestionGeneratingLabel(suggestionDraft.generatingKind);

    return (
      <>
        <section className="chat-rp-section chat-rp-copilot" aria-label="回复建议">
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

        <div className="chat-rp-intent-pills" role="group" aria-label="外贸常用回复意图">
          {COPILOT_QUICK_INTENTS.map(pill => (
            <button
              key={pill}
              type="button"
              className="chat-rp-intent-pill"
              disabled={suggestionDraft.generating}
              onClick={() => handleQuickIntentPill(pill)}
            >
              {pill}
            </button>
          ))}
        </div>

        <div className="chat-rp-suggest-composer">
          <textarea
            className="chat-rp-intent-input"
            rows={2}
            value={suggestionDraft.intent}
            onChange={e => onIntentChange(thread.id, e.target.value)}
            onKeyDown={handleIntentKeyDown}
            placeholder="可选：说交期 12 天，问要多少数量…（Enter 生成，Shift+Enter 换行）"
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

          <div className="chat-rp-copilot-bar">
            <div className="chat-rp-copilot-bar-left">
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
            </div>

            <div className="chat-rp-copilot-bar-right">
              <ProviderModelPicker
                providers={botDesktopState.providerAccounts.providers}
                provider={copilotSelection.provider}
                modelCap={copilotSelection.modelCap}
                effort={copilotSelection.effort}
                thinkingEnabled={copilotSelection.thinkingEnabled}
                disabled={suggestionDraft.generating}
                onChange={handleCopilotModelChange}
              />

              {suggestionDraft.generating ? (
                <button
                  type="button"
                  className="chat-rp-send-btn is-stop"
                  title="取消生成"
                  aria-label="取消生成"
                  onClick={() => onCancelGenerate(thread.id)}
                >
                  <Stop size={12} weight="fill" aria-hidden="true"/>
                </button>
              ) : (
                <button
                  type="button"
                  className="chat-rp-send-btn"
                  disabled={!canGenerate}
                  title={visibleSuggestion ? '重新生成回复方案（Enter）' : '生成回复方案（Enter）'}
                  aria-label={visibleSuggestion ? '重新生成回复方案' : '生成回复方案'}
                  onClick={() => triggerCopilotGenerate(thread.id, targetLang)}
                >
                  <ArrowUp size={14} weight="bold" aria-hidden="true"/>
                </button>
              )}
            </div>
          </div>

          <div className="chat-rp-copilot-footer">
            <div className="chat-rp-copilot-footer-left">
              {suggestionDraft.generating ? (
                <span className="chat-rp-generating-label" role="status">
                  {generatingLabel}
                </span>
              ) : visibleSuggestion && !blockedInfo ? (
                <button
                  type="button"
                  className="chat-rp-deep-link"
                  disabled={!canGenerate}
                  onClick={() => triggerCopilotGenerate(thread.id, targetLang, {deepMode: true})}
                  title="结合全部策略卡与资料库检索重新起草"
                >
                  深度策略重拟
                </button>
              ) : (
                <Link className="chat-rp-deep-link" to="/settings?section=ai-accounts">
                  管理模型账号
                </Link>
              )}
            </div>

            <ProviderAccountBadge
              provider={copilotSelection.provider}
              summary={copilotSelection.summary}
              activeAccount={copilotSelection.activeAccount}
              desktopAvailable={botDesktopState.bridgePresent}
              disabled={suggestionDraft.generating}
              manageHref="/settings?section=ai-accounts"
              onSelectAccount={accountId => {
                void botDesktopClient.selectProviderAccount({
                  provider: copilotSelection.provider,
                  accountId,
                });
              }}
            />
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
              onClick={() =>
                triggerCopilotGenerate(thread.id, targetLang, {
                  deepMode: suggestionDraft.lastDeepMode || undefined,
                  forceTakeover: suggestionDraft.lastForceTakeover || undefined,
                })
              }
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

            {blockedInfo && (
              <div className="chat-rp-blocked-notice" role="alert">
                <div className="chat-rp-blocked-head">
                  <Warning size={14} aria-hidden/>
                  <strong>同事近期已跟进，已暂缓起草</strong>
                </div>
                <p className="chat-rp-blocked-body">
                  {blockedInfo.reason || '检测到同事近期与该客户有沟通记录，请确认后再接手回复。'}
                </p>
                {(blockedInfo.colleagueName || blockedLastSentText) && (
                  <div className="chat-rp-blocked-meta">
                    {blockedInfo.colleagueName && <span>跟进同事：{blockedInfo.colleagueName}</span>}
                    {blockedLastSentText && <span>最近回复：{blockedLastSentText}</span>}
                  </div>
                )}
                <div className="chat-rp-blocked-actions">
                  <Btn
                    primary={usePrimaryGenerateBtn}
                    className={usePrimaryGenerateBtn ? undefined : 'chat-rp-ink-btn'}
                    disabled={!canTakeover}
                    onClick={() =>
                      triggerCopilotGenerate(
                        thread.id,
                        targetLang,
                        resolveTakeoverGenerateOptions(visibleSuggestion),
                      )
                    }
                  >
                    确认接手并起草
                  </Btn>
                </div>
              </div>
            )}

            {hasDiagnosis && (
              <div className="chat-rp-diagnosis">
                <div className="chat-rp-diagnosis-head">
                  <span className="chat-rp-sub-label">策略诊断</span>
                  {cardId && <span className="chat-rp-card-code mono">{cardId}</span>}
                  {cardTitle && (
                    <span className="chat-rp-card-title" title={cardTitle}>
                      {cardTitle}
                    </span>
                  )}
                </div>
                {diagnosis && <p className="chat-rp-diagnosis-text pre-wrap">{diagnosis}</p>}
              </div>
            )}

            {unverifiedItems.length > 0 && (
              <div className="chat-rp-warn-strip" role="note" aria-label="待核实事项">
                <div className="chat-rp-warn-strip-head">
                  <WarningCircle size={14} aria-hidden/>
                  <span className="chat-rp-warn-tag">[待核实]</span>
                  <span>发送前请核实</span>
                </div>
                <ul className="chat-rp-warn-list">
                  {unverifiedItems.map((item, idx) => (
                    <li key={`${visibleSuggestion.id}:unverified:${idx}`}>{item}</li>
                  ))}
                </ul>
              </div>
            )}

            {postCheckWarnings.length > 0 && (
              <div className="chat-rp-postcheck-strip" role="alert" aria-label="发前检查提醒">
                <div className="chat-rp-warn-strip-head">
                  <ShieldWarning size={14} aria-hidden/>
                  <span>发前检查提醒</span>
                </div>
                <ul className="chat-rp-warn-list">
                  {postCheckWarnings.map((warning, idx) => (
                    <li key={`${visibleSuggestion.id}:postcheck:${idx}`}>{warning}</li>
                  ))}
                </ul>
              </div>
            )}

            {visibleSuggestion.suggestions.length > 0 ? (
              <ol className="chat-rp-suggestion-list">
                {visibleSuggestion.suggestions.map((option, index) => {
                  const key = `${visibleSuggestion.id}:${index}`;
                  const isAdopted = visibleSuggestion.adoptedIndex === index;
                  const isCopied = copiedKey === key;
                  const isFilling =
                    activeFill?.kind === 'suggestion' && activeFill.key === key;
                  const lines = resolveSuggestionLines(option);
                  const isMultiLine = lines.length > 1;
                  const fullForeignText = resolveOptionForeignText(option);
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
                                className="chat-rp-option-main-btn"
                                disabled={
                                  Boolean(activeFill) || !canFillQuickReplyTarget || !fullForeignText
                                }
                                onClick={() =>
                                  void handleFillOption(visibleSuggestion, index, fullForeignText)
                                }
                              >
                                <ArrowSquareIn size={13} aria-hidden/>
                                {isFilling ? '填入中…' : isMultiLine ? '填入整段' : '填入输入框'}
                              </Btn>
                              <Btn
                                quiet
                                disabled={!fullForeignText}
                                onClick={() =>
                                  void handleCopyOption(visibleSuggestion, index, fullForeignText)
                                }
                              >
                                {isCopied ? <Check size={13} aria-hidden/> : <Copy size={13} aria-hidden/>}
                                {isCopied ? '已复制' : isMultiLine ? '复制整段' : '复制外文'}
                              </Btn>
                            </>
                          ) : (
                            <Btn
                              className="chat-rp-option-main-btn"
                              disabled={!fullForeignText}
                              onClick={() =>
                                void handleCopyOption(visibleSuggestion, index, fullForeignText)
                              }
                            >
                              {isCopied ? <Check size={13} aria-hidden/> : <Copy size={13} aria-hidden/>}
                              {isCopied ? '已复制' : isMultiLine ? '复制整段' : '复制外文'}
                            </Btn>
                          )}
                        </div>
                      </div>

                      {lines.length > 0 ? (
                        <ol className="chat-rp-suggestion-lines">
                          {lines.map((line, lineIdx) => {
                            const lineKey = `${key}:line:${lineIdx}`;
                            const lineText = line.foreignText.trim();
                            const isLineCopied = copiedKey === lineKey;
                            const isLineFilling =
                              activeFill?.kind === 'suggestion' && activeFill.key === lineKey;
                            const isLineUsed = usedLineKeys.has(lineKey);
                            return (
                              <li key={lineKey} className="chat-rp-suggestion-line">
                                {isMultiLine && lineText && (
                                  <div className="chat-rp-line-head">
                                    <span
                                      className={`chat-rp-line-idx${isLineUsed ? ' is-used' : ''}`}
                                      aria-label={isLineUsed ? `第 ${lineIdx + 1} 句已使用` : `第 ${lineIdx + 1} 句`}
                                    >
                                      {isLineUsed ? <Check size={10} weight="bold" aria-hidden/> : lineIdx + 1}
                                    </span>
                                    <div className="chat-rp-line-actions">
                                      {canShowFillAction && (
                                        <button
                                          type="button"
                                          className="chat-rp-line-btn"
                                          disabled={Boolean(activeFill) || !canFillQuickReplyTarget}
                                          title={`仅将第 ${lineIdx + 1} 句填入发送框`}
                                          onClick={() =>
                                            void handleFillOption(visibleSuggestion, index, lineText, lineIdx)
                                          }
                                        >
                                          <ArrowSquareIn size={12} aria-hidden/>
                                          <span>{isLineFilling ? '填入中…' : '填入'}</span>
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        className="chat-rp-line-btn"
                                        title={`仅复制第 ${lineIdx + 1} 句外文`}
                                        onClick={() =>
                                          void handleCopyOption(visibleSuggestion, index, lineText, lineIdx)
                                        }
                                      >
                                        {isLineCopied ? <Check size={12} aria-hidden/> : <Copy size={12} aria-hidden/>}
                                        <span>{isLineCopied ? '已复制' : '复制'}</span>
                                      </button>
                                    </div>
                                  </div>
                                )}
                                {lineText && (
                                  <div className="chat-rp-suggestion-line-foreign pre-wrap">
                                    {line.foreignText}
                                  </div>
                                )}
                                {line.chineseMeaning.trim() && (
                                  <div className="chat-rp-suggestion-line-zh pre-wrap">
                                    {line.chineseMeaning}
                                  </div>
                                )}
                              </li>
                            );
                          })}
                        </ol>
                      ) : (
                        <>
                          <div className="chat-rp-suggestion-foreign pre-wrap">
                            {option.foreignText}
                          </div>
                          {option.chineseMeaning && (
                            <div className="chat-rp-suggestion-zh pre-wrap">
                              {option.chineseMeaning}
                            </div>
                          )}
                        </>
                      )}
                    </li>
                  );
                })}
              </ol>
            ) : !blockedInfo ? (
              <p className="chat-rp-empty-line">本次未生成可发送方案，请补充意图后重试。</p>
            ) : null}

            {citations.length > 0 && (
              <div className="chat-rp-kb-block" aria-label="本次参考依据">
                <div className="chat-rp-kb-block-head">
                  <span className="chat-rp-sub-label">参考依据</span>
                  <span className="chat-rp-subcount">{citations.length} 条</span>
                </div>
                <ul className="chat-rp-citation-list">
                  {citations.map((citation, idx) => {
                    const tier = citationTierPresentation(citation.tier);
                    return (
                      <li key={`${visibleSuggestion.id}:cit:${idx}`} className="chat-rp-citation-item">
                        <div className="chat-rp-citation-top">
                          <span className={`chat-tag is-${tier.tone}`}>{tier.label}</span>
                          {citation.label.trim() && (
                            <strong className="chat-rp-citation-label">{citation.label}</strong>
                          )}
                        </div>
                        {citation.detail.trim() && (
                          <p
                            className={`chat-rp-citation-detail pre-wrap${
                              citation.tier === 'quote' ? ' is-quote' : ''
                            }`}
                          >
                            {citation.detail}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {recommendedAssets.length > 0 && (
              <div className="chat-rp-kb-block" aria-label="建议附带素材">
                <div className="chat-rp-kb-block-head">
                  <span className="chat-rp-sub-label">建议附带素材</span>
                  <span className="chat-rp-subcount">{recommendedAssets.length} 份</span>
                </div>
                <ul className="chat-rp-asset-list">
                  {recommendedAssets.map((asset, idx) => {
                    const assetKey = asset.id || `${idx}:${asset.filename}`;
                    const copyFieldKey = `asset:${visibleSuggestion.id}:${assetKey}`;
                    const isAssetCopied = copiedFieldKey === copyFieldKey;
                    const filename = asset.filename.trim();
                    const title = asset.title.trim() || filename;
                    return (
                      <li key={assetKey} className="chat-rp-asset-item">
                        <div className="chat-rp-asset-top">
                          <div className="chat-rp-asset-title-row">
                            <span className="chat-tag is-ok">可外发</span>
                            <strong className="chat-rp-asset-title" title={title}>
                              {title}
                            </strong>
                          </div>
                          {filename && (
                            <button
                              type="button"
                              className="chat-rp-mini-btn"
                              onClick={() => void handleCopyField(copyFieldKey, filename, '文件名')}
                            >
                              {isAssetCopied ? '已复制' : '复制文件名'}
                            </button>
                          )}
                        </div>
                        {filename && filename !== title && (
                          <div className="chat-rp-asset-filename mono" title={filename}>
                            {filename}
                          </div>
                        )}
                        {asset.cautionNote?.trim() && (
                          <p className="chat-rp-asset-caution">
                            备注：{asset.cautionNote.trim()}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {metricsSummary && (
              <div className="chat-rp-metrics-footer">{metricsSummary}</div>
            )}
          </div>
        ) : contextLoading && !effectiveContext ? (
          <p className="chat-rp-empty-line" role="status">
            正在读取历史建议…
          </p>
        ) : (
          !suggestionDraft.generating && (
            <p className="chat-rp-empty-line">暂无回复方案</p>
          )
        )}
      </section>
      {renderQuickRepliesAccordion()}
      </>
    );
  };

  return (
    <aside className="chat-right-panel" aria-label="客户信息与 Copilot">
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
            aria-selected={activeTab === 'copilot'}
            className={`chat-rp-tab${activeTab === 'copilot' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('copilot')}
          >
            Copilot
          </button>
        </div>
      </div>

      <div className="chat-rp-scroll">
        {activeTab === 'contact' ? renderContactTab() : renderCopilotTab()}
      </div>
    </aside>
  );
}

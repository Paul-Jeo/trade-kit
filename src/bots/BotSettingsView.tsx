import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowsClockwise,
  Bell,
  BookOpen,
  Brain,
  Briefcase,
  CaretDown,
  CaretLeft,
  CaretRight,
  CaretUp,
  ChatCircleText,
  Check,
  Clock,
  ClockCounterClockwise,
  Desktop,
  DownloadSimple,
  Eye,
  FileText,
  FolderOpen,
  Globe,
  NotePencil,
  Pause,
  Play,
  PlugsConnected,
  Robot,
  Shield,
  ShieldCheck,
  ShieldWarning,
  Sparkle,
  Trash,
  WarningCircle,
  Wrench,
} from '@phosphor-icons/react';
import {
  BOT_CORE_MODULE_KEYS,
  botCoreGrantsExpand,
  isLegacyCoreGrantsRecord,
  normalizeBotCoreGrants,
  validateBotCoreGrants,
  type BotCoreGrantsV2,
  type BotCoreWriteMode,
} from '../bot-grants';
import {
  BOT_DEFAULT_LOCAL_TIME,
  BOT_MAX_APPROVED_ACCOUNTS,
  DEFAULT_BOT_PERMISSION_MODE,
  isValidBotLocalTime,
  type BotAccountTakeoverConfig,
  type BotAttachmentMode,
  type BotAvatarKey,
  type BotDocHistoryEntry,
  type BotDocKind,
  type BotLookAroundEvery,
  type BotLookAroundSetting,
  type BotMeResponse,
  type BotNotificationSettings,
  type BotPolicy,
  type BotPolicyPatch,
  type BotProfile,
  type BotTidyUpSetting,
  type ChatTakeoverDeliveryChannel,
  type ChatTakeoverMode,
  type ChatTakeoverPolicy,
} from '../bot-types';
import {
  BOT_PROVIDER_IDS,
  type BotAutoSendRuntimeStatus,
  type BotEffectiveCapabilities,
  type BotHomeInfo,
  type BotPermissionMode,
  type BotProviderId,
} from '../bot-desktop-bridge';
import {
  DEFAULT_PROVIDER_MODELS,
  PERMISSION_MODE_META,
  PROVIDER_META,
  findProviderModel,
  resolveSwitchedEffort,
} from '../bot-models';
import {useSession} from '../shared/Accounts';
import {
  botDesktopClient,
  resolveBotSurfaceMode,
  type BotDesktopClientState,
} from '../shared/bot-desktop-client';
import {
  BotsRequestError,
  dispatchBotsInvalidate,
  fetchBotTakeoverAccounts,
  generateBotOperationId,
  listBotDocumentHistory,
  patchBotDocument,
  patchBotPolicy,
  saveBotCoreGrants,
  saveBotTakeoverAccount,
  triggerBotTask,
  type BotProfileUpdatePatch,
} from '../shared/bots-client';
import {Modal} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  BOT_CORE_MODULE_META,
  LOOK_AROUND_EVERY_OPTIONS,
  adoptServerBotDocument,
  buildFullAccessUpgrade,
  computeSimpleLineDiff,
  createBotDocDraftsState,
  createBotSettingsDraft,
  describeBotPlatform,
  describeCoreGrantsDelta,
  describeLookAroundEvery,
  describeProviderMcpSupport,
  filterVisibleApprovedAccountIds,
  formatShanghaiDateTime,
  isBotSettingsDraftDirty,
  isFullAccessCoreGrants,
  listNewlyApprovedAccountIds,
  normalizeTakeoverPolicy,
  providerSupportsHostMcp,
  reconcileBotDocDrafts,
  reconcileBotSettingsDraft,
  requiresConsentConfirmation,
  setCoreGrantsAccountIds,
  setCoreGrantsAllowAllAccounts,
  setCoreGrantsAllowAllCompanies,
  setCoreGrantsCompanyIds,
  type BotDocDraftsState,
  type BotSettingsDraftState,
  type NormalizedTakeoverPolicy,
} from './bots-layout';
import {ProviderBrandIcon} from './ProviderAccountsSettings';

export const BOT_AVATAR_OPTIONS: readonly {key: BotAvatarKey; label: string}[] = [
  {key: 'robot', label: '助手'},
  {key: 'sparkle', label: '灵感'},
  {key: 'briefcase', label: '商务'},
  {key: 'chat', label: '沟通'},
  {key: 'file', label: '单证'},
  {key: 'globe', label: '外贸'},
];

export function BotAvatarIcon({avatar, size = 18}: {avatar: BotAvatarKey; size?: number}) {
  if (avatar === 'sparkle') return <Sparkle size={size} aria-hidden="true"/>;
  if (avatar === 'briefcase') return <Briefcase size={size} aria-hidden="true"/>;
  if (avatar === 'chat') return <ChatCircleText size={size} aria-hidden="true"/>;
  if (avatar === 'file') return <FileText size={size} aria-hidden="true"/>;
  if (avatar === 'globe') return <Globe size={size} aria-hidden="true"/>;
  return <Robot size={size} aria-hidden="true"/>;
}

export function PermissionModeIcon({mode, size = 15}: {mode: BotPermissionMode; size?: number}) {
  if (mode === 'full-access') return <ShieldWarning size={size} aria-hidden="true"/>;
  if (mode === 'accept-edits') return <ShieldCheck size={size} aria-hidden="true"/>;
  if (mode === 'plan') return <BookOpen size={size} aria-hidden="true"/>;
  return <Shield size={size} aria-hidden="true"/>;
}

type SettingsSubpageId =
  | null
  | 'agent'
  | 'permissions'
  | 'computer'
  | 'soul'
  | 'memory'
  | 'auto-reply'
  | 'look-around'
  | 'tidy-up'
  | 'notifications'
  | 'connectors'
  | 'tools'
  | 'skills';

const SUBPAGE_TITLES: Readonly<Record<Exclude<SettingsSubpageId, null>, string>> = {
  agent: '智能体与模型',
  permissions: '权限',
  computer: '运行位置',
  soul: '灵魂',
  memory: '记忆',
  'auto-reply': '自动回复',
  'look-around': '定期巡视',
  'tidy-up': '记忆整理',
  notifications: '桌面通知',
  connectors: '连接器',
  tools: '工具',
  skills: '技能',
};

interface DocConflictState {
  kind: BotDocKind;
  serverRevision: number;
  serverBody: string;
  message: string;
}

function normalizeLookAround(raw?: BotLookAroundSetting): BotLookAroundSetting {
  return {
    on: Boolean(raw?.on),
    every: raw?.every ?? '2h',
    weekdaysOnly: raw?.weekdaysOnly ?? true,
    focus: raw?.focus ?? '',
    activeFrom: raw?.activeFrom ?? '09:00',
    activeTo: raw?.activeTo ?? '22:00',
    timeZone: raw?.timeZone ?? 'Asia/Shanghai',
  };
}

function normalizeTidyUp(raw?: BotTidyUpSetting): BotTidyUpSetting {
  return {
    on: Boolean(raw?.on),
    every: raw?.every ?? 'night',
    at: raw?.at || '23:00',
    autoApplyLowRisk: Boolean(raw?.autoApplyLowRisk),
  };
}

function normalizeNotifications(raw?: BotNotificationSettings): BotNotificationSettings {
  return {
    muted: Boolean(raw?.muted),
    onFinish: raw?.onFinish ?? true,
    onNeedYou: raw?.onNeedYou ?? true,
  };
}

function describeFileWriteScope(scope: BotEffectiveCapabilities['fileWriteScope']): string {
  if (scope === 'host') return '本机文件（高权限）';
  if (scope === 'workspace') return '仅当前工作目录';
  return '只读（禁止写入文件）';
}

export interface BotSettingsViewProps {
  bot: BotProfile;
  me: BotMeResponse | null;
  companies?: readonly {id: string; name: string}[];
  desktopState: BotDesktopClientState;
  onUpdateBot: (patch: BotProfileUpdatePatch) => Promise<void>;
  onBotReplaced?: (bot: BotProfile) => void;
  onDeleteBot: () => Promise<void>;
  onPolicySaved: (policy: BotPolicy) => void;
  onReloadMe: () => Promise<void>;
  onExit?: () => void;
  onTidyMemoryNow?: () => Promise<void> | void;
}

export function BotSettingsView({
  bot,
  me,
  companies = [],
  desktopState,
  onUpdateBot,
  onBotReplaced,
  onDeleteBot,
  onPolicySaved,
  onReloadMe,
  onExit,
  onTidyMemoryNow,
}: BotSettingsViewProps) {
  const [page, setPage] = useState<SettingsSubpageId>(null);
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(bot.name);
  const [docDrafts, setDocDrafts] = useState<BotDocDraftsState>(() => createBotDocDraftsState(bot));
  const soulDraft = docDrafts.soulDraft;
  const memoryDraft = docDrafts.memoryDraft;
  const setSoulDraft = (next: string) =>
    setDocDrafts(prev => ({...prev, soulDraft: next}));
  const setMemoryDraft = (next: string) =>
    setDocDrafts(prev => ({...prev, memoryDraft: next}));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [homeSyncNotice, setHomeSyncNotice] = useState('');
  const [savedTip, setSavedTip] = useState('');
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // Document revision conflict & history
  const [docConflict, setDocConflict] = useState<DocConflictState | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyEntries, setHistoryEntries] = useState<BotDocHistoryEntry[]>([]);
  const [expandedHistoryRev, setExpandedHistoryRev] = useState<number | null>(null);
  const [tidyingNow, setTidyingNow] = useState(false);

  // Bot home & effective capabilities (desktop)
  const [botHome, setBotHome] = useState<BotHomeInfo | null>(null);
  const [capabilities, setCapabilities] = useState<BotEffectiveCapabilities | null>(null);

  // Core grants draft (V2 10-module contract with dirty-draft protection)
  const [coreGrantsState, setCoreGrantsState] = useState<BotSettingsDraftState<BotCoreGrantsV2>>(() =>
    createBotSettingsDraft(bot.id, normalizeBotCoreGrants(bot.coreGrants)),
  );
  const coreGrantsDraft = coreGrantsState.draft;
  const setCoreGrantsDraft = (updater: BotCoreGrantsV2 | ((prev: BotCoreGrantsV2) => BotCoreGrantsV2)) =>
    setCoreGrantsState(prev => ({
      ...prev,
      draft: typeof updater === 'function' ? updater(prev.draft) : updater,
    }));
  const [savingGrants, setSavingGrants] = useState(false);

  // 10-minute takeover & browser automation accounts
  const [takeoverAccounts, setTakeoverAccounts] = useState<BotAccountTakeoverConfig[]>([]);
  const [takeoverLoading, setTakeoverLoading] = useState(false);
  const [savingTakeoverId, setSavingTakeoverId] = useState<string | null>(null);
  const [takeoverDrafts, setTakeoverDrafts] = useState<
    Record<string, {mode: ChatTakeoverMode; policy: NormalizedTakeoverPolicy}>
  >({});
  const [autoSendStatus, setAutoSendStatus] = useState<BotAutoSendRuntimeStatus | null>(null);
  const [togglingAutoSend, setTogglingAutoSend] = useState(false);
  const [generatingSilentKey, setGeneratingSilentKey] = useState<string | null>(null);

  // Look Around, Tidy Up & Notifications drafts (with dirty-draft protection)
  const [lookAroundState, setLookAroundState] = useState<BotSettingsDraftState<BotLookAroundSetting>>(() =>
    createBotSettingsDraft(bot.id, normalizeLookAround(bot.lookAround)),
  );
  const lookAroundDraft = lookAroundState.draft;
  const setLookAroundDraft = (updater: BotLookAroundSetting | ((prev: BotLookAroundSetting) => BotLookAroundSetting)) =>
    setLookAroundState(prev => ({
      ...prev,
      draft: typeof updater === 'function' ? updater(prev.draft) : updater,
    }));
  const [lookAroundStatus, setLookAroundStatus] = useState('');
  const [tidyUpState, setTidyUpState] = useState<BotSettingsDraftState<BotTidyUpSetting>>(() =>
    createBotSettingsDraft(bot.id, normalizeTidyUp(bot.tidyUp)),
  );
  const tidyUpDraft = tidyUpState.draft;
  const setTidyUpDraft = (updater: BotTidyUpSetting | ((prev: BotTidyUpSetting) => BotTidyUpSetting)) =>
    setTidyUpState(prev => ({
      ...prev,
      draft: typeof updater === 'function' ? updater(prev.draft) : updater,
    }));
  const [notifState, setNotifState] = useState<BotSettingsDraftState<BotNotificationSettings>>(() =>
    createBotSettingsDraft(bot.id, normalizeNotifications(bot.notifications)),
  );
  const notifDraft = notifState.draft;
  const setNotifDraft = (updater: BotNotificationSettings | ((prev: BotNotificationSettings) => BotNotificationSettings)) =>
    setNotifState(prev => ({
      ...prev,
      draft: typeof updater === 'function' ? updater(prev.draft) : updater,
    }));

  // CRM connectors subpage state
  const ownAccountIds = useMemo(
    () => new Set((me?.ownAccounts ?? []).map(acc => acc.id)),
    [me?.ownAccounts],
  );
  const visibleApprovedIds = useMemo(
    () => (me ? filterVisibleApprovedAccountIds(me.policy.approvedAccounts, me.ownAccounts) : []),
    [me],
  );
  const [crmEnabled, setCrmEnabled] = useState(Boolean(me?.policy.enabled));
  const [crmLocalTime, setCrmLocalTime] = useState(me?.policy.localTime || BOT_DEFAULT_LOCAL_TIME);
  const [selectedAccountIds, setSelectedAccountIds] = useState<string[]>(visibleApprovedIds);
  const [attachmentMode, setAttachmentMode] = useState<BotAttachmentMode>(me?.policy.attachmentMode ?? 'off');
  const [consentOpen, setConsentOpen] = useState(false);

  const session = useSession();
  const isStandalone = Boolean(session?.standalone);
  const isAdmin = session?.user?.role === 'admin';
  const surfaceMode = resolveBotSurfaceMode(desktopState);
  const desktopReady = surfaceMode === 'desktop_ready';
  const enabledHostMcps = useMemo(
    () => desktopState.mcpServers.servers.filter(s => s.enabled),
    [desktopState.mcpServers.servers],
  );

  const providerSummaries = desktopState.providerAccounts.providers;
  const activeAgent: BotProviderId = bot.agent || 'codex';
  const activeProviderSummary = useMemo(
    () => providerSummaries.find(p => p.id === activeAgent) ?? null,
    [providerSummaries, activeAgent],
  );
  const activeProviderAccount = useMemo(() => {
    if (!activeProviderSummary) return null;
    return (
      activeProviderSummary.accounts.find(a => a.active) ??
      activeProviderSummary.accounts.find(a => a.id === activeProviderSummary.activeAccountId) ??
      activeProviderSummary.accounts.find(a => a.loggedIn) ??
      null
    );
  }, [activeProviderSummary]);
  const mcpSupport = useMemo(
    () => describeProviderMcpSupport(activeAgent, activeProviderAccount?.kind ?? null),
    [activeAgent, activeProviderAccount?.kind],
  );
  const mcpSupportedForProvider = providerSupportsHostMcp(activeAgent, activeProviderAccount?.kind ?? null);
  const activeModelCap = useMemo(
    () => findProviderModel(activeAgent, bot.model, activeProviderSummary?.models),
    [activeAgent, bot.model, activeProviderSummary?.models],
  );
  const activePermissionMode: BotPermissionMode = bot.permissionMode ?? DEFAULT_BOT_PERMISSION_MODE;
  const activePermissionMeta =
    PERMISSION_MODE_META.find(p => p.value === activePermissionMode) ?? PERMISSION_MODE_META[0];
  const savedCoreGrants = useMemo(() => normalizeBotCoreGrants(bot.coreGrants), [bot.coreGrants]);
  const legacyGrantsRecord = useMemo(() => isLegacyCoreGrantsRecord(bot.coreGrants), [bot.coreGrants]);
  const alreadyFullAccess = useMemo(
    () => isFullAccessCoreGrants(savedCoreGrants, activePermissionMode),
    [savedCoreGrants, activePermissionMode],
  );
  const coreGrantsDelta = useMemo(
    () => describeCoreGrantsDelta(bot.coreGrants, coreGrantsDraft),
    [bot.coreGrants, coreGrantsDraft],
  );
  const enabledCoreModuleCount = useMemo(
    () => BOT_CORE_MODULE_KEYS.filter(key => savedCoreGrants.modules[key]).length,
    [savedCoreGrants],
  );
  const deviceBoundForExpansion =
    isStandalone ||
    (desktopState.bridgePresent && (!desktopState.schedulerSupported || desktopState.scheduler.serverBound));
  const enabledSkillIds = bot.enabledSkillIds ?? [];
  const browserAutomationEnabled = bot.capabilities.browserAutomation !== false;
  const allowChatBrowserReply = useMemo(
    () =>
      browserAutomationEnabled &&
      takeoverAccounts.some(
        acc =>
          acc.takeoverMode === 'auto_guarded' &&
          (acc.takeoverPolicy?.deliveryChannel ?? 'browser_native') === 'browser_native' &&
          (!acc.takeoverBotId || acc.takeoverBotId === bot.id),
      ),
    [browserAutomationEnabled, takeoverAccounts, bot.id],
  );
  const builtinSkills = useMemo(
    () => desktopState.skills.skills.filter(s => s.source === 'builtin'),
    [desktopState.skills.skills],
  );
  const hostSkills = useMemo(
    () => desktopState.skills.skills.filter(s => s.source === 'host'),
    [desktopState.skills.skills],
  );

  const flashTip = useCallback((tip: string) => {
    setSavedTip(tip);
    setTimeout(() => setSavedTip(prev => (prev === tip ? '' : prev)), 2200);
  }, []);

  useEffect(() => {
    setPage(null);
    setAvatarPickerOpen(false);
    setEditingName(false);
    setNameDraft(bot.name);
    setDocDrafts(createBotDocDraftsState(bot));
    setDocConflict(null);
    setHistoryOpen(false);
    setHistoryEntries([]);
    setExpandedHistoryRev(null);
    setCoreGrantsState(createBotSettingsDraft(bot.id, normalizeBotCoreGrants(bot.coreGrants)));
    setLookAroundState(createBotSettingsDraft(bot.id, normalizeLookAround(bot.lookAround)));
    setLookAroundStatus('');
    setTidyUpState(createBotSettingsDraft(bot.id, normalizeTidyUp(bot.tidyUp)));
    setNotifState(createBotSettingsDraft(bot.id, normalizeNotifications(bot.notifications)));
    setTakeoverDrafts({});
    setGeneratingSilentKey(null);
    setError('');
    setHomeSyncNotice('');
    setSavedTip('');
    setDeleteConfirmOpen(false);
  }, [bot.id]);

  useEffect(() => {
    if (!editingName) setNameDraft(bot.name);
  }, [bot.name, editingName]);

  useEffect(() => {
    setDocDrafts(prev => reconcileBotDocDrafts(prev, bot));
  }, [bot.id, bot.soul, bot.memory, bot.docRevision]);

  useEffect(() => {
    setCoreGrantsState(prev => reconcileBotSettingsDraft(prev, bot.id, normalizeBotCoreGrants(bot.coreGrants)));
  }, [bot.id, bot.scopeVersion, bot.coreGrants]);

  useEffect(() => {
    setLookAroundState(prev => reconcileBotSettingsDraft(prev, bot.id, normalizeLookAround(bot.lookAround)));
  }, [bot.id, bot.lookAround]);

  useEffect(() => {
    setTidyUpState(prev => reconcileBotSettingsDraft(prev, bot.id, normalizeTidyUp(bot.tidyUp)));
  }, [bot.id, bot.tidyUp]);

  useEffect(() => {
    setNotifState(prev => reconcileBotSettingsDraft(prev, bot.id, normalizeNotifications(bot.notifications)));
  }, [bot.id, bot.notifications]);

  useEffect(() => {
    if (!me) return;
    setCrmEnabled(me.policy.enabled);
    setCrmLocalTime(me.policy.localTime || BOT_DEFAULT_LOCAL_TIME);
    setSelectedAccountIds(visibleApprovedIds);
    setAttachmentMode(me.policy.attachmentMode);
  }, [me?.policy.version, visibleApprovedIds.join(',')]);

  // Sync & hydrate desktop Bot home mirror whenever visiting workspace/soul/memory (protects local drift)
  useEffect(() => {
    if (!desktopState.bridgePresent) return;
    if (page !== 'computer' && page !== 'soul' && page !== 'memory') return;
    let cancelled = false;
    void botDesktopClient
      .syncBotHome({
        botId: bot.id,
        soul: bot.soul,
        memory: bot.memory,
        docRevision: bot.docRevision ?? 1,
        workspacePath: bot.workspacePath,
      })
      .then(info => {
        if (cancelled) return;
        if (info) {
          setBotHome(info);
          setHomeSyncNotice('');
        } else {
          void botDesktopClient.getBotHome({botId: bot.id, workspacePath: bot.workspacePath}).then(fallback => {
            if (!cancelled) setBotHome(fallback);
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [desktopState.bridgePresent, page, bot.id, bot.soul, bot.memory, bot.workspacePath, bot.docRevision]);

  // Load live effective capabilities summary on workspace or permissions subpage
  useEffect(() => {
    if (!desktopState.bridgePresent) return;
    if (page !== 'computer' && page !== 'permissions') return;
    let cancelled = false;
    void botDesktopClient
      .getBotCapabilities({
        provider: activeAgent,
        permissionMode: activePermissionMode,
        enabledMcpIds: bot.enabledMcpIds,
        enabledSkillIds: bot.enabledSkillIds,
        useCoreMcp: Boolean(bot.coreGrants?.enabled),
        workspacePath: bot.workspacePath,
        browserAutomation: browserAutomationEnabled,
        allowChatBrowserReply,
        coreGrants: bot.coreGrants,
      })
      .then(cap => {
        if (!cancelled) setCapabilities(cap);
      });
    return () => {
      cancelled = true;
    };
  }, [
    desktopState.bridgePresent,
    page,
    activeAgent,
    activePermissionMode,
    bot.enabledMcpIds,
    bot.enabledSkillIds,
    bot.coreGrants,
    bot.workspacePath,
    browserAutomationEnabled,
    allowChatBrowserReply,
  ]);

  // Load skills list when opening skills subpage
  useEffect(() => {
    if (page === 'skills' && desktopState.bridgePresent) {
      void botDesktopClient.listBotSkills();
    }
  }, [page, desktopState.bridgePresent]);

  // Load takeover accounts & desktop auto-send runtime status
  useEffect(() => {
    if (page !== 'auto-reply' && page !== 'connectors' && page !== 'permissions' && page !== 'computer' && page !== null) return;
    let cancelled = false;
    if (page === 'auto-reply') setTakeoverLoading(true);
    void fetchBotTakeoverAccounts()
      .then(res => {
        if (cancelled) return;
        setTakeoverAccounts(res.accounts ?? []);
      })
      .catch(() => {
        if (!cancelled && page === 'auto-reply') setTakeoverAccounts([]);
      })
      .finally(() => {
        if (!cancelled && page === 'auto-reply') setTakeoverLoading(false);
      });
    if (page === 'auto-reply' && desktopState.bridgePresent) {
      void botDesktopClient.getAutoSendStatus().then(st => {
        if (!cancelled) setAutoSendStatus(st);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [page, bot.id, desktopState.bridgePresent]);

  // Load memory revision history when expanded
  const loadDocHistory = useCallback(
    async (kind: BotDocKind) => {
      setHistoryLoading(true);
      try {
        const res = await listBotDocumentHistory(bot.id, kind);
        setHistoryEntries(res.entries ?? []);
      } catch (err) {
        setError(readableError(err instanceof Error ? err.message : '', '暂时无法读取历史版本，请重试。'));
      } finally {
        setHistoryLoading(false);
      }
    },
    [bot.id],
  );

  useEffect(() => {
    if (page === 'memory' && historyOpen) {
      void loadDocHistory('memory');
    }
  }, [page, historyOpen, loadDocHistory]);

  const goBack = useCallback(() => {
    if (page !== null) {
      setPage(null);
      setError('');
      setDocConflict(null);
      return;
    }
    onExit?.();
  }, [page, onExit]);

  // Escape navigates up one level inside Bot settings
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      if (editingName) return;
      if (avatarPickerOpen) {
        event.preventDefault();
        setAvatarPickerOpen(false);
        return;
      }
      if (page !== null) {
        event.preventDefault();
        event.stopPropagation();
        setPage(null);
        setError('');
        setDocConflict(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [page, editingName, avatarPickerOpen]);

  const runUpdate = async (patch: BotProfileUpdatePatch, tip = '已保存'): Promise<boolean> => {
    setSaving(true);
    setError('');
    setSavedTip('');
    try {
      await onUpdateBot(patch);
      flashTip(tip);
      return true;
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '保存失败，请重试。'));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSaveDocument = async (
    kind: BotDocKind,
    body: string,
    options?: {overrideRevision?: number; reason?: string; tip?: string},
  ) => {
    setSaving(true);
    setError('');
    setHomeSyncNotice('');
    setSavedTip('');
    const expectedDocRevision = options?.overrideRevision ?? Math.max(bot.docRevision ?? 1, docDrafts.baseRevision);
    const opId = generateBotOperationId(`doc-${kind}`);
    try {
      const res = await patchBotDocument(bot.id, {
        expectedDocRevision,
        opId,
        kind,
        body,
        ...(options?.reason ? {reason: options.reason} : {}),
      });
      setDocConflict(null);
      onBotReplaced?.(res.bot);
      setDocDrafts(prev => adoptServerBotDocument(prev, kind, res.bot[kind], res.docRevision));
      if (desktopState.bridgePresent) {
        const synced = await botDesktopClient.syncBotHome({
          botId: res.bot.id,
          soul: res.bot.soul,
          memory: res.bot.memory,
          docRevision: res.docRevision,
          workspacePath: res.bot.workspacePath,
        });
        if (synced) {
          setBotHome(synced);
        } else {
          setHomeSyncNotice('云端已保存成功，但本机副本目录未能同步，可稍后打开工作目录重试。');
        }
      }
      if (kind === 'memory' && historyOpen) {
        void loadDocHistory('memory');
      }
      flashTip(options?.tip ?? (kind === 'soul' ? '灵魂已保存' : '记忆已保存'));
    } catch (err) {
      if (err instanceof BotsRequestError && err.status === 409) {
        const latestRev = err.docRevision ?? err.revision ?? expectedDocRevision + 1;
        const latestBody = err.currentBody ?? (kind === 'soul' ? bot.soul : bot.memory);
        setDocConflict({
          kind,
          serverRevision: latestRev,
          serverBody: latestBody,
          message: '这份内容刚刚在别处或后台整理时更新过。你的草稿已完整保留，可对比后决定是否覆盖保存。',
        });
      } else {
        setError(readableError(err instanceof Error ? err.message : '', '保存文档失败，请重试。'));
      }
    } finally {
      setSaving(false);
    }
  };

  const handleImportLocalDoc = async (kind: BotDocKind) => {
    setError('');
    const res = await botDesktopClient.importBotHomeDocument({botId: bot.id, kind});
    if (!res.ok || typeof res.body !== 'string') {
      setError(res.error || '未能读取本机文件，请重试。');
      return;
    }
    if (kind === 'soul') setSoulDraft(res.body);
    else setMemoryDraft(res.body);
    flashTip('已导入本机内容到编辑区，核对后点击保存即可同步');
  };

  const persistCoreGrants = async (
    nextGrants: BotCoreGrantsV2,
    options?: {alsoSetFullAccessMode?: boolean; tip?: string},
  ) => {
    const validated = validateBotCoreGrants(nextGrants);
    if (!validated.ok) {
      setError(validated.error);
      return;
    }
    const expanding = botCoreGrantsExpand(bot.coreGrants, validated.value);
    if (expanding && !isStandalone) {
      if (!desktopState.bridgePresent) {
        setError('启用或扩大中台数据授权需在电脑桌面端完成设备绑定后保存。');
        return;
      }
      if (desktopState.schedulerSupported && !desktopState.scheduler.serverBound) {
        setError('当前电脑尚未绑定设备，请先在「工作区与运行位置」绑定当前电脑后再保存授权。');
        return;
      }
    }
    setSavingGrants(true);
    setError('');
    setSavedTip('');
    const expectedScopeVersion = bot.scopeVersion ?? 1;
    try {
      let savedBot: BotProfile;
      if (desktopState.bridgePresent) {
        const res = await botDesktopClient.saveGrantsWithDevice({
          botId: bot.id,
          expectedScopeVersion,
          coreGrants: validated.value,
        });
        if (!res.ok || !res.bot) {
          setError(res.error || '保存中台授权失败，请核对本机设备绑定后重试。');
          return;
        }
        dispatchBotsInvalidate('bots-core-grants');
        savedBot = res.bot as BotProfile;
      } else {
        const res = await saveBotCoreGrants(bot.id, {
          expectedScopeVersion,
          coreGrants: validated.value,
        });
        savedBot = res.bot;
      }
      onBotReplaced?.(savedBot);
      const savedNormalized = normalizeBotCoreGrants(savedBot.coreGrants);
      setCoreGrantsState(createBotSettingsDraft(savedBot.id, savedNormalized));
      if (options?.alsoSetFullAccessMode && savedBot.permissionMode !== 'full-access') {
        await onUpdateBot({permissionMode: 'full-access'});
      }
      flashTip(options?.tip ?? '中台数据授权已保存');
    } catch (err) {
      if (err instanceof BotsRequestError && err.status === 403) {
        setError('启用或扩大中台数据授权需在电脑桌面端完成设备确认。');
      } else if (err instanceof BotsRequestError && err.status === 409) {
        setError('授权配置刚刚有更新，你的草稿已保留，请核对后重试。');
      } else {
        setError(readableError(err instanceof Error ? err.message : '', '保存中台授权失败，请刷新后重试。'));
      }
    } finally {
      setSavingGrants(false);
    }
  };

  const handleSaveCoreGrants = async () => {
    await persistCoreGrants(coreGrantsDraft);
  };

  const handleEnableAllPermissions = async () => {
    const upgrade = buildFullAccessUpgrade();
    setCoreGrantsDraft(upgrade.coreGrants);
    await persistCoreGrants(upgrade.coreGrants, {
      alsoSetFullAccessMode: true,
      tip: '已一键全开所有权限（完全访问 + 10 模块直接编辑 + 浏览器自动化）',
    });
    if (bot.capabilities.browserAutomation === false) {
      await runUpdate({capabilities: {...bot.capabilities, browserAutomation: true}}, '已开启全权限与浏览器自动化');
    }
  };

  const getAccountDraft = (acc: BotAccountTakeoverConfig) =>
    takeoverDrafts[acc.accountId] ?? {
      mode: acc.takeoverMode,
      policy: normalizeTakeoverPolicy(acc.takeoverPolicy),
    };

  const updateAccountDraft = (
    acc: BotAccountTakeoverConfig,
    updater: (prev: {mode: ChatTakeoverMode; policy: NormalizedTakeoverPolicy}) => {
      mode: ChatTakeoverMode;
      policy: NormalizedTakeoverPolicy;
    },
  ) => {
    setTakeoverDrafts(prev => {
      const current = prev[acc.accountId] ?? {
        mode: acc.takeoverMode,
        policy: normalizeTakeoverPolicy(acc.takeoverPolicy),
      };
      return {...prev, [acc.accountId]: updater(current)};
    });
  };

  const isAccountDraftDirty = (acc: BotAccountTakeoverConfig): boolean => {
    const draft = takeoverDrafts[acc.accountId];
    if (!draft) return false;
    const basePolicy = normalizeTakeoverPolicy(acc.takeoverPolicy);
    return (
      draft.mode !== acc.takeoverMode ||
      JSON.stringify(draft.policy) !== JSON.stringify(basePolicy)
    );
  };

  const handleSaveTakeover = async (acc: BotAccountTakeoverConfig) => {
    const draft = getAccountDraft(acc);
    const normalized = normalizeTakeoverPolicy(draft.policy);
    if (!isValidBotLocalTime(normalized.activeFrom) || !isValidBotLocalTime(normalized.activeTo)) {
      setError('请填写有效的生效时间段（例如 00:00 至 00:00）。');
      return;
    }
    if (normalized.silentActivation.enabled && !isValidBotLocalTime(normalized.silentActivation.dailyTime)) {
      setError('请填写有效的沉默客户每日生成时间（例如 10:00）。');
      return;
    }
    setSavingTakeoverId(acc.accountId);
    setError('');
    try {
      const nextMode = draft.mode;
      const takeoverPolicy: ChatTakeoverPolicy = {
        ...normalized,
        deliveryChannel: nextMode === 'draft_only' ? 'draft_only' : normalized.deliveryChannel,
      };
      const takeoverBotId = nextMode === 'off' ? null : bot.id;
      if (desktopState.bridgePresent) {
        const res = await botDesktopClient.saveTakeoverWithDevice({
          accountId: acc.accountId,
          expectedVersion: acc.takeoverVersion,
          takeoverMode: nextMode,
          takeoverBotId,
          takeoverPolicy,
        });
        if (!res.ok || !res.account) {
          setError(res.error || '保存浏览器自动化规则失败，你的草稿已保留，请重试。');
          return;
        }
        const savedAccount = res.account as BotAccountTakeoverConfig;
        dispatchBotsInvalidate('bots-takeover');
        setTakeoverAccounts(prev =>
          prev.map(item => (item.accountId === savedAccount.accountId ? savedAccount : item)),
        );
        setTakeoverDrafts(prev => {
          if (!prev[savedAccount.accountId]) return prev;
          const next = {...prev};
          delete next[savedAccount.accountId];
          return next;
        });
        flashTip('浏览器自动化规则已保存');
      } else {
        const res = await saveBotTakeoverAccount(acc.accountId, {
          expectedVersion: acc.takeoverVersion,
          takeoverMode: nextMode,
          takeoverBotId,
          takeoverPolicy,
        });
        setTakeoverAccounts(prev =>
          prev.map(item => (item.accountId === res.account.accountId ? res.account : item)),
        );
        setTakeoverDrafts(prev => {
          if (!prev[res.account.accountId]) return prev;
          const next = {...prev};
          delete next[res.account.accountId];
          return next;
        });
        flashTip('浏览器自动化规则已保存');
      }
    } catch (err) {
      if (err instanceof BotsRequestError && err.status === 403) {
        setError('开启或调整浏览器自动化接管需在电脑桌面端完成设备确认，草稿已保留。');
      } else {
        setError(readableError(err instanceof Error ? err.message : '', '保存浏览器自动化规则失败，草稿已保留，请重试。'));
      }
    } finally {
      setSavingTakeoverId(null);
    }
  };

  const handleToggleAutoSendPaused = async (paused: boolean) => {
    if (togglingAutoSend) return;
    setTogglingAutoSend(true);
    setError('');
    try {
      const next = await botDesktopClient.setAutoSendPaused(paused);
      setAutoSendStatus(next);
      if (next.lastError && !next.available) {
        setError(next.lastError);
      } else {
        flashTip(paused ? '已暂停桌面自动发送' : '已恢复桌面自动发送');
      }
    } finally {
      setTogglingAutoSend(false);
    }
  };

  const handleTriggerSilentActivateNow = async (accountId?: string) => {
    const key = accountId || 'all';
    if (generatingSilentKey) return;
    if (bot.paused) {
      setError(`「${bot.name}」当前已暂停，请先启用后再生成激活草稿。`);
      return;
    }
    setGeneratingSilentKey(key);
    setError('');
    try {
      const res = await triggerBotTask({
        operationId: generateBotOperationId('silent'),
        botId: bot.id,
        kind: 'silent_activate',
        ...(accountId ? {sourceId: accountId} : {}),
        force: true,
      });
      flashTip(
        res.deduplicated
          ? '已有沉默客户激活任务在队列中'
          : '已启动批量生成沉默客户激活草稿，完成后会进入「需要你」',
      );
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '未能启动沉默客户激活草稿生成，请稍后重试。'));
    } finally {
      setGeneratingSilentKey(null);
    }
  };

  const handleTriggerLookAroundNow = async () => {
    setError('');
    setLookAroundStatus('正在发起巡视…');
    try {
      const res = await triggerBotTask({
        operationId: generateBotOperationId('look'),
        botId: bot.id,
        kind: 'look_around',
        force: true,
      });
      setLookAroundStatus(
        res.deduplicated ? '已有巡视任务在进行中' : '已触发巡视，结果将写入「需要你」或主聊天',
      );
      flashTip('已发起巡视');
    } catch (err) {
      setLookAroundStatus('');
      setError(readableError(err instanceof Error ? err.message : '', '未能触发巡视，请稍后重试。'));
    }
  };

  const handleRunTidyNow = async () => {
    if (tidyingNow || bot.paused) return;
    setTidyingNow(true);
    setError('');
    try {
      if (onTidyMemoryNow) {
        await onTidyMemoryNow();
      } else if (desktopState.bridgePresent) {
        const res = await botDesktopClient.runBotTidyUpNow({botId: bot.id});
        if (!res.ok) {
          setError(res.error || '整理记忆未能完成，请稍后重试。');
          return;
        }
        flashTip(res.changed ? '已完成记忆整理' : res.summary || '近期对话无新增记忆变化');
      } else {
        await triggerBotTask({
          operationId: generateBotOperationId('tidy'),
          botId: bot.id,
          kind: 'tidy_up',
          force: true,
        });
        flashTip('已加入后台记忆整理队列');
      }
      if (historyOpen) void loadDocHistory('memory');
      await onReloadMe();
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '整理记忆未能完成，请重试。'));
    } finally {
      setTidyingNow(false);
    }
  };

  const commitInlineName = () => {
    setEditingName(false);
    const trimmed = nameDraft.trim();
    if (!trimmed) {
      setNameDraft(bot.name);
      return;
    }
    if (trimmed !== bot.name) {
      void runUpdate({name: trimmed});
    }
  };

  const handleSelectProviderAndModel = (nextAgent: BotProviderId, nextModelId: string) => {
    const summary = providerSummaries.find(p => p.id === nextAgent);
    const targetCap = findProviderModel(nextAgent, nextModelId, summary?.models);
    const switchedEffort = resolveSwitchedEffort(bot.effort ?? bot.reasoningEffort, targetCap);
    const nextThinking =
      targetCap.thinkingMode === 'boolean'
        ? (bot.thinkingEnabled ?? targetCap.defaultThinkingEnabled ?? true)
        : undefined;
    void runUpdate({
      agent: nextAgent,
      model: targetCap.id,
      effort: switchedEffort,
      ...(nextThinking !== undefined ? {thinkingEnabled: nextThinking} : {}),
    });
  };

  const handleToggleMcp = (mcpId: string, checked: boolean) => {
    const set = new Set(bot.enabledMcpIds);
    if (checked) set.add(mcpId);
    else set.delete(mcpId);
    void runUpdate({enabledMcpIds: [...set]});
  };

  const handleToggleSkill = (skillId: string, checked: boolean) => {
    const set = new Set(enabledSkillIds);
    if (checked) set.add(skillId);
    else set.delete(skillId);
    void runUpdate({enabledSkillIds: [...set]}, checked ? '已启用技能' : '已停用技能');
  };

  // CRM connectors save
  const hasStaleSelected = useMemo(
    () =>
      Boolean(me) &&
      desktopReady &&
      me!.ownAccounts.some(acc => acc.status === 'active' && acc.approvalStale && selectedAccountIds.includes(acc.id)),
    [me, desktopReady, selectedAccountIds],
  );

  const crmNeedsConsent = useMemo(() => {
    if (!me) return false;
    return (
      requiresConsentConfirmation(me.policy, {
        enabled: crmEnabled,
        accountIds: selectedAccountIds,
        attachmentMode,
      }) || hasStaleSelected
    );
  }, [me, crmEnabled, selectedAccountIds, attachmentMode, hasStaleSelected]);

  const newlyApprovedAccounts = useMemo(() => {
    if (!me) return [];
    const ids = listNewlyApprovedAccountIds(me.policy, selectedAccountIds);
    return me.ownAccounts.filter(a => ids.includes(a.id));
  }, [me, selectedAccountIds]);

  const executeCrmPolicySave = async (desktopConfirmed: boolean) => {
    if (!me) return;
    if (!isValidBotLocalTime(crmLocalTime)) {
      setError('请填写有效的时间（例如 12:00）。');
      return;
    }
    setSaving(true);
    setError('');
    setSavedTip('');
    try {
      const visibleSelected = selectedAccountIds.filter(id => ownAccountIds.has(id));
      const accountMap = new Map(me.ownAccounts.map(a => [a.id, a]));
      const prevEpoch = new Map(me.policy.approvedAccounts.map(a => [a.accountId, a.aclEpoch]));
      const patch: BotPolicyPatch = {
        kind: 'crm_daily',
        expectedVersion: me.policy.version,
        enabled: crmEnabled,
        localTime: crmLocalTime,
        attachmentMode,
        approvedAccounts: visibleSelected.map(accountId => ({
          accountId,
          aclEpoch: desktopConfirmed
            ? (accountMap.get(accountId)?.aclEpoch ?? prevEpoch.get(accountId) ?? 1)
            : (prevEpoch.get(accountId) ?? accountMap.get(accountId)?.aclEpoch ?? 1),
        })),
        ...(desktopConfirmed ? {desktopConfirmed: true} : {}),
      };
      const timeChanged = crmLocalTime !== me.policy.localTime;
      if (!isStandalone && timeChanged && !desktopReady) {
        setError('修改每日执行时间需在电脑桌面端完成确认。');
        return;
      }
      if (desktopConfirmed || (!isStandalone && timeChanged && desktopReady)) {
        const res = await botDesktopClient.savePolicyWithDevice(patch as unknown as Record<string, unknown>);
        if (!res.ok) {
          setError(res.error || '未能保存授权设置，请重试。');
          return;
        }
        dispatchBotsInvalidate('bot-crm-policy');
        await onReloadMe();
      } else {
        const saved = await patchBotPolicy(patch);
        onPolicySaved(saved);
      }
      setConsentOpen(false);
      flashTip('连接器授权已保存');
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '保存授权失败，请重试。'));
    } finally {
      setSaving(false);
    }
  };

  // Top Orca-aligned Breadcrumb Header
  const breadcrumb = (
    <nav className="bots-settings-crumb" aria-label="Bot 设置路径">
      <button
        type="button"
        className="bots-crumb-back"
        aria-label={page ? '返回设置' : '返回主页'}
        title={page ? '返回设置 (Esc)' : '返回主页'}
        onClick={goBack}
      >
        <CaretLeft size={14} aria-hidden="true"/>
        <span>返回</span>
      </button>
      <div className="bots-crumb-trail">
        <button
          type="button"
          className="bots-crumb-link"
          onClick={() => (onExit ? onExit() : setPage(null))}
        >
          {bot.name}
        </button>
        <span className="bots-crumb-sep" aria-hidden="true">/</span>
        {page ? (
          <>
            <button
              type="button"
              className="bots-crumb-link"
              onClick={() => {
                setPage(null);
                setError('');
                setDocConflict(null);
              }}
            >
              设置
            </button>
            <span className="bots-crumb-sep" aria-hidden="true">/</span>
            <span className="bots-crumb-current" aria-current="page">
              {SUBPAGE_TITLES[page]}
            </span>
          </>
        ) : (
          <span className="bots-crumb-current" aria-current="page">
            设置
          </span>
        )}
      </div>
    </nav>
  );

  // Reusable effective capabilities summary block
  const renderCapabilitiesSummary = () => {
    const coreActive = capabilities?.coreMcpActive ?? savedCoreGrants.enabled;
    const browserActive =
      capabilities?.browserToolsActive ?? enabledSkillIds.includes('vela-builtin-vela-browser');
    const writeMode = capabilities?.writeMode ?? savedCoreGrants.writeMode;
    const unavailableReasons = [
      ...(capabilities?.unavailableReasons ?? []),
      ...(!isAdmin && savedCoreGrants.enabled && (savedCoreGrants.modules.companies || savedCoreGrants.modules.templates || savedCoreGrants.modules.settings)
        ? ['当前账号为普通成员，公司资料、单据模板与系统设置模块仅支持只读查询，写操作需管理员权限。']
        : []),
      ...(!deviceBoundForExpansion
        ? [desktopState.bridgePresent
            ? '当前电脑尚未绑定设备，扩大中台授权或定时调度前请先完成设备绑定。'
            : '当前为网页模式，本机命令、外部 MCP 与扩大设备授权需在电脑桌面端使用。']
        : []),
      ...(mcpSupport.unavailableReason ? [mcpSupport.unavailableReason] : []),
    ];
    const dedupedReasons = [...new Set(unavailableReasons)];
    const warnings = capabilities?.warnings ?? [];

    return (
      <>
        <div className="bots-settings-section-title">实时生效能力</div>
        <div className="bot-inset-group">
          <div className="bot-inset-row is-compact">
            <span className="bot-row-desc">沙箱级别</span>
            <strong className="bot-row-title">{capabilities?.sandboxLabel || activePermissionMeta.label}</strong>
          </div>
          <div className="bot-inset-row is-compact">
            <span className="bot-row-desc">本机命令（Shell）</span>
            <span className={`st-status-pill ${capabilities?.shellAllowed ?? (activePermissionMode === 'full-access' && desktopState.bridgePresent) ? 'is-warn' : 'is-ok'}`}>
              {capabilities
                ? (capabilities.shellAllowed ? '允许' : '受限/禁止')
                : activePermissionMode === 'full-access' && desktopState.bridgePresent
                  ? '允许'
                  : '受限'}
            </span>
          </div>
          <div className="bot-inset-row is-compact">
            <span className="bot-row-desc">文件写范围</span>
            <span className="bot-row-title">
              {capabilities
                ? describeFileWriteScope(capabilities.fileWriteScope)
                : activePermissionMode === 'full-access'
                  ? '本机文件（高权限）'
                  : activePermissionMode === 'accept-edits'
                    ? '仅当前工作目录'
                    : '只读'}
            </span>
          </div>
          <div className="bot-inset-row is-compact">
            <span className="bot-row-desc">vela-core 中台</span>
            <span className={`st-status-pill ${coreActive ? 'is-ok' : 'is-muted'}`}>
              {coreActive
                ? `${enabledCoreModuleCount}/${BOT_CORE_MODULE_KEYS.length} 模块 · ${writeMode === 'direct' ? '直接编辑' : '提案审批'}（${mcpSupport.coreMcpLabel}）`
                : '未启用'}
            </span>
          </div>
          <div className="bot-inset-row is-compact">
            <span className="bot-row-desc">浏览器自动化</span>
            <span className={`st-status-pill ${browserAutomationEnabled && browserActive ? 'is-ok' : 'is-muted'}`}>
              {!browserAutomationEnabled
                ? '未启用'
                : browserActive
                  ? '已启用（Vela 内置浏览器可用）'
                  : '已开启（等待桌面端就绪）'}
            </span>
          </div>
          <div className="bot-inset-row is-compact">
            <span className="bot-row-desc">浏览器聊天发信</span>
            <span
              className={`st-status-pill ${
                allowChatBrowserReply ? (browserActive ? 'is-ok' : 'is-warn') : 'is-muted'
              }`}
            >
              {allowChatBrowserReply
                ? (browserActive ? '已启用（观察窗 + 风控护栏）' : '已配置（需桌面端在线）')
                : '未开启（仅草稿或已关闭）'}
            </span>
          </div>
          <div className="bot-inset-row is-compact">
            <span className="bot-row-desc">外部 MCP / 技能</span>
            <span className="bot-row-title bot-tabular">
              {(capabilities?.externalMcpNames.length ?? (mcpSupportedForProvider ? bot.enabledMcpIds.length : 0))} 个 MCP ·{' '}
              {(capabilities?.skillNames.length ?? enabledSkillIds.length)} 项技能
            </span>
          </div>
        </div>
        {dedupedReasons.map((reason, idx) => (
          <p key={`reason-${idx}`} className="bot-inline-alert" role="status">
            <WarningCircle size={14} aria-hidden="true"/>
            <span>{reason}</span>
          </p>
        ))}
        {warnings.map((w, idx) => (
          <p key={idx} className="bot-inline-alert is-warn" role="status">
            <WarningCircle size={14} aria-hidden="true"/>
            <span>{w}</span>
          </p>
        ))}
      </>
    );
  };

  // Subpage rendering
  const renderSubpage = () => {
    switch (page) {
      case 'agent': {
        const providerModels =
          activeProviderSummary?.models?.length
            ? activeProviderSummary.models
            : DEFAULT_PROVIDER_MODELS[activeAgent];
        return (
          <div className="bots-settings-subbody">
            <div className="bot-inset-group">
              <div className="bots-sub-block">
                <div className="bots-sub-block-title">智能体提供商</div>
                <p className="bots-sub-help">应用于聊天与自动化。现有主聊天将在下一条消息生效。</p>
                <div className="bots-provider-choice-grid" role="radiogroup" aria-label="选择提供商">
                  {BOT_PROVIDER_IDS.map(pid => {
                    const selected = activeAgent === pid;
                    const summary = providerSummaries.find(p => p.id === pid);
                    const models = summary?.models?.length ? summary.models : DEFAULT_PROVIDER_MODELS[pid];
                    const defaultModel = summary?.defaultModelId || models[0]?.id || '';
                    return (
                      <button
                        key={pid}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={`bots-provider-choice${selected ? ' is-active' : ''}`}
                        onClick={() => handleSelectProviderAndModel(pid, selected ? activeModelCap.id : defaultModel)}
                      >
                        <ProviderBrandIcon provider={pid} size={15}/>
                        <span>{PROVIDER_META[pid].name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="bots-sub-block">
                <div className="bots-sub-block-title">模型</div>
                <div className="bots-model-radio-list" role="radiogroup" aria-label="选择模型">
                  {providerModels.map(m => {
                    const selected = activeModelCap.id === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={`bots-radio-row${selected ? ' is-active' : ''}`}
                        onClick={() => handleSelectProviderAndModel(activeAgent, m.id)}
                      >
                        <div className="bots-radio-copy">
                          <strong>{m.label}</strong>
                        </div>
                        <span className="bots-radio-check">
                          {selected && <Check size={14} aria-hidden="true"/>}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        );
      }

      case 'permissions':
        return (
          <div className="bots-settings-subbody">
            <div className="bot-inset-group" role="radiogroup" aria-label="权限模式">
              {PERMISSION_MODE_META.map(item => {
                const selected = activePermissionMode === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`bots-radio-row bots-perm-card${selected ? ' is-active' : ''}${item.value === 'full-access' ? ' is-warn' : ''}`}
                    onClick={() => void runUpdate({permissionMode: item.value}, '权限已更新')}
                  >
                    <span className="bots-perm-icon">
                      <PermissionModeIcon mode={item.value} size={16}/>
                    </span>
                    <div className="bots-radio-copy">
                      <strong>{item.label}</strong>
                      <span>{item.description}</span>
                    </div>
                    <span className="bots-radio-check">
                      {selected && <Check size={14} aria-hidden="true"/>}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="bots-sub-help">应用于新建会话与现有主聊天，也可在底部输入框左侧随时切换。</p>
            {renderCapabilitiesSummary()}
          </div>
        );

      case 'computer': {
        const displayWorkDir = botHome?.workDir || bot.workspacePath || '默认家目录（<home>/work）';
        return (
          <div className="bots-settings-subbody">
            <div className="bot-inset-group">
              <div className="bot-inset-row">
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true"><Desktop size={16}/></span>
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">
                      {desktopState.bridgePresent ? '本机桌面' : '网页只读'}
                    </strong>
                    <span className="bot-row-desc">
                      {desktopState.bridgePresent
                        ? (desktopState.scheduler.serverBound
                          ? `已绑定设备 ${desktopState.status.deviceFingerprintShort || ''}`
                          : '本机桌面运行中，尚未绑定定时调度设备')
                        : '当前通过浏览器访问，Bot 仅可查看记录，对话与定时任务需在本机桌面端执行。'}
                    </span>
                  </div>
                </div>
                <span className={`st-status-pill ${desktopReady ? 'is-ok' : 'is-muted'}`}>
                  {desktopReady ? '在线' : desktopState.bridgePresent ? '待检查' : '只读'}
                </span>
              </div>

              <div className="bot-inset-row is-stacked">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">当前工作目录</strong>
                  <code className="bot-mono bots-workspace-path">{displayWorkDir}</code>
                  {botHome?.homeDir && (
                    <span className="bot-row-desc">家目录副本：{botHome.homeDir}</span>
                  )}
                </div>
                {desktopState.bridgePresent && (
                  <div className="bots-workspace-actions">
                    <button
                      type="button"
                      className="btn"
                      onClick={async () => {
                        const res = await botDesktopClient.openBotWorkspace({
                          botId: bot.id,
                          workspacePath: bot.workspacePath,
                        });
                        if (!res.ok && res.error) setError(res.error);
                      }}
                    >
                      <FolderOpen size={14} aria-hidden="true"/>
                      <span>打开文件夹</span>
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={saving}
                      onClick={async () => {
                        const picked = await botDesktopClient.pickBotWorkspace();
                        if (!picked.ok) {
                          if (picked.error) setError(picked.error);
                          return;
                        }
                        if (picked.path) {
                          await runUpdate({workspacePath: picked.path}, '工作目录已更新');
                        }
                      }}
                    >
                      <span>选择工作目录</span>
                    </button>
                    {bot.workspacePath && (
                      <button
                        type="button"
                        className="btn quiet"
                        disabled={saving}
                        onClick={() => void runUpdate({workspacePath: null}, '已恢复默认工作目录')}
                      >
                        恢复默认
                      </button>
                    )}
                  </div>
                )}
              </div>

              {desktopState.bridgePresent && desktopState.schedulerSupported && !desktopState.scheduler.serverBound && (
                <div className="bot-inset-row">
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">绑定当前电脑</strong>
                    <span className="bot-row-desc">绑定后可自动执行每日 CRM 整理与后台巡视计划</span>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={async () => {
                      const res = await botDesktopClient.bindServerDevice();
                      if (res.ok) {
                        flashTip('已绑定当前电脑');
                        await onReloadMe();
                      } else if (res.error) {
                        setError(res.error);
                      }
                    }}
                  >
                    立即绑定
                  </button>
                </div>
              )}
            </div>

            {renderCapabilitiesSummary()}
          </div>
        );
      }

      case 'soul':
        return (
          <div className="bots-settings-subbody">
            <div className="bots-doc-meta-bar">
              <p className="bots-sub-help">编辑 SOUL.md：定义 {bot.name} 的角色定位、表达风格与工作原则。</p>
              <span className="bot-meta-chip bot-tabular">版本 v{bot.docRevision ?? 1}</span>
            </div>

            {botHome?.localDrift.soul && (
              <div className="bots-drift-banner" role="status">
                <span>检测到本机 SOUL.md 副本已被外部编辑器修改，尚未导入云端。</span>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleImportLocalDoc('soul')}
                >
                  <DownloadSimple size={13} aria-hidden="true"/>
                  <span>从本机文件导入</span>
                </button>
              </div>
            )}

            {docConflict && docConflict.kind === 'soul' && (
              <div className="bots-conflict-box" role="alert">
                <div className="bots-conflict-head">
                  <WarningCircle size={15} className="bot-icon-warn" aria-hidden="true"/>
                  <strong>版本冲突（服务端已更新至 v{docConflict.serverRevision}）</strong>
                </div>
                <p>{docConflict.message}</p>
                <details className="bots-conflict-details">
                  <summary>查看服务端最新版本内容</summary>
                  <pre className="bots-conflict-pre">{docConflict.serverBody || '（空）'}</pre>
                </details>
                <div className="bots-conflict-actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const adopted = adoptServerBotDocument(docDrafts, 'soul', docConflict.serverBody, docConflict.serverRevision);
                      setDocDrafts(adopted);
                      onBotReplaced?.({...bot, soul: docConflict.serverBody, docRevision: docConflict.serverRevision});
                      setDocConflict(null);
                    }}
                  >
                    采用服务端版本
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={saving}
                    onClick={() =>
                      void handleSaveDocument('soul', soulDraft, {
                        overrideRevision: docConflict.serverRevision,
                        reason: '手动解决冲突并覆盖',
                      })
                    }
                  >
                    用我的草稿覆盖保存
                  </button>
                </div>
              </div>
            )}

            {homeSyncNotice && (
              <p className="bot-inline-alert" role="status">
                <WarningCircle size={14} aria-hidden="true"/>
                <span>{homeSyncNotice}</span>
              </p>
            )}
            <textarea
              className="bots-long-editor"
              rows={13}
              value={soulDraft}
              disabled={saving}
              onChange={e => setSoulDraft(e.target.value)}
              placeholder="例如：你是我的外贸业务助理，负责润色英文报价邮件、核对产品规格与跟进客户…"
            />
            <div className="bots-sub-actions">
              <button
                type="button"
                className="btn primary"
                disabled={saving || soulDraft === docDrafts.soulBase}
                onClick={() => void handleSaveDocument('soul', soulDraft)}
              >
                {saving ? '保存中…' : '保存 SOUL.md'}
              </button>
            </div>
          </div>
        );

      case 'memory':
        return (
          <div className="bots-settings-subbody">
            <div className="bots-doc-meta-bar">
              <p className="bots-sub-help">编辑 MEMORY.md：长期保存客户偏好、常用条款、交期与业务常识。</p>
              <span className="bot-meta-chip bot-tabular">版本 v{bot.docRevision ?? 1}</span>
            </div>

            {botHome?.localDrift.memory && (
              <div className="bots-drift-banner" role="status">
                <span>检测到本机 MEMORY.md 副本已被外部编辑器修改，尚未导入云端。</span>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleImportLocalDoc('memory')}
                >
                  <DownloadSimple size={13} aria-hidden="true"/>
                  <span>从本机文件导入</span>
                </button>
              </div>
            )}

            {docConflict && docConflict.kind === 'memory' && (
              <div className="bots-conflict-box" role="alert">
                <div className="bots-conflict-head">
                  <WarningCircle size={15} className="bot-icon-warn" aria-hidden="true"/>
                  <strong>版本冲突（服务端已更新至 v{docConflict.serverRevision}）</strong>
                </div>
                <p>{docConflict.message}</p>
                <details className="bots-conflict-details">
                  <summary>查看服务端最新版本内容</summary>
                  <pre className="bots-conflict-pre">{docConflict.serverBody || '（空）'}</pre>
                </details>
                <div className="bots-conflict-actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const adopted = adoptServerBotDocument(docDrafts, 'memory', docConflict.serverBody, docConflict.serverRevision);
                      setDocDrafts(adopted);
                      onBotReplaced?.({...bot, memory: docConflict.serverBody, docRevision: docConflict.serverRevision});
                      setDocConflict(null);
                    }}
                  >
                    采用服务端版本
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={saving}
                    onClick={() =>
                      void handleSaveDocument('memory', memoryDraft, {
                        overrideRevision: docConflict.serverRevision,
                        reason: '手动解决冲突并覆盖',
                      })
                    }
                  >
                    用我的草稿覆盖保存
                  </button>
                </div>
              </div>
            )}

            {homeSyncNotice && (
              <p className="bot-inline-alert" role="status">
                <WarningCircle size={14} aria-hidden="true"/>
                <span>{homeSyncNotice}</span>
              </p>
            )}
            <textarea
              className="bots-long-editor"
              rows={11}
              value={memoryDraft}
              disabled={saving}
              onChange={e => setMemoryDraft(e.target.value)}
              placeholder="例如：默认贸易术语 FOB Qingdao、常规交期 15 天、主要币种 USD…"
            />
            <div className="bots-sub-actions">
              <button
                type="button"
                className="btn"
                disabled={bot.paused || saving || tidyingNow}
                onClick={() => void handleRunTidyNow()}
              >
                <Brain size={14} aria-hidden="true"/>
                <span>{tidyingNow ? '整理中…' : '立即整理记忆'}</span>
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={saving || memoryDraft === docDrafts.memoryBase}
                onClick={() => void handleSaveDocument('memory', memoryDraft)}
              >
                {saving ? '保存中…' : '保存 MEMORY.md'}
              </button>
            </div>

            {/* Collapsible History & Restore */}
            <div className="bots-history-section">
              <button
                type="button"
                className="bots-history-toggle"
                aria-expanded={historyOpen}
                onClick={() => setHistoryOpen(prev => !prev)}
              >
                <span className="bots-history-toggle-lead">
                  <ClockCounterClockwise size={14} aria-hidden="true"/>
                  <span>历史版本与恢复</span>
                </span>
                {historyOpen ? <CaretUp size={13} aria-hidden="true"/> : <CaretDown size={13} aria-hidden="true"/>}
              </button>

              {historyOpen && (
                <div className="bots-history-body">
                  <div className="bots-history-bar">
                    <span className="bot-row-desc">保留最近 20 个旧版本，恢复会生成新版本不会覆盖历史。</span>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="刷新历史版本"
                      disabled={historyLoading}
                      onClick={() => void loadDocHistory('memory')}
                    >
                      <ArrowsClockwise size={13} aria-hidden="true"/>
                    </button>
                  </div>

                  {historyLoading ? (
                    <p className="bots-sub-help">正在读取历史版本…</p>
                  ) : historyEntries.length === 0 ? (
                    <p className="bots-sub-help">暂无历史快照，每次保存或自动整理前会自动留存旧版。</p>
                  ) : (
                    <div className="bots-history-list">
                      {historyEntries.map(entry => {
                        const expanded = expandedHistoryRev === entry.revision;
                        const diffLines = expanded ? computeSimpleLineDiff(entry.body, memoryDraft) : [];
                        return (
                          <div key={`${entry.revision}-${entry.opId}`} className="bots-history-item">
                            <div className="bots-history-row">
                              <button
                                type="button"
                                className="bots-history-expand"
                                aria-expanded={expanded}
                                onClick={() =>
                                  setExpandedHistoryRev(prev => (prev === entry.revision ? null : entry.revision))
                                }
                              >
                                <strong className="bot-tabular">v{entry.revision}</strong>
                                <span className="bots-history-reason">{entry.reason || '手动编辑'}</span>
                                <span className="bots-history-time bot-tabular">
                                  {formatShanghaiDateTime(entry.changedAt)}
                                </span>
                              </button>
                              <button
                                type="button"
                                className="btn quiet"
                                disabled={saving}
                                onClick={() =>
                                  void handleSaveDocument('memory', entry.body, {
                                    reason: `从历史版本 v${entry.revision} 恢复`,
                                    tip: `已恢复到 v${entry.revision} 内容`,
                                  })
                                }
                              >
                                恢复此版本
                              </button>
                            </div>

                            {expanded && (
                              <div className="bots-diff-view" aria-label={`版本 v${entry.revision} 与当前正文差异`}>
                                {diffLines.length === 0 ? (
                                  <p className="bots-sub-help">与当前内容一致</p>
                                ) : (
                                  diffLines.map((line, idx) => (
                                    <div key={idx} className={`bots-diff-line is-${line.type}`}>
                                      <span className="bots-diff-sign" aria-hidden="true">
                                        {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
                                      </span>
                                      <span>{line.text || ' '}</span>
                                    </div>
                                  ))
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        );

      case 'look-around':
        return (
          <div className="bots-settings-subbody">
            {lookAroundState.remoteUpdated && (
              <div className="bots-drift-banner" role="status">
                <span>配置已更新，保留你的草稿</span>
                <button
                  type="button"
                  className="btn quiet"
                  onClick={() =>
                    setLookAroundState(createBotSettingsDraft(bot.id, normalizeLookAround(bot.lookAround)))
                  }
                >
                  采用最新配置
                </button>
              </div>
            )}
            <div className="bot-inset-group">
              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">启用定期巡视</strong>
                  <span className="bot-row-desc">仅在本机桌面端在线且非繁忙时运行</span>
                </div>
                <label className="bot-switch">
                  <input
                    type="checkbox"
                    checked={lookAroundDraft.on}
                    onChange={e => setLookAroundDraft(prev => ({...prev, on: e.target.checked}))}
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>

              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">巡视频率</strong>
                  <span className="bot-row-desc">间隔越短越及时，零变化不消耗模型额度</span>
                </div>
                <select
                  className="bots-compact-select"
                  value={lookAroundDraft.every}
                  onChange={e =>
                    setLookAroundDraft(prev => ({...prev, every: e.target.value as BotLookAroundEvery}))
                  }
                >
                  {LOOK_AROUND_EVERY_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">仅工作日运行</strong>
                  <span className="bot-row-desc">跳过周六、周日</span>
                </div>
                <label className="bot-switch">
                  <input
                    type="checkbox"
                    checked={lookAroundDraft.weekdaysOnly}
                    onChange={e => setLookAroundDraft(prev => ({...prev, weekdaysOnly: e.target.checked}))}
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>

              <div className="bot-inset-row is-stacked">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">活跃时段（可选）</strong>
                  <span className="bot-row-desc">仅在此时间段内执行巡视（北京时间）</span>
                </div>
                <div className="bots-time-range">
                  <input
                    type="time"
                    className="bots-time-input"
                    aria-label="活跃开始时间"
                    value={lookAroundDraft.activeFrom || '09:00'}
                    onChange={e => setLookAroundDraft(prev => ({...prev, activeFrom: e.target.value}))}
                  />
                  <span className="bots-time-sep">至</span>
                  <input
                    type="time"
                    className="bots-time-input"
                    aria-label="活跃结束时间"
                    value={lookAroundDraft.activeTo || '22:00'}
                    onChange={e => setLookAroundDraft(prev => ({...prev, activeTo: e.target.value}))}
                  />
                </div>
              </div>

              <div className="bot-inset-row is-stacked">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">巡视重点（可选）</strong>
                  <span className="bot-row-desc">说明需要重点关注的客户或问题</span>
                </div>
                <textarea
                  className="bots-short-editor"
                  rows={3}
                  value={lookAroundDraft.focus}
                  onChange={e => setLookAroundDraft(prev => ({...prev, focus: e.target.value}))}
                  placeholder="例如：优先留意 A 类大客户询价、催交期或投诉消息…"
                />
              </div>
            </div>

            {lookAroundStatus && (
              <p className="bots-sub-help" role="status">
                状态：{lookAroundStatus}
              </p>
            )}

            <div className="bots-sub-actions">
              <button
                type="button"
                className="btn"
                disabled={bot.paused || saving}
                onClick={() => void handleTriggerLookAroundNow()}
              >
                立即检查一次
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={saving}
                onClick={async () => {
                  if (await runUpdate({lookAround: lookAroundDraft}, '巡视计划已保存')) {
                    setLookAroundState(createBotSettingsDraft(bot.id, lookAroundDraft));
                  }
                }}
              >
                {saving ? '保存中…' : '保存巡视设置'}
              </button>
            </div>
          </div>
        );

      case 'tidy-up':
        return (
          <div className="bots-settings-subbody">
            {tidyUpState.remoteUpdated && (
              <div className="bots-drift-banner" role="status">
                <span>配置已更新，保留你的草稿</span>
                <button
                  type="button"
                  className="btn quiet"
                  onClick={() =>
                    setTidyUpState(createBotSettingsDraft(bot.id, normalizeTidyUp(bot.tidyUp)))
                  }
                >
                  采用最新配置
                </button>
              </div>
            )}
            <div className="bot-inset-group">
              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">定时整理记忆</strong>
                  <span className="bot-row-desc">仅在存在新对话时触发，每次更新前自动保存历史快照</span>
                </div>
                <label className="bot-switch">
                  <input
                    type="checkbox"
                    checked={tidyUpDraft.on}
                    onChange={e => setTidyUpDraft(prev => ({...prev, on: e.target.checked}))}
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>

              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">整理周期</strong>
                </div>
                <select
                  className="bots-compact-select"
                  value={tidyUpDraft.every}
                  onChange={e =>
                    setTidyUpDraft(prev => ({...prev, every: e.target.value === 'weekly' ? 'weekly' : 'night'}))
                  }
                >
                  <option value="night">每晚</option>
                  <option value="weekly">每周</option>
                </select>
              </div>

              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">执行时间</strong>
                  <span className="bot-row-desc">北京时间</span>
                </div>
                <input
                  type="time"
                  className="bots-time-input"
                  value={tidyUpDraft.at}
                  onChange={e => setTidyUpDraft(prev => ({...prev, at: e.target.value}))}
                />
              </div>

              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">低风险偏好自动写入</strong>
                  <span className="bot-row-desc">关闭时，所有记忆更新都会先进「需要你」由你批准</span>
                </div>
                <label className="bot-switch">
                  <input
                    type="checkbox"
                    checked={Boolean(tidyUpDraft.autoApplyLowRisk)}
                    onChange={e => setTidyUpDraft(prev => ({...prev, autoApplyLowRisk: e.target.checked}))}
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>
            </div>

            <div className="bots-sub-actions">
              <button
                type="button"
                className="btn"
                disabled={bot.paused || saving || tidyingNow}
                onClick={() => void handleRunTidyNow()}
              >
                {tidyingNow ? '整理中…' : '立即整理记忆'}
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={saving}
                onClick={async () => {
                  if (await runUpdate({tidyUp: tidyUpDraft}, '记忆整理计划已保存')) {
                    setTidyUpState(createBotSettingsDraft(bot.id, tidyUpDraft));
                  }
                }}
              >
                {saving ? '保存中…' : '保存计划'}
              </button>
            </div>
          </div>
        );

      case 'notifications':
        return (
          <div className="bots-settings-subbody">
            {notifState.remoteUpdated && (
              <div className="bots-drift-banner" role="status">
                <span>配置已更新，保留你的草稿</span>
                <button
                  type="button"
                  className="btn quiet"
                  onClick={() =>
                    setNotifState(createBotSettingsDraft(bot.id, normalizeNotifications(bot.notifications)))
                  }
                >
                  采用最新配置
                </button>
              </div>
            )}
            <div className="bot-inset-group">
              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">免打扰（暂停所有通知）</strong>
                  <span className="bot-row-desc">开启后静默处理，不弹出系统桌面通知</span>
                </div>
                <label className="bot-switch">
                  <input
                    type="checkbox"
                    checked={notifDraft.muted}
                    onChange={e => setNotifDraft(prev => ({...prev, muted: e.target.checked}))}
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>

              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">有「需要你」待确认事项时</strong>
                  <span className="bot-row-desc">回复草稿、CRM 变更提案或报价预填到达时提醒</span>
                </div>
                <label className="bot-switch">
                  <input
                    type="checkbox"
                    disabled={notifDraft.muted}
                    checked={notifDraft.onNeedYou}
                    onChange={e => setNotifDraft(prev => ({...prev, onNeedYou: e.target.checked}))}
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>

              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">后台计划运行完成时</strong>
                  <span className="bot-row-desc">定时任务或巡视产出结果后发送轻提醒</span>
                </div>
                <label className="bot-switch">
                  <input
                    type="checkbox"
                    disabled={notifDraft.muted}
                    checked={notifDraft.onFinish}
                    onChange={e => setNotifDraft(prev => ({...prev, onFinish: e.target.checked}))}
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>
            </div>

            <div className="bots-sub-actions">
              <button
                type="button"
                className="btn primary"
                disabled={saving}
                onClick={async () => {
                  if (await runUpdate({notifications: notifDraft}, '通知设置已保存')) {
                    setNotifState(createBotSettingsDraft(bot.id, notifDraft));
                  }
                }}
              >
                {saving ? '保存中…' : '保存通知设置'}
              </button>
            </div>
          </div>
        );

      case 'auto-reply':
        return (
          <div className="bots-settings-subbody">
            <div className="bot-inset-group">
              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">开启自动回复</strong>
                  <span className="bot-row-desc">客户超时未回时，按账号规则自动生成或发送回复</span>
                </div>
                <label className="bot-switch">
                  <input
                    type="checkbox"
                    checked={browserAutomationEnabled}
                    onChange={e =>
                      void runUpdate(
                        {capabilities: {...bot.capabilities, browserAutomation: e.target.checked}},
                        e.target.checked ? '已开启自动回复' : '已关闭自动回复',
                      )
                    }
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>

              {browserAutomationEnabled && (
                <div className="bot-inset-row">
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">自动发送状态</strong>
                    <span className="bot-row-desc bot-tabular">
                      {!desktopState.bridgePresent
                        ? '自动发送需在桌面端运行'
                        : autoSendStatus?.paused
                          ? '已暂停，仅保留草稿'
                          : autoSendStatus && autoSendStatus.idleSeconds > 0
                            ? `运行中 · 空闲 ${autoSendStatus.idleSeconds} 秒`
                            : '运行中 · 空闲时自动发'}
                    </span>
                  </div>
                  <div className="bots-autosend-setting-actions">
                    <span
                      className={`st-status-pill ${
                        !desktopState.bridgePresent
                          ? 'is-muted'
                          : autoSendStatus?.paused
                            ? 'is-warn'
                            : 'is-ok'
                      }`}
                    >
                      {!desktopState.bridgePresent
                        ? '仅桌面端'
                        : autoSendStatus?.paused
                          ? '已暂停'
                          : '运行中'}
                    </span>
                    {desktopState.bridgePresent && (
                      <button
                        type="button"
                        className="btn quiet"
                        disabled={togglingAutoSend}
                        onClick={() => void handleToggleAutoSendPaused(!autoSendStatus?.paused)}
                      >
                        {autoSendStatus?.paused ? (
                          <Play size={13} aria-hidden="true"/>
                        ) : (
                          <Pause size={13} aria-hidden="true"/>
                        )}
                        <span>{autoSendStatus?.paused ? '恢复' : '暂停'}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {browserAutomationEnabled && (
              <>
                <div className="bots-settings-section-title">账号规则</div>
                {takeoverLoading ? (
                  <p className="bots-sub-help">正在读取聊天账号…</p>
                ) : takeoverAccounts.length === 0 ? (
                  <div className="bot-inset-group">
                    <div className="bot-inset-row">
                      <div className="bot-row-copy">
                        <strong className="bot-row-title">暂无聊天账号</strong>
                        <span className="bot-row-desc">请先在「聊天」页面连接 WhatsApp、Zalo 或 Meta</span>
                      </div>
                    </div>
                  </div>
                ) : (
                  takeoverAccounts.map(acc => {
                    const busyAcc = savingTakeoverId === acc.accountId;
                    const draft = getAccountDraft(acc);
                    const policy = draft.policy;
                    const dirty = isAccountDraftDirty(acc);
                    const delayMin = Math.max(1, Math.round(policy.delaySeconds / 60));
                    const isSilentBusy = generatingSilentKey === acc.accountId;
                    const effectiveMode: 'off' | 'draft' | 'auto' =
                      draft.mode === 'off'
                        ? 'off'
                        : draft.mode === 'draft_only' || policy.deliveryChannel === 'draft_only'
                          ? 'draft'
                          : 'auto';
                    return (
                      <div key={acc.accountId} className="bot-inset-group">
                        <div className="bot-inset-row is-stacked">
                          <div className="bots-takeover-head">
                            <div className="bot-row-copy">
                              <strong className="bot-row-title">{acc.label || acc.displayPhone}</strong>
                              <span className="bot-row-desc">
                                {describeBotPlatform(acc.platform)}
                                {acc.displayPhone ? ` · ${acc.displayPhone}` : ''}
                              </span>
                            </div>
                          </div>
                          <div className="bot-segmented" role="radiogroup" aria-label={`${acc.label || acc.displayPhone} 回复方式`}>
                            {([
                              {value: 'off', label: '关闭'},
                              {value: 'draft', label: '仅草稿'},
                              {value: 'auto', label: '自动发'},
                            ] as const).map(opt => (
                              <button
                                key={opt.value}
                                type="button"
                                role="radio"
                                disabled={busyAcc}
                                aria-checked={effectiveMode === opt.value}
                                className={`bot-seg-btn${effectiveMode === opt.value ? ' is-active' : ''}`}
                                onClick={() =>
                                  updateAccountDraft(acc, prev => {
                                    if (opt.value === 'off') {
                                      return {mode: 'off', policy: prev.policy};
                                    }
                                    if (opt.value === 'draft') {
                                      return {
                                        mode: 'draft_only',
                                        policy: {...prev.policy, deliveryChannel: 'draft_only'},
                                      };
                                    }
                                    return {
                                      mode: 'auto_guarded',
                                      policy: {
                                        ...prev.policy,
                                        deliveryChannel: acc.officialChannelReady ? 'official_api' : 'browser_native',
                                      },
                                    };
                                  })
                                }
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {effectiveMode !== 'off' && (
                          <>
                            <div className="bot-inset-row">
                              <div className="bot-row-copy">
                                <strong className="bot-row-title">超时等待</strong>
                              </div>
                              <div className="bots-inline-unit">
                                <input
                                  type="number"
                                  className="bots-inline-num"
                                  aria-label={`${acc.label || acc.displayPhone} 超时等待分钟`}
                                  min={1}
                                  max={120}
                                  value={delayMin}
                                  disabled={busyAcc}
                                  onChange={e => {
                                    const val = Number(e.target.value);
                                    if (!Number.isFinite(val)) return;
                                    updateAccountDraft(acc, prev => ({
                                      ...prev,
                                      policy: {
                                        ...prev.policy,
                                        delaySeconds: Math.max(60, Math.min(7200, Math.round(val * 60))),
                                      },
                                    }));
                                  }}
                                />
                                <span>分钟</span>
                              </div>
                            </div>

                            <div className="bot-inset-row is-stacked">
                              <div className="bots-takeover-window-head">
                                <strong className="bot-row-title">生效时段</strong>
                                <span className="bots-param-hint">起止相同即全天</span>
                              </div>
                              <div className="bots-time-range">
                                <input
                                  type="time"
                                  className="bots-time-input"
                                  aria-label={`${acc.label || acc.displayPhone} 开始时间`}
                                  disabled={busyAcc}
                                  value={policy.activeFrom}
                                  onChange={e =>
                                    updateAccountDraft(acc, prev => ({
                                      ...prev,
                                      policy: {...prev.policy, activeFrom: e.target.value},
                                    }))
                                  }
                                />
                                <span className="bots-time-sep">至</span>
                                <input
                                  type="time"
                                  className="bots-time-input"
                                  aria-label={`${acc.label || acc.displayPhone} 结束时间`}
                                  disabled={busyAcc}
                                  value={policy.activeTo}
                                  onChange={e =>
                                    updateAccountDraft(acc, prev => ({
                                      ...prev,
                                      policy: {...prev.policy, activeTo: e.target.value},
                                    }))
                                  }
                                />
                              </div>
                            </div>

                            <div className="bot-inset-row">
                              <div className="bot-row-copy">
                                <strong className="bot-row-title">沉默客户激活</strong>
                              </div>
                              <label className="bot-switch is-sm">
                                <input
                                  type="checkbox"
                                  disabled={busyAcc}
                                  checked={policy.silentActivation.enabled}
                                  onChange={e =>
                                    updateAccountDraft(acc, prev => ({
                                      ...prev,
                                      policy: {
                                        ...prev.policy,
                                        silentActivation: {
                                          ...prev.policy.silentActivation,
                                          enabled: e.target.checked,
                                        },
                                      },
                                    }))
                                  }
                                />
                                <span className="bot-switch-track" aria-hidden="true"/>
                              </label>
                            </div>

                            {policy.silentActivation.enabled && (
                              <div className="bot-inset-row is-stacked">
                                <div className="bots-takeover-params">
                                  <label className="bots-param-field">
                                    <span>沉默天数</span>
                                    <input
                                      type="number"
                                      min={1}
                                      max={90}
                                      value={policy.silentActivation.silentDays}
                                      disabled={busyAcc}
                                      onChange={e => {
                                        const val = Number(e.target.value);
                                        if (!Number.isFinite(val)) return;
                                        updateAccountDraft(acc, prev => ({
                                          ...prev,
                                          policy: {
                                            ...prev.policy,
                                            silentActivation: {
                                              ...prev.policy.silentActivation,
                                              silentDays: Math.max(1, Math.min(90, Math.round(val))),
                                            },
                                          },
                                        }));
                                      }}
                                    />
                                  </label>
                                  <label className="bots-param-field">
                                    <span>每日生成</span>
                                    <input
                                      type="time"
                                      value={policy.silentActivation.dailyTime}
                                      disabled={busyAcc}
                                      onChange={e =>
                                        updateAccountDraft(acc, prev => ({
                                          ...prev,
                                          policy: {
                                            ...prev.policy,
                                            silentActivation: {
                                              ...prev.policy.silentActivation,
                                              dailyTime: e.target.value,
                                            },
                                          },
                                        }))
                                      }
                                    />
                                  </label>
                                  <label className="bots-param-field">
                                    <span>生成后等待（分）</span>
                                    <input
                                      type="number"
                                      min={1}
                                      max={120}
                                      value={policy.silentActivation.autoSendAfterMinutes}
                                      disabled={busyAcc}
                                      onChange={e => {
                                        const val = Number(e.target.value);
                                        if (!Number.isFinite(val)) return;
                                        updateAccountDraft(acc, prev => ({
                                          ...prev,
                                          policy: {
                                            ...prev.policy,
                                            silentActivation: {
                                              ...prev.policy.silentActivation,
                                              autoSendAfterMinutes: Math.max(1, Math.min(120, Math.round(val))),
                                            },
                                          },
                                        }));
                                      }}
                                    />
                                  </label>
                                </div>
                                <div className="bots-takeover-silent-actions">
                                  <button
                                    type="button"
                                    className="btn quiet"
                                    disabled={bot.paused || Boolean(generatingSilentKey)}
                                    onClick={() => void handleTriggerSilentActivateNow(acc.accountId)}
                                  >
                                    {isSilentBusy ? '生成中…' : '立即生成草稿'}
                                  </button>
                                </div>
                              </div>
                            )}

                            <details className="bots-disclosure">
                              <summary className="bots-disclosure-summary">
                                <strong className="bot-row-title">防封与风控</strong>
                                <span className="bots-row-val-text bot-tabular">
                                  空闲 {policy.idleThresholdSeconds}s · 日限 {policy.maxPerDay}
                                </span>
                              </summary>
                              <div className="bots-disclosure-body">
                                {acc.officialChannelReady && effectiveMode === 'auto' && (
                                  <label className="bots-param-field">
                                    <span>发送通道</span>
                                    <select
                                      className="bots-full-select"
                                      disabled={busyAcc}
                                      value={policy.deliveryChannel}
                                      onChange={e =>
                                        updateAccountDraft(acc, prev => ({
                                          ...prev,
                                          policy: {
                                            ...prev.policy,
                                            deliveryChannel: e.target.value as ChatTakeoverDeliveryChannel,
                                          },
                                        }))
                                      }
                                    >
                                      <option value="browser_native">内置浏览器</option>
                                      <option value="official_api">官方 API</option>
                                    </select>
                                  </label>
                                )}
                                <div className="bots-takeover-params">
                                  <label className="bots-param-field">
                                    <span>键鼠空闲（秒）</span>
                                    <input
                                      type="number"
                                      min={10}
                                      max={600}
                                      value={policy.idleThresholdSeconds}
                                      disabled={busyAcc}
                                      onChange={e => {
                                        const val = Number(e.target.value);
                                        if (!Number.isFinite(val)) return;
                                        updateAccountDraft(acc, prev => ({
                                          ...prev,
                                          policy: {
                                            ...prev.policy,
                                            idleThresholdSeconds: Math.max(10, Math.min(600, Math.round(val))),
                                          },
                                        }));
                                      }}
                                    />
                                  </label>
                                  <label className="bots-param-field">
                                    <span>最短间隔（秒）</span>
                                    <input
                                      type="number"
                                      min={5}
                                      max={600}
                                      value={policy.jitterMinSeconds}
                                      disabled={busyAcc}
                                      onChange={e => {
                                        const val = Number(e.target.value);
                                        if (!Number.isFinite(val)) return;
                                        const minSec = Math.max(5, Math.min(600, Math.round(val)));
                                        updateAccountDraft(acc, prev => ({
                                          ...prev,
                                          policy: {
                                            ...prev.policy,
                                            jitterMinSeconds: minSec,
                                            jitterMaxSeconds: Math.max(minSec, prev.policy.jitterMaxSeconds),
                                          },
                                        }));
                                      }}
                                    />
                                  </label>
                                  <label className="bots-param-field">
                                    <span>最长间隔（秒）</span>
                                    <input
                                      type="number"
                                      min={5}
                                      max={1200}
                                      value={policy.jitterMaxSeconds}
                                      disabled={busyAcc}
                                      onChange={e => {
                                        const val = Number(e.target.value);
                                        if (!Number.isFinite(val)) return;
                                        updateAccountDraft(acc, prev => ({
                                          ...prev,
                                          policy: {
                                            ...prev.policy,
                                            jitterMaxSeconds: Math.max(
                                              prev.policy.jitterMinSeconds,
                                              Math.min(1200, Math.round(val)),
                                            ),
                                          },
                                        }));
                                      }}
                                    />
                                  </label>
                                  <label className="bots-param-field">
                                    <span>单客冷却（小时）</span>
                                    <input
                                      type="number"
                                      min={1}
                                      max={168}
                                      value={policy.cooldownHours}
                                      disabled={busyAcc}
                                      onChange={e => {
                                        const val = Number(e.target.value);
                                        if (!Number.isFinite(val)) return;
                                        updateAccountDraft(acc, prev => ({
                                          ...prev,
                                          policy: {
                                            ...prev.policy,
                                            cooldownHours: Math.max(1, Math.min(168, Math.round(val))),
                                          },
                                        }));
                                      }}
                                    />
                                  </label>
                                  <label className="bots-param-field">
                                    <span>每小时上限</span>
                                    <input
                                      type="number"
                                      min={1}
                                      max={60}
                                      value={policy.maxPerHour}
                                      disabled={busyAcc}
                                      onChange={e => {
                                        const val = Number(e.target.value);
                                        if (!Number.isFinite(val)) return;
                                        updateAccountDraft(acc, prev => ({
                                          ...prev,
                                          policy: {
                                            ...prev.policy,
                                            maxPerHour: Math.max(1, Math.min(60, Math.round(val))),
                                          },
                                        }));
                                      }}
                                    />
                                  </label>
                                  <label className="bots-param-field">
                                    <span>每日上限</span>
                                    <input
                                      type="number"
                                      min={1}
                                      max={200}
                                      value={policy.maxPerDay}
                                      disabled={busyAcc}
                                      onChange={e => {
                                        const val = Number(e.target.value);
                                        if (!Number.isFinite(val)) return;
                                        updateAccountDraft(acc, prev => ({
                                          ...prev,
                                          policy: {
                                            ...prev.policy,
                                            maxPerDay: Math.max(1, Math.min(200, Math.round(val))),
                                          },
                                        }));
                                      }}
                                    />
                                  </label>
                                </div>

                                <div className="bots-takeover-switches">
                                  <div className="bots-takeover-switch-row">
                                    <span className="bots-switch-title">仅工作日</span>
                                    <label className="bot-switch is-sm">
                                      <input
                                        type="checkbox"
                                        disabled={busyAcc}
                                        checked={policy.weekdaysOnly}
                                        onChange={e =>
                                          updateAccountDraft(acc, prev => ({
                                            ...prev,
                                            policy: {...prev.policy, weekdaysOnly: e.target.checked},
                                          }))
                                        }
                                      />
                                      <span className="bot-switch-track" aria-hidden="true"/>
                                    </label>
                                  </div>

                                  <div className="bots-takeover-switch-row">
                                    <span className="bots-switch-title">提前生成草稿</span>
                                    <label className="bot-switch is-sm">
                                      <input
                                        type="checkbox"
                                        disabled={busyAcc}
                                        checked={policy.batchPreGenerate}
                                        onChange={e =>
                                          updateAccountDraft(acc, prev => ({
                                            ...prev,
                                            policy: {...prev.policy, batchPreGenerate: e.target.checked},
                                          }))
                                        }
                                      />
                                      <span className="bot-switch-track" aria-hidden="true"/>
                                    </label>
                                  </div>

                                  <div className="bots-takeover-switch-row">
                                    <span className="bots-switch-title">涉及报价与收款转人工</span>
                                    <label className="bot-switch is-sm">
                                      <input
                                        type="checkbox"
                                        disabled={busyAcc}
                                        checked={policy.guardCommercialRisk}
                                        onChange={e =>
                                          updateAccountDraft(acc, prev => ({
                                            ...prev,
                                            policy: {...prev.policy, guardCommercialRisk: e.target.checked},
                                          }))
                                        }
                                      />
                                      <span className="bot-switch-track" aria-hidden="true"/>
                                    </label>
                                  </div>

                                  <div className="bots-takeover-switch-row">
                                    <span className="bots-switch-title">空闲时自动切换会话</span>
                                    <label className="bot-switch is-sm">
                                      <input
                                        type="checkbox"
                                        disabled={busyAcc}
                                        checked={policy.allowAutoSwitchChat}
                                        onChange={e =>
                                          updateAccountDraft(acc, prev => ({
                                            ...prev,
                                            policy: {...prev.policy, allowAutoSwitchChat: e.target.checked},
                                          }))
                                        }
                                      />
                                      <span className="bot-switch-track" aria-hidden="true"/>
                                    </label>
                                  </div>
                                </div>
                              </div>
                            </details>
                          </>
                        )}

                        <div className="bot-inset-row bots-takeover-footer-row">
                          {effectiveMode !== 'off' ? (
                            <button
                              type="button"
                              className="btn quiet"
                              disabled={busyAcc}
                              onClick={() =>
                                updateAccountDraft(acc, prev => ({
                                  ...prev,
                                  policy: normalizeTakeoverPolicy(),
                                }))
                              }
                            >
                              恢复默认
                            </button>
                          ) : <span/>}
                          <button
                            type="button"
                            className={dirty ? 'btn primary' : 'btn'}
                            disabled={busyAcc || !dirty}
                            onClick={() => void handleSaveTakeover(acc)}
                          >
                            {busyAcc ? '保存中…' : '保存'}
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </>
            )}
          </div>
        );

      case 'connectors':
        return (
          <div className="bots-settings-subbody">
            {/* Section 1: Chat Accounts (Primary action users actually come here for) */}
            {me && (
              <>
                <div className="bots-settings-section-title">聊天账号</div>
                {me.ownAccounts.length === 0 ? (
                  <div className="bot-inset-group">
                    <div className="bot-inset-row">
                      <div className="bot-row-copy">
                        <strong className="bot-row-title">暂未连接聊天账号</strong>
                        <span className="bot-row-desc">请先在「聊天」页面连接 WhatsApp、Zalo 或 Meta</span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="bot-inset-group">
                    {me.ownAccounts.map(acc => {
                      const checked = selectedAccountIds.includes(acc.id);
                      const disabledAcc = acc.status !== 'active';
                      return (
                        <label key={acc.id} className="bot-inset-row bot-check-row-item">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={disabledAcc && !checked}
                            onChange={e => {
                              if (e.target.checked) {
                                if (!desktopReady && !acc.approved) {
                                  setError('新增授权账号需在电脑桌面端确认。');
                                  return;
                                }
                                if (selectedAccountIds.length >= BOT_MAX_APPROVED_ACCOUNTS) return;
                                setSelectedAccountIds(prev => [...prev, acc.id]);
                              } else {
                                setSelectedAccountIds(prev => prev.filter(id => id !== acc.id));
                              }
                              setError('');
                            }}
                          />
                          <div className="bot-row-copy">
                            <strong className="bot-row-title">{acc.label || acc.displayPhone}</strong>
                            <span className="bot-row-desc">
                              {describeBotPlatform(acc.platform)}
                              {acc.displayPhone ? ` · ${acc.displayPhone}` : ''}
                              {acc.approvalStale ? ' · 需重新确认' : ''}
                            </span>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </>
            )}

            {/* Section 2: Built-in Capabilities & Daily CRM Schedule */}
            <div className="bots-settings-section-title">工作区能力</div>
            <div className="bot-inset-group">
              <div className="bot-inset-row">
                <strong className="bot-row-title">CRM 客户整理</strong>
                <label className="bot-switch">
                  <input
                    type="checkbox"
                    checked={bot.capabilities.crmSync}
                    onChange={e => void runUpdate({capabilities: {...bot.capabilities, crmSync: e.target.checked}})}
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>

              {bot.capabilities.crmSync && (
                <>
                  <div className="bot-inset-row">
                    <strong className="bot-row-title">未建档单聊自动建客户</strong>
                    <label className="bot-switch">
                      <input
                        type="checkbox"
                        checked={bot.autoSyncUnbound !== false}
                        onChange={e => void runUpdate({autoSyncUnbound: e.target.checked})}
                      />
                      <span className="bot-switch-track" aria-hidden="true"/>
                    </label>
                  </div>

                  {me && (
                    <>
                      <div className="bot-inset-row">
                        <strong className="bot-row-title">每日定时整理</strong>
                        <label className="bot-switch">
                          <input
                            type="checkbox"
                            checked={crmEnabled}
                            onChange={e => {
                              if (e.target.checked && !desktopReady) {
                                setError('开启每日定时整理需在电脑桌面端确认。');
                                return;
                              }
                              setError('');
                              setCrmEnabled(e.target.checked);
                            }}
                          />
                          <span className="bot-switch-track" aria-hidden="true"/>
                        </label>
                      </div>

                      <div className="bot-inset-row">
                        <div className="bot-row-copy">
                          <strong className="bot-row-title">整理时间</strong>
                          <span className="bot-row-desc">{me.policy.timeZone === 'Asia/Shanghai' ? '北京时间' : me.policy.timeZone}</span>
                        </div>
                        <input
                          type="time"
                          className="bots-time-input"
                          value={crmLocalTime}
                          onChange={e => setCrmLocalTime(e.target.value)}
                        />
                      </div>

                      <div className="bot-inset-row">
                        <strong className="bot-row-title">解析聊天附件</strong>
                        <label className="bot-switch">
                          <input
                            type="checkbox"
                            checked={attachmentMode === 'authorized'}
                            onChange={e => {
                              if (e.target.checked && !desktopReady) {
                                setError('开启附件解析需在电脑桌面端确认。');
                                return;
                              }
                              setError('');
                              setAttachmentMode(e.target.checked ? 'authorized' : 'off');
                            }}
                          />
                          <span className="bot-switch-track" aria-hidden="true"/>
                        </label>
                      </div>
                    </>
                  )}
                </>
              )}

              <div className="bot-inset-row">
                <strong className="bot-row-title">报价单预填</strong>
                <label className="bot-switch">
                  <input
                    type="checkbox"
                    checked={bot.capabilities.orderPrefill}
                    onChange={e => void runUpdate({capabilities: {...bot.capabilities, orderPrefill: e.target.checked}})}
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>

              <button
                type="button"
                className="bot-inset-row bot-inset-row-btn"
                onClick={() => setPage('auto-reply')}
              >
                <strong className="bot-row-title">自动回复</strong>
                <div className="bots-row-value-end">
                  <span className="bots-row-val-text">
                    {!browserAutomationEnabled ? '关闭' : allowChatBrowserReply ? '自动发送' : '已开启'}
                  </span>
                  <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
                </div>
              </button>
            </div>

            {me && (
              <div className="bots-sub-actions">
                <button
                  type="button"
                  className="btn primary"
                  disabled={saving}
                  onClick={() => {
                    if (crmNeedsConsent) {
                      if (!desktopReady) {
                        setError('扩大授权范围或开启定时需在电脑桌面端完成确认。');
                        return;
                      }
                      setConsentOpen(true);
                    } else {
                      void executeCrmPolicySave(false);
                    }
                  }}
                >
                  {saving ? '保存中…' : '保存账号与整理设置'}
                </button>
              </div>
            )}

            {/* Section 3: Advanced Workspace Data Permissions (Full Access by default, collapsed) */}
            <div className="bot-inset-group">
              <details className="bots-disclosure">
                <summary className="bots-disclosure-summary">
                  <strong className="bot-row-title">高级数据权限</strong>
                  <span className="bots-row-val-text bot-tabular">
                    {alreadyFullAccess ? '已全开' : `${enabledCoreModuleCount}/${BOT_CORE_MODULE_KEYS.length} 模块`}
                  </span>
                </summary>
                <div className="bots-disclosure-body">
                  {!alreadyFullAccess && (
                    <div className="bots-takeover-switch-row">
                      <span className="bots-switch-title">开放全部工作区权限</span>
                      <button
                        type="button"
                        className="btn primary"
                        disabled={saving || savingGrants}
                        onClick={() => void handleEnableAllPermissions()}
                      >
                        {savingGrants ? '保存中…' : '一键全开所有权限'}
                      </button>
                    </div>
                  )}

                  {coreGrantsState.remoteUpdated && (
                    <div className="bots-drift-banner" role="status">
                      <span>配置已更新，保留你的草稿</span>
                      <button
                        type="button"
                        className="btn quiet"
                        onClick={() =>
                          setCoreGrantsState(createBotSettingsDraft(bot.id, normalizeBotCoreGrants(bot.coreGrants)))
                        }
                      >
                        采用最新配置
                      </button>
                    </div>
                  )}

                  {legacyGrantsRecord && (
                    <p className="bot-inline-alert" role="status">
                      <WarningCircle size={14} aria-hidden="true"/>
                      <span>旧版受限授权，点「一键全开」即可开放全部模块。</span>
                    </p>
                  )}

                  <div className="bots-takeover-switch-row">
                    <span className="bots-switch-title">读写工作区数据</span>
                    <label className="bot-switch is-sm">
                      <input
                        type="checkbox"
                        checked={coreGrantsDraft.enabled}
                        onChange={e =>
                          setCoreGrantsDraft(prev => ({...prev, enabled: e.target.checked}))
                        }
                      />
                      <span className="bot-switch-track" aria-hidden="true"/>
                    </label>
                  </div>

                  {coreGrantsDraft.enabled && (
                    <>
                      <div className="bot-segmented" role="radiogroup" aria-label="写入方式">
                        {([
                          {value: 'direct', label: '直接编辑写入'},
                          {value: 'propose', label: '提案审批模式'},
                        ] as const).map(opt => (
                          <button
                            key={opt.value}
                            type="button"
                            role="radio"
                            aria-checked={coreGrantsDraft.writeMode === opt.value}
                            className={`bot-seg-btn${coreGrantsDraft.writeMode === opt.value ? ' is-active' : ''}`}
                            onClick={() =>
                              setCoreGrantsDraft(prev => ({...prev, writeMode: opt.value as BotCoreWriteMode}))
                            }
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>

                      <div className="bots-grant-account-list">
                        {BOT_CORE_MODULE_META.map(mod => {
                          const roleRestricted = Boolean(mod.adminWriteOnly && !isAdmin);
                          return (
                            <label key={mod.key} className="bots-grant-account-chip">
                              <input
                                type="checkbox"
                                checked={coreGrantsDraft.modules[mod.key]}
                                onChange={e =>
                                  setCoreGrantsDraft(prev => ({
                                    ...prev,
                                    modules: {...prev.modules, [mod.key]: e.target.checked},
                                  }))
                                }
                              />
                              <span>
                                {mod.label}
                                {roleRestricted ? '（只读）' : ''}
                              </span>
                            </label>
                          );
                        })}
                      </div>

                      <div className="bots-takeover-switches">
                        <div className="bots-takeover-switch-row">
                          <span className="bots-switch-title">允许提交「需要你」审批</span>
                          <label className="bot-switch is-sm">
                            <input
                              type="checkbox"
                              checked={coreGrantsDraft.allowProposals}
                              onChange={e =>
                                setCoreGrantsDraft(prev => ({...prev, allowProposals: e.target.checked}))
                              }
                            />
                            <span className="bot-switch-track" aria-hidden="true"/>
                          </label>
                        </div>

                        <div className="bots-takeover-switch-row">
                          <span className="bots-switch-title">客户范围：全部自动包含</span>
                          <label className="bot-switch is-sm">
                            <input
                              type="checkbox"
                              checked={coreGrantsDraft.allowAllCustomers}
                              onChange={e =>
                                setCoreGrantsDraft(prev => ({...prev, allowAllCustomers: e.target.checked}))
                              }
                            />
                            <span className="bot-switch-track" aria-hidden="true"/>
                          </label>
                        </div>

                        <div className="bots-takeover-switch-row">
                          <span className="bots-switch-title">包含全部聊天账号</span>
                          <label className="bot-switch is-sm">
                            <input
                              type="checkbox"
                              checked={coreGrantsDraft.allowAllAccounts}
                              onChange={e =>
                                setCoreGrantsDraft(prev => setCoreGrantsAllowAllAccounts(prev, e.target.checked))
                              }
                            />
                            <span className="bot-switch-track" aria-hidden="true"/>
                          </label>
                        </div>

                        {!coreGrantsDraft.allowAllAccounts && me && me.ownAccounts.length > 0 && (
                          <div className="bots-grant-account-list">
                            {me.ownAccounts.map(acc => {
                              const checked = coreGrantsDraft.accountIds.includes(acc.id);
                              return (
                                <label key={acc.id} className="bots-grant-account-chip">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={e =>
                                      setCoreGrantsDraft(prev =>
                                        setCoreGrantsAccountIds(
                                          prev,
                                          e.target.checked
                                            ? [...prev.accountIds, acc.id]
                                            : prev.accountIds.filter(id => id !== acc.id),
                                        ),
                                      )
                                    }
                                  />
                                  <span>{acc.label || acc.displayPhone}</span>
                                </label>
                              );
                            })}
                          </div>
                        )}

                        <div className="bots-takeover-switch-row">
                          <span className="bots-switch-title">包含全部公司</span>
                          <label className="bot-switch is-sm">
                            <input
                              type="checkbox"
                              checked={coreGrantsDraft.allowAllCompanies}
                              onChange={e =>
                                setCoreGrantsDraft(prev => setCoreGrantsAllowAllCompanies(prev, e.target.checked))
                              }
                            />
                            <span className="bot-switch-track" aria-hidden="true"/>
                          </label>
                        </div>

                        {!coreGrantsDraft.allowAllCompanies && companies.length > 0 && (
                          <div className="bots-grant-account-list">
                            {companies.map(comp => {
                              const checked = coreGrantsDraft.companyIds.includes(comp.id);
                              return (
                                <label key={comp.id} className="bots-grant-account-chip">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={e =>
                                      setCoreGrantsDraft(prev =>
                                        setCoreGrantsCompanyIds(
                                          prev,
                                          e.target.checked
                                            ? [...prev.companyIds, comp.id]
                                            : prev.companyIds.filter(id => id !== comp.id),
                                        ),
                                      )
                                    }
                                  />
                                  <span>{comp.name}</span>
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </>
                  )}

                  {coreGrantsDelta.length > 0 && (
                    <div className="bots-grants-delta" role="status">
                      <strong>待保存变更（{coreGrantsDelta.length} 项）</strong>
                      <ul>
                        {coreGrantsDelta.map((line, idx) => (
                          <li key={idx}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {!deviceBoundForExpansion && (
                    <p className="bot-inline-alert is-warn" role="status">
                      <WarningCircle size={14} aria-hidden="true"/>
                      <span>扩大权限需在电脑桌面端绑定设备后生效。</span>
                    </p>
                  )}

                  <div className="bots-sub-actions">
                    <button
                      type="button"
                      className="btn primary"
                      disabled={savingGrants || !isBotSettingsDraftDirty(coreGrantsState)}
                      onClick={() => void handleSaveCoreGrants()}
                    >
                      {savingGrants ? '保存中…' : '保存数据权限'}
                    </button>
                  </div>
                </div>
              </details>
            </div>

            {consentOpen && (
              <Modal title="确认账号授权" onClose={() => setConsentOpen(false)}>
                <p className="bots-modal-copy">
                  将读取所勾选账号的近期客户单聊，整理出的客户建议进入「需要你」供你核对。
                </p>
                {newlyApprovedAccounts.length > 0 && (
                  <ul className="bots-consent-list">
                    {newlyApprovedAccounts.map(acc => (
                      <li key={acc.id}>{acc.label || acc.displayPhone}（{describeBotPlatform(acc.platform)}）</li>
                    ))}
                  </ul>
                )}
                <div className="modal-actions">
                  <button type="button" className="btn" onClick={() => setConsentOpen(false)}>取消</button>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={saving}
                    onClick={() => void executeCrmPolicySave(true)}
                  >
                    {saving ? '保存中…' : '确认并保存'}
                  </button>
                </div>
              </Modal>
            )}
          </div>
        );

      case 'tools':
        return (
          <div className="bots-settings-subbody">
            {/* Built-in vela-core summary */}
            <div className="bots-settings-section-title">内置外贸中台</div>
            <div className="bot-inset-group">
              <div className="bot-inset-row">
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true"><ShieldCheck size={15}/></span>
                  <div className="bot-row-copy">
                    <strong className="bot-row-title bot-mono">vela-core</strong>
                    <span className="bot-row-desc">
                      {mcpSupport.coreMcpLabel} · {bot.coreGrants?.enabled ? '已开启中台数据授权' : '未开启授权，可在「连接器」启用'}
                    </span>
                  </div>
                </div>
                <button type="button" className="btn quiet" onClick={() => setPage('connectors')}>
                  去配置
                </button>
              </div>
            </div>

            <div className="bots-settings-section-title">本机外部 MCP 工具</div>
            {!mcpSupportedForProvider ? (
              <div className="bot-inset-group">
                <div className="bot-inset-row">
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">当前提供商通过 API 工具循环使用内置中台</strong>
                    <span className="bot-row-desc">{mcpSupport.hostMcpNote}</span>
                  </div>
                </div>
              </div>
            ) : (
              <>
                <div className="bot-inset-group">
                  {enabledHostMcps.length === 0 ? (
                    <div className="bot-inset-row">
                      <div className="bot-row-copy">
                        <strong className="bot-row-title">暂无已启用的本机外部 MCP 工具</strong>
                        <span className="bot-row-desc">
                          前往 <Link className="bots-text-link" to="/settings?section=ai-mcp">MCP 服务器</Link> 添加或导入工具。
                        </span>
                      </div>
                    </div>
                  ) : (
                    enabledHostMcps.map(server => {
                      const checked = bot.enabledMcpIds.includes(server.id);
                      return (
                        <label key={server.id} className="bot-inset-row bot-check-row-item">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={e => handleToggleMcp(server.id, e.target.checked)}
                          />
                          <span className="bot-row-icon" aria-hidden="true"><PlugsConnected size={14}/></span>
                          <div className="bot-row-copy">
                            <strong className="bot-row-title">{server.name}</strong>
                            <span className="bot-row-desc">{server.transport === 'http' ? 'HTTP' : '本机命令'}</span>
                          </div>
                        </label>
                      );
                    })
                  )}
                </div>
                <p className="bots-sub-help">
                  可在 <Link className="bots-text-link" to="/settings?section=ai-mcp">设置 → MCP 服务器</Link> 扫描或新增更多本机工具。
                </p>
              </>
            )}
          </div>
        );

      case 'skills': {
        const skillsBusy = desktopState.busyAction === 'skills';
        return (
          <div className="bots-settings-subbody">
            {/* Preserved built-in business capabilities */}
            <div className="bots-settings-section-title">内置业务能力</div>
            <div className="bot-inset-group">
              <div className="bot-inset-row">
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true"><BookOpen size={15}/></span>
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">外贸 CRM 提炼</strong>
                    <span className="bot-row-desc">从多渠道客户单聊中提取标签、商机阶段、需求画像与跟进草稿</span>
                  </div>
                </div>
                <span className={`st-status-pill ${bot.capabilities.crmSync ? 'is-ok' : 'is-muted'}`}>
                  {bot.capabilities.crmSync ? '已启用' : '未启用'}
                </span>
              </div>
              <div className="bot-inset-row">
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true"><FileText size={15}/></span>
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">报价单证预填</strong>
                    <span className="bot-row-desc">匹配产品库 SKU 与固定术语，生成待人工确认的报价单草稿</span>
                  </div>
                </div>
                <span className={`st-status-pill ${bot.capabilities.orderPrefill ? 'is-ok' : 'is-muted'}`}>
                  {bot.capabilities.orderPrefill ? '已启用' : '未启用'}
                </span>
              </div>
              <div className="bot-inset-row">
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true"><Globe size={15}/></span>
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">浏览器自动化</strong>
                    <span className="bot-row-desc">支持 10 分钟未回复受控自动发送与沉默客户批量激活</span>
                  </div>
                </div>
                <span className={`st-status-pill ${browserAutomationEnabled ? 'is-ok' : 'is-muted'}`}>
                  {browserAutomationEnabled ? '已启用' : '未启用'}
                </span>
              </div>
            </div>

            {/* Builtin & Host Skills Toolbar */}
            <div className="bots-skills-bar">
              <div className="bots-settings-section-title">内置外贸技能</div>
              {desktopState.bridgePresent && (
                <button
                  type="button"
                  className="btn quiet"
                  disabled={skillsBusy}
                  onClick={() => void botDesktopClient.scanHostSkills()}
                >
                  <ArrowsClockwise size={13} aria-hidden="true"/>
                  <span>{skillsBusy ? '扫描中…' : '重新扫描'}</span>
                </button>
              )}
            </div>

            {!desktopState.bridgePresent ? (
              <div className="bot-inset-group">
                <div className="bot-inset-row">
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">仅电脑桌面端可加载技能包</strong>
                    <span className="bot-row-desc">在电脑桌面端打开可勾选内置外贸技能（含 Vela 内置浏览器）与本机扩展技能。</span>
                  </div>
                </div>
              </div>
            ) : (
              <>
                <div className="bot-inset-group">
                  {builtinSkills.length === 0 ? (
                    <div className="bot-inset-row">
                      <div className="bot-row-copy">
                        <strong className="bot-row-title">暂未检测到内置技能包</strong>
                        <span className="bot-row-desc">点击「重新扫描」刷新技能目录。</span>
                      </div>
                    </div>
                  ) : (
                    builtinSkills.map(skill => {
                      const checked = enabledSkillIds.includes(skill.id);
                      return (
                        <label key={skill.id} className="bot-inset-row bot-check-row-item">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={e => handleToggleSkill(skill.id, e.target.checked)}
                          />
                          <div className="bot-row-copy">
                            <div className="bot-row-title-line">
                              <strong className="bot-row-title">{skill.name}</strong>
                              <span className={`st-status-pill ${skill.ready ? 'is-ok' : 'is-warn'}`}>
                                {skill.ready ? '已就绪' : '未就绪'}
                              </span>
                            </div>
                            <span className="bot-row-desc">{skill.description}</span>
                            {skill.dependencyHint && (
                              <span className="bot-row-warn">{skill.dependencyHint}</span>
                            )}
                          </div>
                        </label>
                      );
                    })
                  )}
                </div>

                <div className="bots-settings-section-title">本机扩展技能</div>
                <div className="bot-inset-group">
                  {hostSkills.length === 0 ? (
                    <div className="bot-inset-row">
                      <div className="bot-row-copy">
                        <strong className="bot-row-title">暂未发现本机技能</strong>
                        <span className="bot-row-desc">
                          支持自动扫描本机 ~/.gemini、~/.agents、~/.codex、~/.claude 等技能目录，点击「重新扫描」更新。
                        </span>
                      </div>
                    </div>
                  ) : (
                    hostSkills.map(skill => {
                      const checked = enabledSkillIds.includes(skill.id);
                      return (
                        <label key={skill.id} className="bot-inset-row bot-check-row-item">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={e => handleToggleSkill(skill.id, e.target.checked)}
                          />
                          <div className="bot-row-copy">
                            <div className="bot-row-title-line">
                              <strong className="bot-row-title">{skill.name}</strong>
                              <span className="bot-meta-chip">{skill.sourceAgent}</span>
                              <span className={`st-status-pill ${skill.ready ? 'is-ok' : 'is-warn'}`}>
                                {skill.ready ? '已就绪' : '未安装'}
                              </span>
                            </div>
                            <span className="bot-row-desc">{skill.description}</span>
                            {skill.dependencyHint && (
                              <span className="bot-row-warn">{skill.dependencyHint}</span>
                            )}
                            {skill.requiresFullAccess && (
                              <span className="bot-row-warn">需开启「完全访问」权限模式后可用</span>
                            )}
                          </div>
                        </label>
                      );
                    })
                  )}
                </div>

                {desktopState.skills.error && (
                  <p className="bot-inline-alert is-danger" role="alert">
                    <WarningCircle size={14} aria-hidden="true"/>
                    <span>{desktopState.skills.error}</span>
                  </p>
                )}
              </>
            )}
          </div>
        );
      }

      default:
        return null;
    }
  };

  // Root view summary counts
  const connectorCount = visibleApprovedIds.length;
  const activeSkillCount =
    (bot.capabilities.crmSync ? 1 : 0) +
    (bot.capabilities.orderPrefill ? 1 : 0) +
    (browserAutomationEnabled ? 1 : 0) +
    enabledSkillIds.length;

  return (
    <div ref={rootRef} className="bots-settings-view">
      {breadcrumb}

      <div className="bots-settings-scroll">
        {page ? (
          renderSubpage()
        ) : (
          <div className="bots-settings-pane">
            {/* Identity Card: clickable avatar + inline-editable Bot name */}
            <div className="bots-identity-card">
              <div className="bots-identity-row">
                <button
                  type="button"
                  className="bots-identity-avatar-btn"
                  title="更换图标"
                  aria-label="更换 Bot 图标"
                  aria-expanded={avatarPickerOpen}
                  onClick={() => setAvatarPickerOpen(prev => !prev)}
                >
                  <BotAvatarIcon avatar={bot.avatar} size={20}/>
                </button>
                <div className="bots-identity-name-wrap">
                  {editingName ? (
                    <input
                      type="text"
                      className="bots-inline-rename-input"
                      value={nameDraft}
                      maxLength={60}
                      autoFocus
                      aria-label="Bot 名称"
                      onChange={e => setNameDraft(e.target.value)}
                      onBlur={commitInlineName}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          commitInlineName();
                        } else if (e.key === 'Escape') {
                          e.stopPropagation();
                          setNameDraft(bot.name);
                          setEditingName(false);
                        }
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="bots-identity-name-btn"
                      title="点击编辑名称"
                      onClick={() => {
                        setNameDraft(bot.name);
                        setEditingName(true);
                      }}
                    >
                      <strong>{bot.name}</strong>
                      <NotePencil size={12} className="bots-edit-pencil" aria-hidden="true"/>
                    </button>
                  )}
                </div>
              </div>

              {avatarPickerOpen && (
                <div className="bots-avatar-picker" role="radiogroup" aria-label="选择图标">
                  {BOT_AVATAR_OPTIONS.map(opt => (
                    <button
                      key={opt.key}
                      type="button"
                      role="radio"
                      aria-checked={bot.avatar === opt.key}
                      aria-label={opt.label}
                      title={opt.label}
                      className={`bots-avatar-opt${bot.avatar === opt.key ? ' is-active' : ''}`}
                      onClick={() => {
                        void runUpdate({avatar: opt.key});
                        setAvatarPickerOpen(false);
                      }}
                    >
                      <BotAvatarIcon avatar={opt.key} size={16}/>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Legacy restricted Bot upgrade prompt (hidden once full-access is active) */}
            {!alreadyFullAccess && (
              <div className="bot-inset-group">
                <div className="bot-inset-row bots-full-access-bar">
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">开启全部权限</strong>
                    <span className="bot-row-desc">开放所有工作区功能与自动回复</span>
                  </div>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={saving || savingGrants}
                    onClick={() => void handleEnableAllPermissions()}
                  >
                    {savingGrants ? '开启中…' : '一键开启'}
                  </button>
                </div>
              </div>
            )}

            {/* Group 1 · 智能体 (Agent) */}
            <div className="bots-settings-section-title">智能体</div>
            <div className="bot-inset-group">
              <button
                type="button"
                className="bot-inset-row bot-inset-row-btn"
                onClick={() => setPage('agent')}
              >
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true"><Robot size={15}/></span>
                  <strong className="bot-row-title">智能体与模型</strong>
                </div>
                <div className="bots-row-value-end">
                  <span className="bots-row-val-text">
                    {PROVIDER_META[activeAgent].name} · {activeModelCap.label}
                  </span>
                  <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
                </div>
              </button>

              <button
                type="button"
                className="bot-inset-row bot-inset-row-btn"
                onClick={() => setPage('permissions')}
              >
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true">
                    <PermissionModeIcon mode={activePermissionMode} size={15}/>
                  </span>
                  <strong className="bot-row-title">权限</strong>
                </div>
                <div className="bots-row-value-end">
                  <span className="bots-row-val-text">{activePermissionMeta.label}</span>
                  <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
                </div>
              </button>

              <button
                type="button"
                className="bot-inset-row bot-inset-row-btn"
                onClick={() => setPage('computer')}
              >
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true"><Desktop size={15}/></span>
                  <strong className="bot-row-title">运行位置</strong>
                </div>
                <div className="bots-row-value-end">
                  <span className="bots-row-val-text">
                    {bot.workspacePath ? '自定义目录' : desktopState.bridgePresent ? '本机桌面' : '网页只读'}
                  </span>
                  <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
                </div>
              </button>

              <div className="bot-inset-row">
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true"><Sparkle size={15}/></span>
                  <strong className="bot-row-title">启用</strong>
                </div>
                <label className="bot-switch">
                  <input
                    type="checkbox"
                    checked={!bot.paused}
                    aria-label="启用"
                    onChange={e => void runUpdate({paused: !e.target.checked})}
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>
            </div>

            {/* Group 2 · 灵魂与记忆 (Soul and memory) */}
            <div className="bots-settings-section-title">灵魂与记忆</div>
            <div className="bot-inset-group">
              <button
                type="button"
                className="bot-inset-row bot-inset-row-btn"
                onClick={() => setPage('soul')}
              >
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true"><NotePencil size={15}/></span>
                  <strong className="bot-row-title">灵魂</strong>
                </div>
                <div className="bots-row-value-end">
                  <span className="bots-row-val-text">SOUL.md</span>
                  <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
                </div>
              </button>

              <button
                type="button"
                className="bot-inset-row bot-inset-row-btn"
                onClick={() => setPage('memory')}
              >
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true"><Brain size={15}/></span>
                  <strong className="bot-row-title">记忆</strong>
                </div>
                <div className="bots-row-value-end">
                  <span className="bots-row-val-text">MEMORY.md</span>
                  <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
                </div>
              </button>
            </div>

            {/* Group 3 · 自动化 (Automations & Notifications) */}
            <div className="bots-settings-section-title">自动化</div>
            <div className="bot-inset-group">
              <button
                type="button"
                className="bot-inset-row bot-inset-row-btn"
                onClick={() => setPage('auto-reply')}
              >
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true"><Globe size={15}/></span>
                  <strong className="bot-row-title">自动回复</strong>
                </div>
                <div className="bots-row-value-end">
                  <span className="bots-row-val-text">
                    {!browserAutomationEnabled
                      ? '关闭'
                      : allowChatBrowserReply
                        ? '自动发送'
                        : '已开启'}
                  </span>
                  <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
                </div>
              </button>

              <button
                type="button"
                className="bot-inset-row bot-inset-row-btn"
                onClick={() => setPage('look-around')}
              >
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true"><Eye size={15}/></span>
                  <strong className="bot-row-title">定期巡视</strong>
                </div>
                <div className="bots-row-value-end">
                  <span className="bots-row-val-text">
                    {bot.lookAround?.on ? describeLookAroundEvery(bot.lookAround.every) : '关闭'}
                  </span>
                  <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
                </div>
              </button>

              <button
                type="button"
                className="bot-inset-row bot-inset-row-btn"
                onClick={() => setPage('tidy-up')}
              >
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true"><Clock size={15}/></span>
                  <strong className="bot-row-title">记忆整理</strong>
                </div>
                <div className="bots-row-value-end">
                  <span className="bots-row-val-text">
                    {bot.tidyUp?.on
                      ? `${bot.tidyUp.every === 'weekly' ? '每周' : '每晚'} ${bot.tidyUp.at || '23:00'}`
                      : '关闭'}
                  </span>
                  <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
                </div>
              </button>

              <button
                type="button"
                className="bot-inset-row bot-inset-row-btn"
                onClick={() => setPage('notifications')}
              >
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true"><Bell size={15}/></span>
                  <strong className="bot-row-title">桌面通知</strong>
                </div>
                <div className="bots-row-value-end">
                  <span className="bots-row-val-text">
                    {bot.notifications?.muted ? '免打扰' : '开启'}
                  </span>
                  <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
                </div>
              </button>
            </div>

            {/* Group 4 · 访问 (Access) */}
            <div className="bots-settings-section-title">访问</div>
            <div className="bot-inset-group">
              <button
                type="button"
                className="bot-inset-row bot-inset-row-btn"
                onClick={() => setPage('connectors')}
              >
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true"><PlugsConnected size={15}/></span>
                  <strong className="bot-row-title">连接器</strong>
                </div>
                <div className="bots-row-value-end">
                  <span className="bots-row-val-text bot-tabular">
                    {connectorCount > 0 ? `${connectorCount} 个账号` : alreadyFullAccess ? '全部可用' : '未选账号'}
                  </span>
                  <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
                </div>
              </button>

              <button
                type="button"
                className="bot-inset-row bot-inset-row-btn"
                onClick={() => setPage('tools')}
              >
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true"><Wrench size={15}/></span>
                  <strong className="bot-row-title">工具</strong>
                </div>
                <div className="bots-row-value-end">
                  <span className="bots-row-val-text bot-tabular">
                    {bot.enabledMcpIds.length > 0 ? `${bot.enabledMcpIds.length} 个 MCP` : '内置'}
                  </span>
                  <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
                </div>
              </button>

              <button
                type="button"
                className="bot-inset-row bot-inset-row-btn"
                onClick={() => setPage('skills')}
              >
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true"><BookOpen size={15}/></span>
                  <strong className="bot-row-title">技能</strong>
                </div>
                <div className="bots-row-value-end">
                  <span className="bots-row-val-text bot-tabular">{activeSkillCount} 项</span>
                  <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
                </div>
              </button>
            </div>

            {/* Bottom Delete Bot action */}
            <div className="bots-danger-zone">
              <button
                type="button"
                className="btn quiet is-danger-text"
                onClick={() => setDeleteConfirmOpen(true)}
              >
                <Trash size={14} aria-hidden="true"/>
                <span>删除 Bot…</span>
              </button>
            </div>
          </div>
        )}

        {error && (
          <p className="bot-inline-alert is-danger" role="alert">
            <WarningCircle size={14} aria-hidden="true"/>
            <span>{error}</span>
          </p>
        )}
        {savedTip && <p className="bots-saved-tip" role="status">{savedTip}</p>}
      </div>

      {deleteConfirmOpen && (
        <Modal title={`删除 ${bot.name}`} onClose={() => setDeleteConfirmOpen(false)}>
          <p className="bots-modal-copy">
            删除后，这个 Bot 的对话记录和自动化任务都会一并移除，无法恢复。
          </p>
          <div className="modal-actions">
            <button type="button" className="btn" onClick={() => setDeleteConfirmOpen(false)}>取消</button>
            <button
              type="button"
              className="btn danger"
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                try {
                  await onDeleteBot();
                  setDeleteConfirmOpen(false);
                } catch (err) {
                  setError(readableError(err instanceof Error ? err.message : '', '删除失败，请重试。'));
                } finally {
                  setSaving(false);
                }
              }}
            >
              {saving ? '删除中…' : '确认删除'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

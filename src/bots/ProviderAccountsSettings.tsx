import {useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {
  ArrowSquareOut,
  ArrowsClockwise,
  Briefcase,
  CaretDown,
  CaretUp,
  Check,
  CheckCircle,
  Compass,
  Copy,
  Cpu,
  Desktop,
  DotsSixVertical,
  DotsThree,
  Key,
  MagnifyingGlass,
  MoonStars,
  Planet,
  Plus,
  SlidersHorizontal,
  Sparkle,
  TerminalWindow,
  Users,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import {
  BOT_PROVIDER_IDS,
  type BotProviderAccountInfo,
  type BotProviderAccountUsage,
  type BotProviderId,
  type BotProviderSummary,
} from '../bot-desktop-bridge';
import {DEFAULT_PROVIDER_MODELS, GLM_SITE_URLS, PROVIDER_META} from '../bot-models';
import {botDesktopClient} from '../shared/bot-desktop-client';
import {
  fetchTranslationConfig,
  saveTranslationConfig,
  testTranslationConfig,
  type TranslationApiConfigStatus,
} from '../shared/bots-client';
import {SettingsHeader} from '../shared/SettingsFrame';
import {clearSavedDraft} from '../shared/translation-client';
import {useUnsavedChanges} from '../shared/UnsavedChanges';
import {readableError} from '../shared/ui-errors';
import {
  formatCooldownCountdown,
  formatPrepaidBalanceLabel,
  resolveAccountRemainingPercent,
  resolveUsageHealthTone,
} from './bots-layout';

export function ProviderBrandIcon({provider, size = 16}: {provider: BotProviderId; size?: number}) {
  switch (provider) {
    case 'codex':
      return <TerminalWindow size={size} aria-hidden="true"/>;
    case 'antigravity':
      return <Planet size={size} aria-hidden="true"/>;
    case 'claude':
      return <Sparkle size={size} aria-hidden="true"/>;
    case 'deepseek':
      return <Compass size={size} aria-hidden="true"/>;
    case 'workbuddy':
      return <Briefcase size={size} aria-hidden="true"/>;
    case 'glm':
      return <Cpu size={size} aria-hidden="true"/>;
    case 'kimi':
      return <MoonStars size={size} aria-hidden="true"/>;
  }
}

function buildFallbackProviders(): BotProviderSummary[] {
  return BOT_PROVIDER_IDS.map(id => {
    const meta = PROVIDER_META[id];
    const models = [...DEFAULT_PROVIDER_MODELS[id]];
    return {
      id,
      name: meta.name,
      kind: meta.kind,
      cliInstalled: false,
      cliVersion: null,
      cliHint: meta.cliHint,
      activeAccountId: null,
      accounts: [],
      models,
      defaultModelId: models[0]?.id ?? null,
      site: id === 'glm' ? 'bigmodel' : null,
      baseUrl: meta.defaultBaseUrl,
      loginInProgress: false,
      pendingLoginUrl: null,
      error: '',
    };
  });
}

function mergeProviders(raw: readonly BotProviderSummary[]): BotProviderSummary[] {
  const byId = new Map(raw.map(p => [p.id, p]));
  return buildFallbackProviders().map(fallback => {
    const live = byId.get(fallback.id);
    if (!live) return fallback;
    return {
      ...fallback,
      ...live,
      name: live.name || fallback.name,
      models: live.models?.length ? live.models : fallback.models,
    };
  });
}

function formatPlanLabel(plan: string | null | undefined): string {
  if (!plan) return '';
  const lower = plan.toLowerCase();
  if (lower === 'plus') return 'Plus';
  if (lower === 'pro') return 'Pro';
  if (lower === 'team') return 'Team';
  if (lower === 'enterprise') return 'Enterprise';
  if (lower === 'free') return 'Free';
  return plan;
}

function describeAccountSubtitle(account: BotProviderAccountInfo, nowMs: number): string {
  const parts: string[] = [];
  if (account.email) parts.push(account.email);
  else if (account.maskedKey) parts.push(account.maskedKey);
  const plan = formatPlanLabel(account.plan);
  if (plan) parts.push(plan);
  if (account.site === 'zai') parts.push('Z.AI 国际站');
  else if (account.site === 'bigmodel') parts.push('智谱国内站');
  const cooldown = formatCooldownCountdown(account.cooldownUntil, nowMs);
  if (cooldown) parts.push(cooldown);
  if (account.error) parts.push(account.error);
  if (parts.length > 0) return parts.join(' · ');
  if (account.kind === 'system') {
    return account.loggedIn ? '已复用本机系统默认登录' : '本机系统默认登录（未检测到凭证）';
  }
  return account.loggedIn ? '已就绪' : '待验证';
}

function resolveCollapsedSummary(provider: BotProviderSummary): string {
  const active =
    provider.accounts.find(a => a.active && a.loggedIn) ??
    provider.accounts.find(a => a.id === provider.activeAccountId) ??
    provider.accounts.find(a => a.loggedIn) ??
    null;
  if (!active) return '未配置';
  if (active.kind === 'system') return active.email || '系统默认';
  return active.email || active.maskedKey || active.label || '已配置';
}

function AccountUsageReadout({usage}: {usage: BotProviderAccountUsage | null | undefined}) {
  const remain = resolveAccountRemainingPercent(usage);
  if (remain !== null) {
    const tone = resolveUsageHealthTone(remain);
    const windowLabel = usage?.windowLabel || '每周';
    return (
      <div className="bot-usage-meter" title={usage?.summaryText || `${windowLabel}剩余 ${remain}%`}>
        <span className="bot-usage-window">{windowLabel}</span>
        <span className="bot-usage-track" aria-hidden="true">
          <span
            className={`bot-usage-fill is-${tone}`}
            style={{width: `${remain}%`}}
          />
        </span>
        <span className={`bot-usage-pct is-${tone} bot-tabular`}>剩余 {remain}%</span>
      </div>
    );
  }
  const balance = formatPrepaidBalanceLabel(usage);
  if (balance) {
    return <span className="bot-usage-balance bot-tabular">{balance}</span>;
  }
  if (usage?.summaryText) {
    return <span className="bot-usage-note">{usage.summaryText}</span>;
  }
  return null;
}

function emptyManagedAccountsCopy(provider: BotProviderSummary): string {
  if (provider.id === 'workbuddy') {
    return '本机暂无受管理的 WorkBuddy 账户。若已安装 codebuddy CLI 将自动识别系统登录态，也可点击右上角 + 添加 TokenHub / CodeBuddy API Key。';
  }
  if (provider.kind === 'cli' || provider.kind === 'hybrid') {
    return `本机暂无受管理的 ${provider.name} 账户，Vela 将使用系统默认 ${provider.name} 登录，直到你在此处添加。`;
  }
  return `尚未添加 ${provider.name} API 账户，点击右上角 + 添加密钥即可开始使用。`;
}

export function ProviderAccountsSettings({isAdmin}: {isAdmin: boolean}) {
  const desktopState = useSyncExternalStore(
    botDesktopClient.subscribe,
    botDesktopClient.getSnapshot,
  );
  const providersState = desktopState.providerAccounts;
  const desktopSupported = desktopState.bridgePresent && desktopState.providerAccountsSupported;
  const providersBusy = desktopState.busyAction === 'provider_accounts';

  const providers = useMemo(
    () => mergeProviders(providersState.providers),
    [providersState.providers],
  );

  // Accordion & search state
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedId, setExpandedId] = useState<BotProviderId | null | undefined>(undefined);
  const [addingFor, setAddingFor] = useState<BotProviderId | null>(null);
  const [configuringFor, setConfiguringFor] = useState<BotProviderId | null>(null);
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);

  // Inline rename state
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  // Native HTML5 Drag-and-Drop reorder state
  const [draggingItem, setDraggingItem] = useState<{provider: BotProviderId; accountId: string} | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  // Add Account form state
  const [newAccLabel, setNewAccLabel] = useState('');
  const [newAccKey, setNewAccKey] = useState('');
  const [newAccBaseUrl, setNewAccBaseUrl] = useState('');
  const [newAccSite, setNewAccSite] = useState<'bigmodel' | 'zai'>('bigmodel');
  const [newAccModel, setNewAccModel] = useState('');
  const [accountFormError, setAccountFormError] = useState('');
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Provider Config form state
  const [cfgSite, setCfgSite] = useState<'bigmodel' | 'zai' | 'cn' | 'intl' | 'custom'>('bigmodel');
  const [cfgBaseUrl, setCfgBaseUrl] = useState('');
  const [cfgDefaultModel, setCfgDefaultModel] = useState('');

  // Translation API collapsible card state (preserved 100%)
  const [translationOpen, setTranslationOpen] = useState(true);
  const [config, setConfig] = useState<TranslationApiConfigStatus | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [clearingKey, setClearingKey] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [apiNotice, setApiNotice] = useState<{kind: 'ok' | 'error'; text: string} | null>(null);

  const [nowMs, setNowMs] = useState(() => Date.now());

  const formDirty = isAdmin && config !== null && (
    apiKey.trim().length > 0 ||
    baseUrl.trim() !== (config.baseUrl ?? '') ||
    model.trim() !== (config.model ?? '')
  );
  useUnsavedChanges(formDirty);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (desktopState.bridgePresent) {
      void botDesktopClient.getProviderAccounts();
    }
  }, [desktopState.bridgePresent]);

  // Close row overflow menu on outside click or Escape
  useEffect(() => {
    if (!openMenuKey) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-acc-menu-anchor]')) return;
      setOpenMenuKey(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenuKey(null);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenuKey]);

  useEffect(() => {
    const controller = new AbortController();
    setConfigLoading(true);
    fetchTranslationConfig(controller.signal)
      .then(status => {
        if (controller.signal.aborted) return;
        const normalized: TranslationApiConfigStatus = {
          configured: Boolean(status?.configured),
          baseUrl: typeof status?.baseUrl === 'string' ? status.baseUrl : '',
          model: typeof status?.model === 'string' ? status.model : '',
        };
        setConfig(normalized);
        setBaseUrl(normalized.baseUrl);
        setModel(normalized.model);
      })
      .catch(err => {
        if (controller.signal.aborted) return;
        setApiNotice({
          kind: 'error',
          text: readableError(err instanceof Error ? err.message : '', '暂时无法读取翻译 API 设置，请稍后再试。'),
        });
      })
      .finally(() => {
        if (!controller.signal.aborted) setConfigLoading(false);
      });
    return () => controller.abort();
  }, []);

  // Default expanded provider: first provider with saved/logged-in account, else codex
  const defaultExpandedId: BotProviderId = useMemo(() => {
    const firstConfigured = providers.find(p => p.accounts.some(a => a.loggedIn));
    return firstConfigured?.id ?? 'codex';
  }, [providers]);

  const effectiveExpandedId = expandedId === undefined ? defaultExpandedId : expandedId;

  const trimmedQuery = searchQuery.trim().toLowerCase();
  const visibleProviders = useMemo(() => {
    if (!trimmedQuery) return providers;
    return providers.filter(provider => {
      if (provider.name.toLowerCase().includes(trimmedQuery)) return true;
      if (provider.id.toLowerCase().includes(trimmedQuery)) return true;
      return provider.accounts.some(acc =>
        acc.label.toLowerCase().includes(trimmedQuery) ||
        (acc.email && acc.email.toLowerCase().includes(trimmedQuery)) ||
        (acc.maskedKey && acc.maskedKey.toLowerCase().includes(trimmedQuery)),
      );
    });
  }, [providers, trimmedQuery]);

  const openAddForm = (provider: BotProviderSummary) => {
    setExpandedId(provider.id);
    setConfiguringFor(null);
    setAccountFormError('');
    setNewAccLabel('');
    setNewAccKey('');
    setNewAccSite(provider.site === 'zai' ? 'zai' : 'bigmodel');
    setNewAccBaseUrl(provider.baseUrl || PROVIDER_META[provider.id].defaultBaseUrl || '');
    setNewAccModel(provider.defaultModelId || provider.models[0]?.id || '');
    setAddingFor(prev => (prev === provider.id ? null : provider.id));
  };

  const openConfigPanel = (provider: BotProviderSummary) => {
    setExpandedId(provider.id);
    setAddingFor(null);
    setAccountFormError('');
    setCfgSite(provider.site || (provider.id === 'glm' ? 'bigmodel' : 'custom'));
    setCfgBaseUrl(provider.baseUrl || PROVIDER_META[provider.id].defaultBaseUrl || '');
    setCfgDefaultModel(provider.defaultModelId || provider.models[0]?.id || '');
    setConfiguringFor(prev => (prev === provider.id ? null : provider.id));
  };

  const handleSaveApiAccount = async (provider: BotProviderSummary) => {
    if (!newAccKey.trim()) {
      setAccountFormError('请输入 API Key。');
      return;
    }
    setAccountFormError('');
    const resolvedBaseUrl =
      provider.id === 'glm'
        ? GLM_SITE_URLS[newAccSite].baseUrl
        : (newAccBaseUrl.trim() || PROVIDER_META[provider.id].defaultBaseUrl || undefined);
    const res = await botDesktopClient.saveProviderApiAccount({
      provider: provider.id,
      label: newAccLabel.trim() || undefined,
      apiKey: newAccKey.trim(),
      baseUrl: resolvedBaseUrl,
      ...(provider.id === 'glm' ? {site: newAccSite} : {}),
      ...(newAccModel.trim() ? {defaultModel: newAccModel.trim()} : {}),
    });
    if (res.error) {
      setAccountFormError(res.error);
      return;
    }
    setAddingFor(null);
    setNewAccKey('');
    setNewAccLabel('');
  };

  const handleSaveProviderConfig = async (provider: BotProviderSummary) => {
    const resolvedBaseUrl =
      provider.id === 'glm'
        ? (cfgSite === 'zai' ? GLM_SITE_URLS.zai.baseUrl : GLM_SITE_URLS.bigmodel.baseUrl)
        : (cfgBaseUrl.trim() || undefined);
    await botDesktopClient.updateProviderConfig({
      provider: provider.id,
      ...(provider.id === 'glm' ? {site: cfgSite} : {}),
      ...(resolvedBaseUrl ? {baseUrl: resolvedBaseUrl} : {}),
      ...(cfgDefaultModel.trim() ? {defaultModelId: cfgDefaultModel.trim()} : {}),
    });
    setConfiguringFor(null);
  };

  const handleReorder = (
    providerId: BotProviderId,
    managedAccounts: readonly BotProviderAccountInfo[],
    fromIndex: number,
    toIndex: number,
  ) => {
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex || toIndex >= managedAccounts.length) return;
    const ids = managedAccounts.map(a => a.id);
    const [moved] = ids.splice(fromIndex, 1);
    ids.splice(toIndex, 0, moved);
    void botDesktopClient.reorderProviderAccounts({provider: providerId, accountIds: ids});
  };

  const handleCommitRename = async (providerId: BotProviderId, account: BotProviderAccountInfo) => {
    const trimmed = renameDraft.trim();
    setRenamingKey(null);
    if (!trimmed || trimmed === account.label) return;
    await botDesktopClient.renameProviderAccount({provider: providerId, accountId: account.id, label: trimmed});
  };

  const handleCopyLoginUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      /* ignore clipboard unavailable */
    }
  };

  // Translation API handlers (preserved)
  const handleSaveTranslation = async () => {
    if (!isAdmin || saving || testing || clearingKey) return;
    const submittedKey = apiKey;
    const trimmedKey = submittedKey.trim();
    const trimmedBase = baseUrl.trim();
    const trimmedModel = model.trim();
    setSaving(true);
    setConfirmClear(false);
    setApiNotice(null);
    try {
      const next = await saveTranslationConfig({
        ...(trimmedKey ? {apiKey: trimmedKey} : {}),
        ...(trimmedBase ? {baseUrl: trimmedBase} : {}),
        ...(trimmedModel ? {model: trimmedModel} : {}),
      });
      setConfig(next);
      setBaseUrl(next.baseUrl);
      setModel(next.model);
      setApiKey(current => clearSavedDraft(current, submittedKey));
      setApiNotice({kind: 'ok', text: '翻译 API 设置已保存。'});
    } catch (err) {
      setApiNotice({
        kind: 'error',
        text: readableError(err instanceof Error ? err.message : '', '翻译 API 设置未能保存，请检查参数后重试。'),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestTranslation = async () => {
    if (!isAdmin || saving || testing || clearingKey) return;
    setTesting(true);
    setConfirmClear(false);
    setApiNotice(null);
    try {
      const result = await testTranslationConfig({
        ...(apiKey.trim() ? {apiKey: apiKey.trim()} : {}),
        ...(baseUrl.trim() ? {baseUrl: baseUrl.trim()} : {}),
        ...(model.trim() ? {model: model.trim()} : {}),
      });
      setApiNotice({
        kind: 'ok',
        text: `连接正常 · ${result.model} · ${result.latencyMs} ms`,
      });
    } catch (err) {
      setApiNotice({
        kind: 'error',
        text: readableError(err instanceof Error ? err.message : '', '翻译接口测试未通过，请检查接口地址、模型名称和密钥。'),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleClearKey = async () => {
    if (!isAdmin || saving || testing || clearingKey) return;
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setClearingKey(true);
    setApiNotice(null);
    try {
      const next = await saveTranslationConfig({clearKey: true});
      setConfig(next);
      setApiKey('');
      setConfirmClear(false);
      setApiNotice({kind: 'ok', text: '已清除翻译 API 密钥。'});
    } catch (err) {
      setApiNotice({
        kind: 'error',
        text: readableError(err instanceof Error ? err.message : '', '未能清除密钥，请稍后再试。'),
      });
    } finally {
      setClearingKey(false);
    }
  };

  const lockTranslationInputs = saving || testing || clearingKey;

  return (
    <section className="panel bot-settings-panel bot-accounts-pane">
      <SettingsHeader
        title="AI 账户"
        help="管理 7 家 AI 提供商的本机登录与 API 账户，支持配额耗尽自动切换，并在下方统一配置外贸翻译 API。"
      />

      {!desktopState.bridgePresent && (
        <div className="bot-accounts-card bot-web-notice" role="status">
          <div className="bot-row-lead">
            <span className="bot-row-icon" aria-hidden="true">
              <Desktop size={16}/>
            </span>
            <div className="bot-row-copy">
              <strong className="bot-row-title">仅电脑桌面端可管理本机 AI 提供商账户</strong>
              <span className="bot-row-desc">
                浏览器模式可查看说明与管理下方外贸翻译 API；登录 Codex、Antigravity、Claude 等账户请在桌面客户端打开。
              </span>
            </div>
          </div>
          <span className="st-status-pill is-muted">浏览器模式</span>
        </div>
      )}

      {/* 1. Automatic Account Switching Card (Orca AccountsPane top card) */}
      <div className="bot-accounts-card bot-autoswitch-card">
        <div className="bot-autoswitch-copy">
          <div className="bot-autoswitch-title-row">
            <strong className="bot-autoswitch-title">自动切换账户</strong>
            <span className="bot-beta-pill">测试版</span>
          </div>
          <p className="bot-autoswitch-desc">
            {providersState.autoSwitchEnabled
              ? '拖动已保存的账户调整优先级顺序。已暂停的账户仍可手动切换。'
              : '当某个账户达到用量限制时，自动尝试优先级列表中的下一个可用账户。'}
          </p>
        </div>
        <label className="bot-switch">
          <input
            type="checkbox"
            checked={providersState.autoSwitchEnabled}
            disabled={!desktopSupported || providersBusy}
            aria-label="自动切换账户"
            onChange={e => void botDesktopClient.setAutoSwitchEnabled(e.target.checked)}
          />
          <span className="bot-switch-track" aria-hidden="true"/>
        </label>
      </div>

      {/* 2. Search & Refresh Bar */}
      <div className="bot-accounts-toolbar">
        <div className="bot-accounts-search">
          <MagnifyingGlass size={14} className="bot-accounts-search-icon" aria-hidden="true"/>
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            placeholder="搜索所有提供商和账户"
            aria-label="搜索所有提供商和账户"
            onChange={e => setSearchQuery(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape' && searchQuery) {
                e.preventDefault();
                setSearchQuery('');
              }
            }}
          />
          {searchQuery && (
            <button
              type="button"
              className="bot-accounts-search-clear"
              aria-label="清除搜索"
              onClick={() => {
                setSearchQuery('');
                searchInputRef.current?.focus();
              }}
            >
              <X size={13} aria-hidden="true"/>
            </button>
          )}
        </div>
        <button
          type="button"
          className="bot-accounts-refresh-btn"
          aria-label="刷新所有提供商账号与用量"
          title="刷新所有提供商账号与用量"
          disabled={!desktopSupported || providersBusy}
          onClick={() => void botDesktopClient.refreshProviderAccounts()}
        >
          <ArrowsClockwise size={15} className={providersBusy ? 'bots-spin' : undefined} aria-hidden="true"/>
        </button>
      </div>

      {providersState.error && (
        <p className="bot-inline-alert is-danger" role="alert">
          <WarningCircle size={15} aria-hidden="true"/>
          <span>{providersState.error}</span>
        </p>
      )}

      {/* 3. Unified Rounded Accordion Container for all 7 Providers */}
      {visibleProviders.length === 0 ? (
        <div className="bot-accounts-search-empty" role="status">
          <p>没有匹配「{searchQuery.trim()}」的提供商或账户</p>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setSearchQuery('');
              searchInputRef.current?.focus();
            }}
          >
            清除搜索
          </button>
        </div>
      ) : (
        <div className="bot-provider-accordion" role="list" aria-label="AI 提供商列表">
          {visibleProviders.map(provider => {
            const isOpen = trimmedQuery ? true : effectiveExpandedId === provider.id;
            const managedAccounts = provider.accounts.filter(a => a.kind !== 'system');
            const systemAccount = provider.accounts.find(a => a.kind === 'system') ?? null;
            const activeAccount =
              provider.accounts.find(a => a.active) ??
              provider.accounts.find(a => a.id === provider.activeAccountId) ??
              provider.accounts.find(a => a.loggedIn) ??
              null;
            const accountCount = managedAccounts.length;
            const showAdd = addingFor === provider.id;
            const showConfig = configuringFor === provider.id;

            return (
              <div
                key={provider.id}
                role="listitem"
                className={`bot-provider-section${isOpen ? ' is-open' : ''}`}
              >
                {/* 4-column aligned provider header */}
                <div className="bot-provider-head">
                  <button
                    type="button"
                    className="bot-provider-head-trigger"
                    aria-expanded={isOpen}
                    onClick={() => setExpandedId(effectiveExpandedId === provider.id ? null : provider.id)}
                  >
                    {/* Col 1: Icon + Name + Users N */}
                    <span className="bot-provider-col-id">
                      <span className="bot-provider-icon" aria-hidden="true">
                        <ProviderBrandIcon provider={provider.id} size={16}/>
                      </span>
                      <span className="bot-provider-name">{provider.name}</span>
                      <span className="bot-provider-count bot-tabular" title={`已保存 ${accountCount} 个受管理账户`}>
                        <Users size={12} aria-hidden="true"/>
                        <span>{accountCount}</span>
                      </span>
                    </span>

                    {/* Col 2: Collapsed center summary */}
                    <span className="bot-provider-col-summary">
                      {!isOpen ? resolveCollapsedSummary(provider) : ''}
                    </span>

                    {/* Col 3: Collapsed usage / prepaid balance */}
                    <span className="bot-provider-col-usage">
                      {!isOpen && activeAccount?.usage ? (
                        <AccountUsageReadout usage={activeAccount.usage}/>
                      ) : null}
                    </span>
                  </button>

                  {/* Col 4: Action icon buttons (+, sliders, caret) */}
                  <div className="bot-provider-col-actions">
                    <button
                      type="button"
                      className={`bot-provider-icon-btn${showAdd ? ' is-active' : ''}`}
                      aria-label={`添加 ${provider.name} 账户`}
                      title={`添加 ${provider.name} 账户`}
                      disabled={!desktopSupported}
                      onClick={e => {
                        e.stopPropagation();
                        openAddForm(provider);
                      }}
                    >
                      <Plus size={14} aria-hidden="true"/>
                    </button>
                    <button
                      type="button"
                      className={`bot-provider-icon-btn${showConfig ? ' is-active' : ''}`}
                      aria-label={`${provider.name} 提供商设置`}
                      title={`${provider.name} 提供商设置`}
                      disabled={!desktopSupported}
                      onClick={e => {
                        e.stopPropagation();
                        openConfigPanel(provider);
                      }}
                    >
                      <SlidersHorizontal size={14} aria-hidden="true"/>
                    </button>
                    <button
                      type="button"
                      className="bot-provider-icon-btn"
                      aria-label={isOpen ? `收起 ${provider.name}` : `展开 ${provider.name}`}
                      onClick={() => setExpandedId(effectiveExpandedId === provider.id ? null : provider.id)}
                    >
                      {isOpen ? <CaretUp size={14} aria-hidden="true"/> : <CaretDown size={14} aria-hidden="true"/>}
                    </button>
                  </div>
                </div>

                {/* Expanded Body */}
                {isOpen && (
                  <div className="bot-provider-body">
                    {/* Pending CLI browser login notice */}
                    {provider.loginInProgress && (
                      <div className="bot-login-pending" role="status">
                        <div className="bot-login-pending-copy">
                          <strong>正在等待浏览器完成 {provider.name} 登录…</strong>
                          <span>完成授权后会自动识别账号并刷新列表。</span>
                          {provider.pendingLoginUrl && (
                            <code className="bot-mono bot-login-url">{provider.pendingLoginUrl}</code>
                          )}
                        </div>
                        <div className="bot-inline-actions">
                          {provider.pendingLoginUrl && (
                            <>
                              <button
                                type="button"
                                className="btn"
                                onClick={() => void botDesktopClient.openExternalUrl(provider.pendingLoginUrl!)}
                              >
                                <ArrowSquareOut size={14} aria-hidden="true"/>
                                <span>浏览器打开</span>
                              </button>
                              <button
                                type="button"
                                className="btn quiet"
                                onClick={() => void handleCopyLoginUrl(provider.pendingLoginUrl!)}
                              >
                                {copiedUrl ? <Check size={14} aria-hidden="true"/> : <Copy size={14} aria-hidden="true"/>}
                                <span>{copiedUrl ? '已复制' : '复制链接'}</span>
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            className="btn quiet"
                            onClick={() => void botDesktopClient.cancelProviderCliLogin({provider: provider.id})}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Inline Provider Config Drawer (SlidersHorizontal) */}
                    {showConfig && (
                      <div className="bot-provider-subpanel">
                        <div className="bot-provider-subpanel-head">
                          <strong>{provider.name} 提供商设置</strong>
                          <button
                            type="button"
                            className="bot-provider-icon-btn"
                            aria-label="关闭提供商设置"
                            onClick={() => setConfiguringFor(null)}
                          >
                            <X size={13} aria-hidden="true"/>
                          </button>
                        </div>

                        {provider.id === 'glm' && (
                          <div className="bot-site-picker" role="radiogroup" aria-label="选择智谱站点">
                            {(['bigmodel', 'zai'] as const).map(siteKey => (
                              <button
                                key={siteKey}
                                type="button"
                                role="radio"
                                aria-checked={cfgSite === siteKey}
                                className={`bot-site-opt${cfgSite === siteKey ? ' is-active' : ''}`}
                                onClick={() => {
                                  setCfgSite(siteKey);
                                  setCfgBaseUrl(GLM_SITE_URLS[siteKey].baseUrl);
                                }}
                              >
                                <span>{GLM_SITE_URLS[siteKey].label}</span>
                              </button>
                            ))}
                          </div>
                        )}

                        {(provider.kind === 'api' || provider.kind === 'hybrid') && provider.id !== 'glm' && (
                          <label className="form-field">
                            <span>自定义 Base URL（可选）</span>
                            <input
                              type="url"
                              spellCheck={false}
                              value={cfgBaseUrl}
                              onChange={e => setCfgBaseUrl(e.target.value)}
                              placeholder={PROVIDER_META[provider.id].defaultBaseUrl || 'https://...'}
                            />
                          </label>
                        )}

                        <label className="form-field">
                          <span>默认模型</span>
                          <select
                            value={cfgDefaultModel}
                            onChange={e => setCfgDefaultModel(e.target.value)}
                          >
                            {provider.models.map(m => (
                              <option key={m.id} value={m.id}>
                                {m.label}（{m.id}）
                              </option>
                            ))}
                          </select>
                        </label>

                        {provider.cliHint && (
                          <p className="bot-provider-cli-hint">
                            本机 CLI：{provider.cliInstalled ? `已安装${provider.cliVersion ? ` (${provider.cliVersion})` : ''}` : `未检测到，可运行 ${provider.cliHint}`}
                          </p>
                        )}

                        <div className="bot-inline-actions">
                          <button
                            type="button"
                            className="btn primary"
                            disabled={providersBusy}
                            onClick={() => void handleSaveProviderConfig(provider)}
                          >
                            保存配置
                          </button>
                          <button
                            type="button"
                            className="btn quiet"
                            onClick={() => setConfiguringFor(null)}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Inline Add Account Panel (+) */}
                    {showAdd && (
                      <div className="bot-provider-subpanel">
                        <div className="bot-provider-subpanel-head">
                          <strong>添加 {provider.name} 账户</strong>
                          <button
                            type="button"
                            className="bot-provider-icon-btn"
                            aria-label="关闭添加表单"
                            onClick={() => setAddingFor(null)}
                          >
                            <X size={13} aria-hidden="true"/>
                          </button>
                        </div>

                        {provider.kind === 'cli' ? (
                          <div className="bot-add-cli-box">
                            <label className="form-field">
                              <span>账户备注名（可选）</span>
                              <input
                                type="text"
                                value={newAccLabel}
                                maxLength={48}
                                placeholder={`例如：主力 ${provider.name} / 备用号`}
                                onChange={e => setNewAccLabel(e.target.value)}
                              />
                            </label>
                            <div className="bot-inline-actions">
                              <button
                                type="button"
                                className="btn primary"
                                disabled={providersBusy || provider.loginInProgress}
                                onClick={() => {
                                  void botDesktopClient.startProviderCliLogin({
                                    provider: provider.id,
                                    createNew: true,
                                    label: newAccLabel.trim() || undefined,
                                  });
                                  setAddingFor(null);
                                }}
                              >
                                浏览器登录并保存
                              </button>
                              <button
                                type="button"
                                className="btn quiet"
                                onClick={() => setAddingFor(null)}
                              >
                                取消
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="bot-add-api-box">
                            {provider.kind === 'hybrid' && (
                              <div className="bot-hybrid-cli-row">
                                <span className="bot-row-desc">
                                  {provider.cliInstalled
                                    ? `检测到本机 ${provider.name} CLI，可直接发起浏览器登录，或在下方添加 API Key。`
                                    : `可填写 API Key，或先安装 CLI (${provider.cliHint}) 后复用本机登录。`}
                                </span>
                                {provider.cliInstalled && (
                                  <button
                                    type="button"
                                    className="btn"
                                    disabled={providersBusy || provider.loginInProgress}
                                    onClick={() => {
                                      void botDesktopClient.startProviderCliLogin({
                                        provider: provider.id,
                                        createNew: true,
                                        label: newAccLabel.trim() || undefined,
                                      });
                                      setAddingFor(null);
                                    }}
                                  >
                                    CLI 浏览器登录
                                  </button>
                                )}
                              </div>
                            )}

                            {provider.id === 'glm' && (
                              <div className="bot-site-picker" role="radiogroup" aria-label="站点">
                                {(['bigmodel', 'zai'] as const).map(siteKey => (
                                  <button
                                    key={siteKey}
                                    type="button"
                                    role="radio"
                                    aria-checked={newAccSite === siteKey}
                                    className={`bot-site-opt${newAccSite === siteKey ? ' is-active' : ''}`}
                                    onClick={() => {
                                      setNewAccSite(siteKey);
                                      setNewAccBaseUrl(GLM_SITE_URLS[siteKey].baseUrl);
                                    }}
                                  >
                                    <span>{GLM_SITE_URLS[siteKey].label}</span>
                                  </button>
                                ))}
                              </div>
                            )}

                            <div className="form-grid two">
                              <label className="form-field">
                                <span>账户备注</span>
                                <input
                                  type="text"
                                  maxLength={48}
                                  value={newAccLabel}
                                  onChange={e => setNewAccLabel(e.target.value)}
                                  placeholder={`例如：${provider.name} 主账号`}
                                />
                              </label>
                              <label className="form-field">
                                <span>API Key</span>
                                <input
                                  type="password"
                                  autoComplete="new-password"
                                  spellCheck={false}
                                  value={newAccKey}
                                  onChange={e => {
                                    setNewAccKey(e.target.value);
                                    setAccountFormError('');
                                  }}
                                  placeholder="输入 API Key…"
                                />
                              </label>
                            </div>

                            {provider.id !== 'glm' && (
                              <label className="form-field">
                                <span>Base URL（可选）</span>
                                <input
                                  type="url"
                                  spellCheck={false}
                                  value={newAccBaseUrl}
                                  onChange={e => setNewAccBaseUrl(e.target.value)}
                                  placeholder={PROVIDER_META[provider.id].defaultBaseUrl || 'https://...'}
                                />
                              </label>
                            )}

                            {accountFormError && (
                              <p className="bot-inline-alert is-danger" role="alert">
                                <WarningCircle size={14} aria-hidden="true"/>
                                <span>{accountFormError}</span>
                              </p>
                            )}

                            <div className="bot-inline-actions">
                              <button
                                type="button"
                                className="btn primary"
                                disabled={providersBusy || !newAccKey.trim()}
                                onClick={() => void handleSaveApiAccount(provider)}
                              >
                                保存账户
                              </button>
                              <button
                                type="button"
                                className="btn quiet"
                                onClick={() => void botDesktopClient.openExternalUrl(PROVIDER_META[provider.id].consoleUrl)}
                              >
                                <ArrowSquareOut size={13} aria-hidden="true"/>
                                <span>获取密钥</span>
                              </button>
                              <button
                                type="button"
                                className="btn quiet"
                                onClick={() => setAddingFor(null)}
                              >
                                取消
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Managed accounts list (draggable priority queue) */}
                    {managedAccounts.length === 0 ? (
                      <div className="bot-provider-empty-box">
                        <span>{emptyManagedAccountsCopy(provider)}</span>
                      </div>
                    ) : (
                      <div className="bot-account-rows">
                        {managedAccounts.map((account, index) => {
                          const rowKey = `${provider.id}:${account.id}`;
                          const isDragging =
                            draggingItem?.provider === provider.id &&
                            draggingItem.accountId === account.id;
                          const isDragOver =
                            draggingItem?.provider === provider.id &&
                            dragOverId === account.id &&
                            !isDragging;
                          const isRenaming = renamingKey === rowKey;
                          const menuOpen = openMenuKey === rowKey;

                          return (
                            <div
                              key={account.id}
                              draggable={desktopSupported && managedAccounts.length > 1 && !isRenaming}
                              onDragStart={e => {
                                setDraggingItem({provider: provider.id, accountId: account.id});
                                e.dataTransfer.effectAllowed = 'move';
                                e.dataTransfer.setData('text/plain', account.id);
                              }}
                              onDragOver={e => {
                                if (draggingItem?.provider !== provider.id) return;
                                e.preventDefault();
                                e.dataTransfer.dropEffect = 'move';
                                if (dragOverId !== account.id) setDragOverId(account.id);
                              }}
                              onDragLeave={() => {
                                if (dragOverId === account.id) setDragOverId(null);
                              }}
                              onDrop={e => {
                                e.preventDefault();
                                if (draggingItem?.provider === provider.id) {
                                  const fromIdx = managedAccounts.findIndex(a => a.id === draggingItem.accountId);
                                  if (fromIdx >= 0 && fromIdx !== index) {
                                    handleReorder(provider.id, managedAccounts, fromIdx, index);
                                  }
                                }
                                setDraggingItem(null);
                                setDragOverId(null);
                              }}
                              onDragEnd={() => {
                                setDraggingItem(null);
                                setDragOverId(null);
                              }}
                              className={`bot-account-row${account.active ? ' is-active' : ''}${account.paused ? ' is-paused' : ''}${isDragging ? ' is-dragging' : ''}${isDragOver ? ' is-drag-over' : ''}`}
                            >
                              {managedAccounts.length > 1 && (
                                <span
                                  className="bot-account-drag-handle"
                                  title="拖动调整自动切换优先级"
                                  aria-hidden="true"
                                >
                                  <DotsSixVertical size={14}/>
                                </span>
                              )}

                              <div className="bot-account-main">
                                <div className="bot-account-title-line">
                                  {isRenaming ? (
                                    <input
                                      type="text"
                                      className="bots-inline-rename-input"
                                      value={renameDraft}
                                      maxLength={48}
                                      autoFocus
                                      onChange={e => setRenameDraft(e.target.value)}
                                      onBlur={() => void handleCommitRename(provider.id, account)}
                                      onKeyDown={e => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          void handleCommitRename(provider.id, account);
                                        } else if (e.key === 'Escape') {
                                          setRenamingKey(null);
                                        }
                                      }}
                                    />
                                  ) : (
                                    <strong className="bot-account-name">{account.label}</strong>
                                  )}
                                  {account.active && (
                                    <span className="bot-active-badge">当前使用</span>
                                  )}
                                  {account.paused && (
                                    <span className="bot-paused-badge">已暂停</span>
                                  )}
                                </div>
                                <span className="bot-account-sub">
                                  {describeAccountSubtitle(account, nowMs)}
                                </span>
                              </div>

                              <div className="bot-account-end">
                                <AccountUsageReadout usage={account.usage}/>
                                <div className="bots-menu-anchor" data-acc-menu-anchor="">
                                  <button
                                    type="button"
                                    className="bot-provider-icon-btn"
                                    aria-label={`${account.label} 更多操作`}
                                    aria-expanded={menuOpen}
                                    disabled={!desktopSupported}
                                    onClick={() => setOpenMenuKey(prev => (prev === rowKey ? null : rowKey))}
                                  >
                                    <DotsThree size={16} aria-hidden="true"/>
                                  </button>
                                  {menuOpen && (
                                    <div className="bots-dropdown-menu" role="menu">
                                      {!account.active && (
                                        <button
                                          type="button"
                                          role="menuitem"
                                          onClick={() => {
                                            setOpenMenuKey(null);
                                            void botDesktopClient.selectProviderAccount({
                                              provider: provider.id,
                                              accountId: account.id,
                                            });
                                          }}
                                        >
                                          切换使用
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => {
                                          setOpenMenuKey(null);
                                          setRenamingKey(rowKey);
                                          setRenameDraft(account.label);
                                        }}
                                      >
                                        重命名
                                      </button>
                                      <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => {
                                          setOpenMenuKey(null);
                                          void botDesktopClient.togglePauseProviderAccount({
                                            provider: provider.id,
                                            accountId: account.id,
                                            paused: !account.paused,
                                          });
                                        }}
                                      >
                                        {account.paused ? '恢复自动切换' : '暂停自动切换'}
                                      </button>
                                      {index > 0 && (
                                        <button
                                          type="button"
                                          role="menuitem"
                                          onClick={() => {
                                            setOpenMenuKey(null);
                                            handleReorder(provider.id, managedAccounts, index, index - 1);
                                          }}
                                        >
                                          上移优先级
                                        </button>
                                      )}
                                      {index < managedAccounts.length - 1 && (
                                        <button
                                          type="button"
                                          role="menuitem"
                                          onClick={() => {
                                            setOpenMenuKey(null);
                                            handleReorder(provider.id, managedAccounts, index, index + 1);
                                          }}
                                        >
                                          下移优先级
                                        </button>
                                      )}
                                      {account.kind === 'managed_cli' && (
                                        <button
                                          type="button"
                                          role="menuitem"
                                          onClick={() => {
                                            setOpenMenuKey(null);
                                            void botDesktopClient.startProviderCliLogin({
                                              provider: provider.id,
                                              accountId: account.id,
                                            });
                                          }}
                                        >
                                          重新登录
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        role="menuitem"
                                        className="is-danger"
                                        onClick={() => {
                                          setOpenMenuKey(null);
                                          void botDesktopClient.removeProviderAccount({
                                            provider: provider.id,
                                            accountId: account.id,
                                          });
                                        }}
                                      >
                                        移除
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* System default row for CLI / hybrid providers */}
                    {(provider.kind === 'cli' || provider.kind === 'hybrid') && (
                      <div className={`bot-account-row is-system${systemAccount?.active ? ' is-active' : ''}`}>
                        <div className="bot-account-main">
                          <div className="bot-account-title-line">
                            <strong className="bot-account-name">系统默认</strong>
                            {systemAccount?.active && (
                              <span className="bot-active-badge">当前使用</span>
                            )}
                          </div>
                          <span className="bot-account-sub">
                            {systemAccount
                              ? describeAccountSubtitle(systemAccount, nowMs)
                              : provider.cliInstalled
                                ? `将复用本机默认 ${provider.name} CLI 登录`
                                : `未检测到本机 ${provider.name} CLI${provider.cliHint ? `（${provider.cliHint}）` : ''}`}
                          </span>
                        </div>
                        <div className="bot-account-end">
                          {systemAccount?.usage && <AccountUsageReadout usage={systemAccount.usage}/>}
                          {desktopSupported && systemAccount && !systemAccount.active && systemAccount.loggedIn && (
                            <button
                              type="button"
                              className="btn quiet"
                              disabled={providersBusy}
                              onClick={() =>
                                void botDesktopClient.selectProviderAccount({
                                  provider: provider.id,
                                  accountId: systemAccount.id,
                                })
                              }
                            >
                              切换
                            </button>
                          )}
                          {desktopSupported && provider.cliInstalled && (!systemAccount || !systemAccount.loggedIn) && (
                            <button
                              type="button"
                              className="btn quiet"
                              disabled={providersBusy || provider.loginInProgress}
                              onClick={() =>
                                void botDesktopClient.startProviderCliLogin({
                                  provider: provider.id,
                                  accountId: systemAccount?.id || 'system',
                                })
                              }
                            >
                              登录
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {provider.error && (
                      <p className="bot-inline-alert is-danger" role="alert">
                        <WarningCircle size={14} aria-hidden="true"/>
                        <span>{provider.error}</span>
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 4. Bottom Standalone Collapsible Card: Foreign Trade Translation API (preserved 100%) */}
      <div className="bot-accounts-card bot-translation-card">
        <button
          type="button"
          className="bot-translation-card-head"
          aria-expanded={translationOpen}
          onClick={() => setTranslationOpen(prev => !prev)}
        >
          <div className="bot-row-lead">
            <span className="bot-row-icon" aria-hidden="true">
              <Key size={15}/>
            </span>
            <div className="bot-row-copy">
              <strong className="bot-row-title">外贸翻译 API</strong>
              <span className="bot-row-desc">
                单据多语言翻译与客户聊天翻译统一使用此 OpenAI 兼容接口。
              </span>
            </div>
          </div>
          <div className="bot-translation-card-end">
            <span
              className={`st-status-pill ${
                configLoading ? 'is-muted' : config?.configured ? 'is-ok' : 'is-warn'
              }`}
              role="status"
            >
              {configLoading
                ? '正在读取…'
                : config?.configured
                  ? `已配置 · ${config.model}`
                  : '未配置'}
            </span>
            {translationOpen ? <CaretUp size={14} aria-hidden="true"/> : <CaretDown size={14} aria-hidden="true"/>}
          </div>
        </button>

        {translationOpen && (
          <div className="bot-translation-card-body">
            {isAdmin ? (
              <div className="bot-api-form">
                <label className="form-field">
                  <span>接口地址 (Base URL)</span>
                  <input
                    type="url"
                    spellCheck={false}
                    disabled={lockTranslationInputs}
                    value={baseUrl}
                    onChange={e => {
                      setBaseUrl(e.target.value);
                      setApiNotice(null);
                    }}
                    placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1"
                  />
                </label>

                <div className="form-grid two">
                  <label className="form-field">
                    <span>API Key</span>
                    <input
                      type="password"
                      autoComplete="new-password"
                      spellCheck={false}
                      disabled={lockTranslationInputs}
                      value={apiKey}
                      onChange={e => {
                        setApiKey(e.target.value);
                        setApiNotice(null);
                      }}
                      placeholder={config?.configured ? '已保存，留空保留现有密钥' : '输入 sk-... 密钥'}
                    />
                  </label>

                  <label className="form-field">
                    <span>模型名称</span>
                    <input
                      type="text"
                      spellCheck={false}
                      disabled={lockTranslationInputs}
                      value={model}
                      onChange={e => {
                        setModel(e.target.value);
                        setApiNotice(null);
                      }}
                      placeholder="qwen3.7-flash"
                    />
                  </label>
                </div>

                <div className="row-actions">
                  <button
                    type="button"
                    className="btn primary"
                    disabled={lockTranslationInputs || configLoading || (!formDirty && Boolean(config?.configured))}
                    onClick={() => void handleSaveTranslation()}
                  >
                    {saving ? '正在保存…' : '保存设置'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={lockTranslationInputs || configLoading || (!config?.configured && !apiKey.trim())}
                    onClick={() => void handleTestTranslation()}
                  >
                    {testing ? '正在测试…' : '测试连接'}
                  </button>
                  {config?.configured && (
                    <button
                      type="button"
                      className={`btn quiet${confirmClear ? ' is-danger-text' : ''}`}
                      disabled={lockTranslationInputs}
                      onClick={() => void handleClearKey()}
                    >
                      {clearingKey ? '正在清除…' : confirmClear ? '确认清除密钥' : '清除密钥'}
                    </button>
                  )}
                  {confirmClear && !clearingKey && (
                    <button
                      type="button"
                      className="btn quiet"
                      onClick={() => setConfirmClear(false)}
                    >
                      取消
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="bot-inset-group">
                <div className="bot-inset-row">
                  <div className="bot-row-lead">
                    <span className="bot-row-icon" aria-hidden="true">
                      <Key size={15}/>
                    </span>
                    <div className="bot-row-copy">
                      <strong className="bot-row-title">
                        {config?.configured ? `已配置（${config.model}）` : '尚未配置翻译 API'}
                      </strong>
                      <span className="bot-row-desc">
                        {config?.configured
                          ? `接口地址：${config.baseUrl}`
                          : '请联系管理员在工作区设置中填写翻译 API 密钥。'}
                      </span>
                    </div>
                  </div>
                  <span className={`st-status-pill ${config?.configured ? 'is-ok' : 'is-muted'}`}>
                    {config?.configured ? '可用' : '仅管理员可配置'}
                  </span>
                </div>
              </div>
            )}

            {apiNotice && (
              <p
                className={`bot-inline-alert ${apiNotice.kind === 'ok' ? 'is-ok' : 'is-danger'}`}
                role={apiNotice.kind === 'error' ? 'alert' : 'status'}
              >
                {apiNotice.kind === 'ok' ? (
                  <CheckCircle size={15} className="bot-icon-ok" aria-hidden="true"/>
                ) : (
                  <WarningCircle size={15} className="bot-icon-danger" aria-hidden="true"/>
                )}
                <span>{apiNotice.text}</span>
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

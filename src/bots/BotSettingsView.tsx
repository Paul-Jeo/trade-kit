import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  Bell,
  BellSlash,
  BookOpen,
  Brain,
  Briefcase,
  CaretLeft,
  CaretRight,
  ChatCircleText,
  Check,
  Desktop,
  Eye,
  FileText,
  Globe,
  Moon,
  NotePencil,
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
  BOT_DEFAULT_LOCAL_TIME,
  BOT_MAX_APPROVED_ACCOUNTS,
  isValidBotLocalTime,
  type BotAttachmentMode,
  type BotAvatarKey,
  type BotLookAroundSetting,
  type BotMeResponse,
  type BotNotificationSettings,
  type BotPolicy,
  type BotPolicyPatch,
  type BotProfile,
  type BotTidyUpSetting,
} from '../bot-types';
import {
  BOT_PROVIDER_IDS,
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
import {
  botDesktopClient,
  resolveBotSurfaceMode,
  type BotDesktopClientState,
} from '../shared/bot-desktop-client';
import {
  dispatchBotsInvalidate,
  patchBotPolicy,
  type BotProfileUpdatePatch,
} from '../shared/bots-client';
import {Modal} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  describeBotPlatform,
  filterVisibleApprovedAccountIds,
  listNewlyApprovedAccountIds,
  requiresConsentConfirmation,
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
  | 'look-around'
  | 'tidy-up'
  | 'soul'
  | 'memory'
  | 'connectors'
  | 'tools'
  | 'skills';

const SUBPAGE_TITLES: Readonly<Record<Exclude<SettingsSubpageId, null>, string>> = {
  agent: '智能体与模型',
  permissions: '权限',
  computer: '运行位置',
  'look-around': '巡视',
  'tidy-up': '整理记忆',
  soul: '灵魂',
  memory: '记忆',
  connectors: '连接器',
  tools: '工具',
  skills: '技能',
};

const DEFAULT_LOOK_AROUND: BotLookAroundSetting = {
  on: false,
  every: '4h',
  weekdaysOnly: true,
  focus: '',
};

const DEFAULT_TIDY_UP: BotTidyUpSetting = {
  on: false,
  every: 'night',
  at: '02:00',
};

const DEFAULT_NOTIFICATIONS: BotNotificationSettings = {
  muted: false,
  onFinish: true,
  onNeedYou: true,
};

function lookAroundSummary(setting: BotLookAroundSetting): string {
  if (!setting.on) return '关闭';
  const freq = setting.every === '2h' ? '每 2 小时' : setting.every === '4h' ? '每 4 小时' : '每天';
  return setting.weekdaysOnly ? `${freq} · 工作日` : freq;
}

function tidyUpSummary(setting: BotTidyUpSetting): string {
  if (!setting.on) return '关闭';
  return setting.every === 'weekly' ? `每 7 天 ${setting.at}` : `每天 ${setting.at}`;
}

export interface BotSettingsViewProps {
  bot: BotProfile;
  me: BotMeResponse | null;
  desktopState: BotDesktopClientState;
  onUpdateBot: (patch: BotProfileUpdatePatch) => Promise<void>;
  onDeleteBot: () => Promise<void>;
  onPolicySaved: (policy: BotPolicy) => void;
  onReloadMe: () => Promise<void>;
  onExit?: () => void;
  onTidyMemoryNow?: () => void;
}

export function BotSettingsView({
  bot,
  me,
  desktopState,
  onUpdateBot,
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
  const [soulDraft, setSoulDraft] = useState(bot.soul);
  const [memoryDraft, setMemoryDraft] = useState(bot.memory);
  const [lookFocusDraft, setLookFocusDraft] = useState(bot.lookAround?.focus ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedTip, setSavedTip] = useState('');
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const lookAround: BotLookAroundSetting = useMemo(
    () => ({...DEFAULT_LOOK_AROUND, ...(bot.lookAround ?? {})}),
    [bot.lookAround],
  );
  const tidyUp: BotTidyUpSetting = useMemo(
    () => ({...DEFAULT_TIDY_UP, ...(bot.tidyUp ?? {})}),
    [bot.tidyUp],
  );
  const notifications: BotNotificationSettings = useMemo(
    () => ({...DEFAULT_NOTIFICATIONS, ...(bot.notifications ?? {})}),
    [bot.notifications],
  );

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
  const activeModelCap = useMemo(
    () => findProviderModel(activeAgent, bot.model, activeProviderSummary?.models),
    [activeAgent, bot.model, activeProviderSummary?.models],
  );
  const activePermissionMode: BotPermissionMode = bot.permissionMode ?? 'default';
  const activePermissionMeta =
    PERMISSION_MODE_META.find(p => p.value === activePermissionMode) ?? PERMISSION_MODE_META[0];

  useEffect(() => {
    setPage(null);
    setAvatarPickerOpen(false);
    setEditingName(false);
    setNameDraft(bot.name);
    setSoulDraft(bot.soul);
    setMemoryDraft(bot.memory);
    setLookFocusDraft(bot.lookAround?.focus ?? '');
    setError('');
    setSavedTip('');
    setDeleteConfirmOpen(false);
  }, [bot.id]);

  useEffect(() => {
    setNameDraft(bot.name);
    setSoulDraft(bot.soul);
    setMemoryDraft(bot.memory);
    setLookFocusDraft(bot.lookAround?.focus ?? '');
  }, [bot.name, bot.soul, bot.memory, bot.lookAround?.focus]);

  useEffect(() => {
    if (!me) return;
    setCrmEnabled(me.policy.enabled);
    setCrmLocalTime(me.policy.localTime || BOT_DEFAULT_LOCAL_TIME);
    setSelectedAccountIds(visibleApprovedIds);
    setAttachmentMode(me.policy.attachmentMode);
  }, [me?.policy.version, visibleApprovedIds.join(',')]);

  const goBack = useCallback(() => {
    if (page !== null) {
      setPage(null);
      setError('');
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
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [page, editingName, avatarPickerOpen]);

  const runUpdate = async (patch: BotProfileUpdatePatch, tip = '已保存') => {
    setSaving(true);
    setError('');
    setSavedTip('');
    try {
      await onUpdateBot(patch);
      setSavedTip(tip);
      setTimeout(() => setSavedTip(prev => (prev === tip ? '' : prev)), 1800);
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '保存失败，请重试。'));
    } finally {
      setSaving(false);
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
      if (desktopConfirmed) {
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
      setSavedTip('连接器授权已保存');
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
                          <span>{m.description || m.id}</span>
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
          </div>
        );

      case 'computer':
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
              {desktopState.bridgePresent && desktopState.schedulerSupported && !desktopState.scheduler.serverBound && (
                <div className="bot-inset-row">
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">绑定当前电脑</strong>
                    <span className="bot-row-desc">绑定后可自动执行每日 CRM 整理与定时计划</span>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={async () => {
                      const res = await botDesktopClient.bindServerDevice();
                      if (res.ok) {
                        setSavedTip('已绑定当前电脑');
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
          </div>
        );

      case 'look-around':
        return (
          <div className="bots-settings-subbody">
            <div className="bot-inset-group">
              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">巡视</strong>
                  <span className="bot-row-desc">定期查看已连接的聊天与事项，主动给出跟进建议</span>
                </div>
                <label className="bot-switch">
                  <input
                    type="checkbox"
                    checked={lookAround.on}
                    aria-label="开启巡视"
                    onChange={e => void runUpdate({lookAround: {...lookAround, on: e.target.checked}})}
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>

              {lookAround.on && (
                <>
                  <div className="bot-inset-row">
                    <div className="bot-row-copy">
                      <strong className="bot-row-title">频率</strong>
                    </div>
                    <select
                      className="bots-compact-select"
                      value={lookAround.every}
                      aria-label="巡视频率"
                      onChange={e => {
                        const val = e.target.value as BotLookAroundSetting['every'];
                        void runUpdate({lookAround: {...lookAround, every: val}});
                      }}
                    >
                      <option value="2h">每 2 小时</option>
                      <option value="4h">每 4 小时</option>
                      <option value="daily">每天</option>
                    </select>
                  </div>

                  <div className="bot-inset-row">
                    <div className="bot-row-copy">
                      <strong className="bot-row-title">仅工作日</strong>
                      <span className="bot-row-desc">周一至周五执行</span>
                    </div>
                    <label className="bot-switch">
                      <input
                        type="checkbox"
                        checked={lookAround.weekdaysOnly}
                        aria-label="仅工作日巡视"
                        onChange={e => void runUpdate({lookAround: {...lookAround, weekdaysOnly: e.target.checked}})}
                      />
                      <span className="bot-switch-track" aria-hidden="true"/>
                    </label>
                  </div>

                  <div className="bots-sub-block">
                    <label className="form-field">
                      <span>关注重点（可选）</span>
                      <input
                        type="text"
                        maxLength={200}
                        value={lookFocusDraft}
                        placeholder="例如：待报价询盘、超 3 天未回复的 A 类客户"
                        onChange={e => setLookFocusDraft(e.target.value)}
                        onBlur={() => {
                          const trimmed = lookFocusDraft.trim();
                          if (trimmed !== lookAround.focus) {
                            void runUpdate({lookAround: {...lookAround, focus: trimmed}});
                          }
                        }}
                        onKeyDown={e => {
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                            e.currentTarget.blur();
                          }
                        }}
                      />
                    </label>
                  </div>
                </>
              )}
            </div>
          </div>
        );

      case 'tidy-up':
        return (
          <div className="bots-settings-subbody">
            <div className="bot-inset-group">
              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">整理记忆</strong>
                  <span className="bot-row-desc">合并重复记录、沉淀客户偏好与常用报价条款</span>
                </div>
                <label className="bot-switch">
                  <input
                    type="checkbox"
                    checked={tidyUp.on}
                    aria-label="开启整理记忆"
                    onChange={e => void runUpdate({tidyUp: {...tidyUp, on: e.target.checked}})}
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>

              {tidyUp.on && (
                <>
                  <div className="bot-inset-row">
                    <div className="bot-row-copy">
                      <strong className="bot-row-title">周期</strong>
                    </div>
                    <select
                      className="bots-compact-select"
                      value={tidyUp.every}
                      aria-label="整理记忆周期"
                      onChange={e => {
                        const val = e.target.value === 'weekly' ? 'weekly' : 'night';
                        void runUpdate({tidyUp: {...tidyUp, every: val}});
                      }}
                    >
                      <option value="night">每天</option>
                      <option value="weekly">每 7 天</option>
                    </select>
                  </div>

                  <div className="bot-inset-row">
                    <div className="bot-row-copy">
                      <strong className="bot-row-title">时间点</strong>
                      <span className="bot-row-desc">使用本机时钟</span>
                    </div>
                    <input
                      type="time"
                      className="bots-time-input"
                      value={tidyUp.at}
                      aria-label="整理记忆时间"
                      onChange={e => void runUpdate({tidyUp: {...tidyUp, at: e.target.value}})}
                    />
                  </div>
                </>
              )}

              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">手动整理</strong>
                  <span className="bot-row-desc">立即按近期对话整理一次 MEMORY.md</span>
                </div>
                <button
                  type="button"
                  className="btn"
                  disabled={bot.paused || !onTidyMemoryNow}
                  onClick={() => onTidyMemoryNow?.()}
                >
                  立即整理
                </button>
              </div>
            </div>
          </div>
        );

      case 'soul':
        return (
          <div className="bots-settings-subbody">
            <p className="bots-sub-help">编辑 SOUL.md：定义 {bot.name} 的角色定位、表达风格与工作原则。</p>
            <textarea
              className="bots-long-editor"
              rows={14}
              value={soulDraft}
              disabled={saving}
              onChange={e => setSoulDraft(e.target.value)}
              placeholder="例如：你是我的外贸业务助理，负责润色英文报价邮件、核对产品规格与跟进客户…"
            />
            <div className="bots-sub-actions">
              <button
                type="button"
                className="btn primary"
                disabled={saving || soulDraft === bot.soul}
                onClick={() => void runUpdate({soul: soulDraft}, '灵魂已保存')}
              >
                {saving ? '保存中…' : '保存 SOUL.md'}
              </button>
            </div>
          </div>
        );

      case 'memory':
        return (
          <div className="bots-settings-subbody">
            <p className="bots-sub-help">编辑 MEMORY.md：长期保存客户偏好、常用条款、交期与业务常识。</p>
            <textarea
              className="bots-long-editor"
              rows={14}
              value={memoryDraft}
              disabled={saving}
              onChange={e => setMemoryDraft(e.target.value)}
              placeholder="例如：默认贸易术语 FOB Qingdao、常规交期 15 天、主要币种 USD…"
            />
            <div className="bots-sub-actions">
              <button
                type="button"
                className="btn primary"
                disabled={saving || memoryDraft === bot.memory}
                onClick={() => void runUpdate({memory: memoryDraft}, '记忆已保存')}
              >
                {saving ? '保存中…' : '保存 MEMORY.md'}
              </button>
            </div>
          </div>
        );

      case 'connectors':
        return (
          <div className="bots-settings-subbody">
            <div className="bot-inset-group">
              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">CRM 客户整理</strong>
                  <span className="bot-row-desc">在主页事项中展示待核对的客户建议</span>
                </div>
                <label className="bot-switch">
                  <input
                    type="checkbox"
                    checked={bot.capabilities.crmSync}
                    onChange={e => void runUpdate({capabilities: {...bot.capabilities, crmSync: e.target.checked}})}
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>

              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">单证报价预填</strong>
                  <span className="bot-row-desc">在主页事项中展示待核对的报价预填</span>
                </div>
                <label className="bot-switch">
                  <input
                    type="checkbox"
                    checked={bot.capabilities.orderPrefill}
                    onChange={e => void runUpdate({capabilities: {...bot.capabilities, orderPrefill: e.target.checked}})}
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>

              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">自动为未建档的单聊创建 CRM 档案</strong>
                  <span className="bot-row-desc">执行 CRM 整理时，自动为尚未建档的客户单聊创建基础客户档案</span>
                </div>
                <label className="bot-switch">
                  <input
                    type="checkbox"
                    checked={bot.autoSyncUnbound !== false}
                    onChange={e => void runUpdate({autoSyncUnbound: e.target.checked})}
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>
            </div>

            {bot.capabilities.crmSync && me && (
              <>
                <div className="bots-settings-section-title">定时与范围</div>
                <div className="bot-inset-group">
                  <div className="bot-inset-row">
                    <div className="bot-row-copy">
                      <strong className="bot-row-title">每日定时整理</strong>
                      <span className="bot-row-desc">按计划整理已勾选账号的新增客户消息</span>
                    </div>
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
                      <strong className="bot-row-title">每日执行时间</strong>
                      <span className="bot-row-desc">北京时间</span>
                    </div>
                    <input
                      type="time"
                      className="bots-time-input"
                      value={crmLocalTime}
                      onChange={e => setCrmLocalTime(e.target.value)}
                    />
                  </div>

                  <div className="bot-inset-row">
                    <div className="bot-row-copy">
                      <strong className="bot-row-title">解析聊天附件</strong>
                      <span className="bot-row-desc">读取授权聊天中的询盘文档</span>
                    </div>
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
                </div>

                <div className="bots-settings-section-title">本人已授权聊天账号</div>
                {me.ownAccounts.length === 0 ? (
                  <p className="bots-sub-help">暂未连接聊天账号，请先在「聊天」页面连接 WhatsApp / Zalo / Meta。</p>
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
                    {saving ? '保存中…' : '保存授权与定时'}
                  </button>
                </div>
              </>
            )}

            {consentOpen && (
              <Modal title="确认授权范围" onClose={() => setConsentOpen(false)}>
                <p className="bots-modal-copy">
                  将在你的电脑本机读取所勾选账号的近期客户单聊，整理出的标签、画像与跟进草稿仅写入右侧「事项」，经你核对后才会更新 CRM。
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
                    {saving ? '正在保存…' : '确认并保存'}
                  </button>
                </div>
              </Modal>
            )}
          </div>
        );

      case 'tools':
        return (
          <div className="bots-settings-subbody">
            <div className="bot-inset-group">
              {enabledHostMcps.length === 0 ? (
                <div className="bot-inset-row">
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">暂无已启用的本机 MCP 工具</strong>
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
          </div>
        );

      case 'skills':
        return (
          <div className="bots-settings-subbody">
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
            </div>
          </div>
        );

      default:
        return null;
    }
  };

  // Root view (Orca BotSettingsRoot.tsx structure)
  const connectorCount = visibleApprovedIds.length;
  const activeSkillCount =
    (bot.capabilities.crmSync ? 1 : 0) + (bot.capabilities.orderPrefill ? 1 : 0);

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
                    {desktopState.bridgePresent ? '本机桌面' : '网页只读'}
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

            {/* Group 2 · 计划 (Schedule) */}
            <div className="bots-settings-section-title">计划</div>
            <div className="bot-inset-group">
              <div className="bot-inset-row bots-split-row">
                <button
                  type="button"
                  className="bots-split-row-trigger"
                  onClick={() => setPage('look-around')}
                >
                  <span className="bot-row-icon" aria-hidden="true"><Eye size={15}/></span>
                  <span className="bot-row-title">巡视</span>
                  <span className="bots-row-val-text">{lookAroundSummary(lookAround)}</span>
                  <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
                </button>
                <label className="bot-switch is-sm">
                  <input
                    type="checkbox"
                    checked={lookAround.on}
                    aria-label="开关巡视"
                    onChange={e => void runUpdate({lookAround: {...lookAround, on: e.target.checked}})}
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>

              <div className="bot-inset-row bots-split-row">
                <button
                  type="button"
                  className="bots-split-row-trigger"
                  onClick={() => setPage('tidy-up')}
                >
                  <span className="bot-row-icon" aria-hidden="true"><Moon size={15}/></span>
                  <span className="bot-row-title">整理记忆</span>
                  <span className="bots-row-val-text">{tidyUpSummary(tidyUp)}</span>
                  <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
                </button>
                <label className="bot-switch is-sm">
                  <input
                    type="checkbox"
                    checked={tidyUp.on}
                    aria-label="开关整理记忆"
                    onChange={e => void runUpdate({tidyUp: {...tidyUp, on: e.target.checked}})}
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>
            </div>

            {/* Group 3 · 灵魂与记忆 (Soul and memory) */}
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
                    {bot.capabilities.crmSync ? `${connectorCount} 个账号` : '未开启'}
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
                    {bot.enabledMcpIds.length > 0 ? `${bot.enabledMcpIds.length} 个 MCP` : '无'}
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

            {/* Group 5 · 通知 (Notifications) */}
            <div className="bots-settings-section-title">通知</div>
            <div className="bot-inset-group">
              <div className="bot-inset-row">
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true">
                    {notifications.muted ? <BellSlash size={15}/> : <Bell size={15}/>}
                  </span>
                  <strong className="bot-row-title">静音通知</strong>
                </div>
                <label className="bot-switch is-sm">
                  <input
                    type="checkbox"
                    checked={notifications.muted}
                    aria-label="静音通知"
                    onChange={e =>
                      void runUpdate({notifications: {...notifications, muted: e.target.checked}})
                    }
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>

              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">自动化完成时提醒</strong>
                </div>
                <label className="bot-switch is-sm">
                  <input
                    type="checkbox"
                    checked={notifications.onFinish}
                    disabled={notifications.muted}
                    aria-label="自动化完成时提醒"
                    onChange={e =>
                      void runUpdate({notifications: {...notifications, onFinish: e.target.checked}})
                    }
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>

              <div className="bot-inset-row">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">有待核对事项时提醒</strong>
                </div>
                <label className="bot-switch is-sm">
                  <input
                    type="checkbox"
                    checked={notifications.onNeedYou}
                    disabled={notifications.muted}
                    aria-label="有待核对事项时提醒"
                    onChange={e =>
                      void runUpdate({notifications: {...notifications, onNeedYou: e.target.checked}})
                    }
                  />
                  <span className="bot-switch-track" aria-hidden="true"/>
                </label>
              </div>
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

import {useEffect, useMemo, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowLeft,
  Brain,
  Briefcase,
  CaretRight,
  ChatCircleText,
  Desktop,
  FileText,
  Globe,
  NotePencil,
  PlugsConnected,
  Robot,
  Sparkle,
  Trash,
  WarningCircle,
} from '@phosphor-icons/react';
import {
  BOT_DEFAULT_LOCAL_TIME,
  BOT_MAX_APPROVED_ACCOUNTS,
  isValidBotLocalTime,
  type BotAttachmentMode,
  type BotAvatarKey,
  type BotMeResponse,
  type BotPolicy,
  type BotPolicyPatch,
  type BotProfile,
} from '../bot-types';
import type {BotReasoningEffort} from '../bot-desktop-bridge';
import {
  botDesktopClient,
  resolveBotSurfaceMode,
  type BotDesktopClientState,
} from '../shared/bot-desktop-client';
import {dispatchBotsInvalidate, patchBotPolicy} from '../shared/bots-client';
import {Modal} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  describeBotPlatform,
  filterVisibleApprovedAccountIds,
  listNewlyApprovedAccountIds,
  requiresConsentConfirmation,
} from './bots-layout';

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

type SettingsSubview = 'root' | 'soul' | 'memory' | 'crm-scope';

export interface BotSettingsViewProps {
  bot: BotProfile;
  me: BotMeResponse | null;
  desktopState: BotDesktopClientState;
  onUpdateBot: (
    patch: Partial<
      Pick<
        BotProfile,
        'name' | 'description' | 'avatar' | 'model' | 'reasoningEffort' | 'paused' | 'soul' | 'memory' | 'enabledMcpIds' | 'capabilities'
      >
    >,
  ) => Promise<void>;
  onDeleteBot: () => Promise<void>;
  onPolicySaved: (policy: BotPolicy) => void;
  onReloadMe: () => Promise<void>;
}

export function BotSettingsView({
  bot,
  me,
  desktopState,
  onUpdateBot,
  onDeleteBot,
  onPolicySaved,
  onReloadMe,
}: BotSettingsViewProps) {
  const [subview, setSubview] = useState<SettingsSubview>('root');
  const [name, setName] = useState(bot.name);
  const [description, setDescription] = useState(bot.description);
  const [model, setModel] = useState(bot.model);
  const [soulDraft, setSoulDraft] = useState(bot.soul);
  const [memoryDraft, setMemoryDraft] = useState(bot.memory);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedTip, setSavedTip] = useState('');
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);

  // CRM scope subview state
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

  useEffect(() => {
    setSubview('root');
    setName(bot.name);
    setDescription(bot.description);
    setModel(bot.model);
    setSoulDraft(bot.soul);
    setMemoryDraft(bot.memory);
    setError('');
    setSavedTip('');
    setDeleteConfirmOpen(false);
  }, [bot.id]);

  useEffect(() => {
    setName(bot.name);
    setDescription(bot.description);
    setModel(bot.model);
    setSoulDraft(bot.soul);
    setMemoryDraft(bot.memory);
  }, [bot.name, bot.description, bot.model, bot.soul, bot.memory]);

  useEffect(() => {
    if (!me) return;
    setCrmEnabled(me.policy.enabled);
    setCrmLocalTime(me.policy.localTime || BOT_DEFAULT_LOCAL_TIME);
    setSelectedAccountIds(visibleApprovedIds);
    setAttachmentMode(me.policy.attachmentMode);
  }, [me?.policy.version, visibleApprovedIds.join(',')]);

  const runUpdate = async (
    patch: Parameters<BotSettingsViewProps['onUpdateBot']>[0],
    tip = '已保存',
  ) => {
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

  const handleSaveIdentity = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Bot 名称不能为空。');
      return;
    }
    if (trimmed === bot.name && description.trim() === bot.description) return;
    void runUpdate({name: trimmed, description: description.trim()});
  };

  const handleSaveModel = () => {
    if (model.trim() === bot.model) return;
    void runUpdate({model: model.trim()});
  };

  const handleToggleMcp = (mcpId: string, checked: boolean) => {
    const set = new Set(bot.enabledMcpIds);
    if (checked) set.add(mcpId);
    else set.delete(mcpId);
    void runUpdate({enabledMcpIds: [...set]});
  };

  // CRM scope save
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
      setSavedTip('CRM 授权与计划已保存');
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '保存 CRM 授权失败，请重试。'));
    } finally {
      setSaving(false);
    }
  };

  if (subview === 'soul') {
    return (
      <div className="bots-settings-pane">
        <div className="bots-sub-head">
          <button type="button" className="bot-back-btn" onClick={() => setSubview('root')}>
            <ArrowLeft size={14} aria-hidden="true"/>
            <span>返回设置</span>
          </button>
          <h3>人设 (Soul)</h3>
        </div>
        <p className="bots-sub-help">定义这个 Bot 的角色、说话风格和工作规则。每次对话都会自动注入。</p>
        <textarea
          className="bots-long-editor"
          rows={14}
          value={soulDraft}
          disabled={saving}
          onChange={e => setSoulDraft(e.target.value)}
          placeholder="例如：你是我的外贸业务助理，负责帮我润色英文报价邮件、核对产品规格和跟进客户…"
        />
        {error && <p className="bot-inline-alert is-danger" role="alert"><WarningCircle size={14}/><span>{error}</span></p>}
        <div className="bots-sub-actions">
          <button
            type="button"
            className="btn primary"
            disabled={saving || soulDraft === bot.soul}
            onClick={() => void runUpdate({soul: soulDraft}, '人设已保存')}
          >
            {saving ? '保存中…' : '保存人设'}
          </button>
          {savedTip && <span className="bots-saved-tip">{savedTip}</span>}
        </div>
      </div>
    );
  }

  if (subview === 'memory') {
    return (
      <div className="bots-settings-pane">
        <div className="bots-sub-head">
          <button type="button" className="bot-back-btn" onClick={() => setSubview('root')}>
            <ArrowLeft size={14} aria-hidden="true"/>
            <span>返回设置</span>
          </button>
          <h3>记忆 (Memory)</h3>
        </div>
        <p className="bots-sub-help">记录希望这个 Bot 长期记住的偏好、常用术语或业务背景。</p>
        <textarea
          className="bots-long-editor"
          rows={14}
          value={memoryDraft}
          disabled={saving}
          onChange={e => setMemoryDraft(e.target.value)}
          placeholder="例如：报价默认使用 FOB Qingdao、交期 15 天、常用币种 USD…"
        />
        {error && <p className="bot-inline-alert is-danger" role="alert"><WarningCircle size={14}/><span>{error}</span></p>}
        <div className="bots-sub-actions">
          <button
            type="button"
            className="btn primary"
            disabled={saving || memoryDraft === bot.memory}
            onClick={() => void runUpdate({memory: memoryDraft}, '记忆已保存')}
          >
            {saving ? '保存中…' : '保存记忆'}
          </button>
          {savedTip && <span className="bots-saved-tip">{savedTip}</span>}
        </div>
      </div>
    );
  }

  if (subview === 'crm-scope' && me) {
    return (
      <div className="bots-settings-pane">
        <div className="bots-sub-head">
          <button type="button" className="bot-back-btn" onClick={() => setSubview('root')}>
            <ArrowLeft size={14} aria-hidden="true"/>
            <span>返回设置</span>
          </button>
          <h3>CRM 整理范围</h3>
        </div>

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

        {desktopReady && desktopState.schedulerSupported && !desktopState.scheduler.serverBound && (
          <div className="bots-device-bind-row">
            <Desktop size={15} aria-hidden="true"/>
            <span>当前电脑尚未绑定定时执行</span>
            <button
              type="button"
              className="btn quiet"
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
              绑定本机
            </button>
          </div>
        )}

        {error && <p className="bot-inline-alert is-danger" role="alert"><WarningCircle size={14}/><span>{error}</span></p>}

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
            {saving ? '保存中…' : '保存范围'}
          </button>
          {savedTip && <span className="bots-saved-tip">{savedTip}</span>}
        </div>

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
  }

  // Root Orca-style Bot Settings view
  return (
    <div className="bots-settings-pane">
      {/* 1. Identity Card */}
      <div className="bot-inset-group">
        <div className="bots-identity-edit">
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
                onClick={() => void runUpdate({avatar: opt.key})}
              >
                <BotAvatarIcon avatar={opt.key} size={16}/>
              </button>
            ))}
          </div>

          <label className="form-field">
            <span>名称</span>
            <input
              type="text"
              value={name}
              maxLength={60}
              disabled={saving}
              onChange={e => setName(e.target.value)}
              onBlur={handleSaveIdentity}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleSaveIdentity();
                }
              }}
            />
          </label>

          <label className="form-field">
            <span>简介</span>
            <input
              type="text"
              value={description}
              maxLength={240}
              disabled={saving}
              placeholder="简短说明这个 Bot 做什么…"
              onChange={e => setDescription(e.target.value)}
              onBlur={handleSaveIdentity}
            />
          </label>
        </div>
      </div>

      {/* 2. Agent & Model */}
      <div className="bots-settings-section-title">智能体</div>
      <div className="bot-inset-group">
        <div className="bot-inset-row">
          <div className="bot-row-copy">
            <strong className="bot-row-title">启用状态</strong>
            <span className="bot-row-desc">{bot.paused ? '已暂停' : '运行中'}</span>
          </div>
          <label className="bot-switch">
            <input
              type="checkbox"
              checked={!bot.paused}
              aria-label="启用此 Bot"
              onChange={e => void runUpdate({paused: !e.target.checked})}
            />
            <span className="bot-switch-track" aria-hidden="true"/>
          </label>
        </div>

        <div className="bot-inset-row bots-inset-stack">
          <div className="bot-row-copy">
            <strong className="bot-row-title">模型</strong>
            <span className="bot-row-desc">留空使用 Codex 默认模型</span>
          </div>
          <input
            type="text"
            className="bots-compact-input"
            value={model}
            placeholder="默认模型"
            spellCheck={false}
            onChange={e => setModel(e.target.value)}
            onBlur={handleSaveModel}
          />
        </div>

        <div className="bot-inset-row bots-inset-stack">
          <div className="bot-row-copy">
            <strong className="bot-row-title">推理深度</strong>
          </div>
          <div className="bot-segmented" role="radiogroup" aria-label="推理深度">
            {([
              ['low', '低'],
              ['medium', '中'],
              ['high', '高'],
            ] as readonly [BotReasoningEffort, string][]).map(([val, label]) => (
              <button
                key={val}
                type="button"
                role="radio"
                aria-checked={bot.reasoningEffort === val}
                className={`bot-seg-btn${bot.reasoningEffort === val ? ' is-active' : ''}`}
                onClick={() => void runUpdate({reasoningEffort: val})}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 3. Soul & Memory */}
      <div className="bots-settings-section-title">人设与记忆</div>
      <div className="bot-inset-group">
        <button
          type="button"
          className="bot-inset-row bot-inset-row-btn"
          onClick={() => setSubview('soul')}
        >
          <div className="bot-row-lead">
            <span className="bot-row-icon" aria-hidden="true"><NotePencil size={15}/></span>
            <div className="bot-row-copy">
              <strong className="bot-row-title">人设 (Soul)</strong>
              <span className="bot-row-desc bots-truncate">
                {bot.soul.trim() || '未填写人设提示词'}
              </span>
            </div>
          </div>
          <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
        </button>

        <button
          type="button"
          className="bot-inset-row bot-inset-row-btn"
          onClick={() => setSubview('memory')}
        >
          <div className="bot-row-lead">
            <span className="bot-row-icon" aria-hidden="true"><Brain size={15}/></span>
            <div className="bot-row-copy">
              <strong className="bot-row-title">记忆 (Memory)</strong>
              <span className="bot-row-desc bots-truncate">
                {bot.memory.trim() || '暂无长期记忆'}
              </span>
            </div>
          </div>
          <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
        </button>
      </div>

      {/* 4. Tools & MCP */}
      <div className="bots-settings-section-title">工具与 MCP</div>
      <div className="bot-inset-group">
        {enabledHostMcps.length === 0 ? (
          <div className="bot-inset-row">
            <div className="bot-row-copy">
              <strong className="bot-row-title">暂无可用 MCP 服务器</strong>
              <span className="bot-row-desc">
                前往 <Link className="bots-text-link" to="/settings?section=ai-mcp">MCP 服务器</Link> 添加或导入本机工具。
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
                  <span className="bot-row-desc">{server.transport === 'http' ? 'HTTP' : '命令'}</span>
                </div>
              </label>
            );
          })
        )}
      </div>

      {/* 5. Trade Kit Business Capabilities */}
      <div className="bots-settings-section-title">工作区联动</div>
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

        {bot.capabilities.crmSync && me && (
          <button
            type="button"
            className="bot-inset-row bot-inset-row-btn"
            onClick={() => setSubview('crm-scope')}
          >
            <div className="bot-row-copy">
              <strong className="bot-row-title">CRM 授权账号与定时</strong>
              <span className="bot-row-desc">
                已授权 {visibleApprovedIds.length} 个账号 · {me.policy.enabled ? `每天 ${me.policy.localTime}` : '定时未开启'}
              </span>
            </div>
            <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
          </button>
        )}
      </div>

      {error && (
        <p className="bot-inline-alert is-danger" role="alert">
          <WarningCircle size={14} aria-hidden="true"/>
          <span>{error}</span>
        </p>
      )}
      {savedTip && <p className="bots-saved-tip" role="status">{savedTip}</p>}

      {/* 6. Danger zone */}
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
              确认删除
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

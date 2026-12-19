import {useEffect, useMemo, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowLeft,
  CheckCircle,
  Clock,
  Desktop,
  FileText,
  Gauge,
  Globe,
  PauseCircle,
  PlayCircle,
  PlugsConnected,
  ShieldCheck,
  WarningCircle,
} from '@phosphor-icons/react';
import {
  BOT_DEFAULT_LOCAL_TIME,
  BOT_MAX_APPROVED_ACCOUNTS,
  isValidBotLocalTime,
  type BotAttachmentMode,
  type BotMeResponse,
  type BotPolicy,
  type BotPolicyPatch,
} from '../bot-types';
import type {BotReasoningEffort} from '../bot-desktop-bridge';
import {
  BOT_EFFORT_OPTIONS,
  botDesktopClient,
  describeBotSchedulerState,
  resolveBotSurfaceMode,
  type BotDesktopClientState,
} from '../shared/bot-desktop-client';
import {dispatchBotsInvalidate, patchBotPolicy} from '../shared/bots-client';
import {Btn, Modal} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  describeBotPlatform,
  filterVisibleApprovedAccountIds,
  formatShanghaiDateTime,
  isPolicyNarrowingOnly,
  listNewlyApprovedAccountIds,
  requiresConsentConfirmation,
} from './bots-layout';

interface BotSettingsViewProps {
  me: BotMeResponse;
  desktopState: BotDesktopClientState;
  onBack: () => void;
  onPolicySaved: (policy: BotPolicy) => void;
  onReloadMe: () => Promise<void>;
}

function makeDraftSignature(policy: BotPolicy): string {
  const accounts = [...policy.approvedAccounts]
    .map(a => `${a.accountId}:${a.aclEpoch}`)
    .sort()
    .join(',');
  return `${policy.version}|${policy.enabled ? 1 : 0}|${policy.localTime}|${policy.attachmentMode}|${accounts}`;
}

export function BotSettingsView({
  me,
  desktopState,
  onBack,
  onPolicySaved,
  onReloadMe,
}: BotSettingsViewProps) {
  const backBtnRef = useRef<HTMLButtonElement | null>(null);
  const policySig = useMemo(() => {
    const ownSig = me.ownAccounts.map(a => `${a.id}:${a.status}:${a.aclEpoch}`).join(',');
    return `${makeDraftSignature(me.policy)}||${ownSig}`;
  }, [me.policy, me.ownAccounts]);
  const lastSyncedSigRef = useRef(policySig);

  const ownAccountIds = useMemo(() => new Set(me.ownAccounts.map(acc => acc.id)), [me.ownAccounts]);
  const visibleApprovedIds = useMemo(
    () => filterVisibleApprovedAccountIds(me.policy.approvedAccounts, me.ownAccounts),
    [me.policy.approvedAccounts, me.ownAccounts],
  );

  const [enabled, setEnabled] = useState(me.policy.enabled);
  const [localTime, setLocalTime] = useState(me.policy.localTime || BOT_DEFAULT_LOCAL_TIME);
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    filterVisibleApprovedAccountIds(me.policy.approvedAccounts, me.ownAccounts),
  );
  const [attachmentMode, setAttachmentMode] = useState<BotAttachmentMode>(me.policy.attachmentMode);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedNotice, setSavedNotice] = useState('');
  const [consentOpen, setConsentOpen] = useState(false);

  const surfaceMode = resolveBotSurfaceMode(desktopState);
  const desktopReady = surfaceMode === 'desktop_ready';
  const scheduler = desktopState.scheduler;
  const schedulerSupported = desktopReady && desktopState.schedulerSupported;
  const schedulerMeta = describeBotSchedulerState(scheduler.state, scheduler.paused);

  const hasSelectedStaleAccount = useMemo(
    () =>
      desktopReady &&
      me.ownAccounts.some(acc => acc.status === 'active' && acc.approvalStale && selectedIds.includes(acc.id)),
    [desktopReady, me.ownAccounts, selectedIds],
  );

  const accountsChanged = useMemo(() => {
    const currentSet = new Set(visibleApprovedIds);
    const draftSet = new Set(selectedIds.filter(id => ownAccountIds.has(id)));
    return currentSet.size !== draftSet.size || [...draftSet].some(id => !currentSet.has(id));
  }, [selectedIds, visibleApprovedIds, ownAccountIds]);

  const isDirty = useMemo(
    () =>
      enabled !== me.policy.enabled ||
      localTime !== me.policy.localTime ||
      attachmentMode !== me.policy.attachmentMode ||
      accountsChanged ||
      hasSelectedStaleAccount,
    [enabled, localTime, attachmentMode, accountsChanged, hasSelectedStaleAccount, me.policy],
  );

  useEffect(() => {
    backBtnRef.current?.focus({preventScroll: true});
  }, []);

  // Only resync local form state from server when user has no unsaved edits.
  useEffect(() => {
    if (policySig === lastSyncedSigRef.current) return;
    if (!isDirty) {
      setEnabled(me.policy.enabled);
      setLocalTime(me.policy.localTime || BOT_DEFAULT_LOCAL_TIME);
      setSelectedIds(visibleApprovedIds);
      setAttachmentMode(me.policy.attachmentMode);
    }
    lastSyncedSigRef.current = policySig;
  }, [policySig, isDirty, me.policy, visibleApprovedIds]);

  const draft = useMemo(
    () => ({
      enabled,
      localTime,
      accountIds: selectedIds,
      attachmentMode,
    }),
    [enabled, localTime, selectedIds, attachmentMode],
  );

  const needsConsent = requiresConsentConfirmation(me.policy, draft) || hasSelectedStaleAccount;
  const narrowingOnly = !hasSelectedStaleAccount && isPolicyNarrowingOnly(me.policy, draft);
  const newlyApprovedIds = useMemo(
    () => listNewlyApprovedAccountIds(me.policy, selectedIds),
    [me.policy, selectedIds],
  );
  const newlyApprovedAccounts = useMemo(
    () => me.ownAccounts.filter(acc => newlyApprovedIds.includes(acc.id)),
    [me.ownAccounts, newlyApprovedIds],
  );

  const currentApprovedSet = useMemo(
    () => new Set(me.policy.approvedAccounts.map(a => a.accountId)),
    [me.policy.approvedAccounts],
  );

  const buildPatch = (desktopConfirmed: boolean): BotPolicyPatch => {
    const patch: BotPolicyPatch = {
      kind: 'crm_daily',
      expectedVersion: me.policy.version,
      ...(desktopConfirmed ? {desktopConfirmed: true} : {}),
    };
    if (enabled !== me.policy.enabled) patch.enabled = enabled;
    if (localTime !== me.policy.localTime) patch.localTime = localTime;
    if (attachmentMode !== me.policy.attachmentMode) patch.attachmentMode = attachmentMode;
    if (accountsChanged || (desktopConfirmed && hasSelectedStaleAccount)) {
      const accountMap = new Map(me.ownAccounts.map(acc => [acc.id, acc]));
      const prevEpoch = new Map(me.policy.approvedAccounts.map(acc => [acc.accountId, acc.aclEpoch]));
      const visibleSelected = selectedIds.filter(accountId => ownAccountIds.has(accountId));
      patch.approvedAccounts = visibleSelected.map(accountId => ({
        accountId,
        aclEpoch: desktopConfirmed
          ? (accountMap.get(accountId)?.aclEpoch ?? prevEpoch.get(accountId) ?? 1)
          : (prevEpoch.get(accountId) ?? accountMap.get(accountId)?.aclEpoch ?? 1),
      }));
    }
    return patch;
  };

  const toggleAccount = (accountId: string) => {
    setSavedNotice('');
    setError('');
    const alreadyChecked = selectedIds.includes(accountId);
    if (alreadyChecked) {
      setSelectedIds(prev => prev.filter(id => id !== accountId));
      return;
    }
    if (!desktopReady && !currentApprovedSet.has(accountId)) {
      setError('新增授权账号范围需在电脑桌面端确认，当前浏览器仅支持取消勾选或暂停定时。');
      return;
    }
    if (selectedIds.length >= BOT_MAX_APPROVED_ACCOUNTS) {
      setError(`最多同时授权 ${BOT_MAX_APPROVED_ACCOUNTS} 个本人账号。`);
      return;
    }
    setSelectedIds(prev => [...prev, accountId]);
  };

  const handleToggleEnabled = (nextEnabled: boolean) => {
    setSavedNotice('');
    setError('');
    if (nextEnabled && !desktopReady) {
      setError('开启每日定时整理需在电脑桌面端确认，当前浏览器仅支持暂停定时。');
      return;
    }
    setEnabled(nextEnabled);
  };

  const handleToggleAttachment = (nextMode: BotAttachmentMode) => {
    setSavedNotice('');
    setError('');
    if (nextMode === 'authorized' && !desktopReady) {
      setError('开启附件解析需在电脑桌面端确认，当前浏览器仅支持关闭。');
      return;
    }
    setAttachmentMode(nextMode);
  };

  const handleEffortChange = (effort: BotReasoningEffort) => {
    if (!desktopReady || desktopState.busyAction !== 'none' || desktopState.status.defaultEffort === effort) return;
    void botDesktopClient.setDefaultEffort(effort);
  };

  const handleBindCurrentDevice = async () => {
    if (!schedulerSupported || desktopState.busyAction !== 'none') return;
    setError('');
    setSavedNotice('');
    const res = await botDesktopClient.bindServerDevice();
    if (res.ok) {
      setSavedNotice('当前电脑已完成绑定。');
      dispatchBotsInvalidate('bot-settings-bind');
      await onReloadMe();
    } else if (res.error) {
      setError(res.error);
    }
  };

  const handleToggleQueuePause = async () => {
    if (!schedulerSupported || !scheduler.available || desktopState.busyAction !== 'none') return;
    setError('');
    setSavedNotice('');
    const next = await botDesktopClient.setSchedulerPaused(!scheduler.paused);
    setSavedNotice(next.paused ? '已暂停本机队列。' : '已恢复本机队列。');
  };

  const submitDirectly = async () => {
    setSaving(true);
    setError('');
    setSavedNotice('');
    try {
      const updated = await patchBotPolicy(buildPatch(false));
      lastSyncedSigRef.current = makeDraftSignature(updated);
      onPolicySaved(updated);
      setSavedNotice('设置已保存。');
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '未能保存设置，已保留当前修改，请重试。'));
    } finally {
      setSaving(false);
    }
  };

  const submitWithDesktopConsent = async () => {
    if (!schedulerSupported) {
      setConsentOpen(false);
      setError('当前电脑桌面端暂未就绪，无法提交授权确认，请检查桌面端状态后重试。');
      return;
    }
    setSaving(true);
    setError('');
    setSavedNotice('');
    try {
      if (!scheduler.serverBound) {
        const bindRes = await botDesktopClient.bindServerDevice();
        if (!bindRes.ok) {
          setError(bindRes.error || '请先完成当前电脑绑定后再保存授权范围。');
          setConsentOpen(false);
          return;
        }
      }
      const patch = buildPatch(true);
      const res = await botDesktopClient.savePolicyWithDevice(patch as unknown as Record<string, unknown>);
      if (!res.ok) {
        setError(res.error || '未能完成本机授权保存，已保留当前选择，请重试。');
        setConsentOpen(false);
        return;
      }
      setConsentOpen(false);
      dispatchBotsInvalidate('bot-settings-consent');
      if (res.policy && typeof res.policy === 'object') {
        const savedPolicy = res.policy as BotPolicy;
        lastSyncedSigRef.current = makeDraftSignature(savedPolicy);
        onPolicySaved(savedPolicy);
      } else {
        await onReloadMe();
      }
      setSavedNotice('已通过本机确认并保存授权设置。');
    } catch (err) {
      setConsentOpen(false);
      setError(readableError(err instanceof Error ? err.message : '', '未能完成授权保存，已保留当前选择，请重试。'));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveClick = () => {
    setError('');
    setSavedNotice('');
    if (!isValidBotLocalTime(localTime)) {
      setError('请输入有效的每日整理时间（例如 12:00）。');
      return;
    }
    if (enabled && selectedIds.length === 0) {
      setError('开启每日定时整理前，请至少勾选一个本人有效账号。');
      return;
    }
    if (!desktopReady && !narrowingOnly) {
      setError('新增授权范围、调整开启时间或开启附件解析需在电脑桌面端确认，当前浏览器仅支持暂停或缩小范围。');
      return;
    }
    if (needsConsent) {
      if (!schedulerSupported) {
        setError('新增授权范围或开启定时需在已就绪的电脑桌面端确认。');
        return;
      }
      setConsentOpen(true);
      return;
    }
    if (schedulerSupported && !narrowingOnly) {
      void submitWithDesktopConsent();
      return;
    }
    void submitDirectly();
  };

  const handleResetDraft = () => {
    setEnabled(me.policy.enabled);
    setLocalTime(me.policy.localTime || BOT_DEFAULT_LOCAL_TIME);
    setSelectedIds(visibleApprovedIds);
    setAttachmentMode(me.policy.attachmentMode);
    setError('');
    setSavedNotice('');
  };

  return (
    <div className="bots-settings-view">
      <header className="bots-settings-head">
        <button
          ref={backBtnRef}
          type="button"
          className="bot-back-btn"
          onClick={onBack}
        >
          <ArrowLeft size={14} aria-hidden="true"/>
          <span>返回</span>
        </button>
        <div className="bots-settings-title-row">
          <h3>助理设置</h3>
          <span className="st-status-pill is-muted">CRM 每日整理</span>
        </div>
      </header>

      <div className="bots-settings-scroll">
        {error && (
          <div className="bot-alert" role="alert">
            <WarningCircle size={15} className="bot-icon-danger" aria-hidden="true"/>
            <span>{error}</span>
            <Btn quiet disabled={saving} onClick={() => void onReloadMe()}>刷新</Btn>
          </div>
        )}

        {savedNotice && (
          <div className="bot-notice-strip" role="status">
            <CheckCircle size={14} className="bot-icon-ok" aria-hidden="true"/>
            <span>{savedNotice}</span>
          </div>
        )}

        <section className="bots-settings-block" aria-label="推理档位与桌面绑定">
          <h4 className="bots-pane-section-label">推理与桌面状态</h4>
          <div className="bot-inset-group">
            <div className="bot-inset-row is-compact">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  {surfaceMode === 'web_degraded'
                    ? <Globe size={15}/>
                    : surfaceMode === 'desktop_error'
                      ? <WarningCircle size={15} className="bot-icon-danger"/>
                      : <Desktop size={15}/>}
                </span>
                <div className="bot-row-copy">
                  <strong className="bot-row-title">
                    {surfaceMode === 'desktop_ready'
                      ? '电脑桌面端在线'
                      : surfaceMode === 'loading'
                        ? '正在读取桌面端状态…'
                        : surfaceMode === 'desktop_error'
                          ? '暂时无法读取桌面端状态'
                          : '当前在浏览器打开'}
                  </strong>
                  <span className="bot-row-desc">
                    {surfaceMode === 'desktop_ready'
                      ? scheduler.serverBound
                        ? `当前电脑已绑定${desktopState.status.deviceFingerprintShort ? ` · ${desktopState.status.deviceFingerprintShort}` : ''}`
                        : '尚未将当前电脑登记为整理设备'
                      : surfaceMode === 'loading'
                        ? '正在核对当前电脑的绑定记录与运行环境。'
                        : surfaceMode === 'desktop_error'
                          ? (desktopState.error || '请确认已正常登录且设备未锁屏后重试。')
                          : '新增授权范围需在电脑桌面端确认，当前仅可暂停或缩小范围。'}
                  </span>
                </div>
              </div>
              {surfaceMode === 'desktop_error' && (
                <div className="bot-row-control">
                  <Btn
                    disabled={desktopState.busyAction !== 'none'}
                    onClick={() => void botDesktopClient.refreshStatus()}
                  >
                    {desktopState.busyAction === 'refresh' ? '重试中…' : '重试'}
                  </Btn>
                </div>
              )}
              {desktopReady && schedulerSupported && !scheduler.serverBound && (
                <div className="bot-row-control">
                  <Btn
                    disabled={desktopState.busyAction !== 'none'}
                    onClick={() => void handleBindCurrentDevice()}
                  >
                    {desktopState.busyAction === 'bind' ? '绑定中…' : '绑定电脑'}
                  </Btn>
                </div>
              )}
            </div>

            <div className="bot-inset-row is-compact is-stacked">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  <Gauge size={15}/>
                </span>
                <div className="bot-row-copy">
                  <strong className="bot-row-title">默认推理档位</strong>
                  <span className="bot-row-desc">
                    {desktopReady ? '调整当前电脑的整理细致度' : '推理档位需在电脑桌面端调整'}
                  </span>
                </div>
              </div>
              <div className="bot-segmented is-full" role="radiogroup" aria-label="默认推理档位">
                {BOT_EFFORT_OPTIONS.map(option => {
                  const active = desktopState.status.defaultEffort === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`bot-seg-btn${active ? ' is-active' : ''}`}
                      disabled={!desktopReady || desktopState.busyAction !== 'none'}
                      onClick={() => handleEffortChange(option.value)}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        <section className="bots-settings-block" aria-label="授权账号范围">
          <h4 className="bots-pane-section-label">
            授权账号范围
            <span className="bot-tabular">（已选 {selectedIds.length}）</span>
          </h4>
          <div className="bot-inset-group">
            {me.ownAccounts.length === 0 ? (
              <div className="bot-inset-row is-compact">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">暂无本人可用聊天账号</strong>
                  <span className="bot-row-desc">请先在聊天工作台绑定并启用你自己的沟通账号。</span>
                </div>
              </div>
            ) : (
              me.ownAccounts.map(account => {
                const checked = selectedIds.includes(account.id);
                const disabledCheck = !checked && (account.status !== 'active' || !desktopReady);
                return (
                  <label
                    key={account.id}
                    className={`bot-inset-row is-compact bots-account-check${disabledCheck ? ' is-disabled' : ''}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabledCheck}
                      onChange={() => toggleAccount(account.id)}
                    />
                    <div className="bot-row-copy">
                      <div className="bot-row-title-line">
                        <strong className="bot-row-title">
                          {account.label || account.displayPhone || '未命名账号'}
                        </strong>
                        <span className="bot-meta-chip">{describeBotPlatform(account.platform)}</span>
                      </div>
                      {account.displayPhone && account.label && (
                        <span className="bot-row-desc bot-mono">{account.displayPhone}</span>
                      )}
                      {account.status !== 'active' && (
                        <span className="bot-row-warn">账号未启用，暂不可新增授权</span>
                      )}
                      {account.approvalStale && (
                        <span className="bot-row-warn">账号归属或状态有变动，原有授权已失效，请在桌面端重新确认</span>
                      )}
                    </div>
                  </label>
                );
              })
            )}

            <div className="bot-inset-row is-compact">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  <FileText size={15}/>
                </span>
                <div className="bot-row-copy">
                  <strong className="bot-row-title">解析单聊附件</strong>
                  <span className="bot-row-desc">
                    默认关闭。开启后单次最多提取 6 份受限文件摘录。
                  </span>
                </div>
              </div>
              <div className="bot-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={attachmentMode === 'authorized'}
                  aria-label="解析单聊附件"
                  className={`bots-switch${attachmentMode === 'authorized' ? ' is-on' : ''}`}
                  disabled={!desktopReady && attachmentMode !== 'authorized'}
                  onClick={() => handleToggleAttachment(attachmentMode === 'authorized' ? 'off' : 'authorized')}
                >
                  <span className="bots-switch-thumb"/>
                </button>
              </div>
            </div>
          </div>
          {!desktopReady && (
            <p className="bots-settings-hint">
              新增授权范围或开启附件解析需在电脑桌面端确认；浏览器中可随时取消勾选或关闭。
            </p>
          )}
        </section>

        <section className="bots-settings-block" aria-label="定时计划">
          <h4 className="bots-pane-section-label">定时计划（上海时间）</h4>
          <div className="bot-inset-group">
            <div className="bot-inset-row is-compact">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  <Clock size={15}/>
                </span>
                <div className="bot-row-copy">
                  <strong className="bot-row-title">每日定时整理</strong>
                  <span className="bot-row-desc">
                    {me.policy.nextDueAt && enabled
                      ? `下次计划：${formatShanghaiDateTime(me.policy.nextDueAt)}`
                      : '当天错过计划时间，开机后合并补跑一次；跨日不逐日补跑。'}
                  </span>
                </div>
              </div>
              <div className="bot-row-control">
                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  aria-label="每日定时整理"
                  className={`bots-switch${enabled ? ' is-on' : ''}`}
                  disabled={!desktopReady && !enabled}
                  onClick={() => handleToggleEnabled(!enabled)}
                >
                  <span className="bots-switch-thumb"/>
                </button>
              </div>
            </div>

            <div className="bot-inset-row is-compact">
              <div className="bot-row-copy">
                <label className="bot-row-title" htmlFor="bots-local-time-input">计划时间</label>
                <span className="bot-row-desc">每日一次，零新对话不启动模型</span>
              </div>
              <div className="bot-row-control">
                <input
                  id="bots-local-time-input"
                  type="time"
                  className="bots-time-input bot-tabular"
                  value={localTime}
                  disabled={!desktopReady}
                  onChange={e => {
                    setLocalTime(e.target.value);
                    setError('');
                    setSavedNotice('');
                  }}
                />
              </div>
            </div>
          </div>
        </section>

        <section className="bots-settings-block" aria-label="只读能力与队列控制">
          <h4 className="bots-pane-section-label">安全边界与本机队列</h4>
          <div className="bot-inset-group">
            <div className="bot-inset-row is-compact">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  <PlugsConnected size={15}/>
                </span>
                <div className="bot-row-copy">
                  <strong className="bot-row-title">内置只读能力</strong>
                  <span className="bot-row-desc">
                    仅读取本人已授权单聊最近 80 条受限内容，禁止自动写客户档案或发消息。
                  </span>
                </div>
              </div>
              <div className="bot-row-control">
                <Link className="btn quiet" to="/settings?section=ai-mcp">查看边界</Link>
              </div>
            </div>

            <div className="bot-inset-row is-compact">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  <ShieldCheck size={15}/>
                </span>
                <div className="bot-row-copy">
                  <strong className="bot-row-title">本机队列控制</strong>
                  <span className="bot-row-desc">
                    {schedulerSupported
                      ? `当前状态：${schedulerMeta.label}`
                      : '可在编排设置中管理今日额度与已绑定电脑'}
                  </span>
                </div>
              </div>
              <div className="bot-row-control">
                {schedulerSupported && scheduler.available ? (
                  <Btn
                    disabled={desktopState.busyAction !== 'none'}
                    onClick={() => void handleToggleQueuePause()}
                  >
                    {scheduler.paused ? (
                      <>
                        <PlayCircle size={14} aria-hidden="true"/>
                        <span>恢复</span>
                      </>
                    ) : (
                      <>
                        <PauseCircle size={14} aria-hidden="true"/>
                        <span>暂停</span>
                      </>
                    )}
                  </Btn>
                ) : (
                  <Link className="btn quiet" to="/settings?section=ai-orchestration">前往编排</Link>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>

      <footer className="bots-settings-footer">
        <Btn quiet disabled={!isDirty || saving} onClick={handleResetDraft}>
          还原修改
        </Btn>
        <Btn
          primary
          disabled={!isDirty || saving}
          onClick={handleSaveClick}
        >
          {saving ? '正在保存…' : needsConsent ? '确认授权并保存' : '保存设置'}
        </Btn>
      </footer>

      {consentOpen && (
        <Modal
          title="确认本机智能体授权范围"
          subtitle="请确认以下数据使用边界后再开启或扩大整理范围"
          onClose={() => { if (!saving) setConsentOpen(false); }}
          closeDisabled={saving}
        >
          <div className="bot-consent-body">
            <ul className="bot-rule-list">
              <li className="bot-rule-item">
                <ShieldCheck size={15} className="bot-icon-ok" aria-hidden="true"/>
                <span>
                  <strong>数据去向：</strong>
                  待整理内容将发送至你当前电脑独立目录中所登录的官方模型服务，不经由他人账号或团队共享额度。
                </span>
              </li>
              <li className="bot-rule-item">
                <CheckCircle size={15} className="bot-icon-ok" aria-hidden="true"/>
                <span>
                  <strong>数据范围：</strong>
                  仅包含你勾选的本人有效账号单聊最近 80 条受限消息内容，不会读取未勾选账号或同事对话。
                </span>
              </li>
              <li className="bot-rule-item">
                <FileText size={15} className="bot-icon-ok" aria-hidden="true"/>
                <span>
                  <strong>附件说明：</strong>
                  {attachmentMode === 'authorized'
                    ? '本次已开启单聊附件解析，单次最多提取 6 份受限文件文本摘录（不传原件）。'
                    : '附件解析保持关闭，不会读取单聊中的文件附件。'}
                </span>
              </li>
              <li className="bot-rule-item">
                <Clock size={15} className="bot-icon-ok" aria-hidden="true"/>
                <span>
                  <strong>随时撤销：</strong>
                  你可以随时在助理设置取消勾选账号、关闭定时，或在「设置 → 编排」撤销已绑定电脑；所有建议都必须经你人工确认才会写入客户档案。
                </span>
              </li>
            </ul>

            {newlyApprovedAccounts.length > 0 && (
              <div className="bot-consent-summary">
                <span className="bot-consent-summary-label">本次新增授权账号</span>
                <div className="bot-inline-meta">
                  {newlyApprovedAccounts.map(acc => (
                    <span key={acc.id} className="bot-meta-chip">
                      {describeBotPlatform(acc.platform)} · {acc.label || acc.displayPhone || acc.id}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="bot-consent-actions">
              <Btn quiet disabled={saving} onClick={() => setConsentOpen(false)}>
                取消
              </Btn>
              <Btn primary disabled={saving} onClick={() => void submitWithDesktopConsent()}>
                {saving ? '正在确认并保存…' : '我已了解并确认授权'}
              </Btn>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

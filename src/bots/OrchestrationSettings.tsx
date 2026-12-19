import {useCallback, useEffect, useState, useSyncExternalStore} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowsClockwise,
  Clock,
  Desktop,
  Gauge,
  Globe,
  PauseCircle,
  PlayCircle,
  ShieldWarning,
  Trash,
  WarningCircle,
} from '@phosphor-icons/react';
import type {BotMeResponse} from '../bot-types';
import {
  botDesktopClient,
  describeBotSchedulerState,
  resolveBotSurfaceMode,
} from '../shared/bot-desktop-client';
import {
  BOTS_INVALIDATE_EVENT,
  botsSummaryStore,
  dispatchBotsInvalidate,
  fetchBotMe,
  revokeBotDevice,
} from '../shared/bots-client';
import {SettingsBand, SettingsHeader} from '../shared/SettingsFrame';
import {Btn} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {formatShanghaiDateTime} from './bots-layout';

function pillClass(tone: 'ok' | 'warn' | 'danger' | 'muted'): string {
  if (tone === 'ok') return 'st-status-pill is-ok';
  if (tone === 'warn') return 'st-status-pill is-warn';
  if (tone === 'danger') return 'st-status-pill is-danger';
  return 'st-status-pill is-muted';
}

export function OrchestrationSettings() {
  const desktopState = useSyncExternalStore(
    botDesktopClient.subscribe,
    botDesktopClient.getSnapshot,
  );
  const [me, setMe] = useState<BotMeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [confirmDeviceId, setConfirmDeviceId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState('');

  const loadData = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError('');
    try {
      const next = await fetchBotMe(signal);
      if (signal?.aborted) return;
      setMe(next);
      botsSummaryStore.applyFromMe(next);
    } catch (err) {
      if (signal?.aborted) return;
      setError(readableError(err instanceof Error ? err.message : '', '暂时无法读取编排状态，请稍后重试。'));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    void botDesktopClient.refreshStatus();
    void botDesktopClient.getSchedulerStatus();
    return () => controller.abort();
  }, [loadData]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onInvalidate = () => {
      void loadData();
      void botDesktopClient.getSchedulerStatus();
    };
    window.addEventListener(BOTS_INVALIDATE_EVENT, onInvalidate);
    return () => window.removeEventListener(BOTS_INVALIDATE_EVENT, onInvalidate);
  }, [loadData]);

  const surfaceMode = resolveBotSurfaceMode(desktopState);
  const desktopReady = surfaceMode === 'desktop_ready';
  const scheduler = desktopState.scheduler;
  const schedulerMeta = describeBotSchedulerState(scheduler.state, scheduler.paused);
  const canPauseToggle = desktopReady && desktopState.schedulerSupported && scheduler.available;

  const handleTogglePause = async () => {
    if (!canPauseToggle || desktopState.busyAction !== 'none') return;
    setActionNotice('');
    const next = await botDesktopClient.setSchedulerPaused(!scheduler.paused);
    setActionNotice(next.paused ? '已暂停本机队列，暂停期间不会领取新的整理任务。' : '已恢复本机队列运行。');
  };

  const handleBindDevice = async () => {
    if (!desktopReady || !desktopState.schedulerSupported || desktopState.busyAction !== 'none') return;
    setActionNotice('');
    const res = await botDesktopClient.bindServerDevice();
    if (res.ok) {
      setActionNotice('当前电脑已完成绑定。');
      dispatchBotsInvalidate('orchestration-bind');
      await loadData();
    } else if (res.error) {
      setError(res.error);
    }
  };

  const handleRevokeDevice = async (deviceId: string) => {
    if (!me || revokingId) return;
    setRevokingId(deviceId);
    setError('');
    setActionNotice('');
    try {
      const updatedPolicy = await revokeBotDevice(deviceId, me.policy.version);
      setConfirmDeviceId(null);
      setMe(prev => (prev ? {...prev, policy: updatedPolicy} : prev));
      if (scheduler.deviceId && scheduler.deviceId === deviceId && desktopReady) {
        await botDesktopClient.revokeDevice();
      }
      setActionNotice('已撤销该电脑的运行授权。');
      await loadData();
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '未能撤销该设备，请刷新后重试。'));
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <section className="panel bot-settings-panel">
      <SettingsHeader
        title="编排"
        help="查看本机单并发整理队列、每日定时与同日补跑规则、今日整理额度及已绑定的电脑。"
        actions={(
          <div className="bot-inline-actions">
            <Link className="btn" to="/bots">打开 Bots 工作台</Link>
            <Btn
              disabled={loading}
              onClick={() => {
                void loadData();
                void botDesktopClient.refreshStatus();
                void botDesktopClient.getSchedulerStatus();
              }}
            >
              <ArrowsClockwise size={14} aria-hidden="true"/>
              <span>{loading ? '正在刷新…' : '刷新'}</span>
            </Btn>
          </div>
        )}
      />

      {error && (
        <div className="bot-alert" role="alert">
          <WarningCircle size={16} className="bot-icon-danger" aria-hidden="true"/>
          <span>{error}</span>
          <Btn onClick={() => void loadData()}>重试</Btn>
        </div>
      )}

      {actionNotice && (
        <div className="bot-notice-strip" role="status">
          <span>{actionNotice}</span>
        </div>
      )}

      <SettingsBand
        title="本机单并发队列"
        help="每台电脑同一时间仅整理一条单聊，避免卡顿或重复消耗额度。"
      >
        <div className="bot-inset-group">
          {surfaceMode === 'loading' ? (
            <div className="bot-inset-row" role="status">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  <Desktop size={16}/>
                </span>
                <div className="bot-row-copy">
                  <strong className="bot-row-title">正在读取本机队列状态…</strong>
                  <span className="bot-row-desc">正在核对当前电脑的智能体运行状态与绑定信息。</span>
                </div>
              </div>
              <div className="bot-row-control">
                <span className="st-status-pill is-muted">读取中</span>
              </div>
            </div>
          ) : surfaceMode === 'web_degraded' ? (
            <div className="bot-inset-row">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  <Globe size={16}/>
                </span>
                <div className="bot-row-copy">
                  <strong className="bot-row-title">当前在浏览器打开</strong>
                  <span className="bot-row-desc">
                    本机定时与后台整理队列仅在电脑桌面端运行；你仍可在此查看今日额度或撤销已绑定电脑。
                  </span>
                </div>
              </div>
              <div className="bot-row-control">
                <span className="st-status-pill is-muted">仅桌面端运行</span>
              </div>
            </div>
          ) : surfaceMode === 'desktop_error' ? (
            <div className="bot-inset-row" role="alert">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  <WarningCircle size={16} className="bot-icon-danger"/>
                </span>
                <div className="bot-row-copy">
                  <strong className="bot-row-title">暂时无法读取本机队列状态</strong>
                  <span className="bot-row-desc">
                    {desktopState.error || '请确认已正常登录且设备未锁屏后重试。'}
                  </span>
                </div>
              </div>
              <div className="bot-row-control">
                <Btn
                  primary
                  disabled={desktopState.busyAction !== 'none'}
                  onClick={() => {
                    void botDesktopClient.refreshStatus();
                    void botDesktopClient.getSchedulerStatus();
                  }}
                >
                  <ArrowsClockwise size={14} aria-hidden="true"/>
                  <span>{desktopState.busyAction === 'refresh' ? '正在重试…' : '重试'}</span>
                </Btn>
              </div>
            </div>
          ) : (
            <div className="bot-inset-row">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  <Desktop size={16}/>
                </span>
                <div className="bot-row-copy">
                  <div className="bot-row-title-line">
                    <strong className="bot-row-title">当前电脑执行队列</strong>
                    <span className={pillClass(schedulerMeta.tone)}>{schedulerMeta.label}</span>
                  </div>
                  <span className="bot-row-desc">
                    {scheduler.paused
                      ? '本机队列已暂停，恢复前不会自动领取定时任务。'
                      : scheduler.lastSyncAt
                        ? `最近一次状态更新：${formatShanghaiDateTime(scheduler.lastSyncAt)}`
                        : '桌面端保持在线且未锁屏时，按计划顺序整理已授权单聊。'}
                  </span>
                </div>
              </div>
              <div className="bot-row-control">
                {canPauseToggle ? (
                  <Btn
                    disabled={desktopState.busyAction !== 'none'}
                    onClick={() => void handleTogglePause()}
                  >
                    {scheduler.paused ? (
                      <>
                        <PlayCircle size={14} aria-hidden="true"/>
                        <span>恢复队列</span>
                      </>
                    ) : (
                      <>
                        <PauseCircle size={14} aria-hidden="true"/>
                        <span>暂停队列</span>
                      </>
                    )}
                  </Btn>
                ) : (
                  <span className="st-status-pill is-muted">待绑定桌面</span>
                )}
              </div>
            </div>
          )}
        </div>
      </SettingsBand>

      <SettingsBand
        title="同日补跑与保护开关"
        help="采用上海时间每日一次节奏，错过当天时间只在开机后补跑一次。"
      >
        <div className="bot-inset-group">
          <div className="bot-inset-row">
            <div className="bot-row-lead">
              <span className="bot-row-icon" aria-hidden="true">
                <Clock size={16}/>
              </span>
              <div className="bot-row-copy">
                <strong className="bot-row-title">同日合并补跑规则</strong>
                <span className="bot-row-desc">
                  {me?.policy.enabled
                    ? `已开启上海时间每日 ${me.policy.localTime} 定时整理。当天关机错过计划时间，同日开机后会合并补跑一次；跨日不逐日补跑，无新变化不启动模型。`
                    : '每日定时整理当前未开启。开启后按上海时间每日一次运行，当天错过开机仅补跑一次，跨日不逐日堆积。'}
                </span>
              </div>
            </div>
            <div className="bot-row-control">
              <span className={`st-status-pill ${me?.policy.enabled ? 'is-ok' : 'is-muted'}`}>
                {me?.policy.enabled ? `每日 ${me.policy.localTime}` : '未开启'}
              </span>
            </div>
          </div>

          <div className="bot-inset-row">
            <div className="bot-row-lead">
              <span className="bot-row-icon" aria-hidden="true">
                <ShieldWarning size={16} className={me?.killSwitch.disabled ? 'bot-icon-danger' : undefined}/>
              </span>
              <div className="bot-row-copy">
                <strong className="bot-row-title">全局急停保护</strong>
                <span className="bot-row-desc">
                  {me?.killSwitch.disabled
                    ? (me.killSwitch.reason || '管理员已暂停整个工作区的智能体任务派发。')
                    : '工作区智能体运行通道正常，可按个人授权范围有序整理。'}
                </span>
              </div>
            </div>
            <div className="bot-row-control">
              <span className={`st-status-pill ${me?.killSwitch.disabled ? 'is-danger' : 'is-ok'}`}>
                {me?.killSwitch.disabled ? '已急停' : '正常开放'}
              </span>
            </div>
          </div>
        </div>
      </SettingsBand>

      <SettingsBand
        title="今日整理额度"
        help="工作区总额度与个人自动整理额度每日零点（上海时间）重置，无变化对话不计入。"
      >
        <div className="bot-inset-group">
          <div className="bot-inset-row">
            <div className="bot-row-lead">
              <span className="bot-row-icon" aria-hidden="true">
                <Gauge size={16}/>
              </span>
              <div className="bot-row-copy">
                <strong className="bot-row-title">个人自动整理额度</strong>
                <span className="bot-row-desc">
                  本人每日自动整理次数上限，预留工作区额度给手动整理使用。
                </span>
              </div>
            </div>
            <div className="bot-row-control">
              <span className="bot-metric bot-tabular">
                {me ? `${me.quota.personalAutoUsed} / ${me.quota.personalAutoLimit}` : '—'}
              </span>
            </div>
          </div>

          <div className="bot-inset-row">
            <div className="bot-row-lead">
              <span className="bot-row-icon" aria-hidden="true">
                <Gauge size={16}/>
              </span>
              <div className="bot-row-copy">
                <strong className="bot-row-title">工作区今日总额度</strong>
                <span className="bot-row-desc">
                  {me?.quota.dayKey ? `统计日期：${me.quota.dayKey}（上海时间）` : '全团队手动与自动整理共用每日上限。'}
                </span>
              </div>
            </div>
            <div className="bot-row-control">
              <span className="bot-metric bot-tabular">
                {me ? `${me.quota.workspaceUsed} / ${me.quota.workspaceLimit}` : '—'}
              </span>
            </div>
          </div>
        </div>
      </SettingsBand>

      <SettingsBand
        title="已绑定电脑"
        help="每人最多绑定 3 台本人使用的电脑，更换或停用电脑时可在此随时撤销。"
        action={desktopReady && desktopState.schedulerSupported && !scheduler.serverBound ? (
          <Btn
            primary
            disabled={desktopState.busyAction !== 'none'}
            onClick={() => void handleBindDevice()}
          >
            {desktopState.busyAction === 'bind' ? '正在绑定…' : '绑定当前电脑'}
          </Btn>
        ) : undefined}
      >
        <div className="bot-inset-group">
          {!me || me.policy.allowedDevices.length === 0 ? (
            <div className="bot-inset-row">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  <Desktop size={16}/>
                </span>
                <div className="bot-row-copy">
                  <strong className="bot-row-title">尚未绑定执行电脑</strong>
                  <span className="bot-row-desc">
                    请在电脑桌面端登录本人账号后绑定当前电脑，即可开启每日定时或手动本机整理。
                  </span>
                </div>
              </div>
              <div className="bot-row-control">
                <span className="st-status-pill is-muted">0 / 3</span>
              </div>
            </div>
          ) : (
            me.policy.allowedDevices.map(device => {
              const isCurrent = scheduler.deviceId === device.deviceId;
              const confirming = confirmDeviceId === device.deviceId;
              const busy = revokingId === device.deviceId;
              return (
                <div key={device.deviceId} className="bot-inset-row">
                  <div className="bot-row-lead">
                    <span className="bot-row-icon" aria-hidden="true">
                      <Desktop size={16}/>
                    </span>
                    <div className="bot-row-copy">
                      <div className="bot-row-title-line">
                        <strong className="bot-row-title">{device.label || '已绑定电脑'}</strong>
                        {isCurrent && <span className="st-status-pill is-ok">当前电脑</span>}
                      </div>
                      <div className="bot-inline-meta">
                        <span className="bot-meta-chip bot-mono">{device.fingerprintShort}</span>
                        <span className="bot-meta-chip bot-tabular">
                          绑定于 {formatShanghaiDateTime(device.boundAt)}
                        </span>
                        {device.lastSeenAt && (
                          <span className="bot-meta-chip bot-tabular">
                            最近在线 {formatShanghaiDateTime(device.lastSeenAt)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="bot-row-control">
                    {confirming ? (
                      <div className="bot-inline-actions">
                        <Btn
                          danger
                          disabled={busy}
                          onClick={() => void handleRevokeDevice(device.deviceId)}
                        >
                          {busy ? '正在撤销…' : '确认撤销'}
                        </Btn>
                        <Btn quiet disabled={busy} onClick={() => setConfirmDeviceId(null)}>
                          取消
                        </Btn>
                      </div>
                    ) : (
                      <Btn
                        disabled={revokingId !== null}
                        onClick={() => setConfirmDeviceId(device.deviceId)}
                      >
                        <Trash size={14} aria-hidden="true"/>
                        <span>撤销此设备</span>
                      </Btn>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </SettingsBand>
    </section>
  );
}

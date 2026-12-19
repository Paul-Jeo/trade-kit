import {useEffect, useState, useSyncExternalStore} from 'react';
import {
  ArrowsClockwise,
  CheckCircle,
  Desktop,
  Gauge,
  Globe,
  Key,
  Play,
  ShieldCheck,
  StopCircle,
  Terminal,
  Translate,
  UserCheck,
  WarningCircle,
} from '@phosphor-icons/react';
import type {BotReasoningEffort} from '../bot-desktop-bridge';
import {
  BOT_EFFORT_OPTIONS,
  botDesktopClient,
  describeBotCliState,
  describeBotContainment,
  describeBotRunPhase,
  formatBotDuration,
  isBotRunActive,
  resolveBotSurfaceMode,
} from '../shared/bot-desktop-client';
import {SettingsBand, SettingsHeader} from '../shared/SettingsFrame';
import {Btn} from '../shared/ui';
import {readableError} from '../shared/ui-errors';

function formatCheckedAt(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('zh-CN', {hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false});
}

function statusPillClass(tone: 'ok' | 'warn' | 'danger' | 'muted'): string {
  if (tone === 'ok') return 'st-status-pill is-ok';
  if (tone === 'warn') return 'st-status-pill is-warn';
  if (tone === 'danger') return 'st-status-pill is-danger';
  return 'st-status-pill is-muted';
}

export function PersonalAiSettings({
  isAdmin,
  onOpenTranslation,
}: {
  isAdmin: boolean;
  onOpenTranslation?: () => void;
}) {
  const clientState = useSyncExternalStore(
    botDesktopClient.subscribe,
    botDesktopClient.getSnapshot,
  );
  const [confirmingRevoke, setConfirmingRevoke] = useState(false);

  useEffect(() => {
    void botDesktopClient.refreshStatus();
  }, []);

  const {busyAction, status, progress, lastSmokeResult, error} = clientState;
  const surfaceMode = resolveBotSurfaceMode(clientState);
  const desktopAvailable = surfaceMode === 'desktop_ready';
  const isRunning = busyAction === 'smoke' || isBotRunActive(status.activePhase);
  const cliMeta = describeBotCliState(status.cliState, desktopAvailable);
  const checkedAtText = formatCheckedAt(status.lastCheckedAt);
  const showConfirmRevoke = confirmingRevoke && status.deviceBound;
  const invalidDeviceBinding = status.deviceBound && !status.deviceFingerprintShort && status.cliState === 'error';

  const smokeBlocked =
    !desktopAvailable ||
    status.cliState === 'missing_cli' ||
    status.cliState === 'unauthenticated' ||
    status.cliState === 'blocked_shared_host' ||
    status.cliState === 'containment_unavailable';

  const activeError = error || (desktopAvailable && status.lastError
    ? readableError(status.lastError, '本机运行环境遇到异常，请重新检查或重试。')
    : '');

  const handleEffortChange = (effort: BotReasoningEffort) => {
    if (!desktopAvailable || busyAction !== 'none' || isRunning || status.defaultEffort === effort) return;
    void botDesktopClient.setDefaultEffort(effort);
  };

  const handleStartSmoke = () => {
    if (smokeBlocked || busyAction !== 'none' || isRunning) return;
    setConfirmingRevoke(false);
    void botDesktopClient.startSmokeTest({effort: status.defaultEffort});
  };

  const handleCancelRun = () => {
    if (!isRunning || busyAction === 'cancel') return;
    void botDesktopClient.cancelRun(status.activeRunId ?? progress?.runId ?? undefined);
  };

  const handleRevokeDevice = async () => {
    setConfirmingRevoke(false);
    await botDesktopClient.revokeDevice();
  };

  return (
    <section className="panel bot-settings-panel">
      <SettingsHeader
        title="智能体与账户"
        help="本机智能体在当前电脑的独立目录中运行，不会读取日常命令行配置，所有业务变更均需人工确认。"
        actions={desktopAvailable ? (
          <Btn
            disabled={busyAction !== 'none' || isRunning}
            onClick={() => void botDesktopClient.checkCli()}
          >
            <ArrowsClockwise size={14} aria-hidden="true"/>
            <span>{busyAction === 'check' ? '正在检查…' : '重新检查'}</span>
          </Btn>
        ) : undefined}
      />

      <SettingsBand
        title="本机运行环境"
        help="仅在安装并打开电脑桌面端时生效；网页浏览器仅查看状态与安全规则。"
      >
        {surfaceMode === 'loading' ? (
          <div className="bot-inset-group" role="status">
            <div className="bot-inset-row">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  <Desktop size={16}/>
                </span>
                <div className="bot-row-copy">
                  <strong className="bot-row-title">正在读取本机状态…</strong>
                  <span className="bot-row-desc">正在核对当前电脑的智能体环境与绑定记录。</span>
                </div>
              </div>
              <span className="st-status-pill is-muted">读取中</span>
            </div>
          </div>
        ) : surfaceMode === 'web_degraded' ? (
          <div className="bot-inset-group" role="status">
            <div className="bot-inset-row">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  <Globe size={16}/>
                </span>
                <div className="bot-row-copy">
                  <strong className="bot-row-title">当前在浏览器打开</strong>
                  <span className="bot-row-desc">
                    本机智能体仅在电脑桌面端可用。请在电脑桌面应用中登录本人账号后检查本机 Codex 环境并运行自检。
                  </span>
                </div>
              </div>
              <div className="bot-row-control">
                <span className="st-status-pill is-muted">仅桌面端可用</span>
              </div>
            </div>
          </div>
        ) : surfaceMode === 'desktop_error' ? (
          <div className="bot-inset-group" role="alert">
            <div className="bot-inset-row">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  <WarningCircle size={16} className="bot-icon-danger"/>
                </span>
                <div className="bot-row-copy">
                  <strong className="bot-row-title">暂时无法读取本机状态</strong>
                  <span className="bot-row-desc">
                    {error || '本机智能体暂时不可用，请确认已正常登录且设备未锁屏后重试。'}
                  </span>
                </div>
              </div>
              <div className="bot-row-control">
                <Btn
                  primary
                  disabled={busyAction !== 'none'}
                  onClick={() => void botDesktopClient.refreshStatus()}
                >
                  <ArrowsClockwise size={14} aria-hidden="true"/>
                  <span>{busyAction === 'refresh' ? '正在重试…' : '重试'}</span>
                </Btn>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="bot-inset-group">
              <div className="bot-inset-row">
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true">
                    <Terminal size={16}/>
                  </span>
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">本机 Codex CLI</strong>
                    <span className="bot-row-desc">{cliMeta.detail}</span>
                    {(status.cliVersion || status.containmentMode !== 'unavailable' || checkedAtText) && (
                      <div className="bot-inline-meta">
                        {status.cliVersion && (
                          <span className="bot-meta-chip bot-mono">v{status.cliVersion.replace(/^v/i, '')}</span>
                        )}
                        <span className="bot-meta-chip">{describeBotContainment(status.containmentMode)}</span>
                        {checkedAtText && (
                          <span className="bot-meta-chip bot-tabular">上次检查 {checkedAtText}</span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
                <div className="bot-row-control">
                  <span className={statusPillClass(cliMeta.tone)} role="status">{cliMeta.label}</span>
                </div>
              </div>

              <div className="bot-inset-row">
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true">
                    <Key size={16}/>
                  </span>
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">独立隔离目录</strong>
                    <span className="bot-row-desc">
                      按成员账号隔离存放官方登录状态，不读取你日常电脑配置或他人凭据。
                    </span>
                  </div>
                </div>
                <div className="bot-row-control">
                  <span className={`st-status-pill ${status.isolatedHomeReady ? 'is-ok' : 'is-muted'}`}>
                    {status.isolatedHomeReady ? '已就绪' : '待初始化'}
                  </span>
                </div>
              </div>

              <div className="bot-inset-row">
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true">
                    <Desktop size={16}/>
                  </span>
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">本机设备绑定</strong>
                    <span className="bot-row-desc">
                      {invalidDeviceBinding
                        ? '当前电脑的设备绑定已损坏或无法读取，请点击右侧按钮解除绑定后重新检查。'
                        : status.deviceBound
                          ? (
                            <>
                              当前电脑已绑定本人账号
                              {status.deviceFingerprintShort && (
                                <>
                                  {' · 标识 '}
                                  <code className="bot-mono">{status.deviceFingerprintShort}</code>
                                </>
                              )}
                            </>
                          )
                          : '当前电脑尚未建立个人绑定，完成本机检查后将自动绑定。'}
                    </span>
                  </div>
                </div>
                <div className="bot-row-control">
                  {status.deviceBound ? (
                    showConfirmRevoke ? (
                      <div className="bot-inline-actions">
                        <Btn
                          danger
                          disabled={busyAction !== 'none' || isRunning}
                          onClick={() => void handleRevokeDevice()}
                        >
                          {busyAction === 'revoke' ? '正在解除…' : '确认解除'}
                        </Btn>
                        <Btn
                          quiet
                          disabled={busyAction !== 'none'}
                          onClick={() => setConfirmingRevoke(false)}
                        >
                          取消
                        </Btn>
                      </div>
                    ) : (
                      <Btn
                        disabled={busyAction !== 'none' || isRunning}
                        onClick={() => setConfirmingRevoke(true)}
                      >
                        解除本机绑定
                      </Btn>
                    )
                  ) : (
                    <span className="st-status-pill is-muted">未绑定</span>
                  )}
                </div>
              </div>

              <div className="bot-inset-row">
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true">
                    <Gauge size={16}/>
                  </span>
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">默认推理档位</strong>
                    <span className="bot-row-desc">
                      {BOT_EFFORT_OPTIONS.find(o => o.value === status.defaultEffort)?.hint ?? '控制智能体思考细致程度。'}
                    </span>
                  </div>
                </div>
                <div className="bot-row-control">
                  <div className="bot-segmented" role="radiogroup" aria-label="默认推理档位">
                    {BOT_EFFORT_OPTIONS.map(option => {
                      const active = status.defaultEffort === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={`bot-seg-btn${active ? ' is-active' : ''}`}
                          disabled={busyAction !== 'none' || isRunning}
                          onClick={() => handleEffortChange(option.value)}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="bot-inset-row">
                <div className="bot-row-lead">
                  <span className="bot-row-icon" aria-hidden="true">
                    <Play size={16}/>
                  </span>
                  <div className="bot-row-copy">
                    <strong className="bot-row-title">合成样本自检</strong>
                    <span className="bot-row-desc">
                      使用内置模拟对话测试响应速度与结果格式，不访问任何真实客户记录。
                    </span>
                  </div>
                </div>
                <div className="bot-row-control">
                  {isRunning ? (
                    <Btn
                      disabled={busyAction === 'cancel'}
                      onClick={handleCancelRun}
                    >
                      <StopCircle size={14} aria-hidden="true"/>
                      <span>{busyAction === 'cancel' ? '正在取消…' : '取消自检'}</span>
                    </Btn>
                  ) : (
                    <Btn
                      primary
                      disabled={smokeBlocked || busyAction !== 'none'}
                      onClick={handleStartSmoke}
                    >
                      <Play size={14} aria-hidden="true"/>
                      <span>一键自检</span>
                    </Btn>
                  )}
                </div>
              </div>
            </div>

            {isRunning && (
              <div className="bot-run-banner" role="status" aria-live="polite">
                <div className="bot-run-head">
                  <span className="bot-run-title">
                    {progress?.message || describeBotRunPhase(progress?.phase ?? status.activePhase)}
                  </span>
                  <span className="bot-run-phase">{describeBotRunPhase(progress?.phase ?? status.activePhase)}</span>
                </div>
                <div className="bot-progress-track" aria-hidden="true">
                  <span className="bot-progress-bar"/>
                </div>
              </div>
            )}

            {lastSmokeResult && !isRunning && (
              <div
                className={`bot-result-box ${lastSmokeResult.ok ? 'is-ok' : lastSmokeResult.phase === 'cancelled' ? 'is-muted' : 'is-warn'}`}
                role="status"
                aria-live="polite"
              >
                <div className="bot-result-head">
                  <div className="bot-result-title">
                    {lastSmokeResult.ok ? (
                      <CheckCircle size={16} className="bot-icon-ok" aria-hidden="true"/>
                    ) : (
                      <WarningCircle size={16} className="bot-icon-warn" aria-hidden="true"/>
                    )}
                    <strong>
                      {lastSmokeResult.ok
                        ? '本机自检通过'
                        : lastSmokeResult.phase === 'cancelled'
                          ? '已取消本次自检'
                          : '本机自检未完成'}
                    </strong>
                  </div>
                  <div className="bot-result-metrics bot-tabular">
                    <span>总耗时 {formatBotDuration(lastSmokeResult.durationMs)}</span>
                    {lastSmokeResult.timings.startupMs > 0 && (
                      <span>启动 {formatBotDuration(lastSmokeResult.timings.startupMs)}</span>
                    )}
                  </div>
                </div>
                {lastSmokeResult.ok && lastSmokeResult.output && (
                  <div className="bot-result-body">
                    <p>{lastSmokeResult.output.summary}</p>
                    <div className="bot-inline-meta">
                      {lastSmokeResult.output.proposedStage && (
                        <span className="bot-meta-chip">建议阶段 {lastSmokeResult.output.proposedStage}</span>
                      )}
                      <span className="bot-meta-chip bot-tabular">
                        风险提醒 {lastSmokeResult.output.riskCount} 项
                      </span>
                    </div>
                  </div>
                )}
                {!lastSmokeResult.ok && (
                  <div className="bot-result-footer">
                    <span>
                      {lastSmokeResult.phase === 'cancelled'
                        ? '已安全停止当前自检，可随时重新运行。'
                        : readableError(lastSmokeResult.error, '自检未完成，请检查本机环境后重试。')}
                    </span>
                    <Btn disabled={smokeBlocked || busyAction !== 'none'} onClick={handleStartSmoke}>
                      重新自检
                    </Btn>
                  </div>
                )}
              </div>
            )}

            {activeError && (!lastSmokeResult || lastSmokeResult.ok) && (
              <div className="bot-alert" role="alert">
                <WarningCircle size={16} className="bot-icon-danger" aria-hidden="true"/>
                <span>{activeError}</span>
                <Btn disabled={busyAction !== 'none' || isRunning} onClick={() => void botDesktopClient.checkCli()}>
                  重试
                </Btn>
              </div>
            )}
          </>
        )}
      </SettingsBand>

      <SettingsBand title="运行安全边界">
        <div className="bot-inset-group">
          <div className="bot-inset-row">
            <div className="bot-row-lead">
              <span className="bot-row-icon" aria-hidden="true">
                <Key size={16}/>
              </span>
              <div className="bot-row-copy">
                <strong className="bot-row-title">独立目录登录，不碰个人配置</strong>
                <span className="bot-row-desc">
                  仅在个人专属隔离目录内使用你自己的官方登录态，不读取电脑日常命令行配置，不跨成员共享账号。
                </span>
              </div>
            </div>
          </div>

          <div className="bot-inset-row">
            <div className="bot-row-lead">
              <span className="bot-row-icon" aria-hidden="true">
                <ShieldCheck size={16}/>
              </span>
              <div className="bot-row-copy">
                <strong className="bot-row-title">只读隔离运行，不改电脑文件</strong>
                <span className="bot-row-desc">
                  智能体仅在受限空目录内只读运行，关闭额外本机命令与上网能力，退出或锁屏时自动回收进程。
                </span>
              </div>
            </div>
          </div>

          <div className="bot-inset-row">
            <div className="bot-row-lead">
              <span className="bot-row-icon" aria-hidden="true">
                <UserCheck size={16}/>
              </span>
              <div className="bot-row-copy">
                <strong className="bot-row-title">本机结果均需人工确认</strong>
                <span className="bot-row-desc">
                  所有整理建议与单证草稿都会标记为待核对，未经你亲手确认，不会改写客户档案、新建订单或导出正式文件。
                </span>
              </div>
            </div>
          </div>
        </div>
      </SettingsBand>

      {isAdmin && (
        <SettingsBand
          title="工作区全局状态"
          help="仅管理员可见。成员各自的本机智能体仍独立运行，互不可见。"
        >
          <div className="bot-inset-group">
            <div className="bot-inset-row">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  <ShieldCheck size={16}/>
                </span>
                <div className="bot-row-copy">
                  <strong className="bot-row-title">当前阶段保护策略</strong>
                  <span className="bot-row-desc">
                    仅开放本人已授权单聊的 CRM 整理与单证预填提案，禁止外部自定义命令与外发消息。
                  </span>
                </div>
              </div>
              <div className="bot-row-control">
                <span className="st-status-pill is-ok">安全保护中</span>
              </div>
            </div>

            <div className="bot-inset-row">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  <Translate size={16}/>
                </span>
                <div className="bot-row-copy">
                  <strong className="bot-row-title">团队翻译服务</strong>
                  <span className="bot-row-desc">
                    单据与聊天自动翻译的额度与备用服务在「翻译服务」页面统一维护。
                  </span>
                </div>
              </div>
              {onOpenTranslation && (
                <div className="bot-row-control">
                  <Btn onClick={onOpenTranslation}>前往翻译服务</Btn>
                </div>
              )}
            </div>
          </div>
        </SettingsBand>
      )}
    </section>
  );
}

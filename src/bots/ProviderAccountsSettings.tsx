import {useEffect, useState, useSyncExternalStore} from 'react';
import {
  ArrowSquareOut,
  ArrowsClockwise,
  Check,
  CheckCircle,
  Copy,
  Desktop,
  Key,
  SignOut,
  UserCircle,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import type {BotCodexAccountInfo, BotCodexAccountMode} from '../bot-desktop-bridge';
import {botDesktopClient} from '../shared/bot-desktop-client';
import {
  fetchTranslationConfig,
  saveTranslationConfig,
  testTranslationConfig,
  type TranslationApiConfigStatus,
} from '../shared/bots-client';
import {SettingsBand, SettingsHeader} from '../shared/SettingsFrame';
import {clearSavedDraft} from '../shared/translation-client';
import {useUnsavedChanges} from '../shared/UnsavedChanges';
import {readableError} from '../shared/ui-errors';

function formatPlanLabel(plan: string | null): string {
  if (!plan) return '';
  const lower = plan.toLowerCase();
  if (lower === 'plus') return 'Plus';
  if (lower === 'pro') return 'Pro';
  if (lower === 'team') return 'Team';
  if (lower === 'enterprise') return 'Enterprise';
  if (lower === 'free') return 'Free';
  return plan;
}

function accountSubtitle(account: BotCodexAccountInfo): string {
  if (account.loggedIn) {
    const parts: string[] = [];
    if (account.email) parts.push(account.email);
    const plan = formatPlanLabel(account.plan);
    if (plan) parts.push(plan);
    if (parts.length > 0) return parts.join(' · ');
    return account.mode === 'system' ? '已复用本机默认 Codex 登录' : '已完成独立 Codex 登录';
  }
  return account.mode === 'system'
    ? '读取本机默认 ~/.codex 登录态'
    : '使用独立账号目录登录，不改动本机其他工具';
}

export function ProviderAccountsSettings({isAdmin}: {isAdmin: boolean}) {
  const desktopState = useSyncExternalStore(
    botDesktopClient.subscribe,
    botDesktopClient.getSnapshot,
  );
  const codex = desktopState.codexAccounts;
  const desktopAvailable = desktopState.bridgePresent && desktopState.codexAccountsSupported;
  const codexBusy = desktopState.busyAction === 'codex_accounts';

  const [copiedUrl, setCopiedUrl] = useState(false);

  // Unified Translation API state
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

  const formDirty = isAdmin && config !== null && (
    apiKey.trim().length > 0 ||
    baseUrl.trim() !== (config.baseUrl ?? '') ||
    model.trim() !== (config.model ?? '')
  );
  useUnsavedChanges(formDirty);

  useEffect(() => {
    if (desktopState.bridgePresent) {
      void botDesktopClient.getCodexAccounts();
    }
  }, [desktopState.bridgePresent]);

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

  const handleCopyLoginUrl = async () => {
    if (!codex.pendingLoginUrl) return;
    try {
      await navigator.clipboard.writeText(codex.pendingLoginUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      /* clipboard may be unavailable */
    }
  };

  const handleLogin = (mode: BotCodexAccountMode) => {
    void botDesktopClient.startCodexLogin(mode);
  };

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
    <section className="panel bot-settings-panel">
      <SettingsHeader
        title="AI 提供商账号"
        help="登录本机 Codex 账号供 Bots 使用，并统一管理单据与聊天的翻译 API。"
      />

      <SettingsBand
        title="Codex 账户"
        help="通过本机 Codex 官方登录执行 Bots 对话与任务，支持自动刷新登录状态。"
      >
        {!desktopState.bridgePresent ? (
          <div className="bot-inset-group">
            <div className="bot-inset-row">
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true">
                  <Desktop size={16}/>
                </span>
                <div className="bot-row-copy">
                  <strong className="bot-row-title">仅电脑桌面端可用</strong>
                  <span className="bot-row-desc">
                    请在桌面客户端中打开此页面登录本机 Codex 账号。
                  </span>
                </div>
              </div>
              <span className="st-status-pill is-muted">浏览器模式</span>
            </div>
          </div>
        ) : !desktopAvailable ? (
          <div className="bot-inset-group">
            <div className="bot-inset-row">
              <div className="bot-row-copy">
                <strong className="bot-row-title">桌面端版本较旧</strong>
                <span className="bot-row-desc">请更新电脑桌面端后使用 Codex 账号登录。</span>
              </div>
              <span className="st-status-pill is-warn">需更新</span>
            </div>
          </div>
        ) : (
          <>
            <div className="bot-band-toolbar">
              <div className="bot-band-toolbar-meta">
                {codex.cliInstalled ? (
                  <span className="st-status-pill is-ok">
                    {codex.cliVersion ? `Codex ${codex.cliVersion}` : 'Codex 已安装'}
                  </span>
                ) : codex.lastCheckedAt ? (
                  <span className="st-status-pill is-warn">未检测到 Codex CLI</span>
                ) : (
                  <span className="st-status-pill is-muted">正在检查…</span>
                )}
              </div>
              <div className="bot-inline-actions">
                <button
                  type="button"
                  className="btn quiet"
                  disabled={codexBusy}
                  onClick={() => void botDesktopClient.refreshCodexAccounts()}
                >
                  <ArrowsClockwise size={14} aria-hidden="true"/>
                  <span>刷新</span>
                </button>
                {codex.cliInstalled && (
                  codex.loginInProgress ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void botDesktopClient.cancelCodexLogin()}
                    >
                      <X size={14} aria-hidden="true"/>
                      <span>取消登录</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn primary"
                      disabled={codexBusy}
                      onClick={() => handleLogin('isolated')}
                    >
                      <UserCircle size={15} aria-hidden="true"/>
                      <span>使用 Codex 登录</span>
                    </button>
                  )
                )}
              </div>
            </div>

            {codex.loginInProgress && (
              <div className="bot-login-pending" role="status">
                <div className="bot-login-pending-copy">
                  <strong>正在等待浏览器完成 Codex 登录…</strong>
                  <span>完成授权后会自动识别账号并刷新状态。</span>
                  {codex.pendingLoginUrl && (
                    <code className="bot-mono bot-login-url">{codex.pendingLoginUrl}</code>
                  )}
                </div>
                <div className="bot-inline-actions">
                  {codex.pendingLoginUrl && (
                    <>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void botDesktopClient.openExternalUrl(codex.pendingLoginUrl!)}
                      >
                        <ArrowSquareOut size={14} aria-hidden="true"/>
                        <span>浏览器打开</span>
                      </button>
                      <button
                        type="button"
                        className="btn quiet"
                        onClick={() => void handleCopyLoginUrl()}
                      >
                        {copiedUrl ? <Check size={14} aria-hidden="true"/> : <Copy size={14} aria-hidden="true"/>}
                        <span>{copiedUrl ? '已复制' : '复制链接'}</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="btn quiet"
                    onClick={() => void botDesktopClient.cancelCodexLogin()}
                  >
                    <span>取消</span>
                  </button>
                </div>
              </div>
            )}

            {codex.cliInstalled && codex.accounts.length > 0 && (
              <div className="bot-inset-group">
                {codex.accounts.map(account => (
                  <div key={account.id} className="bot-inset-row">
                    <div className="bot-row-lead">
                      <span className="bot-row-icon" aria-hidden="true">
                        <UserCircle size={16}/>
                      </span>
                      <div className="bot-row-copy">
                        <div className="bot-row-title-line">
                          <strong className="bot-row-title">{account.label}</strong>
                          {account.active && account.loggedIn ? (
                            <span className="st-status-pill is-ok">当前使用</span>
                          ) : account.loggedIn ? (
                            <span className="st-status-pill is-muted">已登录</span>
                          ) : (
                            <span className="st-status-pill is-muted">未登录</span>
                          )}
                        </div>
                        <span className="bot-row-desc">{accountSubtitle(account)}</span>
                      </div>
                    </div>

                    <div className="bot-row-control">
                      {!account.loggedIn ? (
                        <button
                          type="button"
                          className="btn"
                          disabled={codexBusy || codex.loginInProgress}
                          onClick={() => handleLogin(account.mode)}
                        >
                          <span>使用 Codex 登录</span>
                        </button>
                      ) : (
                        <div className="bot-inline-actions">
                          {!account.active && (
                            <button
                              type="button"
                              className="btn"
                              disabled={codexBusy}
                              onClick={() => void botDesktopClient.selectCodexAccountMode(account.mode)}
                            >
                              <span>设为当前</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn quiet"
                            disabled={codexBusy || codex.loginInProgress}
                            onClick={() => handleLogin(account.mode)}
                          >
                            <span>重新登录</span>
                          </button>
                          {account.mode === 'isolated' && (
                            <button
                              type="button"
                              className="btn quiet"
                              disabled={codexBusy}
                              aria-label={`退出 ${account.label}`}
                              title="退出账号"
                              onClick={() => void botDesktopClient.logoutCodexAccount('isolated')}
                            >
                              <SignOut size={14} aria-hidden="true"/>
                              <span>退出</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {codex.error && (
              <p className="bot-inline-alert is-danger" role="alert">
                <WarningCircle size={15} aria-hidden="true"/>
                <span>{codex.error}</span>
              </p>
            )}
          </>
        )}
      </SettingsBand>

      <SettingsBand
        title="翻译 API"
        help="单据多语言翻译与客户聊天翻译统一使用此 OpenAI 兼容接口。"
      >
        <div className="bot-band-toolbar">
          <div className="bot-band-toolbar-meta">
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
          </div>
        </div>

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
      </SettingsBand>
    </section>
  );
}

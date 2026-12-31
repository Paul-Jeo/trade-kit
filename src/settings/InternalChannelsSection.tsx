import {useCallback, useEffect, useState} from 'react';
import {
  ArrowsClockwise,
  CheckCircle,
  Copy,
  Key,
  LinkBreak,
  PaperPlaneTilt,
  PencilSimple,
  PlugsConnected,
  Plus,
  Power,
  Trash,
  UserCheck,
} from '@phosphor-icons/react';
import {
  INTERNAL_IM_MODE_LABELS,
  INTERNAL_IM_PROVIDERS,
  INTERNAL_IM_PROVIDER_LABELS,
  INTERNAL_IM_SECRET_MASK,
  INTERNAL_IM_STATUS_LABELS,
  INTERNAL_IM_TRIGGERS,
  INTERNAL_IM_TRIGGER_LABELS,
  validateInternalImChannelInput,
  type InternalImBindCode,
  type InternalImChannel,
  type InternalImChannelInput,
  type InternalImDeliveryRecord,
  type InternalImMemberBinding,
  type InternalImMode,
  type InternalImProvider,
  type InternalImRuntimeStatus,
  type InternalImSettingsResponse,
  type InternalImTrigger,
} from '../internal-im-domain';
import {useSession} from '../shared/Accounts';
import {useCompany} from '../shared/current-company';
import {SettingsBand, SettingsHeader} from '../shared/SettingsFrame';
import {useStore} from '../shared/store-context';
import {Btn, Input, Modal, Select, preventImeSubmit} from '../shared/ui';
import {readableError} from '../shared/ui-errors';

interface ChannelDraft {
  id?: string;
  name: string;
  provider: InternalImProvider;
  mode: InternalImMode;
  enabled: boolean;
  triggers: InternalImTrigger[];
  webhookUrl: string;
  botId: string;
  targetChatId: string;
  signingSecret: string;
  hasExistingSecret: boolean;
}

function emptyDraft(): ChannelDraft {
  return {
    name: '',
    provider: 'wecom',
    mode: 'webhook',
    enabled: true,
    triggers: ['morning_digest'],
    webhookUrl: '',
    botId: '',
    targetChatId: '',
    signingSecret: '',
    hasExistingSecret: false,
  };
}

function draftFromChannel(ch: InternalImChannel): ChannelDraft {
  return {
    id: ch.id,
    name: ch.name,
    provider: ch.provider,
    mode: ch.mode,
    enabled: ch.enabled,
    triggers: [...ch.triggers],
    webhookUrl: ch.webhookUrl ?? '',
    botId: ch.botId ?? '',
    targetChatId: ch.targetChatId ?? '',
    signingSecret: '',
    hasExistingSecret: ch.hasSecret,
  };
}

function toChannelInput(ch: InternalImChannel): InternalImChannelInput {
  return {
    id: ch.id,
    name: ch.name,
    provider: ch.provider,
    mode: ch.mode,
    enabled: ch.enabled,
    triggers: [...ch.triggers],
    ...(ch.webhookUrl ? {webhookUrl: ch.webhookUrl} : {}),
    ...(ch.botId ? {botId: ch.botId} : {}),
    ...(ch.targetChatId ? {targetChatId: ch.targetChatId} : {}),
    ...(ch.hasSecret ? {signingSecret: INTERNAL_IM_SECRET_MASK} : {}),
  };
}

function statusDotClass(status: InternalImRuntimeStatus): string {
  if (status === 'connected' || status === 'webhook_ready') return 'ic-dot is-ok';
  if (status === 'connecting') return 'ic-dot is-warn';
  return 'ic-dot is-muted';
}

function formatShortTime(iso?: string): string {
  if (!iso) return '—';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? {'Content-Type': 'application/json'} : {}),
      ...init?.headers,
    },
    redirect: 'error',
  });
  const payload = await res.json().catch(() => ({})) as T & {error?: string};
  if (!res.ok) {
    throw new Error(payload.error || `请求失败（${res.status}）`);
  }
  return payload;
}

export function InternalChannelsSection({active = true}: {active?: boolean}) {
  const {user, openAccess} = useSession();
  const {company} = useCompany();
  const {notify} = useStore();

  const [channels, setChannels] = useState<InternalImChannel[]>([]);
  const [bindings, setBindings] = useState<InternalImMemberBinding[]>([]);
  const [activeBindCode, setActiveBindCode] = useState<InternalImBindCode | null>(null);
  const [runtimeById, setRuntimeById] = useState<Record<string, InternalImRuntimeStatus>>({});
  const [canManage, setCanManage] = useState(user.role === 'admin');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [editing, setEditing] = useState<ChannelDraft | null>(null);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState('');
  const [digestBusy, setDigestBusy] = useState(false);
  const [codeBusy, setCodeBusy] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [revokingId, setRevokingId] = useState('');

  const companyQuery = `?companyId=${encodeURIComponent(company.id)}`;

  const applyResponse = useCallback((res: Partial<InternalImSettingsResponse>) => {
    setChannels(Array.isArray(res.channels) ? res.channels : []);
    setBindings(Array.isArray(res.bindings) ? res.bindings : []);
    setActiveBindCode(res.activeBindCode ?? null);
    setRuntimeById(res.runtimeByChannelId && typeof res.runtimeByChannelId === 'object' ? res.runtimeByChannelId : {});
    setCanManage(typeof res.canManage === 'boolean' ? res.canManage : user.role === 'admin');
  }, [user.role]);

  const reload = useCallback(async () => {
    if (openAccess) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiJson<InternalImSettingsResponse>(`/api/settings/internal-channels${companyQuery}`);
      applyResponse(res);
    } catch (e) {
      setError(readableError(e instanceof Error ? e.message : '', '暂时无法读取内部协同配置，请稍后重试。'));
    } finally {
      setLoading(false);
    }
  }, [openAccess, companyQuery, applyResponse]);

  useEffect(() => {
    if (!active || openAccess) return;
    void reload();
  }, [active, openAccess, reload]);

  if (openAccess) return null;

  async function persistChannels(nextInputs: InternalImChannelInput[], successText: string): Promise<boolean> {
    setSaving(true);
    setError('');
    try {
      const res = await apiJson<InternalImSettingsResponse>('/api/settings/internal-channels', {
        method: 'PUT',
        body: JSON.stringify({companyId: company.id, channels: nextInputs}),
      });
      applyResponse(res);
      notify(successText);
      return true;
    } catch (e) {
      const msg = readableError(e instanceof Error ? e.message : '', '保存通道失败，请稍后重试。');
      if (editing) setFormError(msg);
      else setError(msg);
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmitChannel(e: React.FormEvent) {
    e.preventDefault();
    if (!editing || saving) return;
    setFormError('');

    const candidate: InternalImChannelInput = {
      ...(editing.id ? {id: editing.id} : {}),
      name: editing.name.trim(),
      provider: editing.provider,
      mode: editing.provider === 'wecom' ? editing.mode : 'webhook',
      enabled: editing.enabled,
      triggers: editing.triggers,
      ...(editing.mode === 'webhook' || editing.provider !== 'wecom'
        ? {webhookUrl: editing.webhookUrl.trim()}
        : {
            botId: editing.botId.trim(),
            ...(editing.targetChatId.trim() ? {targetChatId: editing.targetChatId.trim()} : {}),
          }),
      ...(editing.signingSecret.trim()
        ? {signingSecret: editing.signingSecret.trim()}
        : editing.hasExistingSecret
          ? {signingSecret: INTERNAL_IM_SECRET_MASK}
          : {}),
    };

    const allowLocalTest = typeof window !== 'undefined' && window.location.hostname === '127.0.0.1';
    const check = validateInternalImChannelInput(candidate, {
      allowLocalTest,
      hasExistingSecret: editing.hasExistingSecret,
    });
    if (!check.ok) {
      setFormError(check.error);
      return;
    }

    const existingInputs = channels.map(toChannelInput);
    const nextInputs = editing.id
      ? existingInputs.map(item => (item.id === editing.id ? candidate : item))
      : [...existingInputs, candidate];

    const ok = await persistChannels(nextInputs, editing.id ? '通道已更新。' : '已添加内部协同通道。');
    if (ok) {
      setEditing(null);
      setFormError('');
    }
  }

  async function handleToggleEnabled(ch: InternalImChannel) {
    if (!canManage || saving) return;
    const nextInputs = channels.map(item => {
      const base = toChannelInput(item);
      return item.id === ch.id ? {...base, enabled: !item.enabled} : base;
    });
    await persistChannels(nextInputs, ch.enabled ? `已停用「${ch.name}」。` : `已启用「${ch.name}」。`);
  }

  async function handleDeleteChannel(ch: InternalImChannel) {
    if (!canManage || saving) return;
    const nextInputs = channels.filter(item => item.id !== ch.id).map(toChannelInput);
    await persistChannels(nextInputs, `已删除「${ch.name}」。`);
  }

  async function handleTestChannel(ch: InternalImChannel) {
    if (!canManage || testingId) return;
    setTestingId(ch.id);
    setError('');
    try {
      const res = await apiJson<{
        ok: boolean;
        delivery: InternalImDeliveryRecord;
        runtimeStatus: InternalImRuntimeStatus;
      }>(`/api/settings/internal-channels/${encodeURIComponent(ch.id)}/test`, {
        method: 'POST',
        body: JSON.stringify({companyId: company.id}),
      });
      setChannels(prev =>
        prev.map(item => (item.id === ch.id ? {...item, lastDelivery: res.delivery} : item)),
      );
      setRuntimeById(prev => ({...prev, [ch.id]: res.runtimeStatus}));
      notify(
        res.ok
          ? {text: `「${ch.name}」连通自检通过：${res.delivery.message}`, kind: 'success'}
          : {text: `「${ch.name}」连通自检未通过：${res.delivery.message}`, kind: 'error'},
      );
    } catch (e) {
      notify({text: readableError(e instanceof Error ? e.message : '', '连通自检失败，请稍后重试。'), kind: 'error'});
    } finally {
      setTestingId('');
    }
  }

  async function handleSendDigest() {
    if (digestBusy) return;
    setDigestBusy(true);
    setError('');
    try {
      const res = await apiJson<{
        ok: boolean;
        dispatched: number;
        failed: number;
        message?: string;
      }>('/api/settings/internal-channels/digest', {
        method: 'POST',
        body: JSON.stringify({companyId: company.id}),
      });
      if (res.dispatched > 0 && res.failed === 0) {
        notify(`已推送今日协同晨报至 ${res.dispatched} 个内部通道。`);
      } else if (res.dispatched > 0) {
        notify({text: `已推送 ${res.dispatched} 个通道，另有 ${res.failed} 个通道失败。`, kind: 'info'});
      } else {
        notify({text: res.message || '未成功推送晨报，请检查已启用的晨报通道。', kind: 'error'});
      }
      void reload();
    } catch (e) {
      notify({text: readableError(e instanceof Error ? e.message : '', '推送晨报失败，请稍后重试。'), kind: 'error'});
    } finally {
      setDigestBusy(false);
    }
  }

  async function handleGenerateBindCode() {
    if (codeBusy) return;
    setCodeBusy(true);
    setCopiedCode(false);
    setError('');
    try {
      const res = await apiJson<{bindCode: InternalImBindCode}>('/api/settings/internal-channels/bind-code', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setActiveBindCode(res.bindCode);
      notify('已生成 6 位绑定码，10 分钟内有效。');
    } catch (e) {
      setError(readableError(e instanceof Error ? e.message : '', '生成绑定码失败，请稍后重试。'));
    } finally {
      setCodeBusy(false);
    }
  }

  async function handleCopyBindCommand() {
    if (!activeBindCode) return;
    try {
      await navigator.clipboard.writeText(`绑定 ${activeBindCode.code}`);
      setCopiedCode(true);
      notify('已复制绑定指令。');
    } catch {
      notify({text: '未能复制到剪贴板，请手动复制 6 位数字。', kind: 'error'});
    }
  }

  async function handleRevokeBinding(binding: InternalImMemberBinding) {
    if (revokingId) return;
    setRevokingId(binding.externalUserId);
    setError('');
    try {
      const res = await apiJson<{ok: boolean; bindings: InternalImMemberBinding[]}>(
        `/api/settings/internal-channels/bindings/${encodeURIComponent(binding.provider)}/${encodeURIComponent(binding.externalUserId)}`,
        {method: 'DELETE', body: JSON.stringify({})},
      );
      setBindings(Array.isArray(res.bindings) ? res.bindings : []);
      notify(`已解除「${binding.displayName}」的内部账号绑定。`);
    } catch (e) {
      setError(readableError(e instanceof Error ? e.message : '', '解除绑定失败，请稍后重试。'));
    } finally {
      setRevokingId('');
    }
  }

  function toggleDraftTrigger(trigger: InternalImTrigger) {
    if (trigger === 'approval_card') return;
    setEditing(prev => {
      if (!prev) return prev;
      const has = prev.triggers.includes(trigger);
      const next = has
        ? prev.triggers.filter(t => t !== trigger)
        : INTERNAL_IM_TRIGGERS.filter(t => t === trigger || prev.triggers.includes(t));
      return {...prev, triggers: next};
    });
  }

  return (
    <section className="panel ic-panel" aria-label="内部协同设置">
      <SettingsHeader
        title="内部协同"
        help="接入企业微信、飞书或钉钉内部群与机器人；多人群自动脱敏成本价、核价公式、利润率、收款账号与严禁外发资料，且绝不自动向海外买家外发消息。"
        actions={
          canManage ? (
            <>
              <Btn disabled={digestBusy} onClick={() => void handleSendDigest()}>
                <PaperPlaneTilt size={14} aria-hidden="true"/>
                {digestBusy ? '正在推送…' : '推送今日协同晨报'}
              </Btn>
              <Btn primary onClick={() => { setFormError(''); setEditing(emptyDraft()); }}>
                <Plus size={14} aria-hidden="true"/>
                添加通道
              </Btn>
            </>
          ) : undefined
        }
      />

      {error && (
        <div className="validation" role="alert">
          <span>{error}</span>
          <Btn quiet onClick={() => void reload()}>
            <ArrowsClockwise size={14} aria-hidden="true"/>
            重试
          </Btn>
        </div>
      )}

      <SettingsBand
        title="协同通道"
        help="按当前公司独立配置。仅管理员可增删改通道并执行连通自检。"
      >
        {channels.length ? (
          <ul className="ic-list">
            {channels.map(ch => {
              const status: InternalImRuntimeStatus =
                runtimeById[ch.id] ?? (!ch.enabled ? 'disabled' : ch.mode === 'webhook' ? 'webhook_ready' : 'disconnected');
              return (
                <li key={ch.id} className={`ic-row${ch.enabled ? '' : ' is-disabled'}`}>
                  <div className="ic-row-main">
                    <div className="ic-row-head">
                      <strong className="ic-row-title">{ch.name}</strong>
                      <span className="ic-row-meta">
                        {INTERNAL_IM_PROVIDER_LABELS[ch.provider]} · {INTERNAL_IM_MODE_LABELS[ch.mode]}
                      </span>
                      <span className="ic-status">
                        <span className={statusDotClass(status)} aria-hidden="true"/>
                        {INTERNAL_IM_STATUS_LABELS[status]}
                      </span>
                    </div>

                    <div className="ic-tags">
                      {ch.triggers.map(trigger => (
                        <span key={trigger} className="ic-tag">{INTERNAL_IM_TRIGGER_LABELS[trigger]}</span>
                      ))}
                    </div>

                    <div className="ic-delivery">
                      {ch.lastDelivery ? (
                        <>
                          <span>最近投递：{ch.lastDelivery.message}</span>
                          <span className="ic-mono">{formatShortTime(ch.lastDelivery.at)}</span>
                        </>
                      ) : (
                        <span>最近投递：—</span>
                      )}
                    </div>
                  </div>

                  {canManage && (
                    <div className="ic-row-actions">
                      <Btn
                        quiet
                        disabled={testingId === ch.id}
                        onClick={() => void handleTestChannel(ch)}
                      >
                        <PlugsConnected size={14} aria-hidden="true"/>
                        {testingId === ch.id ? '检测中…' : '连通自检'}
                      </Btn>
                      <Btn
                        quiet
                        disabled={saving}
                        onClick={() => { setFormError(''); setEditing(draftFromChannel(ch)); }}
                      >
                        <PencilSimple size={14} aria-hidden="true"/>
                        编辑
                      </Btn>
                      <Btn
                        quiet
                        disabled={saving}
                        onClick={() => void handleToggleEnabled(ch)}
                      >
                        <Power size={14} aria-hidden="true"/>
                        {ch.enabled ? '停用' : '启用'}
                      </Btn>
                      <Btn
                        quiet
                        disabled={saving}
                        onClick={() => void handleDeleteChannel(ch)}
                      >
                        <Trash size={14} aria-hidden="true"/>
                        删除
                      </Btn>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="ic-empty">
            <span className="ic-empty-dash">—</span>
            <span>{loading ? '正在读取协同通道…' : '暂未配置内部协同通道'}</span>
          </div>
        )}
      </SettingsBand>

      <SettingsBand
        title="成员身份绑定"
        help="私聊机器人发送「绑定 + 6 位码」即可核验成员身份，未绑定成员无法在手机卡片执行审批。"
        action={
          <Btn disabled={codeBusy} onClick={() => void handleGenerateBindCode()}>
            <Key size={14} aria-hidden="true"/>
            {codeBusy ? '正在生成…' : '生成 6 位绑定码'}
          </Btn>
        }
      >
        {activeBindCode && (
          <div className="ic-bind-bar" role="status">
            <div className="ic-bind-code">
              <span className="ic-code-value">{activeBindCode.code}</span>
              <span className="ic-code-meta">
                私聊发送「绑定 {activeBindCode.code}」 · 有效期至 {formatShortTime(activeBindCode.expiresAt)}
              </span>
            </div>
            <Btn quiet onClick={() => void handleCopyBindCommand()}>
              {copiedCode ? <CheckCircle size={14} aria-hidden="true"/> : <Copy size={14} aria-hidden="true"/>}
              {copiedCode ? '已复制' : '复制绑定指令'}
            </Btn>
          </div>
        )}

        {bindings.length ? (
          <ul className="ic-list">
            {bindings.map(item => (
              <li key={`${item.provider}:${item.externalUserId}`} className="ic-row">
                <div className="ic-row-main">
                  <div className="ic-row-head">
                    <UserCheck size={15} aria-hidden="true"/>
                    <strong className="ic-row-title">{item.displayName}</strong>
                    <span className="ic-row-meta">
                      {INTERNAL_IM_PROVIDER_LABELS[item.provider]} · {item.role === 'admin' ? '管理员' : '成员'}
                    </span>
                  </div>
                  <div className="ic-delivery">
                    <span className="ic-mono">{item.externalUserId}</span>
                    <span>绑定于 {formatShortTime(item.boundAt)}</span>
                  </div>
                </div>
                {(canManage || item.userId === user.id) && (
                  <div className="ic-row-actions">
                    <Btn
                      quiet
                      disabled={revokingId === item.externalUserId}
                      onClick={() => void handleRevokeBinding(item)}
                    >
                      <LinkBreak size={14} aria-hidden="true"/>
                      解除绑定
                    </Btn>
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <div className="ic-empty">
            <span className="ic-empty-dash">—</span>
            <span>暂未绑定内部账号</span>
          </div>
        )}
      </SettingsBand>

      {editing && (
        <Modal
          title={editing.id ? '编辑内部协同通道' : '添加内部协同通道'}
          onClose={() => { if (!saving) { setEditing(null); setFormError(''); } }}
          closeDisabled={saving}
        >
          <form className="ic-form" onKeyDown={preventImeSubmit} onSubmit={e => void handleSubmitChannel(e)}>
            {formError && <div className="validation" role="alert">{formError}</div>}

            <div className="form-grid two">
              <Select
                label="协同平台"
                value={editing.provider}
                onChange={v => {
                  const provider = v as InternalImProvider;
                  setEditing(prev =>
                    prev
                      ? {
                          ...prev,
                          provider,
                          mode: provider === 'wecom' ? prev.mode : 'webhook',
                        }
                      : prev,
                  );
                }}
              >
                {INTERNAL_IM_PROVIDERS.map(p => (
                  <option key={p} value={p}>{INTERNAL_IM_PROVIDER_LABELS[p]}</option>
                ))}
              </Select>

              <Select
                label="接入模式"
                value={editing.provider === 'wecom' ? editing.mode : 'webhook'}
                onChange={v => setEditing(prev => (prev ? {...prev, mode: v as InternalImMode} : prev))}
              >
                <option value="webhook">{INTERNAL_IM_MODE_LABELS.webhook}</option>
                {editing.provider === 'wecom' && (
                  <option value="wecom_openws">{INTERNAL_IM_MODE_LABELS.wecom_openws}</option>
                )}
              </Select>

              <Input
                className="span-2"
                label="通道名称"
                required
                value={editing.name}
                onChange={v => setEditing(prev => (prev ? {...prev, name: v} : prev))}
                placeholder="例如：外贸业务协同群"
              />

              {editing.provider === 'wecom' && editing.mode === 'wecom_openws' ? (
                <>
                  <Input
                    label="机器人 BotID"
                    required
                    value={editing.botId}
                    onChange={v => setEditing(prev => (prev ? {...prev, botId: v} : prev))}
                    placeholder="填写企业微信智能机器人 BotID"
                  />
                  <Input
                    label="机器人 Secret"
                    type="password"
                    required={!editing.hasExistingSecret}
                    value={editing.signingSecret}
                    onChange={v => setEditing(prev => (prev ? {...prev, signingSecret: v} : prev))}
                    placeholder={editing.hasExistingSecret ? '已配置，留空保持不变' : '填写企业微信机器人 Secret'}
                  />
                  <Input
                    className="span-2"
                    label="目标内部群 ChatID（主动推送选填）"
                    value={editing.targetChatId}
                    onChange={v => setEditing(prev => (prev ? {...prev, targetChatId: v} : prev))}
                    placeholder="用于主动播报与连通自检，留空时仅支持群内 @机器人 查询"
                  />
                </>
              ) : (
                <>
                  <Input
                    className="span-2"
                    label="Webhook 地址"
                    required
                    value={editing.webhookUrl}
                    onChange={v => setEditing(prev => (prev ? {...prev, webhookUrl: v} : prev))}
                    placeholder="填写官方 HTTPS Webhook 地址"
                  />
                  <Input
                    className="span-2"
                    label="签名密钥（选填）"
                    type="password"
                    value={editing.signingSecret}
                    onChange={v => setEditing(prev => (prev ? {...prev, signingSecret: v} : prev))}
                    placeholder={editing.hasExistingSecret ? '已配置，留空保持不变' : '飞书或钉钉开启加签时填写'}
                  />
                </>
              )}
            </div>

            <div className="form-field">
              <span>触发场景</span>
              <div className="ic-triggers">
                {INTERNAL_IM_TRIGGERS.map(trigger => {
                  const upcoming = trigger === 'approval_card';
                  return (
                    <label
                      key={trigger}
                      className={`ic-trigger-option${upcoming ? ' is-disabled' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={editing.triggers.includes(trigger)}
                        disabled={upcoming}
                        onChange={() => toggleDraftTrigger(trigger)}
                      />
                      <span>{INTERNAL_IM_TRIGGER_LABELS[trigger]}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="ic-modal-actions">
              <Btn quiet disabled={saving} onClick={() => { setEditing(null); setFormError(''); }}>取消</Btn>
              <Btn primary type="submit" disabled={saving}>
                {saving ? '正在保存…' : '保存通道'}
              </Btn>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}

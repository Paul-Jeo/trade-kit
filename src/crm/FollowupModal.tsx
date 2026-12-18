import {useEffect, useMemo, useRef, useState} from 'react';
import type {CrmActionCommand, CrmActionRequest, CrmOpportunity} from '../crm-domain';
import {uid} from '../domain';
import {useSession} from '../shared/Accounts';
import {CRM_CONFLICT_MESSAGE, isAbortError, isCrmConflictError, useCrmStore} from '../shared/crm-store';
import {
  CRM_BOARD_COLUMNS, confirmedTagsByCustomer, primaryOpportunityOf, suggestStageForAction,
  type CrmBoardColumnKey,
} from '../shared/crm-view-model';
import {guardCrmNotify} from '../shared/presentation-state';
import {useStore} from '../shared/store-context';
import {Btn, Modal} from '../shared/ui';
import type {Notify} from '../shared/ui-interactions';

type StageTarget = '' | CrmBoardColumnKey | 'paused' | 'lost';

type FrozenSubmission = {
  customerId: string;
  draftSignature: string;
  request: CrmActionRequest;
};

type LogDraft = {
  channel: string;
  action: string;
  summary: string;
  detail: string;
  owner: string;
  opportunityId: string;
  targetStage: StageTarget;
  pausedResumeDate: string;
  lossReasonTagIds: string[];
  addTagIds: string[];
  nextFollowup: string;
  frozenSubmission?: FrozenSubmission;
};

const emptyLog: LogDraft = {
  channel: '',
  action: '日常跟进',
  summary: '',
  detail: '',
  owner: '',
  opportunityId: '',
  targetStage: '',
  pausedResumeDate: '',
  lossReasonTagIds: [],
  addTagIds: [],
  nextFollowup: '',
};

function generateOpId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : uid();
}

function computeDraftSignature(customerId: string, draft: LogDraft): string {
  return JSON.stringify({
    customerId,
    channel: draft.channel,
    action: draft.action,
    summary: draft.summary.trim(),
    detail: draft.detail.trim(),
    owner: draft.owner.trim(),
    opportunityId: draft.opportunityId,
    targetStage: draft.targetStage,
    pausedResumeDate: draft.pausedResumeDate,
    lossReasonTagIds: [...draft.lossReasonTagIds].sort(),
    addTagIds: [...draft.addTagIds].sort(),
    nextFollowup: draft.nextFollowup,
  });
}

export function useFollowupDrafts() {
  const {user, openAccess} = useSession();
  const initialLog = useMemo<LogDraft>(
    () => ({...emptyLog, owner: openAccess ? '' : user.name}),
    [openAccess, user.name],
  );
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [pausedId, setPausedId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, LogDraft>>({});
  const key = customerId ?? '';
  const draft = drafts[key] ?? initialLog;

  function select(id: string) {
    setCustomerId(id);
    setPausedId(null);
  }

  function patch(changes: Partial<LogDraft>) {
    setDrafts(prev => {
      const current = prev[key] ?? initialLog;
      return {...prev, [key]: {...current, ...changes}};
    });
  }

  function close(keep = false) {
    if (keep) setPausedId(key);
    else setDrafts(({[key]: _removed, ...rest}) => rest);
    setCustomerId(null);
  }

  function clearAll() {
    setCustomerId(null);
    setPausedId(null);
    setDrafts({});
  }

  return {customerId, pausedId, draft, select, patch, close, clearAll};
}

export function FollowupModal({
  form,
  notify,
}: {
  form: ReturnType<typeof useFollowupDrafts>;
  notify: Notify;
}) {
  const {data} = useStore();
  const crm = useCrmStore();
  const customers = data.customers ?? [];
  const snapshot = crm.snapshot;
  const {customerId, draft, select, patch, close} = form;
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [versionConflict, setVersionConflict] = useState(false);
  const [opCollision, setOpCollision] = useState(false);
  const [extraOpen, setExtraOpen] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const safeNotify = guardCrmNotify(notify, () => mountedRef.current);

  const activeCustomers = useMemo(() => {
    if (snapshot) return snapshot.profiles.filter(p => !p.disabled).map(p => ({id: p.customerId, name: p.name}));
    return customers.filter(c => !c.disabled).map(c => ({id: c.id, name: c.name}));
  }, [snapshot, customers]);

  const customerOpps = useMemo(
    () => (snapshot && customerId ? snapshot.opportunities.filter(o => o.customerId === customerId) : []),
    [snapshot, customerId],
  );
  const selectedOpp: CrmOpportunity | undefined = useMemo(() => {
    if (!customerOpps.length) return undefined;
    return customerOpps.find(o => o.id === draft.opportunityId) ?? primaryOpportunityOf(customerOpps, customerId ?? '');
  }, [customerOpps, draft.opportunityId, customerId]);

  const existingTagIds = useMemo(() => {
    if (!snapshot || !customerId) return new Set<string>();
    const map = confirmedTagsByCustomer(snapshot);
    return new Set((map.get(customerId) ?? []).map(t => t.id));
  }, [snapshot, customerId]);

  const selectableTags = useMemo(
    () => (snapshot?.catalog ?? []).filter(t => !t.disabled && t.dimension !== 'loss_reason'),
    [snapshot],
  );
  const lossReasonTags = useMemo(
    () => (snapshot?.catalog ?? []).filter(t => !t.disabled && t.dimension === 'loss_reason'),
    [snapshot],
  );

  const suggestedStage = suggestStageForAction(draft.action);
  const suggestedLabel = suggestedStage
    ? CRM_BOARD_COLUMNS.find(c => c.key === suggestedStage)?.label ?? suggestedStage
    : '';

  function toggleTagId(field: 'addTagIds' | 'lossReasonTagIds', tagId: string) {
    const cur = draft[field];
    const next = cur.includes(tagId) ? cur.filter(id => id !== tagId) : [...cur, tagId];
    patch({[field]: next});
  }

  async function refreshAfterVersionConflict() {
    setError('');
    setVersionConflict(false);
    setOpCollision(false);
    const refreshed = await crm.refresh();
    if (!mountedRef.current) return;
    if (!refreshed) {
      setVersionConflict(true);
      setError('刷新客户最新状态失败，草稿已保留，请重试。');
      return;
    }
    // Confirmed version conflict (server returned 409 with versions -> original opId was never committed).
    // Safe to drop the frozen submission after snapshot refresh succeeds so the next attempt uses fresh versions + opId.
    patch({frozenSubmission: undefined});
  }

  async function refreshAfterOpCollision() {
    setError('');
    setVersionConflict(false);
    setOpCollision(false);
    const refreshed = await crm.refresh();
    if (!mountedRef.current) return;
    if (!refreshed) {
      setOpCollision(true);
      setError('刷新客户最新记录失败，草稿仍保留，请稍后重试核对。');
      return;
    }
    close();
    safeNotify({text: '已刷新客户最新记录，请在时间线核对是否已入库', kind: 'info'});
  }

  function buildSubmission(custId: string): FrozenSubmission {
    const signature = computeDraftSignature(custId, draft);
    if (
      draft.frozenSubmission
      && draft.frozenSubmission.customerId === custId
      && draft.frozenSubmission.draftSignature === signature
    ) {
      // Exact replay of frozen payload (same opId, same expectedVersions, same commands & eventId).
      // Even if snapshot refreshed meanwhile, replaying verbatim retrieves the server's idempotent receipt
      // if the original request actually committed before the connection dropped!
      return draft.frozenSubmission;
    }

    const opId = generateOpId();
    const occurredAt = new Date().toISOString();
    const summaryText = draft.action && draft.action !== '日常跟进'
      ? `${draft.action} · ${draft.summary.trim()}`
      : draft.summary.trim();
    const commands: CrmActionCommand[] = [];
    const expectedVersions: {profiles?: Record<string, number>; opportunities?: Record<string, number>} = {};

    const profileVersion = snapshot?.versions.profiles[custId];
    if (profileVersion !== undefined) expectedVersions.profiles = {[custId]: profileVersion};

    commands.push({
      kind: 'record_event',
      event: {
        id: opId,
        customerId: custId,
        opportunityId: selectedOpp?.id,
        kind: 'followup',
        occurredAt,
        evidenceRefs: [],
        visibility: 'workspace_shared',
        summary: summaryText,
        detail: draft.detail.trim() || undefined,
        channel: draft.channel,
      },
    });

    const ownerText = draft.owner.trim();
    const profilePatch: Extract<CrmActionCommand, {kind: 'update_profile'}>['patch'] = {
      latestSummary: `${ownerText ? `${ownerText}（${draft.channel}）` : draft.channel}：${summaryText}`,
    };
    if (draft.nextFollowup) profilePatch.nextFollowup = draft.nextFollowup;
    commands.push({kind: 'update_profile', customerId: custId, patch: profilePatch});

    if (draft.targetStage && selectedOpp) {
      const oppVersion = snapshot?.versions.opportunities[selectedOpp.id] ?? selectedOpp.version;
      expectedVersions.opportunities = {[selectedOpp.id]: oppVersion};
      let nextOpp: CrmOpportunity = {...selectedOpp};
      if (draft.targetStage === 'won') {
        nextOpp = {...nextOpp, status: 'won', wonAt: nextOpp.wonAt ?? occurredAt, wonBasis: nextOpp.wonBasis ?? 'manual'};
      } else if (draft.targetStage === 'paused') {
        nextOpp = {
          ...nextOpp,
          status: 'paused',
          pausedResumeDate: draft.pausedResumeDate || undefined,
        };
      } else if (draft.targetStage === 'lost') {
        nextOpp = {
          ...nextOpp,
          status: 'lost',
          lostAt: nextOpp.lostAt ?? occurredAt,
          lostFromStage: nextOpp.lostFromStage ?? selectedOpp.stage,
          lossReasonTagIds: draft.lossReasonTagIds,
        };
      } else {
        nextOpp = {...nextOpp, stage: draft.targetStage, status: 'open'};
      }
      if (draft.nextFollowup) nextOpp.nextFollowup = draft.nextFollowup;
      commands.push({kind: 'save_opportunity', opportunity: nextOpp});
    }

    for (const tagId of draft.addTagIds) {
      if (existingTagIds.has(tagId)) continue;
      commands.push({
        kind: 'link_tag',
        link: {
          entityType: 'customer',
          entityId: custId,
          tagId,
          source: 'manual',
          acceptance: 'confirmed',
          evidenceVersion: opId,
        },
      });
    }

    return {
      customerId: custId,
      draftSignature: signature,
      request: {opId, expectedVersions, commands},
    };
  }

  async function submit() {
    if (savingRef.current) return;
    const cust = activeCustomers.find(c => c.id === customerId);
    if (!cust) return safeNotify({text: '请先选择关联客户', kind: 'error'});
    if (!draft.channel) return safeNotify({text: '请选择跟进渠道', kind: 'error'});
    if (!draft.summary.trim()) return safeNotify({text: '请填写跟进摘要', kind: 'error'});

    savingRef.current = true;
    setSaving(true);
    setError('');
    setVersionConflict(false);
    setOpCollision(false);

    const submission = buildSubmission(cust.id);
    if (draft.frozenSubmission !== submission) {
      patch({frozenSubmission: submission});
    }

    try {
      await crm.execute(submission.request, submission.customerId);
      if (!mountedRef.current) return;
      close();
      safeNotify(`已为「${cust.name}」保存跟进记录`);
    } catch (err) {
      if (!mountedRef.current || isAbortError(err)) return;
      if (isCrmConflictError(err)) {
        if (err.versions !== undefined) {
          // Confirmed version mismatch: server rejected BEFORE committing this opId.
          setVersionConflict(true);
          setError(CRM_CONFLICT_MESSAGE);
        } else {
          // opId / eventId collision: original submission may have been committed previously.
          setOpCollision(true);
          setError('这笔提交编号在服务端已存在记录，请先刷新并核对客户时间线，避免重复录入。');
        }
      } else {
        setError('跟进记录暂未确认保存。草稿与原提交编号已保留，再点「保存跟进记录」可安全重试（不会重复入库）。若需稍后处理，请先点「保留草稿并收起」。');
      }
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  }

  return (
    <Modal
      title="记一笔跟进日志"
      subtitle="记录沟通渠道、关键报价与推进动作，可顺手更新商机阶段、标签和下次跟进日期。"
      onClose={() => { if (!saving) close(); }}
    >
      <div className="crm-log-form">
        <label className="form-field">
          <span>关联客户</span>
          <select disabled={saving} value={customerId ?? ''} onChange={e => select(e.target.value)}>
            <option value="">请选择客户</option>
            {activeCustomers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>

        <div className="crm-form-2">
          <label className="form-field">
            <span>沟通渠道 *</span>
            <select disabled={saving} value={draft.channel} onChange={e => patch({channel: e.target.value})}>
              <option value="">请选择渠道</option>
              <option value="WhatsApp">WhatsApp</option>
              <option value="Zalo">Zalo</option>
              <option value="Meta Messenger">Meta Messenger</option>
              <option value="邮件">邮件</option>
              <option value="电话">电话</option>
              <option value="微信">微信</option>
              <option value="会议">会议</option>
              <option value="视频通话">视频通话</option>
              <option value="其他">其他</option>
            </select>
          </label>
          <label className="form-field">
            <span>动作类型</span>
            <select disabled={saving} value={draft.action} onChange={e => patch({action: e.target.value})}>
              <option value="日常跟进">日常跟进</option>
              <option value="发送报价">发送报价</option>
              <option value="核对运费/条款">核对运费/条款</option>
              <option value="确认订单">确认订单</option>
              <option value="视频看仓/促单">视频看仓/促单</option>
              <option value="沉默激活">沉默激活</option>
            </select>
          </label>
        </div>

        {suggestedStage && selectedOpp && draft.targetStage !== suggestedStage && (
          <div className="crm-stage-suggest-row">
            <span>根据「{draft.action}」，可顺手推进商机至 <strong>{suggestedLabel}</strong></span>
            <button
              type="button"
              className="btn quiet crm-op-btn"
              disabled={saving}
              onClick={() => {
                patch({targetStage: suggestedStage});
                setExtraOpen(true);
              }}
            >
              采用建议
            </button>
          </div>
        )}

        <label className="form-field">
          <span>跟进摘要 *</span>
          <input
            disabled={saving}
            maxLength={1000}
            value={draft.summary}
            onChange={e => patch({summary: e.target.value})}
            placeholder="例如：已发报价，对方本周确认首批数量"
          />
        </label>
        <label className="form-field">
          <span>详细记录与报价</span>
          <textarea
            disabled={saving}
            maxLength={4000}
            className="paste-area"
            rows={3}
            value={draft.detail}
            onChange={e => patch({detail: e.target.value})}
            placeholder="可填具体报价单号、型号、底价策略或客户顾虑"
          />
        </label>
        <label className="form-field">
          <span>跟进人</span>
          <input disabled={saving} maxLength={100} value={draft.owner} onChange={e => patch({owner: e.target.value})} />
        </label>

        <details
          className="crm-followup-extra"
          open={extraOpen || Boolean(draft.targetStage || draft.nextFollowup || draft.addTagIds.length)}
          onToggle={e => setExtraOpen(e.currentTarget.open)}
        >
          <summary>同步推进商机阶段、标签与下次跟进（可选）</summary>
          <div className="crm-followup-extra-body">
            <div className="crm-form-2">
              {customerOpps.length > 1 && (
                <label className="form-field crm-span-2">
                  <span>关联商机</span>
                  <select
                    disabled={saving}
                    value={selectedOpp?.id ?? ''}
                    onChange={e => patch({opportunityId: e.target.value})}
                  >
                    {customerOpps.map(o => (
                      <option key={o.id} value={o.id}>{o.title}{o.isPrimary ? '（主商机）' : ''}</option>
                    ))}
                  </select>
                </label>
              )}
              <label className="form-field">
                <span>顺手推进商机阶段</span>
                <select
                  disabled={saving || !selectedOpp}
                  value={draft.targetStage}
                  onChange={e => patch({targetStage: e.target.value as StageTarget})}
                >
                  <option value="">保持当前阶段不变</option>
                  {CRM_BOARD_COLUMNS.map(col => (
                    <option key={col.key} value={col.key}>{col.label}</option>
                  ))}
                  <option value="paused">暂缓跟进</option>
                  <option value="lost">标记输单</option>
                </select>
              </label>
              <label className="form-field">
                <span>下次跟进日期</span>
                <input
                  type="date"
                  disabled={saving}
                  value={draft.nextFollowup}
                  onChange={e => patch({nextFollowup: e.target.value})}
                />
              </label>
              {draft.targetStage === 'paused' && (
                <label className="form-field crm-span-2">
                  <span>恢复提醒日期（可选）</span>
                  <input
                    type="date"
                    disabled={saving}
                    value={draft.pausedResumeDate}
                    onChange={e => patch({pausedResumeDate: e.target.value})}
                  />
                </label>
              )}
            </div>

            {draft.targetStage === 'lost' && lossReasonTags.length > 0 && (
              <div className="crm-tag-picker-block">
                <span className="crm-picker-label">丢单原因</span>
                <div className="crm-pill-group">
                  {lossReasonTags.map(tag => {
                    const active = draft.lossReasonTagIds.includes(tag.id);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        disabled={saving}
                        className={`crm-tag-toggle${active ? ` is-selected is-${tag.tone}` : ''}`}
                        aria-pressed={active}
                        onClick={() => toggleTagId('lossReasonTagIds', tag.id)}
                      >
                        {tag.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {selectableTags.length > 0 && (
              <div className="crm-tag-picker-block">
                <span className="crm-picker-label">顺手补充客户标签</span>
                <div className="crm-pill-group">
                  {selectableTags.slice(0, 18).map(tag => {
                    const already = existingTagIds.has(tag.id);
                    const selected = already || draft.addTagIds.includes(tag.id);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        disabled={saving || already}
                        className={`crm-tag-toggle${selected ? ` is-selected is-${tag.tone}` : ''}`}
                        aria-pressed={selected}
                        onClick={() => toggleTagId('addTagIds', tag.id)}
                      >
                        {tag.label}{already ? '（已有）' : ''}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </details>

        {error && <p className="inline-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <Btn disabled={saving} onClick={() => close()}>放弃并关闭</Btn>
          {versionConflict && <Btn disabled={saving} onClick={() => void refreshAfterVersionConflict()}>刷新最新状态</Btn>}
          {opCollision && <Btn disabled={saving} onClick={() => void refreshAfterOpCollision()}>刷新并核对</Btn>}
          {error && !opCollision && <Btn disabled={saving} onClick={() => close(true)}>保留草稿并收起</Btn>}
          {!opCollision && (
            <Btn primary disabled={saving} onClick={() => void submit()}>
              {saving ? '保存中…' : '保存跟进记录'}
            </Btn>
          )}
        </div>
      </div>
    </Modal>
  );
}

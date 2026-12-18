import {useEffect, useMemo, useRef, useState} from 'react';
import {Sparkle} from '@phosphor-icons/react';
import type {ChatPlatform} from '../chat-types';
import type {CrmActionCommand, CrmOpportunity} from '../crm-domain';
import {uid} from '../domain';
import {useSession} from '../shared/Accounts';
import type {CrmClientActionRequest, CrmFollowupDraft} from '../shared/crm-client';
import {CRM_CONFLICT_MESSAGE, isAbortError, isCrmConflictError, useCrmStore} from '../shared/crm-store';
import {
  CRM_BOARD_COLUMNS,
  confirmedTagsByCustomer,
  primaryOpportunityOf,
  suggestStageForAction,
  type CrmBoardColumnKey,
} from '../shared/crm-view-model';
import {guardCrmNotify} from '../shared/presentation-state';
import {Btn, Modal} from '../shared/ui';

type StageTarget = '' | CrmBoardColumnKey | 'paused' | 'lost';

export type ChatAiFollowupPrefill = CrmFollowupDraft & {
  evidenceVersion: string;
};

type FrozenSubmission = {
  customerId: string;
  draftSignature: string;
  aiEvidenceVersion: string | null;
  request: CrmClientActionRequest;
};

type ChatFollowupDraft = {
  channel: string;
  action: string;
  summary: string;
  detail: string;
  owner: string;
  targetStage: StageTarget;
  pausedResumeDate: string;
  lossReasonTagIds: string[];
  addTagIds: string[];
  nextFollowup: string;
  aiDraftSource: ChatAiFollowupPrefill | null;
  frozenSubmission?: FrozenSubmission;
};

function defaultChannelForPlatform(platform: ChatPlatform): string {
  if (platform === 'zalo') return 'Zalo';
  if (platform === 'meta') return 'Meta Messenger';
  return 'WhatsApp';
}

function generateOpId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : uid();
}

function computeDraftSignature(customerId: string, draft: ChatFollowupDraft): string {
  return JSON.stringify({
    customerId,
    channel: draft.channel,
    action: draft.action,
    summary: draft.summary.trim(),
    detail: draft.detail.trim(),
    owner: draft.owner.trim(),
    targetStage: draft.targetStage,
    pausedResumeDate: draft.pausedResumeDate,
    lossReasonTagIds: [...draft.lossReasonTagIds].sort(),
    addTagIds: [...draft.addTagIds].sort(),
    nextFollowup: draft.nextFollowup,
    aiEvidenceVersion: draft.aiDraftSource?.evidenceVersion ?? null,
  });
}

export function ChatFollowupModal({
  customerId,
  customerName,
  platform,
  aiDraft = null,
  onClose,
  onSaved,
  onAiDraftSaved,
  onNotify,
}: {
  customerId: string;
  customerName: string;
  platform: ChatPlatform;
  aiDraft?: ChatAiFollowupPrefill | null;
  onClose: () => void;
  onSaved?: () => void;
  onAiDraftSaved?: (evidenceVersion: string) => void;
  onNotify: (toast: {text: string; kind?: 'info' | 'success' | 'error'}) => void;
}) {
  const {user, openAccess} = useSession();
  const crm = useCrmStore();
  const snapshot = crm.snapshot;

  const [draft, setDraft] = useState<ChatFollowupDraft>(() => ({
    channel: defaultChannelForPlatform(platform),
    action: '日常跟进',
    summary: '',
    detail: '',
    owner: openAccess ? '' : user.name,
    targetStage: '',
    pausedResumeDate: '',
    lossReasonTagIds: [],
    addTagIds: [],
    nextFollowup: '',
    aiDraftSource: null,
  }));
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [missingSnapshot, setMissingSnapshot] = useState(false);
  const [versionConflict, setVersionConflict] = useState(false);
  const [opCollision, setOpCollision] = useState(false);
  const [extraOpen, setExtraOpen] = useState(false);
  const savingRef = useRef(false);
  const refreshingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const safeNotify = guardCrmNotify(
    msg => onNotify(typeof msg === 'string' ? {text: msg, kind: 'success'} : {text: msg.text, kind: msg.kind}),
    () => mountedRef.current,
  );

  const selectedOpp: CrmOpportunity | undefined = useMemo(
    () => (snapshot ? primaryOpportunityOf(snapshot.opportunities, customerId) : undefined),
    [snapshot, customerId],
  );

  const existingTagIds = useMemo(() => {
    if (!snapshot) return new Set<string>();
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

  const canOfferAiPrefill = Boolean(
    aiDraft
    && aiDraft.summary.trim()
    && aiDraft.evidenceRefs.length > 0
    && !draft.aiDraftSource
    && !draft.summary.trim()
    && !draft.detail.trim(),
  );
  const busy = saving || refreshing;

  function patch(changes: Partial<ChatFollowupDraft>) {
    setDraft(prev => ({...prev, ...changes}));
  }

  function toggleTagId(field: 'addTagIds' | 'lossReasonTagIds', tagId: string) {
    const cur = draft[field];
    const next = cur.includes(tagId) ? cur.filter(id => id !== tagId) : [...cur, tagId];
    patch({[field]: next});
  }

  function applyAiDraftPrefill() {
    if (!aiDraft || draft.summary.trim() || draft.detail.trim()) return;
    patch({
      summary: aiDraft.summary,
      detail: aiDraft.detail,
      aiDraftSource: aiDraft,
    });
    setError('');
  }

  function clearAiDraftSource() {
    patch({
      summary: '',
      detail: '',
      aiDraftSource: null,
    });
    setError('');
  }

  async function reloadCustomerState() {
    if (refreshingRef.current || savingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    setError('');
    try {
      const refreshed = await crm.refresh();
      if (!mountedRef.current) return;
      if (!refreshed || refreshed.versions.profiles[customerId] === undefined) {
        setMissingSnapshot(true);
        setError('重新读取客户状态失败，草稿已保留，请重试。');
        return;
      }
      setMissingSnapshot(false);
      safeNotify({text: '已读取客户最新状态，可继续保存', kind: 'info'});
    } finally {
      refreshingRef.current = false;
      if (mountedRef.current) setRefreshing(false);
    }
  }

  async function refreshAfterVersionConflict() {
    if (refreshingRef.current || savingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    setError('');
    try {
      const refreshed = await crm.refresh();
      if (!mountedRef.current) return;
      if (!refreshed) {
        setVersionConflict(true);
        setError('刷新客户最新状态失败，草稿已保留，请重试。');
        return;
      }
      setVersionConflict(false);
      setOpCollision(false);
      setMissingSnapshot(false);
      patch({frozenSubmission: undefined});
    } finally {
      refreshingRef.current = false;
      if (mountedRef.current) setRefreshing(false);
    }
  }

  async function refreshAfterOpCollision() {
    if (refreshingRef.current || savingRef.current) return;
    refreshingRef.current = true;
    setRefreshing(true);
    setError('');
    try {
      const refreshed = await crm.refresh();
      if (!mountedRef.current) return;
      if (!refreshed) {
        setOpCollision(true);
        setError('刷新客户最新记录失败，草稿仍保留，请稍后重试核对。');
        return;
      }
      setOpCollision(false);
      onClose();
      safeNotify({text: '已刷新客户最新记录，请在完整档案时间线核对是否已入库', kind: 'info'});
    } finally {
      refreshingRef.current = false;
      if (mountedRef.current) setRefreshing(false);
    }
  }

  function buildNewSubmission(signature: string): FrozenSubmission | null {
    const profileVersion = snapshot?.versions.profiles[customerId];
    if (!snapshot || profileVersion === undefined) {
      return null;
    }

    const oppVersion = draft.targetStage && selectedOpp
      ? snapshot.versions.opportunities[selectedOpp.id]
      : undefined;
    if (draft.targetStage && selectedOpp && oppVersion === undefined) {
      return null;
    }

    const opId = generateOpId();
    const occurredAt = new Date().toISOString();
    const summaryText = draft.action && draft.action !== '日常跟进'
      ? `${draft.action} · ${draft.summary.trim()}`
      : draft.summary.trim();
    const commands: CrmClientActionRequest['commands'] = [];
    const expectedVersions: CrmClientActionRequest['expectedVersions'] = {
      profiles: {[customerId]: profileVersion},
    };

    const aiSource = draft.aiDraftSource;
    const isAiScopedSummary = Boolean(aiSource && aiSource.evidenceRefs.length > 0);

    if (isAiScopedSummary && aiSource) {
      commands.push({
        kind: 'record_event',
        event: {
          id: opId,
          customerId,
          opportunityId: selectedOpp?.id,
          kind: 'chat_summary',
          occurredAt,
          evidenceRefs: aiSource.evidenceRefs,
          visibility: 'account_scoped',
          summary: summaryText,
          detail: draft.detail.trim() || undefined,
          channel: draft.channel,
        },
      });
      // Never copy restricted account_scoped chat summary into workspace-shared profile.latestSummary.
      if (draft.nextFollowup) {
        commands.push({
          kind: 'update_profile',
          customerId,
          patch: {nextFollowup: draft.nextFollowup},
        });
      }
    } else {
      commands.push({
        kind: 'record_event',
        event: {
          id: opId,
          customerId,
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
      commands.push({kind: 'update_profile', customerId, patch: profilePatch});
    }

    if (draft.targetStage && selectedOpp && oppVersion !== undefined) {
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
        const enteringLost = selectedOpp.status !== 'lost';
        nextOpp = {
          ...nextOpp,
          status: 'lost',
          lostAt: enteringLost ? occurredAt : (nextOpp.lostAt ?? occurredAt),
          lostFromStage: enteringLost ? selectedOpp.stage : (nextOpp.lostFromStage ?? selectedOpp.stage),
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
          entityId: customerId,
          tagId,
          source: 'manual',
          acceptance: 'confirmed',
          evidenceVersion: opId,
        },
      });
    }

    return {
      customerId,
      draftSignature: signature,
      aiEvidenceVersion: isAiScopedSummary && aiSource ? aiSource.evidenceVersion : null,
      request: {opId, expectedVersions, commands},
    };
  }

  async function submit() {
    if (savingRef.current || refreshingRef.current) return;
    if (!draft.channel) {
      setError('请选择沟通渠道');
      return;
    }
    if (!draft.summary.trim()) {
      setError('请填写跟进摘要');
      return;
    }
    if (draft.targetStage === 'lost') {
      if (lossReasonTags.length > 0 && draft.lossReasonTagIds.length === 0) {
        setExtraOpen(true);
        setError('标记输单前请至少选择 1 项丢单原因');
        return;
      }
      if (lossReasonTags.length === 0 && !draft.detail.trim()) {
        setError('标记输单前请在详细记录中说明丢单原因');
        return;
      }
    }

    const signature = computeDraftSignature(customerId, draft);
    const frozenMatch =
      draft.frozenSubmission
      && draft.frozenSubmission.customerId === customerId
      && draft.frozenSubmission.draftSignature === signature
        ? draft.frozenSubmission
        : null;

    const submission = frozenMatch ?? buildNewSubmission(signature);
    if (!submission) {
      setMissingSnapshot(true);
      setError('尚未读取到客户最新状态，草稿已保留。请先重新读取客户状态后再保存。');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setError('');
    setMissingSnapshot(false);
    setVersionConflict(false);
    setOpCollision(false);

    if (draft.frozenSubmission !== submission) {
      patch({frozenSubmission: submission});
    }

    try {
      await crm.execute(submission.request, submission.customerId);
      if (!mountedRef.current) return;
      if (submission.aiEvidenceVersion) {
        onAiDraftSaved?.(submission.aiEvidenceVersion);
      }
      onSaved?.();
      onClose();
      safeNotify(`已为「${customerName}」保存跟进记录`);
    } catch (err) {
      if (!mountedRef.current || isAbortError(err)) return;
      if (isCrmConflictError(err)) {
        if (err.versions !== undefined) {
          setVersionConflict(true);
          setError(CRM_CONFLICT_MESSAGE);
        } else {
          setOpCollision(true);
          setError('这笔提交编号在服务端已存在记录，请先刷新并核对客户时间线，避免重复录入。');
        }
      } else {
        setError('跟进记录暂未确认保存，草稿与原提交编号已保留，可安全重试（不会重复入库）。');
      }
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  }

  return (
    <Modal
      title="记一笔跟进"
      subtitle={`客户：${customerName}`}
      closeDisabled={busy}
      onClose={onClose}
      className="chat-crm-modal"
    >
      <div className="chat-crm-modal-form">
        {canOfferAiPrefill && (
          <div className="chat-crm-suggest-strip">
            <span className="chat-crm-prefill-label">
              <Sparkle size={13} aria-hidden/>
              当前会话有未入库的 AI 整理草稿
            </span>
            <Btn quiet disabled={busy} onClick={applyAiDraftPrefill}>
              填入 AI 整理草稿
            </Btn>
          </div>
        )}

        {draft.aiDraftSource && (
          <div className="chat-crm-suggest-strip">
            <span className="chat-crm-prefill-label">
              <Sparkle size={13} aria-hidden/>
              已采用 AI 整理草稿（仅当前聊天账号可见）
            </span>
            <Btn quiet disabled={busy} onClick={clearAiDraftSource}>
              清空并手工填写
            </Btn>
          </div>
        )}

        <div className="chat-crm-form-grid">
          <label className="form-field">
            <span>沟通渠道 *</span>
            <select disabled={busy} value={draft.channel} onChange={e => patch({channel: e.target.value})}>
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
            <select disabled={busy} value={draft.action} onChange={e => patch({action: e.target.value})}>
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
          <div className="chat-crm-suggest-strip">
            <span>根据「{draft.action}」，可同步推进至 <strong>{suggestedLabel}</strong></span>
            <Btn
              quiet
              disabled={busy}
              onClick={() => {
                patch({targetStage: suggestedStage});
                setExtraOpen(true);
              }}
            >
              采用
            </Btn>
          </div>
        )}

        <label className="form-field">
          <span>跟进摘要 *</span>
          <input
            disabled={busy}
            maxLength={1000}
            value={draft.summary}
            onChange={e => patch({summary: e.target.value})}
            placeholder="例如：已报 FOB 价格，对方本周确认样品数量"
          />
        </label>

        <label className="form-field">
          <span>详细记录</span>
          <textarea
            disabled={busy}
            maxLength={4000}
            rows={3}
            value={draft.detail}
            onChange={e => patch({detail: e.target.value})}
            placeholder="可记录报价单号、规格、交期或客户顾虑"
          />
        </label>

        <label className="form-field">
          <span>跟进人</span>
          <input
            disabled={busy}
            maxLength={100}
            value={draft.owner}
            onChange={e => patch({owner: e.target.value})}
          />
        </label>

        <details
          className="chat-crm-extra"
          open={extraOpen || Boolean(draft.targetStage || draft.nextFollowup || draft.addTagIds.length)}
          onToggle={e => setExtraOpen(e.currentTarget.open)}
        >
          <summary>同步更新阶段、标签与下次跟进（可选）</summary>
          <div className="chat-crm-extra-body">
            <div className="chat-crm-form-grid">
              <label className="form-field">
                <span>商机阶段</span>
                <select
                  disabled={busy || !selectedOpp}
                  value={draft.targetStage}
                  onChange={e => patch({targetStage: e.target.value as StageTarget})}
                >
                  <option value="">保持不变</option>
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
                  disabled={busy}
                  value={draft.nextFollowup}
                  onChange={e => patch({nextFollowup: e.target.value})}
                />
              </label>
            </div>

            {draft.targetStage === 'paused' && (
              <label className="form-field">
                <span>恢复提醒日期（可选）</span>
                <input
                  type="date"
                  disabled={busy}
                  value={draft.pausedResumeDate}
                  onChange={e => patch({pausedResumeDate: e.target.value})}
                />
              </label>
            )}

            {draft.targetStage === 'lost' && lossReasonTags.length > 0 && (
              <div className="chat-crm-picker-group">
                <span className="chat-crm-picker-label">丢单原因 *（至少选 1 项）</span>
                <div className="chat-crm-picker-chips">
                  {lossReasonTags.map(tag => {
                    const active = draft.lossReasonTagIds.includes(tag.id);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        disabled={busy}
                        className={`chat-crm-chip-btn${active ? ' is-selected' : ''}`}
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
              <div className="chat-crm-picker-group">
                <span className="chat-crm-picker-label">补充标签</span>
                <div className="chat-crm-picker-chips">
                  {selectableTags.slice(0, 18).map(tag => {
                    const already = existingTagIds.has(tag.id);
                    const selected = already || draft.addTagIds.includes(tag.id);
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        disabled={busy || already}
                        className={`chat-crm-chip-btn${selected ? ' is-selected' : ''}`}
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

        {error && <p className="chat-inline-error" role="alert">{error}</p>}

        <div className="modal-actions">
          <Btn disabled={busy} onClick={onClose}>取消</Btn>
          {missingSnapshot && !versionConflict && !opCollision && (
            <Btn disabled={busy} onClick={() => void reloadCustomerState()}>
              {refreshing ? '读取中…' : '重新读取客户状态'}
            </Btn>
          )}
          {versionConflict && (
            <Btn disabled={busy} onClick={() => void refreshAfterVersionConflict()}>
              {refreshing ? '刷新中…' : '刷新最新状态'}
            </Btn>
          )}
          {opCollision && (
            <Btn disabled={busy} onClick={() => void refreshAfterOpCollision()}>
              {refreshing ? '刷新中…' : '刷新并核对'}
            </Btn>
          )}
          {!opCollision && (
            <Btn primary disabled={busy} onClick={() => void submit()}>
              {saving ? '保存中…' : '保存跟进记录'}
            </Btn>
          )}
        </div>
      </div>
    </Modal>
  );
}

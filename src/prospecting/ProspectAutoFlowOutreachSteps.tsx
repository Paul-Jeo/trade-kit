import {useEffect, useMemo, useRef, useState} from 'react';
import {
  ArrowsClockwise,
  CheckCircle,
  GitDiff,
  PaperPlaneRight,
  PaperPlaneTilt,
  ShieldCheck,
  XCircle,
} from '@phosphor-icons/react';
import type {
  FollowupQueue,
  LeadSummary,
  ProspectAnalyticsSummary,
  ProspectMailbox,
  ProspectOutreachDraft,
} from '../prospect-types';
import {useCompany} from '../shared/current-company';
import {prospectingClient} from '../shared/prospecting-client';
import {useStore} from '../shared/store-context';
import {Btn} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  type AutoFlowDraftBufferSnapshot,
  evaluateAutoFlowDraftEligibility,
  evaluateAutoFlowSendControls,
  hasDraftVersionConflict,
} from './autoflow-state';
import {formatSyncRepliesFeedback} from './followups-state';
import {
  isMailboxCompanyAligned,
  mailChannelLabel,
} from './outreach-send-state';
import {createOutreachOpId, outreachStatusMeta} from './outreach-state';
import {
  NINE_OUTREACH_GATE_LABELS,
  buildNineOutreachGates,
  deriveLeadFollowupStopState,
} from './prospect-bi-view';

export type DraftEditBuffer = AutoFlowDraftBufferSnapshot;

export function ProspectAutoFlowDraftStep({
  batchId,
  batchLeads,
  draftByLeadId,
  outreachLoaded,
  outreachError,
  biRefreshing,
  bouncedLeadIds,
  unsubscribedLeadIds,
  unsavedDrafts,
  onChangeUnsavedDraft,
  onClearUnsavedDraft,
  onRefreshAll,
  onJumpToOutreach,
}: {
  batchId: string | null;
  batchLeads: readonly LeadSummary[];
  draftByLeadId: ReadonlyMap<string, ProspectOutreachDraft>;
  outreachLoaded: boolean;
  outreachError: string;
  biRefreshing: boolean;
  bouncedLeadIds: ReadonlySet<string>;
  unsubscribedLeadIds: ReadonlySet<string>;
  unsavedDrafts: Readonly<Record<string, DraftEditBuffer>>;
  onChangeUnsavedDraft: (leadId: string, next: DraftEditBuffer) => void;
  onClearUnsavedDraft: (leadId: string, expectedSnapshot?: DraftEditBuffer) => void;
  onRefreshAll: () => void;
  onJumpToOutreach: (leadId?: string) => void;
}) {
  const {notify} = useStore();
  const {company} = useCompany();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selectedLeadIds, setSelectedLeadIds] = useState<Set<string>>(() => new Set());
  const [editingLeadId, setEditingLeadId] = useState<string | null>(null);
  const [showModelCompare, setShowModelCompare] = useState(false);

  useEffect(() => {
    setSelectedLeadIds(new Set());
    setEditingLeadId(null);
    setShowModelCompare(false);
  }, [batchId]);

  const eligibilityByLeadId = useMemo(() => {
    const map = new Map<string, ReturnType<typeof evaluateAutoFlowDraftEligibility>>();
    for (const lead of batchLeads) {
      const draft = draftByLeadId.get(lead.id) ?? null;
      map.set(
        lead.id,
        evaluateAutoFlowDraftEligibility({
          lead,
          draft,
          outreachLoaded,
          outreachError,
          biRefreshing,
          bounced: bouncedLeadIds.has(lead.id),
          unsubscribedOrRefused: unsubscribedLeadIds.has(lead.id),
        }),
      );
    }
    return map;
  }, [batchLeads, draftByLeadId, outreachLoaded, outreachError, biRefreshing, bouncedLeadIds, unsubscribedLeadIds]);

  const selectableLeadIdSet = useMemo(() => {
    const set = new Set<string>();
    for (const [leadId, elig] of eligibilityByLeadId.entries()) {
      if (elig.canBatchGenerate) set.add(leadId);
    }
    return set;
  }, [eligibilityByLeadId]);

  const activeSelectedIds = useMemo(
    () => [...selectedLeadIds].filter(id => selectableLeadIdSet.has(id)),
    [selectedLeadIds, selectableLeadIdSet],
  );

  function baseBufferFor(lead: LeadSummary, existing: ProspectOutreachDraft | null): DraftEditBuffer {
    return {
      baseVersion: existing?.version ?? null,
      recipientName: existing?.recipientName ?? lead.contactPerson ?? '',
      recipientEmail: existing?.recipientEmail ?? lead.email ?? '',
      editedSubject: existing?.editedSubject ?? '',
      editedBody: existing?.editedBody ?? '',
    };
  }

  function currentBufferFor(lead: LeadSummary, existing: ProspectOutreachDraft | null): DraftEditBuffer {
    return unsavedDrafts[lead.id] ?? baseBufferFor(lead, existing);
  }

  function isBufferDirty(lead: LeadSummary, existing: ProspectOutreachDraft | null): boolean {
    const saved = unsavedDrafts[lead.id];
    if (!saved) return false;
    const base = baseBufferFor(lead, existing);
    return (
      saved.recipientName !== base.recipientName ||
      saved.recipientEmail !== base.recipientEmail ||
      saved.editedSubject !== base.editedSubject ||
      saved.editedBody !== base.editedBody
    );
  }

  function openDraftEditor(lead: LeadSummary) {
    setEditingLeadId(lead.id);
    setShowModelCompare(false);
  }

  async function handleBatchGenerateDrafts() {
    if (activeSelectedIds.length === 0 || busyId) return;
    setBusyId('batch-draft');
    try {
      const res = await prospectingClient.batchGenerateOutreachDrafts({
        leadIds: activeSelectedIds,
        senderCompanyId: company.id,
        currentCompanyId: company.id,
      });
      const okCount = res.items.filter(i => i.ok).length;
      const failCount = res.items.length - okCount;
      onRefreshAll();
      setSelectedLeadIds(new Set());
      notify({
        text: `已生成/保留 ${okCount} 封内部草稿${failCount ? `，失败 ${failCount} 家` : ''}（草稿不计为已联系）`,
        kind: okCount > 0 ? 'success' : 'info',
      });
    } catch (err) {
      notify({text: readableError(err instanceof Error ? err.message : '', '批量生成开发信失败'), kind: 'error'});
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveDraft(lead: LeadSummary) {
    if (busyId) return;
    const existing = draftByLeadId.get(lead.id) ?? null;
    const elig = eligibilityByLeadId.get(lead.id);
    if (!elig?.canDraftOrEdit) return;
    const snapshot = {...currentBufferFor(lead, existing)};
    setBusyId(`save:${lead.id}`);
    try {
      await prospectingClient.saveOutreachDraft(lead.id, {
        senderCompanyId: existing?.senderCompanyId || company.id,
        currentCompanyId: company.id,
        recipientName: snapshot.recipientName.trim(),
        recipientEmail: snapshot.recipientEmail.trim().toLowerCase(),
        editedSubject: snapshot.editedSubject,
        editedBody: snapshot.editedBody,
        ...(existing ? {version: existing.version} : {}),
      });
      onClearUnsavedDraft(lead.id, snapshot);
      onRefreshAll();
      notify({text: '已保存为内部草稿（草稿绝不计为已联系）', kind: 'success'});
    } catch (err) {
      notify({text: readableError(err instanceof Error ? err.message : '', '保存草稿失败，未保存修改已保留'), kind: 'error'});
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="pr-box" aria-label="步骤 3 定制开发信">
      <div className="pr-section-head">
        <div className="pr-row">
          <h2>3. 定制开发信</h2>
          <span className="pr-count">缺邮箱仅可存内部草稿，草稿绝不计为已联系</span>
        </div>
        <div className="pr-row">
          <Btn
            primary={activeSelectedIds.length > 0}
            quiet={activeSelectedIds.length === 0}
            className="prospecting-sm-btn"
            disabled={activeSelectedIds.length === 0 || Boolean(busyId)}
            onClick={() => void handleBatchGenerateDrafts()}
          >
            {busyId === 'batch-draft'
              ? '正在生成草稿…'
              : `批量生成草稿${activeSelectedIds.length > 0 ? ` (${activeSelectedIds.length})` : ''}`}
          </Btn>
        </div>
      </div>

      {outreachError && (
        <div className="prospecting-banner is-danger" role="alert" data-flow-draft-error="true">
          <span>开发信状态加载失败（{outreachError}），已暂停起草与编辑以防覆盖远端版本，请重试。</span>
          <Btn quiet className="prospecting-sm-btn" onClick={onRefreshAll}>重试</Btn>
        </div>
      )}

      {batchLeads.length === 0 ? (
        <p className="pr-note">当前批次尚无活跃潜客，请先在「搜客」或第 1 步获取企业后再起草开发信。</p>
      ) : (
        <div className="pr-flow-list">
          {batchLeads.map(lead => {
            const draft = draftByLeadId.get(lead.id) ?? null;
            const elig = eligibilityByLeadId.get(lead.id)!;
            const readOnly = !elig.canDraftOrEdit;
            const pendingLock = elig.isPendingReceiptLock;
            const isSavingThis = busyId === `save:${lead.id}`;
            const statusMeta = draft
              ? outreachStatusMeta(draft.status, draft.gates)
              : {label: '未生成草稿', tone: 'muted' as const};
            const isEditing = !readOnly && editingLeadId === lead.id;
            const savedBuf = unsavedDrafts[lead.id];
            const versionConflict = hasDraftVersionConflict(savedBuf, draft);
            const dirty = isBufferDirty(lead, draft);
            const buf = currentBufferFor(lead, draft);

            return (
              <div key={lead.id} className="pr-flow-item" data-flow-draft-lead={lead.id}>
                <div className="pr-flow-item-head">
                  <label className="pr-check">
                    <input
                      type="checkbox"
                      disabled={!elig.canBatchGenerate || Boolean(busyId)}
                      checked={elig.canBatchGenerate && selectedLeadIds.has(lead.id)}
                      onChange={e => {
                        const next = new Set(selectedLeadIds);
                        if (e.target.checked) next.add(lead.id);
                        else next.delete(lead.id);
                        setSelectedLeadIds(next);
                      }}
                    />
                    <span className="pr-label">
                      <strong>{lead.companyName}</strong>
                      <span className="pr-dim">{draft?.recipientEmail || lead.email || '缺邮箱（仅可存内部草稿）'}</span>
                    </span>
                  </label>

                  <div className="pr-row pr-wrap">
                    <span className={`prospecting-chip is-${statusMeta.tone}`}>{statusMeta.label}</span>
                    {dirty && <span className="prospecting-chip is-warn">有未保存修改</span>}
                    {versionConflict && draft && (
                      <span className="prospecting-chip is-danger">远端已更新至 v{draft.version}</span>
                    )}
                    {pendingLock && (
                      <span className="prospecting-chip is-warn">待核对回执 · 只读</span>
                    )}
                    <Btn
                      quiet
                      className="prospecting-sm-btn"
                      disabled={readOnly}
                      onClick={() => (isEditing ? setEditingLeadId(null) : openDraftEditor(lead))}
                    >
                      {isEditing ? '收起编辑器' : draft ? '编辑草稿' : '起草开发信'}
                    </Btn>
                    <Btn quiet className="prospecting-sm-btn" onClick={() => onJumpToOutreach(lead.id)}>
                      {pendingLock ? '去核对回执' : '完整开发信页'}
                    </Btn>
                  </div>
                </div>

                {versionConflict && draft && (
                  <div className="prospecting-banner is-warn" role="alert" data-flow-draft-conflict={lead.id}>
                    <span>
                      服务端已更新至第 v{draft.version} 版，已保留你的本地修改；可直接保存覆盖，或点击「采纳新版」放弃本地修改。
                    </span>
                    <Btn
                      quiet
                      className="prospecting-sm-btn"
                      disabled={isSavingThis}
                      onClick={() => onClearUnsavedDraft(lead.id)}
                    >
                      采纳新版
                    </Btn>
                  </div>
                )}

                {isEditing && (
                  <div className="pr-ev-inline-box">
                    <div className="pr-formgrid">
                      <label className="form-field">
                        <span>收件人姓名</span>
                        <input
                          type="text"
                          name="flowRecipientName"
                          autoComplete="off"
                          disabled={isSavingThis}
                          value={buf.recipientName}
                          onChange={e =>
                            onChangeUnsavedDraft(lead.id, {...buf, recipientName: e.target.value})
                          }
                          placeholder="例如：Mr. Minh…"
                        />
                      </label>
                      <label className="form-field">
                        <span>收件邮箱</span>
                        <input
                          type="email"
                          name="flowRecipientEmail"
                          autoComplete="off"
                          spellCheck={false}
                          disabled={isSavingThis}
                          value={buf.recipientEmail}
                          onChange={e =>
                            onChangeUnsavedDraft(lead.id, {...buf, recipientEmail: e.target.value})
                          }
                          placeholder="purchasing@company.com…"
                        />
                      </label>
                      <label className="form-field pr-wide">
                        <span>主题</span>
                        <input
                          type="text"
                          name="flowSubject"
                          autoComplete="off"
                          disabled={isSavingThis}
                          value={buf.editedSubject}
                          onChange={e =>
                            onChangeUnsavedDraft(lead.id, {...buf, editedSubject: e.target.value})
                          }
                          placeholder="开发信主题…"
                        />
                      </label>
                      <label className="form-field pr-wide">
                        <span>正文</span>
                        <textarea
                          name="flowBody"
                          rows={5}
                          disabled={isSavingThis}
                          value={buf.editedBody}
                          onChange={e =>
                            onChangeUnsavedDraft(lead.id, {...buf, editedBody: e.target.value})
                          }
                          placeholder="基于背调证据撰写英文开发信…"
                        />
                      </label>
                    </div>

                    {draft && showModelCompare && (
                      <div className="pr-note">
                        <strong>模型初稿（只读对照）</strong>
                        <div>主题：{draft.modelSubject}</div>
                        <pre className="pr-pre">{draft.modelBody}</pre>
                      </div>
                    )}

                    <div className="pr-between pr-wrap">
                      <div className="pr-row">
                        {draft && (
                          <>
                            <Btn
                              quiet
                              className="prospecting-sm-btn"
                              disabled={isSavingThis}
                              onClick={() => setShowModelCompare(prev => !prev)}
                            >
                              <GitDiff size={13} aria-hidden="true"/>
                              {showModelCompare ? '隐藏初稿对照' : '对照模型初稿'}
                            </Btn>
                            <Btn
                              quiet
                              className="prospecting-sm-btn"
                              disabled={isSavingThis}
                              onClick={() =>
                                onChangeUnsavedDraft(lead.id, {
                                  ...buf,
                                  editedSubject: draft.modelSubject,
                                  editedBody: draft.modelBody,
                                })
                              }
                            >
                              恢复初稿
                            </Btn>
                          </>
                        )}
                        {(dirty || versionConflict) && (
                          <Btn
                            quiet
                            className="prospecting-sm-btn"
                            disabled={isSavingThis}
                            onClick={() => onClearUnsavedDraft(lead.id)}
                          >
                            {versionConflict ? '采纳新版' : '放弃修改'}
                          </Btn>
                        )}
                      </div>
                      <Btn
                        primary
                        className="prospecting-sm-btn"
                        disabled={isSavingThis}
                        onClick={() => void handleSaveDraft(lead)}
                      >
                        {isSavingThis ? '保存中…' : '保存内部草稿'}
                      </Btn>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function ProspectAutoFlowSendStep({
  batchId,
  batchLeads,
  draftByLeadId,
  mailbox,
  bouncedLeadIds,
  unsubscribedLeadIds,
  workspaceLoading,
  workspaceError,
  mailboxError,
  biRefreshing,
  leadsError,
  outreachError,
  onRefreshAll,
  onGoToStep,
  onJumpToOutreach,
}: {
  batchId: string | null;
  batchLeads: readonly LeadSummary[];
  draftByLeadId: ReadonlyMap<string, ProspectOutreachDraft>;
  mailbox: ProspectMailbox | null;
  bouncedLeadIds: ReadonlySet<string>;
  unsubscribedLeadIds: ReadonlySet<string>;
  workspaceLoading: boolean;
  workspaceError: string;
  mailboxError: string;
  biRefreshing: boolean;
  leadsError: string;
  outreachError: string;
  onRefreshAll: () => void;
  onGoToStep: (next: 2 | 4) => void;
  onJumpToOutreach: (leadId?: string) => void;
}) {
  const {notify} = useStore();
  const {company} = useCompany();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmedKeys, setConfirmedKeys] = useState<Map<string, string>>(() => new Map());
  const sendOpRef = useRef<{key: string; opId: string} | null>(null);

  const mailboxAligned = isMailboxCompanyAligned(mailbox, company.id);
  const manualSafetyBlocked = biRefreshing || Boolean(leadsError) || Boolean(outreachError);

  async function handleFinalizeDraft(draft: ProspectOutreachDraft) {
    if (busyId || manualSafetyBlocked || draft.status === 'sending' || draft.pendingSendOpId) return;
    setBusyId(`finalize:${draft.id}`);
    try {
      await prospectingClient.finalizeOutreachDraft(draft.id, {
        version: draft.version,
        currentCompanyId: company.id,
      });
      onRefreshAll();
      notify({text: `「${draft.lead.companyName}」已通过门禁并定稿`, kind: 'success'});
    } catch (err) {
      onRefreshAll();
      notify({text: readableError(err instanceof Error ? err.message : '', '门禁校验未通过，无法定稿'), kind: 'error'});
    } finally {
      setBusyId(null);
    }
  }

  async function handleMarkSent(draft: ProspectOutreachDraft) {
    if (busyId || manualSafetyBlocked || draft.status === 'sending' || draft.pendingSendOpId) return;
    setBusyId(`mark:${draft.id}`);
    try {
      await prospectingClient.markOutreachSent(draft.id, {
        opId: createOutreachOpId('manual-send'),
        version: draft.version,
        currentCompanyId: company.id,
      });
      onRefreshAll();
      notify({text: `已为「${draft.lead.companyName}」登记手工联系，并排定 D+3/D+7 跟进`, kind: 'success'});
    } catch (err) {
      onRefreshAll();
      notify({text: readableError(err instanceof Error ? err.message : '', '登记联系失败'), kind: 'error'});
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirmedMailboxSend(draft: ProspectOutreachDraft, expectedConfirmKey: string) {
    if (!mailbox || !mailboxAligned || confirmedKeys.get(draft.id) !== expectedConfirmKey || busyId) return;
    if (manualSafetyBlocked || workspaceLoading || workspaceError || mailboxError) return;
    if (draft.status === 'sending' || draft.pendingSendOpId) return;
    setBusyId(`send:${draft.id}`);
    try {
      const opKey = `${draft.id}:v${draft.version}`;
      const opId =
        sendOpRef.current?.key === opKey
          ? sendOpRef.current.opId
          : createOutreachOpId('one-click-send');
      sendOpRef.current = {key: opKey, opId};
      await prospectingClient.sendOutreachDraft({
        draftId: draft.id,
        opId,
        version: draft.version,
        currentCompanyId: company.id,
        finalizeAndSend: true,
        mailChannel: mailbox.mailChannel,
        senderEmail: mailbox.senderEmail,
      });
      sendOpRef.current = null;
      setConfirmedKeys(prev => {
        const next = new Map(prev);
        next.delete(draft.id);
        return next;
      });
      onRefreshAll();
      notify({text: `已通过 ${mailChannelLabel(mailbox.mailChannel)} 发出给「${draft.lead.companyName}」`, kind: 'success'});
    } catch (err) {
      onRefreshAll();
      notify({text: readableError(err instanceof Error ? err.message : '', '发送未完成，已刷新当前草稿状态，请核对回执与门禁'), kind: 'error'});
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="pr-box" aria-label="步骤 4 发送前 9 项硬门禁检查">
      <div className="pr-section-head">
        <div className="pr-row">
          <h2>4. 发送确认与 9 项硬门禁</h2>
          <span className="pr-count">严禁自动触发外发，必须逐封通过全部 9 项门禁并由你主动确认</span>
        </div>
      </div>

      {(leadsError || outreachError) && (
        <div className="prospecting-banner is-danger" role="alert" data-flow-send-error="true">
          <span>
            实时资格或开发信状态加载失败（{[leadsError, outreachError].filter(Boolean).join('；')}），已暂停定稿与发送确认，请重试后再核对。
          </span>
          <Btn quiet className="prospecting-sm-btn" onClick={onRefreshAll}>重试</Btn>
        </div>
      )}

      {(workspaceError || mailboxError) && (
        <div className="prospecting-banner is-danger" role="alert" data-flow-workspace-error="true">
          <span>
            工作区或发件邮箱状态异常（{[workspaceError, mailboxError].filter(Boolean).join('；')}），已暂停邮箱直发确认，请重试后再核对。
          </span>
          <Btn quiet className="prospecting-sm-btn" onClick={onRefreshAll}>重试</Btn>
        </div>
      )}

      {(biRefreshing || workspaceLoading) && !leadsError && !outreachError && !workspaceError && (
        <div className="prospecting-banner is-info" role="status" data-flow-send-refreshing="true">
          <span>正在刷新最新工作区邮箱、潜客资格与发信门禁，刷新完成后方可确认发送…</span>
        </div>
      )}

      {batchLeads.length === 0 ? (
        <p className="pr-note">当前批次尚无待核查企业，请先在「搜客」或第 1 步获取企业。</p>
      ) : (
        <div className="pr-flow-list">
          {batchLeads.map(lead => {
            const draft = draftByLeadId.get(lead.id) ?? null;
            const eval9 = buildNineOutreachGates(draft, lead, undefined, company.id, {
              bounced: bouncedLeadIds.has(lead.id),
              unsubscribedOrRefused: unsubscribedLeadIds.has(lead.id),
            });
            const ctrl = evaluateAutoFlowSendControls({
              batchId,
              draft,
              eval9,
              mailbox,
              companyId: company.id,
              confirmedKeys,
              workspaceLoading,
              workspaceError,
              mailboxError,
              biRefreshing,
              leadsError,
              outreachError,
              busy: Boolean(busyId),
            });

            return (
              <div key={lead.id} className="pr-flow-item" data-flow-send-lead={lead.id}>
                <div className="pr-flow-item-head">
                  <div className="pr-label">
                    <div className="pr-row pr-wrap">
                      <strong>{lead.companyName}</strong>
                      <span
                        className={`prospecting-chip prospecting-num ${eval9.allPassed ? 'is-ok' : 'is-danger'}`}
                        data-flow-gate-ratio="true"
                      >
                        <ShieldCheck size={13} aria-hidden="true"/>
                        {eval9.passed} / {eval9.total} 通过
                      </span>
                      {ctrl.isSent && <span className="prospecting-chip is-ok">已联系</span>}
                      {ctrl.isPendingReceiptLock && (
                        <span className="prospecting-chip is-warn" data-flow-pending-lock="true">
                          发送中 / 待核对回执
                        </span>
                      )}
                      {draft && <span className="pr-dim prospecting-num">v{draft.version}</span>}
                    </div>
                    <span className="pr-dim pr-wrap-anywhere">
                      {draft?.recipientEmail || lead.email || '未核实邮箱'} · {draft?.editedSubject || '尚未生成草稿'}
                    </span>
                  </div>

                  <div className="pr-row pr-wrap">
                    {!draft ? (
                      <Btn quiet className="prospecting-sm-btn" onClick={() => onGoToStep(2)}>
                        返回第 3 步起草
                      </Btn>
                    ) : ctrl.isSent ? (
                      <Btn quiet className="prospecting-sm-btn" onClick={() => onGoToStep(4)}>
                        查看监控
                      </Btn>
                    ) : ctrl.isPendingReceiptLock ? (
                      <Btn quiet className="prospecting-sm-btn" onClick={() => onJumpToOutreach(lead.id)}>
                        前往开发信页核对回执
                      </Btn>
                    ) : (
                      <>
                        <Btn
                          quiet
                          className="prospecting-sm-btn"
                          disabled={!ctrl.canFinalize}
                          onClick={() => void handleFinalizeDraft(draft)}
                        >
                          {busyId === `finalize:${draft.id}` ? '定稿中…' : '通过门禁并定稿'}
                        </Btn>
                        <Btn
                          quiet
                          className="prospecting-sm-btn"
                          disabled={!ctrl.canMark}
                          onClick={() => void handleMarkSent(draft)}
                        >
                          <PaperPlaneTilt size={13} aria-hidden="true"/>
                          {busyId === `mark:${draft.id}` ? '登记中…' : '登记为已手工联系'}
                        </Btn>
                      </>
                    )}
                  </div>
                </div>

                {draft && !ctrl.isSent && (
                  <div className="pr-body-preview" data-flow-body-preview={draft.id}>
                    <div className="pr-preview-head">
                      <strong>当前待发内容预览（v{draft.version}）</strong>
                      <span className="pr-dim pr-wrap-anywhere">
                        主题：{draft.editedSubject || '（未填主题）'}
                      </span>
                    </div>
                    <pre className="pr-pre">{draft.editedBody || '（正文为空）'}</pre>
                  </div>
                )}

                <ul className="pr-nine-gates" aria-label={`${lead.companyName} 9 项发前门禁`}>
                  {eval9.gates.map(g => (
                    <li
                      key={g.code}
                      className={`pr-gate-pill${g.status === 'blocked' ? ' is-blocked' : ' is-passed'}`}
                      data-flow-gate-code={g.code}
                      data-flow-gate-status={g.status}
                    >
                      <span className="pr-gate-head">
                        {g.status === 'passed' ? (
                          <CheckCircle size={13} weight="fill" aria-hidden="true"/>
                        ) : (
                          <XCircle size={13} weight="fill" aria-hidden="true"/>
                        )}
                        <strong>{NINE_OUTREACH_GATE_LABELS[g.code]}</strong>
                      </span>
                      <small>{g.reason}</small>
                    </li>
                  ))}
                </ul>

                {ctrl.isPendingReceiptLock && (
                  <div className="prospecting-banner is-warn" role="status">
                    <span>该草稿已有发送中或待核对回执记录，已锁定禁止重复定稿或重新发送，请前往完整开发信页核对回执。</span>
                    <Btn quiet className="prospecting-sm-btn" onClick={() => onJumpToOutreach(lead.id)}>
                      前往核对回执
                    </Btn>
                  </div>
                )}

                {draft && !ctrl.isSent && !ctrl.isPendingReceiptLock && mailbox && mailboxAligned && (
                  <div className="pr-confirm-send-bar">
                    <label className="pr-check">
                      <input
                        type="checkbox"
                        disabled={!ctrl.canToggleConfirm}
                        checked={ctrl.isConfirmed}
                        onChange={e => {
                          if (!ctrl.confirmKey) return;
                          const next = new Map(confirmedKeys);
                          if (e.target.checked) next.set(draft.id, ctrl.confirmKey);
                          else next.delete(draft.id);
                          setConfirmedKeys(next);
                        }}
                      />
                      <span>
                        我已核对第 v{draft.version} 版收件人（{draft.recipientEmail || '—'}）与上方正文，确认由绑定邮箱 {mailbox.senderEmail} 发出
                      </span>
                    </label>
                    <Btn
                      primary
                      className="prospecting-sm-btn"
                      disabled={!ctrl.canMailboxSend}
                      onClick={() => ctrl.confirmKey && void handleConfirmedMailboxSend(draft, ctrl.confirmKey)}
                    >
                      <PaperPlaneRight size={13} aria-hidden="true"/>
                      {busyId === `send:${draft.id}` ? '发送中…' : '确认发送此封'}
                    </Btn>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function ProspectAutoFlowMonitorStep({
  batchLeads,
  followupsQueue,
  analytics,
  followupsError,
  analyticsError,
  mailbox,
  contactedCount,
  repliedCount,
  onRefreshAll,
  onJumpToFollowups,
}: {
  batchLeads: readonly LeadSummary[];
  followupsQueue: FollowupQueue | null;
  analytics: ProspectAnalyticsSummary | null;
  followupsError: string;
  analyticsError: string;
  mailbox: ProspectMailbox | null;
  contactedCount: number;
  repliedCount: number;
  onRefreshAll: () => void;
  onJumpToFollowups: (leadId?: string) => void;
}) {
  const {notify} = useStore();
  const [syncingReplies, setSyncingReplies] = useState(false);

  const followupsUnavailable = Boolean(followupsError) || followupsQueue === null;
  const logs = followupsQueue ? followupsQueue.logs : null;
  const followups = followupsQueue ? followupsQueue.followups : null;

  const analyticsBouncedSet = new Set((analytics?.bouncedLeads ?? []).map(item => item.leadId));
  const analyticsRepliedSet = new Set((analytics?.repliedLeads ?? []).map(item => item.leadId));

  const bouncedCount = batchLeads.filter(
    l =>
      analyticsBouncedSet.has(l.id) ||
      Boolean(logs?.some(log => log.leadId === l.id && log.eventKind === 'bounced')),
  ).length;
  const dncCount = batchLeads.filter(
    l =>
      l.dnc ||
      Boolean(
        logs?.some(
          log => log.leadId === l.id && (log.eventKind === 'unsubscribed' || log.eventKind === 'refused'),
        ),
      ),
  ).length;

  const bouncedLabel = !followupsUnavailable
    ? `${bouncedCount} 家`
    : bouncedCount > 0
      ? `至少 ${bouncedCount} 家（跟进明细暂不可用）`
      : '—（跟进数据暂不可用）';

  async function handleSyncReplies() {
    if (!mailbox || syncingReplies) return;
    setSyncingReplies(true);
    try {
      const res = await prospectingClient.syncProspectReplies({
        opId: createOutreachOpId('sync-replies'),
        mailChannel: mailbox.mailChannel,
      });
      onRefreshAll();
      notify({text: formatSyncRepliesFeedback(res), kind: res.syncedCount > 0 ? 'success' : 'info'});
    } catch (err) {
      notify({text: readableError(err instanceof Error ? err.message : '', '同步回信失败'), kind: 'error'});
    } finally {
      setSyncingReplies(false);
    }
  }

  return (
    <section className="pr-box" aria-label="步骤 5 数据监控">
      <div className="pr-section-head">
        <div className="pr-row">
          <h2>5. 数据监控</h2>
          <span className="pr-count">按企业去重统计</span>
        </div>
        <div className="pr-row">
          <Btn
            primary={Boolean(mailbox)}
            quiet={!mailbox}
            className="prospecting-sm-btn"
            disabled={!mailbox || syncingReplies}
            title={mailbox ? `从 ${mailbox.senderEmail} 同步回信与退信` : '请先绑定 Gmail / MCP 邮箱后同步'}
            onClick={() => void handleSyncReplies()}
          >
            <ArrowsClockwise size={13} aria-hidden="true"/>
            {syncingReplies ? '同步中…' : '同步回信与退信'}
          </Btn>
          <Btn quiet className="prospecting-sm-btn" onClick={() => onJumpToFollowups()}>
            打开线索跟进
          </Btn>
        </div>
      </div>

      {(followupsError || analyticsError) && (
        <div className="prospecting-banner is-danger" role="alert" data-flow-monitor-error="true">
          <span>
            {followupsError
              ? `跟进数据加载失败（${followupsError}），未排定状态与完整退信日志暂不可用，请重试。`
              : `触达统计加载失败（${analyticsError}），请重试。`}
          </span>
          <Btn quiet className="prospecting-sm-btn" onClick={onRefreshAll}>重试</Btn>
        </div>
      )}

      <div className="pr-mini-info">
        <span>已联系 <b className="prospecting-num">{contactedCount} 家</b></span>
        <span>已回复 <b className="prospecting-num">{repliedCount} 家</b></span>
        <span>退信 <b className="prospecting-num" data-flow-monitor-bounced="true">{bouncedLabel}</b></span>
        <span>退订禁联 <b className="prospecting-num">{dncCount} 家</b></span>
        <span>打开 <b className="prospecting-num">—（未接入）</b></span>
        <span>点击 <b className="prospecting-num">—（未接入）</b></span>
      </div>

      <p className="pr-note">
        打开与点击追踪像素尚未接入后端，统一显示 —。收到回复、发生退信或登记退订/拒联后，系统会自动停止关联企业的 D+3 / D+7 跟进提醒。
      </p>

      {batchLeads.length === 0 ? (
        <p className="pr-note">当前批次尚无活跃潜客，请先在「搜客」或第 1 步获取企业后再查看数据监控。</p>
      ) : (
        <div className="prospecting-table-wrap">
          <table className="prospecting-table">
            <thead>
              <tr>
                <th>企业</th>
                <th>联系邮箱</th>
                <th>D+3 / D+7 提醒状态</th>
                <th className="prospecting-col-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              {batchLeads.map(lead => {
                const stopState = deriveLeadFollowupStopState(lead, followups, logs, {
                  bounced: analyticsBouncedSet.has(lead.id),
                  replied: analyticsRepliedSet.has(lead.id),
                });
                const tone =
                  stopState.status === 'stopped_dnc'
                    ? 'danger'
                    : stopState.status === 'stopped_event' || stopState.status === 'unavailable'
                      ? 'warn'
                      : stopState.status === 'completed'
                        ? 'ok'
                        : stopState.status === 'active'
                          ? 'info'
                          : 'muted';
                return (
                  <tr key={lead.id} data-flow-monitor-lead={lead.id}>
                    <td><strong>{lead.companyName}</strong></td>
                    <td className="prospecting-mono">{lead.email || '—'}</td>
                    <td>
                      <span className={`prospecting-chip is-${tone}`} data-flow-monitor-status={stopState.status}>
                        {stopState.reason}
                      </span>
                    </td>
                    <td className="prospecting-col-actions">
                      <Btn
                        quiet
                        className="prospecting-sm-btn"
                        onClick={() => onJumpToFollowups(lead.id)}
                      >
                        跟进详情
                      </Btn>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

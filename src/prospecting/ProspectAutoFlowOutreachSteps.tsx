import {useState} from 'react';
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
import {formatSyncRepliesFeedback} from './followups-state';
import {isMailboxCompanyAligned, mailChannelLabel} from './outreach-send-state';
import {createOutreachOpId, outreachStatusMeta} from './outreach-state';
import {
  NINE_OUTREACH_GATE_LABELS,
  buildNineOutreachGates,
  deriveLeadFollowupStopState,
} from './prospect-bi-view';

export function ProspectAutoFlowDraftStep({
  batchLeads,
  draftByLeadId,
  onRefreshAll,
  onJumpToOutreach,
}: {
  batchLeads: readonly LeadSummary[];
  draftByLeadId: ReadonlyMap<string, ProspectOutreachDraft>;
  onRefreshAll: () => void;
  onJumpToOutreach: (leadId?: string) => void;
}) {
  const {notify} = useStore();
  const {company} = useCompany();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selectedLeadIds, setSelectedLeadIds] = useState<Set<string>>(() => new Set());
  const [editingLeadId, setEditingLeadId] = useState<string | null>(null);
  const [editRecipientName, setEditRecipientName] = useState('');
  const [editRecipientEmail, setEditRecipientEmail] = useState('');
  const [editSubject, setEditSubject] = useState('');
  const [editBody, setEditBody] = useState('');
  const [showModelCompare, setShowModelCompare] = useState(false);

  const editingDraft = editingLeadId ? (draftByLeadId.get(editingLeadId) ?? null) : null;

  function openDraftEditor(lead: LeadSummary) {
    const existing = draftByLeadId.get(lead.id);
    setEditingLeadId(lead.id);
    setEditRecipientName(existing?.recipientName ?? lead.contactPerson ?? '');
    setEditRecipientEmail(existing?.recipientEmail ?? lead.email ?? '');
    setEditSubject(existing?.editedSubject ?? '');
    setEditBody(existing?.editedBody ?? '');
    setShowModelCompare(false);
  }

  async function handleBatchGenerateDrafts() {
    const ids = [...selectedLeadIds].filter(id => batchLeads.some(l => l.id === id && !l.dnc));
    if (ids.length === 0 || busyId) return;
    setBusyId('batch-draft');
    try {
      const res = await prospectingClient.batchGenerateOutreachDrafts({
        leadIds: ids,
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

  async function handleSaveDraft(leadId: string) {
    if (busyId) return;
    const existing = draftByLeadId.get(leadId);
    setBusyId(`save:${leadId}`);
    try {
      await prospectingClient.saveOutreachDraft(leadId, {
        senderCompanyId: existing?.senderCompanyId || company.id,
        currentCompanyId: company.id,
        recipientName: editRecipientName.trim(),
        recipientEmail: editRecipientEmail.trim().toLowerCase(),
        editedSubject: editSubject,
        editedBody: editBody,
        ...(existing ? {version: existing.version} : {}),
      });
      onRefreshAll();
      notify({text: '已保存为内部草稿（草稿绝不计为已联系）', kind: 'success'});
    } catch (err) {
      notify({text: readableError(err instanceof Error ? err.message : '', '保存草稿失败'), kind: 'error'});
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
            primary={selectedLeadIds.size > 0}
            quiet={selectedLeadIds.size === 0}
            className="prospecting-sm-btn"
            disabled={selectedLeadIds.size === 0 || Boolean(busyId)}
            onClick={() => void handleBatchGenerateDrafts()}
          >
            {busyId === 'batch-draft'
              ? '正在生成草稿…'
              : `批量生成草稿${selectedLeadIds.size > 0 ? ` (${selectedLeadIds.size})` : ''}`}
          </Btn>
        </div>
      </div>

      <div className="pr-flow-list">
        {batchLeads.map(lead => {
          const draft = draftByLeadId.get(lead.id) ?? null;
          const statusMeta = draft
            ? outreachStatusMeta(draft.status, draft.gates)
            : {label: '未生成草稿', tone: 'muted' as const};
          const isEditing = editingLeadId === lead.id;
          return (
            <div key={lead.id} className="pr-flow-item">
              <div className="pr-flow-item-head">
                <label className="pr-check">
                  <input
                    type="checkbox"
                    disabled={lead.dnc || Boolean(busyId)}
                    checked={selectedLeadIds.has(lead.id)}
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

                <div className="pr-row">
                  <span className={`prospecting-chip is-${statusMeta.tone}`}>{statusMeta.label}</span>
                  <Btn
                    quiet
                    className="prospecting-sm-btn"
                    disabled={lead.dnc}
                    onClick={() => (isEditing ? setEditingLeadId(null) : openDraftEditor(lead))}
                  >
                    {isEditing ? '收起编辑器' : draft ? '编辑草稿' : '起草开发信'}
                  </Btn>
                  <Btn quiet className="prospecting-sm-btn" onClick={() => onJumpToOutreach(lead.id)}>
                    完整开发信页
                  </Btn>
                </div>
              </div>

              {isEditing && (
                <div className="pr-ev-inline-box">
                  <div className="pr-formgrid">
                    <label className="form-field">
                      <span>收件人姓名</span>
                      <input
                        type="text"
                        name="flowRecipientName"
                        autoComplete="off"
                        value={editRecipientName}
                        onChange={e => setEditRecipientName(e.target.value)}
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
                        value={editRecipientEmail}
                        onChange={e => setEditRecipientEmail(e.target.value)}
                        placeholder="purchasing@company.com…"
                      />
                    </label>
                    <label className="form-field pr-wide">
                      <span>主题</span>
                      <input
                        type="text"
                        name="flowSubject"
                        autoComplete="off"
                        value={editSubject}
                        onChange={e => setEditSubject(e.target.value)}
                        placeholder="开发信主题…"
                      />
                    </label>
                    <label className="form-field pr-wide">
                      <span>正文</span>
                      <textarea
                        name="flowBody"
                        rows={5}
                        value={editBody}
                        onChange={e => setEditBody(e.target.value)}
                        placeholder="基于背调证据撰写英文开发信…"
                      />
                    </label>
                  </div>

                  {editingDraft && showModelCompare && (
                    <div className="pr-note">
                      <strong>模型初稿（只读对照）</strong>
                      <div>主题：{editingDraft.modelSubject}</div>
                      <pre className="pr-pre">{editingDraft.modelBody}</pre>
                    </div>
                  )}

                  <div className="pr-between pr-wrap">
                    <div className="pr-row">
                      {editingDraft && (
                        <>
                          <Btn
                            quiet
                            className="prospecting-sm-btn"
                            onClick={() => setShowModelCompare(prev => !prev)}
                          >
                            <GitDiff size={13} aria-hidden="true"/>
                            {showModelCompare ? '隐藏初稿对照' : '对照模型初稿'}
                          </Btn>
                          <Btn
                            quiet
                            className="prospecting-sm-btn"
                            onClick={() => {
                              setEditSubject(editingDraft.modelSubject);
                              setEditBody(editingDraft.modelBody);
                            }}
                          >
                            恢复初稿
                          </Btn>
                        </>
                      )}
                    </div>
                    <Btn
                      primary
                      className="prospecting-sm-btn"
                      disabled={busyId === `save:${lead.id}`}
                      onClick={() => void handleSaveDraft(lead.id)}
                    >
                      {busyId === `save:${lead.id}` ? '保存中…' : '保存内部草稿'}
                    </Btn>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function ProspectAutoFlowSendStep({
  batchLeads,
  draftByLeadId,
  mailbox,
  bouncedLeadIds,
  unsubscribedLeadIds,
  biRefreshing,
  leadsError,
  outreachError,
  onRefreshAll,
  onGoToStep,
}: {
  batchLeads: readonly LeadSummary[];
  draftByLeadId: ReadonlyMap<string, ProspectOutreachDraft>;
  mailbox: ProspectMailbox | null;
  bouncedLeadIds: ReadonlySet<string>;
  unsubscribedLeadIds: ReadonlySet<string>;
  biRefreshing: boolean;
  leadsError: string;
  outreachError: string;
  onRefreshAll: () => void;
  onGoToStep: (next: 2 | 4) => void;
}) {
  const {notify} = useStore();
  const {company} = useCompany();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmedSendDraftIds, setConfirmedSendDraftIds] = useState<Set<string>>(() => new Set());

  const mailboxAligned = isMailboxCompanyAligned(mailbox, company.id);
  const sendSafetyBlocked = biRefreshing || Boolean(leadsError) || Boolean(outreachError);

  async function handleFinalizeDraft(draft: ProspectOutreachDraft) {
    if (busyId || sendSafetyBlocked) return;
    setBusyId(`finalize:${draft.id}`);
    try {
      await prospectingClient.finalizeOutreachDraft(draft.id, {
        version: draft.version,
        currentCompanyId: company.id,
      });
      onRefreshAll();
      notify({text: `「${draft.lead.companyName}」已通过门禁并定稿`, kind: 'success'});
    } catch (err) {
      notify({text: readableError(err instanceof Error ? err.message : '', '门禁校验未通过，无法定稿'), kind: 'error'});
    } finally {
      setBusyId(null);
    }
  }

  async function handleMarkSent(draft: ProspectOutreachDraft) {
    if (busyId || sendSafetyBlocked) return;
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
      notify({text: readableError(err instanceof Error ? err.message : '', '登记联系失败'), kind: 'error'});
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirmedMailboxSend(draft: ProspectOutreachDraft) {
    if (!mailbox || !mailboxAligned || !confirmedSendDraftIds.has(draft.id) || busyId || sendSafetyBlocked) return;
    setBusyId(`send:${draft.id}`);
    try {
      await prospectingClient.sendOutreachDraft({
        draftId: draft.id,
        opId: createOutreachOpId('one-click-send'),
        version: draft.version,
        currentCompanyId: company.id,
        finalizeAndSend: true,
        mailChannel: mailbox.mailChannel,
        senderEmail: mailbox.senderEmail,
      });
      setConfirmedSendDraftIds(prev => {
        const next = new Set(prev);
        next.delete(draft.id);
        return next;
      });
      onRefreshAll();
      notify({text: `已通过 ${mailChannelLabel(mailbox.mailChannel)} 发出给「${draft.lead.companyName}」`, kind: 'success'});
    } catch (err) {
      notify({text: readableError(err instanceof Error ? err.message : '', '发送未完成，请核对门禁与邮箱'), kind: 'error'});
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

      {biRefreshing && !leadsError && !outreachError && (
        <div className="prospecting-banner is-info" role="status" data-flow-send-refreshing="true">
          <span>正在刷新最新潜客资格与发信门禁，刷新完成后方可定稿或发送…</span>
        </div>
      )}

      {batchLeads.length === 0 ? (
        <p className="pr-note">当前批次尚无待核查企业。</p>
      ) : (
        <div className="pr-flow-list">
          {batchLeads.map(lead => {
            const draft = draftByLeadId.get(lead.id) ?? null;
            const eval9 = buildNineOutreachGates(draft, lead, undefined, company.id, {
              bounced: bouncedLeadIds.has(lead.id),
              unsubscribedOrRefused: unsubscribedLeadIds.has(lead.id),
            });
            const isSent = draft?.status === 'sent' || draft?.status === 'manually_sent';
            const canFinalize = Boolean(
              !sendSafetyBlocked && draft && !isSent && draft.status !== 'ready_for_manual_send' && eval9.allPassed,
            );
            const canMark = Boolean(
              !sendSafetyBlocked && draft && draft.status === 'ready_for_manual_send' && eval9.allPassed,
            );
            const canMailboxSend = Boolean(
              !sendSafetyBlocked && draft && !isSent && mailbox && mailboxAligned && eval9.allPassed,
            );
            const isConfirmed = Boolean(draft && confirmedSendDraftIds.has(draft.id));

            return (
              <div key={lead.id} className="pr-flow-item" data-flow-send-lead={lead.id}>
                <div className="pr-flow-item-head">
                  <div className="pr-label">
                    <div className="pr-row">
                      <strong>{lead.companyName}</strong>
                      <span
                        className={`prospecting-chip prospecting-num ${eval9.allPassed ? 'is-ok' : 'is-danger'}`}
                        data-flow-gate-ratio="true"
                      >
                        <ShieldCheck size={13} aria-hidden="true"/>
                        {eval9.passed} / {eval9.total} 通过
                      </span>
                      {isSent && <span className="prospecting-chip is-ok">已联系</span>}
                    </div>
                    <span className="pr-dim">
                      {draft?.recipientEmail || lead.email || '未核实邮箱'} · {draft?.editedSubject || '尚未生成草稿'}
                    </span>
                  </div>

                  <div className="pr-row pr-wrap">
                    {!draft ? (
                      <Btn quiet className="prospecting-sm-btn" onClick={() => onGoToStep(2)}>
                        返回第 3 步起草
                      </Btn>
                    ) : isSent ? (
                      <Btn quiet className="prospecting-sm-btn" onClick={() => onGoToStep(4)}>
                        查看监控
                      </Btn>
                    ) : (
                      <>
                        <Btn
                          quiet
                          className="prospecting-sm-btn"
                          disabled={!canFinalize || Boolean(busyId)}
                          onClick={() => void handleFinalizeDraft(draft)}
                        >
                          {busyId === `finalize:${draft.id}` ? '定稿中…' : '通过门禁并定稿'}
                        </Btn>
                        <Btn
                          quiet
                          className="prospecting-sm-btn"
                          disabled={!canMark || Boolean(busyId)}
                          onClick={() => void handleMarkSent(draft)}
                        >
                          <PaperPlaneTilt size={13} aria-hidden="true"/>
                          {busyId === `mark:${draft.id}` ? '登记中…' : '登记为已手工联系'}
                        </Btn>
                      </>
                    )}
                  </div>
                </div>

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

                {draft && !isSent && mailbox && mailboxAligned && (
                  <div className="pr-confirm-send-bar">
                    <label className="pr-check">
                      <input
                        type="checkbox"
                        disabled={!canMailboxSend || Boolean(busyId)}
                        checked={isConfirmed}
                        onChange={e => {
                          const next = new Set(confirmedSendDraftIds);
                          if (e.target.checked) next.add(draft.id);
                          else next.delete(draft.id);
                          setConfirmedSendDraftIds(next);
                        }}
                      />
                      <span>
                        我已核对收件人（{draft.recipientEmail || '—'}）与正文，确认由绑定邮箱 {mailbox.senderEmail} 发出
                      </span>
                    </label>
                    <Btn
                      primary
                      className="prospecting-sm-btn"
                      disabled={!canMailboxSend || !isConfirmed || Boolean(busyId)}
                      onClick={() => void handleConfirmedMailboxSend(draft)}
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
    </section>
  );
}

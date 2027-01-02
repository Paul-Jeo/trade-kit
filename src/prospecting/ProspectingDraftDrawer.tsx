import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {activeCompanies} from '../companies';
import {canReleaseUnconfirmedSend} from '../prospect-rules';
import type {
  LeadSummary,
  OutreachGate,
  ProspectMailbox,
  ProspectOutreachDraft,
} from '../prospect-types';
import {useCompany} from '../shared/current-company';
import {isProspectingConflictError, prospectingClient} from '../shared/prospecting-client';
import {useStore} from '../shared/store-context';
import {Modal} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  LinearAlertIcon,
  LinearCheckIcon,
  LinearCloseIcon,
  LinearCopyIcon,
  LinearFlatIcon,
} from './ProspectingIcons';
import {
  applyLiveCompanyAndContactOverlay,
  buildCreateInitialDraftInput,
  buildOutreachCopyText,
  computeInlineDiff,
  createOutreachOpId,
  draftToEditorForm,
  emptyOutreachEditorForm,
  extractOutreachErrorGates,
  isOutreachFormDirty,
  outreachGateLabel,
  summarizeOutreachGates,
  type OutreachEditorForm,
} from './outreach-state';
import {
  describePendingSendReleaseWait,
  isMailboxCompanyAligned,
  mailChannelLabel,
} from './outreach-send-state';
import {isDraftSendingLocked} from './prospecting-b1-state';
import {formatShortTimestamp} from './prospecting-state';

export function ProspectingDraftDrawer({
  lead,
  mailbox,
  mailboxError,
  listError,
  onClose,
  onDraftChanged,
  onNotify,
}: {
  lead: LeadSummary;
  mailbox: ProspectMailbox | null;
  mailboxError: string | null;
  listError: string;
  onClose: () => void;
  onDraftChanged: () => void;
  onNotify: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}) {
  const {data} = useStore();
  const {company} = useCompany();
  const companies = useMemo(() => activeCompanies(data), [data]);
  const currentCompanyId = company.id;

  const [draft, setDraft] = useState<ProspectOutreachDraft | null>(null);
  const [form, setForm] = useState<OutreachEditorForm>(() => emptyOutreachEditorForm(currentCompanyId));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [serverGatesOverride, setServerGatesOverride] = useState<OutreachGate[] | null>(null);
  const [hasConflict, setHasConflict] = useState(false);
  const [showDiff, setShowDiff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [approvedStamp, setApprovedStamp] = useState('');
  const [confirmMode, setConfirmMode] = useState<'send' | 'manual' | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const sendOpRef = useRef<{key: string; opId: string} | null>(null);
  const titleRef = useRef<HTMLElement | null>(null);

  const loadDraft = useCallback(async (preserveForm = false) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;
    setLoading(true);
    setError('');
    setActionError('');
    setServerGatesOverride(null);
    try {
      const loaded = await prospectingClient.getLeadOutreach(lead.id, controller.signal);
      if (controller.signal.aborted || seq !== seqRef.current) return;
      setDraft(loaded);
      if (!preserveForm) {
        setForm(loaded ? draftToEditorForm(loaded, currentCompanyId) : emptyOutreachEditorForm(currentCompanyId));
        setHasConflict(false);
      }
      setApprovedStamp('');
    } catch (err) {
      if (controller.signal.aborted || seq !== seqRef.current) return;
      setError(readableError(err instanceof Error ? err.message : '', '获取最新草稿与门禁校验失败，请重试'));
    } finally {
      if (!controller.signal.aborted && seq === seqRef.current) {
        setLoading(false);
      }
    }
  }, [lead.id, currentCompanyId]);

  useEffect(() => {
    void loadDraft(false);
    titleRef.current?.focus({preventScroll: true});
    return () => abortRef.current?.abort();
  }, [loadDraft]);

  const rawGates = serverGatesOverride ?? draft?.gates ?? [];
  const effectiveGates = useMemo(
    () =>
      draft
        ? applyLiveCompanyAndContactOverlay(rawGates, form, currentCompanyId, draft.lead.dnc || lead.dnc)
        : [],
    [draft, rawGates, form, currentCompanyId, lead.dnc],
  );
  const gateSummary = useMemo(() => summarizeOutreachGates(effectiveGates), [effectiveGates]);

  // Hard Pre-Send Boundary #1: Bound mailbox & aligned with current selected company
  const mailboxAligned = Boolean(
    mailbox &&
    isMailboxCompanyAligned(mailbox, currentCompanyId) &&
    form.senderCompanyId === currentCompanyId,
  );
  // Hard Pre-Send Boundary #2: sending / sent / manually_sent / pendingSendOpId strictly read-only locked
  const sendLocked = isDraftSendingLocked(draft);
  const readOnly = sendLocked || lead.dnc || Boolean(draft?.lead.dnc);
  // Hard Pre-Send Boundary #3: fetch/validation error or refreshing/busy/conflict blocks send
  const validationReady = !loading && !error && !mailboxError && !listError && !busy && !hasConflict;
  const dirty = draft ? isOutreachFormDirty(draft, form) : false;

  // Bind approval checkbox strictly to draft version + senderEmail + content
  const currentApprovalStamp = useMemo(() => {
    if (!draft) return '';
    return JSON.stringify([
      draft.id,
      draft.version,
      mailbox?.senderEmail ?? '',
      form.senderCompanyId,
      form.recipientName.trim(),
      form.recipientEmail.trim().toLowerCase(),
      form.editedSubject,
      form.editedBody,
    ]);
  }, [draft, mailbox?.senderEmail, form]);

  const canCheckApprove = Boolean(
    draft &&
    validationReady &&
    !sendLocked &&
    !dirty &&
    mailboxAligned &&
    gateSummary.allPassed &&
    draft.status !== 'invalidated',
  );
  const isApproved = Boolean(canCheckApprove && approvedStamp === currentApprovalStamp);

  const canManualRecord = Boolean(
    draft &&
    validationReady &&
    !sendLocked &&
    !dirty &&
    !mailbox &&
    form.senderCompanyId === currentCompanyId &&
    gateSummary.allPassed &&
    draft.status !== 'invalidated',
  );

  const blockReason = useMemo(() => {
    if (!draft) return '';
    if (draft.status === 'sent' || draft.status === 'manually_sent') {
      return '已登记首封联系，草稿严格只读锁定，禁止重复发送。';
    }
    if (draft.status === 'sending' || draft.pendingSendOpId) {
      return '邮件正在发送或等待回执确认，草稿已只读锁定，禁止重复提交。';
    }
    if (draft.lead.dnc || lead.dnc) {
      return '该企业已命中永久禁联名单，禁止编辑与发送。';
    }
    if (error || listError) {
      return '未取得最新校验结果，已暂停发送，请点击重新校验。';
    }
    if (loading) {
      return '正在刷新最新校验与门禁状态，完成后恢复操作。';
    }
    if (hasConflict) {
      return '草稿版本已更新，请重新载入最新版并核对后再发送。';
    }
    if (mailboxError) {
      return `发件邮箱状态异常：${mailboxError}`;
    }
    if (!mailbox) {
      return '未绑定发件邮箱，无法直发。可以保留草稿，已在外部发送的可手工登记。';
    }
    if (!mailboxAligned) {
      return '发件邮箱与当前公司不一致，请切换回绑定公司或更新草稿发件身份。';
    }
    if (dirty) {
      return '内容有未保存修改，请先「保存草稿」刷新服务端 8 项门禁后再确认发送。';
    }
    if (!gateSummary.allPassed) {
      return `尚有 ${gateSummary.blocked} 项发前门禁未通过，请先逐项处理。`;
    }
    return '';
  }, [draft, lead.dnc, error, listError, loading, hasConflict, mailboxError, mailbox, mailboxAligned, dirty, gateSummary]);

  async function handleGenerateInitial() {
    if (busy || lead.dnc) return;
    setBusy(true);
    setActionError('');
    try {
      const created = await prospectingClient.saveOutreachDraft(
        lead.id,
        buildCreateInitialDraftInput(currentCompanyId),
      );
      setDraft(created);
      setForm(draftToEditorForm(created, currentCompanyId));
      setApprovedStamp('');
      onDraftChanged();
      onNotify('已生成首封开发信草稿，请核对 8 项门禁', 'success');
    } catch (err) {
      if (isProspectingConflictError(err)) {
        await loadDraft(false);
        return;
      }
      const errGates = extractOutreachErrorGates(err);
      if (errGates) setServerGatesOverride(errGates);
      setActionError(readableError(err instanceof Error ? err.message : '', '生成草稿失败，请重试'));
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveDraft() {
    if (!draft || busy || readOnly) return;
    setBusy(true);
    setActionError('');
    try {
      const updated = await prospectingClient.saveOutreachDraft(lead.id, {
        senderCompanyId: form.senderCompanyId,
        recipientName: form.recipientName.trim(),
        recipientEmail: form.recipientEmail.trim().toLowerCase(),
        editedSubject: form.editedSubject,
        editedBody: form.editedBody,
        version: draft.version,
        currentCompanyId,
      });
      setDraft(updated);
      setForm(draftToEditorForm(updated, currentCompanyId));
      setServerGatesOverride(null);
      setHasConflict(false);
      setApprovedStamp('');
      onDraftChanged();
      onNotify('草稿已保存（未对外发送）', 'success');
    } catch (err) {
      const errGates = extractOutreachErrorGates(err);
      if (errGates) setServerGatesOverride(errGates);
      if (isProspectingConflictError(err)) {
        setHasConflict(true);
        setActionError('草稿刚刚在别处更新（HTTP 409），请刷新核对最新版本号后再保存。');
      } else {
        setActionError(readableError(err instanceof Error ? err.message : '', '保存草稿失败，请重试'));
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleExecuteSend() {
    if (!draft || !mailbox || !isApproved || busy) return;
    setBusy(true);
    setActionError('');
    setConfirmMode(null);
    try {
      const key = `${draft.id}:${draft.version}`;
      const opId = sendOpRef.current?.key === key ? sendOpRef.current.opId : createOutreachOpId('one-click-send');
      sendOpRef.current = {key, opId};
      const result = await prospectingClient.sendOutreachDraft({
        draftId: draft.id,
        opId,
        finalizeAndSend: true,
        version: draft.version,
        currentCompanyId,
        senderEmail: mailbox.senderEmail,
        mailChannel: mailbox.mailChannel,
      });
      sendOpRef.current = null;
      setDraft(result.draft);
      setForm(draftToEditorForm(result.draft, currentCompanyId));
      setApprovedStamp('');
      onDraftChanged();
      onNotify(`已通过 ${mailbox.senderEmail} 发出首封邮件，并排定 D+3 / D+7 跟进`, 'success');
    } catch (err) {
      const errGates = extractOutreachErrorGates(err);
      if (errGates) setServerGatesOverride(errGates);
      setActionError(readableError(err instanceof Error ? err.message : '', '发送未完成，请核对回执状态'));
      await loadDraft(true);
      onDraftChanged();
    } finally {
      setBusy(false);
    }
  }

  async function handleExecuteManualMark() {
    if (!draft || !canManualRecord || busy) return;
    setBusy(true);
    setActionError('');
    setConfirmMode(null);
    try {
      let latestDraft = draft;
      if (latestDraft.status === 'internal_draft' || latestDraft.status === 'send_failed') {
        latestDraft = await prospectingClient.finalizeOutreachDraft(latestDraft.id, {
          version: latestDraft.version,
          currentCompanyId,
        });
      }
      await prospectingClient.markOutreachSent(latestDraft.id, {
        opId: createOutreachOpId('manual-send'),
        version: latestDraft.version,
        currentCompanyId,
      });
      await loadDraft(false);
      onDraftChanged();
      onNotify('已登记手工首触联系，草稿已锁定只读并开启 D+3 / D+7 提醒', 'success');
    } catch (err) {
      const errGates = extractOutreachErrorGates(err);
      if (errGates) setServerGatesOverride(errGates);
      setActionError(readableError(err instanceof Error ? err.message : '', '登记手工联系失败，请重试'));
      await loadDraft(true);
    } finally {
      setBusy(false);
    }
  }

  async function handleLookupPendingSend() {
    if (!draft?.pendingSendOpId || !mailbox || busy) return;
    setBusy(true);
    setActionError('');
    try {
      const result = await prospectingClient.sendOutreachDraft({
        draftId: draft.id,
        opId: draft.pendingSendOpId,
        lookupOnly: true,
        currentCompanyId,
        senderEmail: mailbox.senderEmail,
        mailChannel: mailbox.mailChannel,
      });
      setDraft(result.draft);
      setForm(draftToEditorForm(result.draft, currentCompanyId));
      onDraftChanged();
      onNotify('已核实原发送回执，未重复发送', 'success');
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '暂未查到原发送回执，请稍后再核实'));
      await loadDraft(true);
    } finally {
      setBusy(false);
    }
  }

  async function handleReleasePendingSend() {
    if (!draft?.pendingSendOpId || !mailbox || busy) return;
    if (!canReleaseUnconfirmedSend(draft.sendClaimedAt)) return;
    setBusy(true);
    setActionError('');
    try {
      await prospectingClient.sendOutreachDraft({
        draftId: draft.id,
        opId: draft.pendingSendOpId,
        lookupOnly: true,
        releaseIfMissing: true,
        currentCompanyId,
        senderEmail: mailbox.senderEmail,
        mailChannel: mailbox.mailChannel,
      });
      await loadDraft(false);
      onDraftChanged();
      onNotify('已确认原邮件未发出，草稿已解锁', 'info');
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '暂时无法解锁，请稍后重试'));
      await loadDraft(true);
    } finally {
      setBusy(false);
    }
  }

  const subjectDiff = useMemo(
    () => (draft && showDiff ? computeInlineDiff(draft.modelSubject, form.editedSubject) : []),
    [draft, showDiff, form.editedSubject],
  );
  const bodyDiff = useMemo(
    () => (draft && showDiff ? computeInlineDiff(draft.modelBody, form.editedBody) : []),
    [draft, showDiff, form.editedBody],
  );

  return (
    <>
      <button
        type="button"
        className="p-shade is-local"
        aria-label="关闭审批抽屉"
        onClick={onClose}
      />
      <section
        className="p-drawer"
        role="region"
        aria-labelledby="p-draft-drawer-title"
        data-draft-approval-drawer="true"
      >
        <div className="p-revhead">
          <b id="p-draft-drawer-title" ref={titleRef} tabIndex={-1}>
            审核首封邮件
          </b>
          <button
            type="button"
            className="p-ico"
            title="关闭"
            aria-label="关闭"
            onClick={onClose}
          >
            <LinearCloseIcon size={15}/>
          </button>
        </div>

        <div className="p-reviewbody">
          <div className="p-between">
            <b>{lead.companyName}</b>
            <span
              className={`p-pill ${
                draft?.status === 'sent' || draft?.status === 'manually_sent'
                  ? 'emerald'
                  : draft?.status === 'sending' || draft?.pendingSendOpId
                    ? 'amber'
                    : lead.dnc
                      ? 'rose'
                      : 'sky'
              }`}
            >
              {draft?.pendingSendOpId || draft?.status === 'sending'
                ? '发送中'
                : draft?.status === 'sent'
                  ? '已发送'
                  : draft?.status === 'manually_sent'
                    ? '已手工登记'
                    : lead.dnc
                      ? '已禁联'
                      : draft
                        ? `第 ${draft.version} 版草稿`
                        : '未生成草稿'}
            </span>
          </div>

          {error && (
            <div className="p-note is-warn" role="alert">
              <span>{error}</span>{' '}
              <button type="button" className="p-link is-accent" onClick={() => void loadDraft(false)}>
                重新校验
              </button>
            </div>
          )}

          {actionError && (
            <div className="p-note is-warn" role="alert">
              {actionError}
            </div>
          )}

          {draft?.pendingSendOpId && draft.status !== 'sent' && draft.status !== 'manually_sent' && (
            <div className="p-note is-warn" data-pending-send="true" role="status">
              <p>上次发送正在等待邮箱回执，草稿已只读锁定，禁止重复提交。</p>
              <div className="p-flexwrap">
                <button
                  type="button"
                  className="p-btn"
                  disabled={busy || !mailbox}
                  onClick={() => void handleLookupPendingSend()}
                >
                  核实发送回执
                </button>
                {canReleaseUnconfirmedSend(draft.sendClaimedAt) ? (
                  <button
                    type="button"
                    className="p-link"
                    disabled={busy || !mailbox}
                    onClick={() => void handleReleasePendingSend()}
                  >
                    确认未发出并解锁
                  </button>
                ) : (
                  <small className="p-minor">{describePendingSendReleaseWait(draft)}</small>
                )}
              </div>
            </div>
          )}

          {draft?.status === 'sent' && (
            <div className="p-note" data-outreach-receipt="true">
              <div>已通过 {draft.senderEmail || mailbox?.senderEmail || '绑定邮箱'} 发出</div>
              <small className="p-minor">
                {draft.providerMessageId ? `回执编号：${draft.providerMessageId} · ` : ''}
                {draft.sentAt ? formatShortTimestamp(draft.sentAt) : ''}
              </small>
            </div>
          )}

          {loading && !draft ? (
            <div className="p-zerobox" role="status">正在读取草稿与 8 项发前门禁…</div>
          ) : !draft ? (
            <div className="p-zerobox">
              <p className="p-minor">该企业尚未生成首封开发信草稿。生成后仅保存为内部草稿，绝不自动外发。</p>
              <button
                type="button"
                className="p-btn-primary"
                disabled={busy || lead.dnc}
                onClick={() => void handleGenerateInitial()}
              >
                {busy ? '生成中…' : '生成首封开发信草稿'}
              </button>
            </div>
          ) : (
            <>
              <div className="p-rowline">
                <small>发件身份</small>
                <div className="p-flexwrap">
                  <select
                    aria-label="发件公司"
                    value={form.senderCompanyId}
                    disabled={readOnly || busy}
                    onChange={e => {
                      setForm(prev => ({...prev, senderCompanyId: e.target.value}));
                      setApprovedStamp('');
                    }}
                  >
                    {companies.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {mailbox && mailbox.companyId === c.id
                          ? ` · ${mailbox.senderEmail} (${mailChannelLabel(mailbox.mailChannel)})`
                          : ' · 未绑定发件邮箱'}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="p-drawer-fields">
                <label className="p-block-label">
                  <span>收件人姓名</span>
                  <input
                    value={form.recipientName}
                    readOnly={readOnly}
                    autoComplete="off"
                    onChange={e => {
                      setForm(prev => ({...prev, recipientName: e.target.value}));
                      setApprovedStamp('');
                    }}
                  />
                </label>

                <label className="p-block-label">
                  <span>收件人邮箱</span>
                  <input
                    type="email"
                    spellCheck={false}
                    autoComplete="off"
                    value={form.recipientEmail}
                    readOnly={readOnly}
                    onChange={e => {
                      setForm(prev => ({...prev, recipientEmail: e.target.value}));
                      setApprovedStamp('');
                    }}
                  />
                </label>

                <label className="p-block-label">
                  <span>主题</span>
                  <input
                    value={form.editedSubject}
                    readOnly={readOnly}
                    autoComplete="off"
                    onChange={e => {
                      setForm(prev => ({...prev, editedSubject: e.target.value}));
                      setApprovedStamp('');
                    }}
                  />
                </label>

                <label className="p-block-label">
                  <div className="p-between">
                    <span>正文</span>
                    <div className="p-flex">
                      <button
                        type="button"
                        className="p-link"
                        onClick={() => setShowDiff(prev => !prev)}
                      >
                        {showDiff ? '隐藏初稿对照' : '对比模型初稿'}
                      </button>
                      <button
                        type="button"
                        className="p-link"
                        onClick={() => {
                          const text = buildOutreachCopyText(form.editedSubject, form.editedBody);
                          void navigator.clipboard?.writeText(text).then(
                            () => onNotify('已复制邮件主题与正文', 'info'),
                            () => onNotify('复制失败，请手动选中复制', 'error'),
                          );
                        }}
                      >
                        <LinearCopyIcon size={13}/>
                        <span>复制邮件</span>
                      </button>
                    </div>
                  </div>
                  <textarea
                    value={form.editedBody}
                    readOnly={readOnly}
                    rows={8}
                    onChange={e => {
                      setForm(prev => ({...prev, editedBody: e.target.value}));
                      setApprovedStamp('');
                    }}
                  />
                </label>
              </div>

              {showDiff && (
                <div className="p-diff-box" aria-label="模型初稿与编辑稿差异">
                  <div className="p-minor">主题差异</div>
                  <div className="p-diff-line">
                    {subjectDiff.map((seg, idx) => (
                      <span
                        key={idx}
                        className={seg.kind === 'added' ? 'p-diff-add' : seg.kind === 'removed' ? 'p-diff-del' : ''}
                      >
                        {seg.text}
                      </span>
                    ))}
                  </div>
                  <div className="p-minor">正文差异</div>
                  <div className="p-diff-line">
                    {bodyDiff.map((seg, idx) => (
                      <span
                        key={idx}
                        className={seg.kind === 'added' ? 'p-diff-add' : seg.kind === 'removed' ? 'p-diff-del' : ''}
                      >
                        {seg.text}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="p-between p-gates-head">
                <h3>发送前检查（服务端 8 项权威门禁）</h3>
                <span className={`p-pill ${!validationReady ? 'amber' : gateSummary.allPassed ? 'emerald' : 'amber'}`}>
                  {validationReady
                    ? `${gateSummary.passed} / ${gateSummary.total} 项通过`
                    : '校验未就绪'}
                </span>
              </div>

              <div className="p-gates" data-outreach-gates="true">
                {effectiveGates.map(gate => {
                  const passed = gate.status === 'passed';
                  return (
                    <div key={gate.code} className="p-gate" data-gate-code={gate.code} data-gate-status={gate.status}>
                      <span className={!validationReady ? 'p-minor' : passed ? 'p-yes' : 'p-no'}>
                        {!validationReady ? (
                          <LinearFlatIcon size={14}/>
                        ) : passed ? (
                          <LinearCheckIcon size={14}/>
                        ) : (
                          <LinearAlertIcon size={14}/>
                        )}
                      </span>
                      <div>
                        <strong>{outreachGateLabel(gate.code)}</strong>
                        <small className="p-minor">{gate.reason}</small>
                      </div>
                    </div>
                  );
                })}
              </div>

              {blockReason && (
                <div className="p-note is-warn" role="status">
                  <span>{blockReason}</span>
                  {(error || hasConflict || listError) && (
                    <>
                      {' '}
                      <button
                        type="button"
                        className="p-link is-accent"
                        onClick={() => void loadDraft(false)}
                      >
                        重新校验
                      </button>
                    </>
                  )}
                </div>
              )}

              {!sendLocked && (
                <label className="p-check">
                  <input
                    type="checkbox"
                    checked={isApproved}
                    disabled={!canCheckApprove}
                    data-send-approval-checkbox="true"
                    onChange={e => setApprovedStamp(e.target.checked && canCheckApprove ? currentApprovalStamp : '')}
                  />
                  <span>
                    我已核对收件人（{form.recipientEmail || '待补'}）、发件邮箱（{mailbox?.senderEmail || '未绑定'}）与第 {draft.version} 版正文
                  </span>
                </label>
              )}
            </>
          )}
        </div>

        <footer className="p-reviewfoot">
          <span className="p-minor">
            {mailbox
              ? `发件邮箱：${mailbox.senderEmail}`
              : '未绑定邮箱 · 草稿不计入已联系'}
          </span>
          <div className="p-flex">
            <button
              type="button"
              className="p-btn"
              disabled={!draft || readOnly || busy}
              onClick={() => void handleSaveDraft()}
            >
              {busy ? '处理中…' : '保存草稿'}
            </button>
            {!mailbox && draft && !sendLocked && (
              <button
                type="button"
                className="p-btn"
                disabled={!canManualRecord || busy}
                onClick={() => setConfirmMode('manual')}
              >
                登记已手工联系…
              </button>
            )}
            <button
              type="button"
              className="p-btn-primary"
              disabled={!isApproved || busy}
              data-confirm-send-btn="true"
              onClick={() => setConfirmMode('send')}
            >
              确认发送…
            </button>
          </div>
        </footer>
      </section>

      {confirmMode === 'send' && draft && mailbox && (
        <Modal title="确认发出这封开发信？" onClose={() => setConfirmMode(null)} closeDisabled={busy}>
          <div className="p-modal-form">
            <div className="p-kv"><small>发件邮箱</small><span>{mailbox.senderEmail}</span></div>
            <div className="p-kv"><small>收件人</small><span>{form.recipientName} · {form.recipientEmail}</span></div>
            <div className="p-kv"><small>草稿版本</small><span className="p-tabular">v{draft.version}</span></div>
            <div className="p-kv"><small>主题</small><span>{form.editedSubject}</span></div>
            <div className="p-note">
              发出后草稿立即锁定只读，并按上海工作日自动排定 D+3 / D+7 跟进；若对方回复、退信或退订拒联，将立即停止后续提醒。
            </div>
            <div className="p-modal-foot">
              <button type="button" className="p-btn" onClick={() => setConfirmMode(null)} disabled={busy}>
                取消
              </button>
              <button
                type="button"
                className="p-btn-primary"
                disabled={busy}
                onClick={() => void handleExecuteSend()}
              >
                {busy ? '发送中…' : '确认发送'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {confirmMode === 'manual' && draft && (
        <Modal title="登记已通过外部邮箱手工发送？" onClose={() => setConfirmMode(null)} closeDisabled={busy}>
          <div className="p-modal-form">
            <div className="p-kv"><small>收件人</small><span>{form.recipientName} · {form.recipientEmail}</span></div>
            <div className="p-kv"><small>主题</small><span>{form.editedSubject}</span></div>
            <div className="p-note is-warn">
              仅用于登记你在外部邮箱已发出的首封邮件；登记后草稿将锁定只读并开启 D+3 / D+7 跟进提醒。
            </div>
            <div className="p-modal-foot">
              <button type="button" className="p-btn" onClick={() => setConfirmMode(null)} disabled={busy}>
                取消
              </button>
              <button
                type="button"
                className="p-btn-primary"
                disabled={busy}
                onClick={() => void handleExecuteManualMark()}
              >
                {busy ? '登记中…' : '确认登记已联系'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

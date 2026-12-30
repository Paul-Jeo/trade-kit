import {GitDiff} from '@phosphor-icons/react';
import type {ProspectMailbox} from '../prospect-types';
import {LinearMailIcon} from '../shared/LinearIcons';
import {Btn, Empty, preventImeSubmit} from '../shared/ui';
import {OutreachEditorPane} from './OutreachEditorPane';
import {OutreachGateColumn, OutreachGateTopStrip} from './OutreachGatePanel';
import {
  OutreachActionFooter,
  OutreachDraftBanners,
  OutreachLeadQueue,
} from './OutreachWorkspaceChrome';
import {mailChannelLabel} from './outreach-send-state';
import {formatShortTimestamp} from './prospecting-state';
import {useOutreachSend} from './use-outreach-send';
import {useOutreachWorkspace} from './use-outreach-workspace';

export function OutreachSection({
  mailbox = null,
  mailboxError = null,
  initialLeadId,
  onClearInitialLeadId,
  onJumpToDossier,
  onJumpToFollowups,
  onJumpToLeads,
}: {
  mailbox?: ProspectMailbox | null;
  mailboxError?: string | null;
  initialLeadId: string | null;
  onClearInitialLeadId: () => void;
  onJumpToDossier: (leadId: string) => void;
  onJumpToFollowups: (leadId?: string) => void;
  onJumpToLeads: () => void;
}) {
  const state = useOutreachWorkspace({initialLeadId, onClearInitialLeadId});
  const send = useOutreachSend({
    mailbox,
    currentCompanyId: state.currentCompanyId,
    selectedLeadId: state.selectedLeadId,
    matchedDraft: state.matchedDraft,
    drafts: state.drafts,
    form: state.form,
    effectiveGates: state.effectiveGates,
    dirty: state.dirty,
    hasActiveConflict: state.hasActiveConflict,
    refreshing: state.refreshing,
    isLeadReady: state.isLeadReady,
    workspaceBusy: state.busy,
    saveDraftForSend: () => state.handleSaveInternalDraft({useRemoteVersion: false}),
    applySentDraft: state.applySentDraft,
    reloadActiveLead: leadId => state.loadLeadDraft(leadId, {preserveAlert: true}),
    reloadList: () => state.loadList(),
    setServerGatesOverride: state.setServerGatesOverride,
    setActionError: state.setActionError,
    notify: state.notify,
  });
  const {activeLead, matchedDraft} = state;
  const anyBusy = state.busy || send.sendBusy;

  if (state.listError && state.sidebarItems.length === 0) {
    return (
      <div className="prospecting-outreach-shell">
        <div className="prospecting-banner is-danger" role="alert">
          <span>{state.listError}</span>
          <Btn quiet className="prospecting-sm-btn" onClick={() => void state.loadList()}>
            重试
          </Btn>
        </div>
      </div>
    );
  }

  if ((state.listLoading || !state.listLoaded) && state.sidebarItems.length === 0) {
    return (
      <div className="prospecting-state-box" role="status">
        正在读取首封开发信列表…
      </div>
    );
  }

  if (state.sidebarItems.length === 0) {
    return (
      <div className="prospecting-state-box">
        <Empty title="还没有可起草开发信的潜客">
          <p>请先在「找潜客」生成潜客并完成「线索背调」，再进入此页起草双稿与核查 8 项发前门禁；系统仅保存草稿，不会自动外发邮件。</p>
          <div className="prospecting-empty-actions">
            <Btn primary onClick={onJumpToLeads}>
              前往找潜客
            </Btn>
          </div>
        </Empty>
      </div>
    );
  }

  return (
    <div className="prospecting-outreach-shell">
      {state.listError && (
        <div className="prospecting-banner is-danger" role="alert">
          <span>{state.listError}</span>
          <Btn quiet className="prospecting-sm-btn" onClick={() => void state.handleRefreshList()}>
            重试
          </Btn>
        </div>
      )}

      <div className="prospecting-outreach-layout">
        <OutreachLeadQueue
          items={state.sidebarItems}
          selectedLeadId={state.selectedLeadId}
          listLoading={state.listLoading}
          refreshDisabled={anyBusy || state.detailRefreshing}
          mailbox={mailbox}
          sendableDraftIds={send.sendableDraftIds}
          selectedBatchDraftIds={send.selectedBatchDraftIds}
          batchSending={send.batchSending}
          batchDisabled={anyBusy || state.refreshing || send.mailboxCompanyMismatch}
          onToggleBatchDraft={send.toggleBatchDraft}
          onToggleSelectAllSendable={send.toggleSelectAllSendable}
          onBatchSend={() => void send.handleBatchSend()}
          onRefresh={() => void state.handleRefreshList()}
          onSelectLead={leadId => state.selectLead(leadId)}
        />

        <div className="prospecting-outreach-workspace">
          <div className="prospecting-outreach-main">
            <header className="prospecting-outreach-bar">
              <div className="prospecting-outreach-bar-left">
                <h2>{activeLead?.companyName ?? '首封开发信'}</h2>
                {matchedDraft?.lead.dnc && (
                  <span className="prospecting-chip is-danger">永久禁联</span>
                )}
                {state.draftMeta && (
                  <span className={`prospecting-chip is-${state.draftMeta.tone}`}>
                    {state.draftMeta.label}
                  </span>
                )}
                {matchedDraft && (
                  <span className="prospecting-muted-note prospecting-num">
                    版本 v{matchedDraft.version} · 更新于{' '}
                    {formatShortTimestamp(matchedDraft.updatedAt)}
                  </span>
                )}
              </div>

              <div className="prospecting-outreach-bar-right">
                {mailbox && (
                  <span
                    className={`prospecting-mailbox-pill${send.mailboxCompanyMismatch ? ' is-warn' : ''}`}
                    title={`发件渠道：${mailChannelLabel(mailbox.mailChannel)}`}
                  >
                    <LinearMailIcon size={13}/>
                    <span>{mailChannelLabel(mailbox.mailChannel)}</span>
                    <span className="prospecting-mono">{mailbox.senderEmail}</span>
                  </span>
                )}
                <span className="prospecting-muted-note">
                  当前发件公司：<strong>{state.company.name}</strong>
                </span>
                {activeLead && (
                  <Btn
                    quiet
                    className="prospecting-sm-btn"
                    onClick={() => onJumpToDossier(activeLead.id)}
                  >
                    查看背调
                  </Btn>
                )}
                {matchedDraft && (
                  <button
                    type="button"
                    aria-pressed={state.showDiff}
                    className={`btn ${state.showDiff ? '' : 'quiet'} prospecting-sm-btn${state.showDiff ? ' is-active' : ''}`}
                    onClick={() => state.setShowDiff(prev => !prev)}
                  >
                    <GitDiff size={13} aria-hidden="true"/>
                    {state.showDiff ? '关闭初稿对照' : '对照初稿 Diff'}
                  </button>
                )}
              </div>
            </header>

            {state.draftError && (
              <div className="prospecting-banner is-danger" role="alert">
                <span>{state.draftError}</span>
                {state.selectedLeadId && (
                  <Btn
                    quiet
                    className="prospecting-sm-btn"
                    onClick={state.handleRetryLoadLeadDraft}
                  >
                    重试
                  </Btn>
                )}
              </div>
            )}

            {state.draftLoading || (!state.isLeadReady && !state.draftError) ? (
              <div className="prospecting-state-box" role="status">
                正在读取开发信草稿与 8 项发前门禁…
              </div>
            ) : !state.isLeadReady ? (
              <div className="prospecting-state-box" role="status">
                读取该企业草稿失败，当前操作已锁定。请点击上方「重试」后继续。
              </div>
            ) : !matchedDraft ? (
              <div className="prospecting-state-box">
                <Empty title={`尚未为「${activeLead?.companyName ?? '该潜客'}」生成首封开发信`}>
                  <p>
                    系统将生成只读模型初稿与独立人工编辑稿，并逐项运行 8 类发前硬门禁。缺邮箱仍可存内部草稿，系统绝不自动外发邮件。
                  </p>
                  {state.actionError && (
                    <p className="prospecting-inline-error" role="alert">
                      {state.actionError}
                    </p>
                  )}
                  <div className="prospecting-empty-actions">
                    <Btn
                      primary
                      disabled={!state.isLeadReady || state.saving || Boolean(activeLead?.dnc)}
                      onClick={() => void state.handleGenerateInitialDraft()}
                    >
                      {state.saving ? '正在生成双稿…' : '生成并保存初始双稿'}
                    </Btn>
                    {activeLead && (
                      <Btn quiet onClick={() => onJumpToDossier(activeLead.id)}>
                        先查看企业背调
                      </Btn>
                    )}
                  </div>
                </Empty>
              </div>
            ) : (
              <>
                <OutreachDraftBanners
                  draft={matchedDraft}
                  mailbox={mailbox}
                  mailboxError={mailboxError}
                  mailboxCompanyMismatch={send.mailboxCompanyMismatch}
                  batchSummary={send.batchSummary}
                  createConflictNotice={state.createConflictNotice}
                  conflictState={state.conflictState}
                  sentDoneLeadId={state.sentDoneLeadId}
                  actionError={state.actionError}
                  companyMismatch={state.companyMismatch}
                  senderCompanyName={state.senderCompanyName}
                  currentCompanyName={state.company.name}
                  isReadOnly={state.isReadOnly}
                  saving={state.saving}
                  recovering={send.recovering}
                  recoverPendingEnabled={send.recoverPendingEnabled}
                  releasePendingEnabled={send.releasePendingEnabled}
                  busy={anyBusy}
                  saveEnabled={state.saveEnabled && !send.sendBusy}
                  onJumpToDossier={onJumpToDossier}
                  onJumpToFollowups={onJumpToFollowups}
                  onRetrySaveWithLocalEdits={() =>
                    void state.handleSaveInternalDraft({useRemoteVersion: true})
                  }
                  onAcceptRemoteDraft={state.handleAcceptRemoteDraft}
                  onUseCurrentCompany={() =>
                    state.updateForm(prev => ({...prev, senderCompanyId: state.currentCompanyId}))
                  }
                  onRecoverPendingSend={() => void send.handleRecoverPendingSend()}
                  onReleasePendingSend={() => void send.handleReleasePendingSend()}
                  onDismissBatchSummary={send.dismissBatchSummary}
                />

                {state.layout.gatePlacement === 'top_strip' && (
                  <OutreachGateTopStrip
                    gates={state.effectiveGates}
                    summary={state.gateSummary}
                    expanded={state.topGatesExpanded}
                    onToggle={() => state.setTopGatesExpanded(prev => !prev)}
                  />
                )}

                <div className="prospecting-outreach-fields" onKeyDown={preventImeSubmit}>
                  <label className="form-field">
                    <span>收件人姓名</span>
                    <input
                      type="text"
                      name="recipientName"
                      autoComplete="off"
                      disabled={state.isReadOnly}
                      value={state.form.recipientName}
                      onChange={e =>
                        state.updateForm(prev => ({...prev, recipientName: e.target.value}))
                      }
                      placeholder="如：Mr. Minh…"
                    />
                  </label>
                  <label className="form-field">
                    <span>收件邮箱</span>
                    <input
                      type="email"
                      name="recipientEmail"
                      inputMode="email"
                      autoComplete="off"
                      spellCheck={false}
                      disabled={state.isReadOnly}
                      value={state.form.recipientEmail}
                      onChange={e =>
                        state.updateForm(prev => ({...prev, recipientEmail: e.target.value}))
                      }
                      placeholder="如：purchasing@company.com…"
                    />
                  </label>
                  <label className="form-field">
                    <span>发件公司</span>
                    <select
                      name="senderCompanyId"
                      aria-label="发件公司"
                      disabled={state.isReadOnly}
                      value={state.form.senderCompanyId}
                      onChange={e =>
                        state.updateForm(prev => ({...prev, senderCompanyId: e.target.value}))
                      }
                    >
                      {!state.companies.some(c => c.id === state.form.senderCompanyId) && (
                        <option value={state.form.senderCompanyId}>{state.senderCompanyName}</option>
                      )}
                      {state.companies.map(item => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                          {item.id === state.currentCompanyId ? '（当前公司）' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <OutreachEditorPane
                  diffLayout={state.layout.diffLayout}
                  subjectDiff={state.subjectDiff}
                  bodyDiff={state.bodyDiff}
                  form={state.form}
                  hasEdits={state.hasEdits}
                  isReadOnly={state.isReadOnly}
                  onRestoreModel={() =>
                    state.updateForm(prev => ({
                      ...prev,
                      editedSubject: matchedDraft.modelSubject,
                      editedBody: matchedDraft.modelBody,
                    }))
                  }
                  onChangeSubject={value => {
                    state.updateForm(prev => ({...prev, editedSubject: value}));
                    if (state.copyFeedback) state.setCopyFeedback('');
                  }}
                  onChangeBody={value => {
                    state.updateForm(prev => ({...prev, editedBody: value}));
                    if (state.copyFeedback) state.setCopyFeedback('');
                  }}
                />

                <OutreachActionFooter
                  draft={matchedDraft}
                  mailbox={mailbox}
                  saveEnabled={state.saveEnabled && !send.sendBusy}
                  copyEnabled={state.copyEnabled}
                  finalizeEnabled={state.finalizeEnabled && !send.sendBusy}
                  markSentEnabled={state.markSentEnabled && !send.sendBusy}
                  oneClickSendEnabled={send.oneClickSendEnabled}
                  recoverPendingEnabled={send.recoverPendingEnabled}
                  saving={state.saving}
                  finalizing={state.finalizing}
                  markingSent={state.markingSent}
                  sending={send.sending}
                  recovering={send.recovering}
                  mailtoUrl={state.mailtoUrl}
                  copyFeedback={state.copyFeedback}
                  blockHint={state.blockHint}
                  onSave={() => void state.handleSaveInternalDraft({useRemoteVersion: false})}
                  onCopy={() => void state.handleCopyDraft()}
                  onFinalize={() => void state.handleFinalizeDraft()}
                  onMarkSent={() => void state.handleMarkManuallySent()}
                  onOneClickSend={() => void send.handleOneClickSend()}
                  onRecoverPendingSend={() => void send.handleRecoverPendingSend()}
                  onJumpToFollowups={onJumpToFollowups}
                />
              </>
            )}
          </div>

          {matchedDraft && state.layout.gatePlacement === 'right_column' && (
            <OutreachGateColumn gates={state.effectiveGates} summary={state.gateSummary}/>
          )}
        </div>
      </div>
    </div>
  );
}

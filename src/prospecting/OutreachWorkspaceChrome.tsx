import {
  ArrowRight,
  CheckCircle,
  PaperPlaneRight,
  PaperPlaneTilt,
  Prohibit,
  Warning,
} from '@phosphor-icons/react';
import type {ProspectMailbox, ProspectOutreachDraft} from '../prospect-types';
import {LinearCopyIcon, LinearMailIcon, LinearSyncIcon} from '../shared/LinearIcons';
import {Btn, HelpTip} from '../shared/ui';
import {formatShanghaiDateTime} from './followups-state';
import {
  describePendingSendReleaseWait,
  isOutreachDraftTerminal,
  mailChannelLabel,
  type BatchSendSummary,
} from './outreach-send-state';
import {
  outreachStatusMeta,
  type OutreachConflictState,
  type OutreachSidebarItem,
} from './outreach-state';

export function OutreachLeadQueue({
  items,
  selectedLeadId,
  listLoading,
  refreshDisabled = false,
  mailbox = null,
  sendableDraftIds = [],
  selectedBatchDraftIds = [],
  batchSending = false,
  batchDisabled = false,
  onToggleBatchDraft,
  onToggleSelectAllSendable,
  onBatchSend,
  onRefresh,
  onSelectLead,
}: {
  items: readonly OutreachSidebarItem[];
  selectedLeadId: string | null;
  listLoading: boolean;
  refreshDisabled?: boolean;
  mailbox?: ProspectMailbox | null;
  sendableDraftIds?: readonly string[];
  selectedBatchDraftIds?: readonly string[];
  batchSending?: boolean;
  batchDisabled?: boolean;
  onToggleBatchDraft?: (draftId: string) => void;
  onToggleSelectAllSendable?: () => void;
  onBatchSend?: () => void;
  onRefresh: () => void;
  onSelectLead: (leadId: string) => void;
}) {
  const sendableSet = new Set(sendableDraftIds);
  const selectedSet = new Set(selectedBatchDraftIds);
  const allSendableSelected =
    sendableDraftIds.length > 0 && selectedBatchDraftIds.length === sendableDraftIds.length;

  return (
    <aside className="prospecting-outreach-queue" aria-label="开发信潜客列表">
      <div className="prospecting-list-head">
        <span>潜客与草稿</span>
        <div className="prospecting-queue-head-ops">
          <span className="prospecting-num">{items.length} 家</span>
          <Btn
            quiet
            className="prospecting-sm-btn"
            disabled={listLoading || refreshDisabled}
            onClick={onRefresh}
          >
            刷新
          </Btn>
        </div>
      </div>

      {mailbox && onToggleSelectAllSendable && onBatchSend && (
        <div className="prospecting-batch-send-bar">
          <label className="prospecting-batch-check">
            <input
              type="checkbox"
              checked={allSendableSelected}
              disabled={sendableDraftIds.length === 0 || batchDisabled}
              onChange={onToggleSelectAllSendable}
            />
            <span className="prospecting-num">
              全选可发（{sendableDraftIds.length}）
            </span>
          </label>
          <Btn
            primary={selectedBatchDraftIds.length > 0}
            quiet={selectedBatchDraftIds.length === 0}
            className="prospecting-sm-btn"
            disabled={selectedBatchDraftIds.length === 0 || batchDisabled || batchSending}
            onClick={onBatchSend}
          >
            <PaperPlaneRight size={12} aria-hidden="true"/>
            {batchSending
              ? '正在发送…'
              : `批量发送${selectedBatchDraftIds.length > 0 ? ` (${selectedBatchDraftIds.length})` : ''}`}
          </Btn>
        </div>
      )}

      <div className="prospecting-list-scroll">
        {items.map(item => {
          const selected = selectedLeadId === item.lead.id;
          const itemStatus = item.draft
            ? outreachStatusMeta(item.draft.status, item.draft.gates)
            : {label: '未建草稿', tone: 'muted' as const};
          const canSelectForBatch = Boolean(
            mailbox && item.draft && sendableSet.has(item.draft.id),
          );
          const isChecked = Boolean(item.draft && selectedSet.has(item.draft.id));

          return (
            <div
              key={item.lead.id}
              className={`prospecting-queue-item-row${selected ? ' is-active' : ''}`}
            >
              {mailbox && onToggleBatchDraft && (
                <input
                  type="checkbox"
                  className="prospecting-queue-checkbox"
                  aria-label={`选择 ${item.lead.companyName} 加入批量发送`}
                  checked={isChecked}
                  disabled={!canSelectForBatch || batchDisabled}
                  onChange={() => {
                    if (item.draft) onToggleBatchDraft(item.draft.id);
                  }}
                />
              )}
              <button
                type="button"
                className={`prospecting-report-item${selected ? ' is-active' : ''}`}
                aria-current={selected ? 'true' : undefined}
                onClick={() => onSelectLead(item.lead.id)}
              >
                <div className="prospecting-report-item-top">
                  <strong>{item.lead.companyName}</strong>
                  {item.lead.dnc ? (
                    <span className="prospecting-chip is-danger">禁联</span>
                  ) : (
                    <span className={`prospecting-chip is-${itemStatus.tone}`}>
                      {itemStatus.label}
                    </span>
                  )}
                </div>
                <div className="prospecting-report-item-meta">
                  <span>{item.draft?.recipientEmail || item.lead.email || '未填邮箱'}</span>
                  {item.draft && (
                    <span className="prospecting-num">v{item.draft.version}</span>
                  )}
                </div>
              </button>
            </div>
          );
        })}
      </div>
    </aside>
  );
}

export function OutreachDraftBanners({
  draft,
  mailbox = null,
  mailboxError = null,
  mailboxCompanyMismatch = false,
  batchSummary = null,
  createConflictNotice,
  conflictState,
  sentDoneLeadId,
  actionError,
  companyMismatch,
  senderCompanyName,
  currentCompanyName,
  isReadOnly,
  saving,
  recovering = false,
  recoverPendingEnabled = false,
  releasePendingEnabled = false,
  busy,
  saveEnabled,
  onJumpToDossier,
  onJumpToFollowups,
  onRetrySaveWithLocalEdits,
  onAcceptRemoteDraft,
  onUseCurrentCompany,
  onRecoverPendingSend,
  onReleasePendingSend,
  onDismissBatchSummary,
}: {
  draft: ProspectOutreachDraft;
  mailbox?: ProspectMailbox | null;
  mailboxError?: string | null;
  mailboxCompanyMismatch?: boolean;
  batchSummary?: BatchSendSummary | null;
  createConflictNotice: string;
  conflictState: OutreachConflictState | null;
  sentDoneLeadId: string | null;
  actionError: string;
  companyMismatch: boolean;
  senderCompanyName: string;
  currentCompanyName: string;
  isReadOnly: boolean;
  saving: boolean;
  recovering?: boolean;
  recoverPendingEnabled?: boolean;
  releasePendingEnabled?: boolean;
  busy: boolean;
  saveEnabled: boolean;
  onJumpToDossier: (leadId: string) => void;
  onJumpToFollowups: (leadId?: string) => void;
  onRetrySaveWithLocalEdits: () => void;
  onAcceptRemoteDraft: () => void;
  onUseCurrentCompany: () => void;
  onRecoverPendingSend?: () => void;
  /** Confirm the mail was never sent and unlock the draft for editing and a new send. */
  onReleasePendingSend?: () => void;
  onDismissBatchSummary?: () => void;
}) {
  return (
    <>
      {mailboxError && (
        <div className="prospecting-banner is-warn" role="alert">
          <div className="prospecting-banner-lead">
            <Warning size={16} weight="fill" aria-hidden="true"/>
            <span>{mailboxError}（仍可编辑草稿或登记手工联系）</span>
          </div>
        </div>
      )}

      {mailbox && mailboxCompanyMismatch && !isOutreachDraftTerminal(draft.status) && (
        <div className="prospecting-banner is-warn" role="status">
          <div className="prospecting-banner-lead">
            <Warning size={16} weight="fill" aria-hidden="true"/>
            <span>
              当前绑定邮箱（{mailbox.senderEmail}）所属发件公司与当前切换公司（{currentCompanyName}）不一致，已拦截一键发送。
            </span>
          </div>
        </div>
      )}

      {batchSummary && (
        <div
          className={`prospecting-banner ${batchSummary.failed > 0 ? 'is-warn' : 'is-info'}`}
          role="status"
          data-batch-send-summary="true"
        >
          <div className="prospecting-batch-summary-body">
            <div className="prospecting-banner-lead">
              {batchSummary.failed > 0 ? (
                <Warning size={16} weight="fill" aria-hidden="true"/>
              ) : (
                <CheckCircle size={16} weight="fill" aria-hidden="true"/>
              )}
              <span>
                本次批量发送共 {batchSummary.total} 封：成功 {batchSummary.succeeded} 封
                {batchSummary.failed > 0 ? `，失败或被门禁拦截 ${batchSummary.failed} 封` : ''}。
              </span>
            </div>
            {batchSummary.failedItems.length > 0 && (
              <ul className="prospecting-batch-fail-list">
                {batchSummary.failedItems.map(item => (
                  <li key={item.draftId}>
                    <strong>{item.companyName}</strong>：{item.error}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {onDismissBatchSummary && (
            <Btn quiet className="prospecting-sm-btn" onClick={onDismissBatchSummary}>
              知道了
            </Btn>
          )}
        </div>
      )}

      {draft.status === 'sent' && (
        <div className="prospecting-receipt-strip" role="status" data-outreach-receipt="true">
          <div className="prospecting-receipt-main">
            <div className="prospecting-banner-lead">
              <CheckCircle size={16} weight="fill" aria-hidden="true"/>
              <strong>
                已通过 {mailChannelLabel(draft.mailChannel)} 发出
              </strong>
              {draft.senderEmail && (
                <span className="prospecting-mono">{draft.senderEmail}</span>
              )}
              {draft.sentAt && (
                <span className="prospecting-muted-note prospecting-num">
                  {formatShanghaiDateTime(draft.sentAt)}
                </span>
              )}
            </div>
            <div className="prospecting-receipt-ids">
              {draft.providerMessageId && (
                <span>
                  Message ID: <code className="prospecting-mono">{draft.providerMessageId}</code>
                </span>
              )}
              {draft.providerThreadId && (
                <span>
                  Thread ID: <code className="prospecting-mono">{draft.providerThreadId}</code>
                </span>
              )}
            </div>
          </div>
          <Btn
            quiet
            className="prospecting-sm-btn"
            onClick={() => onJumpToFollowups(draft.leadId)}
          >
            前往触达分析
            <ArrowRight size={13} aria-hidden="true"/>
          </Btn>
        </div>
      )}

      {draft.pendingSendOpId && draft.status !== 'sent' && (
        <div className="prospecting-banner is-warn" role="alert" data-pending-send="true">
          <div className="prospecting-banner-lead">
            <Warning size={16} weight="fill" aria-hidden="true"/>
            <span>
              <strong>发送结果尚未确认：</strong>
              {draft.sendError || '邮件服务未返回明确回执，已锁定编辑与重发防止重复发信。请核实原发送回执。'}
              {onReleasePendingSend && ` ${describePendingSendReleaseWait(draft)}`}
            </span>
          </div>
          {onRecoverPendingSend && mailbox && (
            <>
              <Btn
                className="prospecting-sm-btn"
                disabled={!recoverPendingEnabled}
                onClick={onRecoverPendingSend}
              >
                <LinearSyncIcon size={13}/>
                {recovering ? '正在核实回执…' : '核实发送回执'}
              </Btn>
              {onReleasePendingSend && (
                <Btn
                  quiet
                  className="prospecting-sm-btn"
                  disabled={!releasePendingEnabled || recovering}
                  onClick={onReleasePendingSend}
                >
                  确认没发出并解锁
                </Btn>
              )}
            </>
          )}
        </div>
      )}

      {draft.status === 'send_failed' && !draft.pendingSendOpId && draft.sendError && (
        <div className="prospecting-banner is-danger" role="alert">
          <div className="prospecting-banner-lead">
            <Warning size={16} weight="fill" aria-hidden="true"/>
            <span>
              <strong>上次发送失败：</strong>
              {draft.sendError}
            </span>
          </div>
        </div>
      )}

      {draft.status === 'invalidated' && (
        <div className="prospecting-banner is-danger" role="alert">
          <div className="prospecting-banner-lead">
            <Prohibit size={16} weight="fill" aria-hidden="true"/>
            <span>
              <strong>草稿已失效：</strong>
              {draft.invalidatedReason || '关联背调证据已撤销或命中永久禁联，当前禁止定稿与登记已手工联系。'}
            </span>
          </div>
          {!draft.lead.dnc && (
            <Btn
              quiet
              className="prospecting-sm-btn"
              onClick={() => onJumpToDossier(draft.leadId)}
            >
              前往背调修复
            </Btn>
          )}
        </div>
      )}

      {draft.lead.dnc && draft.status !== 'invalidated' && (
        <div className="prospecting-banner is-danger" role="alert">
          <div className="prospecting-banner-lead">
            <Prohibit size={16} weight="fill" aria-hidden="true"/>
            <span>
              <strong>永久禁联：</strong>
              该企业已登记退订或拒联，已禁止编辑、定稿与登记手工联系。
            </span>
          </div>
        </div>
      )}

      {createConflictNotice && (
        <div className="prospecting-banner is-info" role="status">
          <div className="prospecting-banner-lead">
            <CheckCircle size={16} weight="fill" aria-hidden="true"/>
            <span>{createConflictNotice}</span>
          </div>
        </div>
      )}

      {conflictState && conflictState.leadId === draft.leadId && (
        <div
          className="prospecting-banner is-danger"
          role="alert"
          data-outreach-conflict="true"
        >
          <div className="prospecting-banner-lead">
            <Warning size={16} weight="fill" aria-hidden="true"/>
            <span>
              <strong>保存冲突：</strong>
              远端已更新至 <span className="prospecting-num">v{conflictState.remoteVersion}</span>
              （{conflictState.remoteStatusLabel}）
              {conflictState.baseVersion !== null &&
              conflictState.baseVersion < conflictState.remoteVersion ? (
                <>
                  ，当前编辑仍基于 <span className="prospecting-num">v{conflictState.baseVersion}</span>
                </>
              ) : null}
              ，你的本地未保存内容已保留。
              {!conflictState.canRetryWithLocalEdits &&
                ' 当前草稿已登记联系或已禁联，无法继续覆盖保存。'}
            </span>
          </div>
          <div className="prospecting-banner-actions">
            <Btn
              className="prospecting-sm-btn"
              disabled={!saveEnabled || !conflictState.canRetryWithLocalEdits}
              onClick={onRetrySaveWithLocalEdits}
            >
              {saving ? '正在重试保存…' : '保留我的本地编辑，基于最新版重试保存'}
            </Btn>
            <Btn
              quiet
              className="prospecting-sm-btn"
              disabled={busy}
              onClick={onAcceptRemoteDraft}
            >
              放弃本地修改，载入远端最新版
            </Btn>
          </div>
        </div>
      )}

      {sentDoneLeadId === draft.leadId && draft.status === 'manually_sent' && (
        <div className="prospecting-banner is-info" role="status">
          <div className="prospecting-banner-lead">
            <CheckCircle size={16} weight="fill" aria-hidden="true"/>
            <span>
              已登记为已手工联系，系统已生成 D+3 / D+7 工作日跟进排期。
            </span>
          </div>
          <Btn
            quiet
            className="prospecting-sm-btn"
            onClick={() => onJumpToFollowups(draft.leadId)}
          >
            前往 +3/+7 队列
            <ArrowRight size={13} aria-hidden="true"/>
          </Btn>
        </div>
      )}

      {actionError && (
        <div className="prospecting-banner is-danger" role="alert">
          <div className="prospecting-banner-lead">
            <Warning size={16} weight="fill" aria-hidden="true"/>
            <span>{actionError}</span>
          </div>
        </div>
      )}

      {companyMismatch && !isOutreachDraftTerminal(draft.status) && (
        <div className="prospecting-banner is-warn" role="status">
          <div className="prospecting-banner-lead">
            <Warning size={15} weight="fill" aria-hidden="true"/>
            <span>
              草稿发件公司（{senderCompanyName}）与当前登录公司（{currentCompanyName}）不一致，定稿将被门禁拦截。
            </span>
          </div>
          <Btn
            quiet
            className="prospecting-sm-btn"
            disabled={isReadOnly}
            onClick={onUseCurrentCompany}
          >
            改用当前公司
          </Btn>
        </div>
      )}
    </>
  );
}

export function OutreachActionFooter({
  draft,
  mailbox = null,
  saveEnabled,
  copyEnabled,
  finalizeEnabled,
  markSentEnabled,
  oneClickSendEnabled = false,
  recoverPendingEnabled = false,
  saving,
  finalizing,
  markingSent,
  sending = false,
  recovering = false,
  mailtoUrl,
  copyFeedback,
  blockHint,
  onSave,
  onCopy,
  onFinalize,
  onMarkSent,
  onOneClickSend,
  onRecoverPendingSend,
  onJumpToFollowups,
}: {
  draft: ProspectOutreachDraft;
  mailbox?: ProspectMailbox | null;
  saveEnabled: boolean;
  copyEnabled: boolean;
  finalizeEnabled: boolean;
  markSentEnabled: boolean;
  oneClickSendEnabled?: boolean;
  recoverPendingEnabled?: boolean;
  saving: boolean;
  finalizing: boolean;
  markingSent: boolean;
  sending?: boolean;
  recovering?: boolean;
  mailtoUrl: string | null;
  copyFeedback: string;
  blockHint: string | null;
  onSave: () => void;
  onCopy: () => void;
  onFinalize: () => void;
  onMarkSent: () => void;
  onOneClickSend?: () => void;
  onRecoverPendingSend?: () => void;
  onJumpToFollowups: (leadId?: string) => void;
}) {
  const terminal = isOutreachDraftTerminal(draft.status);

  return (
    <footer className="prospecting-outreach-foot">
      <div className="prospecting-outreach-foot-secondary">
        <Btn className="prospecting-sm-btn" disabled={!saveEnabled} onClick={onSave}>
          {saving ? '正在保存…' : '保存内部草稿'}
        </Btn>

        <Btn
          quiet
          className="prospecting-sm-btn"
          disabled={!copyEnabled}
          title="复制主题与正文到剪贴板，不会更改联系状态"
          onClick={onCopy}
        >
          <LinearCopyIcon size={13}/>
          复制正文
        </Btn>

        {mailtoUrl ? (
          <a
            href={mailtoUrl}
            className="btn quiet prospecting-sm-btn"
            aria-label="用本地邮箱打开（不改联系状态）"
            title="仅唤起本机邮件客户端填入草稿，不会更改联系状态"
          >
            <LinearMailIcon size={13}/>
            用本地邮箱打开
          </a>
        ) : (
          <Btn
            quiet
            className="prospecting-sm-btn"
            disabled
            title="请先填写有效收件邮箱后再唤起本地邮件客户端"
          >
            <LinearMailIcon size={13}/>
            用本地邮箱打开
          </Btn>
        )}

        <HelpTip
          label={mailbox ? '发信与手工回退说明' : '手工发信说明'}
          text={
            mailbox
              ? `已绑定 ${mailChannelLabel(mailbox.mailChannel)}（${mailbox.senderEmail}），通过全部 8 项硬门禁后可点击「一键发送」；也可复制正文或用本地邮箱手工发信后登记。`
              : '未绑定 Gmail / MCP 邮箱时仅支持手工发信。复制正文或用本地邮箱打开均不会更改联系状态；请在外部邮箱手工发送完成后，再点击右侧「登记为已手工联系」。'
          }
        />

        {copyFeedback && (
          <span className="prospecting-copy-status" role="status" aria-live="polite">
            {copyFeedback}
          </span>
        )}
      </div>

      <div className="prospecting-outreach-foot-primary">
        {blockHint && <span className="prospecting-muted-note">{blockHint}</span>}

        {!terminal && draft.status !== 'ready_for_manual_send' && !draft.pendingSendOpId && (
          <Btn className="prospecting-sm-btn" disabled={!finalizeEnabled} onClick={onFinalize}>
            {finalizing ? '正在定稿…' : '通过门禁并定稿'}
          </Btn>
        )}

        {terminal ? (
          <Btn
            primary
            className="prospecting-sm-btn"
            onClick={() => onJumpToFollowups(draft.leadId)}
          >
            {draft.status === 'sent' ? '前往触达分析与回信' : '查看 +3/+7 跟进队列'}
            <ArrowRight size={13} aria-hidden="true"/>
          </Btn>
        ) : mailbox && draft.pendingSendOpId && onRecoverPendingSend ? (
          <Btn
            primary
            className="prospecting-sm-btn"
            disabled={!recoverPendingEnabled}
            onClick={onRecoverPendingSend}
          >
            <LinearSyncIcon size={13}/>
            {recovering ? '正在核实回执…' : '核实发送回执'}
          </Btn>
        ) : (
          <>
            {mailbox && onOneClickSend && (
              <Btn
                primary
                className="prospecting-sm-btn"
                disabled={!oneClickSendEnabled}
                onClick={onOneClickSend}
              >
                <PaperPlaneRight size={13} aria-hidden="true"/>
                {sending ? '正在发送…' : '一键发送'}
              </Btn>
            )}
            <Btn
              primary={!mailbox}
              quiet={Boolean(mailbox)}
              className="prospecting-sm-btn"
              disabled={!markSentEnabled}
              onClick={onMarkSent}
            >
              <PaperPlaneTilt size={13} aria-hidden="true"/>
              {markingSent ? '正在登记…' : '登记为已手工联系'}
            </Btn>
          </>
        )}
      </div>
    </footer>
  );
}

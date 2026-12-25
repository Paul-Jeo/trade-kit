import {
  ArrowRight,
  CheckCircle,
  Copy,
  EnvelopeSimple,
  PaperPlaneTilt,
  Prohibit,
  Warning,
} from '@phosphor-icons/react';
import type {ProspectOutreachDraft} from '../prospect-types';
import {Btn, HelpTip} from '../shared/ui';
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
  onRefresh,
  onSelectLead,
}: {
  items: readonly OutreachSidebarItem[];
  selectedLeadId: string | null;
  listLoading: boolean;
  refreshDisabled?: boolean;
  onRefresh: () => void;
  onSelectLead: (leadId: string) => void;
}) {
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

      <div className="prospecting-list-scroll">
        {items.map(item => {
          const selected = selectedLeadId === item.lead.id;
          const itemStatus = item.draft
            ? outreachStatusMeta(item.draft.status, item.draft.gates)
            : {label: '未建草稿', tone: 'muted' as const};
          return (
            <button
              key={item.lead.id}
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
          );
        })}
      </div>
    </aside>
  );
}

export function OutreachDraftBanners({
  draft,
  createConflictNotice,
  conflictState,
  sentDoneLeadId,
  actionError,
  companyMismatch,
  senderCompanyName,
  currentCompanyName,
  isReadOnly,
  saving,
  busy,
  saveEnabled,
  onJumpToDossier,
  onJumpToFollowups,
  onRetrySaveWithLocalEdits,
  onAcceptRemoteDraft,
  onUseCurrentCompany,
}: {
  draft: ProspectOutreachDraft;
  createConflictNotice: string;
  conflictState: OutreachConflictState | null;
  sentDoneLeadId: string | null;
  actionError: string;
  companyMismatch: boolean;
  senderCompanyName: string;
  currentCompanyName: string;
  isReadOnly: boolean;
  saving: boolean;
  busy: boolean;
  saveEnabled: boolean;
  onJumpToDossier: (leadId: string) => void;
  onJumpToFollowups: (leadId?: string) => void;
  onRetrySaveWithLocalEdits: () => void;
  onAcceptRemoteDraft: () => void;
  onUseCurrentCompany: () => void;
}) {
  return (
    <>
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

      {sentDoneLeadId === draft.leadId && (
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

      {companyMismatch && draft.status !== 'manually_sent' && (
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
  saveEnabled,
  copyEnabled,
  finalizeEnabled,
  markSentEnabled,
  saving,
  finalizing,
  markingSent,
  mailtoUrl,
  copyFeedback,
  blockHint,
  onSave,
  onCopy,
  onFinalize,
  onMarkSent,
  onJumpToFollowups,
}: {
  draft: ProspectOutreachDraft;
  saveEnabled: boolean;
  copyEnabled: boolean;
  finalizeEnabled: boolean;
  markSentEnabled: boolean;
  saving: boolean;
  finalizing: boolean;
  markingSent: boolean;
  mailtoUrl: string | null;
  copyFeedback: string;
  blockHint: string | null;
  onSave: () => void;
  onCopy: () => void;
  onFinalize: () => void;
  onMarkSent: () => void;
  onJumpToFollowups: (leadId?: string) => void;
}) {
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
          <Copy size={13} aria-hidden="true"/>
          复制正文
        </Btn>

        {mailtoUrl ? (
          <a
            href={mailtoUrl}
            className="btn quiet prospecting-sm-btn"
            aria-label="用本地邮箱打开（不改联系状态）"
            title="仅唤起本机邮件客户端填入草稿，不会更改联系状态"
          >
            <EnvelopeSimple size={13} aria-hidden="true"/>
            用本地邮箱打开
          </a>
        ) : (
          <Btn
            quiet
            className="prospecting-sm-btn"
            disabled
            title="请先填写有效收件邮箱后再唤起本地邮件客户端"
          >
            <EnvelopeSimple size={13} aria-hidden="true"/>
            用本地邮箱打开
          </Btn>
        )}

        <HelpTip
          label="手工发信说明"
          text="系统绝不自动外发邮件。复制正文或用本地邮箱打开均不会更改联系状态；请在外部邮箱手工发送完成后，再点击右侧「登记为已手工联系」。"
        />

        {copyFeedback && (
          <span className="prospecting-copy-status" role="status" aria-live="polite">
            {copyFeedback}
          </span>
        )}
      </div>

      <div className="prospecting-outreach-foot-primary">
        {blockHint && <span className="prospecting-muted-note">{blockHint}</span>}

        {draft.status !== 'manually_sent' && draft.status !== 'ready_for_manual_send' && (
          <Btn className="prospecting-sm-btn" disabled={!finalizeEnabled} onClick={onFinalize}>
            {finalizing ? '正在定稿…' : '通过门禁并定稿'}
          </Btn>
        )}

        {draft.status === 'manually_sent' ? (
          <Btn
            primary
            className="prospecting-sm-btn"
            onClick={() => onJumpToFollowups(draft.leadId)}
          >
            查看 +3/+7 跟进队列
            <ArrowRight size={13} aria-hidden="true"/>
          </Btn>
        ) : (
          <Btn
            primary
            className="prospecting-sm-btn"
            disabled={!markSentEnabled}
            onClick={onMarkSent}
          >
            <PaperPlaneTilt size={13} aria-hidden="true"/>
            {markingSent ? '正在登记…' : '登记为已手工联系'}
          </Btn>
        )}
      </div>
    </footer>
  );
}

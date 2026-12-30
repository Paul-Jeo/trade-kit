import {Link} from 'react-router-dom';
import {
  ArrowSquareOut,
  ChatCircleText,
  Check,
  Clock,
  NotePencil,
  PaperPlaneTilt,
  WarningCircle,
} from '@phosphor-icons/react';
import {threadChatUrl} from './RecentAutomation';
import {formatAutoSendCountdown} from './bots-layout';
import type {ReplyDraftView} from './needs-you-helpers';

export interface NeedsYouDraftEditState {
  text: string;
  zhReference: string;
  saving: boolean;
}

export interface NeedsYouReplyDraftCardProps {
  draft: ReplyDraftView;
  cardRef: (el: HTMLElement | null) => void;
  busy: boolean;
  editing: NeedsYouDraftEditState | null;
  errorMessage?: string;
  highlighted: boolean;
  proactive: boolean;
  desktopAvailable: boolean;
  nowMs: number;
  primaryBtnClass: string;
  onStartEdit: () => void;
  onChangeEditText: (text: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onSendNow: () => void;
  onMarkRead: () => void;
  onReject: () => void;
}

export function NeedsYouReplyDraftCard({
  draft,
  cardRef,
  busy,
  editing,
  errorMessage,
  highlighted,
  proactive,
  desktopAvailable,
  nowMs,
  primaryBtnClass,
  onStartEdit,
  onChangeEditText,
  onCancelEdit,
  onSaveEdit,
  onSendNow,
  onMarkRead,
  onReject,
}: NeedsYouReplyDraftCardProps) {
  const chatHref =
    draft.platform && draft.threadId
      ? threadChatUrl(
          draft.platform,
          draft.threadId,
          draft.sourceKind === 'reply_reminder' ? draft.reminderId : undefined,
        )
      : '/chat';
  const isSilentOutbox = draft.sourceKind === 'silent_outbox';
  const isUnconfirmed =
    draft.autoSendStatus === 'dispatched_unconfirmed' || draft.autoSendStatus === 'unknown';
  const isBlockedRisk = draft.autoSendStatus === 'blocked_risk';
  const countdownTarget = draft.scheduledSendAt ?? draft.dueAt;
  const countdownText =
    draft.autoSendEligible && countdownTarget
      ? formatAutoSendCountdown(countdownTarget, nowMs)
      : null;
  const canSendNow = Boolean(
    !proactive &&
    desktopAvailable &&
    draft.platform === 'whatsapp' &&
    draft.accountId &&
    draft.draftText.trim() &&
    !isUnconfirmed &&
    !editing,
  );

  return (
    <article
      ref={cardRef}
      className={`bots-item-card bots-ny-card is-reply${highlighted ? ' is-highlighted' : ''}`}
    >
      <div className="bots-item-top">
        <span className={`bots-item-badge${isSilentOutbox ? '' : ' is-warn'}`}>
          <ChatCircleText size={12} aria-hidden="true"/>
          <span>{proactive ? '主动跟进' : isSilentOutbox ? '沉默激活' : '超时未回'}</span>
        </span>
        {countdownText ? (
          <span className="bots-ny-countdown bot-tabular">
            <Clock size={11} aria-hidden="true"/>
            <span>{countdownText}</span>
          </span>
        ) : (
          <span className="bots-ny-meta bot-tabular">{proactive ? '待确认' : draft.overdueLabel}</span>
        )}
      </div>

      <strong className="bots-item-title">
        {draft.customerName}
        {draft.peerName && draft.peerName !== draft.customerName && (
          <span className="bots-ny-subname"> · {draft.peerName}</span>
        )}
      </strong>

      {isUnconfirmed && (
        <div className="bots-ny-status-banner is-warn" role="alert">
          <WarningCircle size={13} aria-hidden="true"/>
          <span>
            已派发按键但未确认发出，请前往聊天核对（已停止自动重试）
            {draft.autoSendReason ? `：${draft.autoSendReason}` : ''}
          </span>
        </div>
      )}

      {!isUnconfirmed && isBlockedRisk && (
        <div className="bots-ny-status-banner is-warn" role="status">
          <WarningCircle size={13} aria-hidden="true"/>
          <span>
            触发价格或收款等商业敏感词，已转人工确认（不会自动发送）
            {draft.autoSendReason ? `：${draft.autoSendReason}` : ''}
          </span>
        </div>
      )}

      {editing ? (
        <div className="bots-ny-draft-edit-wrap">
          <textarea
            className="bots-ny-draft-editor"
            rows={3}
            value={editing.text}
            disabled={editing.saving}
            aria-label="编辑回复草稿正文"
            onChange={e => onChangeEditText(e.target.value)}
          />
          {editing.zhReference && (
            <p className="bots-ny-draft-zh">中文对照：{editing.zhReference}</p>
          )}
          <div className="bots-item-actions">
            <button
              type="button"
              className="btn primary"
              disabled={editing.saving}
              onClick={onSaveEdit}
            >
              <Check size={12} aria-hidden="true"/>
              <span>{editing.saving ? '保存中…' : '保存草稿'}</span>
            </button>
            <button
              type="button"
              className="btn quiet"
              disabled={editing.saving}
              onClick={onCancelEdit}
            >
              取消
            </button>
          </div>
        </div>
      ) : (
        draft.draftText && (
          <div className="bots-ny-draft-box">
            <p className="bots-ny-draft-foreign">{draft.draftText}</p>
            {draft.zhReference && (
              <p className="bots-ny-draft-zh">中文对照：{draft.zhReference}</p>
            )}
          </div>
        )
      )}

      {draft.riskLabels.length > 0 && (
        <div className="bots-ny-risks">
          {draft.riskLabels.map(label => (
            <span key={label} className="bots-ny-risk-pill">
              <WarningCircle size={11} aria-hidden="true"/>
              <span>{label}</span>
            </span>
          ))}
        </div>
      )}

      {errorMessage && (
        <p className="bots-ny-card-err" role="alert">
          <WarningCircle size={12} aria-hidden="true"/>
          <span>{errorMessage}</span>
        </p>
      )}

      {!editing && (
        <div className="bots-item-actions">
          {canSendNow && (
            <button
              type="button"
              className={primaryBtnClass}
              disabled={busy}
              onClick={onSendNow}
            >
              <PaperPlaneTilt size={12} aria-hidden="true"/>
              <span>{busy ? '发送中…' : '立即发送'}</span>
            </button>
          )}
          {!proactive && (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={onStartEdit}
            >
              <NotePencil size={12} aria-hidden="true"/>
              <span>编辑草稿</span>
            </button>
          )}
          <Link
            className={canSendNow ? 'btn quiet' : primaryBtnClass}
            to={chatHref}
            onClick={onMarkRead}
          >
            <span>打开聊天</span>
            <ArrowSquareOut size={12} aria-hidden="true"/>
          </Link>
          <button
            type="button"
            className="btn quiet"
            disabled={busy}
            onClick={onReject}
          >
            {busy ? '处理中…' : draft.autoSendEligible ? '取消自动发' : '忽略'}
          </button>
        </div>
      )}
    </article>
  );
}

import {Link} from 'react-router-dom';
import {
  ArrowSquareOut,
  CaretDown,
  CaretUp,
  Check,
  FileText,
} from '@phosphor-icons/react';
import {CRM_STAGE_LABELS} from '../crm-domain';
import type {
  BotInboxItem,
  BotOrderPrefillProposal,
  BotReviewItem,
  BotSilentFollowupHint,
} from '../bot-types';
import {customerDetailUrl, threadChatUrl} from './RecentAutomation';
import {extractProfileHintEntries} from './bots-layout';

export interface NeedsYouSilentHintsBarProps {
  silentHints: readonly BotSilentFollowupHint[];
  expanded: boolean;
  browserAutomationEnabled: boolean;
  generatingSilentDrafts: boolean;
  onToggleExpanded: () => void;
  onGenerateSilentDrafts?: () => Promise<void> | void;
}

export function NeedsYouSilentHintsBar({
  silentHints,
  expanded,
  browserAutomationEnabled,
  generatingSilentDrafts,
  onToggleExpanded,
  onGenerateSilentDrafts,
}: NeedsYouSilentHintsBarProps) {
  return (
    <div className="bots-ny-silent-wrap">
      <div className="bots-ny-silent-bar">
        <button
          type="button"
          className="bots-ny-silent-toggle"
          aria-expanded={expanded}
          onClick={onToggleExpanded}
        >
          <span>
            沉默客户 <span className="bot-tabular">{silentHints.length}</span> 位待激活
          </span>
          {expanded ? <CaretUp size={12} aria-hidden="true"/> : <CaretDown size={12} aria-hidden="true"/>}
        </button>
        {browserAutomationEnabled && onGenerateSilentDrafts && (
          <button
            type="button"
            className="btn bots-ny-silent-btn"
            disabled={generatingSilentDrafts}
            onClick={() => void onGenerateSilentDrafts()}
          >
            {generatingSilentDrafts ? '生成中…' : '批量生草稿'}
          </button>
        )}
      </div>
      {expanded && (
        <ul className="bots-ny-silent-list">
          {silentHints.map(hint => (
            <li key={hint.id} className="bots-ny-silent-item">
              <span className="bots-ny-silent-copy">
                <strong>{hint.customerName}</strong>
                {hint.reason && <span className="bots-ny-silent-reason"> · {hint.reason}</span>}
              </span>
              {hint.platform && hint.threadId ? (
                <Link className="bots-item-link" to={threadChatUrl(hint.platform, hint.threadId)}>
                  去聊
                </Link>
              ) : (
                <Link className="bots-item-link" to={customerDetailUrl(hint.customerId)}>
                  查看
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface NeedsYouPrefillCardProps {
  proposal: BotOrderPrefillProposal;
  cardRef: (el: HTMLElement | null) => void;
  highlighted: boolean;
}

export function NeedsYouPrefillCard({
  proposal,
  cardRef,
  highlighted,
}: NeedsYouPrefillCardProps) {
  return (
    <article
      ref={cardRef}
      className={`bots-item-card${highlighted ? ' is-highlighted' : ''}`}
    >
      <div className="bots-item-top">
        <span className="bots-item-badge">
          <FileText size={12} aria-hidden="true"/>
          <span>报价预填</span>
        </span>
        <Link
          className="bots-item-link"
          to={`/bots/prefill/${encodeURIComponent(proposal.runId)}`}
        >
          <span>去核对</span>
          <ArrowSquareOut size={12} aria-hidden="true"/>
        </Link>
      </div>
      <strong className="bots-item-title">{proposal.customerName || proposal.peerName}</strong>
      <p className="bots-item-desc">
        {proposal.payload?.items?.length
          ? `提取到 ${proposal.payload.items.length} 行产品，确认后新建报价单`
          : '点击查看预填详情'}
      </p>
    </article>
  );
}

export interface NeedsYouExtraPrefillCardProps {
  item: BotInboxItem;
  cardRef: (el: HTMLElement | null) => void;
  highlighted: boolean;
}

export function NeedsYouExtraPrefillCard({
  item,
  cardRef,
  highlighted,
}: NeedsYouExtraPrefillCardProps) {
  return (
    <article
      ref={cardRef}
      className={`bots-item-card${highlighted ? ' is-highlighted' : ''}`}
    >
      <div className="bots-item-top">
        <span className="bots-item-badge">
          <FileText size={12} aria-hidden="true"/>
          <span>报价预填</span>
        </span>
        <Link
          className="bots-item-link"
          to={`/bots/prefill/${encodeURIComponent(item.sourceId)}`}
        >
          <span>去核对</span>
          <ArrowSquareOut size={12} aria-hidden="true"/>
        </Link>
      </div>
      <strong className="bots-item-title">{item.title}</strong>
      {item.summary && <p className="bots-item-desc">{item.summary}</p>}
    </article>
  );
}

export interface NeedsYouCrmReviewCardProps {
  item: BotReviewItem;
  cardRef: (el: HTMLElement | null) => void;
  highlighted: boolean;
  decidingCrm: boolean;
  primaryBtnClass: string;
  onAccept: () => void;
  onReject: () => void;
}

export function NeedsYouCrmReviewCard({
  item,
  cardRef,
  highlighted,
  decidingCrm,
  primaryBtnClass,
  onAccept,
  onReject,
}: NeedsYouCrmReviewCardProps) {
  const hints = extractProfileHintEntries(item.profileHints);
  const tag = item.tagSuggestion;
  return (
    <article
      ref={cardRef}
      className={`bots-item-card${highlighted ? ' is-highlighted' : ''}`}
    >
      <div className="bots-item-top">
        <span className="bots-item-badge">
          <span>
            {item.kind === 'tag_suggestion'
              ? '客户标签'
              : item.kind === 'stage_hint'
                ? '商机阶段'
                : item.kind === 'followup_draft'
                  ? '跟进草稿'
                  : '客户画像'}
          </span>
        </span>
        <Link className="bots-item-link" to={customerDetailUrl(item.customerId)}>
          <span>查看客户</span>
        </Link>
      </div>
      <strong className="bots-item-title">{item.customerName || item.peerName}</strong>
      {tag ? (
        <p className="bots-item-desc">
          建议打标「{tag.payload.tagLabel}」：{tag.payload.reason}
        </p>
      ) : item.stageHint ? (
        <p className="bots-item-desc">
          建议推进至：{CRM_STAGE_LABELS[item.stageHint] ?? item.stageHint}
        </p>
      ) : item.followupDraft ? (
        <p className="bots-item-desc">{item.followupDraft.summary}</p>
      ) : (
        <p className="bots-item-desc">
          {hints.map(h => `${h.label}：${h.value}`).join(' · ') || '有可补充的客户信息'}
        </p>
      )}
      <div className="bots-item-actions">
        <button
          type="button"
          className={primaryBtnClass}
          disabled={decidingCrm}
          onClick={onAccept}
        >
          <Check size={12} aria-hidden="true"/>
          <span>采纳</span>
        </button>
        <button
          type="button"
          className="btn quiet"
          disabled={decidingCrm}
          onClick={onReject}
        >
          忽略
        </button>
      </div>
    </article>
  );
}

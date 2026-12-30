import {
  Check,
  Play,
  Quotes,
  Sparkle,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import type {BotOrchestrationPlan} from '../bot-types';
import {formatRelativeBotTime} from './bots-layout';
import type {DecisionView} from './needs-you-helpers';

export interface NeedsYouDecisionCardProps {
  decision: DecisionView;
  cardRef: (el: HTMLElement | null) => void;
  busy: boolean;
  errorMessage?: string;
  highlighted: boolean;
  nowMs: number;
  primaryBtnClass: string;
  onRefresh: () => void;
  onApprove: () => void;
  onReject: () => void;
}

export function NeedsYouDecisionCard({
  decision: dec,
  cardRef,
  busy,
  errorMessage,
  highlighted,
  nowMs,
  primaryBtnClass,
  onRefresh,
  onApprove,
  onReject,
}: NeedsYouDecisionCardProps) {
  return (
    <article
      ref={cardRef}
      className={`bots-item-card bots-ny-card is-decision${highlighted ? ' is-highlighted' : ''}`}
    >
      <div className="bots-item-top">
        <span className={`bots-item-badge${dec.severity === 'high' ? ' is-danger' : dec.severity === 'warn' ? ' is-warn' : ''}`}>
          <Sparkle size={12} aria-hidden="true"/>
          <span>{dec.kindLabel}</span>
        </span>
        <span className="bots-ny-meta bot-tabular">
          {formatRelativeBotTime(dec.occurredAt, nowMs)}
        </span>
      </div>

      <strong className="bots-item-title">{dec.title}</strong>
      {dec.reason && dec.reason !== dec.title && (
        <p className="bots-item-desc">{dec.reason}</p>
      )}

      {dec.lines.length > 0 && (
        <ul className="bots-ny-change-list">
          {dec.lines.map((line, idx) => (
            <li key={`${line.label}-${idx}`}>
              <span className="bots-ny-change-tag">{line.label}</span>
              <span>{line.detail}</span>
            </li>
          ))}
        </ul>
      )}

      {dec.kind === 'memory_tidy' && dec.proposedMemory !== undefined && (
        <details className="bots-conflict-details">
          <summary>核对拟写入记忆差异与全文（{dec.proposedMemory.length} 字）</summary>
          {dec.memoryDiff && dec.memoryDiff.some(d => d.type !== 'same') && (
            <div className="bots-diff-view">
              {dec.memoryDiff
                .filter(d => d.type !== 'same')
                .slice(0, 60)
                .map((line, i) => (
                  <div key={i} className={`bots-diff-line is-${line.type}`}>
                    {line.type === 'add' ? '+ ' : '- '}
                    {line.text}
                  </div>
                ))}
            </div>
          )}
          <pre className="bots-conflict-pre">{dec.proposedMemory}</pre>
        </details>
      )}

      {!dec.detailsLoaded && (
        <p className="bots-ny-card-err" role="alert">
          <WarningCircle size={12} aria-hidden="true"/>
          <span>未能加载完整变更详情，请先重新加载核对后再批准。</span>
        </p>
      )}

      {dec.evidenceQuotes.length > 0 && (
        <div className="bots-ny-evidence">
          {dec.evidenceQuotes.map((q, idx) => (
            <p key={idx} className="bots-ny-quote">
              <Quotes size={11} aria-hidden="true"/>
              <span>{q}</span>
            </p>
          ))}
        </div>
      )}

      {errorMessage && (
        <p className="bots-ny-card-err" role="alert">
          <WarningCircle size={12} aria-hidden="true"/>
          <span>{errorMessage}</span>
        </p>
      )}

      <div className="bots-item-actions">
        {!dec.detailsLoaded ? (
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={onRefresh}
          >
            重新加载详情
          </button>
        ) : (
          <button
            type="button"
            className={primaryBtnClass}
            disabled={busy}
            onClick={onApprove}
          >
            <Check size={12} aria-hidden="true"/>
            <span>
              {busy
                ? '执行中…'
                : dec.planId
                  ? '核准计划'
                  : dec.kind === 'decision_propose'
                    ? '已知悉确认'
                    : '批准执行'}
            </span>
          </button>
        )}
        <button
          type="button"
          className="btn quiet"
          disabled={busy}
          onClick={onReject}
        >
          <X size={12} aria-hidden="true"/>
          <span>{dec.planId ? '驳回' : '忽略'}</span>
        </button>
      </div>
    </article>
  );
}

export interface NeedsYouApprovedPlanCardProps {
  plan: BotOrchestrationPlan;
  busy: boolean;
  errorMessage?: string;
  primaryBtnClass: string;
  onExecute: () => void;
}

export function NeedsYouApprovedPlanCard({
  plan,
  busy,
  errorMessage,
  primaryBtnClass,
  onExecute,
}: NeedsYouApprovedPlanCardProps) {
  return (
    <article className="bots-item-card bots-ny-card is-decision">
      <div className="bots-item-top">
        <span className="bots-item-badge">
          <Play size={12} aria-hidden="true"/>
          <span>计划已核准</span>
        </span>
        <span className="bots-ny-meta bot-tabular">共 {plan.steps.length} 步</span>
      </div>
      <strong className="bots-item-title">{plan.goal}</strong>
      {errorMessage && (
        <p className="bots-ny-card-err" role="alert">
          <WarningCircle size={12} aria-hidden="true"/>
          <span>{errorMessage}</span>
        </p>
      )}
      <div className="bots-item-actions">
        <button type="button" className={primaryBtnClass} disabled={busy} onClick={onExecute}>
          <Play size={12} aria-hidden="true"/>
          <span>{busy ? '执行中…' : '立即执行'}</span>
        </button>
      </div>
    </article>
  );
}

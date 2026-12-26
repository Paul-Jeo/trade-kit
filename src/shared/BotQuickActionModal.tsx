import {useEffect, useMemo, useState} from 'react';
import {Check, LockSimple, WarningCircle} from '@phosphor-icons/react';
import type {BotDiffPreview, BotQuickActionRequest} from '../bot-types';
import type {VelaCoreToolReceipt} from '../bot-tools';
import {
  BOT_MODULE_LABELS,
  describeFieldLabel,
  formatDiffActionBadge,
} from './bot-orchestration-state';
import {
  classifyQuickActionError,
  evaluateDiffPreview,
  isDiffPreviewExpired,
} from './bot-quick-action-state';
import {applyBotQuickAction, previewBotQuickAction} from './bots-client';
import {Btn, Modal} from './ui';

export interface BotQuickActionModalProps {
  objectLabel: string;
  initialPreview: BotDiffPreview;
  rePreviewRequest?: BotQuickActionRequest | null;
  onClose: () => void;
  onApplied?: (receipt: VelaCoreToolReceipt) => void | Promise<void>;
}

export function BotQuickActionModal({
  objectLabel,
  initialPreview,
  rePreviewRequest,
  onClose,
  onApplied,
}: BotQuickActionModalProps) {
  const [preview, setPreview] = useState(initialPreview);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [previewing, setPreviewing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [conflictNeedsRePreview, setConflictNeedsRePreview] = useState(false);

  useEffect(() => {
    if (!preview.expiresAt || typeof window === 'undefined') return;
    const expiresMs = Date.parse(preview.expiresAt);
    if (!Number.isFinite(expiresMs)) return;
    const delay = expiresMs - Date.now();
    if (delay <= 0) {
      setNowMs(Date.now());
      return;
    }
    if (delay > 24 * 60 * 60 * 1000) return;
    const timer = window.setTimeout(() => setNowMs(Date.now()), delay + 50);
    return () => window.clearTimeout(timer);
  }, [preview.expiresAt]);

  const evaluation = useMemo(() => evaluateDiffPreview(preview, nowMs), [preview, nowMs]);
  const needsRePreview = conflictNeedsRePreview || evaluation.isExpired;
  const alertMessage = errorMsg || (evaluation.isExpired ? evaluation.disabledReason : '');

  async function runPreview(req: BotQuickActionRequest) {
    setPreviewing(true);
    setErrorMsg('');
    try {
      const next = await previewBotQuickAction(req);
      setPreview(next);
      setNowMs(Date.now());
      setConflictNeedsRePreview(false);
    } catch (err) {
      const view = classifyQuickActionError(err);
      setErrorMsg(view.message);
    } finally {
      setPreviewing(false);
    }
  }

  async function handleConfirmApply() {
    if (!evaluation.canConfirm || applying || needsRePreview) return;
    if (isDiffPreviewExpired(preview)) {
      setNowMs(Date.now());
      return;
    }
    setApplying(true);
    setErrorMsg('');
    try {
      const receipt = await applyBotQuickAction(preview.previewId, true);
      await onApplied?.(receipt);
      onClose();
    } catch (err) {
      const view = classifyQuickActionError(err);
      setErrorMsg(view.message);
      setConflictNeedsRePreview(view.needsRePreview);
    } finally {
      setApplying(false);
    }
  }

  const moduleLabel = BOT_MODULE_LABELS[preview.targetModule];

  return (
    <Modal
      wide
      title={`核对差异 · ${moduleLabel}`}
      subtitle={`目标对象：${objectLabel}（写入前先核对字段差异，人工维护字段默认只读保护）`}
      closeDisabled={applying || previewing}
      onClose={onClose}
    >
      <div className="bot-qa-modal-body">
        {alertMessage && (
          <div className={`bot-orch-alert ${needsRePreview ? 'is-warn' : 'is-danger'}`} role="alert">
            <WarningCircle size={15} aria-hidden="true"/>
            <span>{alertMessage}</span>
            {needsRePreview && rePreviewRequest && (
              <Btn
                quiet
                disabled={previewing || applying}
                onClick={() => void runPreview(rePreviewRequest)}
              >
                {previewing ? '重新预览中…' : '重新生成预览'}
              </Btn>
            )}
          </div>
        )}

        <section className="bot-qa-diff-section" aria-label="写库前字段差异预览">
          <div className="bot-qa-diff-head">
            <strong>写库前差异预览</strong>
            <span className="bot-orch-meta bot-tabular">
              共 {evaluation.totalCount} 项改动
              {evaluation.protectedCount > 0 ? ` · ${evaluation.protectedCount} 项人工保护` : ''}
            </span>
          </div>

          {evaluation.hasEmptyDiff ? (
            <div className="bot-qa-empty-diff" role="status">
              {evaluation.disabledReason}
            </div>
          ) : (
            <ul className="bot-qa-diff-list">
              {preview.diff.map(item => {
                const badge = formatDiffActionBadge(item);
                const isProtected = item.protectedByManual || item.action === 'conflict';
                return (
                  <li
                    key={item.field}
                    className={`bot-qa-diff-row${isProtected ? ' is-protected' : ''}`}
                    data-diff-field={item.field}
                    data-protected={isProtected ? 'true' : 'false'}
                  >
                    <div className="bot-qa-diff-row-top">
                      <strong>{describeFieldLabel(item.field)}</strong>
                      <div className="bot-qa-diff-badges">
                        <span className={`bot-orch-pill is-${badge.tone}`}>{badge.label}</span>
                        {isProtected && (
                          <span className="bot-qa-readonly-tag">
                            <LockSimple size={11} aria-hidden="true"/>
                            <span>只读不可覆盖</span>
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="bot-qa-diff-values">
                      <div className="bot-qa-diff-col">
                        <span className="bot-qa-diff-col-label">当前值</span>
                        <span className="bot-qa-diff-val is-before">{item.before ?? '（空）'}</span>
                      </div>
                      <div className="bot-qa-diff-col">
                        <span className="bot-qa-diff-col-label">拟写入</span>
                        <span className="bot-qa-diff-val is-after">{item.after}</span>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {!evaluation.canConfirm && !evaluation.hasEmptyDiff && !evaluation.isExpired && (
            <p className="bot-orch-inline-err" role="status">
              <LockSimple size={13} aria-hidden="true"/>
              <span>{evaluation.disabledReason}</span>
            </p>
          )}
        </section>
      </div>

      <div className="modal-actions">
        <Btn quiet disabled={applying || previewing} onClick={onClose}>
          取消
        </Btn>
        <Btn
          primary
          disabled={!evaluation.canConfirm || applying || previewing || needsRePreview}
          title={!evaluation.canConfirm ? evaluation.disabledReason : undefined}
          onClick={() => void handleConfirmApply()}
        >
          <Check size={14} aria-hidden="true"/>
          <span>{applying ? '写入中…' : '确认写入'}</span>
        </Btn>
      </div>
    </Modal>
  );
}

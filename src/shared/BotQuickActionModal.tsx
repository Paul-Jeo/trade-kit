import {useEffect, useMemo, useState} from 'react';
import {ArrowsClockwise, Check, LockSimple, WarningCircle} from '@phosphor-icons/react';
import type {BotDiffPreview, BotProfile, BotQuickActionRequest, BotQuickModule} from '../bot-types';
import type {VelaCoreToolReceipt} from '../bot-tools';
import {
  BOT_MODULE_LABELS,
  describeFieldLabel,
  formatDiffActionBadge,
} from './bot-orchestration-state';
import {
  buildQuickActionChangesPayload,
  classifyQuickActionError,
  evaluateDiffPreview,
  getQuickActionFieldSpecs,
  isDiffPreviewExpired,
  pickQuickActionEligibleBots,
} from './bot-quick-action-state';
import {applyBotQuickAction, previewBotQuickAction} from './bots-client';
import {useGlobalBot} from './GlobalBotContext';
import {Btn, Modal} from './ui';

export interface BotQuickActionModalProps {
  targetModule: BotQuickModule;
  objectId: string;
  objectLabel: string;
  companyId?: string;
  currentValues?: Readonly<Record<string, string>>;
  customerOptions?: readonly {id: string; name: string}[];
  initialPreview?: BotDiffPreview | null;
  rePreviewRequest?: BotQuickActionRequest | null;
  botsOverride?: readonly BotProfile[];
  onClose: () => void;
  onApplied?: (receipt: VelaCoreToolReceipt) => void | Promise<void>;
}

export function BotQuickActionModal({
  targetModule,
  objectId,
  objectLabel,
  companyId,
  currentValues,
  customerOptions,
  initialPreview = null,
  rePreviewRequest = null,
  botsOverride,
  onClose,
  onApplied,
}: BotQuickActionModalProps) {
  const globalBot = useGlobalBot();
  const bots = botsOverride ?? globalBot.bots;
  const fieldSpecs = useMemo(() => getQuickActionFieldSpecs(targetModule), [targetModule]);
  const eligibleBots = useMemo(() => pickQuickActionEligibleBots(bots, targetModule), [bots, targetModule]);

  const [managerBotId, setManagerBotId] = useState(
    rePreviewRequest?.managerBotId ?? eligibleBots[0]?.id ?? '',
  );
  const [specialistBotId, setSpecialistBotId] = useState(
    rePreviewRequest?.specialistBotId ?? eligibleBots[1]?.id ?? '',
  );
  const [draftValues, setDraftValues] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const spec of fieldSpecs) {
      init[spec.field] = rePreviewRequest?.changes[spec.field] ?? '';
    }
    return init;
  });
  const [preview, setPreview] = useState<BotDiffPreview | null>(initialPreview);
  const [lastRequest, setLastRequest] = useState<BotQuickActionRequest | null>(rePreviewRequest);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [previewing, setPreviewing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [conflictNeedsRePreview, setConflictNeedsRePreview] = useState(false);
  const isConfirmOnlyMode = Boolean(initialPreview);

  useEffect(() => {
    if (botsOverride) return;
    if (!globalBot.workspaceLoaded && !globalBot.workspaceLoading) {
      void globalBot.ensureWorkspaceLoaded();
    }
  }, [botsOverride, globalBot]);

  useEffect(() => {
    if (isConfirmOnlyMode || eligibleBots.length === 0) return;
    setManagerBotId(prev => (prev && eligibleBots.some(b => b.id === prev) ? prev : eligibleBots[0].id));
  }, [eligibleBots, isConfirmOnlyMode]);

  useEffect(() => {
    if (isConfirmOnlyMode || eligibleBots.length < 2) return;
    setSpecialistBotId(prev => {
      if (prev && prev !== managerBotId && eligibleBots.some(b => b.id === prev)) return prev;
      return eligibleBots.find(b => b.id !== managerBotId)?.id ?? '';
    });
  }, [eligibleBots, isConfirmOnlyMode, managerBotId]);

  useEffect(() => {
    if (!preview?.expiresAt || typeof window === 'undefined') return;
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
  }, [preview?.expiresAt]);

  const evaluation = useMemo(() => evaluateDiffPreview(preview, nowMs), [preview, nowMs]);
  const changesPayload = useMemo(
    () => buildQuickActionChangesPayload(targetModule, draftValues),
    [targetModule, draftValues],
  );
  const canGeneratePreview = Boolean(
    !previewing &&
    !applying &&
    managerBotId &&
    specialistBotId &&
    managerBotId !== specialistBotId &&
    Object.keys(changesPayload).length > 0 &&
    (targetModule !== 'kb' || Boolean(companyId)),
  );
  const needsRePreview = conflictNeedsRePreview || evaluation.isExpired;
  const alertMessage = errorMsg || (evaluation.isExpired ? evaluation.disabledReason : '');
  const canRePreview = Boolean(lastRequest || canGeneratePreview);

  async function runPreview(explicitReq?: BotQuickActionRequest) {
    const req: BotQuickActionRequest = explicitReq ?? {
      managerBotId,
      specialistBotId,
      targetModule,
      objectId,
      ...(targetModule === 'kb' && companyId ? {companyId} : {}),
      changes: changesPayload,
    };
    setPreviewing(true);
    setErrorMsg('');
    try {
      const next = await previewBotQuickAction(req);
      setLastRequest(req);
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
    if (!preview || !evaluation.canConfirm || applying || needsRePreview) return;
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

  const moduleLabel = BOT_MODULE_LABELS[targetModule];

  return (
    <Modal
      wide
      title={`快捷更新 · ${moduleLabel}`}
      subtitle={`目标对象：${objectLabel}（写入前先核对字段差异，人工维护字段默认只读保护）`}
      closeDisabled={applying || previewing}
      onClose={onClose}
    >
      <div className="bot-qa-modal-body">
        {!isConfirmOnlyMode && (
          <div className="bot-qa-form-section">
            {eligibleBots.length < 2 ? (
              <div className="bot-orch-alert is-warn" role="status">
                <WarningCircle size={15} aria-hidden="true"/>
                <span>
                  快捷更新需要至少 2 个未暂停且可用「{moduleLabel}」能力的 Bot（分别担任总管与专职执行）。请先在 Bots 页新建或启用 Bot。
                </span>
              </div>
            ) : (
              <div className="bot-qa-bots-grid">
                <label className="form-field">
                  <span>总管 Bot</span>
                  <select
                    value={managerBotId}
                    disabled={previewing || applying}
                    onChange={e => {
                      setManagerBotId(e.target.value);
                      setPreview(null);
                      setConflictNeedsRePreview(false);
                    }}
                  >
                    {eligibleBots.map(bot => (
                      <option key={bot.id} value={bot.id}>{bot.name}</option>
                    ))}
                  </select>
                </label>
                <label className="form-field">
                  <span>专职执行 Bot</span>
                  <select
                    value={specialistBotId}
                    disabled={previewing || applying}
                    onChange={e => {
                      setSpecialistBotId(e.target.value);
                      setPreview(null);
                      setConflictNeedsRePreview(false);
                    }}
                  >
                    {eligibleBots
                      .filter(bot => bot.id !== managerBotId)
                      .map(bot => (
                        <option key={bot.id} value={bot.id}>{bot.name}</option>
                      ))}
                  </select>
                </label>
              </div>
            )}

            <div className="bot-qa-fields-grid">
              {fieldSpecs.map(spec => {
                const currentVal = currentValues?.[spec.field] ?? '';
                const draftVal = draftValues[spec.field] ?? '';
                if (spec.field === 'customerId' && customerOptions && customerOptions.length > 0) {
                  return (
                    <label key={spec.field} className="form-field">
                      <span>{spec.label}</span>
                      <select
                        value={draftVal}
                        disabled={previewing || applying}
                        onChange={e => {
                          setDraftValues(prev => ({...prev, [spec.field]: e.target.value}));
                          setPreview(null);
                          setConflictNeedsRePreview(false);
                        }}
                      >
                        <option value="">不修改</option>
                        {customerOptions.map(c => (
                          <option key={c.id} value={c.id}>{c.name}</option>
                        ))}
                      </select>
                      {currentVal && <small>当前：{currentVal}</small>}
                    </label>
                  );
                }
                return (
                  <label key={spec.field} className="form-field">
                    <span>{spec.label}</span>
                    {spec.multiline ? (
                      <textarea
                        rows={2}
                        maxLength={spec.maxLength}
                        value={draftVal}
                        disabled={previewing || applying}
                        placeholder={spec.placeholder}
                        onChange={e => {
                          setDraftValues(prev => ({...prev, [spec.field]: e.target.value}));
                          setPreview(null);
                          setConflictNeedsRePreview(false);
                        }}
                      />
                    ) : (
                      <input
                        type="text"
                        maxLength={spec.maxLength}
                        value={draftVal}
                        disabled={previewing || applying}
                        placeholder={spec.placeholder}
                        onChange={e => {
                          setDraftValues(prev => ({...prev, [spec.field]: e.target.value}));
                          setPreview(null);
                          setConflictNeedsRePreview(false);
                        }}
                      />
                    )}
                    {currentVal && <small>当前：{currentVal}</small>}
                  </label>
                );
              })}
            </div>

            <div className="bot-qa-preview-trigger">
              <Btn disabled={!canGeneratePreview} onClick={() => void runPreview()}>
                <ArrowsClockwise size={14} aria-hidden="true"/>
                <span>{previewing ? '正在生成预览…' : preview ? '重新生成预览' : '生成差异预览'}</span>
              </Btn>
            </div>
          </div>
        )}

        {alertMessage && (
          <div className={`bot-orch-alert ${needsRePreview ? 'is-warn' : 'is-danger'}`} role="alert">
            <WarningCircle size={15} aria-hidden="true"/>
            <span>{alertMessage}</span>
            {needsRePreview && canRePreview && (
              <Btn
                quiet
                disabled={previewing || applying}
                onClick={() => void runPreview(lastRequest ?? undefined)}
              >
                {previewing ? '重新预览中…' : '重新生成预览'}
              </Btn>
            )}
          </div>
        )}

        {preview && (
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
        )}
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

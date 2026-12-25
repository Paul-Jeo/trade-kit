import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {ArrowsClockwise, LockSimple, Warning} from '@phosphor-icons/react';
import type {
  ConvertCrmInput,
  LeadDossier,
  ProspectConversion,
} from '../prospect-types';
import {workspaceMutationBus} from '../shared/mutation-events';
import {isProspectingConflictError, prospectingClient} from '../shared/prospecting-client';
import {Btn, Modal} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  CRM_FIELD_LABELS,
  applyConvertConflict,
  applyDecisionSelection,
  applyPreviewResult,
  canConfirmCrmConversion,
  convertConfirmBlockReason,
  createInitialConvertModalState,
  groupCrmDiffFields,
  type ConvertCrmModalState,
} from './dossier-state';

function formatFieldPreview(value: string): string {
  const trimmed = value.trim();
  return trimmed || '（空）';
}

export function ConvertCrmModal({
  lead,
  onClose,
  onConverted,
  onRequireDossierRefresh,
}: {
  lead: LeadDossier;
  onClose: () => void;
  onConverted: (receipt: ProspectConversion) => Promise<void> | void;
  onRequireDossierRefresh?: () => void;
}) {
  const [modalState, setModalState] = useState<ConvertCrmModalState>(() =>
    createInitialConvertModalState(),
  );
  const [loadingPreview, setLoadingPreview] = useState(true);
  const [previewError, setPreviewError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const mountedRef = useRef(true);
  const previewAbortRef = useRef<AbortController | null>(null);
  const onRequireRefreshRef = useRef(onRequireDossierRefresh);
  onRequireRefreshRef.current = onRequireDossierRefresh;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      previewAbortRef.current?.abort();
    };
  }, []);

  const loadPreview = useCallback(
    async (targetCustomerId?: string | null) => {
      previewAbortRef.current?.abort();
      const controller = new AbortController();
      previewAbortRef.current = controller;
      setLoadingPreview(true);
      setPreviewError('');
      setSubmitError('');

      try {
        const input = targetCustomerId ? {targetCustomerId} : {};
        const diff = await prospectingClient.previewCrmDiff(lead.id, input, controller.signal);
        if (!mountedRef.current || controller.signal.aborted) return;
        setModalState(prev => applyPreviewResult(prev, diff));
      } catch (err) {
        if (!mountedRef.current || controller.signal.aborted) return;
        const msg = readableError(
          err instanceof Error ? err.message : '',
          '读取 CRM 差异预览失败，请重试',
        );
        setPreviewError(msg);
        if (isProspectingConflictError(err)) {
          onRequireRefreshRef.current?.();
        }
      } finally {
        if (mountedRef.current && !controller.signal.aborted) {
          setLoadingPreview(false);
        }
      }
    },
    [lead.id],
  );

  useEffect(() => {
    void loadPreview(null);
  }, [loadPreview]);

  const diff = modalState.diff;
  const grouped = useMemo(
    () => (diff ? groupCrmDiffFields(diff.fields) : {groups: [], unchanged: []}),
    [diff],
  );

  const confirmEnabled = canConfirmCrmConversion({
    state: modalState,
    loading: loadingPreview,
    submitting,
  });
  const blockReason = convertConfirmBlockReason(modalState);

  async function handleConfirm() {
    if (!diff || !confirmEnabled) return;
    setSubmitting(true);
    setSubmitError('');

    const payload: ConvertCrmInput = {
      opId: modalState.opId,
      crmVersionToken: diff.crmVersionToken,
      decisions: modalState.decisions,
      ...(diff.targetCustomerId ? {targetCustomerId: diff.targetCustomerId} : {}),
    };

    try {
      const receipt = await prospectingClient.convertToCrm(lead.id, payload);
      if (!mountedRef.current) return;
      workspaceMutationBus.emit({
        opId: receipt.opId,
        mutatedScopes: ['workspace', 'crm'],
        workspaceRevision: receipt.workspaceRevision,
        ids: [receipt.crmCustomerId],
        tool: 'prospecting.convert_crm',
        at: receipt.convertedAt,
      });
      await onConverted(receipt);
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = readableError(
        err instanceof Error ? err.message : '',
        '写入 CRM 失败，请重试',
      );
      if (isProspectingConflictError(err)) {
        setModalState(prev => applyConvertConflict(prev, msg));
      } else {
        setSubmitError(msg);
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  }

  return (
    <Modal
      title="转入 CRM · 差异预览与确认"
      subtitle={`潜客：${lead.companyName}（确认前不会写入 CRM 客户主档）`}
      onClose={onClose}
      closeDisabled={submitting}
      wide
      className="prospecting-crm-modal"
    >
      <div className="prospecting-crm-modal-body">
        {loadingPreview && !diff ? (
          <div className="prospecting-state-box" role="status">
            正在比对 CRM 现有客户并生成差异预览…
          </div>
        ) : previewError && !diff ? (
          <div className="prospecting-crm-alert is-danger" role="alert">
            <span>{previewError}</span>
            <Btn quiet className="prospecting-sm-btn" onClick={() => void loadPreview(modalState.selectedTargetId)}>
              重新预览
            </Btn>
          </div>
        ) : diff ? (
          <>
            <div className="prospecting-crm-mode-bar">
              <div className="prospecting-crm-mode-lead">
                <span className={`prospecting-chip ${diff.mode === 'create_new' ? 'is-ok' : 'is-info'}`}>
                  {diff.mode === 'create_new' ? '新增客户' : '关联已有客户'}
                </span>
                <span className="prospecting-muted-note">
                  {diff.requiresTargetSelection
                    ? '命中多位 CRM 已有客户，请先指定关联目标后再确认差异。'
                    : diff.mode === 'create_new'
                      ? '未匹配到已有 CRM 客户，确认后将新建客户并建立关联。'
                      : '已匹配到现有 CRM 客户，仅按以下差异补空或按你的拍板更新。'}
                </span>
              </div>
              {loadingPreview && (
                <span className="prospecting-muted-note" role="status">
                  正在刷新预览…
                </span>
              )}
            </div>

            {diff.dnc && (
              <div className="prospecting-crm-alert is-danger" role="status">
                <Warning size={15} weight="fill" aria-hidden="true"/>
                <span>
                  该潜客已命中永久禁联：写入 CRM 后会自动保留并同步禁联标记，不会解除禁联状态。
                </span>
              </div>
            )}

            {diff.candidates.length > 1 && (
              <section className="prospecting-crm-section" aria-label="选择目标已有 CRM 客户">
                <div className="prospecting-crm-section-head">
                  <span className={`prospecting-chip ${diff.requiresTargetSelection ? 'is-warn' : 'is-info'}`}>
                    {diff.requiresTargetSelection ? '需先选目标' : '已选目标客户'}
                  </span>
                  <strong>选择要关联的已有 CRM 客户</strong>
                </div>
                <div className="prospecting-crm-candidates" role="radiogroup" aria-label="候选已有 CRM 客户">
                  {diff.candidates.map(candidate => {
                    const checked =
                      !diff.requiresTargetSelection && modalState.selectedTargetId === candidate.id;
                    return (
                      <label
                        key={candidate.id}
                        className={`prospecting-crm-candidate${checked ? ' is-selected' : ''}`}
                      >
                        <input
                          type="radio"
                          name="crm-target-customer"
                          value={candidate.id}
                          checked={checked}
                          disabled={loadingPreview || submitting}
                          onChange={() => void loadPreview(candidate.id)}
                        />
                        <div className="prospecting-crm-candidate-info">
                          <strong>{candidate.name}</strong>
                          <span>{candidate.email || '未填写邮箱'}</span>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </section>
            )}

            {modalState.staleConflict && (
              <div className="prospecting-crm-alert is-warn" role="alert">
                <div className="prospecting-banner-lead">
                  <Warning size={16} weight="fill" aria-hidden="true"/>
                  <span>{modalState.conflictMessage}</span>
                </div>
                <Btn
                  className="prospecting-sm-btn"
                  disabled={loadingPreview}
                  onClick={() => void loadPreview(modalState.selectedTargetId)}
                >
                  <ArrowsClockwise size={13} aria-hidden="true"/>
                  重新生成预览
                </Btn>
              </div>
            )}

            {previewError && diff && (
              <div className="prospecting-crm-alert is-danger" role="alert">
                <span>{previewError}</span>
                <Btn
                  quiet
                  className="prospecting-sm-btn"
                  onClick={() => void loadPreview(modalState.selectedTargetId)}
                >
                  重试预览
                </Btn>
              </div>
            )}

            {submitError && !modalState.staleConflict && (
              <div className="prospecting-crm-alert is-danger" role="alert">
                <span>{submitError}</span>
              </div>
            )}

            {!diff.requiresTargetSelection && (
              <div className="prospecting-crm-diff-list">
                {grouped.groups.map(({meta, items}) => (
                  <section
                    key={meta.key}
                    className="prospecting-crm-section"
                    data-diff-category={meta.key}
                  >
                    <div className="prospecting-crm-section-head">
                      <span className={`prospecting-chip is-${meta.tone}`}>{meta.label}</span>
                      <span className="prospecting-muted-note">{meta.hint}</span>
                    </div>

                    <div className="prospecting-crm-rows">
                      {items.map(item => {
                        const label = CRM_FIELD_LABELS[item.field];
                        const decision = modalState.decisions[item.field];
                        return (
                          <div key={item.field} className="prospecting-crm-row">
                            <div className="prospecting-crm-row-top">
                              <div className="prospecting-crm-field-name">
                                <strong>{label}</strong>
                                {item.protectedByManual && (
                                  <span className="prospecting-chip is-muted">
                                    <LockSimple size={11} aria-hidden="true"/>
                                    人工资料只读保护
                                  </span>
                                )}
                              </div>

                              {item.action === 'create_new' && (
                                <span className="prospecting-crm-val">
                                  {formatFieldPreview(item.prospectValue)}
                                </span>
                              )}
                              {item.action === 'link_existing' && (
                                <span className="prospecting-crm-val">
                                  {formatFieldPreview(item.crmValue)}
                                </span>
                              )}
                              {item.action === 'fill_empty' && (
                                <span className="prospecting-crm-compare">
                                  <span className="prospecting-crm-before">空</span>
                                  <span aria-hidden="true">→</span>
                                  <span className="prospecting-crm-after">
                                    {formatFieldPreview(item.prospectValue)}
                                  </span>
                                </span>
                              )}
                            </div>

                            {item.action === 'conflict_choice' && (
                              <div className="prospecting-crm-conflict-box">
                                <div className="prospecting-crm-compare-grid">
                                  <div className="prospecting-crm-compare-col">
                                    <span className="prospecting-crm-compare-k">CRM 原值</span>
                                    <span className="prospecting-crm-compare-v">
                                      {formatFieldPreview(item.crmValue)}
                                    </span>
                                  </div>
                                  <div className="prospecting-crm-compare-col">
                                    <span className="prospecting-crm-compare-k">潜客背调值</span>
                                    <span className="prospecting-crm-compare-v">
                                      {formatFieldPreview(item.prospectValue)}
                                    </span>
                                  </div>
                                </div>

                                <div
                                  className="prospecting-crm-choices"
                                  role="radiogroup"
                                  aria-label={`${label}冲突拍板`}
                                >
                                  <label className="prospecting-crm-choice">
                                    <input
                                      type="radio"
                                      name={`crm-decision-${item.field}`}
                                      value="keep_crm"
                                      checked={decision === 'keep_crm'}
                                      disabled={submitting || modalState.staleConflict}
                                      onChange={() =>
                                        setModalState(prev =>
                                          applyDecisionSelection(prev, item.field, 'keep_crm'),
                                        )
                                      }
                                    />
                                    <span>保留 CRM 原值</span>
                                  </label>
                                  <label className="prospecting-crm-choice">
                                    <input
                                      type="radio"
                                      name={`crm-decision-${item.field}`}
                                      value="use_prospect"
                                      checked={decision === 'use_prospect'}
                                      disabled={submitting || modalState.staleConflict}
                                      onChange={() =>
                                        setModalState(prev =>
                                          applyDecisionSelection(prev, item.field, 'use_prospect'),
                                        )
                                      }
                                    />
                                    <span>采用潜客值</span>
                                  </label>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}

                {grouped.unchanged.length > 0 && (
                  <section className="prospecting-crm-section">
                    <div className="prospecting-crm-section-head">
                      <span className="prospecting-chip is-muted">无需变更</span>
                      <span className="prospecting-muted-note">
                        {grouped.unchanged.map(({field, reason}) =>
                          CRM_FIELD_LABELS[field] + (reason ? `（${reason}）` : '')).join('、')}
                      </span>
                    </div>
                  </section>
                )}
              </div>
            )}
          </>
        ) : null}
      </div>

      <div className="modal-actions prospecting-crm-modal-foot">
        <div className="prospecting-crm-foot-hint">
          {blockReason && !loadingPreview && (
            <span className="prospecting-muted-note">{blockReason}</span>
          )}
        </div>
        <div className="prospecting-crm-foot-btns">
          <Btn quiet onClick={onClose} disabled={submitting}>
            取消
          </Btn>
          <Btn
            primary
            disabled={!confirmEnabled}
            onClick={() => void handleConfirm()}
          >
            {submitting ? '正在写入 CRM…' : '确认转入 CRM'}
          </Btn>
        </div>
      </div>
    </Modal>
  );
}

import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ArrowCounterClockwise,
  CaretDown,
  CaretRight,
  Check,
  GitBranch,
  LockSimple,
  Play,
  Plus,
  Trash,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import {
  BOT_QUICK_FIELDS,
  type BotDiffPreview,
  type BotOrchestrationPlan,
  type BotOrchestrationStepInput,
  type BotProfile,
  type BotQuickActionRequest,
  type BotQuickModule,
} from '../bot-types';
import {
  BOT_MODULE_LABELS,
  BOT_PLAN_STATUS_META,
  BOT_STEP_STATUS_META,
  canRetryPlanStep,
  countPlanAttempts,
  describeFieldLabel,
  formatDiffActionBadge,
  formatPlanPermissionError,
  isBotInternalSurfaceAllowed,
  isBotPermissionError,
  isStepDiffPreviewOutput,
  isStepInspectOutput,
  preserveSucceededStepsOnTransientFailure,
  remainingPlanBudget,
  upsertOrchestrationPlan,
} from './bot-orchestration-state';
import {
  BOTS_INVALIDATE_EVENT,
  createBotPlan,
  executeBotPlan,
  generateBotOperationId,
  getBotPlan,
  listBotPlans,
  resolveBotPlan,
  retryBotStep,
} from './bots-client';
import {buildPlanStepRePreviewRequest} from './bot-quick-action-state';
import {BotQuickActionModal} from './BotQuickActionModal';
import {Btn, Modal} from './ui';
import {readableError} from './ui-errors';

interface StepDraft {
  id: string;
  specialistBotId: string;
  targetModule: BotQuickModule;
  objectId: string;
  companyId: string;
  actionKind: 'inspect' | 'preview';
  changeField: string;
  changeValue: string;
}

export interface BotOrchestrationPanelProps {
  chatId: string | null;
  managerBotId: string | null;
  contextScopeKey?: string | null;
  bots: readonly BotProfile[];
  defaultCompanyId?: string;
  compact?: boolean;
  externalPlan?: BotOrchestrationPlan | null;
  onNotify?: (notice: {text: string; kind?: 'info' | 'success' | 'error'}) => void;
  onPlanMutated?: () => void | Promise<void>;
}

function makeEmptyStep(specialistBotId: string, defaultCompanyId: string): StepDraft {
  return {
    id: generateBotOperationId('step'),
    specialistBotId,
    targetModule: 'crm',
    objectId: '',
    companyId: defaultCompanyId,
    actionKind: 'inspect',
    changeField: BOT_QUICK_FIELDS.crm[0],
    changeValue: '',
  };
}

export function BotOrchestrationPanel({
  chatId,
  managerBotId,
  contextScopeKey = null,
  bots,
  defaultCompanyId = '',
  compact = false,
  externalPlan = null,
  onNotify,
  onPlanMutated,
}: BotOrchestrationPanelProps) {
  const [plans, setPlans] = useState<BotOrchestrationPlan[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busyPlanId, setBusyPlanId] = useState<string | null>(null);
  const [planErrors, setPlanErrors] = useState<Record<string, string>>({});
  const [createOpen, setCreateOpen] = useState(false);
  const [previewModalData, setPreviewModalData] = useState<{
    preview: BotDiffPreview;
    objectLabel: string;
    rePreviewRequest: BotQuickActionRequest | null;
  } | null>(null);

  const specialistOptions = useMemo(
    () => bots.filter(b => b.id !== managerBotId && !b.paused),
    [bots, managerBotId],
  );
  const botsById = useMemo(() => {
    const map = new Map<string, BotProfile>();
    for (const bot of bots) map.set(bot.id, bot);
    return map;
  }, [bots]);

  const [goal, setGoal] = useState('');
  const [budgetLimit, setBudgetLimit] = useState(4);
  const [stepsDraft, setStepsDraft] = useState<StepDraft[]>([]);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const opIdsRef = useRef<Map<string, string>>(new Map());
  const fetchSeqRef = useRef(0);

  const allowed = isBotInternalSurfaceAllowed({});

  const fetchPlans = useCallback(async (signal?: AbortSignal) => {
    if (!allowed || !chatId) {
      setPlans([]);
      setLoadError('');
      return;
    }
    const seq = ++fetchSeqRef.current;
    setLoading(true);
    setLoadError('');
    try {
      const res = await listBotPlans(chatId, signal);
      if (signal?.aborted || seq !== fetchSeqRef.current) return;
      const fetched = res.plans ?? [];
      setPlans(fetched);
      const firstActive = fetched.find(
        p => p.status === 'running' || p.status === 'awaiting_approval' || p.status === 'approved' || p.status === 'partial_failed',
      );
      if (firstActive) {
        setExpandedId(prev => prev ?? firstActive.id);
      }
    } catch (err) {
      if (signal?.aborted || seq !== fetchSeqRef.current) return;
      setLoadError(readableError(err instanceof Error ? err.message : '', '暂时无法读取编排计划。'));
    } finally {
      if (!signal?.aborted && seq === fetchSeqRef.current) setLoading(false);
    }
  }, [allowed, chatId]);

  useEffect(() => {
    const ac = new AbortController();
    void fetchPlans(ac.signal);
    return () => ac.abort();
  }, [fetchPlans]);

  useEffect(() => {
    if (typeof window === 'undefined' || !allowed || !chatId) return;
    const onInvalidate = () => {
      void fetchPlans();
    };
    window.addEventListener(BOTS_INVALIDATE_EVENT, onInvalidate);
    return () => window.removeEventListener(BOTS_INVALIDATE_EVENT, onInvalidate);
  }, [allowed, chatId, fetchPlans]);

  useEffect(() => {
    if (!externalPlan) return;
    setPlans(prev => upsertOrchestrationPlan(prev, externalPlan));
    setExpandedId(externalPlan.id);
  }, [externalPlan]);

  if (!allowed || !chatId || !managerBotId) return null;

  const getOpId = (key: string, prefix: string): string => {
    const existing = opIdsRef.current.get(key);
    if (existing) return existing;
    const next = generateBotOperationId(prefix);
    opIdsRef.current.set(key, next);
    return next;
  };

  function openCreateModal() {
    setGoal('');
    setBudgetLimit(4);
    setStepsDraft([makeEmptyStep(specialistOptions[0]?.id ?? '', defaultCompanyId)]);
    setCreateError('');
    setCreateOpen(true);
  }

  async function refreshPlanDetail(planId: string) {
    try {
      const latest = await getBotPlan(planId);
      setPlans(prev => upsertOrchestrationPlan(prev, latest));
      return latest;
    } catch {
      return null;
    }
  }

  async function handleToggleExpand(planId: string) {
    if (expandedId === planId) {
      setExpandedId(null);
      return;
    }
    setExpandedId(planId);
    await refreshPlanDetail(planId);
  }

  async function handleCreateSubmit() {
    if (creating || !chatId || !managerBotId) return;
    const trimmedGoal = goal.trim();
    if (!trimmedGoal) {
      setCreateError('请填写编排目标。');
      return;
    }
    const parsedSteps: BotOrchestrationStepInput[] = [];
    for (let i = 0; i < stepsDraft.length; i++) {
      const st = stepsDraft[i];
      if (!st.specialistBotId) {
        setCreateError(`第 ${i + 1} 步请选择专职 Bot。`);
        return;
      }
      if (!st.objectId.trim()) {
        setCreateError(`第 ${i + 1} 步请填写目标对象编号。`);
        return;
      }
      if (st.targetModule === 'kb' && !st.companyId.trim()) {
        setCreateError(`第 ${i + 1} 步为知识库操作，请填写公司编号。`);
        return;
      }
      if (st.actionKind === 'preview' && !st.changeValue.trim()) {
        setCreateError(`第 ${i + 1} 步为差异预览，请填写拟写入值。`);
        return;
      }
      parsedSteps.push({
        specialistBotId: st.specialistBotId,
        targetModule: st.targetModule,
        objectId: st.objectId.trim(),
        ...(st.targetModule === 'kb' ? {companyId: st.companyId.trim()} : {}),
        actionKind: st.actionKind,
        ...(st.actionKind === 'preview'
          ? {changes: {[st.changeField]: st.changeValue.trim()}}
          : {}),
      });
    }
    const safeBudget = Math.max(parsedSteps.length, Math.min(32, Math.floor(budgetLimit || parsedSteps.length)));
    setCreating(true);
    setCreateError('');
    try {
      const created = await createBotPlan({
        opId: generateBotOperationId('plan'),
        managerBotId,
        chatId,
        ...(contextScopeKey ? {contextScopeKey} : {}),
        goal: trimmedGoal,
        budgetLimit: safeBudget,
        maxDepth: 1,
        steps: parsedSteps,
      });
      setPlans(prev => upsertOrchestrationPlan(prev, created));
      setExpandedId(created.id);
      setCreateOpen(false);
      onNotify?.({text: '编排计划已提交，等待你核准后执行', kind: 'info'});
      await onPlanMutated?.();
    } catch (err) {
      setCreateError(formatPlanPermissionError(err));
    } finally {
      setCreating(false);
    }
  }

  async function handleResolve(plan: BotOrchestrationPlan, action: 'approve' | 'reject') {
    if (busyPlanId) return;
    const opKey = `plan:${plan.id}:${action}`;
    const opId = getOpId(opKey, 'planres');
    setBusyPlanId(plan.id);
    setPlanErrors(prev => ({...prev, [plan.id]: ''}));
    try {
      const updated = await resolveBotPlan(plan.id, {
        action,
        expectedVersion: 1,
        opId,
      });
      opIdsRef.current.delete(opKey);
      setPlans(prev => upsertOrchestrationPlan(prev, updated));
      setExpandedId(updated.id);
      onNotify?.({
        text: action === 'approve' ? '编排计划已核准，可立即执行' : '已驳回编排计划',
        kind: 'success',
      });
      await onPlanMutated?.();
    } catch (err) {
      if (isBotPermissionError(err)) {
        await refreshPlanDetail(plan.id);
      }
      setPlanErrors(prev => ({...prev, [plan.id]: formatPlanPermissionError(err)}));
    } finally {
      setBusyPlanId(null);
    }
  }

  async function handleExecute(plan: BotOrchestrationPlan) {
    if (busyPlanId) return;
    setBusyPlanId(plan.id);
    setPlanErrors(prev => ({...prev, [plan.id]: ''}));
    try {
      const updated = await executeBotPlan(plan.id);
      setPlans(prev => upsertOrchestrationPlan(prev, updated));
      setExpandedId(updated.id);
      onNotify?.({
        text: updated.status === 'completed' ? '编排计划已全部执行完成' : '计划执行存在失败步骤，可查看详情并局部重试',
        kind: updated.status === 'completed' ? 'success' : 'info',
      });
      await onPlanMutated?.();
    } catch (err) {
      if (isBotPermissionError(err)) {
        await refreshPlanDetail(plan.id);
      }
      setPlanErrors(prev => ({...prev, [plan.id]: formatPlanPermissionError(err)}));
    } finally {
      setBusyPlanId(null);
    }
  }

  async function handleRetryStep(plan: BotOrchestrationPlan, stepIndex: number) {
    if (busyPlanId) return;
    setBusyPlanId(plan.id);
    setPlanErrors(prev => ({...prev, [plan.id]: ''}));
    try {
      const updated = await retryBotStep(plan.id, stepIndex);
      setPlans(prev => upsertOrchestrationPlan(prev, updated));
      onNotify?.({
        text: updated.status === 'completed' ? '重试成功，计划已全部完成' : '已完成单步重试，请查看最新结果',
        kind: updated.status === 'completed' ? 'success' : 'info',
      });
      await onPlanMutated?.();
    } catch (err) {
      const msg = formatPlanPermissionError(err);
      if (isBotPermissionError(err)) {
        await refreshPlanDetail(plan.id);
      } else {
        setPlans(prev =>
          upsertOrchestrationPlan(prev, preserveSucceededStepsOnTransientFailure(plan, stepIndex, msg)),
        );
      }
      setPlanErrors(prev => ({...prev, [plan.id]: msg}));
    } finally {
      setBusyPlanId(null);
    }
  }

  return (
    <section className={`bots-home-section bot-orch-section${compact ? ' is-compact' : ''}${plans.length === 0 ? ' is-idle' : ''}`}>
      <div className="bots-home-section-head">
        <div className="bots-home-section-title-group">
          {plans.some(p => p.status === 'running') && <span className="bots-status-dot is-brand" aria-hidden="true"/>}
          <h3>编排计划</h3>
          {plans.length > 0 && (
            <span className="bots-home-count bot-tabular">{plans.length}</span>
          )}
        </div>
        <div className="bot-orch-head-right">
          {plans.length === 0 ? (
            <button
              type="button"
              className="btn quiet bot-orch-trigger-btn"
              aria-label="新建编排计划"
              title={specialistOptions.length === 0 ? '需至少 2 个已启用 Bot 才能发起总管分派编排' : '新建编排计划'}
              disabled={specialistOptions.length === 0}
              onClick={openCreateModal}
            >
              <Plus size={12} aria-hidden="true"/>
              <span>新建计划</span>
            </button>
          ) : (
            <button
              type="button"
              className="icon-btn"
              aria-label="新建编排计划"
              title="新建编排计划"
              disabled={specialistOptions.length === 0}
              onClick={openCreateModal}
            >
              <Plus size={14} aria-hidden="true"/>
            </button>
          )}
        </div>
      </div>

      {loadError && (
        <div className="bot-orch-alert is-danger" role="alert">
          <WarningCircle size={14} aria-hidden="true"/>
          <span>{loadError}</span>
          <Btn quiet onClick={() => void fetchPlans()}>重试</Btn>
        </div>
      )}

      {loading && plans.length === 0 ? (
        <p className="bot-orch-empty" role="status">正在读取编排计划…</p>
      ) : plans.length > 0 ? (
        <div className="bot-orch-list">
          {plans.map(plan => {
            const statusMeta = BOT_PLAN_STATUS_META[plan.status];
            const expanded = expandedId === plan.id;
            const busy = busyPlanId === plan.id;
            const succeededCount = plan.steps.filter(s => s.status === 'succeeded').length;
            const usedAttempts = countPlanAttempts(plan);
            const remaining = remainingPlanBudget(plan);
            const err = planErrors[plan.id];
            return (
              <article
                key={plan.id}
                className="bot-orch-card"
                data-plan-id={plan.id}
                data-plan-status={plan.status}
              >
                <div className="bot-orch-card-top">
                  <button
                    type="button"
                    className="bot-orch-expand-btn"
                    aria-expanded={expanded}
                    onClick={() => void handleToggleExpand(plan.id)}
                  >
                    {expanded ? <CaretDown size={13} aria-hidden="true"/> : <CaretRight size={13} aria-hidden="true"/>}
                    <strong className="bot-orch-goal" title={plan.goal}>{plan.goal}</strong>
                  </button>
                  <span className={`bot-orch-pill is-${statusMeta.tone}`}>{statusMeta.label}</span>
                </div>

                <div className="bot-orch-meta-row bot-tabular">
                  <span>步骤 {succeededCount}/{plan.steps.length}</span>
                  <span>预算 {usedAttempts}/{plan.budgetLimit}（余 {remaining}）</span>
                </div>

                {err && (
                  <p className="bot-orch-inline-err" role="alert">
                    <WarningCircle size={13} aria-hidden="true"/>
                    <span>{err}</span>
                  </p>
                )}

                <div className="bot-orch-actions">
                  {plan.status === 'awaiting_approval' && (
                    <>
                      <Btn
                        disabled={Boolean(busyPlanId)}
                        onClick={() => void handleResolve(plan, 'approve')}
                      >
                        <Check size={12} aria-hidden="true"/>
                        <span>{busy ? '核准中…' : '核准计划'}</span>
                      </Btn>
                      <Btn
                        quiet
                        disabled={Boolean(busyPlanId)}
                        onClick={() => void handleResolve(plan, 'reject')}
                      >
                        <X size={12} aria-hidden="true"/>
                        <span>驳回</span>
                      </Btn>
                    </>
                  )}
                  {(plan.status === 'approved' || plan.status === 'running') && (
                    <Btn
                      disabled={Boolean(busyPlanId)}
                      onClick={() => void handleExecute(plan)}
                    >
                      <Play size={12} aria-hidden="true"/>
                      <span>{busy ? '执行中…' : plan.status === 'running' ? '继续执行' : '立即执行'}</span>
                    </Btn>
                  )}
                </div>

                {expanded && (
                  <ol className="bot-orch-steps">
                    {plan.steps.map(step => {
                      const stepMeta = BOT_STEP_STATUS_META[step.status];
                      const specialistName =
                        botsById.get(step.input.specialistBotId)?.name ?? '专职 Bot';
                      const retryAllowed = canRetryPlanStep(plan, step);
                      return (
                        <li
                          key={step.stepIndex}
                          className={`bot-orch-step is-${step.status}`}
                          data-step-index={step.stepIndex}
                          data-step-status={step.status}
                        >
                          <div className="bot-orch-step-head">
                            <span className="bot-orch-step-title">
                              <GitBranch size={12} aria-hidden="true"/>
                              <span>
                                第 {step.stepIndex + 1} 步 · {specialistName}
                              </span>
                            </span>
                            <span className={`bot-orch-pill is-${stepMeta.tone}`}>{stepMeta.label}</span>
                          </div>
                          <div className="bot-orch-step-sub">
                            <span>{BOT_MODULE_LABELS[step.input.targetModule]}</span>
                            <span className="mono">{step.input.objectId}</span>
                            <span>{step.input.actionKind === 'inspect' ? '检查缺项' : '变更预览'}</span>
                            {step.attemptCount > 0 && (
                              <span className="bot-tabular">已试 {step.attemptCount} 次</span>
                            )}
                          </div>

                          {step.status === 'succeeded' && (
                            <div className="bot-orch-artifact">
                              {isStepInspectOutput(step.output) ? (
                                <p className="bot-orch-artifact-line">
                                  {step.output.missingFields.length === 0
                                    ? '已完成核查：目标资料完整，无缺项。'
                                    : `缺项：${step.output.missingFields.map(describeFieldLabel).join('、')}`}
                                </p>
                              ) : isStepDiffPreviewOutput(step.output) ? (
                                <div className="bot-orch-preview-artifact">
                                  {step.output.diff.length === 0 ? (
                                    <p className="bot-orch-artifact-line">无字段差异需要写入。</p>
                                  ) : (
                                    <ul className="bot-orch-mini-diff">
                                      {step.output.diff.map(d => {
                                        const badge = formatDiffActionBadge(d);
                                        return (
                                          <li key={d.field}>
                                            <span>{describeFieldLabel(d.field)}</span>
                                            <span className={`bot-orch-pill is-${badge.tone}`}>{badge.label}</span>
                                            {d.protectedByManual && <LockSimple size={11} aria-hidden="true"/>}
                                          </li>
                                        );
                                      })}
                                    </ul>
                                  )}
                                  <Btn
                                    quiet
                                    onClick={() => {
                                      if (!isStepDiffPreviewOutput(step.output)) return;
                                      setPreviewModalData({
                                        preview: step.output,
                                        objectLabel: `${BOT_MODULE_LABELS[step.input.targetModule]} · ${step.input.objectId}`,
                                        rePreviewRequest: buildPlanStepRePreviewRequest(plan, step),
                                      });
                                    }}
                                  >
                                    核对差异并写入
                                  </Btn>
                                </div>
                              ) : (
                                <p className="bot-orch-artifact-muted">
                                  （Bot 授权已变更或已暂停，已完成步骤产物已隐藏）
                                </p>
                              )}
                            </div>
                          )}

                          {step.status === 'failed' && (
                            <div className="bot-orch-step-fail">
                              {step.errorMessage && (
                                <p className="bot-orch-inline-err">{step.errorMessage}</p>
                              )}
                              {retryAllowed && (
                                <Btn
                                  quiet
                                  disabled={Boolean(busyPlanId)}
                                  onClick={() => void handleRetryStep(plan, step.stepIndex)}
                                >
                                  <ArrowCounterClockwise size={12} aria-hidden="true"/>
                                  <span>{busy ? '重试中…' : '重试此步骤'}</span>
                                </Btn>
                              )}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                )}
              </article>
            );
          })}
        </div>
      ) : null}

      {createOpen && (
        <Modal
          wide
          title="新建总管编排计划"
          subtitle="提交后进入「待你核准」，经你确认后才会按步骤串行分派专职 Bot（不自动发送消息）"
          closeDisabled={creating}
          onClose={() => setCreateOpen(false)}
        >
          <div className="bot-qa-modal-body">
            <label className="form-field">
              <span>编排目标</span>
              <input
                type="text"
                maxLength={500}
                value={goal}
                disabled={creating}
                placeholder="如：核查客户缺项并生成报价条款更新预览"
                onChange={e => setGoal(e.target.value)}
              />
            </label>

            <label className="form-field">
              <span>预算上限（每次执行含重试计 1 次，建议预留重试余量）</span>
              <input
                type="number"
                min={Math.max(1, stepsDraft.length)}
                max={32}
                value={budgetLimit}
                disabled={creating}
                onChange={e => setBudgetLimit(Number(e.target.value) || 1)}
              />
            </label>

            <div className="bot-orch-draft-steps">
              {stepsDraft.map((st, idx) => {
                const fields = BOT_QUICK_FIELDS[st.targetModule];
                return (
                  <div key={st.id} className="bot-orch-draft-step">
                    <div className="bot-orch-draft-step-head">
                      <strong>第 {idx + 1} 步</strong>
                      {stepsDraft.length > 1 && (
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`移除第 ${idx + 1} 步`}
                          disabled={creating}
                          onClick={() => setStepsDraft(prev => prev.filter(item => item.id !== st.id))}
                        >
                          <Trash size={14} aria-hidden="true"/>
                        </button>
                      )}
                    </div>
                    <div className="bot-qa-bots-grid">
                      <label className="form-field">
                        <span>专职 Bot</span>
                        <select
                          value={st.specialistBotId}
                          disabled={creating}
                          onChange={e =>
                            setStepsDraft(prev =>
                              prev.map(item =>
                                item.id === st.id ? {...item, specialistBotId: e.target.value} : item,
                              ),
                            )
                          }
                        >
                          {specialistOptions.map(bot => (
                            <option key={bot.id} value={bot.id}>{bot.name}</option>
                          ))}
                        </select>
                      </label>

                      <label className="form-field">
                        <span>目标模块</span>
                        <select
                          value={st.targetModule}
                          disabled={creating}
                          onChange={e => {
                            const nextMod = e.target.value as BotQuickModule;
                            setStepsDraft(prev =>
                              prev.map(item =>
                                item.id === st.id
                                  ? {
                                      ...item,
                                      targetModule: nextMod,
                                      changeField: BOT_QUICK_FIELDS[nextMod][0],
                                    }
                                  : item,
                              ),
                            );
                          }}
                        >
                          {(Object.keys(BOT_MODULE_LABELS) as BotQuickModule[]).map(mod => (
                            <option key={mod} value={mod}>{BOT_MODULE_LABELS[mod]}</option>
                          ))}
                        </select>
                      </label>

                      <label className="form-field">
                        <span>动作类型</span>
                        <select
                          value={st.actionKind}
                          disabled={creating}
                          onChange={e =>
                            setStepsDraft(prev =>
                              prev.map(item =>
                                item.id === st.id
                                  ? {...item, actionKind: e.target.value as 'inspect' | 'preview'}
                                  : item,
                              ),
                            )
                          }
                        >
                          <option value="inspect">检查缺项</option>
                          <option value="preview">生成差异预览</option>
                        </select>
                      </label>

                      <label className="form-field">
                        <span>目标对象编号</span>
                        <input
                          type="text"
                          value={st.objectId}
                          disabled={creating}
                          placeholder={st.targetModule === 'chat' || st.targetModule === 'kb' ? 'UUID' : '对象 ID'}
                          onChange={e =>
                            setStepsDraft(prev =>
                              prev.map(item =>
                                item.id === st.id ? {...item, objectId: e.target.value} : item,
                              ),
                            )
                          }
                        />
                      </label>

                      {st.targetModule === 'kb' && (
                        <label className="form-field">
                          <span>公司编号</span>
                          <input
                            type="text"
                            value={st.companyId}
                            disabled={creating}
                            onChange={e =>
                              setStepsDraft(prev =>
                                prev.map(item =>
                                  item.id === st.id ? {...item, companyId: e.target.value} : item,
                                ),
                              )
                            }
                          />
                        </label>
                      )}

                      {st.actionKind === 'preview' && (
                        <>
                          <label className="form-field">
                            <span>更新字段</span>
                            <select
                              value={st.changeField}
                              disabled={creating}
                              onChange={e =>
                                setStepsDraft(prev =>
                                  prev.map(item =>
                                    item.id === st.id ? {...item, changeField: e.target.value} : item,
                                  ),
                                )
                              }
                            >
                              {fields.map(field => (
                                <option key={field} value={field}>{describeFieldLabel(field)}</option>
                              ))}
                            </select>
                          </label>
                          <label className="form-field">
                            <span>拟写入值</span>
                            <input
                              type="text"
                              value={st.changeValue}
                              disabled={creating}
                              placeholder="输入建议写入内容"
                              onChange={e =>
                                setStepsDraft(prev =>
                                  prev.map(item =>
                                    item.id === st.id ? {...item, changeValue: e.target.value} : item,
                                  ),
                                )
                              }
                            />
                          </label>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}

              <Btn
                quiet
                disabled={creating || stepsDraft.length >= 16}
                onClick={() =>
                  setStepsDraft(prev => [
                    ...prev,
                    makeEmptyStep(specialistOptions[0]?.id ?? '', defaultCompanyId),
                  ])
                }
              >
                <Plus size={13} aria-hidden="true"/>
                <span>添加一步</span>
              </Btn>
            </div>

            {createError && (
              <div className="bot-orch-alert is-danger" role="alert">
                <WarningCircle size={15} aria-hidden="true"/>
                <span>{createError}</span>
              </div>
            )}
          </div>

          <div className="modal-actions">
            <Btn quiet disabled={creating} onClick={() => setCreateOpen(false)}>取消</Btn>
            <Btn primary disabled={creating} onClick={() => void handleCreateSubmit()}>
              {creating ? '提交中…' : '提交待核准'}
            </Btn>
          </div>
        </Modal>
      )}

      {previewModalData && (
        <BotQuickActionModal
          targetModule={previewModalData.preview.targetModule}
          objectId={previewModalData.preview.objectId}
          objectLabel={previewModalData.objectLabel}
          companyId={previewModalData.preview.companyId ?? previewModalData.rePreviewRequest?.companyId}
          initialPreview={previewModalData.preview}
          rePreviewRequest={previewModalData.rePreviewRequest}
          botsOverride={bots}
          onClose={() => setPreviewModalData(null)}
          onApplied={() => {
            onNotify?.({text: '差异预览已确认并写入', kind: 'success'});
            void fetchPlans();
            void onPlanMutated?.();
          }}
        />
      )}
    </section>
  );
}

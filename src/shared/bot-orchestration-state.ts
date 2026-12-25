import {
  type BotDecisionRecord,
  type BotDiffPreview,
  type BotFieldDiff,
  type BotOrchestrationPlan,
  type BotOrchestrationStep,
  type BotQuickModule,
  type BotResolveDecisionRequest,
  type BotResolveDecisionResponse,
} from '../bot-types.ts';
import {
  BotsRequestError,
  resolveBotDecision,
  resolveBotPlan,
} from './bots-client.ts';
import {isClientModeActive} from './presentation-state.ts';
import {readableError} from './ui-errors.ts';

export const BOT_MODULE_LABELS: Readonly<Record<BotQuickModule, string>> = {
  chat: '聊天',
  crm: '客户',
  orders: '订单',
  kb: '知识库',
};

export const BOT_QUICK_FIELD_LABELS: Readonly<Record<string, string>> = {
  customerId: '关联客户',
  needs: '客户需求',
  cityPort: '地区 / 港口',
  cycle: '采购周期',
  nextAction: '下一步计划',
  condition: '价格条款',
  terms: '商务条款',
  topic: '知识主题',
  searchAliases: '检索关键词',
};

export const BOT_PLAN_STATUS_META: Readonly<
  Record<BotOrchestrationPlan['status'], {label: string; tone: 'neutral' | 'warn' | 'info' | 'ok' | 'danger'}>
> = {
  draft: {label: '草稿', tone: 'neutral'},
  awaiting_approval: {label: '待你核准', tone: 'warn'},
  approved: {label: '已核准待执行', tone: 'info'},
  running: {label: '执行中', tone: 'info'},
  partial_failed: {label: '部分失败', tone: 'danger'},
  completed: {label: '已完成', tone: 'ok'},
  rejected: {label: '已驳回', tone: 'neutral'},
  cancelled: {label: '已取消', tone: 'neutral'},
};

export const BOT_STEP_STATUS_META: Readonly<
  Record<BotOrchestrationStep['status'], {label: string; tone: 'neutral' | 'warn' | 'info' | 'ok' | 'danger'}>
> = {
  pending: {label: '待执行', tone: 'neutral'},
  running: {label: '执行中', tone: 'info'},
  succeeded: {label: '已完成', tone: 'ok'},
  failed: {label: '失败', tone: 'danger'},
  skipped: {label: '已跳过', tone: 'neutral'},
};

export function isBotInternalSurfaceAllowed(options: {
  clientMode?: boolean;
  openAccess?: boolean;
  pathname?: string;
}): boolean {
  if (options.clientMode || options.openAccess) return false;
  if (isClientModeActive()) return false;
  const pathname =
    options.pathname ??
    (typeof window !== 'undefined' ? window.location?.pathname ?? '' : '');
  if (pathname.startsWith('/share/')) return false;
  return true;
}

export function extractPlanIdFromPayload(payload: Record<string, unknown> | null | undefined): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const raw = payload.planId;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function extractPlanIdFromDecision(
  decision: Pick<BotDecisionRecord, 'payload'> | null | undefined,
): string | null {
  return extractPlanIdFromPayload(decision?.payload);
}

export type DecisionResolutionResult =
  | {route: 'plan'; plan: BotOrchestrationPlan}
  | {route: 'decision'; response: BotResolveDecisionResponse};

export interface DecisionResolveDeps {
  resolvePlan?: (
    planId: string,
    req: BotResolveDecisionRequest,
    signal?: AbortSignal,
  ) => Promise<BotOrchestrationPlan>;
  resolveDecision?: (
    decisionId: string,
    req: BotResolveDecisionRequest,
    signal?: AbortSignal,
  ) => Promise<BotResolveDecisionResponse>;
}

/**
 * Routes orchestration plan decisions strictly to resolveBotPlan and never to generic resolveBotDecision.
 */
export async function resolveDecisionByRoute(
  target: {
    decisionId: string;
    version: number;
    planId?: string | null;
    payload?: Record<string, unknown> | null;
  },
  action: 'approve' | 'reject',
  opId: string,
  deps: DecisionResolveDeps = {},
  signal?: AbortSignal,
): Promise<DecisionResolutionResult> {
  const planId = target.planId?.trim() || extractPlanIdFromPayload(target.payload);
  const req: BotResolveDecisionRequest = {
    action,
    expectedVersion: target.version,
    opId,
  };
  if (planId) {
    const fn = deps.resolvePlan ?? resolveBotPlan;
    const plan = await fn(planId, req, signal);
    return {route: 'plan', plan};
  }
  const fn = deps.resolveDecision ?? resolveBotDecision;
  const response = await fn(target.decisionId, req, signal);
  return {route: 'decision', response};
}

export function isBotPermissionError(err: unknown): boolean {
  return err instanceof BotsRequestError && err.status === 403;
}

export function formatPlanPermissionError(err: unknown): string {
  if (err instanceof BotsRequestError && err.status === 403) {
    if (err.code === 'BUDGET_EXCEEDED') {
      return '计划预算已耗尽，请调整预算后重新提交计划。';
    }
    if (err.code === 'DEPTH_EXCEEDED') {
      return '仅允许总管直接分派专职 Bot 一次，请检查步骤配置后重新提交。';
    }
    return '权限或授权版本已变更，当前计划无法继续执行，请确认 Bot 授权后重新提交计划。';
  }
  return readableError(err instanceof Error ? err.message : '', '计划操作未完成，请稍后重试。');
}

export function countPlanAttempts(plan: Pick<BotOrchestrationPlan, 'steps'>): number {
  return plan.steps.reduce((sum, step) => sum + Math.max(0, step.attemptCount || 0), 0);
}

export function remainingPlanBudget(plan: Pick<BotOrchestrationPlan, 'budgetLimit' | 'steps'>): number {
  return Math.max(0, plan.budgetLimit - countPlanAttempts(plan));
}

export function canRetryPlanStep(
  plan: Pick<BotOrchestrationPlan, 'status' | 'budgetLimit' | 'steps'>,
  step: Pick<BotOrchestrationStep, 'status' | 'retryable'>,
): boolean {
  return (
    plan.status === 'partial_failed' &&
    step.status === 'failed' &&
    Boolean(step.retryable) &&
    remainingPlanBudget(plan) > 0
  );
}

export function isStepDiffPreviewOutput(
  output: BotOrchestrationStep['output'],
): output is BotDiffPreview {
  return Boolean(
    output &&
    typeof output === 'object' &&
    'previewId' in output &&
    typeof output.previewId === 'string' &&
    'diff' in output &&
    Array.isArray(output.diff),
  );
}

export function isStepInspectOutput(
  output: BotOrchestrationStep['output'],
): output is {missingFields: string[]} {
  return Boolean(
    output &&
    typeof output === 'object' &&
    'missingFields' in output &&
    Array.isArray(output.missingFields),
  );
}

/**
 * Merges a refreshed/retried plan into the local plan list while preserving order
 * and retaining previously visible succeeded step outputs when the server still marks them succeeded
 * with intact output (and honoring server output=null if authorization was revoked).
 */
export function upsertOrchestrationPlan(
  list: readonly BotOrchestrationPlan[],
  incoming: BotOrchestrationPlan,
): BotOrchestrationPlan[] {
  const index = list.findIndex(item => item.id === incoming.id);
  if (index < 0) {
    return [incoming, ...list].slice(0, 20);
  }
  const next = [...list];
  next[index] = incoming;
  return next;
}

/**
 * Keeps succeeded step outputs intact when a single-step retry fails transiently on the client
 * without discarding completed steps already returned by the server.
 */
export function preserveSucceededStepsOnTransientFailure(
  previous: BotOrchestrationPlan,
  failedStepIndex: number,
  errorMessage: string,
): BotOrchestrationPlan {
  return {
    ...previous,
    status: 'partial_failed',
    steps: previous.steps.map(step => {
      if (step.status === 'succeeded') return step;
      if (step.stepIndex === failedStepIndex) {
        return {
          ...step,
          status: 'failed',
          errorMessage,
        };
      }
      return step;
    }),
  };
}

export function describeFieldLabel(field: string): string {
  return BOT_QUICK_FIELD_LABELS[field] ?? field;
}

export function formatDiffActionBadge(
  diff: Pick<BotFieldDiff, 'action' | 'protectedByManual'>,
): {label: string; tone: 'ok' | 'brand' | 'info' | 'warn'} {
  if (diff.protectedByManual || diff.action === 'conflict') {
    return {label: '人工保护（冲突）', tone: 'warn'};
  }
  if (diff.action === 'add') return {label: '新增', tone: 'ok'};
  if (diff.action === 'fill_empty') return {label: '补空', tone: 'brand'};
  return {label: '更新', tone: 'info'};
}

import {
  BOT_QUICK_FIELDS,
  normalizeBotCoreGrants,
  type BotDiffPreview,
  type BotOrchestrationPlan,
  type BotOrchestrationStep,
  type BotProfile,
  type BotQuickActionRequest,
  type BotQuickModule,
} from '../bot-types.ts';
import {isStepDiffPreviewOutput} from './bot-orchestration-state.ts';
import {BotsRequestError} from './bots-client.ts';
import {readableError} from './ui-errors.ts';

export interface QuickActionFieldSpec {
  field: string;
  label: string;
  multiline?: boolean;
  placeholder: string;
  maxLength: number;
}

const FIELD_SPEC_MAP: Readonly<Record<string, Omit<QuickActionFieldSpec, 'field'>>> = {
  customerId: {
    label: '关联客户',
    placeholder: '请选择或输入要绑定的客户编号',
    maxLength: 200,
  },
  needs: {
    label: '客户需求',
    multiline: true,
    placeholder: '如：550W 双面组件 2 柜，需提供 CE 认证',
    maxLength: 200,
  },
  cityPort: {
    label: '地区 / 港口',
    placeholder: '如：马尼拉北港 / 胡志明市',
    maxLength: 200,
  },
  cycle: {
    label: '采购周期',
    placeholder: '如：月度补货 / 季度采购',
    maxLength: 200,
  },
  nextAction: {
    label: '下一步计划',
    placeholder: '如：周三前发送 CIF 正式报价单',
    maxLength: 200,
  },
  condition: {
    label: '价格条款',
    placeholder: '如：FOB Ningbo / CIF Manila',
    maxLength: 200,
  },
  terms: {
    label: '商务条款',
    multiline: true,
    placeholder: '如：30% T/T deposit, 70% before shipment. Lead time 15 days.',
    maxLength: 2000,
  },
  topic: {
    label: '知识主题',
    placeholder: '如：报价红线 / 物流交期',
    maxLength: 200,
  },
  searchAliases: {
    label: '检索关键词',
    placeholder: '多个关键词用逗号分隔，如：MOQ, 交期, 起订量',
    maxLength: 200,
  },
};

export function getQuickActionFieldSpecs(module: BotQuickModule): QuickActionFieldSpec[] {
  return BOT_QUICK_FIELDS[module].map(field => ({
    field,
    ...(FIELD_SPEC_MAP[field] ?? {
      label: field,
      placeholder: '请输入拟写入内容',
      maxLength: 200,
    }),
  }));
}

export function pickQuickActionEligibleBots(
  bots: readonly BotProfile[],
  module: BotQuickModule,
): BotProfile[] {
  return bots.filter(bot => {
    if (bot.paused) return false;
    if (!bot.coreGrants || !bot.coreGrants.enabled) return false;
    const normalized = normalizeBotCoreGrants(bot.coreGrants);
    if (!normalized.enabled) return false;
    return Boolean(normalized.modules[module]);
  });
}

export interface DiffPreviewEvaluation {
  totalCount: number;
  writableCount: number;
  protectedCount: number;
  hasEmptyDiff: boolean;
  hasProtectedConflict: boolean;
  isExpired: boolean;
  canConfirm: boolean;
  disabledReason: string;
}

export function isDiffPreviewExpired(
  preview: Pick<BotDiffPreview, 'expiresAt'> | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!preview?.expiresAt) return false;
  const parsed = Date.parse(preview.expiresAt);
  if (!Number.isFinite(parsed)) return false;
  return parsed <= nowMs;
}

export function evaluateDiffPreview(
  preview: BotDiffPreview | null,
  nowMs = Date.now(),
): DiffPreviewEvaluation {
  if (!preview) {
    return {
      totalCount: 0,
      writableCount: 0,
      protectedCount: 0,
      hasEmptyDiff: true,
      hasProtectedConflict: false,
      isExpired: false,
      canConfirm: false,
      disabledReason: '请先生成差异预览后再确认写入。',
    };
  }
  const diff = preview.diff ?? [];
  const protectedCount = diff.filter(item => item.protectedByManual || item.action === 'conflict').length;
  const writableCount = diff.length - protectedCount;
  const hasEmptyDiff = diff.length === 0;
  const hasProtectedConflict = protectedCount > 0;
  const isExpired = isDiffPreviewExpired(preview, nowMs);
  const canConfirm = !hasEmptyDiff && !hasProtectedConflict && !isExpired;

  let disabledReason = '';
  if (isExpired) {
    disabledReason = '当前预览已过期，请重新生成预览核对最新差异后再提交。';
  } else if (hasEmptyDiff) {
    disabledReason = '当前提交内容与现有数据一致，没有需要写入的改动。';
  } else if (hasProtectedConflict) {
    disabledReason = `有 ${protectedCount} 项属于人工维护字段（只读不可覆盖），请移除冲突项后再确认写入。`;
  }

  return {
    totalCount: diff.length,
    writableCount,
    protectedCount,
    hasEmptyDiff,
    hasProtectedConflict,
    isExpired,
    canConfirm,
    disabledReason,
  };
}

export function buildPlanStepRePreviewRequest(
  plan: Pick<BotOrchestrationPlan, 'managerBotId'>,
  step: Pick<BotOrchestrationStep, 'input' | 'output'>,
): BotQuickActionRequest | null {
  const {input} = step;
  if (!plan.managerBotId || !input.specialistBotId || !input.objectId) return null;
  const changes = input.changes
    ? buildQuickActionChangesPayload(input.targetModule, input.changes)
    : {};
  if (Object.keys(changes).length === 0 && isStepDiffPreviewOutput(step.output)) {
    const allowed = new Set<string>(BOT_QUICK_FIELDS[input.targetModule]);
    for (const item of step.output.diff) {
      if (!allowed.has(item.field)) continue;
      const trimmed = item.after.trim();
      if (trimmed) changes[item.field] = trimmed;
    }
  }
  if (Object.keys(changes).length === 0) return null;
  const companyId =
    input.companyId ??
    (isStepDiffPreviewOutput(step.output) ? step.output.companyId : undefined);
  if (input.targetModule === 'kb' && !companyId) return null;
  return {
    managerBotId: plan.managerBotId,
    specialistBotId: input.specialistBotId,
    targetModule: input.targetModule,
    objectId: input.objectId,
    ...(companyId ? {companyId} : {}),
    changes,
  };
}

export interface QuickActionErrorView {
  kind: 'conflict' | 'forbidden' | 'error';
  message: string;
  needsRePreview: boolean;
}

export function classifyQuickActionError(err: unknown): QuickActionErrorView {
  if (err instanceof BotsRequestError) {
    if (err.status === 409) {
      return {
        kind: 'conflict',
        message: '底层记录刚刚发生变化或本次预览已过期，请重新生成预览核对最新差异后再提交。',
        needsRePreview: true,
      };
    }
    if (err.status === 403) {
      return {
        kind: 'forbidden',
        message: readableError(
          err.message,
          '当前 Bot 权限、角色或资料范围不允许执行该写入操作，请核对授权后再试。',
        ),
        needsRePreview: false,
      };
    }
  }
  return {
    kind: 'error',
    message: readableError(err instanceof Error ? err.message : '', '操作未完成，请稍后重试。'),
    needsRePreview: false,
  };
}

export function buildQuickActionChangesPayload(
  module: BotQuickModule,
  draftValues: Readonly<Record<string, string>>,
): Record<string, string> {
  const allowed = new Set<string>(BOT_QUICK_FIELDS[module]);
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(draftValues)) {
    if (!allowed.has(key)) continue;
    const trimmed = raw.trim();
    if (trimmed) out[key] = trimmed;
  }
  return out;
}

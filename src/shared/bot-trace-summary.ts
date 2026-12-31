import {
  getBotRoleTemplate,
  resolveBotRolePresetId,
  type BotRolePresetId,
  type BotStarterPrompt,
} from '../bot-role-templates.ts';
import type {BotMessageTrace, BotMessageTraceStep, BotProfile} from '../bot-types.ts';
import {formatVelaToolLabel} from '../bot-tools.ts';

export type StarterCardContext = {
  surface: 'workbench' | 'sidebar' | 'chat';
  bot?: Pick<BotProfile, 'presetKind' | 'roleTemplate'> | null;
  rolePresetId?: BotRolePresetId | null;
  scopeKey?: string | null;
  pathname?: string;
  threadTitle?: string;
};

const ROUTE_STARTERS: Record<string, readonly [BotStarterPrompt, BotStarterPrompt, BotStarterPrompt]> = {
  overview: [
    {
      id: 'route-overview-1',
      title: '汇总今日优先处理的客户',
      prompt: '帮我列出今天必须回复和即将超期的客户，按商机阶段给出处理顺序。',
    },
    {
      id: 'route-overview-2',
      title: '复盘本周商机推进漏斗',
      prompt: '分析当前各阶段商机分布，指出最容易推进成交的 3 个重点线索。',
    },
    {
      id: 'route-overview-3',
      title: '检查近 7 天沉默高意向买家',
      prompt: '找出近期没有互动的 A/B 档客户，给出各自合适的再次触达切入点。',
    },
  ],
  customers: [
    {
      id: 'route-customers-1',
      title: '筛选本周值得重点跟进客户',
      prompt: '结合客户档位与最近沟通记录，挑出本周优先推进的客户并列出跟进要点。',
    },
    {
      id: 'route-customers-2',
      title: '补齐客户需求与港口信息',
      prompt: '检查高意向客户档案里缺少采购周期、目的港或核心需求的记录，整理待补清单。',
    },
    {
      id: 'route-customers-3',
      title: '生成一轮沉默客户回访计划',
      prompt: '针对超过 7 天未回复的客户，按产品意向草拟差异化的跟进话术方向。',
    },
  ],
  orders: [
    {
      id: 'route-orders-1',
      title: '核对当前订单条款与缺项',
      prompt: '帮我检查当前订单的买方信息、贸易术语、付款方式与明细单价是否有遗漏。',
    },
    {
      id: 'route-orders-2',
      title: '交叉核验五联单证一致性',
      prompt: '对照报价单、合同、发票和箱单，排查数量、金额或抬头可能存在的不一致。',
    },
    {
      id: 'route-orders-3',
      title: '起草发给客户的单证确认说明',
      prompt: '根据当前订单内容，起草一段清晰礼貌的英文单证核对邮件供我发给客户。',
    },
  ],
  prospecting: [
    {
      id: 'route-prospecting-1',
      title: '拆解目标市场买家检索词',
      prompt: '结合我司主力产品，给出目标区域采购商常用的行业关键词与筛选条件。',
    },
    {
      id: 'route-prospecting-2',
      title: '复核潜客背调与匹配度',
      prompt: '帮我评估当前待筛潜客的进口匹配度，按优先联系顺序整理背调要点。',
    },
    {
      id: 'route-prospecting-3',
      title: '草拟首封开发信与跟进节奏',
      prompt: '为高匹配潜客起草一封克制自然的首封开发信草稿，并建议第 3 天和第 7 天跟进点。',
    },
  ],
  library: [
    {
      id: 'route-library-1',
      title: '对照产品库梳理主打卖点',
      prompt: '结合产品库规格和参考价，整理适合客户比价时用的核心卖点对照表。',
    },
    {
      id: 'route-library-2',
      title: '检查企业知识库规则缺口',
      prompt: '盘点当前知识库中的报价与交付口径，指出高频询盘还缺少哪些标准说明。',
    },
    {
      id: 'route-library-3',
      title: '校对常用外贸术语与译法',
      prompt: '检查高频产品品名和条款的中外文译法是否统一，标出容易产生歧义的表达。',
    },
  ],
};

function chatStarters(threadTitle?: string): readonly [BotStarterPrompt, BotStarterPrompt, BotStarterPrompt] {
  const target = threadTitle?.trim() ? `「${threadTitle.trim().slice(0, 20)}」` : '当前客户';
  return [
    {
      id: 'chat-starter-1',
      title: '提炼客户核心诉求与疑虑',
      prompt: `帮我总结${target}在这段对话里的核心需求、关注的规格价格与还没打消的顾虑。`,
    },
    {
      id: 'chat-starter-2',
      title: '起草一版专业稳妥的回复',
      prompt: `结合企业知识库口径，为${target}起草一版清晰自然的双语回复草稿，推进下一步确认。`,
    },
    {
      id: 'chat-starter-3',
      title: '检查是否具备出报价单条件',
      prompt: `核对${target}已给出的型号、数量、贸易术语与目的港，列出出正式报价前还需补问的条目。`,
    },
  ];
}

export function resolveStarterCards(
  ctx: StarterCardContext,
): readonly [BotStarterPrompt, BotStarterPrompt, BotStarterPrompt] {
  if (ctx.surface === 'chat') {
    return chatStarters(ctx.threadTitle);
  }
  if (ctx.surface === 'workbench') {
    const presetId = ctx.rolePresetId ?? resolveBotRolePresetId(ctx.bot) ?? 'crm_master';
    const template = getBotRoleTemplate(presetId) ?? getBotRoleTemplate('crm_master')!;
    return template.starterPrompts;
  }
  const scope = (ctx.scopeKey || '').toLowerCase();
  const path = (ctx.pathname || '').toLowerCase();
  if (scope.startsWith('prospecting:') || path.startsWith('/prospecting')) return ROUTE_STARTERS.prospecting;
  if (scope.startsWith('order:') || scope === 'page:records' || scope === 'page:new-order' || scope === 'page:templates' || path.startsWith('/orders') || path.startsWith('/records')) {
    return ROUTE_STARTERS.orders;
  }
  if (scope.startsWith('customer:') || scope === 'page:customers' || path.startsWith('/customers') || path.startsWith('/itineraries')) {
    return ROUTE_STARTERS.customers;
  }
  if (scope.startsWith('product:') || scope.startsWith('kb:') || scope.startsWith('glossary:') || scope === 'page:library' || path.startsWith('/library') || path.startsWith('/knowledge') || path.startsWith('/glossary')) {
    return ROUTE_STARTERS.library;
  }
  return ROUTE_STARTERS.overview;
}

export interface ExecutionTraceSummary {
  headline: string;
  stepCount: number;
  kbHitCount: number;
  hasError: boolean;
  running: boolean;
  durationText: string;
  steps: BotMessageTraceStep[];
}

function isKbStep(step: Pick<BotMessageTraceStep, 'name' | 'label'>): boolean {
  return /\bkb\b|knowledge|知识库|quote_row/i.test(`${step.name} ${step.label}`);
}

export function formatTraceDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  if (ms < 1000) return `${Math.max(100, Math.round(ms))}ms`;
  const sec = ms / 1000;
  return sec < 10 ? `${sec.toFixed(1)}s` : `${Math.round(sec)}s`;
}

export function traceStepDurationMs(step: BotMessageTraceStep): number {
  const start = Date.parse(step.startedAt);
  const end = step.finishedAt ? Date.parse(step.finishedAt) : NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
  return end - start;
}

export function summarizeExecutionTrace(input: {
  trace?: BotMessageTrace | null;
  liveSteps?: readonly BotMessageTraceStep[] | null;
  liveStatus?: string;
}): ExecutionTraceSummary | null {
  const steps = input.trace?.steps?.length
    ? input.trace.steps
    : input.liveSteps?.length
      ? [...input.liveSteps]
      : [];
  if (!steps.length) return null;

  const runningStep = [...steps].reverse().find(s => s.status === 'running') ?? null;
  const completedCount = steps.filter(s => s.status === 'done').length;
  const errorCount = steps.filter(s => s.status === 'error').length;
  const kbHitCount = steps.filter(isKbStep).length;

  let totalMs = 0;
  const starts = steps.map(s => Date.parse(s.startedAt)).filter(Number.isFinite);
  const ends = steps.map(s => (s.finishedAt ? Date.parse(s.finishedAt) : NaN)).filter(Number.isFinite);
  if (starts.length && ends.length) {
    totalMs = Math.max(0, Math.max(...ends) - Math.min(...starts));
  }
  const durationText = formatTraceDurationMs(totalMs);

  const parts: string[] = [];
  if (runningStep) {
    const label = runningStep.label || formatVelaToolLabel(runningStep.name);
    parts.push(`正在${label}`);
    if (completedCount > 0) parts.push(`已完成 ${completedCount} 步`);
  } else {
    parts.push(`已执行 ${steps.length} 步`);
    if (kbHitCount > 0) parts.push(`查知识库 ${kbHitCount} 次`);
    if (errorCount > 0) parts.push(`${errorCount} 步异常`);
    if (durationText) parts.push(durationText);
  }

  return {
    headline: parts.join(' · '),
    stepCount: steps.length,
    kbHitCount,
    hasError: errorCount > 0,
    running: Boolean(runningStep),
    durationText,
    steps,
  };
}

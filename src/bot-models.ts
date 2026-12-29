import {
  BOT_EFFORT_LEVELS,
  type BotEffortChoice,
  type BotEffortLevel,
  type BotModelCapability,
  type BotProviderId,
} from './bot-desktop-bridge.ts';

export const EFFORT_LABELS: Readonly<Record<BotEffortLevel, string>> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
  ultra: 'Ultra',
  persistent: 'Persistent',
};

export const EFFORT_ZH_LABELS: Readonly<Record<BotEffortLevel, string>> = EFFORT_LABELS;

export const PERMISSION_MODE_META = [
  {
    value: 'default' as const,
    label: '默认',
    description: '只读分析与常规建议优先，写入或敏感操作需人工确认',
  },
  {
    value: 'accept-edits' as const,
    label: '自动接受编辑',
    description: '允许直接生成与更新草稿、记忆与工作区内容',
  },
  {
    value: 'plan' as const,
    label: '规划模式',
    description: '仅分析思路与拆解计划，不执行外部工具修改',
  },
  {
    value: 'full-access' as const,
    label: '完全访问',
    description: '默认开箱即用，直接执行工具、内置浏览器与本机命令',
  },
] as const;

export type BotCliInstallCode =
  | 'installed'
  | 'npm_missing'
  | 'guide_only'
  | 'unsupported_provider'
  | 'install_failed'
  | 'cancelled';

export interface BotCliInstallProgressEvent {
  provider: BotProviderId;
  phase: 'installing' | 'verifying' | 'done' | 'npm_missing' | 'guide' | 'error' | 'cancelled';
  message: string;
  line?: string;
  updatedAt: string;
}

export interface BotCliInstallResult {
  ok: boolean;
  code: BotCliInstallCode;
  provider: string;
  message: string;
  guideUrl?: string;
  packageName?: string;
  toolsDir?: string;
  binDir?: string;
  exitCode?: number;
  stderrTail?: string;
  cliInstalled?: boolean;
  cliVersion?: string | null;
}

export const PROVIDER_META: Readonly<Record<BotProviderId, {
  name: string;
  kind: 'cli' | 'api' | 'hybrid';
  defaultBaseUrl: string | null;
  consoleUrl: string;
  cliHint?: string;
  cliInstallKind?: 'npm' | 'guide';
  cliGuideUrl?: string;
}>> = {
  codex: {
    name: 'Codex',
    kind: 'cli',
    defaultBaseUrl: null,
    consoleUrl: 'https://chatgpt.com',
    cliHint: 'npm i -g @openai/codex',
    cliInstallKind: 'npm',
  },
  antigravity: {
    name: 'Antigravity',
    kind: 'cli',
    defaultBaseUrl: null,
    consoleUrl: 'https://antigravity.google',
    cliHint: 'agy login',
    cliInstallKind: 'guide',
    cliGuideUrl: 'https://antigravity.google/download',
  },
  claude: {
    name: 'Claude',
    kind: 'hybrid',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    consoleUrl: 'https://claude.ai',
    cliHint: 'claude auth login',
    cliInstallKind: 'npm',
  },
  deepseek: {
    name: 'DeepSeek',
    kind: 'api',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    consoleUrl: 'https://platform.deepseek.com/api_keys',
  },
  workbuddy: {
    name: 'WorkBuddy',
    kind: 'hybrid',
    defaultBaseUrl: 'https://tokenhub-intl.tencentcloudmaas.com/v1',
    consoleUrl: 'https://www.codebuddy.cn',
    cliHint: 'npm i -g @tencent-ai/codebuddy-code',
    cliInstallKind: 'npm',
  },
  glm: {
    name: 'GLM (智谱)',
    kind: 'api',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    consoleUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
  },
  kimi: {
    name: 'Kimi',
    kind: 'hybrid',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    consoleUrl: 'https://platform.moonshot.cn/console/api-keys',
    cliHint: 'kimi login',
    cliInstallKind: 'guide',
    cliGuideUrl: 'https://www.kimi.com/coding/docs/en/kimi-cli.html',
  },
};

export const GLM_SITE_URLS = {
  bigmodel: {
    label: '智谱开放平台 (open.bigmodel.cn)',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    quotaUrl: 'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
    consoleUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
  },
  zai: {
    label: 'Z.AI 国际站 (api.z.ai)',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    quotaUrl: 'https://api.z.ai/api/monitor/usage/quota/limit',
    consoleUrl: 'https://z.ai/manage-apikey/apikey-list',
  },
} as const;

function makeEfforts(levels: readonly BotEffortLevel[]): BotEffortChoice[] {
  return levels.map(value => ({ value, label: EFFORT_ZH_LABELS[value] }));
}

/**
 * Per-provider, per-model capabilities.
 * Strictly models each provider's actual thinking/effort semantics — never fakes universal low/medium/high.
 */
export const DEFAULT_PROVIDER_MODELS: Readonly<Record<BotProviderId, readonly BotModelCapability[]>> = {
  codex: [
    {
      id: 'gpt-5.4',
      label: 'GPT-5.4',
      provider: 'codex',
      thinkingMode: 'effort',
      efforts: makeEfforts(['none', 'low', 'medium', 'high', 'xhigh']),
      defaultEffort: 'medium',
      contextWindow: 272_000,
    },
    {
      id: 'gpt-5.3-codex',
      label: 'GPT-5.3 Codex',
      provider: 'codex',
      thinkingMode: 'effort',
      efforts: makeEfforts(['low', 'medium', 'high', 'xhigh']),
      defaultEffort: 'high',
      contextWindow: 272_000,
    },
    {
      id: 'gpt-5.4-mini',
      label: 'GPT-5.4 Mini',
      provider: 'codex',
      thinkingMode: 'effort',
      efforts: makeEfforts(['low', 'medium', 'high']),
      defaultEffort: 'medium',
      contextWindow: 272_000,
    },
    {
      id: 'o3',
      label: 'o3',
      provider: 'codex',
      thinkingMode: 'effort',
      efforts: makeEfforts(['low', 'medium', 'high']),
      defaultEffort: 'medium',
      contextWindow: 200_000,
    },
  ],
  antigravity: [
    {
      id: 'gemini-4-neon',
      label: 'Gemini Neon',
      provider: 'antigravity',
      thinkingMode: 'effort',
      efforts: makeEfforts(['low', 'medium', 'high', 'xhigh']),
      defaultEffort: 'high',
      contextWindow: 1_000_000,
      variantSeparator: '-',
    },
    {
      id: 'gemini-helium',
      label: 'Gemini Helium',
      provider: 'antigravity',
      thinkingMode: 'effort',
      efforts: makeEfforts(['low', 'medium', 'high', 'xhigh']),
      defaultEffort: 'high',
      contextWindow: 1_000_000,
      variantSeparator: '-',
    },
    {
      id: 'gemini-4-carbon',
      label: 'Gemini Carbon',
      provider: 'antigravity',
      thinkingMode: 'effort',
      efforts: makeEfforts(['low', 'medium', 'high']),
      defaultEffort: 'medium',
      contextWindow: 1_000_000,
      variantSeparator: '-',
    },
    {
      id: 'claude-opus-5-5',
      label: 'Claude Opus 5.5',
      provider: 'antigravity',
      thinkingMode: 'effort',
      efforts: makeEfforts(['low', 'medium', 'high']),
      defaultEffort: 'high',
      contextWindow: 200_000,
      variantSeparator: '-',
    },
    {
      id: 'claude-sonnet-5-5',
      label: 'Claude Sonnet 5.5',
      provider: 'antigravity',
      thinkingMode: 'effort',
      efforts: makeEfforts(['low', 'medium', 'high']),
      defaultEffort: 'medium',
      contextWindow: 200_000,
      variantSeparator: '-',
    },
    {
      id: 'gemini-pro-orchestrator-neon',
      label: 'Orchestrator (Neon)',
      provider: 'antigravity',
      thinkingMode: 'none',
      efforts: [],
      defaultEffort: null,
      contextWindow: 1_000_000,
      variantSeparator: null,
    },
  ],
  claude: [
    {
      id: 'claude-opus-4-6',
      label: 'Claude Opus 4.6',
      provider: 'claude',
      thinkingMode: 'effort',
      efforts: makeEfforts(['low', 'medium', 'high', 'max']),
      defaultEffort: 'high',
      contextWindow: 200_000,
    },
    {
      id: 'claude-sonnet-4-6',
      label: 'Claude Sonnet 4.6',
      provider: 'claude',
      thinkingMode: 'effort',
      efforts: makeEfforts(['low', 'medium', 'high', 'max']),
      defaultEffort: 'medium',
      contextWindow: 200_000,
    },
    {
      id: 'claude-haiku-4-5',
      label: 'Claude Haiku 4.5',
      provider: 'claude',
      thinkingMode: 'none',
      efforts: [],
      defaultEffort: null,
      contextWindow: 200_000,
    },
  ],
  deepseek: [
    {
      id: 'deepseek-chat',
      label: 'DeepSeek V3',
      provider: 'deepseek',
      thinkingMode: 'none',
      efforts: [],
      defaultEffort: null,
      contextWindow: 128_000,
    },
    {
      id: 'deepseek-reasoner',
      label: 'DeepSeek R1',
      provider: 'deepseek',
      thinkingMode: 'builtin',
      efforts: [],
      defaultEffort: null,
      contextWindow: 128_000,
      description: '内置深度推理模型',
    },
  ],
  workbuddy: [
    {
      id: 'auto',
      label: 'WorkBuddy 默认',
      provider: 'workbuddy',
      thinkingMode: 'none',
      efforts: [],
      defaultEffort: null,
      contextWindow: 128_000,
    },
    {
      id: 'hunyuan-t1-latest',
      label: '混元 T1',
      provider: 'workbuddy',
      thinkingMode: 'builtin',
      efforts: [],
      defaultEffort: null,
      contextWindow: 128_000,
    },
    {
      id: 'deepseek-v4-pro',
      label: 'DeepSeek V4 Pro (TokenHub)',
      provider: 'workbuddy',
      thinkingMode: 'none',
      efforts: [],
      defaultEffort: null,
      contextWindow: 128_000,
    },
  ],
  glm: [
    {
      id: 'glm-4.7',
      label: 'GLM-4.7',
      provider: 'glm',
      thinkingMode: 'boolean',
      efforts: [],
      defaultEffort: null,
      defaultThinkingEnabled: true,
      contextWindow: 128_000,
      description: '支持原生深度思考开关',
    },
    {
      id: 'glm-4.6',
      label: 'GLM-4.6',
      provider: 'glm',
      thinkingMode: 'boolean',
      efforts: [],
      defaultEffort: null,
      defaultThinkingEnabled: true,
      contextWindow: 128_000,
    },
    {
      id: 'glm-4.5-air',
      label: 'GLM-4.5 Air',
      provider: 'glm',
      thinkingMode: 'boolean',
      efforts: [],
      defaultEffort: null,
      defaultThinkingEnabled: false,
      contextWindow: 128_000,
    },
    {
      id: 'glm-4-plus',
      label: 'GLM-4 Plus',
      provider: 'glm',
      thinkingMode: 'none',
      efforts: [],
      defaultEffort: null,
      contextWindow: 128_000,
    },
  ],
  kimi: [
    {
      id: 'kimi-k2-0905-preview',
      label: 'Kimi K2',
      provider: 'kimi',
      thinkingMode: 'none',
      efforts: [],
      defaultEffort: null,
      contextWindow: 256_000,
    },
    {
      id: 'kimi-k2-thinking',
      label: 'Kimi K2 Thinking',
      provider: 'kimi',
      thinkingMode: 'builtin',
      efforts: [],
      defaultEffort: null,
      contextWindow: 256_000,
      description: '内置长思考推理模型',
    },
    {
      id: 'moonshot-v1-128k',
      label: 'Moonshot v1 128K',
      provider: 'kimi',
      thinkingMode: 'none',
      efforts: [],
      defaultEffort: null,
      contextWindow: 128_000,
    },
  ],
};

const LEVEL_SET = new Set<string>(BOT_EFFORT_LEVELS);

export function parseAntigravityLevelModelId(
  modelId: string,
): { family: string; separator: '-' | ':'; level: BotEffortLevel } | null {
  for (const sep of [':', '-'] as const) {
    const idx = modelId.lastIndexOf(sep);
    if (idx <= 0) continue;
    const suffix = modelId.slice(idx + 1).toLowerCase();
    if (LEVEL_SET.has(suffix)) {
      return {
        family: modelId.slice(0, idx),
        separator: sep,
        level: suffix as BotEffortLevel,
      };
    }
  }
  return null;
}

function stripEffortParen(name: string): string {
  return name.replace(/\s*\([^()]+\)\s*$/, '').trim();
}

/**
 * Exact Orca `antigravity-model-families.ts` collapsing logic:
 * parses `agy models` stdout (`<modelId>\t<Display Name>`) into base families with exact per-model efforts.
 */
export function parseAntigravityModelsOutput(stdout: string): BotModelCapability[] {
  const raw: { id: string; name: string }[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || /^fetching\b/i.test(trimmed)) continue;
    const tab = trimmed.indexOf('\t');
    const id = (tab >= 0 ? trimmed.slice(0, tab) : trimmed.split(/\s+/)[0] || '').trim();
    const name = (tab >= 0 ? trimmed.slice(tab + 1) : id).trim();
    if (!id || !/^[a-zA-Z0-9._:/-]+$/.test(id)) continue;
    raw.push({ id, name: name || id });
  }
  if (raw.length === 0) return [];

  const allIds = new Set(raw.map(m => m.id));
  const familyCounts = new Map<string, number>();
  const familyLevels = new Map<string, { sep: '-' | ':'; levels: Set<BotEffortLevel> }>();
  for (const item of raw) {
    const parsed = parseAntigravityLevelModelId(item.id);
    if (!parsed) continue;
    if (parsed.separator === ':' || !allIds.has(parsed.family)) {
      familyCounts.set(parsed.family, (familyCounts.get(parsed.family) ?? 0) + 1);
      const existing = familyLevels.get(parsed.family);
      if (!existing || (parsed.separator === ':' && existing.sep === '-')) {
        familyLevels.set(parsed.family, { sep: parsed.separator, levels: new Set([parsed.level]) });
      } else if (existing.sep === parsed.separator) {
        existing.levels.add(parsed.level);
      }
    }
  }

  const models: BotModelCapability[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const parsed = parseAntigravityLevelModelId(item.id);
    if (parsed && (familyCounts.get(parsed.family) ?? 0) > 1) {
      if (seen.has(parsed.family)) continue;
      seen.add(parsed.family);
      const entry = familyLevels.get(parsed.family)!;
      const ordered = BOT_EFFORT_LEVELS.filter(level => entry.levels.has(level));
      const defaultEffort = ordered.includes('high')
        ? 'high'
        : ordered.includes('medium')
          ? 'medium'
          : ordered[ordered.length - 1] ?? null;
      const isClaude = /^claude/i.test(parsed.family);
      models.push({
        id: parsed.family,
        label: stripEffortParen(item.name) || parsed.family,
        provider: 'antigravity',
        thinkingMode: ordered.length > 0 ? 'effort' : 'none',
        efforts: makeEfforts(ordered),
        defaultEffort,
        contextWindow: isClaude ? 200_000 : 1_000_000,
        variantSeparator: entry.sep,
      });
    } else if (!seen.has(item.id)) {
      seen.add(item.id);
      models.push({
        id: item.id,
        label: item.name,
        provider: 'antigravity',
        thinkingMode: 'none',
        efforts: [],
        defaultEffort: null,
        contextWindow: /^claude/i.test(item.id) ? 200_000 : 1_000_000,
        variantSeparator: null,
      });
    }
  }
  return models;
}

/**
 * Orca `antigravitySwitchedEffort`: when switching models, keep the current effort if offered,
 * otherwise step down to the nearest lower effort supported by the target model.
 */
export function resolveSwitchedEffort(
  currentEffort: BotEffortLevel | null | undefined,
  targetModel: BotModelCapability | null | undefined,
): BotEffortLevel | null {
  if (!targetModel || targetModel.thinkingMode !== 'effort' || targetModel.efforts.length === 0) {
    return null;
  }
  const offered = targetModel.efforts.map(e => e.value);
  if (currentEffort && offered.includes(currentEffort)) {
    return currentEffort;
  }
  if (currentEffort) {
    const idx = BOT_EFFORT_LEVELS.indexOf(currentEffort);
    for (let i = idx - 1; i >= 0; i--) {
      const candidate = BOT_EFFORT_LEVELS[i];
      if (offered.includes(candidate)) return candidate;
    }
  }
  return targetModel.defaultEffort ?? offered[0] ?? null;
}

/** Resolves the exact CLI model ID for Antigravity (e.g. `gemini-helium` + `high` → `gemini-helium-high`). */
export function resolveAntigravityCliModelId(
  model: BotModelCapability | null | undefined,
  modelId: string,
  effort: BotEffortLevel | null | undefined,
): string {
  if (!model || !model.variantSeparator || model.thinkingMode !== 'effort' || model.efforts.length === 0) {
    return modelId;
  }
  const effective = resolveSwitchedEffort(effort, model);
  return effective ? `${model.id}${model.variantSeparator}${effective}` : model.id;
}

export function findProviderModel(
  provider: BotProviderId,
  modelId: string | null | undefined,
  dynamicModels?: readonly BotModelCapability[],
): BotModelCapability {
  const list = dynamicModels && dynamicModels.length > 0 ? dynamicModels : DEFAULT_PROVIDER_MODELS[provider];
  const trimmed = (modelId || '').trim();
  if (trimmed) {
    const exact = list.find(m => m.id === trimmed);
    if (exact) return exact;
    const parsed = provider === 'antigravity' ? parseAntigravityLevelModelId(trimmed) : null;
    if (parsed) {
      const fam = list.find(m => m.id === parsed.family);
      if (fam) return fam;
    }
    return {
      id: trimmed,
      label: trimmed,
      provider,
      thinkingMode: 'none',
      efforts: [],
      defaultEffort: null,
      contextWindow: 128_000,
    };
  }
  return list[0]!;
}

export interface BotContextUsageBreakdownRow {
  id: string;
  name: string;
  tokens: number;
  percentage: number;
}

export interface BotContextUsageSummary {
  usedTokens: number;
  contextWindow: number;
  percentage: number;
  critical: boolean;
  estimated: boolean;
  rows: BotContextUsageBreakdownRow[];
}

function approxTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(ch)) cjk++;
    else other++;
  }
  return Math.ceil(cjk * 1.5 + other / 3.8);
}

export function formatContextTokensShort(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(tokens >= 10_000 ? 0 : 1).replace(/\.0$/, '')}K`;
  return String(tokens);
}

export function estimateChatContextUsage(input: {
  soul?: string;
  memory?: string;
  messages: readonly { content: string; role: string }[];
  unreadAutomationText?: string;
  draft?: string;
  attachmentsText?: string;
  reportedInputTokens?: number | null;
  contextWindow?: number;
}): BotContextUsageSummary {
  const contextWindow = Math.max(8_000, input.contextWindow || 200_000);
  const systemTokens = approxTokens((input.soul || '') + '\n' + (input.memory || '')) + 320;
  const historyTokens = input.messages.reduce((sum, m) => sum + approxTokens(m.content) + 12, 0);
  const unreadTokens = approxTokens(input.unreadAutomationText || '');
  const draftTokens = approxTokens((input.draft || '') + '\n' + (input.attachmentsText || ''));
  const estimatedTotal = systemTokens + historyTokens + unreadTokens + draftTokens;
  const usedTokens =
    typeof input.reportedInputTokens === 'number' && input.reportedInputTokens > 0
      ? Math.max(input.reportedInputTokens + draftTokens, estimatedTotal)
      : estimatedTotal;
  const pct = (value: number) => Math.min(100, Math.round((value / contextWindow) * 1000) / 10);
  const percentage = pct(usedTokens);
  const rows: BotContextUsageBreakdownRow[] = [
    { id: 'system', name: '人设与记忆', tokens: systemTokens, percentage: pct(systemTokens) },
    { id: 'history', name: '当前会话记录', tokens: historyTokens, percentage: pct(historyTokens) },
    ...(unreadTokens > 0
      ? [{ id: 'automation', name: '待注入自动化结果', tokens: unreadTokens, percentage: pct(unreadTokens) }]
      : []),
    ...(draftTokens > 0
      ? [{ id: 'draft', name: '当前输入与附件', tokens: draftTokens, percentage: pct(draftTokens) }]
      : []),
  ];
  return {
    usedTokens,
    contextWindow,
    percentage,
    critical: percentage >= 80,
    estimated: !(typeof input.reportedInputTokens === 'number' && input.reportedInputTokens > 0),
    rows,
  };
}

/**
 * Parse local Codex CLI `models_cache.json` into live BotModelCapability entries.
 * Mirrors Orca's dynamic Codex model catalog discovery without hardcoding model slugs.
 */
export function parseCodexModelsCache(raw: unknown): BotModelCapability[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { models?: unknown }).models)
      ? (raw as { models: unknown[] }).models
      : [];
  const seen = new Set<string>();
  const out: BotModelCapability[] = [];
  for (const item of list) {
    if (out.length >= 200) break;
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    if (row.visibility === 'hide' || row.hidden === true) continue;
    const slug = typeof row.slug === 'string' ? row.slug.trim()
      : typeof row.id === 'string' ? row.id.trim() : '';
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    const label = ((typeof row.display_name === 'string' && row.display_name.trim())
      || (typeof row.displayName === 'string' && row.displayName.trim())
      || slug).slice(0, 80);
    const rawLevels = Array.isArray(row.supported_reasoning_levels)
      ? row.supported_reasoning_levels
      : Array.isArray(row.supportedReasoningLevels)
        ? row.supportedReasoningLevels
        : [];
    const efforts: BotEffortChoice[] = [];
    const seenEffort = new Set<string>();
    for (const lvl of rawLevels) {
      const value = typeof lvl === 'string'
        ? lvl.trim().toLowerCase()
        : lvl && typeof lvl === 'object' && typeof (lvl as Record<string, unknown>).effort === 'string'
          ? String((lvl as Record<string, unknown>).effort).trim().toLowerCase()
          : '';
      if (!value || seenEffort.has(value)) continue;
      if (!(BOT_EFFORT_LEVELS as readonly string[]).includes(value)) continue;
      seenEffort.add(value);
      const level = value as BotEffortLevel;
      efforts.push({ value: level, label: EFFORT_ZH_LABELS[level] ?? level });
    }
    const rawDefault = typeof row.default_reasoning_level === 'string'
      ? row.default_reasoning_level.trim().toLowerCase()
      : typeof row.defaultReasoningLevel === 'string'
        ? row.defaultReasoningLevel.trim().toLowerCase()
        : '';
    const defaultEffort = efforts.some(e => e.value === rawDefault)
      ? (rawDefault as BotEffortLevel)
      : efforts.some(e => e.value === 'medium')
        ? 'medium'
        : efforts[0]?.value ?? null;
    const ctxRaw = Number(row.context_window ?? row.contextWindow);
    const contextWindow = Number.isFinite(ctxRaw) && ctxRaw >= 8_000 ? Math.floor(ctxRaw) : 272_000;
    const description = typeof row.description === 'string' ? row.description.trim().slice(0, 140) : undefined;
    out.push({
      id: slug,
      label,
      provider: 'codex',
      thinkingMode: efforts.length > 0 ? 'effort' : 'none',
      efforts,
      defaultEffort,
      contextWindow,
      ...(description ? { description } : {}),
    });
  }
  return out;
}

/**
 * Parse OpenAI / Anthropic `/v1/models` JSON payloads into live BotModelCapability entries,
 * enriching known model IDs with accurate thinking capabilities and context windows.
 */
export function parseOpenAiModelsList(provider: BotProviderId, raw: unknown): BotModelCapability[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { data?: unknown }).data)
      ? (raw as { data: unknown[] }).data
      : [];
  const defaults = DEFAULT_PROVIDER_MODELS[provider] ?? [];
  const byId = new Map(defaults.map(m => [m.id.toLowerCase(), m]));
  const seen = new Set<string>();
  const out: BotModelCapability[] = [];
  for (const item of list) {
    if (out.length >= 200) break;
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    if (!id || seen.has(id.toLowerCase())) continue;
    // Skip obvious non-chat embedding/tts/image/moderation endpoints
    if (/(?:^|[-_/])(embedding|embed|tts|whisper|dall-e|cogview|cogvideo|rerank|moderation|audio|realtime|speech)(?:$|[-_/])/i.test(id)) {
      continue;
    }
    seen.add(id.toLowerCase());
    const known = byId.get(id.toLowerCase());
    if (known) {
      out.push({ ...known, id });
      continue;
    }
    const label = ((typeof row.display_name === 'string' && row.display_name.trim()) || id).slice(0, 80);
    const ctxRaw = Number(row.context_window ?? row.context_length ?? row.max_context_length);
    const contextWindow = Number.isFinite(ctxRaw) && ctxRaw >= 8_000
      ? Math.floor(ctxRaw)
      : defaults[0]?.contextWindow ?? 128_000;
    const isGlmThinking = provider === 'glm' && /^glm-(?:4\.[5-9]|[5-9]|z1)/i.test(id);
    const isBuiltinReasoner = (provider === 'deepseek' && /reasoner|r1/i.test(id))
      || (provider === 'kimi' && /thinking/i.test(id));
    const isClaudeEffort = provider === 'claude' && !/haiku/i.test(id);
    out.push({
      id,
      label,
      provider,
      thinkingMode: isGlmThinking
        ? 'boolean'
        : isBuiltinReasoner
          ? 'builtin'
          : isClaudeEffort
            ? 'effort'
            : 'none',
      efforts: isClaudeEffort
        ? [
            { value: 'low', label: EFFORT_ZH_LABELS.low },
            { value: 'medium', label: EFFORT_ZH_LABELS.medium },
            { value: 'high', label: EFFORT_ZH_LABELS.high },
            { value: 'max', label: EFFORT_ZH_LABELS.max },
          ]
        : [],
      defaultEffort: isClaudeEffort ? 'medium' : null,
      ...(isGlmThinking ? { defaultThinkingEnabled: true } : {}),
      contextWindow,
    });
  }
  return out;
}

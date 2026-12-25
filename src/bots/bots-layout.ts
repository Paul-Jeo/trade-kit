import {
  BOT_CORE_MODULE_KEYS,
  FULL_ACCESS_BOT_CORE_GRANTS,
  cloneBotCoreGrants,
  normalizeBotCoreGrants,
  type BotCoreGrantsV2,
  type BotCoreModuleKey,
} from '../bot-grants.ts';
import {
  BOT_TIME_ZONE,
  isValidBotLocalTime,
  type BotAttachmentMode,
  type BotAutomation,
  type BotChatMessage,
  type BotDecisionKind,
  type BotJobStatus,
  type BotLookAroundEvery,
  type BotPolicy,
  type BotReviewItem,
  type BotReviewProfileHints,
  type BotReviewThreadGroup,
  type BotRunState,
  type BotRunTrigger,
  type ChatSilentActivationPolicy,
  type ChatTakeoverDeliveryChannel,
  type ChatTakeoverMode,
  type ChatTakeoverPolicy,
} from '../bot-types.ts';
import type {
  BotChatAttachmentInput,
  BotPermissionMode,
  BotProviderAccountInfo,
  BotProviderAccountUsage,
  BotProviderId,
} from '../bot-desktop-bridge.ts';
import type {BotPriorMessage} from '../shared/bot-desktop-client.ts';
import type {ChatPlatform} from '../chat-types.ts';

export const BOTS_LEFT_PANE_WIDTH = 220;
export const BOTS_RIGHT_PANE_WIDTH = 312;
export const BOTS_CENTER_MIN_WIDTH = 560;
export const BOTS_DESKTOP_HORIZONTAL_PADDING = 32;
export const BOTS_MOBILE_HORIZONTAL_PADDING = 24;
export const BOTS_THREE_PANE_DIVIDERS = 2;
export const BOTS_TWO_PANE_DIVIDERS = 1;

export const BOTS_THREE_PANE_MIN_WIDTH =
  BOTS_LEFT_PANE_WIDTH +
  BOTS_CENTER_MIN_WIDTH +
  BOTS_RIGHT_PANE_WIDTH +
  BOTS_DESKTOP_HORIZONTAL_PADDING +
  BOTS_THREE_PANE_DIVIDERS; // 1126

export const BOTS_TWO_PANE_MIN_WIDTH =
  BOTS_LEFT_PANE_WIDTH +
  BOTS_CENTER_MIN_WIDTH +
  BOTS_DESKTOP_HORIZONTAL_PADDING +
  BOTS_TWO_PANE_DIVIDERS; // 813

export const BOTS_SIDEBAR_EXPANDED_WIDTH = 224;
export const BOTS_SIDEBAR_COLLAPSED_WIDTH = 54;
export const BOTS_MOBILE_SHELL_MAX_WIDTH = 760;

export type BotsLayoutMode = 'three-pane' | 'two-pane-drawer' | 'single-column';
export type BotsDrawerSide = 'none' | 'left' | 'right';
export type BotsTone = 'ok' | 'warn' | 'danger' | 'muted';

export function resolveBotsLayoutMode(containerWidthPx: number): BotsLayoutMode {
  if (!Number.isFinite(containerWidthPx) || containerWidthPx < BOTS_TWO_PANE_MIN_WIDTH) {
    return 'single-column';
  }
  if (containerWidthPx < BOTS_THREE_PANE_MIN_WIDTH) {
    return 'two-pane-drawer';
  }
  return 'three-pane';
}

export function resolveActiveDrawerForLayout(
  layoutMode: BotsLayoutMode,
  currentDrawer: BotsDrawerSide,
): BotsDrawerSide {
  if (layoutMode === 'three-pane') return 'none';
  if (layoutMode === 'two-pane-drawer' && currentDrawer === 'left') return 'none';
  return currentDrawer;
}

export function estimateBotsViewportLayout({
  viewportWidthPx,
  sidebarCollapsed = false,
  scrollbarWidthPx = 0,
}: {
  viewportWidthPx: number;
  sidebarCollapsed?: boolean;
  scrollbarWidthPx?: number;
}): {
  containerWidthPx: number;
  mode: BotsLayoutMode;
  centerWidthPx: number;
} {
  const mobileShell = viewportWidthPx <= BOTS_MOBILE_SHELL_MAX_WIDTH;
  const sidebarOffset = mobileShell
    ? 0
    : (sidebarCollapsed ? BOTS_SIDEBAR_COLLAPSED_WIDTH : BOTS_SIDEBAR_EXPANDED_WIDTH);
  const containerWidthPx = Math.max(0, Math.floor(viewportWidthPx - sidebarOffset - scrollbarWidthPx));
  const mode = resolveBotsLayoutMode(containerWidthPx);
  let centerWidthPx: number;
  if (mode === 'three-pane') {
    centerWidthPx =
      containerWidthPx -
      BOTS_LEFT_PANE_WIDTH -
      BOTS_RIGHT_PANE_WIDTH -
      BOTS_DESKTOP_HORIZONTAL_PADDING -
      BOTS_THREE_PANE_DIVIDERS;
  } else if (mode === 'two-pane-drawer') {
    centerWidthPx =
      containerWidthPx -
      BOTS_LEFT_PANE_WIDTH -
      BOTS_DESKTOP_HORIZONTAL_PADDING -
      BOTS_TWO_PANE_DIVIDERS;
  } else {
    const pad = mobileShell ? BOTS_MOBILE_HORIZONTAL_PADDING : BOTS_DESKTOP_HORIZONTAL_PADDING;
    centerWidthPx = Math.max(0, containerWidthPx - pad);
  }
  return {containerWidthPx, mode, centerWidthPx};
}

export function filterReviewGroups(
  groups: readonly BotReviewThreadGroup[],
  rawQuery: string,
): BotReviewThreadGroup[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [...groups];
  return groups.filter(group => {
    if (group.customerName.toLowerCase().includes(query)) return true;
    if (group.peerName.toLowerCase().includes(query)) return true;
    if (describeBotPlatform(group.platform).toLowerCase().includes(query)) return true;
    return group.items.some(item => {
      if (item.tagSuggestion?.payload.tagLabel.toLowerCase().includes(query)) return true;
      if (item.tagSuggestion?.payload.reason.toLowerCase().includes(query)) return true;
      if (item.followupDraft?.summary.toLowerCase().includes(query)) return true;
      return false;
    });
  });
}

export function resolveVisibleReviewItems(
  groups: readonly BotReviewThreadGroup[],
  items: readonly BotReviewItem[],
  selectedGroupKey: string | null,
): BotReviewItem[] {
  if (!selectedGroupKey) {
    if (items.length > 0) return [...items];
    return groups.flatMap(g => g.items);
  }
  const group = groups.find(g => g.groupKey === selectedGroupKey);
  if (group) return [...group.items];
  return [];
}

export function describeBotPlatform(platform: ChatPlatform): string {
  if (platform === 'whatsapp') return 'WhatsApp';
  if (platform === 'zalo') return 'Zalo';
  return 'Meta Business';
}

export function describeBotTrigger(trigger: BotRunTrigger): string {
  return trigger === 'scheduled' ? '每日定时整理' : '手动立即整理';
}

export function describeBotRunState(state: BotRunState): {label: string; tone: BotsTone} {
  switch (state) {
    case 'waiting_device':
      return {label: '等待电脑在线', tone: 'warn'};
    case 'leased':
      return {label: '整理进行中', tone: 'warn'};
    case 'retry_wait':
      return {label: '稍后重试', tone: 'warn'};
    case 'completed':
      return {label: '已完成', tone: 'ok'};
    case 'skipped_no_change':
      return {label: '无新对话', tone: 'muted'};
    case 'needs_review':
      return {label: '需人工核对', tone: 'warn'};
    case 'failed':
      return {label: '未能完成', tone: 'danger'};
    case 'cancelled':
      return {label: '已取消', tone: 'muted'};
    case 'expired':
      return {label: '跨日未运行', tone: 'muted'};
  }
}

export function describeBotJobStatus(status: BotJobStatus): {label: string; tone: BotsTone} {
  switch (status) {
    case 'reserved':
      return {label: '准备中', tone: 'muted'};
    case 'prepared':
      return {label: '待分析', tone: 'muted'};
    case 'running':
      return {label: '分析中', tone: 'warn'};
    case 'completed':
      return {label: '已完成', tone: 'ok'};
    case 'failed':
      return {label: '未能完成', tone: 'danger'};
    case 'skipped_up_to_date':
      return {label: '无新变化', tone: 'muted'};
  }
}

export const BOT_PROFILE_HINT_LABELS: readonly {key: keyof BotReviewProfileHints; label: string}[] = [
  {key: 'needs', label: '客户需求'},
  {key: 'cityPort', label: '城市或港口'},
  {key: 'cycle', label: '采购周期'},
  {key: 'nextAction', label: '下一步动作'},
  {key: 'nextFollowup', label: '下次跟进日期'},
];

export function extractProfileHintEntries(
  hints: BotReviewProfileHints | undefined,
): {key: keyof BotReviewProfileHints; label: string; value: string}[] {
  if (!hints) return [];
  const entries: {key: keyof BotReviewProfileHints; label: string; value: string}[] = [];
  for (const item of BOT_PROFILE_HINT_LABELS) {
    const raw = hints[item.key];
    if (typeof raw === 'string' && raw.trim()) {
      entries.push({key: item.key, label: item.label, value: raw.trim()});
    }
  }
  return entries;
}

const UNCOVERED_SCOPE_COPY: Record<string, string> = {
  older_messages_truncated: '仅分析最近 80 条对话，较早记录未包含在内',
  messages_truncated: '部分超长消息已截断，完整内容请打开原单聊查看',
  attachments_disabled: '附件解析未开启，对话中的文件未纳入分析',
  attachments_truncated: '单次最多分析 6 份附件，其余文件未包含在内',
  attachment_oversized: '有超出体积上限的附件未解析',
  attachment_unsupported: '有暂不支持格式的附件未解析',
  attachment_failed: '部分附件未能读取，可稍后重试或人工查看',
  attachment_encrypted: '有加密文件未解析',
  quota_exhausted: '今日整理额度已用完，其余对话将留到下次处理',
};

export function describeUncoveredScopeItem(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (Object.prototype.hasOwnProperty.call(UNCOVERED_SCOPE_COPY, trimmed)) {
    return UNCOVERED_SCOPE_COPY[trimmed];
  }
  if (/[\u3400-\u9fff]/.test(trimmed)) return trimmed;
  return '部分对话或附件未纳入本次范围，建议打开原单聊核对';
}

export function formatShanghaiDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: BOT_TIME_ZONE,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return date.toLocaleString('zh-CN', {hour12: false});
  }
}

export interface BotPolicyDraftInput {
  enabled: boolean;
  localTime: string;
  accountIds: readonly string[];
  attachmentMode: BotAttachmentMode;
}

export function requiresConsentConfirmation(
  current: Pick<BotPolicy, 'enabled' | 'approvedAccounts' | 'attachmentMode'>,
  draft: Pick<BotPolicyDraftInput, 'enabled' | 'accountIds' | 'attachmentMode'>,
): boolean {
  if (!current.enabled && draft.enabled) return true;
  if (current.attachmentMode !== 'authorized' && draft.attachmentMode === 'authorized') return true;
  const currentSet = new Set(current.approvedAccounts.map(acc => acc.accountId));
  for (const id of draft.accountIds) {
    if (!currentSet.has(id)) return true;
  }
  return false;
}

export function isPolicyNarrowingOnly(
  current: Pick<BotPolicy, 'enabled' | 'localTime' | 'approvedAccounts' | 'attachmentMode'>,
  draft: BotPolicyDraftInput,
): boolean {
  if (requiresConsentConfirmation(current, draft)) return false;
  if (draft.localTime !== current.localTime) return false;
  return true;
}

export function listNewlyApprovedAccountIds(
  current: Pick<BotPolicy, 'approvedAccounts'>,
  draftAccountIds: readonly string[],
): string[] {
  const currentSet = new Set(current.approvedAccounts.map(acc => acc.accountId));
  return draftAccountIds.filter(id => !currentSet.has(id));
}

export function filterVisibleApprovedAccountIds(
  approvedAccounts: readonly {accountId: string}[],
  ownAccounts: readonly {id: string}[],
): string[] {
  const ownSet = new Set(ownAccounts.map(acc => acc.id));
  return approvedAccounts.map(acc => acc.accountId).filter(id => ownSet.has(id));
}

export function formatRelativeBotTime(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}分钟`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}小时`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay}天`;
  return formatShanghaiDateTime(iso);
}

export type UsageHealthTone = 'healthy' | 'warning' | 'urgent';

/** Resolves Orca-aligned remaining-quota health tone. */
export function resolveUsageHealthTone(remainingPercent: number): UsageHealthTone {
  const clamped = Math.max(0, Math.min(100, remainingPercent));
  if (clamped <= 10) return 'urgent';
  if (clamped <= 30) return 'warning';
  return 'healthy';
}

export function resolveAccountRemainingPercent(
  usage: BotProviderAccountUsage | null | undefined,
): number | null {
  if (!usage || usage.status !== 'ok') return null;
  if (typeof usage.remainingPercent === 'number' && Number.isFinite(usage.remainingPercent)) {
    return Math.max(0, Math.min(100, Math.round(usage.remainingPercent)));
  }
  if (typeof usage.usedPercent === 'number' && Number.isFinite(usage.usedPercent)) {
    return Math.max(0, Math.min(100, Math.round(100 - usage.usedPercent)));
  }
  return null;
}

export function formatPrepaidBalanceLabel(
  usage: BotProviderAccountUsage | null | undefined,
): string | null {
  if (!usage || usage.status !== 'ok' || !usage.prepaidBalances?.length) return null;
  const entry = usage.prepaidBalances[0];
  if (!entry || !Number.isFinite(entry.total)) return null;
  const code = (entry.currencyCode || '').toUpperCase();
  const sym = code === 'CNY' || code === 'RMB' ? '¥' : code === 'USD' ? '$' : `${code} `;
  return `余额 ${sym}${entry.total.toFixed(2)}`;
}

export function formatCooldownCountdown(
  cooldownUntil: string | null | undefined,
  nowMs = Date.now(),
): string | null {
  if (!cooldownUntil) return null;
  const ts = Date.parse(cooldownUntil);
  if (Number.isNaN(ts) || ts <= nowMs) return null;
  const remainSec = Math.ceil((ts - nowMs) / 1000);
  if (remainSec < 60) return `冷却中 · 约 ${remainSec} 秒后恢复`;
  const remainMin = Math.ceil(remainSec / 60);
  if (remainMin < 60) return `冷却中 · 约 ${remainMin} 分钟后恢复`;
  const remainHours = Math.ceil(remainMin / 60);
  return `冷却中 · 约 ${remainHours} 小时后恢复`;
}

export function formatShanghaiClockTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: BOT_TIME_ZONE,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return iso.slice(11, 16) || '';
  }
}

export type BotProviderAccountKind = BotProviderAccountInfo['kind'];

export function providerSupportsHostMcp(
  provider: BotProviderId,
  accountKind?: BotProviderAccountKind | null,
): boolean {
  if (provider === 'deepseek' || provider === 'glm') return false;
  if (accountKind === 'api_key') return false;
  return (
    provider === 'codex' ||
    provider === 'claude' ||
    provider === 'antigravity' ||
    provider === 'workbuddy' ||
    provider === 'kimi'
  );
}

export function providerSupportsCoreMcp(_provider: BotProviderId): boolean {
  return true;
}

export function describeProviderMcpSupport(
  provider: BotProviderId,
  accountKind?: BotProviderAccountKind | null,
): {
  hostMcp: boolean;
  coreMcpLabel: string;
  hostMcpNote: string;
  unavailableReason: string | null;
} {
  if (providerSupportsHostMcp(provider, accountKind)) {
    return {
      hostMcp: true,
      coreMcpLabel: '原生 MCP 通道',
      hostMcpNote: '支持同时挂载内置 vela-core 10 模块中台工具、内置浏览器与本机外部 MCP 服务器。',
      unavailableReason: null,
    };
  }
  if (accountKind === 'api_key' && (provider === 'kimi' || provider === 'claude' || provider === 'workbuddy')) {
    const cliName = provider === 'kimi' ? 'Kimi CLI' : provider === 'claude' ? 'Claude CLI' : 'WorkBuddy CLI';
    return {
      hostMcp: false,
      coreMcpLabel: 'API 工具循环',
      hostMcpNote: `当前使用 API 密钥账户，已通过 API 工具循环接入内置 vela-core 全部中台能力；如需外部本机 MCP 或本机命令行，请切换为 ${cliName} 账户。`,
      unavailableReason: `当前为 API 密钥账户，暂不挂载外部本机 MCP（切换为 ${cliName} 账户后可用）`,
    };
  }
  return {
    hostMcp: false,
    coreMcpLabel: 'API 工具循环',
    hostMcpNote: '支持通过 API 工具循环调用内置 vela-core 10 模块外贸中台；外部本机 MCP 需使用 Codex / Claude CLI / Antigravity / WorkBuddy CLI / Kimi CLI。',
    unavailableReason: '当前引擎为纯 API 模式，暂不挂载外部本机 MCP（已支持 vela-core 全模块工具循环）',
  };
}

export interface BotCoreModuleMeta {
  key: BotCoreModuleKey;
  label: string;
  desc: string;
  adminWriteOnly?: boolean;
}

export const BOT_CORE_MODULE_META: readonly BotCoreModuleMeta[] = [
  {key: 'overview', label: '生意概览', desc: '按页面同口径查看订单金额、商机阶段分布与工作台指标'},
  {key: 'crm', label: 'CRM 客户', desc: '客户档案、分档画像、标签、商机阶段与跟进时间线读写'},
  {key: 'orders', label: '订单单据', desc: '报价单、形式发票、合同、发票、装箱单读写与 PDF 导出'},
  {key: 'products', label: '产品库', desc: '产品 SKU、型号、规格、参考价查询与批量维护'},
  {key: 'glossary', label: '术语与译法', desc: '多语种固定译法与专业术语词典查询与维护'},
  {key: 'companies', label: '公司资料', desc: '多公司卖方抬头、收款银行与印章配置', adminWriteOnly: true},
  {key: 'templates', label: '单据模板', desc: '报价与单证版式模板新建、编辑、发布与停用', adminWriteOnly: true},
  {key: 'kb', label: '外贸知识库', desc: '业务事实、报价表、话术规则、导入与参考材料管理'},
  {key: 'chat', label: '聊天记录', desc: '已授权账号单聊查询、绑定客户、标记处理与回复草稿'},
  {key: 'settings', label: '系统设置', desc: '翻译服务配置与工作区系统设置', adminWriteOnly: true},
  {key: 'prospecting', label: '主动获客', desc: '市场研究与潜客清单（预留权限）'},
];

const CORE_MODULE_LABEL_MAP = new Map<BotCoreModuleKey, string>(
  BOT_CORE_MODULE_META.map(m => [m.key, m.label]),
);

export function buildFullAccessUpgrade(): {
  permissionMode: BotPermissionMode;
  coreGrants: BotCoreGrantsV2;
} {
  return {
    permissionMode: 'full-access',
    coreGrants: cloneBotCoreGrants(FULL_ACCESS_BOT_CORE_GRANTS),
  };
}

export function isFullAccessCoreGrants(
  grants: BotCoreGrantsV2,
  permissionMode?: BotPermissionMode | null,
): boolean {
  if (permissionMode && permissionMode !== 'full-access') return false;
  return (
    grants.schemaVersion === 2 &&
    grants.enabled &&
    grants.writeMode === 'direct' &&
    grants.allowAllAccounts &&
    grants.accountIds.length === 0 &&
    grants.allowAllCompanies &&
    grants.companyIds.length === 0 &&
    grants.allowAllCustomers &&
    grants.allowProposals &&
    BOT_CORE_MODULE_KEYS.every(key => grants.modules[key] === true)
  );
}

export function setCoreGrantsAllowAllAccounts(
  grants: BotCoreGrantsV2,
  allowAll: boolean,
): BotCoreGrantsV2 {
  return {
    ...grants,
    allowAllAccounts: allowAll,
    accountIds: allowAll ? [] : [...grants.accountIds],
  };
}

export function setCoreGrantsAllowAllCompanies(
  grants: BotCoreGrantsV2,
  allowAll: boolean,
): BotCoreGrantsV2 {
  return {
    ...grants,
    allowAllCompanies: allowAll,
    companyIds: allowAll ? [] : [...grants.companyIds],
  };
}

export function setCoreGrantsAccountIds(
  grants: BotCoreGrantsV2,
  accountIds: readonly string[],
): BotCoreGrantsV2 {
  return {
    ...grants,
    allowAllAccounts: false,
    accountIds: [...new Set(accountIds)],
  };
}

export function setCoreGrantsCompanyIds(
  grants: BotCoreGrantsV2,
  companyIds: readonly string[],
): BotCoreGrantsV2 {
  return {
    ...grants,
    allowAllCompanies: false,
    companyIds: [...new Set(companyIds)],
  };
}

export function describeCoreGrantsDelta(
  currentRaw: unknown,
  next: BotCoreGrantsV2,
): string[] {
  const prev = normalizeBotCoreGrants(currentRaw);
  const delta: string[] = [];
  if (!prev.enabled && next.enabled) {
    delta.push('启用 vela-core 外贸中台工具');
  } else if (prev.enabled && !next.enabled) {
    delta.push('停用 vela-core 外贸中台工具');
  }
  if (next.enabled) {
    if (prev.writeMode !== next.writeMode) {
      delta.push(
        next.writeMode === 'direct'
          ? '写入方式切换为「直接编辑写入」'
          : '写入方式切换为「提案审批模式」',
      );
    }
    const addedModules = BOT_CORE_MODULE_KEYS.filter(key => next.modules[key] && !prev.modules[key]);
    const removedModules = BOT_CORE_MODULE_KEYS.filter(key => !next.modules[key] && prev.modules[key]);
    if (addedModules.length > 0) {
      delta.push(`新增开放模块：${addedModules.map(k => CORE_MODULE_LABEL_MAP.get(k) ?? k).join('、')}`);
    }
    if (removedModules.length > 0) {
      delta.push(`关闭模块：${removedModules.map(k => CORE_MODULE_LABEL_MAP.get(k) ?? k).join('、')}`);
    }
    if (!prev.allowAllAccounts && next.allowAllAccounts) {
      delta.push('聊天账号范围扩展为「全部账号自动包含」');
    } else if (prev.allowAllAccounts && !next.allowAllAccounts) {
      delta.push(`聊天账号范围收紧为指定 ${next.accountIds.length} 个账号`);
    } else if (!next.allowAllAccounts) {
      const addedAcc = next.accountIds.filter(id => !prev.accountIds.includes(id));
      if (addedAcc.length > 0) delta.push(`新增授权聊天账号 ${addedAcc.length} 个`);
    }
    if (!prev.allowAllCompanies && next.allowAllCompanies) {
      delta.push('公司范围扩展为「全部公司自动包含」');
    } else if (prev.allowAllCompanies && !next.allowAllCompanies) {
      delta.push(`公司范围收紧为指定 ${next.companyIds.length} 家公司`);
    } else if (!next.allowAllCompanies) {
      const addedComp = next.companyIds.filter(id => !prev.companyIds.includes(id));
      if (addedComp.length > 0) delta.push(`新增授权公司 ${addedComp.length} 家`);
    }
    if (!prev.allowAllCustomers && next.allowAllCustomers) {
      delta.push('客户范围扩展为「全部客户自动包含」');
    } else if (prev.allowAllCustomers && !next.allowAllCustomers) {
      delta.push('客户范围收紧为仅已授权账号关联客户');
    }
    if (!prev.allowProposals && next.allowProposals) {
      delta.push('开启「需要你」审批提案通道');
    } else if (prev.allowProposals && !next.allowProposals) {
      delta.push('关闭「需要你」审批提案通道');
    }
  }
  return delta;
}

export interface BotSettingsDraftState<T> {
  botId: string;
  draft: T;
  base: T;
  remoteUpdated: boolean;
}

export function createBotSettingsDraft<T>(botId: string, initial: T): BotSettingsDraftState<T> {
  return {botId, draft: initial, base: initial, remoteUpdated: false};
}

export function isBotSettingsDraftDirty<T>(state: BotSettingsDraftState<T>): boolean {
  return JSON.stringify(state.draft) !== JSON.stringify(state.base);
}

/**
 * Reconciles incoming server snapshots with a settings draft.
 * Clean drafts adopt remote updates silently; dirty drafts are NEVER overwritten and flag `remoteUpdated`.
 */
export function reconcileBotSettingsDraft<T>(
  prev: BotSettingsDraftState<T>,
  botId: string,
  incoming: T,
): BotSettingsDraftState<T> {
  if (prev.botId !== botId) {
    return createBotSettingsDraft(botId, incoming);
  }
  const dirty = isBotSettingsDraftDirty(prev);
  const serverChanged = JSON.stringify(incoming) !== JSON.stringify(prev.base);
  if (!dirty) {
    if (!serverChanged && !prev.remoteUpdated) return prev;
    return {botId, draft: incoming, base: incoming, remoteUpdated: false};
  }
  if (serverChanged && !prev.remoteUpdated) {
    return {...prev, remoteUpdated: true};
  }
  return prev;
}

export interface QueuedBotTurn {
  id: string;
  botId: string;
  chatId: string;
  prompt: string;
  rawText: string;
  attachments: BotChatAttachmentInput[];
  createdAt: string;
}

export function enqueueBotTurn(
  queues: Readonly<Record<string, QueuedBotTurn[]>>,
  turn: QueuedBotTurn,
): Record<string, QueuedBotTurn[]> {
  return {
    ...queues,
    [turn.chatId]: [...(queues[turn.chatId] ?? []), turn],
  };
}

export function removeQueuedBotTurn(
  queues: Readonly<Record<string, QueuedBotTurn[]>>,
  chatId: string,
  turnId: string,
): Record<string, QueuedBotTurn[]> {
  const list = queues[chatId];
  if (!list || list.length === 0) return {...queues};
  const nextList = list.filter(item => item.id !== turnId);
  if (nextList.length === list.length) return {...queues};
  const next = {...queues};
  if (nextList.length === 0) delete next[chatId];
  else next[chatId] = nextList;
  return next;
}

export function shiftQueuedBotTurn(
  queues: Readonly<Record<string, QueuedBotTurn[]>>,
  chatId: string,
): {head: QueuedBotTurn | null; rest: Record<string, QueuedBotTurn[]>} {
  const list = queues[chatId];
  if (!list || list.length === 0) {
    return {head: null, rest: {...queues}};
  }
  const [head, ...remaining] = list;
  const rest = {...queues};
  if (remaining.length === 0) delete rest[chatId];
  else rest[chatId] = remaining;
  return {head, rest};
}

export const LOOK_AROUND_EVERY_OPTIONS: readonly {value: BotLookAroundEvery; label: string}[] = [
  {value: '10m', label: '每 10 分钟'},
  {value: '15m', label: '每 15 分钟'},
  {value: '30m', label: '每 30 分钟'},
  {value: '2h', label: '每 2 小时'},
  {value: '4h', label: '每 4 小时'},
  {value: 'daily', label: '每天一次'},
];

export function describeLookAroundEvery(every: BotLookAroundEvery | undefined): string {
  const found = LOOK_AROUND_EVERY_OPTIONS.find(o => o.value === every);
  return found ? found.label : '每 2 小时';
}

export function clampIntervalMinutes(raw: number): number {
  if (!Number.isFinite(raw)) return 60;
  return Math.max(10, Math.min(1440, Math.round(raw)));
}

export function describeAutomationSchedule(
  auto: Pick<BotAutomation, 'scheduleKind' | 'localTime' | 'intervalMinutes'>,
): string {
  if (auto.scheduleKind === 'daily') return `每天 ${auto.localTime || '12:00'}`;
  if (auto.scheduleKind === 'interval') {
    const mins = clampIntervalMinutes(auto.intervalMinutes ?? 60);
    if (mins % 60 === 0 && mins >= 60) {
      return `每 ${mins / 60} 小时`;
    }
    return `每 ${mins} 分钟`;
  }
  return '手动';
}

export type NormalizedTakeoverPolicy = Required<Omit<ChatTakeoverPolicy, 'silentActivation'>> & {
  silentActivation: ChatSilentActivationPolicy;
};

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function normalizeTimeHHMM(raw: unknown, fallback: string): string {
  return isValidBotLocalTime(raw) ? raw : fallback;
}

function normalizeDeliveryChannel(raw: unknown): ChatTakeoverDeliveryChannel {
  if (raw === 'draft_only' || raw === 'browser_native' || raw === 'official_api') {
    return raw;
  }
  return 'browser_native';
}

export function normalizeTakeoverPolicy(
  policy?: Partial<ChatTakeoverPolicy> | null,
): NormalizedTakeoverPolicy {
  const src = policy ?? {};
  const jitterMinSeconds = clampInt(src.jitterMinSeconds, 45, 5, 600);
  const jitterMaxSeconds = Math.max(
    jitterMinSeconds,
    clampInt(src.jitterMaxSeconds, 120, jitterMinSeconds, 1200),
  );
  const silentRaw = src.silentActivation;
  return {
    delaySeconds: clampInt(src.delaySeconds, 600, 60, 7200),
    cooldownHours: clampInt(src.cooldownHours, 24, 1, 168),
    maxPerHour: clampInt(src.maxPerHour, 5, 1, 60),
    maxPerDay: clampInt(src.maxPerDay, 20, 1, 200),
    weekdaysOnly: Boolean(src.weekdaysOnly ?? false),
    activeFrom: normalizeTimeHHMM(src.activeFrom, '00:00'),
    activeTo: normalizeTimeHHMM(src.activeTo, '00:00'),
    timeZone: typeof src.timeZone === 'string' && src.timeZone.trim() ? src.timeZone.trim() : BOT_TIME_ZONE,
    fallbackGreetingOnly: Boolean(src.fallbackGreetingOnly ?? false),
    deliveryChannel: normalizeDeliveryChannel(src.deliveryChannel),
    batchPreGenerate: src.batchPreGenerate !== false,
    idleThresholdSeconds: clampInt(src.idleThresholdSeconds, 60, 10, 600),
    jitterMinSeconds,
    jitterMaxSeconds,
    guardCommercialRisk: src.guardCommercialRisk !== false,
    allowAutoSwitchChat: src.allowAutoSwitchChat !== false,
    silentActivation: {
      enabled: Boolean(silentRaw?.enabled ?? false),
      silentDays: clampInt(silentRaw?.silentDays, 7, 1, 90),
      dailyTime: normalizeTimeHHMM(silentRaw?.dailyTime, '10:00'),
      autoSendAfterMinutes: clampInt(silentRaw?.autoSendAfterMinutes, 10, 1, 120),
    },
  };
}

export function formatAutoSendCountdown(
  scheduledSendAt: string | null | undefined,
  nowMs = Date.now(),
): string | null {
  if (!scheduledSendAt) return null;
  const ts = Date.parse(scheduledSendAt);
  if (Number.isNaN(ts)) return null;
  const diffMs = ts - nowMs;
  if (diffMs <= 0) return '即将自动发';
  const diffSec = Math.ceil(diffMs / 1000);
  if (diffSec < 60) return '即将自动发';
  const diffMin = Math.ceil(diffSec / 60);
  if (diffMin < 60) return `约 ${diffMin} 分钟后自动发`;
  const hours = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  return mins > 0 ? `约 ${hours} 小时 ${mins} 分钟后自动发` : `约 ${hours} 小时后自动发`;
}

export function describeTakeoverMode(
  mode: ChatTakeoverMode,
  policy?: Partial<ChatTakeoverPolicy> | null,
): {label: string; description: string} {
  switch (mode) {
    case 'draft_only':
      return {
        label: '批量生成草稿待确认',
        description: '先预生成外文与中文对照草稿，推入「需要你」由人工确认后发送。',
      };
    case 'auto_guarded': {
      const channel = policy?.deliveryChannel ?? 'browser_native';
      if (channel === 'official_api') {
        return {
          label: '官方 API 受控回复',
          description: '通过已接入的官方消息 API 按风控护栏受控发送；遇价格、折扣或收款敏感词自动转人工确认。',
        };
      }
      if (channel === 'draft_only') {
        return {
          label: '仅批量生成草稿（待人工确认）',
          description: '当前通道设为仅生成草稿，先预生成外文与中文对照草稿推入「需要你」，由人工确认后发送。',
        };
      }
      return {
        label: '浏览器自动化受控回复',
        description: '批量生成草稿后进入倒计时观察窗（默认 10 分钟），无人干预且业务员空闲时由 Vela 内置浏览器原生键入发送（默认 00:00–00:00 全天，遇价格/收款敏感词自动转人工确认）。',
      };
    }
    default:
      return {
        label: '关闭',
        description: '不启用未回复草稿预生成或浏览器受控自动回复。',
      };
  }
}

export function describeDecisionKind(kind: BotDecisionKind | string): string {
  switch (kind) {
    case 'crm_propose':
      return 'CRM 更新提案';
    case 'memory_tidy':
      return '记忆整理提案';
    case 'orders_prefill_request':
      return '报价预填建议';
    case 'decision_propose':
      return '待人工判断';
    default:
      return 'Bot 提案';
  }
}

const RISK_FLAG_LABELS: Record<string, string> = {
  price: '涉及报价或折扣',
  price_quote: '涉及报价或折扣',
  discount: '涉及折扣让利',
  payment: '涉及收款或账期',
  contract: '涉及合同或正式条款',
  lead_time: '涉及交期承诺',
  colleague_active: '同事近期有跟进',
  kb_conflict: '与知识库规则有冲突',
  low_confidence: '把握度较低，请人工复核',
  web_channel_draft_only: '网页通道仅草稿',
  attachment_missing: '未读取附件内容',
  dispatched_unconfirmed: '已派发按键但未确认发出',
  unknown: '发送状态未明，需人工核对',
  user_active: '业务员正在操作电脑，已顺延',
  auto_send_blocked: '已停止自动发送，需人工确认',
  blocked_risk: '触发商业敏感词，已转人工确认',
  commercial_risk: '触发商业敏感词，已转人工确认',
};

export function describeRiskFlag(flag: string): string {
  const key = flag.trim();
  if (!key) return '';
  if (Object.prototype.hasOwnProperty.call(RISK_FLAG_LABELS, key)) {
    return RISK_FLAG_LABELS[key];
  }
  if (/[\u3400-\u9fff]/.test(key)) return key;
  return '需人工复核';
}

export interface SimpleDiffLine {
  type: 'same' | 'add' | 'del';
  text: string;
}

/**
 * Lightweight line-level diff for comparing MEMORY.md / SOUL.md history revisions.
 * Uses LCS when both documents are within 200 lines, falling back to prefix/suffix diff for larger bodies.
 */
export function computeSimpleLineDiff(before: string, after: string): SimpleDiffLine[] {
  const a = before === '' ? [] : before.replace(/\r\n/g, '\n').split('\n');
  const b = after === '' ? [] : after.replace(/\r\n/g, '\n').split('\n');
  if (a.length === 0 && b.length === 0) return [];
  if (a.length > 200 || b.length > 200) {
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let endA = a.length - 1;
    let endB = b.length - 1;
    while (endA >= start && endB >= start && a[endA] === b[endB]) {
      endA--;
      endB--;
    }
    const out: SimpleDiffLine[] = [];
    for (let i = 0; i < start; i++) out.push({type: 'same', text: a[i]});
    for (let i = start; i <= endA; i++) out.push({type: 'del', text: a[i]});
    for (let i = start; i <= endB; i++) out.push({type: 'add', text: b[i]});
    for (let i = endA + 1; i < a.length; i++) out.push({type: 'same', text: a[i]});
    return out;
  }

  const m = a.length;
  const n = b.length;
  const dp: Uint16Array[] = Array.from({length: m + 1}, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: SimpleDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({type: 'same', text: a[i]});
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({type: 'del', text: a[i]});
      i++;
    } else {
      out.push({type: 'add', text: b[j]});
      j++;
    }
  }
  while (i < m) out.push({type: 'del', text: a[i++]});
  while (j < n) out.push({type: 'add', text: b[j++]});
  return out;
}

export function buildBotPriorMessages(
  messages: readonly Pick<BotChatMessage, 'role' | 'content' | 'status'>[],
  maxCount = 16,
): BotPriorMessage[] {
  const limit = Math.max(0, Math.floor(maxCount));
  if (limit === 0) return [];
  const completed: BotPriorMessage[] = [];
  for (const msg of messages) {
    if (msg.role !== 'user' && msg.role !== 'assistant') continue;
    if (msg.status !== 'done') continue;
    const content = msg.content.trim();
    if (!content) continue;
    completed.push({role: msg.role, content});
  }
  return completed.length > limit ? completed.slice(completed.length - limit) : completed;
}

export interface BotDocDraftsState {
  botId: string;
  soulDraft: string;
  soulBase: string;
  memoryDraft: string;
  memoryBase: string;
  baseRevision: number;
}

export function createBotDocDraftsState(bot: {
  id: string;
  soul: string;
  memory: string;
  docRevision?: number;
}): BotDocDraftsState {
  return {
    botId: bot.id,
    soulDraft: bot.soul,
    soulBase: bot.soul,
    memoryDraft: bot.memory,
    memoryBase: bot.memory,
    baseRevision: bot.docRevision ?? 1,
  };
}

/**
 * Reconciles incoming server snapshots with per-document dirty drafts.
 * Unmodified fields refresh automatically; dirty drafts remain untouched until saved or explicitly adopted.
 */
export function reconcileBotDocDrafts(
  prev: BotDocDraftsState,
  bot: {id: string; soul: string; memory: string; docRevision?: number},
): BotDocDraftsState {
  if (prev.botId !== bot.id) {
    return createBotDocDraftsState(bot);
  }
  const soulDirty = prev.soulDraft !== prev.soulBase;
  const memoryDirty = prev.memoryDraft !== prev.memoryBase;
  const serverRev = bot.docRevision ?? prev.baseRevision;
  return {
    botId: bot.id,
    soulDraft: soulDirty ? prev.soulDraft : bot.soul,
    soulBase: soulDirty ? prev.soulBase : bot.soul,
    memoryDraft: memoryDirty ? prev.memoryDraft : bot.memory,
    memoryBase: memoryDirty ? prev.memoryBase : bot.memory,
    baseRevision: !soulDirty && !memoryDirty ? Math.max(prev.baseRevision, serverRev) : prev.baseRevision,
  };
}

export function adoptServerBotDocument(
  prev: BotDocDraftsState,
  kind: 'soul' | 'memory',
  serverBody: string,
  serverRevision: number,
): BotDocDraftsState {
  return {
    ...prev,
    ...(kind === 'soul'
      ? {soulDraft: serverBody, soulBase: serverBody}
      : {memoryDraft: serverBody, memoryBase: serverBody}),
    baseRevision: Math.max(prev.baseRevision, serverRevision),
  };
}

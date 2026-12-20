import {
  BOT_TIME_ZONE,
  type BotAttachmentMode,
  type BotChatMessage,
  type BotJobStatus,
  type BotPolicy,
  type BotReviewItem,
  type BotReviewProfileHints,
  type BotReviewThreadGroup,
  type BotRunState,
  type BotRunTrigger,
} from '../bot-types.ts';
import type {BotProviderAccountUsage, BotProviderId} from '../bot-desktop-bridge.ts';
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

export function providerSupportsHostMcp(provider: BotProviderId): boolean {
  return provider === 'codex' || provider === 'claude';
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

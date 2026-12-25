import {
  normalizeBotCoreGrants,
} from '../bot-grants.ts';
import type {
  BotAttachmentMode,
  BotPolicy,
  BotPolicyPatch,
  BotProfile,
} from '../bot-types.ts';
import type {ChatPlatform} from '../chat-types.ts';
import {isFullAccessCoreGrants} from './bots-layout.ts';

export interface CrmOwnAccountLike {
  id: string;
  platform?: ChatPlatform;
  label?: string;
  displayPhone?: string;
  status: 'pending' | 'active' | 'disabled';
  aclEpoch?: number;
  approved?: boolean;
  approvalStale?: boolean;
}

export interface CrmPendingApprovalItem {
  accountId: string;
  aclEpoch: number;
  label: string;
  platform: ChatPlatform;
  stale: boolean;
}

export function isCrmAccountEffectivelyApproved(
  account: CrmOwnAccountLike,
  policyApprovedAccounts: readonly {accountId: string; aclEpoch: number}[],
): boolean {
  if (account.status !== 'active') return false;
  if (account.approvalStale === true) return false;
  if (typeof account.approved === 'boolean') {
    return account.approved === true;
  }
  const epoch = account.aclEpoch ?? 1;
  return policyApprovedAccounts.some(
    entry => entry.accountId === account.id && entry.aclEpoch === epoch,
  );
}

export function isCrmAccountApprovalStale(
  account: CrmOwnAccountLike,
  policyApprovedAccounts: readonly {accountId: string; aclEpoch: number}[],
): boolean {
  if (account.status !== 'active') return false;
  if (account.approvalStale === true) return true;
  const matched = policyApprovedAccounts.find(entry => entry.accountId === account.id);
  if (!matched) return false;
  return matched.aclEpoch !== (account.aclEpoch ?? 1);
}

export function classifyCrmOwnAccounts<T extends CrmOwnAccountLike>(
  ownAccounts: readonly T[],
  policyApprovedAccounts: readonly {accountId: string; aclEpoch: number}[],
): {
  activeAccounts: T[];
  approvedAccounts: T[];
  pendingAccounts: Array<{account: T; stale: boolean}>;
} {
  const activeAccounts = ownAccounts.filter(acc => acc.status === 'active');
  const approvedAccounts: T[] = [];
  const pendingAccounts: Array<{account: T; stale: boolean}> = [];
  for (const acc of activeAccounts) {
    if (isCrmAccountEffectivelyApproved(acc, policyApprovedAccounts)) {
      approvedAccounts.push(acc);
    } else {
      pendingAccounts.push({
        account: acc,
        stale: isCrmAccountApprovalStale(acc, policyApprovedAccounts),
      });
    }
  }
  return {activeAccounts, approvedAccounts, pendingAccounts};
}

export function snapshotPendingCrmApprovals(
  pendingAccounts: readonly {account: CrmOwnAccountLike; stale: boolean}[],
): CrmPendingApprovalItem[] {
  return pendingAccounts.map(({account, stale}) => ({
    accountId: account.id,
    aclEpoch: account.aclEpoch ?? 1,
    label: account.label || account.displayPhone || account.id,
    platform: account.platform ?? 'whatsapp',
    stale,
  }));
}

export function hasCrmPendingApprovalDrift(
  snapshot: readonly Pick<CrmPendingApprovalItem, 'accountId' | 'aclEpoch'>[],
  currentOwnAccounts: readonly CrmOwnAccountLike[],
  currentApprovedAccounts: readonly {accountId: string; aclEpoch: number}[],
): boolean {
  const livePending = classifyCrmOwnAccounts(currentOwnAccounts, currentApprovedAccounts).pendingAccounts;
  if (livePending.length !== snapshot.length) return true;
  const liveKeys = new Set(livePending.map(({account}) => `${account.id}:${account.aclEpoch ?? 1}`));
  return snapshot.some(item => !liveKeys.has(`${item.accountId}:${item.aclEpoch}`));
}

export function buildCrmPolicySavePatch(
  current: Pick<BotPolicy, 'version' | 'enabled' | 'localTime' | 'attachmentMode'>,
  draft: {enabled: boolean; localTime: string; attachmentMode: BotAttachmentMode},
  options: {desktopConfirmed?: boolean; isStandalone?: boolean} = {},
): {
  patch: BotPolicyPatch;
  needsConsent: boolean;
  needsDeviceForTime: boolean;
} {
  const isStandalone = Boolean(options.isStandalone);
  const needsConsent =
    (!isStandalone && !current.enabled && draft.enabled) ||
    (current.attachmentMode !== 'authorized' && draft.attachmentMode === 'authorized');
  const needsDeviceForTime = !isStandalone && draft.localTime !== current.localTime;
  const patch: BotPolicyPatch = {
    kind: 'crm_daily',
    expectedVersion: current.version,
    enabled: draft.enabled,
    localTime: draft.localTime,
    attachmentMode: draft.attachmentMode,
    ...(options.desktopConfirmed ? {desktopConfirmed: true} : {}),
  };
  return {patch, needsConsent, needsDeviceForTime};
}

export function buildCrmApproveAccountsPatch(
  current: Pick<BotPolicy, 'version' | 'enabled' | 'localTime' | 'attachmentMode' | 'approvedAccounts'>,
  currentOwnAccounts: readonly CrmOwnAccountLike[],
  confirmedPending: readonly Pick<CrmPendingApprovalItem, 'accountId' | 'aclEpoch'>[],
): {ok: true; patch: BotPolicyPatch} | {ok: false; message: string} {
  if (confirmedPending.length === 0) {
    return {ok: false, message: '暂无待确认授权的聊天账号。'};
  }
  const ownById = new Map(currentOwnAccounts.map(acc => [acc.id, acc]));
  const confirmedById = new Map<string, number>();
  const confirmedEntries: Array<{accountId: string; aclEpoch: number}> = [];
  for (const item of confirmedPending) {
    const own = ownById.get(item.accountId);
    if (!own || own.status !== 'active' || (own.aclEpoch ?? 1) !== item.aclEpoch) {
      return {ok: false, message: '待授权聊天账号或权限版本已变化，已刷新确认名单，请核对后重新确认。'};
    }
    if (confirmedById.has(item.accountId)) continue;
    confirmedById.set(item.accountId, item.aclEpoch);
    confirmedEntries.push({accountId: item.accountId, aclEpoch: item.aclEpoch});
  }

  // Keep only currently still-valid old approvals; never silently retain or upgrade expired entries.
  const retainedValid: Array<{accountId: string; aclEpoch: number}> = [];
  for (const entry of current.approvedAccounts) {
    if (confirmedById.has(entry.accountId)) continue;
    const own = ownById.get(entry.accountId);
    if (!own || !isCrmAccountEffectivelyApproved(own, current.approvedAccounts)) continue;
    retainedValid.push({accountId: entry.accountId, aclEpoch: entry.aclEpoch});
  }

  return {
    ok: true,
    patch: {
      kind: 'crm_daily',
      expectedVersion: current.version,
      enabled: current.enabled,
      localTime: current.localTime,
      attachmentMode: current.attachmentMode,
      approvedAccounts: [...retainedValid, ...confirmedEntries],
      desktopConfirmed: true,
    },
  };
}

export interface BotAccessPresentation {
  isFullAccess: boolean;
  enabled: boolean;
  badgeLabel: string;
  statusTitle: string;
  summaryDesc: string;
  toolsDesc: string;
}

export function resolveBotAccessPresentation(
  bot: Pick<BotProfile, 'coreGrants' | 'permissionMode'>,
): BotAccessPresentation {
  const normalized = normalizeBotCoreGrants(bot.coreGrants);
  const isFullAccess = isFullAccessCoreGrants(normalized, bot.permissionMode ?? null);
  if (isFullAccess) {
    return {
      isFullAccess: true,
      enabled: true,
      badgeLabel: '完全访问',
      statusTitle: '访问权限：完全访问',
      summaryDesc: '已对 Agent 开放全部工作区数据与工具',
      toolsDesc: '已对 Agent 开放全部工作区数据与工具',
    };
  }
  return {
    isFullAccess: false,
    enabled: normalized.enabled,
    badgeLabel: '受限访问',
    statusTitle: '访问权限：受限访问（未完全开放）',
    summaryDesc: normalized.enabled
      ? '受限访问（未完全开放）· 仅开放部分模块或账号范围'
      : '受限访问（未完全开放）· 尚未开放工作区数据与工具',
    toolsDesc: '受限访问（未完全开放）',
  };
}

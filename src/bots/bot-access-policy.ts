import {
  normalizeBotCoreGrants,
} from '../bot-grants.ts';
import type {
  BotAttachmentMode,
  BotPolicy,
  BotPolicyPatch,
  BotProfile,
} from '../bot-types.ts';
import {isFullAccessCoreGrants} from './bots-layout.ts';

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
  current: Pick<BotPolicy, 'version' | 'enabled' | 'localTime' | 'attachmentMode'>,
  activeOwnAccounts: readonly {id: string; aclEpoch?: number}[],
): BotPolicyPatch {
  return {
    kind: 'crm_daily',
    expectedVersion: current.version,
    enabled: current.enabled,
    localTime: current.localTime,
    attachmentMode: current.attachmentMode,
    approvedAccounts: activeOwnAccounts.map(acc => ({
      accountId: acc.id,
      aclEpoch: acc.aclEpoch ?? 1,
    })),
    desktopConfirmed: true,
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

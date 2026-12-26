import {normalizeBotCoreGrants} from '../bot-grants.ts';
import type {BotPolicy, BotPolicyPatch, BotProfile} from '../bot-types.ts';
import {isFullAccessCoreGrants} from './bots-layout.ts';

export function buildCrmSchedulePolicyPatch(
  current: Pick<BotPolicy, 'version'>,
  draft: {enabled?: boolean; localTime?: string; dailyCap?: number},
): BotPolicyPatch {
  return {
    expectedVersion: current.version,
    ...(draft.enabled !== undefined ? {enabled: draft.enabled} : {}),
    ...(draft.localTime !== undefined ? {localTime: draft.localTime} : {}),
    ...(draft.dailyCap !== undefined ? {dailyCap: draft.dailyCap} : {}),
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

import {CRM_STAGES, type CrmStage, type CrmTier, type Customer} from './domain.ts';

export {CRM_STAGES} from './domain.ts';
export type {FeishuCacheRecord, FeishuLogRecord, FeishuPushItem} from './crm/feishu-types.ts';
export {feishuCrmSignature, feishuRecordToCustomer} from './crm/records.ts';
export {mergeFeishuCustomers, type MergeFeishuOptions} from './crm/merge.ts';
export {mergeDrawerDraftChanges, overlayDeferredFeishuRecord, type DrawerDraftShape} from './crm/drafts.ts';
export {logsForCustomer, mergeFeishuLogs, createCrmLog} from './crm/logs.ts';
export {patchCustomerCrm, restoreArchivedCustomer, buildPendingFeishuPushItems, reconcileQueuedFeishuItem} from './crm/writeback.ts';

export const CRM_STAGE_SHORT: Record<CrmStage, string> = {
  '① 新线索/未破冰': '新线索',
  '② 需求摸底': '需求摸底',
  '③ 已报价/方案': '已报价/方案',
  '④ 议价/核运费': '议价/核运费',
  '⑤ 逼单待定金': '逼单待定金',
  '⑥ 已成交': '已成交',
  '⑦ 沉默待激活': '沉默待激活',
};

export const CRM_TIER_LABELS: Record<CrmTier, string> = {
  A: 'A 重点（1–2天）',
  B: 'B 中档（3工作日）',
  C: 'C 培育（5工作日）',
  D: 'D 归档/放弃',
};

export type CrmQuickFilter = 'all' | 'must_reply' | 'due_followup' | 'tier_a' | 'silent_activate';
export type CrmDisplayMode = 'list' | 'kanban' | 'logs' | 'archived';

export function isArchivedCrm(c: Customer): boolean {
  return c.crm?.tier === 'D';
}

export function isMustReply(c: Customer): boolean {
  return /客户刚回|必回/.test(c.crm?.todoStatus ?? '');
}

export function isDueFollowup(c: Customer): boolean {
  return /超期|今日到期|该跟进|今日应跟/.test(c.crm?.todoStatus ?? '');
}

export function isSilentActivate(c: Customer): boolean {
  const days = c.crm?.silentDays;
  return c.crm?.stage === '⑦ 沉默待激活' || (typeof days === 'number' && days >= 7);
}

export function cleanTodoLabel(raw?: string): string {
  return String(raw ?? '')
    .replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+\s*/, '')
    .trim();
}

export function splitOwners(owner?: string): string[] {
  return String(owner ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isSafeExternalUrl(raw?: string): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:';
  } catch {
    return false;
  }
}

export type CrmDashboardStats = {
  totalActive: number;
  archived: number;
  mustReply: number;
  dueFollowup: number;
  tierA: number;
  silentActivate: number;
  customerLast: number;
  byStage: {stage: CrmStage; label: string; count: number}[];
  byBrand: {label: string; count: number}[];
  byVolume: {label: string; count: number}[];
  byOwner: {label: string; count: number; mustReply: number}[];
};

export function splitBrandLabels(raw?: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of String(raw ?? '').split(/[,，、]/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export function computeCrmDashboard(customers: readonly Customer[]): CrmDashboardStats {
  let totalActive = 0;
  let archived = 0;
  let mustReply = 0;
  let dueFollowup = 0;
  let tierA = 0;
  let silentActivate = 0;
  let customerLast = 0;

  const stageCounts = new Map<CrmStage, number>(CRM_STAGES.map((s) => [s, 0]));
  const brandCounts = new Map<string, {label: string; count: number}>();
  const volumeCounts = new Map<string, number>();
  const ownerMap = new Map<string, {count: number; mustReply: number}>();

  for (const c of customers) {
    if (c.disabled) continue;
    if (isArchivedCrm(c)) {
      archived++;
      continue;
    }
    totalActive++;
    const must = isMustReply(c);
    if (must) mustReply++;
    if (isDueFollowup(c)) dueFollowup++;
    if (c.crm?.tier === 'A') tierA++;
    if (isSilentActivate(c)) silentActivate++;
    if (must || /客户最后发/.test(c.crm?.lastSpeaker ?? '')) customerLast++;

    const st = c.crm?.stage ?? '① 新线索/未破冰';
    if (stageCounts.has(st)) stageCounts.set(st, (stageCounts.get(st) ?? 0) + 1);

    for (const b of splitBrandLabels(c.crm?.brands)) {
      const key = b.toLowerCase();
      const cur = brandCounts.get(key);
      if (cur) cur.count++;
      else brandCounts.set(key, {label: b, count: 1});
    }

    const vol = c.crm?.volume?.trim() || '未分级';
    volumeCounts.set(vol, (volumeCounts.get(vol) ?? 0) + 1);

    const owners = splitOwners(c.crm?.owner);
    const ownerKeys = owners.length ? owners : ['未分配'];
    for (const o of ownerKeys) {
      const cur = ownerMap.get(o) ?? {count: 0, mustReply: 0};
      cur.count++;
      if (must) cur.mustReply++;
      ownerMap.set(o, cur);
    }
  }

  const sortMap = (m: Map<string, number>) =>
    [...m.entries()]
      .map(([label, count]) => ({label, count}))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  return {
    totalActive,
    archived,
    mustReply,
    dueFollowup,
    tierA,
    silentActivate,
    customerLast,
    byStage: CRM_STAGES.map((stage) => ({stage, label: CRM_STAGE_SHORT[stage], count: stageCounts.get(stage) ?? 0})),
    byBrand: [...brandCounts.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    byVolume: sortMap(volumeCounts),
    byOwner: [...ownerMap.entries()]
      .map(([label, v]) => ({label, count: v.count, mustReply: v.mustReply}))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
  };
}

export function filterCrmCustomers(
  customers: readonly Customer[],
  opts: {
    archived: boolean;
    quickFilter: CrmQuickFilter;
    owner: string;
    tier: string;
    stage?: string;
    brand?: string;
    volume?: string;
    query: string;
    showDisabled?: boolean;
    onlyDisabled?: boolean;
  },
): Customer[] {
  const q = opts.query.trim().toLowerCase();
  const brandNeedle = (opts.brand ?? '').trim().toLowerCase();
  const volumeNeedle = (opts.volume ?? '').trim();
  const stageNeedle = (opts.stage ?? '').trim();
  return customers.filter((c) => {
    if (opts.onlyDisabled) {
      if (!c.disabled) return false;
    } else {
      if (!opts.showDisabled && c.disabled) return false;
      if (isArchivedCrm(c) !== opts.archived) return false;
      if (!opts.archived) {
        if (opts.quickFilter === 'must_reply' && !isMustReply(c)) return false;
        if (opts.quickFilter === 'due_followup' && !isDueFollowup(c)) return false;
        if (opts.quickFilter === 'tier_a' && c.crm?.tier !== 'A') return false;
        if (opts.quickFilter === 'silent_activate' && !isSilentActivate(c)) return false;
        if (opts.tier && (c.crm?.tier ?? '') !== opts.tier) return false;
        if (stageNeedle && (c.crm?.stage ?? '① 新线索/未破冰') !== stageNeedle) return false;
        if (brandNeedle) {
          const brands = splitBrandLabels(c.crm?.brands).map((s) => s.toLowerCase());
          if (!brands.includes(brandNeedle)) return false;
        }
        if (volumeNeedle) {
          const vol = c.crm?.volume?.trim() || '未分级';
          if (vol !== volumeNeedle) return false;
        }
      }
    }
    if (opts.owner) {
      const owners = splitOwners(c.crm?.owner);
      if (opts.owner === '未分配') {
        if (owners.length > 0) return false;
      } else if (!owners.includes(opts.owner)) {
        return false;
      }
    }
    if (!q) return true;
    return [
      c.name,
      c.contact,
      c.phone,
      c.address,
      c.email,
      c.crm?.cityPort,
      c.crm?.brands,
      c.crm?.needs,
      c.crm?.latestSummary,
      c.crm?.owner,
      c.crm?.role,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(q);
  });
}

export function allCrmOwners(customers: readonly Customer[]): string[] {
  const set = new Set<string>();
  for (const c of customers) {
    for (const o of splitOwners(c.crm?.owner)) set.add(o);
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

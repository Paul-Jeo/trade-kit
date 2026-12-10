import {uid, type CrmFollowupLog, type CrmStage, type CrmTier, type Customer, type CustomerCrm} from './domain.ts';

export const CRM_STAGES: readonly CrmStage[] = [
  '① 新线索/未破冰',
  '② 需求摸底',
  '③ 已报价/方案',
  '④ 议价/核运费',
  '⑤ 逼单待定金',
  '⑥ 已成交',
  '⑦ 沉默待激活',
];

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
  return String(raw ?? '').replace(/^[^\u4e00-\u9fa5A-Za-z0-9]+\s*/, '').trim();
}

export function splitOwners(owner?: string): string[] {
  return String(owner ?? '').split(',').map(s => s.trim()).filter(Boolean);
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

const SYNCABLE_CRM_KEYS = ['tier', 'stage', 'latestSummary', 'nextAction', 'needs', 'cityPort', 'whatsapp'] as const;

export function patchCustomerCrm(
  c: Customer,
  patch: Partial<CustomerCrm>,
  updated = new Date().toISOString(),
): Customer {
  const prev = c.crm ?? {};
  const pending = new Set(prev.pendingSyncFields ?? []);
  for (const k of SYNCABLE_CRM_KEYS) {
    if (Object.prototype.hasOwnProperty.call(patch, k)) pending.add(k);
  }
  const nextCrm: CustomerCrm = {
    ...prev,
    ...patch,
    localCrmEdited: true,
    ...(pending.size ? {pendingSyncFields: [...pending]} : {}),
  };
  if (patch.tier === 'D' && prev.tier !== 'D') {
    if (prev.tier === 'A' || prev.tier === 'B' || prev.tier === 'C') {
      nextCrm.archivedPrevTier = prev.tier;
    } else {
      delete nextCrm.archivedPrevTier;
    }
  } else if (patch.tier && patch.tier !== 'D') {
    delete nextCrm.archivedPrevTier;
  }
  return {...c, crm: nextCrm, version: c.version + 1, updated};
}

export function restoreArchivedCustomer(c: Customer, updated = new Date().toISOString()): Customer {
  const target: 'A' | 'B' | 'C' = c.crm?.archivedPrevTier ?? 'B';
  return patchCustomerCrm(c, {tier: target}, updated);
}

export function createCrmLog(
  input: Omit<CrmFollowupLog, 'id' | 'time'> & {id?: string; time?: string},
): CrmFollowupLog {
  const now = input.time || new Date().toLocaleString('zh-CN', {hour12: false});
  return {...input, id: input.id || uid(), time: now};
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

  const stageCounts = new Map<CrmStage, number>(CRM_STAGES.map(s => [s, 0]));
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
    [...m.entries()].map(([label, count]) => ({label, count})).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  return {
    totalActive,
    archived,
    mustReply,
    dueFollowup,
    tierA,
    silentActivate,
    customerLast,
    byStage: CRM_STAGES.map(stage => ({stage, label: CRM_STAGE_SHORT[stage], count: stageCounts.get(stage) ?? 0})),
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
  return customers.filter(c => {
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
          const brands = splitBrandLabels(c.crm?.brands).map(s => s.toLowerCase());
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
      c.name, c.contact, c.phone, c.address, c.email,
      c.crm?.cityPort, c.crm?.brands, c.crm?.needs, c.crm?.latestSummary, c.crm?.owner, c.crm?.role,
    ].filter(Boolean).join(' ').toLowerCase().includes(q);
  });
}

export function allCrmOwners(customers: readonly Customer[]): string[] {
  const set = new Set<string>();
  for (const c of customers) {
    for (const o of splitOwners(c.crm?.owner)) set.add(o);
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

export type FeishuCacheRecord = {
  record_id?: string;
  customer?: string;
  tier_code?: string;
  stage?: string;
  todo_status?: string;
  last_speaker?: string;
  owner?: string;
  silent_days?: number | null;
  next_followup?: string;
  last_interaction?: string;
  updated_at?: string;
  city_port?: string;
  volume?: string;
  brands?: string;
  cycle?: string;
  role?: string;
  needs?: string;
  latest_summary?: string;
  next_action?: string;
  history_log?: string;
  whatsapp?: string;
  whatsapp_url?: string;
  meta_url?: string;
};

const FEISHU_CRM_KEYS = [
  'tier', 'stage', 'todoStatus', 'lastSpeaker', 'owner', 'silentDays',
  'nextFollowup', 'lastInteraction', 'cityPort', 'volume', 'brands', 'cycle',
  'role', 'needs', 'latestSummary', 'nextAction', 'historyLog',
  'whatsapp', 'whatsappUrl', 'metaUrl',
] as const;

const FEISHU_KEY_TO_RAW: Record<(typeof FEISHU_CRM_KEYS)[number], keyof FeishuCacheRecord> = {
  tier: 'tier_code',
  stage: 'stage',
  todoStatus: 'todo_status',
  lastSpeaker: 'last_speaker',
  owner: 'owner',
  silentDays: 'silent_days',
  nextFollowup: 'next_followup',
  lastInteraction: 'last_interaction',
  cityPort: 'city_port',
  volume: 'volume',
  brands: 'brands',
  cycle: 'cycle',
  role: 'role',
  needs: 'needs',
  latestSummary: 'latest_summary',
  nextAction: 'next_action',
  historyLog: 'history_log',
  whatsapp: 'whatsapp',
  whatsappUrl: 'whatsapp_url',
  metaUrl: 'meta_url',
};

export function feishuCrmSignature(crm: CustomerCrm, rawRec?: FeishuCacheRecord): string {
  const payload = FEISHU_CRM_KEYS.map(k => {
    const rawKey = FEISHU_KEY_TO_RAW[k];
    const present = rawRec ? Object.prototype.hasOwnProperty.call(rawRec, rawKey) : crm[k] !== undefined;
    return [k, present, crm[k] ?? null];
  });
  const raw = JSON.stringify(payload);
  let h1 = 0x811c9dc5;
  let h2 = 0xcbf29ce4;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function feishuRecordToCustomer(rec: FeishuCacheRecord): Customer | null {
  const name = String(rec.customer ?? '').trim();
  if (!name) return null;
  const tier = (['A', 'B', 'C', 'D'].includes(String(rec.tier_code)) ? rec.tier_code : 'B') as CrmTier;
  const stage = (CRM_STAGES.includes(rec.stage as CrmStage) ? rec.stage : '① 新线索/未破冰') as CrmStage;
  const crm: CustomerCrm = {
    ...(rec.record_id ? {recordId: rec.record_id} : {}),
    tier,
    stage,
    ...(rec.todo_status ? {todoStatus: rec.todo_status} : {}),
    ...(rec.last_speaker ? {lastSpeaker: rec.last_speaker} : {}),
    ...(rec.owner ? {owner: rec.owner} : {}),
    ...(typeof rec.silent_days === 'number' && Number.isFinite(rec.silent_days) && rec.silent_days >= 0 ? {silentDays: rec.silent_days} : {}),
    ...(rec.next_followup ? {nextFollowup: rec.next_followup} : {}),
    ...(rec.last_interaction ? {lastInteraction: rec.last_interaction} : {}),
    ...(rec.city_port ? {cityPort: rec.city_port} : {}),
    ...(rec.volume ? {volume: rec.volume} : {}),
    ...(rec.brands ? {brands: rec.brands} : {}),
    ...(rec.cycle ? {cycle: rec.cycle} : {}),
    ...(rec.role ? {role: rec.role} : {}),
    ...(rec.needs ? {needs: rec.needs} : {}),
    ...(rec.latest_summary ? {latestSummary: rec.latest_summary} : {}),
    ...(rec.next_action ? {nextAction: rec.next_action} : {}),
    ...(rec.history_log ? {historyLog: rec.history_log} : {}),
    ...(rec.whatsapp ? {whatsapp: rec.whatsapp} : {}),
    ...(rec.whatsapp_url ? {whatsappUrl: rec.whatsapp_url} : {}),
    ...(rec.meta_url ? {metaUrl: rec.meta_url} : {}),
  };
  crm.feishuSnapshotHash = feishuCrmSignature(crm, rec);
  return {
    id: rec.record_id ? `feishu-${rec.record_id}` : uid(),
    name,
    address: rec.city_port || '',
    contact: name,
    phone: rec.whatsapp || '',
    registration: '',
    email: '',
    note: '',
    disabled: false,
    version: 1,
    updated: rec.updated_at || new Date().toISOString(),
    crm,
  };
}

const normCustomerKey = (name: string) => name.trim().replace(/[ \u3000]+/g, ' ').toLowerCase();

/**
 * Losslessly merge Feishu CRM records into existing workspace customers.
 * - Matches by `crm.recordId` first.
 * - Only binds by normalized name when there is a UNIQUE existing customer with
 *   that name that is NOT yet bound to any Feishu `recordId` (prevents colliding
 *   two distinct Feishu customers who happen to share a name).
 * - Guarantees unique customer IDs across the merged array.
 */
export type MergeFeishuOptions = {
  now?: string;
  /**
   * When true (offline cache fallback after live Feishu pull failed), never overwrite
   * existing customers' stage or tier with potentially stale archive data.
   */
  offlineFallback?: boolean;
};

export function mergeFeishuCustomers(
  existing: readonly Customer[],
  incoming: readonly FeishuCacheRecord[],
  nowOrOpts?: string | MergeFeishuOptions,
): {
  customers: Customer[];
  added: number;
  updated: number;
  preservedLocal: number;
  unchanged: number;
  stageOrTierChangedIds: string[];
} {
  const now = typeof nowOrOpts === 'string' ? nowOrOpts : (nowOrOpts?.now ?? new Date().toISOString());
  const offlineFallback = typeof nowOrOpts === 'object' && Boolean(nowOrOpts?.offlineFallback);
  const next = existing.map(c => structuredClone(c));
  const usedIds = new Set(next.map(c => c.id));
  const byRecordId = new Map<string, number>();
  const unboundByName = new Map<string, number[]>();
  const stageOrTierChangedIds: string[] = [];

  next.forEach((c, idx) => {
    if (c.crm?.recordId) {
      byRecordId.set(c.crm.recordId, idx);
    } else {
      const key = normCustomerKey(c.name);
      if (key) {
        const list = unboundByName.get(key) ?? [];
        list.push(idx);
        unboundByName.set(key, list);
      }
    }
  });

  // Pre-count unmatched incoming names so two same-name Feishu records in the same batch
  // never arbitrarily bind to a single local unbound customer depending on input order.
  const rawRecordByIdx = new WeakMap<Customer, FeishuCacheRecord>();
  const convertedList: Customer[] = [];
  for (const raw of incoming) {
    const c = feishuRecordToCustomer(raw);
    if (!c) continue;
    rawRecordByIdx.set(c, raw);
    convertedList.push(c);
  }
  const incomingUnmatchedNameCounts = new Map<string, number>();
  for (const converted of convertedList) {
    const recId = converted.crm?.recordId;
    if (recId && byRecordId.has(recId)) continue;
    const nameKey = normCustomerKey(converted.name);
    if (nameKey) incomingUnmatchedNameCounts.set(nameKey, (incomingUnmatchedNameCounts.get(nameKey) ?? 0) + 1);
  }

  let added = 0;
  let updated = 0;
  let preservedLocal = 0;
  let unchanged = 0;
  for (const converted of convertedList) {
    const recId = converted.crm?.recordId;
    const nameKey = normCustomerKey(converted.name);

    let matchIdx: number | undefined = recId ? byRecordId.get(recId) : undefined;
    if (matchIdx === undefined) {
      const candidates = unboundByName.get(nameKey) ?? [];
      if (candidates.length === 1 && (incomingUnmatchedNameCounts.get(nameKey) ?? 0) === 1) {
        matchIdx = candidates[0];
        if (recId) unboundByName.delete(nameKey);
      }
    }

    if (matchIdx === undefined) {
      if (usedIds.has(converted.id)) {
        converted.id = uid();
      }
      usedIds.add(converted.id);
      next.push(converted);
      const idx = next.length - 1;
      if (recId) {
        byRecordId.set(recId, idx);
      } else if (nameKey) {
        const list = unboundByName.get(nameKey) ?? [];
        list.push(idx);
        unboundByName.set(nameKey, list);
      }
      added++;
    } else {
      const cur = next[matchIdx];
      const incomingCrm = converted.crm ?? {};
      const incomingHash = incomingCrm.feishuSnapshotHash ?? feishuCrmSignature(incomingCrm);
      const prevHash = cur.crm?.feishuSnapshotHash;
      const isLocallyEdited = Boolean(cur.crm?.localCrmEdited);

      // Re-importing the exact same Feishu snapshot never overwrites local workbench edits.
      if (prevHash && prevHash === incomingHash) {
        const nextAddress = cur.address || converted.address;
        const nextPhone = cur.phone || converted.phone;
        if (nextAddress !== cur.address || nextPhone !== cur.phone) {
          next[matchIdx] = {...cur, address: nextAddress, phone: nextPhone, version: cur.version + 1, updated: now};
          updated++;
        } else {
          unchanged++;
        }
        if (recId) byRecordId.set(recId, matchIdx);
        continue;
      }

      // If this customer has been edited inside the workbench, protect ALL local CRM state
      // (including fields explicitly cleared by the user) and never overwrite or re-fill CRM fields.
      if (isLocallyEdited) {
        const protectedCrm: CustomerCrm = {...(cur.crm ?? {})};
        let changed = false;
        if (recId && !protectedCrm.recordId) {
          protectedCrm.recordId = recId;
          changed = true;
        }
        const nextAddress = cur.address || converted.address;
        const nextPhone = cur.phone || converted.phone;
        if (changed || nextAddress !== cur.address || nextPhone !== cur.phone) {
          next[matchIdx] = {
            ...cur,
            address: nextAddress,
            phone: nextPhone,
            crm: protectedCrm,
            version: cur.version + 1,
            updated: now,
          };
        }
        if (recId) byRecordId.set(recId, matchIdx);
        preservedLocal++;
        continue;
      }

      // Sync Feishu-owned keys cleanly, removing fields that Feishu explicitly cleared to empty
      // (while preserving fields that were simply omitted by a partial legacy JSON record).
      const mergedCrm: CustomerCrm = {...(cur.crm ?? {})};
      if (recId) mergedCrm.recordId = recId;
      let skippedProtectedOfflineField = false;
      for (const k of FEISHU_CRM_KEYS) {
        if (offlineFallback && (k === 'stage' || k === 'tier')) {
          // Offline fallback cache cannot prove it is newer than confirmed live writebacks:
          // never overwrite existing stage or tier.
          if (cur.crm?.[k] !== undefined) {
            if (cur.crm[k] !== incomingCrm[k]) skippedProtectedOfflineField = true;
            continue;
          }
        }
        const incVal = incomingCrm[k];
        if (incVal !== undefined && incVal !== '') {
          (mergedCrm as Record<string, unknown>)[k] = incVal;
        } else {
          // If the raw incoming record explicitly provided this field as empty/null, clear the stale value.
          const rawRec = rawRecordByIdx.get(converted);
          const rawKey = FEISHU_KEY_TO_RAW[k];
          if (rawRec && rawKey && Object.prototype.hasOwnProperty.call(rawRec, rawKey)) {
            delete (mergedCrm as Record<string, unknown>)[k];
          }
        }
      }
      if (mergedCrm.tier !== 'D') delete mergedCrm.archivedPrevTier;
      if (!skippedProtectedOfflineField) {
        mergedCrm.feishuSnapshotHash = incomingHash;
      }
      const crmDiffers = JSON.stringify(mergedCrm) !== JSON.stringify(cur.crm ?? {});
      const nextAddress = cur.address || converted.address;
      const nextPhone = cur.phone || converted.phone;
      if (!crmDiffers && nextAddress === cur.address && nextPhone === cur.phone) {
        if (recId) byRecordId.set(recId, matchIdx);
        unchanged++;
        continue;
      }
      if (cur.crm?.stage !== mergedCrm.stage || cur.crm?.tier !== mergedCrm.tier) {
        stageOrTierChangedIds.push(cur.id);
      }
      next[matchIdx] = {
        ...cur,
        address: nextAddress,
        phone: nextPhone,
        crm: mergedCrm,
        version: cur.version + 1,
        updated: now,
      };
      if (recId) byRecordId.set(recId, matchIdx);
      updated++;
    }
  }
  return {customers: next, added, updated, preservedLocal, unchanged, stageOrTierChangedIds};
}

export type FeishuPushItem = {
  customerId: string;
  recordId: string;
  tier?: CrmTier;
  stage?: CrmStage;
  latestSummary?: string;
  nextAction?: string;
  needs?: string;
  cityPort?: string;
  whatsapp?: string;
};

/**
 * Build Feishu writeback payloads for all customers (active AND archived D-tier)
 * that still have unconfirmed local CRM edits waiting to sync to Feishu.
 */
export function buildPendingFeishuPushItems(customers: readonly Customer[]): FeishuPushItem[] {
  const out: FeishuPushItem[] = [];
  for (const c of customers) {
    const recId = c.crm?.recordId;
    const pending = c.crm?.pendingSyncFields;
    if (!recId || !/^rec[A-Za-z0-9_-]+$/.test(recId) || !pending?.length) continue;
    const item: FeishuPushItem = {customerId: c.id, recordId: recId};
    let hasAny = false;
    for (const k of pending) {
      if (k === 'tier' && c.crm?.tier) { item.tier = c.crm.tier; hasAny = true; }
      else if (k === 'stage' && c.crm?.stage) { item.stage = c.crm.stage; hasAny = true; }
      else if (k === 'latestSummary') { item.latestSummary = c.crm?.latestSummary ?? ''; hasAny = true; }
      else if (k === 'nextAction') { item.nextAction = c.crm?.nextAction ?? ''; hasAny = true; }
      else if (k === 'needs') { item.needs = c.crm?.needs ?? ''; hasAny = true; }
      else if (k === 'cityPort') { item.cityPort = c.crm?.cityPort ?? ''; hasAny = true; }
      else if (k === 'whatsapp') { item.whatsapp = c.crm?.whatsapp ?? ''; hasAny = true; }
    }
    if (hasAny) out.push(item);
  }
  return out;
}

export type DrawerDraftShape = {
  name: string;
  address: string;
  contact: string;
  phone: string;
  registration: string;
  email: string;
  note: string;
  language?: Customer['language'];
  currency?: Customer['currency'];
  crm?: CustomerCrm;
};

const TOP_FIELD_LABELS: Record<Exclude<keyof DrawerDraftShape, 'crm'>, string> = {
  name: '客户名称',
  address: '地址',
  contact: '联系人',
  phone: '电话',
  registration: '税号/注册号',
  email: '邮箱',
  note: '客户备注',
  language: '单证语言',
  currency: '默认币种',
};

const CRM_FIELD_LABELS: Partial<Record<keyof CustomerCrm, string>> = {
  tier: '客户档位',
  stage: '销售阶段',
  owner: '跟进人',
  cityPort: '城市/目的港',
  volume: '体量分级',
  brands: '意向品牌',
  cycle: '预计周期',
  role: '客户身份',
  needs: '核心需求',
  latestSummary: '最新沟通摘要',
  nextAction: '下一步动作',
  nextFollowup: '下次跟进日期',
  whatsapp: 'WhatsApp',
  whatsappUrl: 'WhatsApp 链接',
  metaUrl: 'Meta 链接',
  todoStatus: '今日待办状态',
  lastSpeaker: '最后发言方',
};

const INTERNAL_CRM_META_KEYS = new Set<string>([
  'recordId',
  'feishuSnapshotHash',
  'localCrmEdited',
  'pendingSyncFields',
  'archivedPrevTier',
]);

function normFieldValue(v: unknown): unknown {
  return v === undefined || v === null || v === '' ? '' : v;
}

/**
 * 3-way merge for the Customer Detail Drawer:
 * - Compares `edited` against `base` (captured when the drawer opened) to identify ONLY
 *   the fields the user intentionally modified.
 * - Detects true same-field conflicts when `latest` (updated concurrently by Feishu pull)
 *   also changed one of the user's modified fields to a different value.
 * - Otherwise overlays ONLY user-modified fields onto `latest`, ensuring a note-only edit
 *   never reverts or writes back stale stage/tier values from when the drawer opened.
 */
export function mergeDrawerDraftChanges(
  base: DrawerDraftShape,
  edited: DrawerDraftShape,
  latest: DrawerDraftShape,
):
  | {ok: true; merged: DrawerDraftShape; changedCrmKeys: (keyof CustomerCrm)[]}
  | {ok: false; conflicts: string[]} {
  const conflicts: string[] = [];
  const merged: DrawerDraftShape = {
    ...latest,
    crm: latest.crm ? {...latest.crm} : undefined,
  };

  for (const key of Object.keys(TOP_FIELD_LABELS) as Exclude<keyof DrawerDraftShape, 'crm'>[]) {
    const bVal = normFieldValue(base[key]);
    const eVal = normFieldValue(edited[key]);
    if (bVal === eVal) continue;
    const lVal = normFieldValue(latest[key]);
    if (lVal !== bVal && lVal !== eVal) {
      conflicts.push(TOP_FIELD_LABELS[key]);
      continue;
    }
    if (eVal === '' && (key === 'language' || key === 'currency')) {
      delete merged[key];
    } else {
      (merged as Record<string, unknown>)[key] = edited[key];
    }
  }

  const baseCrm = base.crm ?? {};
  const editedCrm = edited.crm ?? {};
  const latestCrm = latest.crm ?? {};
  const allCrmKeys = new Set<string>([...Object.keys(baseCrm), ...Object.keys(editedCrm)]);
  const changedCrmKeys: (keyof CustomerCrm)[] = [];
  const nextCrm: CustomerCrm = {...latestCrm};

  for (const rawKey of allCrmKeys) {
    if (INTERNAL_CRM_META_KEYS.has(rawKey)) continue;
    const key = rawKey as keyof CustomerCrm;
    const bVal = normFieldValue(baseCrm[key]);
    const eVal = normFieldValue(editedCrm[key]);
    if (bVal === eVal) continue;
    const lVal = normFieldValue(latestCrm[key]);
    if (lVal !== bVal && lVal !== eVal) {
      conflicts.push(CRM_FIELD_LABELS[key] ?? rawKey);
      continue;
    }
    changedCrmKeys.push(key);
    if (eVal === '') {
      delete (nextCrm as Record<string, unknown>)[key];
    } else {
      (nextCrm as Record<string, unknown>)[key] = editedCrm[key];
    }
  }

  if (conflicts.length > 0) {
    return {ok: false, conflicts};
  }
  merged.crm = Object.keys(nextCrm).length ? nextCrm : undefined;
  return {ok: true, merged, changedCrmKeys};
}

/**
 * Reconcile a queued/retried Feishu push item against the live customer state right before sending.
 * - Drops fields that were already confirmed (no longer in `pendingSyncFields`) or superseded
 *   by a newer local edit (live value !== queued value).
 * - Returns `null` when nothing in the queued item should be sent anymore.
 */
export function reconcileQueuedFeishuItem(
  item: FeishuPushItem,
  liveCustomer: Customer | undefined,
): FeishuPushItem | null {
  if (!liveCustomer?.crm) return null;
  const recId = liveCustomer.crm.recordId;
  if (!recId || recId !== item.recordId) return null;
  const pending = new Set(liveCustomer.crm.pendingSyncFields ?? []);
  if (!pending.size) return null;

  const next: FeishuPushItem = {customerId: item.customerId, recordId: recId};
  let hasField = false;
  if (item.tier !== undefined && pending.has('tier') && liveCustomer.crm.tier === item.tier) {
    next.tier = item.tier;
    hasField = true;
  }
  if (item.stage !== undefined && pending.has('stage') && liveCustomer.crm.stage === item.stage) {
    next.stage = item.stage;
    hasField = true;
  }
  if (item.latestSummary !== undefined && pending.has('latestSummary') && (liveCustomer.crm.latestSummary ?? '') === item.latestSummary) {
    next.latestSummary = item.latestSummary;
    hasField = true;
  }
  if (item.nextAction !== undefined && pending.has('nextAction') && (liveCustomer.crm.nextAction ?? '') === item.nextAction) {
    next.nextAction = item.nextAction;
    hasField = true;
  }
  if (item.needs !== undefined && pending.has('needs') && (liveCustomer.crm.needs ?? '') === item.needs) {
    next.needs = item.needs;
    hasField = true;
  }
  if (item.cityPort !== undefined && pending.has('cityPort') && (liveCustomer.crm.cityPort ?? '') === item.cityPort) {
    next.cityPort = item.cityPort;
    hasField = true;
  }
  if (item.whatsapp !== undefined && pending.has('whatsapp') && (liveCustomer.crm.whatsapp ?? '') === item.whatsapp) {
    next.whatsapp = item.whatsapp;
    hasField = true;
  }
  return hasField ? next : null;
}

/**
 * Find the matching record inside a deferred live Feishu snapshot for a given customer,
 * and overlay its Feishu-owned CRM fields onto `latestDraft` for accurate 3-way conflict detection
 * when the snapshot arrived while the drawer had unsaved edits.
 */
export function overlayDeferredFeishuRecord(
  target: Customer,
  latestDraft: DrawerDraftShape,
  deferredRecords: readonly FeishuCacheRecord[] | null | undefined,
): DrawerDraftShape {
  if (!deferredRecords?.length) return latestDraft;
  const recId = target.crm?.recordId;
  const targetNameKey = normCustomerKey(target.name);
  let matchedRaw: FeishuCacheRecord | undefined;
  if (recId) {
    matchedRaw = deferredRecords.find(r => r.record_id === recId);
  } else if (targetNameKey) {
    const sameName = deferredRecords.filter(r => normCustomerKey(String(r.customer ?? '')) === targetNameKey);
    if (sameName.length === 1) matchedRaw = sameName[0];
  }
  if (!matchedRaw) return latestDraft;
  const converted = feishuRecordToCustomer(matchedRaw);
  if (!converted?.crm) return latestDraft;
  // Never overwrite locally edited / pending-sync CRM fields with older remote Feishu data.
  if (target.crm?.localCrmEdited) {
    return latestDraft;
  }
  const pendingSet = new Set(target.crm?.pendingSyncFields ?? []);

  const mergedCrm: CustomerCrm = {...(latestDraft.crm ?? {})};
  if (converted.crm.recordId) mergedCrm.recordId = converted.crm.recordId;
  for (const k of FEISHU_CRM_KEYS) {
    if (pendingSet.has(k)) continue;
    const incVal = converted.crm[k];
    if (incVal !== undefined && incVal !== '') {
      (mergedCrm as Record<string, unknown>)[k] = incVal;
    } else {
      const rawKey = FEISHU_KEY_TO_RAW[k];
      if (rawKey && Object.prototype.hasOwnProperty.call(matchedRaw, rawKey)) {
        delete (mergedCrm as Record<string, unknown>)[k];
      }
    }
  }
  if (converted.crm.feishuSnapshotHash) {
    mergedCrm.feishuSnapshotHash = converted.crm.feishuSnapshotHash;
  }
  return {
    ...latestDraft,
    address: latestDraft.address || converted.address,
    phone: latestDraft.phone || converted.phone,
    crm: mergedCrm,
  };
}

/**
 * Filter follow-up logs belonging to a specific customer without leaking logs
 * across distinct customers that share the same name.
 */
export function logsForCustomer(
  logs: readonly CrmFollowupLog[],
  customer: Customer,
  allCustomers: readonly Customer[],
): CrmFollowupLog[] {
  const targetKey = normCustomerKey(customer.name);
  const sameNameCount = allCustomers.filter(c => normCustomerKey(c.name) === targetKey).length;
  return logs.filter(l => {
    if (l.customerId) return l.customerId === customer.id;
    return sameNameCount === 1 && normCustomerKey(l.customerName) === targetKey;
  });
}

export type FeishuLogRecord = {
  record_id?: string;
  time?: string;
  customer?: string;
  customer_record_ids?: string[];
  channel?: string;
  action_type?: string;
  summary?: string;
  detail?: string;
  owner?: string;
};

/**
 * Losslessly merge follow-up logs pulled from Feishu Base into workspace `crmLogs`.
 * Deduplicates by stable `feishu-log-${record_id}` ID so re-polling never creates duplicates.
 */
export function mergeFeishuLogs(
  existing: readonly CrmFollowupLog[],
  incoming: readonly FeishuLogRecord[],
  customers: readonly Customer[],
): {logs: CrmFollowupLog[]; added: number} {
  if (!incoming.length) return {logs: [...existing], added: 0};
  const existingIds = new Set(existing.map(l => l.id));
  const customerIdByRecordId = new Map<string, {id: string; name: string}>();
  for (const c of customers) {
    if (c.crm?.recordId) customerIdByRecordId.set(c.crm.recordId, {id: c.id, name: c.name});
  }
  const toPrepend: CrmFollowupLog[] = [];
  for (const raw of incoming) {
    const rid = String(raw.record_id || '').trim();
    const summary = String(raw.summary || '').trim();
    const detail = String(raw.detail || '').trim();
    if (!rid || (!summary && !detail)) continue;
    const id = `feishu-log-${rid}`;
    if (existingIds.has(id)) continue;
    existingIds.add(id);
    const linkedRecId = Array.isArray(raw.customer_record_ids) ? raw.customer_record_ids[0] : undefined;
    const matched = linkedRecId ? customerIdByRecordId.get(linkedRecId) : undefined;
    toPrepend.push({
      id,
      time: String(raw.time || '').trim() || new Date().toLocaleString('zh-CN', {hour12: false}),
      ...(matched ? {customerId: matched.id} : {}),
      customerName: matched?.name || String(raw.customer || '').trim() || '未关联客户',
      channel: String(raw.channel || '').trim() || '飞书记录',
      actionType: String(raw.action_type || '').trim() || '跟进记录',
      summary: summary || detail.slice(0, 80),
      detail,
      owner: String(raw.owner || '').trim() || '飞书',
    });
  }
  if (!toPrepend.length) return {logs: [...existing], added: 0};
  return {logs: [...toPrepend, ...existing], added: toPrepend.length};
}

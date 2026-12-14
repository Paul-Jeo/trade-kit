import {uid, type Data, type Customer} from '../domain.ts';
import {mergeFeishuLogs} from './logs.ts';
import type {FeishuCacheRecord, FeishuLogRecord} from './feishu-types.ts';
import {normCustomerKey, feishuRecordToCustomer, FEISHU_CRM_KEYS, applyFeishuField} from './records.ts';

export type MergeFeishuOptions = {now?: string; offlineFallback?: boolean; preserve?: (id: string) => boolean};

// Both import and the open drawer must resolve an id before considering a unique, unbound name.
export function matchFeishuRows(customers: readonly Customer[], records: readonly FeishuCacheRecord[]) {
  const byId = new Map<string, number>();
  const byName = new Map<string, number | null>();
  customers.forEach((c, index) => {
    if (c.crm?.recordId) byId.set(c.crm.recordId, index);
    else {
      const name = normCustomerKey(c.name);
      if (name) byName.set(name, byName.has(name) ? null : index);
    }
  });

  const unmatched = new Map<string, number>();
  const rows = records.flatMap(raw => {
    const name = normCustomerKey(String(raw.customer ?? ''));
    if (!name) return [];
    const id = raw.record_id;
    if (!id || !byId.has(id)) unmatched.set(name, (unmatched.get(name) ?? 0) + 1);
    return [{raw, name, id}];
  });
  let next = customers.length;
  return rows.map(({raw, name, id}) => {
    const bound = id ? byId.get(id) : undefined;
    const single = unmatched.get(name) === 1 ? byName.get(name) : undefined;
    const index = bound ?? single ?? next++;
    if (id) byId.set(id, index);
    return {raw, index};
  });
}

export function mergeFeishuCustomers(
  existing: readonly Customer[], incoming: readonly FeishuCacheRecord[], nowOrOpts?: string | MergeFeishuOptions,
) {
  const {now = new Date().toISOString(), offlineFallback, preserve} =
    typeof nowOrOpts === 'string' ? {now: nowOrOpts} : (nowOrOpts ?? {});
  const next = [...existing];
  const usedIds = new Set(next.map(c => c.id));
  const stageOrTierChangedIds: string[] = [];
  let added = 0, updated = 0, preservedLocal = 0, unchanged = 0;
  for (const {raw, index} of matchFeishuRows(existing, incoming)) {
    const current = next[index];
    if (current && preserve?.(current.id)) {
      preservedLocal++;
      continue;
    }
    const customer = feishuRecordToCustomer(raw)!;
    if (!current) {
      if (usedIds.has(customer.id)) customer.id = uid();
      usedIds.add(customer.id);
      next.push(customer);
      added++;
      continue;
    }

    const address = current.address || customer.address;
    const phone = current.phone || customer.phone;
    const incomingCrm = customer.crm!;
    const crm = {...current.crm};
    const sameSnapshot = crm.feishuSnapshotHash === incomingCrm.feishuSnapshotHash;
    const protectLocal = !sameSnapshot && crm.localCrmEdited;

    if (!sameSnapshot) {
      if (incomingCrm.recordId) crm.recordId = incomingCrm.recordId;
      if (!protectLocal) {
        let skipped = false;
        for (const key of FEISHU_CRM_KEYS) {
          // Offline rows cannot supersede a confirmed stage or tier.
          if (offlineFallback && (key === 'stage' || key === 'tier') && crm[key] !== undefined) {
            if (crm[key] !== incomingCrm[key]) skipped = true;
          } else {
            applyFeishuField(crm, incomingCrm, raw, key);
          }
        }
        if (crm.tier !== 'D') delete crm.archivedPrevTier;
        if (!skipped) crm.feishuSnapshotHash = incomingCrm.feishuSnapshotHash;
      }
    }

    const changed = address !== current.address || phone !== current.phone || JSON.stringify(crm) !== JSON.stringify(current.crm ?? {});
    if (changed) {
      if (current.crm?.stage !== crm.stage || current.crm?.tier !== crm.tier) stageOrTierChangedIds.push(current.id);
      next[index] = {...current, address, phone, crm, version: current.version + 1, updated: now};
    }
    if (protectLocal) preservedLocal++;
    else if (changed) updated++;
    else unchanged++;
  }
  return {customers: next, added, updated, preservedLocal, unchanged, stageOrTierChangedIds};
}

// Match customers before logs so a first import can link a new customer's history.
export function mergeSnapshot(
  data: Data,
  records: readonly FeishuCacheRecord[],
  logs: readonly FeishuLogRecord[],
  offlineFallback: boolean,
  preserve?: MergeFeishuOptions['preserve'],
) {
  const merged = mergeFeishuCustomers(data.customers ?? [], records, {offlineFallback, preserve});
  const history = mergeFeishuLogs(data.crmLogs ?? [], logs, merged.customers);
  // A protected local record may still gain a missing remote id or phone number.
  const changed = history.added > 0 || merged.customers.some((customer, i) => customer !== data.customers?.[i]);
  return {
    ...merged,
    logsAdded: history.added,
    changed,
    data: changed ? {...data, customers: merged.customers, crmLogs: history.logs} : data,
  };
}

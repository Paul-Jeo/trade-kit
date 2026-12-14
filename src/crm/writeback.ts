import type {Customer, CustomerCrm} from '../domain.ts';
import {SYNCABLE_CRM_KEYS, type FeishuPushItem} from './feishu-types.ts';

export function patchCustomerCrm(
  c: Customer,
  patch: Partial<CustomerCrm>,
  updated = new Date().toISOString(),
): Customer {
  const prev = c.crm ?? {};
  const changedKeys = new Set(Object.keys(patch) as (keyof CustomerCrm)[]);
  const nextCrm = editCrm(prev, {...prev, ...patch}, changedKeys);
  return {...c, crm: nextCrm, version: c.version + 1, updated};
}

export function restoreArchivedCustomer(c: Customer, updated = new Date().toISOString()): Customer {
  const target: 'A' | 'B' | 'C' = c.crm?.archivedPrevTier ?? 'B';
  return patchCustomerCrm(c, {tier: target}, updated);
}

export function pendingUpdate(
  customer: Customer,
  queued?: FeishuPushItem,
  changedKeys?: ReadonlySet<keyof CustomerCrm>,
): FeishuPushItem | null {
  const crm = customer.crm;
  const recordId = crm?.recordId;
  if (!recordId || !crm.pendingSyncFields?.length) return null;
  if (queued ? recordId !== queued.recordId : !/^rec[A-Za-z0-9_-]+$/.test(recordId)) return null;

  const item: FeishuPushItem = {customerId: customer.id, recordId};
  let changed = false;
  for (const key of SYNCABLE_CRM_KEYS) {
    if (!crm.pendingSyncFields.includes(key) || (changedKeys && !changedKeys.has(key))) continue;
    const value = key === 'stage' || key === 'tier' ? crm[key] : (crm[key] ?? '');
    if (value === undefined || (queued && queued[key] !== value)) continue;
    Object.assign(item, {[key]: value});
    changed = true;
  }
  return changed ? item : null;
}

export function buildPendingFeishuPushItems(customers: readonly Customer[]): FeishuPushItem[] {
  return customers.flatMap((customer) => pendingUpdate(customer) ?? []);
}

// A queued write may have been confirmed or superseded while it waited.
export function reconcileQueuedFeishuItem(item: FeishuPushItem, live: Customer | undefined): FeishuPushItem | null {
  if (!live) return null;
  const next = pendingUpdate(live, item);
  return next && {...next, customerId: item.customerId};
}

export function editCrm(prev: CustomerCrm, value: CustomerCrm, changed: ReadonlySet<keyof CustomerCrm>): CustomerCrm {
  const pending = new Set(prev.pendingSyncFields ?? []);
  for (const key of SYNCABLE_CRM_KEYS) if (changed.has(key)) pending.add(key);
  const next = {...value, localCrmEdited: true};
  if (pending.size) next.pendingSyncFields = [...pending];
  if (changed.has('tier')) {
    if (next.tier === 'D' && prev.tier !== 'D') {
      if (prev.tier) next.archivedPrevTier = prev.tier;
      else delete next.archivedPrevTier;
    } else if (next.tier && next.tier !== 'D') {
      delete next.archivedPrevTier;
    }
  }
  return next;
}

// A response can confirm only the exact values still displayed on the same customer.
export function confirmFeishuWrites(
  customers: Customer[],
  sent: readonly FeishuPushItem[],
  settled: ReadonlySet<string>,
) {
  const byId = new Map(sent.map((item) => [item.customerId, item]));
  return customers.map((customer) => {
    const patch = byId.get(customer.id);
    const crm = customer.crm;
    if (!patch || !crm || crm.recordId !== patch.recordId) return customer;
    const confirmed = new Set<string>();
    let superseded = false;
    for (const key of SYNCABLE_CRM_KEYS) {
      if (patch[key] === undefined) continue;
      if (patch[key] === (crm[key] ?? '')) confirmed.add(key);
      else superseded = true;
    }
    const remaining = (crm.pendingSyncFields ?? []).filter((key) => !confirmed.has(key));
    const next = {...crm};
    if (remaining.length) next.pendingSyncFields = remaining;
    else delete next.pendingSyncFields;
    if (remaining.length || !settled.has(customer.id) || superseded) next.localCrmEdited = true;
    else delete next.localCrmEdited;
    return {...customer, crm: next};
  });
}

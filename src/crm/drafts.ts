import type {Customer, CustomerCrm} from '../domain.ts';
import type {CustomerInput} from '../customers.ts';
import type {FeishuCacheRecord} from './feishu-types.ts';
import {feishuRecordToCustomer, FEISHU_CRM_KEYS, applyFeishuField} from './records.ts';
import {matchFeishuRows} from './merge.ts';

export type DrawerDraftShape = CustomerInput;

type DrawerEdit = {base: CustomerInput; draft: CustomerInput};

// A new log refreshes the displayed summary without turning it into a manual edit.
export function followLatestLog(edit: DrawerEdit, current: CustomerCrm | undefined): DrawerEdit {
  const previous = edit.base.crm?.latestSummary;
  if (!current || previous === current.latestSummary || previous !== edit.draft.crm?.latestSummary) return edit;
  const {latestSummary, lastInteraction} = current;
  const apply = (d: CustomerInput) => ({...d, crm: {...d.crm, latestSummary, lastInteraction}});
  return {base: apply(edit.base), draft: apply(edit.draft)};
}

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

// Only overlay intentional edits. Two different edits of the same field require a decision.
export function mergeDrawerDraftChanges(
  base: DrawerDraftShape,
  edited: DrawerDraftShape,
  latest: DrawerDraftShape,
): {ok: true; merged: DrawerDraftShape; changedCrmKeys: (keyof CustomerCrm)[]} | {ok: false; conflicts: string[]} {
  const conflicts: string[] = [];
  const merged = {...latest};
  function changed(before: unknown, after: unknown, current: unknown, label: string) {
    const original = before ?? '', edited = after ?? '', saved = current ?? '';
    if (original === edited) return false;
    if (saved === original || saved === edited) return true;
    conflicts.push(label);
    return false;
  }

  for (const key of Object.keys(TOP_FIELD_LABELS) as (keyof typeof TOP_FIELD_LABELS)[]) {
    if (!changed(base[key], edited[key], latest[key], TOP_FIELD_LABELS[key])) continue;
    if ((key === 'language' || key === 'currency') && !edited[key]) delete merged[key];
    else Object.assign(merged, {[key]: edited[key]});
  }

  const changedCrmKeys: (keyof CustomerCrm)[] = [];
  const crm = {...latest.crm};
  const keys = new Set([...Object.keys(base.crm ?? {}), ...Object.keys(edited.crm ?? {})]);
  for (const field of keys) {
    if (INTERNAL_CRM_META_KEYS.has(field)) continue;
    const key = field as keyof CustomerCrm;
    const value = edited.crm?.[key];
    if (!changed(base.crm?.[key], value, latest.crm?.[key], CRM_FIELD_LABELS[key] ?? field)) continue;
    changedCrmKeys.push(key);
    if (value == null || value === '') delete crm[key];
    else Object.assign(crm, {[key]: value});
  }
  if (conflicts.length) return {ok: false, conflicts};
  merged.crm = Object.keys(crm).length ? crm : undefined;
  return {ok: true, merged, changedCrmKeys};
}

export function overlayDeferredFeishuRecord(
  target: Customer,
  latestDraft: DrawerDraftShape,
  deferredRecords: readonly FeishuCacheRecord[] | null | undefined,
  customers: readonly Customer[] = [target],
): DrawerDraftShape {
  if (!deferredRecords?.length || target.crm?.localCrmEdited) return latestDraft;
  const position = customers.findIndex(c => c.id === target.id);
  const matchedRaw = matchFeishuRows(customers, deferredRecords).find(row => row.index === position)?.raw;
  if (!matchedRaw) return latestDraft;
  const converted = feishuRecordToCustomer(matchedRaw);
  if (!converted?.crm) return latestDraft;
  const pendingSet = new Set(target.crm?.pendingSyncFields ?? []);

  const mergedCrm: CustomerCrm = {...(latestDraft.crm ?? {})};
  if (converted.crm.recordId) mergedCrm.recordId = converted.crm.recordId;
  for (const k of FEISHU_CRM_KEYS) {
    if (pendingSet.has(k)) continue;
    applyFeishuField(mergedCrm, converted.crm, matchedRaw, k);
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

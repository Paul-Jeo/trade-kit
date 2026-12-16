import type {Customer, CustomerCrm} from '../domain.ts';
import type {CustomerInput} from '../customers.ts';

export type DrawerDraftShape = CustomerInput;

type DrawerEdit = {base: CustomerInput; draft: CustomerInput};

export function editCrm(
  prev: CustomerCrm,
  value: CustomerCrm,
  changed: ReadonlySet<keyof CustomerCrm>,
): CustomerCrm {
  const next: CustomerCrm = {...value};
  delete next.pendingSyncFields;
  delete next.localCrmEdited;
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

export function patchCustomerCrm(
  c: Customer,
  patch: Partial<CustomerCrm>,
  updated = new Date().toISOString(),
): Customer {
  const prev = c.crm ?? {};
  const changedKeys = new Set(Object.keys(patch) as (keyof CustomerCrm)[]);
  const merged: CustomerCrm = {...prev};
  for (const key of changedKeys) {
    const value = patch[key];
    if (value == null || value === '') delete merged[key];
    else Object.assign(merged, {[key]: value});
  }
  const nextCrm = editCrm(prev, merged, changedKeys);
  return {...c, crm: nextCrm, version: c.version + 1, updated};
}

export function restoreArchivedCustomer(c: Customer, updated = new Date().toISOString()): Customer {
  const target: 'A' | 'B' | 'C' = c.crm?.archivedPrevTier ?? 'B';
  return patchCustomerCrm(c, {tier: target}, updated);
}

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
  silentDays: '静默天数',
  lastInteraction: '最近互动',
  historyLog: '历史记录',
};

// Only overlay intentional edits. Two different edits of the same field require a decision.
export function mergeDrawerDraftChanges(
  base: DrawerDraftShape,
  edited: DrawerDraftShape,
  latest: DrawerDraftShape,
): {ok: true; merged: DrawerDraftShape; changedCrmKeys: (keyof CustomerCrm)[]} | {ok: false; conflicts: string[]} {
  const conflicts: string[] = [];
  const merged = {...latest};
  function changed(before: unknown, after: unknown, current: unknown, label: string) {
    const original = before ?? '', editedValue = after ?? '', saved = current ?? '';
    if (original === editedValue) return false;
    if (saved === original || saved === editedValue) return true;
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
  for (const key of Object.keys(CRM_FIELD_LABELS) as (keyof CustomerCrm)[]) {
    const value = edited.crm?.[key];
    if (!changed(base.crm?.[key], value, latest.crm?.[key], CRM_FIELD_LABELS[key] ?? key)) continue;
    changedCrmKeys.push(key);
    if (value == null || value === '') delete crm[key];
    else Object.assign(crm, {[key]: value});
  }
  if (conflicts.length) return {ok: false, conflicts};
  merged.crm = Object.keys(crm).length ? crm : undefined;
  return {ok: true, merged, changedCrmKeys};
}

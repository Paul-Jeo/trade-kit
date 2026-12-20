import test from 'node:test';
import assert from 'node:assert/strict';
import {type Customer} from '../domain.ts';
import {seed} from '../seed.fixture.ts';
import {create as createCustomer} from '../customers.ts';
import {validateData} from '../../server/validation.ts';
import {guardCrmNotify, isClientModeActive, setClientModeFlag} from '../shared/presentation-state.ts';
import type {Notification} from '../shared/ui-interactions.ts';
import {computeCrmDashboard, filterCrmCustomers} from './model.ts';
import {createCrmLog, logsForCustomer, upsertFollowup} from './logs.ts';
import {volumeTone} from './palette.ts';
import {
  editCrm,
  followLatestLog,
  mergeDrawerDraftChanges,
  patchCustomerCrm,
  restoreArchivedCustomer,
} from './drafts.ts';

function makeCustomer(name: string, crm: NonNullable<Customer['crm']>): Customer {
  return createCustomer({
    name,
    address: crm.cityPort ?? '',
    contact: name,
    phone: crm.whatsapp ?? '',
    registration: '',
    email: '',
    note: '',
    crm,
  });
}

test('CRM model supports D-tier archive/restore roundtrip, dashboard metrics, filters, and server validation', () => {
  const c1 = makeCustomer('張承民', {
    recordId: 'rec1',
    tier: 'A',
    stage: '③ 已报价/方案',
    todoStatus: '🔴 客户刚回·今日必回',
    lastSpeaker: '🔴 客户最后发',
    owner: '陈经理',
    silentDays: 1,
    cityPort: 'Pasay City',
    volume: '100–450kW 中单',
    brands: '晶澳 JA, 隆基 LONGi',
    needs: '650W 100-500kW',
    nextAction: '确认报价与交期',
    metaUrl: 'https://business.facebook.com/latest/inbox/all',
  });
  const c2 = makeCustomer('Alvin Cruz', {
    recordId: 'rec2',
    tier: 'B',
    stage: '⑦ 沉默待激活',
    todoStatus: '🟠 超期未跟',
    owner: 'Paul Zhou',
    silentDays: 9,
    brands: '古瑞瓦特 Growatt',
  });

  const archived = patchCustomerCrm(c1, {tier: 'D'});
  assert.equal(archived.crm?.tier, 'D');
  assert.equal(archived.crm?.archivedPrevTier, 'A');
  assert.equal(archived.crm?.recordId, 'rec1');
  assert.equal(archived.crm?.localCrmEdited, undefined);
  assert.equal(archived.crm?.pendingSyncFields, undefined);

  const restored = restoreArchivedCustomer(archived);
  assert.equal(restored.crm?.tier, 'A');
  assert.equal(restored.crm?.archivedPrevTier, undefined);
  assert.equal(restored.crm?.recordId, 'rec1');

  // Archived customer without recorded previous tier defaults back to B-tier
  const archivedNoPrev = makeCustomer('Default Restore', {tier: 'D', stage: '① 新线索/未破冰'});
  const restoredDefault = restoreArchivedCustomer(archivedNoPrev);
  assert.equal(restoredDefault.crm?.tier, 'B');
  assert.equal(restoredDefault.crm?.archivedPrevTier, undefined);

  // Archiving a C-tier customer remembers C and restores to C
  const cTier = makeCustomer('Tier C Co', {tier: 'C', stage: '② 需求摸底'});
  const archivedC = patchCustomerCrm(cTier, {tier: 'D'});
  assert.equal(archivedC.crm?.archivedPrevTier, 'C');
  assert.equal(restoreArchivedCustomer(archivedC).crm?.tier, 'C');

  const dash = computeCrmDashboard([restored, c2, patchCustomerCrm(c2, {tier: 'D'})]);
  assert.equal(dash.totalActive, 2);
  assert.equal(dash.archived, 1);
  assert.equal(dash.mustReply, 1);
  assert.equal(dash.dueFollowup, 1);
  assert.equal(dash.tierA, 1);
  assert.equal(dash.silentActivate, 1);
  assert.equal(dash.byBrand.find(b => b.label === '晶澳 JA')?.count, 1);
  assert.equal(dash.byOwner.find(o => o.label === '陈经理')?.mustReply, 1);

  const mustList = filterCrmCustomers([restored, c2], {
    archived: false, quickFilter: 'must_reply', owner: '', tier: '', query: '',
  });
  assert.equal(mustList.length, 1);
  assert.equal(mustList[0].name, '張承民');

  const data = seed();
  data.customers = [restored, c2];
  data.crmLogs = [createCrmLog({
    customerId: restored.id,
    customerName: restored.name,
    channel: 'Meta Messenger',
    actionType: '发送报价',
    summary: '发出 JA 715W FOB 报价',
    detail: '280块 $0.082/W',
    owner: '陈经理',
  })];
  assert.doesNotThrow(() => validateData(data));
});

test('editing legacy customers strips pendingSyncFields and localCrmEdited while preserving recordId and other fields', () => {
  const legacy = makeCustomer('Legacy Solar Corp', {
    recordId: 'recLegacy01',
    tier: 'B',
    stage: '② 需求摸底',
    owner: '陈经理',
    cityPort: 'Manila',
    needs: '715W 1MW',
    localCrmEdited: true,
    pendingSyncFields: ['stage', 'tier'],
  });

  const patched = patchCustomerCrm(legacy, {stage: '③ 已报价/方案'});
  assert.equal(patched.crm?.stage, '③ 已报价/方案');
  assert.equal(patched.crm?.recordId, 'recLegacy01');
  assert.equal(patched.crm?.owner, '陈经理');
  assert.equal(patched.crm?.cityPort, 'Manila');
  assert.equal(patched.crm?.needs, '715W 1MW');
  assert.equal(Object.hasOwn(patched.crm ?? {}, 'pendingSyncFields'), false);
  assert.equal(Object.hasOwn(patched.crm ?? {}, 'localCrmEdited'), false);

  const cleanedDirect = editCrm(legacy.crm!, {...legacy.crm!}, new Set());
  assert.equal(cleanedDirect.recordId, 'recLegacy01');
  assert.equal(Object.hasOwn(cleanedDirect, 'pendingSyncFields'), false);
  assert.equal(Object.hasOwn(cleanedDirect, 'localCrmEdited'), false);

  // Explicit false / empty legacy flags are also stripped even when no CRM key changed
  const falsyLegacy = makeCustomer('Falsy Legacy Co', {
    recordId: 'recLegacy02',
    tier: 'A',
    stage: '③ 已报价/方案',
    localCrmEdited: false,
    pendingSyncFields: [],
  });
  const cleanedFalsy = editCrm(falsyLegacy.crm!, {...falsyLegacy.crm!}, new Set());
  assert.equal(cleanedFalsy.recordId, 'recLegacy02');
  assert.equal(Object.hasOwn(cleanedFalsy, 'localCrmEdited'), false);
  assert.equal(Object.hasOwn(cleanedFalsy, 'pendingSyncFields'), false);

  // Clearing a CRM field via patch removes it cleanly
  const cleared = patchCustomerCrm(patched, {needs: ''});
  assert.equal(cleared.crm?.needs, undefined);
  assert.equal(cleared.crm?.recordId, 'recLegacy01');
});

test('mergeDrawerDraftChanges merges non-conflicting edits, flags same-field conflicts, and ignores internal metadata', () => {
  const base = {
    name: 'Manila Solar',
    address: 'Manila',
    contact: 'Juan',
    phone: '+63 917 000 0001',
    registration: '',
    email: '',
    note: '',
    crm: {
      recordId: 'recDraft01',
      tier: 'B' as const,
      stage: '① 新线索/未破冰' as const,
      needs: '100kW',
      localCrmEdited: true,
      pendingSyncFields: ['stage'],
    },
  };
  const latest = {
    ...base,
    crm: {
      ...base.crm,
      tier: 'A' as const,
      stage: '③ 已报价/方案' as const,
      pendingSyncFields: ['tier'],
    },
  };

  // Non-conflicting edit to note and needs merges onto latest stage/tier
  const edited = {...base, note: '确认英文 PDF', crm: {...base.crm, needs: '200kW 晶澳'}};
  const merged = mergeDrawerDraftChanges(base, edited, latest);
  assert.equal(merged.ok, true);
  if (merged.ok) {
    assert.equal(merged.merged.note, '确认英文 PDF');
    assert.equal(merged.merged.crm?.needs, '200kW 晶澳');
    assert.equal(merged.merged.crm?.stage, '③ 已报价/方案');
    assert.equal(merged.merged.crm?.tier, 'A');
    assert.deepEqual(merged.changedCrmKeys, ['needs']);
  }

  // Same-field conflict on stage reports Chinese label
  const conflicting = {...base, crm: {...base.crm, stage: '② 需求摸底' as const}};
  const conflict = mergeDrawerDraftChanges(base, conflicting, latest);
  assert.equal(conflict.ok, false);
  if (!conflict.ok) {
    assert.deepEqual(conflict.conflicts, ['销售阶段']);
  }
});

test('followLatestLog updates untouched summary and preserves manual summary edits', () => {
  const base = {
    name: 'Cebu Grid',
    address: '',
    contact: '',
    phone: '',
    registration: '',
    email: '',
    note: '',
    crm: {tier: 'A' as const, stage: '③ 已报价/方案' as const, latestSummary: '旧摘要'},
  };

  // User edited note only, not latestSummary -> refreshes both base & draft summary
  const untouched = {base, draft: {...base, note: '修改备注'}};
  const synced = followLatestLog(untouched, {
    ...base.crm,
    latestSummary: '2026/12/15 陈经理（WhatsApp）：已发报价',
    lastInteraction: '2026-12-15T08:00:00.000Z',
  });
  assert.equal(synced.base.crm?.latestSummary, '2026/12/15 陈经理（WhatsApp）：已发报价');
  assert.equal(synced.draft.crm?.latestSummary, '2026/12/15 陈经理（WhatsApp）：已发报价');
  assert.equal(synced.draft.crm?.lastInteraction, '2026-12-15T08:00:00.000Z');
  assert.equal(synced.draft.note, '修改备注');

  // User manually edited latestSummary -> keep user's draft intact
  const manual = {base, draft: {...base, crm: {...base.crm, latestSummary: '手工新摘要'}}};
  const kept = followLatestLog(manual, {
    ...base.crm,
    latestSummary: '后台新摘要',
    lastInteraction: '2026-12-15T09:00:00.000Z',
  });
  assert.equal(kept, manual);
  assert.equal(kept.draft.crm?.latestSummary, '手工新摘要');
});

test('volume labels do not infer deal size from units or thresholds', () => {
  assert.equal(volumeTone('450+ 件'), volumeTone('50 kg'));
  assert.equal(volumeTone('1 MW'), volumeTone('1 箱'));
});

test('createCrmLog, upsertFollowup, and logsForCustomer handle retries and namesake isolation', () => {
  const c1 = makeCustomer('Alex Tan', {tier: 'A', stage: '③ 已报价/方案', cityPort: 'Manila'});
  const c2 = makeCustomer('Alex  Tan', {tier: 'B', stage: '② 需求摸底', cityPort: 'Davao'});
  const c3 = makeCustomer('Unique　Buyer', {tier: 'B', stage: '① 新线索/未破冰'});

  const log1 = createCrmLog({
    id: 'log-1',
    time: '2026/12/15 10:00:00',
    customerId: c1.id,
    customerName: c1.name,
    channel: 'WhatsApp',
    actionType: '发送报价',
    summary: '首次报价',
    detail: '715W',
    owner: '陈经理',
  });
  const list1 = upsertFollowup([], log1);
  assert.equal(list1.length, 1);

  // Retry with same id updates in place without duplicating
  const retried = {...log1, summary: '首次报价（已更新）'};
  const list2 = upsertFollowup(list1, retried);
  assert.equal(list2.length, 1);
  assert.equal(list2[0].summary, '首次报价（已更新）');

  // Prepending a distinct log keeps newest first
  const log2 = createCrmLog({
    id: 'log-2',
    customerName: '  unique buyer ',
    channel: 'Meta Messenger',
    actionType: '日常跟进',
    summary: '历史无 ID 日志',
    detail: '',
    owner: 'Paul Zhou',
  });
  const list3 = upsertFollowup(list2, log2);
  assert.equal(list3.length, 2);
  assert.equal(list3[0].id, 'log-2');

  // Strict customerId isolation between namesake customers
  const all = [c1, c2, c3];
  assert.deepEqual(logsForCustomer(list3, c1, all).map(l => l.id), ['log-1']);
  assert.deepEqual(logsForCustomer(list3, c2, all), []);

  // Unbound log matches unique customer by normalized name (spaces/fullwidth/case), never leaks to namesakes
  const unboundNamesake = createCrmLog({
    id: 'log-ambiguous',
    customerName: 'Alex Tan',
    channel: 'WhatsApp',
    actionType: '日常跟进',
    summary: '同名未绑定日志',
    detail: '',
    owner: 'Yuri',
  });
  const allLogs = [...list3, unboundNamesake];
  assert.deepEqual(logsForCustomer(allLogs, c3, all).map(l => l.id), ['log-2']);
  assert.deepEqual(logsForCustomer(allLogs, c1, all).map(l => l.id), ['log-1']);
  assert.deepEqual(logsForCustomer(allLogs, c2, all), []);
});

test('guardCrmNotify suppresses late async receipts in clientMode and after unmount, while emitting normally otherwise', async () => {
  const received: Array<string | Notification> = [];
  const rawNotify = (message: string | Notification) => { received.push(message); };

  try {
    // 1. Normal mode emits CRM notifications
    setClientModeFlag(false);
    assert.equal(isClientModeActive(), false);
    const normalNotify = guardCrmNotify(rawNotify);
    normalNotify('已为「Normal Buyer」记入并保存跟进日志');
    assert.deepEqual(received, ['已为「Normal Buyer」记入并保存跟进日志']);

    // 2. Late async follow-up receipt resolves AFTER entering presentation mode -> suppressed
    let resolveFlush!: () => void;
    const inFlightFlush = new Promise<void>(resolve => { resolveFlush = resolve; });
    const pendingTask = inFlightFlush.then(() => {
      normalNotify('已为「SECRET-TEST-CUSTOMER」记入并保存跟进日志');
    });
    setClientModeFlag(true);
    assert.equal(isClientModeActive(), true);
    resolveFlush();
    await pendingTask;
    assert.equal(received.length, 1);
    assert.ok(!JSON.stringify(received).includes('SECRET-TEST-CUSTOMER'));

    // 3. Late async receipt resolves AFTER component unmount even when clientMode is off -> suppressed
    setClientModeFlag(false);
    let mounted = true;
    const modalNotify = guardCrmNotify(rawNotify, () => mounted);
    let resolveUnmountFlush!: () => void;
    const inFlightUnmount = new Promise<void>(resolve => { resolveUnmountFlush = resolve; });
    const unmountTask = inFlightUnmount.then(() => {
      modalNotify('已为「UNMOUNTED-CUSTOMER」记入并保存跟进日志');
    });
    mounted = false;
    resolveUnmountFlush();
    await unmountTask;
    assert.equal(received.length, 1);
    assert.ok(!JSON.stringify(received).includes('UNMOUNTED-CUSTOMER'));
  } finally {
    setClientModeFlag(false);
  }
});

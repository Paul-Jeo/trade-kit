import assert from 'node:assert/strict';
import {test} from 'node:test';
import {initialWorkspace, CRM_STAGES} from './domain.ts';
import {create} from './customers.ts';
import {mergeSnapshot} from './crm/merge.ts';
import {followLatestLog, mergeDrawerDraftChanges, overlayDeferredFeishuRecord} from './crm/drafts.ts';
import {createCrmLog, logsForCustomer, upsertFollowup} from './crm/logs.ts';
import {confirmFeishuWrites, patchCustomerCrm, pendingUpdate, reconcileQueuedFeishuItem} from './crm/writeback.ts';
import {needsRefresh, pullFeishu, sendFeishuUpdates} from './crm/feishu-client.ts';

const customer = () =>
  create({
    name: 'Example',
    contact: '',
    phone: '',
    email: '',
    address: '',
    registration: '',
    note: '',
    crm: {recordId: 'recOne', stage: CRM_STAGES[0], tier: 'A'},
  });

test('first import links logs by record id and repeated imports leave the workspace untouched', () => {
  const workspace = initialWorkspace();
  const customers = [{record_id: 'recOne', customer: 'Example', tier_code: 'A', stage: CRM_STAGES[2]}];
  const history = [{record_id: 'recLog', customer_record_ids: ['recOne'], summary: 'Quoted'}];
  const result = mergeSnapshot(workspace, customers, history, false);
  assert.equal(result.added, 1);
  assert.equal(result.logsAdded, 1);
  assert.equal(result.data.crmLogs![0].customerId, result.customers[0].id);
  const repeat = mergeSnapshot(result.data, customers, history, false);
  assert.equal(repeat.changed, false);
  assert.equal(repeat.data, result.data);
  const stale = mergeSnapshot(result.data, [{...customers[0], tier_code: 'D', stage: CRM_STAGES[0]}], [], true);
  assert.equal(stale.customers[0].crm?.tier, 'A');
  assert.equal(stale.customers[0].crm?.stage, CRM_STAGES[2]);
});

test('confirmation only removes matching fields on the same remote record, even after another edit', () => {
  const first = patchCustomerCrm(customer(), {stage: CRM_STAGES[2], nextAction: 'Call'});
  const sent = pendingUpdate(first)!;
  const second = patchCustomerCrm(first, {nextAction: ''});
  const settled = new Set([first.id]);
  const [after] = confirmFeishuWrites([second], [sent], settled);
  assert.deepEqual(after.crm?.pendingSyncFields, ['nextAction']);
  assert.equal(after.crm?.localCrmEdited, true);
  assert.equal(reconcileQueuedFeishuItem(sent, after), null);
  const pending = pendingUpdate(after)!;
  assert.equal(pending.nextAction, '');
  assert.equal(pending.stage, undefined);
  const [inflight] = confirmFeishuWrites([after], [pending], new Set());
  assert.equal(inflight.crm?.localCrmEdited, true);
  const [done] = confirmFeishuWrites([after], [pending], settled);
  assert.equal(done.crm?.pendingSyncFields, undefined);
  assert.equal(done.crm?.localCrmEdited, undefined);
  const rebound = {...second, crm: {...second.crm, recordId: 'recOther'}};
  assert.equal(confirmFeishuWrites([rebound], [sent], settled)[0], rebound);
  assert.equal(second.crm?.pendingSyncFields?.length, 2);
});

test('only the selected archive change is sent and restoring the previous tier clears the archive marker', () => {
  const original = patchCustomerCrm(customer(), {needs: 'Samples'});
  const archived = patchCustomerCrm(original, {tier: 'D'});
  assert.equal(archived.crm?.archivedPrevTier, 'A');
  assert.deepEqual(pendingUpdate(archived, undefined, new Set(['tier'])), {
    customerId: original.id,
    recordId: 'recOne',
    tier: 'D',
  });
  assert.equal(patchCustomerCrm(archived, {tier: 'A'}).crm?.archivedPrevTier, undefined);
});

test('the dashboard and library agree on freshness and only send remote fields to Feishu', async (t) => {
  const time = Date.parse('2026-01-01T00:00:00Z');
  const meta = {mode: 'openapi', live: true, fetchedAt: new Date(time).toISOString()};
  assert.equal(needsRefresh(meta, time + 120000), false);
  assert.equal(needsRefresh(meta, time + 120001), true);
  assert.equal(needsRefresh({...meta, live: false}, time), true);
  assert.equal(needsRefresh({...meta, fetchedAt: 'invalid'}, time), true);
  const calls: [string, string, unknown][] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    calls.push([url, options?.method ?? 'GET', options?.body ? JSON.parse(String(options.body)) : null]);
    return Response.json({ok: true, ...meta, records: [], logs: [], updatedIds: ['recOne']});
  });
  assert.deepEqual((await pullFeishu(false)).meta, meta);
  await pullFeishu(true);
  const result = await sendFeishuUpdates([
    {customerId: 'local-id', recordId: 'recOne', needs: ''}, {customerId: 'other', recordId: 'recTwo', stage: CRM_STAGES[1]},
  ]);
  assert.deepEqual([...result.confirmed], ['recOne']);
  assert.deepEqual(calls, [
    ['/api/crm/feishu-records', 'GET', null],
    ['/api/crm/feishu-records?refresh=1', 'GET', null],
    ['/api/crm/feishu-update', 'POST', {updates: [{recordId: 'recOne', needs: ''}, {recordId: 'recTwo', stage: CRM_STAGES[1]}]}],
  ]);
});

test('a phone edit keeps a concurrent follow-up but a competing summary requires a decision', () => {
  const base = customer();
  const latest = patchCustomerCrm(base, {latestSummary: 'Sent', lastInteraction: '2026-12-01'});
  const edit = followLatestLog({base, draft: {...base, phone: '123'}}, latest.crm);
  assert.equal(edit.draft.crm?.latestSummary, 'Sent');
  const result = mergeDrawerDraftChanges(edit.base, edit.draft, latest);
  assert.equal(result.ok, true);
  assert.equal(result.merged.phone, '123');
  assert.deepEqual(result.merged.crm, latest.crm);
  assert.deepEqual(result.changedCrmKeys, []);
  const typed = followLatestLog({base, draft: {...base, crm: {...base.crm, latestSummary: 'Reply'}}}, latest.crm);
  assert.equal(typed.draft.crm?.latestSummary, 'Reply');
  const conflict = mergeDrawerDraftChanges(typed.base, typed.draft, latest);
  assert.deepEqual(conflict, {ok: false, conflicts: ['最新沟通摘要']});
});

test('a retry and concurrent import leave one follow-up with the locally entered details', () => {
  const log = createCrmLog({customerName: 'Example', channel: 'Mail', actionType: 'Quote', owner: 'QA', summary: 'Sent', detail: 'Local'});
  const retry = upsertFollowup([log], {...log, summary: 'Updated'});
  assert.deepEqual(retry, [{...log, summary: 'Updated'}]);
  const remote = {...retry[0], id: 'feishu-log-recABC'};
  assert.deepEqual(upsertFollowup([{...remote, detail: ''}, ...retry], remote, log.id), [remote]);
});

test('same-name records stay separate and a protected customer can still acquire a remote id', () => {
  const local = {...customer(), crm: {localCrmEdited: true, needs: 'Local'}};
  const workspace = {...initialWorkspace(), customers: [local]};
  const record = {record_id: 'recOne', customer: 'Example', needs: 'Remote'};
  const separate = mergeSnapshot(workspace, [record, {...record, record_id: 'recTwo'}], [], false);
  assert.equal(separate.added, 2);
  assert.equal(separate.customers[0].crm?.recordId, undefined);
  const linked = mergeSnapshot(workspace, [record], [], false);
  assert.equal(linked.data.customers?.[0].crm?.recordId, 'recOne');
  assert.equal(linked.data.customers?.[0].crm?.needs, 'Local');
  assert.equal(local.crm.needs, 'Local');
});

test('a write finishing during file import only skips its own row and preserves a newly created buyer', () => {
  const rows = [
    {record_id: 'recOne', customer: 'Example', stage: CRM_STAGES[0]},
    {record_id: 'recTwo', customer: 'Other'},
    {record_id: 'recThree', customer: '  New　buyer '},
  ];
  const changed = patchCustomerCrm(customer(), {stage: CRM_STAGES[2]});
  const created = {...customer(), name: 'New buyer', crm: {tier: 'A' as const, needs: 'Local'}};
  const workspace = {...initialWorkspace(), customers: [changed, created]};
  const logs = [{record_id: 'log3', customer_record_ids: ['recThree'], customer: 'New buyer', summary: 'Private'}];
  const result = mergeSnapshot(workspace, rows, logs, false, id => id === changed.id || id === created.id);
  assert.equal(result.added, 1);
  assert.equal(result.customers[0].crm?.stage, CRM_STAGES[2]);
  assert.equal(result.customers[1].crm?.recordId, undefined);
  assert.equal(result.customers[1].crm?.needs, 'Local');
  assert.equal(logsForCustomer(result.data.crmLogs ?? [], created, result.customers).length, 0);

  const next = [{record_id: 'recThree', customer: 'Renamed'}, {record_id: 'recFour', customer: created.name}];
  const refreshed = mergeSnapshot(result.data, next, logs, false);
  const reopened = mergeSnapshot(JSON.parse(JSON.stringify(refreshed.data)), next, logs, false);
  assert.equal(reopened.data.crmLogs?.length, 1);
  const counts = ['recThree', 'recFour'].map(id => {
    const buyer = reopened.customers.find(c => c.crm?.recordId === id)!;
    return logsForCustomer(reopened.data.crmLogs!, buyer, reopened.customers).length;
  });
  assert.deepEqual(counts, [1, 0]);
});

test('deferred and imported rows agree on bound and ambiguous same-name customers', () => {
  const bound = customer();
  const local = {...customer(), crm: {needs: 'Local'}};
  const row = {record_id: 'recOne', customer: bound.name, needs: 'Remote'};
  const customers = [local, bound];
  assert.equal(overlayDeferredFeishuRecord(local, local, [row], customers), local);
  const saved = mergeSnapshot({...initialWorkspace(), customers}, [row], [], false, id => id === local.id);
  assert.equal(saved.customers[0], local);
  assert.equal(saved.customers[1].crm?.needs, 'Remote');
  const other = {...local, id: 'other'};
  assert.equal(overlayDeferredFeishuRecord(local, local, [row], [local, other]), local);
  assert.equal(overlayDeferredFeishuRecord(local, local, [row], [local]).crm?.recordId, 'recOne');
});

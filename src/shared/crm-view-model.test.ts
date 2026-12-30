import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DEFAULT_CRM_TAG_CATALOG, type CrmOpportunity, type CrmTagLink} from '../crm-domain.ts';
import type {CrmSnapshot} from './crm-client.ts';
import {
  applyBatchSelectionLimit, computeSnapshotDashboard, confirmedTagsByCustomer, CRM_ACTIVE_TIER_TONES,
  CRM_BATCH_LIMIT, CRM_BOARD_COLUMNS, CRM_STAGE_TONES, CRM_TAG_TONES, customerPickerRow, customerSignalBadge,
  filterSnapshotData, opportunityBadge, parseCrmUrlParams, resolveSemanticTagTone, suggestStageForAction,
} from './crm-view-model.ts';

test('old pending threads stay actionable without counting as recent replies', () => {
  const snapshot = makeSnapshot();
  const signals = snapshot.signalsByCustomer.c1;
  const profile = snapshot.profiles[0];
  signals.silentDays = 7;
  assert.equal(customerSignalBadge(profile, signals).tone, 'rose');
  signals.silentDays = 8;
  assert.equal(customerSignalBadge(profile, signals).label, '沉默 8 天 · 待跟进');
  assert.equal(customerSignalBadge(profile, signals).tone, 'slate');
  assert.equal(computeSnapshotDashboard(snapshot).mustReply, 0);
  assert.equal(filterSnapshotData(snapshot, {archived: false, onlyDisabled: false,
    filter: {filter: 'must_reply'}, query: ''}).profiles.length, 0);
});

test('order picker removes duplicate numbers and searches unabridged CRM details', () => {
  const contact = {name: '639228006163', contact: '(63) 922-800-6163', phone: '+63 9228006163', address: ''};
  assert.equal(customerPickerRow(contact).identity, '');
  const tags = DEFAULT_CRM_TAG_CATALOG.filter(t => t.dimension === 'role' || t.dimension === 'channel');
  const row = customerPickerRow({...contact, name: 'Buyer'}, {...makeSnapshot().profiles[0],
    needs: '器材'.repeat(31) + '补货', latestSummary: '下周签约'}, tags);
  assert.equal(row.identity, 'A 档 · 进口商 · 经销商 · 零售商 · Manila · (63) 922-800-6163 · WhatsApp · Zalo · Meta');
  assert.equal(row.summary, '器材'.repeat(30));
  for (const term of ['buyer', '639228006163', 'manila', '微信', '补货', '下周签约']) assert.ok(row.search.includes(term));
});

function makeSnapshot(): CrmSnapshot {
  const catalog = [
    ...DEFAULT_CRM_TAG_CATALOG,
    {id: 'custom:brand:ja', dimension: 'interest' as const, label: 'JA Solar', aliases: ['晶澳'], tone: 'emerald' as const, system: false, disabled: false},
    {id: 'custom:disabled:old', dimension: 'interest' as const, label: '已停用标签', aliases: [], tone: 'slate' as const, system: false, disabled: true},
  ];
  const profiles: CrmSnapshot['profiles'] = [
    {
      customerId: 'c1', name: 'Manila Grid', disabled: false, tier: 'A', doNotContact: false,
      owner: '陈经理', cityPort: 'Manila', legacySilentActivate: false, stageNeedsConfirm: false, version: 2,
    },
    {
      customerId: 'c2', name: 'Cebu Home', disabled: false, tier: 'B', doNotContact: false,
      owner: '', cityPort: 'Cebu', legacySilentActivate: false, stageNeedsConfirm: false, version: 1,
    },
    {
      customerId: 'c3', name: 'Davao Silent', disabled: false, tier: 'C', doNotContact: false,
      owner: 'Paul Zhou', cityPort: 'Davao', legacySilentActivate: true, stageNeedsConfirm: true, version: 1,
    },
    {
      customerId: 'c4', name: 'Archived Buyer', disabled: false, tier: 'A', archivedAt: '2026-12-01T00:00:00Z',
      doNotContact: false, owner: '陈经理', legacySilentActivate: false, stageNeedsConfirm: false, version: 1,
    },
    {
      customerId: 'c5', name: 'Disabled Buyer', disabled: true, tier: 'B', doNotContact: false,
      owner: '陈经理', legacySilentActivate: false, stageNeedsConfirm: false, version: 1,
    },
  ];
  const opportunities: CrmOpportunity[] = [
    {
      id: 'o1', customerId: 'c1', title: '一期 500kW', isPrimary: true, stage: 'S3', status: 'open',
      historicalWon: false, lossReasonTagIds: [], linkedOrderIds: [], version: 2,
    },
    {
      id: 'o1b', customerId: 'c1', title: '二期增购', isPrimary: false, stage: 'S5', status: 'won',
      wonAt: '2026-12-10T00:00:00Z', wonBasis: 'manual', historicalWon: false, lossReasonTagIds: [], linkedOrderIds: [], version: 1,
    },
    {
      id: 'o2', customerId: 'c2', title: 'Cebu Home', isPrimary: true, stage: 'S2', status: 'open',
      historicalWon: false, lossReasonTagIds: [], linkedOrderIds: [], version: 1,
    },
    {
      id: 'o3', customerId: 'c3', title: 'Davao Silent', isPrimary: true, stage: 'S2', status: 'paused',
      historicalWon: false, lossReasonTagIds: [], linkedOrderIds: [], version: 1,
    },
    {
      id: 'o4', customerId: 'c4', title: 'Archived Buyer', isPrimary: true, stage: 'S3', status: 'open',
      historicalWon: false, lossReasonTagIds: [], linkedOrderIds: [], version: 1,
    },
  ];
  const tagLinks: CrmTagLink[] = [
    {entityType: 'customer', entityId: 'c1', tagId: 'volume:large', source: 'manual', acceptance: 'confirmed', evidenceVersion: 'v1'},
    {entityType: 'customer', entityId: 'c1', tagId: 'custom:brand:ja', source: 'manual', acceptance: 'confirmed', evidenceVersion: 'v1'},
    {entityType: 'customer', entityId: 'c1', tagId: 'concern:price', source: 'manual', acceptance: 'confirmed', evidenceVersion: 'v1'},
    {entityType: 'customer', entityId: 'c1', tagId: 'custom:disabled:old', source: 'manual', acceptance: 'confirmed', evidenceVersion: 'v1'},
    {entityType: 'customer', entityId: 'c2', tagId: 'custom:brand:ja', source: 'ai', acceptance: 'suggested', evidenceVersion: 'v1'},
    {entityType: 'customer', entityId: 'c2', tagId: 'concern:price', source: 'manual', acceptance: 'confirmed', evidenceVersion: 'v1'},
    // c2 and c3 have NO explicit volume tag -> must both bucket under 未分级
  ];
  const signalsByCustomer: CrmSnapshot['signalsByCustomer'] = {
    c1: {mustReply: true, mustReplyThreadCount: 2, pendingThreads: [], lastInboundAt: '2026-12-18T00:00:00Z', silentDays: 1, dueFollowup: true},
    c2: {mustReply: false, mustReplyThreadCount: 0, pendingThreads: [], lastInboundAt: '2026-12-08T00:00:00Z', silentDays: 10, dueFollowup: false},
    c3: {mustReply: false, mustReplyThreadCount: 0, pendingThreads: [], lastInboundAt: null, silentDays: null, dueFollowup: false},
    c4: {mustReply: true, mustReplyThreadCount: 1, pendingThreads: [], lastInboundAt: '2026-12-18T00:00:00Z', silentDays: 0, dueFollowup: true},
    c5: {mustReply: false, mustReplyThreadCount: 0, pendingThreads: [], lastInboundAt: null, silentDays: null, dueFollowup: false},
  };
  return {
    profiles,
    opportunities,
    catalog,
    tagLinks,
    signalsByCustomer,
    orderHintsByCustomer: {c1: 'S5', c2: null, c3: null, c4: null, c5: null},
    summary: {
      active: 3, archived: 1, disabled: 1, opportunities: 5, mustReply: 2, mustReplyThreadCount: 3,
      dueFollowup: 2, byStage: {S1: 0, S2: 2, S3: 2, S4: 0, S5: 1}, byTagId: {},
    },
    versions: {profiles: {c1: 2, c2: 1, c3: 1, c4: 1, c5: 1}, opportunities: {o1: 2, o1b: 1, o2: 1, o3: 1, o4: 1}, catalog: 1},
    migrated: true,
  };
}

test('Overview dashboard metrics match CRM drilldown filter counts 100% across KPIs, stages, volume, tags and owners', () => {
  const snapshot = makeSnapshot();
  const dash = computeSnapshotDashboard(snapshot);

  assert.equal(dash.totalActive, 3);
  assert.equal(dash.archived, 1);
  assert.equal(dash.disabled, 1);
  assert.equal(dash.mustReply, 1);
  assert.equal(dash.dueFollowup, 1);
  assert.equal(dash.tierA, 1);
  assert.equal(dash.silentActivate, 2); // c2 (silentDays=10) + c3 (legacySilentActivate=true)
  assert.equal(dash.boardOpportunities, 3); // o1 (S3 open) + o1b (won) + o2 (S2 open); excludes o3 paused & o4 archived

  // 1. KPI drilldowns
  for (const [filterKey, expected] of [
    ['must_reply', dash.mustReply],
    ['due_followup', dash.dueFollowup],
    ['tier_a', dash.tierA],
    ['silent_activate', dash.silentActivate],
  ] as const) {
    const parsed = parseCrmUrlParams(`?filter=${filterKey}`, snapshot.catalog);
    const res = filterSnapshotData(snapshot, {archived: false, onlyDisabled: false, filter: parsed, query: ''});
    assert.equal(res.profiles.length, expected, `KPI ${filterKey}`);
  }

  // 2. Stage funnel drilldowns (opportunity counts match 100%)
  for (const row of dash.byStage) {
    const parsed = parseCrmUrlParams(`?stage=${row.key}`, snapshot.catalog);
    const res = filterSnapshotData(snapshot, {archived: false, onlyDisabled: false, filter: parsed, query: ''});
    assert.equal(res.opportunities.length, row.count, `stage ${row.key}`);
  }

  // 3. Volume donut sum equals totalActive and every slice drilldown matches 100%
  const volSum = dash.byVolume.reduce((acc, v) => acc + v.count, 0);
  assert.equal(volSum, dash.totalActive);
  for (const slice of dash.byVolume) {
    const parsed = parseCrmUrlParams(`?volume=${encodeURIComponent(slice.label)}`, snapshot.catalog);
    const res = filterSnapshotData(snapshot, {archived: false, onlyDisabled: false, filter: parsed, query: ''});
    assert.equal(res.profiles.length, slice.count, `volume ${slice.label}`);
  }

  // 4. Popular tags exclude disabled & unconfirmed suggestions, and drilldown matches 100%
  assert.equal(dash.byPopularTag.some(t => t.tagId === 'custom:disabled:old'), false);
  assert.equal(dash.byPopularTag.find(t => t.tagId === 'custom:brand:ja')?.count, 1); // c2 is 'suggested', excluded
  assert.equal(dash.byPopularTag.find(t => t.tagId === 'concern:price')?.count, 2);
  for (const tag of dash.byPopularTag) {
    const parsed = parseCrmUrlParams(`?tag=${encodeURIComponent(tag.tagId)}`, snapshot.catalog);
    const res = filterSnapshotData(snapshot, {archived: false, onlyDisabled: false, filter: parsed, query: ''});
    assert.equal(res.profiles.length, tag.count, `tag ${tag.tagId}`);
  }

  // 5. Owner workload drilldowns match 100%
  for (const ownerRow of dash.byOwner) {
    const parsed = parseCrmUrlParams(`?owner=${encodeURIComponent(ownerRow.label)}`, snapshot.catalog);
    const res = filterSnapshotData(snapshot, {archived: false, onlyDisabled: false, filter: parsed, query: ''});
    assert.equal(res.profiles.length, ownerRow.count, `owner ${ownerRow.label}`);
  }
});

test('parseCrmUrlParams preserves legacy URLs and rejects unknown or contradictory params without broadening', () => {
  const snapshot = makeSnapshot();

  // Legacy URLs
  assert.deepEqual(parseCrmUrlParams('?stage=③ 已报价/方案', snapshot.catalog), {
    stage: 'S3', status: 'open', stageNeedsConfirm: false,
  });
  assert.deepEqual(parseCrmUrlParams('?stage=⑥ 已成交', snapshot.catalog), {status: 'won'});
  assert.deepEqual(parseCrmUrlParams('?tier=D&view=list', snapshot.catalog), {view: 'archived'});
  assert.deepEqual(parseCrmUrlParams('?brand=晶澳', snapshot.catalog), {tagIds: ['custom:brand:ja']});

  // Modern URLs
  assert.deepEqual(parseCrmUrlParams('?stage=S4&tag=concern:price', snapshot.catalog), {
    stage: 'S4', status: 'open', tagIds: ['concern:price'],
  });
  assert.deepEqual(parseCrmUrlParams('?stage=won', snapshot.catalog), {status: 'won'});

  // Invalid / contradictory params -> noMatch and zero results
  for (const bad of [
    '?stage=S9',
    '?status=unknown',
    '?stage=won&status=open',
    '?tag=custom:disabled:old',
    '?tag=nonexistent',
    '?unknown=1',
    '?tier=A&tier=B',
  ]) {
    const parsed = parseCrmUrlParams(bad, snapshot.catalog);
    assert.equal(parsed.noMatch, true, bad);
    const res = filterSnapshotData(snapshot, {archived: false, onlyDisabled: false, filter: parsed, query: ''});
    assert.equal(res.profiles.length, 0, bad);
    assert.equal(res.opportunities.length, 0, bad);
  }
});

test('stage suggestions, opportunity badges and signal badges produce clean plain-Chinese labels without emojis', () => {
  assert.equal(suggestStageForAction('发送报价'), 'S3');
  assert.equal(suggestStageForAction('核对运费/条款'), 'S4');
  assert.equal(suggestStageForAction('视频看仓/促单'), 'S5');
  assert.equal(suggestStageForAction('确认订单'), 'won');
  assert.equal(suggestStageForAction('日常跟进'), '');

  assert.equal(opportunityBadge({stage: 'S5', status: 'won'}).label, '已成交');
  assert.equal(opportunityBadge({stage: 'S3', status: 'paused'}).label, 'S3 · 暂缓');
  assert.equal(opportunityBadge({stage: 'S4', status: 'lost'}).label, 'S4 · 输单');

  const mustReplyBadge = customerSignalBadge(
    {legacySilentActivate: false},
    {mustReply: true, mustReplyThreadCount: 2, pendingThreads: [], lastInboundAt: null, silentDays: 0, dueFollowup: true},
  );
  assert.equal(mustReplyBadge.label, '必回 · 2');
  assert.equal(mustReplyBadge.tone, 'rose');
});

test('stable volume tagId drilldown survives conflicting custom aliases (BLOCKER 7)', () => {
  const snapshot = makeSnapshot();
  snapshot.catalog.push({
    id: 'custom:volume:bulk',
    dimension: 'volume',
    label: '集采',
    aliases: ['大单'],
    tone: 'emerald',
    system: false,
    disabled: false,
  });
  // Legacy volume=大单 becomes ambiguous due to colliding alias -> safely noMatch
  assert.deepEqual(parseCrmUrlParams('?volume=%E5%A4%A7%E5%8D%95', snapshot.catalog), {noMatch: true});
  // Modern tag=volume:large resolves directly by stable tagId and matches exact count (1)
  const parsed = parseCrmUrlParams('?tag=volume%3Alarge', snapshot.catalog);
  assert.deepEqual(parsed, {tagIds: ['volume:large']});
  const res = filterSnapshotData(snapshot, {archived: false, onlyDisabled: false, filter: parsed, query: ''});
  assert.equal(res.profiles.length, 1);
  assert.equal(res.profiles[0].customerId, 'c1');
});

test('archived view applies strict intersection on tier/tag/owner and rejects active-only quick filters (BLOCKER 8)', () => {
  const snapshot = makeSnapshot();
  // c4 is archived and tier A
  const mismatch = parseCrmUrlParams('?view=archived&tier=C', snapshot.catalog);
  assert.equal(mismatch.noMatch, undefined);
  assert.equal(
    filterSnapshotData(snapshot, {archived: true, onlyDisabled: false, filter: mismatch, query: ''}).profiles.length,
    0,
  );

  const match = parseCrmUrlParams('?view=archived&tier=A', snapshot.catalog);
  const hit = filterSnapshotData(snapshot, {archived: true, onlyDisabled: false, filter: match, query: ''});
  assert.deepEqual(hit.profiles.map(p => p.customerId), ['c4']);

  // Contradiction: archived + active-only quick filter -> explicit noMatch
  for (const bad of ['?view=archived&filter=must_reply', '?view=archived&filter=due_followup', '?view=archived&filter=tier_a']) {
    const parsed = parseCrmUrlParams(bad, snapshot.catalog);
    assert.equal(parsed.noMatch, true, bad);
    assert.equal(
      filterSnapshotData(snapshot, {archived: true, onlyDisabled: false, filter: parsed, query: ''}).profiles.length,
      0,
      bad,
    );
  }
});

test('batch selection enforces atomic CRM_BATCH_LIMIT cap cleanly (BLOCKER 11)', () => {
  const ids = Array.from({length: 101}, (_, i) => `c${i + 1}`);
  const first = applyBatchSelectionLimit({}, ids, true);
  assert.equal(first.count, CRM_BATCH_LIMIT);
  assert.equal(first.truncated, true);
  assert.equal(Object.keys(first.next).length, CRM_BATCH_LIMIT);

  // Clicking select-all again clears selection cleanly
  const cleared = applyBatchSelectionLimit(first.next, ids, true);
  assert.equal(cleared.count, 0);
  assert.equal(cleared.truncated, false);

  // Swapping item #1 for item #51 still keeps 50 selected; clicking header select-all clears all (R2 BLOCKER 7)
  const swapped = {...first.next};
  delete swapped.c1;
  swapped.c51 = true;
  const clearedSwapped = applyBatchSelectionLimit(swapped, ids, true);
  assert.equal(clearedSwapped.count, 0);
  assert.deepEqual(clearedSwapped.next, {});
  assert.equal(clearedSwapped.truncated, false);

  // Adding a 51st item individually is rejected with truncated=true
  const over = applyBatchSelectionLimit(first.next, ['c101'], false);
  assert.equal(over.count, CRM_BATCH_LIMIT);
  assert.equal(over.truncated, true);
  assert.equal(over.next.c101, undefined);
});

test('shared semantic tag tone resolver keeps CRM Kanban and Chat Right Panel 100% same-tag-same-color', () => {
  // 1. Urgency signals
  assert.equal(resolveSemanticTagTone('必回'), 'rose');
  assert.equal(resolveSemanticTagTone('必回 · 2'), 'rose');
  assert.equal(resolveSemanticTagTone('今日到期'), 'amber');
  assert.equal(resolveSemanticTagTone('今日到期 / 超期'), 'amber');
  assert.equal(resolveSemanticTagTone('超期 2 天'), 'amber');
  assert.equal(resolveSemanticTagTone('沉默'), 'violet');
  assert.equal(resolveSemanticTagTone('沉默 6 天'), 'violet');
  assert.equal(resolveSemanticTagTone('待激活'), 'violet');

  // 2. Customer grades
  assert.equal(resolveSemanticTagTone('A 档'), 'amber');
  assert.equal(resolveSemanticTagTone('B 档'), 'sky');
  assert.equal(resolveSemanticTagTone('C 档'), 'emerald');
  assert.equal(CRM_ACTIVE_TIER_TONES.A, 'amber');
  assert.equal(CRM_ACTIVE_TIER_TONES.B, 'sky');
  assert.equal(CRM_ACTIVE_TIER_TONES.C, 'emerald');

  // 3. Channels
  assert.equal(resolveSemanticTagTone({id: 'channel:whatsapp', label: 'WhatsApp', tone: 'slate'}), 'emerald');
  assert.equal(resolveSemanticTagTone({id: 'channel:meta', label: 'Meta', tone: 'indigo'}), 'sky');
  assert.equal(resolveSemanticTagTone({id: 'channel:zalo', label: 'Zalo', tone: 'sky'}), 'teal');

  // 4. Deal size, buyer role & business attributes
  assert.equal(resolveSemanticTagTone({id: 'volume:large', label: '大单', tone: 'emerald'}), 'orange');
  assert.equal(resolveSemanticTagTone({id: 'volume:medium', label: '中单', tone: 'sky'}), 'amber');
  assert.equal(resolveSemanticTagTone({id: 'role:distributor', label: '经销商', tone: 'slate'}), 'indigo');
  assert.equal(resolveSemanticTagTone({id: 'role:retailer', label: '零售商', tone: 'slate'}), 'violet');
  assert.equal(resolveSemanticTagTone({id: 'interest:customization', label: '定制', tone: 'orange'}), 'teal');
  assert.equal(resolveSemanticTagTone({id: 'interest:sample', label: '样品', tone: 'teal'}), 'sky');
  assert.equal(resolveSemanticTagTone('交期敏感'), 'slate');

  // 5. Custom tags consume tag.tone cleanly and deterministically fall back when missing
  assert.equal(resolveSemanticTagTone({id: 'custom:brand:ja', label: 'JA Solar', tone: 'emerald'}), 'emerald');
  assert.equal(resolveSemanticTagTone({id: 'custom:note:vip', label: 'VIP 渠道', tone: 'rose'}), 'rose');
  assert.equal(resolveSemanticTagTone(''), 'slate');
  const hashA = resolveSemanticTagTone('未知自定义标签');
  const hashB = resolveSemanticTagTone('未知自定义标签');
  assert.equal(hashA, hashB);
  assert.ok(CRM_TAG_TONES.includes(hashA));

  // 6. Stage column tracks & stage tones match 1:1 (S1 sky, S2 indigo, S3 violet, S4 orange, S5 rose, won emerald)
  assert.deepEqual(
    CRM_BOARD_COLUMNS.map(c => [c.key, c.tone]),
    [['S1', 'sky'], ['S2', 'indigo'], ['S3', 'violet'], ['S4', 'orange'], ['S5', 'rose'], ['won', 'emerald']],
  );
  assert.equal(CRM_STAGE_TONES.S3, 'violet');
  assert.equal(opportunityBadge({stage: 'S3', status: 'open'}).tone, 'violet');

  // 7. confirmedTagsByCustomer normalizes legacy catalog tones identically for both CRM and Chat consumers
  const snap = makeSnapshot();
  snap.tagLinks.push(
    {entityType: 'customer', entityId: 'c1', tagId: 'channel:meta', source: 'manual', acceptance: 'confirmed', evidenceVersion: 'v1'},
    {entityType: 'customer', entityId: 'c1', tagId: 'channel:zalo', source: 'manual', acceptance: 'confirmed', evidenceVersion: 'v1'},
    {entityType: 'customer', entityId: 'c1', tagId: 'role:distributor', source: 'manual', acceptance: 'confirmed', evidenceVersion: 'v1'},
  );
  const c1Tags = confirmedTagsByCustomer(snap).get('c1') ?? [];
  const byId = new Map(c1Tags.map(t => [t.id, t.tone]));
  assert.equal(byId.get('volume:large'), 'orange');
  assert.equal(byId.get('channel:meta'), 'sky');
  assert.equal(byId.get('channel:zalo'), 'teal');
  assert.equal(byId.get('role:distributor'), 'indigo');
  assert.equal(byId.get('custom:brand:ja'), 'emerald');
});

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {CRM_STAGES, company, type CrmFollowupLog, type Customer, type CustomerCrm, type Data, type Quote} from './domain.ts';
import {seed} from './seed.fixture.ts';
import {DEFAULT_CRM_TAG_CATALOG, filterConfirmedTagLinks, type CrmTagDefinition} from './crm-domain.ts';
import {CRM_MIGRATION_VERSION, migrateLegacyCrm, parseLegacyCrmUrlParams} from './crm-migration.ts';

const now = '2026-12-18T08:00:00Z';
const updated = '2026-01-02T03:04:05+08:00';
const customer = (id: string, crm?: CustomerCrm): Customer => ({
  id, name: id, address: '', contact: '', phone: '', registration: '', email: '', note: '',
  disabled: false, version: 4, updated, crm,
});
const log = (id: string, customerName: string, customerId?: string): CrmFollowupLog => ({
  id, customerId, customerName, time: updated, owner: '李', actionType: '跟进',
  channel: 'Meta Messenger', summary: '确认交期', detail: '周五发货',
});
const workspace = (customers: Customer[], crmLogs: CrmFollowupLog[] = []): Data =>
  ({version: 1, company, templates: [], quotes: [], customers, crmLogs});

test('golden migration reconciles all stages without guessing historical dates, amounts or tiers', () => {
  const data = workspace([
    ...CRM_STAGES.map((stage, i) => customer('c' + i, {stage, tier: 'B'})),
    customer('missing'),
    customer('archive', {tier: 'D', archivedPrevTier: 'C', stage: CRM_STAGES[4]}),
    {...customer('disabled', {tier: 'D', stage: CRM_STAGES[1]}), disabled: true, updated: '2026-02-30'},
  ], [log('a', 'c0'), log('b', '旧名', 'archive'), log('c', '未知')]);
  const before = structuredClone(data);
  const result = migrateLegacyCrm(data, {now});
  assert.equal(result.version, 'crm-v1');
  assert.deepEqual(result, migrateLegacyCrm(data, {now, catalog: result.catalog}));
  assert.deepEqual(data, before);
  assert.deepEqual(result.summary, {customers: 10, active: 8, archived: 1, disabled: 1,
    opportunities: 10, logs: 3, linkedLogs: 2, unlinkedLogs: 1, anomalies: 4});
  assert.deepEqual(result.anomalies.map(a => [a.entityId, a.code]), [
    ['c6', 'silent_stage_unknown'], ['missing', 'missing_stage'],
    ['disabled', 'invalid_archive_time'], ['c', 'missing_customer'],
  ]);
  assert.deepEqual(result.profiles.map(p => p.raw), data.customers);
  assert.deepEqual(result.events.map(e => e.raw), data.crmLogs);
  assert.deepEqual(result.opportunities.slice(0, 7).map(o => [o.stage, o.status]), [
    ['S1', 'open'], ['S2', 'open'], ['S3', 'open'], ['S4', 'open'], ['S5', 'open'], ['S5', 'won'], ['S2', 'open'],
  ]);
  const won = result.opportunities[5];
  assert.equal(won.historicalWon, true);
  assert.equal(won.wonBasis, 'legacy');
  assert.equal(won.wonAt, undefined);
  assert.equal('amount' in won, false);
  assert.equal(result.profiles[0].stageNeedsConfirm, false);
  assert.equal(result.profiles[7].stageNeedsConfirm, true);
  assert.equal(result.profiles[6].legacySilentActivate, true);
  assert.equal(result.profiles[6].stageNeedsConfirm, true);
  assert.equal(result.profiles[8].tier, 'C');
  assert.equal(result.profiles[8].archivedAt, updated);
  assert.equal(result.profiles[9].disabled, true);
  assert.equal(result.profiles[9].archivedAt, now);
  assert.equal(result.profiles[9].tier, undefined);
  assert.ok(result.profiles.every(p => p.source === 'legacy'));
  assert.ok(result.opportunities.every(o => o.isPrimary && o.version === 1));
  assert.equal(new Set(result.opportunities.map(o => o.id)).size, result.opportunities.length);
});

test('migration links only distinct orders picked for that customer without inferring a new stage', () => {
  const a = customer('a', {stage: CRM_STAGES[0]});
  const b = customer('b', {stage: CRM_STAGES[5]});
  const data = workspace([a, b, customer('c', {stage: CRM_STAGES[1]})]);
  const legacy = seed().quotes[0];
  const order = (id: string, buyer: Customer): Quote => ({
    ...legacy, id, docType: 'order', demo: false,
    doc: {seller: 'seller', sellerRegistration: '', buyerAddress: '', buyerRegistration: '', stage: 'shipping',
      customerPick: {customerId: buyer.id, version: buyer.version, fields: buyer}},
  });
  const first = order('order-1', a);
  data.quotes = [legacy, first, order('order-b', b), {...legacy, id: 'old', doc: first.doc},
    {...first, id: 'unlinked', doc: undefined, customer: a.name}, order('order-2', a), first];
  const {opportunities} = migrateLegacyCrm(data);
  assert.deepEqual(opportunities.map(o => [o.customerId, o.linkedOrderIds, o.stage, o.status]), [
    ['a', ['order-1', 'order-2'], 'S1', 'open'], ['b', ['order-b'], 'S5', 'won'], ['c', [], 'S2', 'open'],
  ]);
});

test('unknown legacy stage retains the raw value and requires confirmation', () => {
  const data = workspace([customer('a', JSON.parse('{"stage":"⑧ 其他"}'))]);
  const {profiles, opportunities, anomalies} = migrateLegacyCrm(data);
  assert.equal(profiles[0].stageNeedsConfirm, true);
  assert.equal(opportunities[0].stage, 'S1');
  assert.deepEqual(anomalies.map(a => [a.code, a.entityId, a.raw]), [['unknown_stage', 'a', '⑧ 其他']]);
});

test('without an injected clock, a missing archive time stays flagged and deterministic', () => {
  const data = workspace([{...customer('a', {tier: 'D', stage: CRM_STAGES[1]}), updated: ''}]);
  const result = migrateLegacyCrm(data);
  assert.deepEqual(result, migrateLegacyCrm(data));
  assert.equal(result.summary.archived, 1);
  assert.equal(result.profiles[0].archivedAt, 'unknown');
  assert.equal(result.anomalies[0].code, 'invalid_archive_time');
  assert.equal(migrateLegacyCrm({version: 1, company, templates: [], quotes: []}).summary.customers, 0);
});

test('old logs use IDs first, never reassign stale IDs or leak across archived or disabled namesakes', () => {
  const data = workspace([
    customer('Alex Tan'), {...customer('disabled'), name: ' ALEX　 Tan ', disabled: true},
    customer('Li'), {...customer('archived', {tier: 'D'}), name: 'LI'},
    customer('Unique　 Buyer'),
  ], [
    log('same', 'alex tan'), log('arch', 'li'), log('exact', 'Alex Tan', 'disabled'),
    log('stale', 'unique buyer', 'removed'), log('none', '未知'),
    {...log('local', ' Unique  BUYER '), time: '2026/12/15 10:00:00'},
    {...log('ambiguous', 'unique buyer'), time: '04/05/06'},
    {...log('chinese', 'unique buyer'), time: '2026年12月15日 上午10点'},
  ]);
  const {events, anomalies, summary} = migrateLegacyCrm(data, {now});
  assert.deepEqual(events.map(e => e.id), data.crmLogs?.map(l => l.id));
  assert.deepEqual(events.map(e => e.customerId), [undefined, undefined, 'disabled', undefined, undefined,
    'Unique　 Buyer', 'Unique　 Buyer', 'Unique　 Buyer']);
  assert.equal(events[2].association, 'id');
  assert.equal(events[2].occurredAt, updated);
  assert.equal(events[2].recordedAt, now);
  assert.equal(events[3].raw.customerId, 'removed');
  for (const event of events.slice(5)) {
    assert.equal(event.association, 'unique_name');
    assert.equal(event.occurredAt, null);
    assert.ok(anomalies.some(a => a.code === 'unresolved_log_time' && a.entityId === event.id && a.raw === event.raw.time));
  }
  assert.equal(summary.linkedLogs, 4);
  assert.equal(summary.unlinkedLogs, 4);
  assert.equal(anomalies.filter(a => a.code === 'ambiguous_customer').length, 2);
  assert.equal(anomalies.filter(a => a.code === 'missing_customer').length, 2);
});

const brand: CrmTagDefinition = {dimension: 'interest', id: 'brand-1', label: 'Atlas', aliases: ['AT'],
  tone: 'sky', system: false, disabled: false};
const catalog = [...DEFAULT_CRM_TAG_CATALOG, brand];

test('brands dedupe by case and aliases, profiles retain raw fields and channel links use evidence', () => {
  const crm = {stage: CRM_STAGES[1], brands: ' AT，atlas、North, NORTH ,north, ,', role: '经销商、进口商',
    owner: 'A,B', volume: '  ', whatsapp: '1234', metaUrl: 'https://example.org', historyLog: '旧记录',
    nextAction: '寄样', nextFollowup: '2026-12-21', cityPort: '上海', needs: '样品', cycle: '月', latestSummary: '确认'};
  const data = workspace([customer('c', crm), customer('d', {brands: 'north', volume: '中单'})],
    [log('m', 'c'), {...log('mail', 'c'), channel: '邮件'}]);
  const result = migrateLegacyCrm(data, {catalog});
  const {profiles, tagLinks} = result;
  assert.equal(profiles[0].nextFollowup, crm.nextFollowup);
  assert.equal(profiles[0].nextAction, crm.nextAction);
  assert.equal(profiles[0].owner, crm.owner);
  assert.deepEqual(profiles[0].raw.crm, crm);
  assert.ok(tagLinks.every(t => t.source === 'import' && t.evidenceVersion === CRM_MIGRATION_VERSION));
  const ids = tagLinks.filter(l => l.entityId === 'c').map(l => l.tagId);
  assert.deepEqual(ids, ['volume:unclassified', 'brand-1', 'legacy:interest:north', 'role:distributor',
    'role:importer', 'channel:whatsapp', 'channel:meta', 'channel:email']);
  assert.equal(result.catalog.find(t => t.id === 'legacy:interest:north')?.label, 'North');
  assert.equal(catalog.some(t => t.label === 'North'), false);
  assert.deepEqual(parseLegacyCrmUrlParams('brand=north', result.catalog), {tagIds: ['legacy:interest:north']});
  assert.deepEqual(result, migrateLegacyCrm(data, {catalog: result.catalog}));
});

test('case variants of the same role cause just one conflict per customer', () => {
  const roles: CrmTagDefinition[] = [
    {...brand, dimension: 'role', id: 'r1', label: 'Buyer', aliases: ['Agent']},
    {...brand, dimension: 'role', id: 'r2', label: 'Seller', aliases: ['Agent']},
  ];
  const data = workspace([customer('a', {stage: CRM_STAGES[1], role: 'Agent，agent、 AGENT,Buyer,buyer'})]);
  const result = migrateLegacyCrm(data, {catalog: roles});
  assert.deepEqual(result.anomalies.map(a => [a.code, a.raw]), [['tag_conflict', {dimension: 'role', label: 'Agent'}]]);
  assert.deepEqual(result.tagLinks.filter(l => roles.some(t => t.id === l.tagId)).map(l => l.tagId), ['r1']);
});

test('conflicting names and disabled tags do not silently link, each active customer keeps one volume', () => {
  const conflict: CrmTagDefinition[] = [...catalog, {...brand, id: 'brand-2', label: 'Another'},
    {...brand, id: 'disabled', label: 'Disabled', aliases: [], disabled: true},
    {...brand, dimension: 'volume', id: 'v1', aliases: ['中单']}];
  const result = migrateLegacyCrm(workspace([
    customer('a', {brands: 'AT,at,Disabled', volume: '中单'}), customer('b', {volume: ''}),
    customer('c', {volume: '特殊体量'}), customer('d', {tier: 'D'}), {...customer('e'), disabled: true},
  ]), {catalog: conflict});
  assert.equal(result.anomalies.filter(a => a.code === 'tag_conflict').length, 2);
  assert.equal(result.anomalies.filter(a => a.code === 'disabled_tag').length, 1);
  assert.ok(result.tagLinks.every(l => !['brand-1', 'brand-2', 'disabled', 'v1', 'volume:medium'].includes(l.tagId)));
  const active = result.profiles.filter(p => !p.archivedAt && !p.disabled);
  const volume = filterConfirmedTagLinks(result.tagLinks, result.catalog)
    .filter(l => result.catalog.some(t => t.id === l.tagId && t.dimension === 'volume'));
  assert.equal(active.length, result.summary.active);
  for (const profile of active) assert.equal(volume.filter(l => l.entityId === profile.customerId).length, 1);
  assert.equal(volume.find(l => l.entityId === 'a')?.tagId, 'volume:unclassified');
  for (const query of ['brand=AT', 'brand=Disabled', 'volume=中单']) {
    assert.deepEqual(parseLegacyCrmUrlParams(query, conflict), {noMatch: true});
  }
});

test('legacy drill-downs preserve status, queue, archive and tag identities', () => {
  const params = new URLSearchParams({view: 'kanban', filter: 'must_reply', stage: CRM_STAGES[4],
    brand: 'at', volume: '未分级', owner: '未分配', tier: 'B'});
  assert.deepEqual(parseLegacyCrmUrlParams('/customers?' + params + '#x', catalog), {
    view: 'kanban', filter: 'must_reply', stage: 'S5', status: 'open', stageNeedsConfirm: false,
    tagIds: ['brand-1', 'volume:unclassified'], owner: '未分配', tier: 'B',
  });
  assert.deepEqual(parseLegacyCrmUrlParams(new URLSearchParams({stage: CRM_STAGES[5]})), {status: 'won'});
  assert.deepEqual(parseLegacyCrmUrlParams('?stage=⑦ 沉默待激活'), {legacySilentActivate: true});
  assert.deepEqual(parseLegacyCrmUrlParams('filter=silent_activate'), {filter: 'silent_activate'});
  assert.deepEqual(parseLegacyCrmUrlParams('tier=D&view=list'), {view: 'archived'});
  assert.deepEqual(parseLegacyCrmUrlParams('/customers?view=logs&filter=due_followup'), {view: 'logs', filter: 'due_followup'});
  assert.deepEqual(parseLegacyCrmUrlParams('view=&filter=&stage=&brand=&volume=&owner=&tier='), {});
});

test('unknown or contradictory parameters never broaden into an unfiltered query', () => {
  for (const query of ['stage=⑧', 'stage=①其他', 'stage=?', 'filter=bad?view=list',
    'view=unknown', 'tier=E', 'filter=unknown', 'brand=missing',
    'volume=missing', 'unknown=1', 'filter=all&filter=unknown', 'tier=A&tier=D', 'tier=D&stage=unknown']) {
    assert.deepEqual(parseLegacyCrmUrlParams(query), {noMatch: true}, query);
  }
});

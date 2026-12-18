import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  CRM_ACTIVE_TIERS, CRM_FOLLOWUP_WORKDAYS, CRM_OPPORTUNITY_STAGES, CRM_OPPORTUNITY_STATUSES,
  CRM_STAGE_LABELS, CRM_TAG_CARDINALITY, CRM_TAG_DIMENSIONS, DEFAULT_CRM_TAG_CATALOG,
  aggregateThreadSignals, computeDueFollowup, computeSilentDays, filterConfirmedTagLinks,
  shouldPresentAiSuggestion, suggestOrderStageHint,
  type CrmAiSuggestion, type CrmTagLink, type CrmThreadSignal,
} from './crm-domain.ts';
import type {TradeDocument} from './domain.ts';

test('stages, active tiers and cross-industry catalog have stable keys and cardinalities', () => {
  assert.deepEqual(CRM_OPPORTUNITY_STAGES.map(stage => stage + ' ' + CRM_STAGE_LABELS[stage]),
    ['S1 线索', 'S2 需求已核实', 'S3 方案已发', 'S4 商务谈判', 'S5 待确认订单']);
  assert.deepEqual(CRM_OPPORTUNITY_STATUSES, ['open', 'paused', 'won', 'lost']);
  assert.deepEqual(CRM_ACTIVE_TIERS, ['A', 'B', 'C']);
  assert.deepEqual(CRM_FOLLOWUP_WORKDAYS, {A: 2, B: 3, C: 5});
  assert.deepEqual(CRM_TAG_DIMENSIONS.filter(d => CRM_TAG_CARDINALITY[d] === 'single'), ['first_source', 'volume']);
  assert.deepEqual(CRM_TAG_DIMENSIONS.filter(d => CRM_TAG_CARDINALITY[d] === 'multi'),
    ['channel', 'role', 'interest', 'concern', 'loss_reason', 'custom']);
  assert.equal(new Set(DEFAULT_CRM_TAG_CATALOG.map(t => t.id)).size, DEFAULT_CRM_TAG_CATALOG.length);
  assert.ok(DEFAULT_CRM_TAG_CATALOG.some(t => t.dimension === 'volume' && t.label === '未分级' && !t.disabled));
});

test('reports omit disabled, missing and unconfirmed tags regardless of source', () => {
  const [tag, other] = DEFAULT_CRM_TAG_CATALOG;
  const confirmed: CrmTagLink = {tagId: tag.id, entityType: 'customer', entityId: 'c', source: 'ai',
    acceptance: 'confirmed', evidenceVersion: 'v1'};
  assert.deepEqual(filterConfirmedTagLinks([confirmed, {...confirmed, acceptance: 'suggested'},
    {...confirmed, acceptance: 'rejected'}, {...confirmed, tagId: other.id}, {...confirmed, tagId: 'missing'}],
  [tag, {...other, disabled: true}]), [confirmed]);
});

test('AI suppression is scoped to both the suggestion and its evidence version', () => {
  const pending: CrmAiSuggestion = {id: 's', entityType: 'customer', entityId: 'c', tagId: 't',
    dedupeKey: 'c/t', evidenceVersion: '1', status: 'pending', evidenceRefs: []};
  assert.equal(shouldPresentAiSuggestion(pending, []), true);
  for (const status of ['rejected', 'invalidated', 'accepted'] as const) {
    const prior = {...pending, status};
    assert.equal(shouldPresentAiSuggestion(prior, []), false);
    assert.equal(shouldPresentAiSuggestion(pending, [prior]), false);
    assert.equal(shouldPresentAiSuggestion({...pending, evidenceVersion: '2'}, [prior]), true);
    assert.equal(shouldPresentAiSuggestion({...pending, dedupeKey: 'other'}, [prior]), true);
  }
});

test('cadence counts weekdays after Friday and explicit dates override in either direction', () => {
  const base = {lastFollowupDate: '2026-12-18', today: '2026-12-22', tier: 'A'} as const;
  assert.equal(computeDueFollowup({...base, today: '2026-12-21'}), false);
  assert.equal(computeDueFollowup(base), true);
  assert.equal(computeDueFollowup({...base, tier: 'B'}), false);
  assert.equal(computeDueFollowup({...base, tier: 'B', today: '2026-12-23'}), true);
  assert.equal(computeDueFollowup({...base, tier: 'C', today: '2026-12-24'}), false);
  assert.equal(computeDueFollowup({...base, tier: 'C', today: '2026-12-25'}), true);
  assert.equal(computeDueFollowup({...base, nextFollowup: '2027-01-01'}), false);
  assert.equal(computeDueFollowup({...base, tier: 'C', nextFollowup: '2026-12-21'}), true);
  assert.equal(computeDueFollowup({...base, nextFollowup: '2026-02-30'}), false);
  assert.equal(computeDueFollowup({today: base.today, tier: 'A'}), false);
});

test('paused reminders wait for resumption and closed or suppressed customers stay out', () => {
  const due = {today: '2026-12-22', nextFollowup: '2026-12-21'};
  assert.equal(computeDueFollowup(due), true);
  assert.equal(computeDueFollowup({...due, status: 'paused'}), false);
  assert.equal(computeDueFollowup({...due, status: 'paused', pausedResumeDate: '2026-12-23'}), false);
  assert.equal(computeDueFollowup({...due, status: 'paused', pausedResumeDate: due.today}), true);
  for (const change of [{archivedAt: due.today}, {disabled: true}, {doNotContact: true},
    {status: 'won'}, {status: 'lost'}] as const) assert.equal(computeDueFollowup({...due, ...change}), false);
});

test('silence uses local calendar boundaries, including DST, with no default for missing inbound', () => {
  const before = '2026-12-18T15:59:59Z', after = '2026-12-18T16:00:01Z';
  assert.equal(computeSilentDays(before, after, 'Asia/Shanghai'), 1);
  assert.equal(computeSilentDays(before, after, 'UTC'), 0);
  assert.equal(computeSilentDays('2026-03-08T00:00:00-05:00', '2026-03-09T00:00:00-04:00', 'America/New_York'), 1);
  assert.equal(computeSilentDays('2026-11-01T00:01:00-04:00', '2026-11-01T23:59:00-05:00', 'America/New_York'), 0);
  for (const value of [undefined, null, '', '昨天', '2026-12-18T00:00:00', '2026-02-30T00:00:00Z']) {
    assert.equal(computeSilentDays(value, after, 'UTC'), null);
  }
});

test('silence is unknown when the workspace time zone is empty or invalid', () => {
  for (const zone of ['', 'Asia/Beijing', 'Invalid/Zone']) {
    assert.equal(computeSilentDays('2026-12-18T15:59:59Z', '2026-12-18T16:00:01Z', zone), null);
  }
});

const inbound = {id: 'i1', direction: 'in', valid: true, sentAt: '2026-12-18T07:00:00Z'} as const;
const outbound = {id: 'o1', direction: 'out', status: 'sent', sentAt: '2026-12-18T16:00:00+08:00'} as const;
const wa: CrmThreadSignal = {platform: 'whatsapp', accountId: 'a', threadId: 'wa', accountStatus: 'active',
  isGroup: false, messages: [inbound]};

test('a reply on another platform cannot resolve this thread, even with the same message ID', () => {
  const zalo: CrmThreadSignal = {...wa, platform: 'zalo', threadId: 'z', messages: [outbound, inbound]};
  const meta: CrmThreadSignal = {...wa, platform: 'meta', threadId: 'm'};
  assert.deepEqual(aggregateThreadSignals([wa, zalo, meta]), {
    mustReply: true, mustReplyThreadCount: 2, lastInboundAt: inbound.sentAt,
  });
  const resolved = {...wa, resolvedInboundMessageId: inbound.id};
  assert.equal(aggregateThreadSignals([resolved, zalo]).mustReply, false);
  assert.equal(aggregateThreadSignals([resolved, meta]).mustReplyThreadCount, 1);
  const next = {...inbound, id: 'i2', sentAt: '2026-12-18T09:00:00Z'};
  assert.deepEqual(aggregateThreadSignals([{...resolved, messages: [next, inbound]}]),
    {mustReply: true, mustReplyThreadCount: 1, lastInboundAt: next.sentAt});
});

test('same-time inbound messages use creation time then ID regardless of input order', () => {
  const i2 = {...inbound, id: 'i2'};
  const laterCreated = {...inbound, createdAt: '2026-12-18T07:01:02Z'};
  const earlierCreated = {...i2, createdAt: '2026-12-18T07:01:01Z'};
  for (const [older, newer] of [[inbound, i2], [i2, laterCreated], [earlierCreated, laterCreated],
    [laterCreated, {...i2, createdAt: laterCreated.createdAt}]]) {
    for (const messages of [[older, newer], [newer, older]]) {
      assert.deepEqual(aggregateThreadSignals([{...wa, messages, resolvedInboundMessageId: newer.id}]),
        {mustReply: false, mustReplyThreadCount: 0, lastInboundAt: inbound.sentAt});
      assert.equal(aggregateThreadSignals([{...wa, messages, resolvedInboundMessageId: older.id}]).mustReply, true);
    }
  }
});

test('failed, queued, broadcast and invalid messages do not resolve or reset silence', () => {
  const ignored = [{...outbound, status: 'failed'}, {...outbound, status: 'queued'}, {...outbound, broadcast: true},
    {...inbound, valid: false, sentAt: outbound.sentAt}, {...inbound, broadcast: true, sentAt: outbound.sentAt}] as const;
  assert.deepEqual(aggregateThreadSignals([{...wa, messages: ignored}]),
    {mustReply: false, mustReplyThreadCount: 0, lastInboundAt: null});
  assert.deepEqual(aggregateThreadSignals([{...wa, messages: [inbound, ...ignored]}]), aggregateThreadSignals([wa]));
  assert.equal(aggregateThreadSignals([{...wa, messages: [outbound, {...inbound, sentAt: '2026-12-18T09:00:00Z'}]}]).mustReply, true);
  for (const status of ['sent', 'delivered', 'read'] as const) {
    assert.equal(aggregateThreadSignals([{...wa, messages: [inbound, {...outbound, status}]}]).mustReply, false);
  }
});

test('disabled accounts and groups do not add tasks by default', () => {
  const threads = [{...wa, accountStatus: 'disabled'}, {...wa, isGroup: true}] as const;
  assert.equal(aggregateThreadSignals(threads).mustReply, false);
  assert.equal(aggregateThreadSignals(threads, true).mustReplyThreadCount, 1);
});

test('order hint uses only linked orders with explicit stages and never changes an order', () => {
  const doc: TradeDocument = {stage: 'quote', seller: 's', sellerRegistration: '', buyerAddress: '', buyerRegistration: ''};
  const quote = {docType: 'order', doc} as const;
  assert.equal(suggestOrderStageHint([]), null);
  assert.equal(suggestOrderStageHint([{docType: 'quotation', doc}, {docType: 'order'}]), null);
  assert.equal(suggestOrderStageHint([quote]), 'S3');
  for (const stage of ['deal', 'shipping'] as const) {
    assert.equal(suggestOrderStageHint([{docType: 'order', doc: {...doc, stage}}, quote]), 'S5');
  }
  assert.equal(doc.stage, 'quote');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  FollowupQueue,
  LeadSummary,
  OutreachGate,
  ProspectBatchSummary,
  ProspectContactLog,
  ProspectOutreachDraft,
} from '../prospect-types.ts';
import {
  NINE_OUTREACH_GATE_ORDER,
  buildNineOutreachGates,
  buildProspectBiView,
  deriveLeadFollowupStopState,
  parseNaturalLanguageBrief,
  summarizeCleaningBuckets,
} from './prospect-bi-view.ts';

function makeBatch(overrides: Partial<ProspectBatchSummary> = {}): ProspectBatchSummary {
  return {
    id: 'batch-1',
    query: 'packaging equipment Vietnam',
    sourceMode: 'public_web',
    effectiveSource: 'public_web',
    fallbackReason: null,
    rawHitCount: 10,
    counts: {
      new_company: 4,
      known_new_evidence: 1,
      unchanged: 1,
      duplicate: 1,
      excluded: 1,
      pending_review: 1,
      error: 1,
    },
    mapsUrl: null,
    createdAt: '2026-12-25T08:00:00.000Z',
    ...overrides,
  };
}

function makeLead(id: string, overrides: Partial<LeadSummary> = {}): LeadSummary {
  return {
    id,
    companyName: `Company ${id}`,
    domain: `${id}.example.com`,
    email: `buyer@${id}.example.com`,
    country: '越南',
    sourceBatchId: 'batch-1',
    sourceTypes: ['public_web'],
    crmCustomerId: null,
    linkedCrmCustomerId: null,
    linkedCrm: null,
    convertedAt: null,
    dossierUpdatedAt: '2026-12-25T09:00:00.000Z',
    status: 'active',
    dnc: false,
    dimensions: {
      company_identity: 'verified',
      product_fit: 'verified',
      direct_import_signal: 'verified',
      contact_channel: 'verified',
    },
    outreachEligibility: {eligible: true, reason: null},
    ...overrides,
  };
}

function makeGates(overrides: Partial<Record<OutreachGate['code'], Partial<OutreachGate>>> = {}): OutreachGate[] {
  const base: OutreachGate[] = [
    {code: 'dnc', status: 'passed', reason: '未命中禁联名单'},
    {code: 'historical_bounce', status: 'passed', reason: '无硬退信记录'},
    {code: 'unsubscribed_or_refused', status: 'passed', reason: '无退订或拒联记录'},
    {code: 'sender_company_mismatch', status: 'passed', reason: '发件公司有效且一致'},
    {code: 'dossier_not_eligible', status: 'passed', reason: '背调四维均已核实'},
    {code: 'over_commitment', status: 'passed', reason: '未发现越权承诺'},
    {code: 'unresolved_placeholder', status: 'passed', reason: '主题与正文齐备'},
    {code: 'missing_recipient_or_email', status: 'passed', reason: '收件人和邮箱已核对'},
  ];
  return base.map(g => (overrides[g.code] ? {...g, ...overrides[g.code]} : g));
}

function makeDraft(lead: LeadSummary, overrides: Partial<ProspectOutreachDraft> = {}): ProspectOutreachDraft {
  return {
    id: `draft-${lead.id}`,
    leadId: lead.id,
    senderCompanyId: 'company-1',
    recipientName: 'Mr. Minh',
    recipientEmail: lead.email ?? '',
    modelSubject: 'Inquiry',
    modelBody: 'Hello',
    editedSubject: 'Inquiry',
    editedBody: 'Hello',
    status: 'internal_draft',
    senderEmail: '',
    mailChannel: '',
    providerMessageId: null,
    providerThreadId: null,
    sentAt: null,
    sendError: null,
    invalidatedReason: null,
    version: 1,
    createdAt: '2026-12-25T10:00:00.000Z',
    updatedAt: '2026-12-25T10:00:00.000Z',
    lead,
    gates: makeGates(),
    ...overrides,
  };
}

test('buildProspectBiView deduplicates cohort, never counts drafts as contacted, returns null replyRate at 0 contacted, and keeps open/click null', () => {
  const leadA = makeLead('lead-a', {outreachStatus: 'internal_draft'});
  const leadB = makeLead('lead-b', {
    outreachStatus: 'ready_for_manual_send',
    dimensions: {
      company_identity: 'verified',
      product_fit: 'pending',
      direct_import_signal: 'not_found',
      contact_channel: 'verified',
    },
    outreachEligibility: {eligible: false, reason: '产品匹配待核、直接进口未查到'},
  });
  const leadIgnored = makeLead('lead-ignored', {ignored: true});

  // Duplicate leadA entry in input should be deduplicated by lead.id.
  const view = buildProspectBiView({
    batches: [makeBatch()],
    leads: [leadA, leadA, leadB, leadIgnored],
    drafts: [
      makeDraft(leadA, {status: 'internal_draft'}),
      makeDraft(leadB, {status: 'ready_for_manual_send'}),
    ],
    followupsQueue: {followups: [], logs: []},
    analytics: null,
    nowMs: Date.parse('2026-12-31T08:00:00.000Z'),
  });

  assert.equal(view.counts.candidates, 3);
  assert.equal(view.counts.listed, 2);
  assert.equal(view.counts.verified, 1);
  assert.equal(view.counts.contacted, 0, 'drafts must never be counted as contacted');
  assert.equal(view.counts.draftPending, 1, 'only dossier-verified leads count in draftPending');
  assert.equal(view.counts.review, 1);
  assert.equal(view.replyRate, null);
  assert.equal(view.replyRateLabel, '—');
  assert.equal(view.counts.opened, null);
  assert.equal(view.counts.clicked, null);
  assert.equal(view.teamScopeAvailable, false);
});

test('buildProspectBiView never promotes unverified-draft batches to 待确认发送 when verifiedCount is 0', () => {
  const unverifiedLead = makeLead('lead-unverified', {
    outreachStatus: 'internal_draft',
    dimensions: {
      company_identity: 'verified',
      product_fit: 'pending',
      direct_import_signal: 'not_found',
      contact_channel: 'not_found',
    },
    outreachEligibility: {eligible: false, reason: '背调待核'},
  });
  const view = buildProspectBiView({
    batches: [makeBatch({id: 'batch-unverified'})],
    leads: [{...unverifiedLead, sourceBatchId: 'batch-unverified'}],
    drafts: [makeDraft({...unverifiedLead, sourceBatchId: 'batch-unverified'}, {status: 'internal_draft'})],
    followupsQueue: {followups: [], logs: []},
    analytics: null,
  });

  assert.equal(view.counts.verified, 0);
  assert.equal(view.counts.draftPending, 0);
  assert.equal(view.batchRows.length, 1);
  assert.equal(view.batchRows[0].statusLabel, '待背调核验');
  assert.equal(view.batchRows[0].stepIndex, 1);
  assert.equal(view.batchRows[0].progress, 2);
});

test('buildProspectBiView aggregates 7-day contact/reply trend from followups.logs without 50-row truncation and computes source distribution', () => {
  const batch1 = makeBatch({id: 'b1', sourceMode: 'public_web', effectiveSource: 'public_web'});
  const batch2 = makeBatch({id: 'b2', sourceMode: 'customs_public', effectiveSource: 'customs_public'});

  const leads: LeadSummary[] = [];
  const logs: ProspectContactLog[] = [];
  // Create 55 contacted leads across 2 days (>50 to verify no recentLogs truncation).
  for (let i = 0; i < 55; i++) {
    const id = `l-${i}`;
    const isDay2 = i >= 30;
    const batchId = i % 2 === 0 ? 'b1' : 'b2';
    const src = i % 2 === 0 ? 'public_web' : 'customs_public';
    const replied = i < 5;
    leads.push(makeLead(id, {
      sourceBatchId: batchId,
      sourceTypes: [src],
      hasContacted: true,
      hasReplied: replied,
      outreachStatus: 'sent',
    }));
    logs.push({
      id: `log-s-${i}`,
      leadId: id,
      draftId: `d-${i}`,
      opId: `op-s-${i}`,
      eventKind: 'auto_sent',
      contactEmail: `buyer@${id}.example.com`,
      occurredAt: isDay2 ? '2026-12-30T04:00:00.000Z' : '2026-12-29T04:00:00.000Z',
      createdAt: isDay2 ? '2026-12-30T04:00:00.000Z' : '2026-12-29T04:00:00.000Z',
    });
    if (replied) {
      logs.push({
        id: `log-r-${i}`,
        leadId: id,
        draftId: `d-${i}`,
        opId: `op-r-${i}`,
        eventKind: 'replied',
        contactEmail: `buyer@${id}.example.com`,
        occurredAt: '2026-12-31T02:00:00.000Z',
        createdAt: '2026-12-31T02:00:00.000Z',
      });
    }
  }

  const queue: FollowupQueue = {followups: [], logs};
  const view = buildProspectBiView({
    batches: [batch1, batch2],
    leads,
    drafts: [],
    followupsQueue: queue,
    analytics: null,
    nowMs: Date.parse('2026-12-31T08:00:00.000Z'),
  });

  assert.equal(view.counts.contacted, 55);
  assert.equal(view.counts.replied, 5);
  assert.equal(view.replyRateLabel, '9.1%');

  const day29 = view.trendDays.find(d => d.dateKey === '2026-12-29');
  const day30 = view.trendDays.find(d => d.dateKey === '2026-12-30');
  assert.equal(day29?.contactedCount, 30);
  assert.equal(day29?.repliedCount, 5);
  assert.equal(day30?.contactedCount, 25);
  assert.equal(day30?.repliedCount, 0);

  assert.equal(view.sourceBreakdown.length, 2);
  assert.equal(view.sourceBreakdown[0].count + view.sourceBreakdown[1].count, 55);
});

test('summarizeCleaningBuckets reconciles all 7 mutually exclusive buckets', () => {
  const summary = summarizeCleaningBuckets(makeBatch({
    rawHitCount: 15,
    counts: {
      new_company: 5,
      known_new_evidence: 2,
      unchanged: 2,
      duplicate: 2,
      excluded: 2,
      pending_review: 1,
      error: 1,
    },
  }));
  assert.equal(summary.rows.length, 7);
  assert.equal(summary.sum, 15);
  assert.equal(summary.balanced, true);

  const unbalanced = summarizeCleaningBuckets(makeBatch({rawHitCount: 99}));
  assert.equal(unbalanced.balanced, false);
});

test('buildNineOutreachGates blocks missing evidence, revoked evidence, missing email, bounce, and DNC across all 9 gates', () => {
  const lead = makeLead('lead-1', {
    dnc: true,
    email: '',
    dimensions: {
      company_identity: 'verified',
      product_fit: 'pending',
      direct_import_signal: 'not_found',
      contact_channel: 'not_found',
    },
    outreachEligibility: {eligible: false, reason: '永久禁联、产品匹配待核'},
  });

  const serverGates: OutreachGate[] = [
    {code: 'dnc', status: 'blocked', reason: '已永久禁联，不能继续联系'},
    {code: 'historical_bounce', status: 'blocked', reason: '该潜客或邮箱有硬退信记录'},
    {code: 'unsubscribed_or_refused', status: 'blocked', reason: '对方已退订或明确拒绝联系'},
    {code: 'sender_company_mismatch', status: 'passed', reason: '发件公司有效且一致'},
    {code: 'evidence_revoked', status: 'blocked', reason: '关键证据已撤销，请重新核实'},
    {code: 'over_commitment', status: 'passed', reason: '未发现越权承诺'},
    {code: 'unresolved_placeholder', status: 'passed', reason: '主题与正文齐备'},
    {code: 'missing_recipient_or_email', status: 'blocked', reason: '请填写收件人和已核实的联系邮箱，目前只能保存内部草稿'},
  ];

  const draft = makeDraft(lead, {
    status: 'invalidated',
    invalidatedReason: '关键证据已撤销',
    gates: serverGates,
  });

  const eval9 = buildNineOutreachGates(draft, lead);
  assert.equal(eval9.total, 9);
  assert.deepEqual(eval9.gates.map(g => g.code), [...NINE_OUTREACH_GATE_ORDER]);
  assert.equal(eval9.allPassed, false);

  const byCode = new Map(eval9.gates.map(g => [g.code, g]));
  assert.equal(byCode.get('dnc')?.status, 'blocked');
  assert.equal(byCode.get('historical_bounce')?.status, 'blocked');
  assert.equal(byCode.get('unsubscribed_or_refused')?.status, 'blocked');
  assert.equal(byCode.get('dossier_not_eligible')?.status, 'blocked');
  assert.equal(byCode.get('evidence_revoked')?.status, 'blocked');
  assert.equal(byCode.get('missing_recipient_or_email')?.status, 'blocked');
});

test('deriveLeadFollowupStopState stops D3/D7 on reply, bounce, and permanent DNC', () => {
  const lead = makeLead('lead-fu');
  const scheduled = [
    {leadId: 'lead-fu', stepKind: 'day_3' as const, status: 'scheduled' as const, dueAt: '2027-01-04T09:00:00Z', cancelReason: null},
    {leadId: 'lead-fu', stepKind: 'day_7' as const, status: 'scheduled' as const, dueAt: '2027-01-08T09:00:00Z', cancelReason: null},
  ];

  const active = deriveLeadFollowupStopState(lead, scheduled, []);
  assert.equal(active.status, 'active');
  assert.deepEqual(active.activeSteps, ['day_3', 'day_7']);

  const replied = deriveLeadFollowupStopState(lead, scheduled, [{leadId: 'lead-fu', eventKind: 'replied'}]);
  assert.equal(replied.status, 'stopped_event');
  assert.equal(replied.activeSteps.length, 0);

  const bounced = deriveLeadFollowupStopState(lead, scheduled, [{leadId: 'lead-fu', eventKind: 'bounced'}]);
  assert.equal(bounced.status, 'stopped_event');
  assert.match(bounced.reason, /硬退信/);

  const dnc = deriveLeadFollowupStopState({...lead, dnc: true}, scheduled, [{leadId: 'lead-fu', eventKind: 'unsubscribed'}]);
  assert.equal(dnc.status, 'stopped_dnc');
  assert.match(dnc.reason, /禁联/);
});

test('buildNineOutreachGates overrides stale all-passed draft.gates when live lead becomes ineligible, DNC, missing email, or bounced', () => {
  const staleAllPassedGates: OutreachGate[] = [
    ...makeGates(),
    {code: 'evidence_revoked', status: 'passed', reason: '无关键证据撤销记录'},
  ];

  // Case 1: Live lead loses outreachEligibility / evidence revoked while draft.gates are stale passed.
  const ineligibleLead = makeLead('lead-stale-ineligible', {
    dimensions: {
      company_identity: 'verified',
      product_fit: 'pending',
      direct_import_signal: 'verified',
      contact_channel: 'verified',
    },
    outreachEligibility: {eligible: false, reason: '关键证据已撤销，产品匹配待核'},
  });
  const staleDraft1 = makeDraft(makeLead('lead-stale-ineligible'), {
    status: 'ready_for_manual_send',
    gates: staleAllPassedGates,
  });
  const evalIneligible = buildNineOutreachGates(staleDraft1, ineligibleLead, undefined, 'company-1');
  assert.equal(evalIneligible.allPassed, false);
  const map1 = new Map(evalIneligible.gates.map(g => [g.code, g]));
  assert.equal(map1.get('dossier_not_eligible')?.status, 'blocked');
  assert.equal(map1.get('evidence_revoked')?.status, 'blocked');

  // Case 2: Live lead becomes DNC while draft.gates are stale passed.
  const dncLead = makeLead('lead-stale-dnc', {dnc: true});
  const staleDraft2 = makeDraft(makeLead('lead-stale-dnc'), {
    status: 'ready_for_manual_send',
    gates: staleAllPassedGates,
  });
  const evalDnc = buildNineOutreachGates(staleDraft2, dncLead, undefined, 'company-1');
  assert.equal(evalDnc.allPassed, false);
  const map2 = new Map(evalDnc.gates.map(g => [g.code, g]));
  assert.equal(map2.get('dnc')?.status, 'blocked');
  assert.equal(map2.get('unsubscribed_or_refused')?.status, 'blocked');
  assert.equal(map2.get('dossier_not_eligible')?.status, 'blocked');

  // Case 3: Live lead has no verified email and is known bounced while draft.gates are stale passed.
  const missingEmailLead = makeLead('lead-stale-bounce', {email: ''});
  const staleDraft3 = makeDraft(makeLead('lead-stale-bounce'), {
    status: 'ready_for_manual_send',
    gates: staleAllPassedGates,
  });
  const evalBounce = buildNineOutreachGates(staleDraft3, missingEmailLead, undefined, 'company-1', {bounced: true});
  assert.equal(evalBounce.allPassed, false);
  const map3 = new Map(evalBounce.gates.map(g => [g.code, g]));
  assert.equal(map3.get('missing_recipient_or_email')?.status, 'blocked');
  assert.equal(map3.get('historical_bounce')?.status, 'blocked');
});

test('deriveLeadFollowupStopState distinguishes failed followups (unavailable) from empty schedule and preserves known bounce/DNC', () => {
  const normalLead = makeLead('lead-normal');
  const bouncedLead = makeLead('lead-bounced');
  const dncLead = makeLead('lead-dnc', {dnc: true});

  const unavailable = deriveLeadFollowupStopState(normalLead, null, null);
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.reason, '跟进数据暂不可用');
  assert.doesNotMatch(unavailable.reason, /尚未排定/);

  const knownBounce = deriveLeadFollowupStopState(bouncedLead, null, null, {bounced: true});
  assert.equal(knownBounce.status, 'stopped_event');
  assert.match(knownBounce.reason, /硬退信/);

  const knownDnc = deriveLeadFollowupStopState(dncLead, null, null);
  assert.equal(knownDnc.status, 'stopped_dnc');
});

test('parseNaturalLanguageBrief deterministically parses Chinese and English briefs', () => {
  const cn = parseNaturalLanguageBrief('找越南的包装设备经销商，排除零售门店。');
  assert.equal(cn.market, '越南');
  assert.equal(cn.product, '包装设备');
  assert.equal(cn.customerType, '经销商');
  assert.equal(cn.exclude, '零售门店');
  assert.equal(cn.projectName, '包装设备经销商');
  assert.equal(cn.query, '包装设备 经销商 越南');

  const cn2 = parseNaturalLanguageBrief('帮我寻找德国精密零件系统集成商，不要终端工厂');
  assert.equal(cn2.market, '德国');
  assert.equal(cn2.product, '精密零件');
  assert.equal(cn2.customerType, '系统集成商');
  assert.equal(cn2.exclude, '终端工厂');

  const en = parseNaturalLanguageBrief('LED floodlight distributor Vietnam, exclude retail');
  assert.equal(en.market, 'Vietnam');
  assert.equal(en.product, 'LED floodlight');
  assert.equal(en.exclude, 'retail');
});

test('B08/B09 leadIdsByMetric matches priority card counts exactly and null followupsQueue yields zero fake trend events', () => {
  const reviewLead = makeLead('lead-rev', {
    dimensions: {
      company_identity: 'verified',
      product_fit: 'pending',
      direct_import_signal: 'verified',
      contact_channel: 'verified',
    },
    outreachEligibility: {eligible: false, reason: '产品匹配待核'},
  });
  const draftPendingLead = makeLead('lead-dp', {outreachStatus: 'internal_draft'});
  const repliedLead = makeLead('lead-rep', {hasContacted: true, hasReplied: true, outreachStatus: 'sent'});

  const view = buildProspectBiView({
    batches: [makeBatch()],
    leads: [reviewLead, draftPendingLead, repliedLead],
    drafts: [makeDraft(draftPendingLead, {status: 'internal_draft'})],
    followupsQueue: null,
    analytics: null,
    nowMs: Date.parse('2026-12-31T08:00:00.000Z'),
  });

  assert.deepEqual(view.leadIdsByMetric.review, ['lead-rev']);
  assert.equal(view.counts.review, view.leadIdsByMetric.review.length);
  assert.deepEqual(view.leadIdsByMetric.draft_pending, ['lead-dp']);
  assert.equal(view.counts.draftPending, view.leadIdsByMetric.draft_pending.length);
  assert.deepEqual(view.leadIdsByMetric.replied, ['lead-rep']);
  assert.equal(view.counts.replied, view.leadIdsByMetric.replied.length);
  assert.deepEqual(view.leadIdsByMetric.due, []);
  assert.equal(view.trendDays.every(d => d.contactedCount === 0 && d.repliedCount === 0), true);
});

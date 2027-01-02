import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  FollowupQueue,
  LeadSummary,
  ProspectBatchSummary,
  ProspectContactLog,
  ProspectOutreachDraft,
} from '../prospect-types.ts';
import {
  PROSPECTING_NAV_GROUPS,
  buildAddressMapsUrl,
  buildProspectingBotPrompt,
  buildProspectingUrl,
  classifyFollowupUrgency,
  computeProspectingOverviewMetrics,
  effectiveLeadContacts,
  hasAddressMismatch,
  isDraftPendingApproval,
  isDraftSendingLocked,
  isLeadContacted,
  leadNeedsVerification,
  leadStatusPill,
  matchesLeadSearch,
  openProspectMapsUrl,
  readProspectingQuery,
  resolveProspectingView,
  verificationReasonMeta,
} from './prospecting-b1-state.ts';

function makeLead(overrides: Partial<LeadSummary> = {}): LeadSummary {
  return {
    id: 'lead-1',
    companyName: 'Siam Harbor Supply',
    domain: 'siamharbor.example',
    email: 'anan@siamharbor.example',
    country: '泰国',
    phone: '+66 2 4720',
    contactPerson: 'Anan Chai',
    contactTitle: '采购经理',
    sourceBatchId: 'batch-1',
    crmCustomerId: null,
    linkedCrmCustomerId: null,
    linkedCrm: null,
    convertedAt: null,
    dossierUpdatedAt: '2027-01-01T08:00:00Z',
    status: 'active',
    dnc: false,
    sourceTypes: ['public_web'],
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

function makeDraft(lead: LeadSummary, overrides: Partial<ProspectOutreachDraft> = {}): ProspectOutreachDraft {
  return {
    id: `draft-${lead.id}`,
    leadId: lead.id,
    senderCompanyId: 'co-1',
    recipientName: lead.contactPerson ?? '',
    recipientEmail: lead.email ?? '',
    editedSubject: 'Warehouse equipment inquiry',
    editedBody: 'Hi Anan, reaching out regarding warehouse racks.',
    modelSubject: 'Warehouse equipment inquiry',
    modelBody: 'Hi Anan, reaching out regarding warehouse racks.',
    status: 'internal_draft',
    senderEmail: '',
    mailChannel: '',
    providerMessageId: null,
    providerThreadId: null,
    sentAt: null,
    sendError: null,
    invalidatedReason: null,
    version: 1,
    createdAt: '2027-01-01T08:00:00Z',
    updatedAt: '2027-01-01T08:00:00Z',
    lead,
    gates: [],
    ...overrides,
  };
}

test('resolveProspectingView maps all 11 views and legacy aliases while preserving batchId and leadId', () => {
  assert.equal(resolveProspectingView('/prospecting'), 'home');
  assert.equal(resolveProspectingView('/prospecting/overview'), 'home');
  assert.equal(resolveProspectingView('/prospecting/research'), 'jobs');
  assert.equal(resolveProspectingView('/prospecting/jobs'), 'jobs');
  assert.equal(resolveProspectingView('/prospecting/leads'), 'all');
  assert.equal(resolveProspectingView('/prospecting/dossier'), 'verify');
  assert.equal(resolveProspectingView('/prospecting/verify'), 'verify');
  assert.equal(resolveProspectingView('/prospecting/contacts'), 'contacts');
  assert.equal(resolveProspectingView('/prospecting/outreach'), 'draft');
  assert.equal(resolveProspectingView('/prospecting/drafts'), 'draft');
  assert.equal(resolveProspectingView('/prospecting/followups'), 'due');
  assert.equal(resolveProspectingView('/prospecting/due'), 'due');
  assert.equal(resolveProspectingView('/prospecting/logs'), 'logs');
  assert.equal(resolveProspectingView('/prospecting/feedback'), 'feedback');
  assert.equal(resolveProspectingView('/prospecting/crm'), 'crm');
  assert.equal(resolveProspectingView('/prospecting/dnc'), 'dnc');
  assert.equal(resolveProspectingView('/prospecting', '?tab=outreach'), 'draft');
  assert.equal(resolveProspectingView('/prospecting/unknown'), 'home');

  assert.deepEqual(readProspectingQuery('?batchId=b-1&leadId=l-2'), {batchId: 'b-1', leadId: 'l-2'});
  assert.deepEqual(readProspectingQuery('?lead=l-legacy'), {batchId: null, leadId: 'l-legacy'});
  assert.equal(buildProspectingUrl('verify', {batchId: 'b-1', leadId: 'l-2'}), '/prospecting/verify?batchId=b-1&leadId=l-2');
  assert.equal(buildProspectingUrl('home'), '/prospecting');

  assert.deepEqual(
    PROSPECTING_NAV_GROUPS.map(g => [g.title, [...g.items]]),
    [
      ['主动获客', ['home', 'jobs']],
      ['企业资料', ['verify', 'all', 'contacts']],
      ['联系与跟进', ['draft', 'due', 'logs', 'feedback']],
      ['归档', ['crm', 'dnc']],
    ],
  );
});

test('computeProspectingOverviewMetrics never counts drafts as contacted and tracks real counts only', () => {
  const leadVerify = makeLead({
    id: 'l-verify',
    companyName: 'Kinetic Warehouse',
    verificationHold: true,
    addresses: [{id: 'a-1', kind: 'operating', address: 'Bang Na Rd', mapsVerdict: 'mismatch', mapsNote: '门牌不符'}],
    outreachEligibility: {eligible: false, reason: '地址核对不符'},
  });
  const leadDraft = makeLead({id: 'l-draft', companyName: 'Pacific Rack Co.'});
  const leadSent = makeLead({id: 'l-sent', companyName: 'Siri Equipment', hasContacted: true, outreachStatus: 'sent'});
  const leadReplied = makeLead({
    id: 'l-replied',
    companyName: 'Baan Industrial',
    hasContacted: true,
    hasReplied: true,
    outreachStatus: 'sent',
    linkedCrmCustomerId: 'crm-1',
  });
  const leadDnc = makeLead({id: 'l-dnc', companyName: 'Blocked Co.', dnc: true, outreachEligibility: {eligible: false, reason: '永久禁联'}});

  const drafts: ProspectOutreachDraft[] = [
    makeDraft(leadDraft, {status: 'internal_draft'}),
    makeDraft(leadSent, {status: 'sent'}),
    makeDraft(leadReplied, {status: 'sent'}),
  ];
  const logs: ProspectContactLog[] = [
    {id: 'log-1', opId: 'op-1', leadId: 'l-sent', draftId: 'draft-l-sent', eventKind: 'auto_sent', contactEmail: leadSent.email!, occurredAt: '2026-12-28T03:00:00Z', createdAt: '2026-12-28T03:00:00Z'},
    {id: 'log-2', opId: 'op-2', leadId: 'l-replied', draftId: 'draft-l-replied', eventKind: 'replied', contactEmail: leadReplied.email!, occurredAt: '2026-12-30T03:00:00Z', createdAt: '2026-12-30T03:00:00Z'},
  ];
  const followups: FollowupQueue['followups'] = [
    {
      id: 'fu-1',
      leadId: 'l-sent',
      draftId: 'draft-l-sent',
      contactLogId: 'log-1',
      stepKind: 'day_3',
      dueAt: '2026-12-31T02:00:00Z',
      status: 'scheduled',
      cancelReason: null,
      resolvedAt: null,
      createdAt: '2026-12-28T03:00:00Z',
      updatedAt: '2026-12-28T03:00:00Z',
      lead: leadSent,
      stopped: false,
    },
  ];
  const batches: ProspectBatchSummary[] = [
    {
      id: 'batch-1',
      query: '泰国仓储设备经销商',
      sourceMode: 'agent_web',
      effectiveSource: 'agent_web',
      fallbackReason: null,
      rawHitCount: 5,
      counts: {new_company: 5, known_new_evidence: 0, unchanged: 0, duplicate: 0, excluded: 0, pending_review: 0, error: 0},
      mapsUrl: null,
      createdAt: '2027-01-01T00:00:00Z',
    },
  ];

  const nowMs = Date.parse('2027-01-01T04:00:00Z');
  const metrics = computeProspectingOverviewMetrics({
    leads: [leadVerify, leadDraft, leadSent, leadReplied, leadDnc],
    drafts,
    followups,
    logs,
    batches,
    nowMs,
  });

  assert.equal(metrics.totalLeads, 5);
  assert.equal(metrics.toVerifyCount, 1);
  assert.equal(metrics.mismatchCount, 1);
  assert.equal(metrics.pendingDraftCount, 1);
  assert.equal(metrics.contactedCount, 2); // draft NEVER counted as contacted
  assert.equal(metrics.repliedCount, 1);
  assert.equal(metrics.replyRatePct, 50);
  assert.equal(metrics.dueTotal, 1);
  assert.equal(metrics.dueOverdue, 1);
  assert.equal(metrics.dncCount, 1);
  assert.equal(metrics.crmCount, 1);

  assert.equal(isLeadContacted(leadDraft, drafts[0]), false);
  assert.equal(isDraftPendingApproval(drafts[0]), true);
  assert.equal(isDraftSendingLocked(makeDraft(leadDraft, {status: 'sending'})), true);
  assert.equal(isDraftSendingLocked(makeDraft(leadDraft, {pendingSendOpId: 'op-pending'})), true);
  assert.equal(hasAddressMismatch(leadVerify), true);
  assert.equal(verificationReasonMeta(leadVerify).label, '地址不符');
  assert.equal(verificationReasonMeta(leadVerify).tone, 'rose');
  assert.equal(classifyFollowupUrgency('2027-01-01T06:00:00Z', nowMs), 'today');
  assert.equal(leadNeedsVerification(leadVerify, null, new Map()), true);
  assert.equal(leadStatusPill(leadDraft, drafts[0], [], new Map()).label, '待审草稿');
});

test('openProspectMapsUrl prefers desktop openBrowserSpace, degrades on web, and rejects non-Maps URLs', async () => {
  const lead = makeLead();
  const url = buildAddressMapsUrl(lead, {address: '23 Bang Na Rd, Bangkok', country: '泰国'});
  assert.match(url, /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=/);

  const calls: {space?: string; url: string}[] = [];
  const desktopOk = await openProspectMapsUrl(url, {
    openBrowserSpace: async input => {
      calls.push(input);
      return {ok: true};
    },
  });
  assert.equal(desktopOk.ok, true);
  assert.equal(desktopOk.mode, 'desktop');
  assert.deepEqual(calls, [{space: 'prospect-maps', url}]);

  const desktopFail = await openProspectMapsUrl(url, {
    openBrowserSpace: async () => {
      throw new Error('桌面浏览器未就绪');
    },
  });
  assert.equal(desktopFail.ok, false);
  assert.equal(desktopFail.mode, 'desktop');
  assert.match(desktopFail.error ?? '', /桌面浏览器未就绪/);

  const opened: string[] = [];
  const webOk = await openProspectMapsUrl(url, {
    openBrowserSpace: undefined,
    windowOpen: target => {
      opened.push(target);
      return null;
    },
  });
  assert.equal(webOk.ok, true);
  assert.equal(webOk.mode, 'web');
  assert.deepEqual(opened, [url]);

  const badUrl = await openProspectMapsUrl('https://evil.example/phish');
  assert.equal(badUrl.ok, false);
});

test('contacts fallback, Chinese search matching, and Bot prompt builder work accurately', () => {
  const legacyLead = makeLead({contacts: undefined});
  const synthesized = effectiveLeadContacts(legacyLead);
  assert.equal(synthesized.length, 1);
  assert.equal(synthesized[0].name, 'Anan Chai');
  assert.equal(synthesized[0].title, '采购经理');
  assert.equal(synthesized[0].isPrimary, true);

  assert.equal(matchesLeadSearch(legacyLead, '泰国'), true);
  assert.equal(matchesLeadSearch(legacyLead, '采购经理'), true);
  assert.equal(matchesLeadSearch(legacyLead, '不存在关键字'), false);

  const prompt = buildProspectingBotPrompt({
    product: '包装设备',
    region: '越南',
    buyerType: '经销商',
    exclude: '零售门店',
  });
  assert.match(prompt, /找越南的包装设备经销商，排除零售门店/);
  assert.match(prompt, /绝不自动发信/);
});

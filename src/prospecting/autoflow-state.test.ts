import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  LeadSummary,
  OutreachGate,
  ProspectBatchSummary,
  ProspectMailbox,
  ProspectOutreachDraft,
} from '../prospect-types.ts';
import {
  buildSendConfirmKey,
  buildStructuredSearchQuery,
  deriveAutoFlowStepProgress,
  evaluateAutoFlowDraftEligibility,
  evaluateAutoFlowSendControls,
  hasDraftVersionConflict,
  isSameDraftBuffer,
  resolveAutoFlowBatchScope,
  resolveBatchIdWithFallback,
  selectAutoFlowBatchLeads,
  selectAutoFlowScopedLeads,
} from './autoflow-state.ts';
import {buildNineOutreachGates, buildProspectBiView} from './prospect-bi-view.ts';

function makeBatch(id: string, overrides: Partial<ProspectBatchSummary> = {}): ProspectBatchSummary {
  return {
    id,
    query: `query-${id}`,
    sourceMode: 'public_web',
    effectiveSource: 'public_web',
    fallbackReason: null,
    rawHitCount: 3,
    counts: {
      new_company: 2,
      known_new_evidence: 0,
      unchanged: 0,
      duplicate: 0,
      excluded: 1,
      pending_review: 0,
      error: 0,
    },
    mapsUrl: null,
    createdAt: '2026-12-28T09:00:00.000Z',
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
    sourceBatchId: 'batch-b',
    sourceTypes: ['public_web'],
    crmCustomerId: null,
    linkedCrmCustomerId: null,
    linkedCrm: null,
    convertedAt: null,
    dossierUpdatedAt: '2026-12-28T10:00:00.000Z',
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

function makePassedGates(): OutreachGate[] {
  return [
    {code: 'dnc', status: 'passed', reason: '未命中禁联名单'},
    {code: 'historical_bounce', status: 'passed', reason: '无硬退信记录'},
    {code: 'unsubscribed_or_refused', status: 'passed', reason: '无退订或拒联记录'},
    {code: 'sender_company_mismatch', status: 'passed', reason: '发件公司有效且一致'},
    {code: 'dossier_not_eligible', status: 'passed', reason: '背调四维均已核实'},
    {code: 'evidence_revoked', status: 'passed', reason: '无关键证据撤销记录'},
    {code: 'over_commitment', status: 'passed', reason: '未发现越权承诺'},
    {code: 'unresolved_placeholder', status: 'passed', reason: '主题与正文齐备'},
    {code: 'missing_recipient_or_email', status: 'passed', reason: '收件人和邮箱已核对'},
  ];
}

function makeDraft(lead: LeadSummary, overrides: Partial<ProspectOutreachDraft> = {}): ProspectOutreachDraft {
  return {
    id: `draft-${lead.id}`,
    leadId: lead.id,
    senderCompanyId: 'company-1',
    recipientName: 'Mr. Minh',
    recipientEmail: lead.email ?? '',
    modelSubject: 'Subject v1',
    modelBody: 'Body v1',
    editedSubject: 'Subject v1',
    editedBody: 'Body v1',
    status: 'internal_draft',
    senderEmail: '',
    mailChannel: '',
    providerMessageId: null,
    providerThreadId: null,
    sentAt: null,
    sendError: null,
    invalidatedReason: null,
    version: 1,
    createdAt: '2026-12-28T10:00:00.000Z',
    updatedAt: '2026-12-28T10:00:00.000Z',
    lead,
    gates: makePassedGates(),
    ...overrides,
  };
}

const mailbox: ProspectMailbox = {
  companyId: 'company-1',
  mailChannel: 'gmail',
  senderEmail: 'sales@company.test',
};

test('B01 selectAutoFlowBatchLeads strictly isolates empty batch A from batch B leads', () => {
  const leadB1 = makeLead('lead-b1', {sourceBatchId: 'batch-b'});
  const leadB2 = makeLead('lead-b2', {sourceBatchId: 'batch-b'});
  const withdrawnA = makeLead('lead-a-withdrawn', {sourceBatchId: 'batch-a', status: 'withdrawn'});

  // Batch A has 0 active leads -> must return empty array, never fall back to batch B leads
  assert.deepEqual(selectAutoFlowBatchLeads([leadB1, leadB2, withdrawnA], 'batch-a'), []);

  // Batch B returns deduplicated active leads
  const batchB = selectAutoFlowBatchLeads([leadB1, leadB1, leadB2], 'batch-b');
  assert.deepEqual(batchB.map(l => l.id), ['lead-b1', 'lead-b2']);

  // Null batchId returns all active deduplicated leads
  const all = selectAutoFlowBatchLeads([leadB1, withdrawnA, leadB2], null);
  assert.deepEqual(all.map(l => l.id), ['lead-b1', 'lead-b2']);
});

test('B02/B03/B04 evaluateAutoFlowSendControls binds confirmation to version/company/email/batch, locks sending/pendingSendOpId, and brakes on workspaceError', () => {
  const lead = makeLead('lead-1', {sourceBatchId: 'batch-b'});
  const draftV1 = makeDraft(lead, {version: 1, status: 'internal_draft'});
  const eval9 = buildNineOutreachGates(draftV1, lead, undefined, 'company-1');
  const keyV1 = buildSendConfirmKey({
    batchId: 'batch-b',
    draftId: draftV1.id,
    version: 1,
    companyId: 'company-1',
    senderEmail: mailbox.senderEmail,
  });
  const confirmed = new Map<string, string>([[draftV1.id, keyV1]]);

  const okV1 = evaluateAutoFlowSendControls({
    batchId: 'batch-b',
    draft: draftV1,
    eval9,
    mailbox,
    companyId: 'company-1',
    confirmedKeys: confirmed,
    workspaceLoading: false,
    workspaceError: '',
    mailboxError: '',
    biRefreshing: false,
    leadsError: '',
    outreachError: '',
    busy: false,
  });
  assert.equal(okV1.isConfirmed, true);
  assert.equal(okV1.canMailboxSend, true);
  assert.equal(okV1.canFinalize, true);

  // B02: Bumping draft version invalidates previous confirmation
  const draftV2 = {...draftV1, version: 2};
  const afterBump = evaluateAutoFlowSendControls({
    batchId: 'batch-b',
    draft: draftV2,
    eval9,
    mailbox,
    companyId: 'company-1',
    confirmedKeys: confirmed,
    workspaceLoading: false,
    workspaceError: '',
    mailboxError: '',
    biRefreshing: false,
    leadsError: '',
    outreachError: '',
    busy: false,
  });
  assert.equal(afterBump.isConfirmed, false);
  assert.equal(afterBump.canMailboxSend, false);
  assert.equal(afterBump.canToggleConfirm, true);

  // B02: Changing senderEmail or batchId also invalidates confirmation
  const afterMailboxSwitch = evaluateAutoFlowSendControls({
    batchId: 'batch-b',
    draft: draftV1,
    eval9,
    mailbox: {...mailbox, senderEmail: 'other@company.test'},
    companyId: 'company-1',
    confirmedKeys: confirmed,
    workspaceLoading: false,
    workspaceError: '',
    mailboxError: '',
    biRefreshing: false,
    leadsError: '',
    outreachError: '',
    busy: false,
  });
  assert.equal(afterMailboxSwitch.isConfirmed, false);
  assert.equal(afterMailboxSwitch.canMailboxSend, false);

  // B03: sending or pendingSendOpId locks all send/finalize/mark/confirm controls
  for (const lockedDraft of [
    {...draftV1, status: 'sending' as const},
    {...draftV1, status: 'send_failed' as const, pendingSendOpId: 'op-pending-1'},
  ]) {
    const locked = evaluateAutoFlowSendControls({
      batchId: 'batch-b',
      draft: lockedDraft,
      eval9,
      mailbox,
      companyId: 'company-1',
      confirmedKeys: confirmed,
      workspaceLoading: false,
      workspaceError: '',
      mailboxError: '',
      biRefreshing: false,
      leadsError: '',
      outreachError: '',
      busy: false,
    });
    assert.equal(locked.isPendingReceiptLock, true);
    assert.equal(locked.isReadOnly, true);
    assert.equal(locked.canFinalize, false);
    assert.equal(locked.canMark, false);
    assert.equal(locked.canToggleConfirm, false);
    assert.equal(locked.canMailboxSend, false);
  }

  // B04: workspaceError disables mailbox send & confirm while preserving manual finalize when leads/outreach are healthy
  const wsErr = evaluateAutoFlowSendControls({
    batchId: 'batch-b',
    draft: draftV1,
    eval9,
    mailbox,
    companyId: 'company-1',
    confirmedKeys: confirmed,
    workspaceLoading: false,
    workspaceError: '工作区加载失败',
    mailboxError: '',
    biRefreshing: false,
    leadsError: '',
    outreachError: '',
    busy: false,
  });
  assert.equal(wsErr.mailboxSafetyBlocked, true);
  assert.equal(wsErr.manualSafetyBlocked, false);
  assert.equal(wsErr.canToggleConfirm, false);
  assert.equal(wsErr.canMailboxSend, false);
  assert.equal(wsErr.canFinalize, true);
});

test('B05 deriveAutoFlowStepProgress aligns initialStep and completedSteps with BiBatchRow', () => {
  const unverifiedLead = makeLead('lead-u', {
    sourceBatchId: 'batch-u',
    dimensions: {
      company_identity: 'verified',
      product_fit: 'pending',
      direct_import_signal: 'not_found',
      contact_channel: 'not_found',
    },
    outreachEligibility: {eligible: false, reason: '待背调'},
  });
  const contactedLead = makeLead('lead-c', {
    sourceBatchId: 'batch-c',
    hasContacted: true,
    outreachStatus: 'sent',
  });
  const batchU = makeBatch('batch-u');
  const batchC = makeBatch('batch-c');
  const draftU = makeDraft(unverifiedLead, {status: 'internal_draft'});

  const view = buildProspectBiView({
    batches: [batchU, batchC],
    leads: [unverifiedLead, contactedLead],
    drafts: [draftU],
    followupsQueue: {followups: [], logs: []},
    analytics: null,
  });

  const rowU = view.batchRows.find(r => r.batch.id === 'batch-u')!;
  const progU = deriveAutoFlowStepProgress({
    batchRow: rowU,
    batchLeads: [unverifiedLead],
    draftByLeadId: new Map([[unverifiedLead.id, draftU]]),
    logs: [],
    analytics: null,
  });
  assert.equal(progU.initialStep, 1, 'unverified batch lands on Step 2 (index 1)');
  assert.equal(progU.completedSteps[1], false, 'unverified batch must never check off Step 2');
  assert.equal(progU.completedSteps[2], false, 'unverified batch must never check off Step 3 even with internal draft');

  const rowC = view.batchRows.find(r => r.batch.id === 'batch-c')!;
  const progC = deriveAutoFlowStepProgress({
    batchRow: rowC,
    batchLeads: [contactedLead],
    draftByLeadId: new Map(),
    logs: [],
    analytics: null,
  });
  assert.equal(progC.initialStep, 4, 'monitored batch lands directly on Step 5 (index 4)');
  assert.equal(progC.completedSteps[3], true);
});

test('B06 resolveBatchIdWithFallback falls back cleanly on missing or stale batchId', () => {
  const batches = [makeBatch('b-1'), makeBatch('b-2')];
  assert.deepEqual(resolveBatchIdWithFallback(null, batches, true), {effectiveId: null, staleRequestedId: false});
  assert.deepEqual(resolveBatchIdWithFallback(null, batches, false), {effectiveId: 'b-1', staleRequestedId: false});
  assert.deepEqual(resolveBatchIdWithFallback('b-2', batches, true), {effectiveId: 'b-2', staleRequestedId: false});
  assert.deepEqual(resolveBatchIdWithFallback('deleted-id', batches, true), {effectiveId: null, staleRequestedId: true});
  assert.deepEqual(resolveBatchIdWithFallback('deleted-id', batches, false), {effectiveId: 'b-1', staleRequestedId: true});
  assert.deepEqual(resolveBatchIdWithFallback('deleted-id', [], false), {effectiveId: null, staleRequestedId: true});
});

test('B13 buildStructuredSearchQuery blocks empty product and avoids duplicating customerType/market on reuse', () => {
  assert.equal(buildStructuredSearchQuery({product: '   ', customerType: '经销商', market: '越南'}), '');
  assert.equal(buildStructuredSearchQuery({product: '包装设备', customerType: '经销商', market: '越南'}), '包装设备 经销商 越南');
  assert.equal(
    buildStructuredSearchQuery({product: '包装设备 经销商 越南', customerType: '经销商', market: '越南'}),
    '包装设备 经销商 越南',
  );
  assert.equal(
    buildStructuredSearchQuery({product: '包装设备 越南', customerType: '', market: ''}),
    '包装设备 越南',
  );
});

test('R2-1 resolveAutoFlowBatchScope & selectAutoFlowScopedLeads never leak other batches while pending or on initial workspace error', () => {
  const leadB = makeLead('lead-b', {sourceBatchId: 'batch-b'});
  const batches = [makeBatch('batch-a'), makeBatch('batch-b')];

  const pending = resolveAutoFlowBatchScope({
    requestedBatchId: 'batch-a',
    batches: [],
    workspaceLoadedOnce: false,
    workspaceLoading: true,
    workspaceError: '',
    allowAll: false,
  });
  assert.equal(pending.kind, 'pending');
  assert.deepEqual(selectAutoFlowScopedLeads([leadB], pending), []);

  const errScope = resolveAutoFlowBatchScope({
    requestedBatchId: 'batch-a',
    batches: [],
    workspaceLoadedOnce: false,
    workspaceLoading: false,
    workspaceError: '工作区加载失败',
    allowAll: false,
  });
  assert.equal(errScope.kind, 'error');
  assert.deepEqual(selectAutoFlowScopedLeads([leadB], errScope), []);

  const resolvedA = resolveAutoFlowBatchScope({
    requestedBatchId: 'batch-a',
    batches,
    workspaceLoadedOnce: true,
    workspaceLoading: false,
    workspaceError: '',
    allowAll: false,
  });
  assert.deepEqual(resolvedA, {kind: 'batch', batchId: 'batch-a'});
  assert.deepEqual(selectAutoFlowScopedLeads([leadB], resolvedA), []);
});

test('R2-2 evaluateAutoFlowDraftEligibility allows drafting from scratch (including missing email) while blocking sending/DNC/unloaded', () => {
  const verifiedLead = makeLead('lead-new', {sourceBatchId: 'batch-b'});
  const noEmailLead = makeLead('lead-no-email', {sourceBatchId: 'batch-b', email: ''});
  const dncLead = makeLead('lead-dnc', {sourceBatchId: 'batch-b', dnc: true});
  const sendingDraft = makeDraft(verifiedLead, {status: 'sending', pendingSendOpId: 'op-1'});

  // Outreach loaded + draft === null -> eligible to draft and batch-generate
  const fresh = evaluateAutoFlowDraftEligibility({
    lead: verifiedLead,
    draft: null,
    outreachLoaded: true,
    outreachError: '',
    biRefreshing: false,
  });
  assert.equal(fresh.canDraftOrEdit, true);
  assert.equal(fresh.canBatchGenerate, true);

  // Missing email + draft === null -> still allowed to draft internal draft
  const missingEmail = evaluateAutoFlowDraftEligibility({
    lead: noEmailLead,
    draft: null,
    outreachLoaded: true,
    outreachError: '',
    biRefreshing: false,
  });
  assert.equal(missingEmail.canDraftOrEdit, true);
  assert.equal(missingEmail.canBatchGenerate, true);

  // Outreach not yet loaded or failed -> locked
  const unloaded = evaluateAutoFlowDraftEligibility({
    lead: verifiedLead,
    draft: null,
    outreachLoaded: false,
    outreachError: '',
    biRefreshing: false,
  });
  assert.equal(unloaded.canDraftOrEdit, false);

  const errored = evaluateAutoFlowDraftEligibility({
    lead: verifiedLead,
    draft: null,
    outreachLoaded: true,
    outreachError: '500',
    biRefreshing: false,
  });
  assert.equal(errored.canDraftOrEdit, false);

  // DNC & sending lock -> locked
  const dncRes = evaluateAutoFlowDraftEligibility({
    lead: dncLead,
    draft: null,
    outreachLoaded: true,
    outreachError: '',
    biRefreshing: false,
  });
  assert.equal(dncRes.canDraftOrEdit, false);

  const sendingRes = evaluateAutoFlowDraftEligibility({
    lead: verifiedLead,
    draft: sendingDraft,
    outreachLoaded: true,
    outreachError: '',
    biRefreshing: false,
  });
  assert.equal(sendingRes.canDraftOrEdit, false);
  assert.equal(sendingRes.isPendingReceiptLock, true);
});

test('R2-4 hasDraftVersionConflict and isSameDraftBuffer detect remote upgrades and guard snapshot clearing', () => {
  const buf = {
    baseVersion: 1,
    recipientName: 'Mr. Minh',
    recipientEmail: 'buyer@example.com',
    editedSubject: 'KEEP_ME',
    editedBody: 'Body',
  };
  assert.equal(hasDraftVersionConflict(buf, {version: 1}), false);
  assert.equal(hasDraftVersionConflict(buf, {version: 2}), true);
  assert.equal(hasDraftVersionConflict(undefined, {version: 2}), false);

  assert.equal(isSameDraftBuffer(buf, {...buf}), true);
  assert.equal(isSameDraftBuffer(buf, {...buf, editedSubject: 'LATER_LOCAL_EDIT'}), false);
});

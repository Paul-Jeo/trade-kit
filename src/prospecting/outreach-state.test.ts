import assert from 'node:assert/strict';
import test from 'node:test';
import {evaluateOutreachGates} from '../prospect-rules.ts';
import type {LeadSummary, OutreachGate, ProspectOutreachDraft} from '../prospect-types.ts';
import {ProspectingRequestError} from '../shared/prospecting-client.ts';
import {
  applyLiveCompanyAndContactOverlay,
  applyRemoteOutreachRefresh,
  buildCreateInitialDraftInput,
  buildOutreachConflictState,
  buildOutreachCopyText,
  buildOutreachMailtoUrl,
  buildOutreachSidebarItems,
  canFinalizeOutreachDraft,
  canMarkOutreachSent,
  canSaveOutreachDraft,
  computeInlineDiff,
  draftToEditorForm,
  extractOutreachErrorGates,
  isCurrentOutreachResponse,
  isOutreachFormDirty,
  isOutreachLeadReady,
  outreachGateLabel,
  outreachStatusMeta,
  resolveOutreachGateLayout,
  resolveOutreachSelectedLeadId,
  summarizeOutreachGates,
} from './outreach-state.ts';

function makeLead(overrides: Partial<LeadSummary> = {}): LeadSummary {
  return {
    id: 'lead-1',
    companyName: 'Saigon Solar & Lighting Co.',
    domain: 'saigonsolar.vn',
    email: 'purchasing@saigonsolar.vn',
    country: '越南',
    sourceBatchId: 'batch-1',
    crmCustomerId: null,
    linkedCrmCustomerId: null,
    linkedCrm: null,
    convertedAt: null,
    dossierUpdatedAt: '2026-12-25T09:00:00Z',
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

function makeDraft(overrides: Partial<ProspectOutreachDraft> = {}): ProspectOutreachDraft {
  const lead = overrides.lead ?? makeLead();
  const baseFields = {
    senderCompanyId: overrides.senderCompanyId ?? 'company-qa',
    recipientName: overrides.recipientName ?? 'Mr. Minh',
    recipientEmail: overrides.recipientEmail ?? 'purchasing@saigonsolar.vn',
    editedSubject: overrides.editedSubject ?? 'IP66 LED Floodlight sample & FOB quote',
    editedBody: overrides.editedBody ?? 'Hello Mr. Minh,\n\nStandard lead time is 12 days.',
  };
  const gates =
    overrides.gates ??
    evaluateOutreachGates(baseFields, {
      dnc: lead.dnc,
      history: [],
      activeCompanyIds: ['company-qa'],
      currentCompanyId: 'company-qa',
      dossier: {dimensions: lead.dimensions, outreachEligibility: lead.outreachEligibility},
      evidenceRevoked: false,
      verifiedEmails: ['purchasing@saigonsolar.vn'],
    });
  return {
    id: 'draft-1',
    leadId: lead.id,
    modelSubject: 'Purchasing enquiries for Saigon Solar & Lighting Co.',
    modelBody: 'Hello Mr. Minh,\n\nStandard lead time is 15 days.',
    ...baseFields,
    status: 'internal_draft',
    invalidatedReason: null,
    version: 1,
    createdAt: '2026-12-25T09:00:00Z',
    updatedAt: '2026-12-25T09:05:00Z',
    lead,
    gates,
    ...overrides,
  };
}

test('U07 inline diff highlights model deletions and manual additions while preserving unchanged spans', () => {
  const same = computeInlineDiff('Lead time is 15 days.', 'Lead time is 15 days.');
  assert.deepEqual(same, [{kind: 'same', text: 'Lead time is 15 days.'}]);

  const changed = computeInlineDiff(
    'Standard lead time is 15 days for IP66 floodlights.',
    'Standard lead time is 12 days for IP66 floodlights.',
  );
  assert.equal(changed.some(seg => seg.kind === 'removed' && seg.text.includes('15')), true);
  assert.equal(changed.some(seg => seg.kind === 'added' && seg.text.includes('12')), true);
  assert.equal(changed.some(seg => seg.kind === 'same' && seg.text.includes('Standard lead time is')), true);
});

test('U07 8-gate evaluation summary and 422 ProspectingRequestError.gates extraction', () => {
  const draft = makeDraft();
  assert.equal(draft.gates.length, 8);
  for (const gate of draft.gates) {
    assert.ok(outreachGateLabel(gate.code).length > 0);
  }
  const passedSummary = summarizeOutreachGates(draft.gates);
  assert.equal(passedSummary.total, 8);
  assert.equal(passedSummary.passed, 8);
  assert.equal(passedSummary.allPassed, true);

  const blockedGates: OutreachGate[] = draft.gates.map(g =>
    g.code === 'over_commitment'
      ? {...g, status: 'blocked', reason: '请移除最低价、交期保证或免责赔偿承诺'}
      : g,
  );
  const err = new ProspectingRequestError(422, '门禁阻断', blockedGates);
  const extracted = extractOutreachErrorGates(err);
  assert.equal(extracted?.length, 8);
  assert.equal(summarizeOutreachGates(extracted!).blocked, 1);
  assert.equal(extractOutreachErrorGates(new Error('network error')), null);
});

test('U07 missing email allows saving internal draft while blocking finalize and mark-sent', () => {
  const draft = makeDraft({
    recipientName: '',
    recipientEmail: '',
    status: 'internal_draft',
  });
  const form = draftToEditorForm(draft, 'company-qa');
  const gates = applyLiveCompanyAndContactOverlay(draft.gates, form, 'company-qa');
  const summary = summarizeOutreachGates(gates);

  assert.equal(summary.onlyMissingContactBlocked, true);
  assert.equal(outreachStatusMeta(draft.status, gates).label, '内部草稿（缺收件信息）');
  assert.equal(canSaveOutreachDraft({draft, busy: false}), true);
  assert.equal(canFinalizeOutreachDraft({draft, form, gates, dirty: false, busy: false}), false);
  assert.equal(canMarkOutreachSent({draft, form, gates, dirty: false, busy: false}), false);

  // Ready draft unlocks mark-sent ONLY when status is ready_for_manual_send, clean, and all 8 gates pass
  const readyDraft = makeDraft({status: 'ready_for_manual_send'});
  const readyForm = draftToEditorForm(readyDraft, 'company-qa');
  assert.equal(isOutreachFormDirty(readyDraft, readyForm), false);
  assert.equal(
    canMarkOutreachSent({draft: readyDraft, form: readyForm, gates: readyDraft.gates, dirty: false, busy: false}),
    true,
  );

  // Switching current company blocks sender_company_mismatch immediately in live overlay
  const mismatchedGates = applyLiveCompanyAndContactOverlay(readyDraft.gates, readyForm, 'company-other');
  assert.equal(
    mismatchedGates.find(g => g.code === 'sender_company_mismatch')?.status,
    'blocked',
  );
  assert.equal(
    canMarkOutreachSent({draft: readyDraft, form: readyForm, gates: mismatchedGates, dirty: false, busy: false}),
    false,
  );

  // Invalidated draft blocks finalize and mark-sent
  const invalidated = makeDraft({status: 'invalidated', invalidatedReason: '关键证据已撤销'});
  const invForm = draftToEditorForm(invalidated, 'company-qa');
  assert.equal(canFinalizeOutreachDraft({draft: invalidated, form: invForm, gates: invalidated.gates, dirty: false, busy: false}), false);
  assert.equal(canMarkOutreachSent({draft: invalidated, form: invForm, gates: invalidated.gates, dirty: false, busy: false}), false);
});

test('U07 copy text and mailto URL build cleanly without mutating contact status', () => {
  const draft = makeDraft({status: 'ready_for_manual_send'});
  const copied = buildOutreachCopyText(draft.editedSubject, draft.editedBody);
  assert.match(copied, /^Subject: IP66 LED Floodlight sample & FOB quote\n\nHello Mr\. Minh/);

  const mailto = buildOutreachMailtoUrl(draft.recipientEmail, draft.editedSubject, draft.editedBody);
  assert.ok(mailto?.startsWith('mailto:purchasing%40saigonsolar.vn?subject='));
  assert.equal(mailto?.includes('+'), false, 'mailto must encode spaces as %20 rather than +');
  assert.equal(buildOutreachMailtoUrl('', draft.editedSubject, draft.editedBody), null);
  assert.equal(draft.status, 'ready_for_manual_send');
});

test('U07 <=1440px gate column yields to top strip and inline diff when global Bot sidebar is open', () => {
  const wideNormal = resolveOutreachGateLayout({
    globalBotOpen: false,
    isCompactConcurrentViewport: true,
    isNarrowViewport: false,
    showDiff: true,
  });
  assert.deepEqual(wideNormal, {
    gatePlacement: 'right_column',
    diffLayout: 'split',
    yieldedByBot: false,
  });

  const concurrent1440 = resolveOutreachGateLayout({
    globalBotOpen: true,
    isCompactConcurrentViewport: true,
    isNarrowViewport: false,
    showDiff: true,
  });
  assert.deepEqual(concurrent1440, {
    gatePlacement: 'top_strip',
    diffLayout: 'inline',
    yieldedByBot: true,
  });

  const narrow390 = resolveOutreachGateLayout({
    globalBotOpen: false,
    isCompactConcurrentViewport: true,
    isNarrowViewport: true,
    showDiff: true,
  });
  assert.deepEqual(narrow390, {
    gatePlacement: 'top_strip',
    diffLayout: 'inline',
    yieldedByBot: false,
  });
});

test('U07 lead switch isolation and late-response sequence guard prevent cross-lead writes', () => {
  const charlieLead = makeLead({id: 'lead-charlie', companyName: 'Charlie Lighting'});
  const charlieDraft = makeDraft({
    id: 'draft-charlie',
    leadId: 'lead-charlie',
    lead: charlieLead,
    status: 'ready_for_manual_send',
  });
  const charlieForm = draftToEditorForm(charlieDraft, 'company-qa');

  // Matched lead + loaded + no error -> ready
  assert.equal(
    isOutreachLeadReady({
      selectedLeadId: 'lead-charlie',
      loadedLeadId: 'lead-charlie',
      draft: charlieDraft,
      draftLoading: false,
      draftError: '',
    }),
    true,
  );

  // Switching to bravo while charlie draft or loading/error state exists -> strictly NOT ready
  assert.equal(
    isOutreachLeadReady({
      selectedLeadId: 'lead-bravo',
      loadedLeadId: 'lead-charlie',
      draft: charlieDraft,
      draftLoading: false,
      draftError: '',
    }),
    false,
  );
  assert.equal(
    isOutreachLeadReady({
      selectedLeadId: 'lead-bravo',
      loadedLeadId: null,
      draft: null,
      draftLoading: true,
      draftError: '',
    }),
    false,
  );
  assert.equal(
    isOutreachLeadReady({
      selectedLeadId: 'lead-charlie',
      loadedLeadId: 'lead-charlie',
      draft: charlieDraft,
      draftLoading: false,
      draftError: '读取失败',
    }),
    false,
  );

  // Actions reject mismatched selectedLeadId or unready state
  assert.equal(
    canMarkOutreachSent({
      draft: charlieDraft,
      form: charlieForm,
      gates: charlieDraft.gates,
      dirty: false,
      busy: false,
      ready: false,
      selectedLeadId: 'lead-bravo',
    }),
    false,
  );
  assert.equal(
    canSaveOutreachDraft({
      draft: charlieDraft,
      busy: false,
      ready: true,
      selectedLeadId: 'lead-bravo',
    }),
    false,
  );

  // Sequence + active lead guard drops stale responses
  assert.equal(
    isCurrentOutreachResponse({
      leadId: 'lead-charlie',
      activeLeadId: 'lead-bravo',
      seq: 3,
      latestSeq: 3,
    }),
    false,
  );
  assert.equal(
    isCurrentOutreachResponse({
      leadId: 'lead-bravo',
      activeLeadId: 'lead-bravo',
      seq: 2,
      latestSeq: 3,
    }),
    false,
  );
  assert.equal(
    isCurrentOutreachResponse({
      leadId: 'lead-bravo',
      activeLeadId: 'lead-bravo',
      seq: 3,
      latestSeq: 3,
    }),
    true,
  );
});

test('U07 409 conflict state and refresh preserve local unsaved edits while syncing remote invalidated/DNC metadata', () => {
  const v1 = makeDraft({
    status: 'ready_for_manual_send',
    version: 1,
    editedBody: 'Original body v1',
  });
  const dirtyForm = {
    ...draftToEditorForm(v1, 'company-qa'),
    editedBody: 'LOCAL_UNSAVED_DO_NOT_LOSE',
  };

  // Remote updated to v2 (still editable) -> conflict state allows retry with local edits
  const v2 = makeDraft({
    status: 'internal_draft',
    version: 2,
    editedBody: 'REMOTE_CHANGED',
  });
  const conflict = buildOutreachConflictState(v2);
  assert.equal(conflict.remoteVersion, 2);
  assert.equal(conflict.canRetryWithLocalEdits, true);

  // Refresh while dirty preserves local unsaved form while updating remote metadata
  const refreshedDirty = applyRemoteOutreachRefresh({
    currentDraft: v1,
    currentForm: dirtyForm,
    remoteDraft: v2,
    fallbackCompanyId: 'company-qa',
  });
  assert.equal(refreshedDirty.preservedLocalEdits, true);
  assert.equal(refreshedDirty.draft?.version, 2);
  assert.equal(refreshedDirty.form.editedBody, 'LOCAL_UNSAVED_DO_NOT_LOSE');

  // Remote refused/DNC invalidation immediately withdraws ready badge and disables mark-sent
  const refusedLead = makeLead({dnc: true});
  const refusedDraft = makeDraft({
    lead: refusedLead,
    status: 'invalidated',
    invalidatedReason: '已拒联',
    version: 3,
  });
  const cleanForm = draftToEditorForm(v1, 'company-qa');
  const refreshedClean = applyRemoteOutreachRefresh({
    currentDraft: v1,
    currentForm: cleanForm,
    remoteDraft: refusedDraft,
    fallbackCompanyId: 'company-qa',
  });
  assert.equal(refreshedClean.preservedLocalEdits, false);
  assert.equal(refreshedClean.draft?.status, 'invalidated');
  assert.equal(refreshedClean.draft?.lead.dnc, true);
  const overlaidGates = applyLiveCompanyAndContactOverlay(
    refreshedClean.draft!.gates,
    refreshedClean.form,
    'company-qa',
    refreshedClean.draft!.lead.dnc,
  );
  assert.equal(outreachStatusMeta(refreshedClean.draft!.status, overlaidGates).label, '草稿已失效');
  assert.equal(
    canMarkOutreachSent({
      draft: refreshedClean.draft,
      form: refreshedClean.form,
      gates: overlaidGates,
      dirty: false,
      busy: false,
      ready: true,
      selectedLeadId: refusedLead.id,
    }),
    false,
  );
  assert.equal(buildOutreachConflictState(refreshedClean.draft!).canRetryWithLocalEdits, false);
});

test('U07 target lead selection keeps requested ?lead=<id> before list loads and lands on draftless target lead', () => {
  const alpha = makeLead({id: 'lead-alpha', companyName: 'Alpha Industrial'});
  const bravo = makeLead({id: 'lead-bravo', companyName: 'Bravo Solar'});
  const bravoDraft = makeDraft({id: 'draft-bravo', leadId: bravo.id, lead: bravo});
  const sidebarItems = buildOutreachSidebarItems([alpha, bravo], [bravoDraft]);
  assert.equal(sidebarItems[0].lead.id, 'lead-bravo', 'Drafts sort first in sidebar');

  // Before listLoaded: never clear requested target lead with empty array
  assert.equal(
    resolveOutreachSelectedLeadId({
      listLoaded: false,
      sidebarItems: [],
      selectedLeadId: 'lead-alpha',
      requestedLeadId: 'lead-alpha',
    }),
    'lead-alpha',
  );

  // After listLoaded: requested draftless lead-alpha stays selected instead of jumping to bravo
  assert.equal(
    resolveOutreachSelectedLeadId({
      listLoaded: true,
      sidebarItems,
      selectedLeadId: 'lead-alpha',
      requestedLeadId: 'lead-alpha',
    }),
    'lead-alpha',
  );

  // Only falls back to sidebarItems[0] after listLoaded confirms target does not exist
  assert.equal(
    resolveOutreachSelectedLeadId({
      listLoaded: true,
      sidebarItems,
      selectedLeadId: 'lead-missing',
      requestedLeadId: 'lead-missing',
    }),
    'lead-bravo',
  );
});

test('U07 initial dual-draft creation payload explicitly passes createOnly: true', () => {
  assert.deepEqual(buildCreateInitialDraftInput('company-qa'), {
    senderCompanyId: 'company-qa',
    currentCompanyId: 'company-qa',
    createOnly: true,
  });
});

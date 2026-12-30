import assert from 'node:assert/strict';
import test from 'node:test';
import {evaluateOutreachGates} from '../prospect-rules.ts';
import type {LeadSummary, OutreachGate, ProspectOutreachDraft} from '../prospect-types.ts';
import {ProspectingRequestError} from '../shared/prospecting-client.ts';
import {
  applyLeadDncToDraft,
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
  isCurrentOutreachWriteResponse,
  isOutreachEditorFormDirty,
  isOutreachFormDirty,
  isOutreachLeadReady,
  mergeMonotonicLeadSummaries,
  mergeMonotonicOutreachDraft,
  mergeMonotonicOutreachDraftList,
  outreachGateLabel,
  outreachStatusMeta,
  resolveOutreachDetailRetryOptions,
  resolveOutreachGateLayout,
  resolveOutreachSaveVersion,
  resolveOutreachSelectedLeadId,
  shouldProjectRemoteDraftUpdate,
  summarizeOutreachGates,
} from './outreach-state.ts';
import {
  buildBatchSendPayload,
  canOneClickSendDraft,
  canRecoverPendingSend,
  canReleasePendingSend,
  describePendingSendReleaseWait,
  isDraftBatchSendable,
  isOutreachDraftReadOnly,
  mailChannelLabel,
  summarizeBatchSendResult,
} from './outreach-send-state.ts';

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
    senderEmail: '', mailChannel: '', providerMessageId: null, providerThreadId: null, sentAt: null, sendError: null,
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

test('U07 4A: refresh while dirty keeps editBaseVersion, flags versionConflict, and normal save never silently sends remote version', () => {
  const v1 = makeDraft({
    version: 1,
    status: 'internal_draft',
    editedSubject: 'Local Subject v1',
    editedBody: 'Original body v1',
  });
  const baseForm = draftToEditorForm(v1, 'company-qa');
  const dirtyForm = {
    ...baseForm,
    editedBody: 'LOCAL_UNSAVED_DO_NOT_LOSE',
  };
  assert.equal(isOutreachEditorFormDirty(baseForm, dirtyForm), true);

  // Refresh with unchanged remote v1 keeps edits without false conflict
  const sameVersionRefresh = applyRemoteOutreachRefresh({
    currentDraft: v1,
    currentForm: dirtyForm,
    remoteDraft: v1,
    fallbackCompanyId: 'company-qa',
    editBaseVersion: 1,
    editBaseForm: baseForm,
  });
  assert.equal(sameVersionRefresh.preservedLocalEdits, true);
  assert.equal(sameVersionRefresh.versionConflict, false);
  assert.equal(sameVersionRefresh.editBaseVersion, 1);

  // Remote client updates both subject and body to v2 -> refresh MUST NOT advance editBaseVersion
  const v2 = makeDraft({
    version: 2,
    status: 'internal_draft',
    editedSubject: 'REMOTE_SUBJECT',
    editedBody: 'REMOTE_CHANGED',
  });
  const upgradedRefresh = applyRemoteOutreachRefresh({
    currentDraft: v1,
    currentForm: dirtyForm,
    remoteDraft: v2,
    fallbackCompanyId: 'company-qa',
    editBaseVersion: 1,
    editBaseForm: baseForm,
  });
  assert.equal(upgradedRefresh.preservedLocalEdits, true);
  assert.equal(upgradedRefresh.versionConflict, true);
  assert.equal(upgradedRefresh.draft?.version, 2);
  assert.equal(upgradedRefresh.editBaseVersion, 1);
  assert.equal(upgradedRefresh.form.editedSubject, 'Local Subject v1');
  assert.equal(upgradedRefresh.form.editedBody, 'LOCAL_UNSAVED_DO_NOT_LOSE');

  const conflict = buildOutreachConflictState(upgradedRefresh.draft!, upgradedRefresh.editBaseVersion);
  assert.equal(conflict.baseVersion, 1);
  assert.equal(conflict.remoteVersion, 2);
  assert.equal(conflict.canRetryWithLocalEdits, true);

  // Normal save MUST send editBaseVersion (1), while explicit conflict retry sends remote version (2)
  assert.equal(
    resolveOutreachSaveVersion({
      editBaseVersion: upgradedRefresh.editBaseVersion,
      remoteDraftVersion: upgradedRefresh.draft!.version,
      useRemoteVersion: false,
    }),
    1,
  );
  assert.equal(
    resolveOutreachSaveVersion({
      editBaseVersion: upgradedRefresh.editBaseVersion,
      remoteDraftVersion: upgradedRefresh.draft!.version,
      useRemoteVersion: true,
    }),
    2,
  );

  // Clean refresh with no local edits cleanly advances editBaseVersion and form to remote v2
  const cleanRefresh = applyRemoteOutreachRefresh({
    currentDraft: v1,
    currentForm: baseForm,
    remoteDraft: v2,
    fallbackCompanyId: 'company-qa',
    editBaseVersion: 1,
    editBaseForm: baseForm,
  });
  assert.equal(cleanRefresh.preservedLocalEdits, false);
  assert.equal(cleanRefresh.versionConflict, false);
  assert.equal(cleanRefresh.editBaseVersion, 2);
  assert.equal(cleanRefresh.form.editedSubject, 'REMOTE_SUBJECT');
  assert.equal(cleanRefresh.form.editedBody, 'REMOTE_CHANGED');
});

test('U07 4B: read sequence and write sequence are decoupled so reads never drop in-flight writes', () => {
  // Read sequence advances (1 -> 2 -> 3) while writeSeq remains 1 on same lead
  assert.equal(
    isCurrentOutreachResponse({
      leadId: 'lead-bravo',
      activeLeadId: 'lead-bravo',
      seq: 1,
      latestSeq: 3,
    }),
    false,
  );
  assert.equal(
    isCurrentOutreachWriteResponse({
      leadId: 'lead-bravo',
      activeLeadId: 'lead-bravo',
      writeSeq: 1,
      latestWriteSeq: 1,
    }),
    true,
  );

  // Switching lead or starting a newer write invalidates the older write
  assert.equal(
    isCurrentOutreachWriteResponse({
      leadId: 'lead-bravo',
      activeLeadId: 'lead-charlie',
      writeSeq: 1,
      latestWriteSeq: 1,
    }),
    false,
  );
  assert.equal(
    isCurrentOutreachWriteResponse({
      leadId: 'lead-bravo',
      activeLeadId: 'lead-bravo',
      writeSeq: 1,
      latestWriteSeq: 2,
    }),
    false,
  );
});

test('U07 4C: detail error retry preserves local unsaved form and conflict alert on same lead only', () => {
  const v2 = makeDraft({
    leadId: 'lead-bravo',
    lead: makeLead({id: 'lead-bravo'}),
    version: 2,
    editedBody: 'REMOTE_CHANGED',
  });
  const conflict = buildOutreachConflictState(v2, 1);

  assert.deepEqual(
    resolveOutreachDetailRetryOptions({
      selectedLeadId: 'lead-bravo',
      loadedLeadId: 'lead-bravo',
      dirty: true,
      conflictState: conflict,
    }),
    {preserveForm: true, preserveAlert: true},
  );

  assert.deepEqual(
    resolveOutreachDetailRetryOptions({
      selectedLeadId: 'lead-bravo',
      loadedLeadId: 'lead-bravo',
      dirty: true,
      conflictState: null,
    }),
    {preserveForm: true, preserveAlert: false},
  );

  assert.deepEqual(
    resolveOutreachDetailRetryOptions({
      selectedLeadId: 'lead-bravo',
      loadedLeadId: 'lead-bravo',
      dirty: false,
      conflictState: null,
    }),
    {preserveForm: false, preserveAlert: false},
  );

  assert.deepEqual(
    resolveOutreachDetailRetryOptions({
      selectedLeadId: 'lead-charlie',
      loadedLeadId: 'lead-bravo',
      dirty: true,
      conflictState: conflict,
    }),
    {preserveForm: false, preserveAlert: false},
  );

  // Retrying detail GET after 409 refresh failure retains local body, editBaseVersion, and conflict
  const baseForm = draftToEditorForm(makeDraft({leadId: 'lead-bravo', version: 1}), 'company-qa');
  const localForm = {...baseForm, editedBody: 'LOCAL_UNSAVED_DO_NOT_LOSE'};
  const retried = applyRemoteOutreachRefresh({
    currentDraft: v2,
    currentForm: localForm,
    remoteDraft: v2,
    fallbackCompanyId: 'company-qa',
    editBaseVersion: 1,
    editBaseForm: baseForm,
    hasExistingConflict: true,
  });
  assert.equal(retried.preservedLocalEdits, true);
  assert.equal(retried.versionConflict, true);
  assert.equal(retried.editBaseVersion, 1);
  assert.equal(retried.form.editedBody, 'LOCAL_UNSAVED_DO_NOT_LOSE');
});

test('U07 5A: monotonic merge blocks low-version or non-DNC regressions and pauses actions while refreshing', () => {
  const lead = makeLead({id: 'lead-split', companyName: 'Split Solar'});
  const readyV2 = makeDraft({
    id: 'draft-split',
    leadId: lead.id,
    lead,
    status: 'ready_for_manual_send',
    version: 2,
    updatedAt: '2026-12-25T10:00:00Z',
  });
  const dncLead = makeLead({id: 'lead-split', companyName: 'Split Solar', dnc: true});
  const invalidatedV3 = makeDraft({
    id: 'draft-split',
    leadId: lead.id,
    lead: dncLead,
    status: 'invalidated',
    invalidatedReason: '已拒联',
    version: 3,
    updatedAt: '2026-12-25T10:01:00Z',
  });

  // Late v2 detail NEVER overwrites known v3 invalidated/DNC
  const mergedLateV2 = mergeMonotonicOutreachDraft(invalidatedV3, readyV2);
  assert.equal(mergedLateV2?.version, 3);
  assert.equal(mergedLateV2?.status, 'invalidated');
  assert.equal(mergedLateV2?.lead.dnc, true);
  assert.equal(mergedLateV2?.invalidatedReason, '已拒联');

  // Same-version invalidated / DNC never regresses back to ready_for_manual_send
  const invalidatedV2 = makeDraft({
    id: 'draft-split',
    leadId: lead.id,
    lead,
    status: 'invalidated',
    invalidatedReason: '关键证据已撤销',
    version: 2,
  });
  assert.equal(mergeMonotonicOutreachDraft(invalidatedV2, readyV2)?.status, 'invalidated');

  // Non-DNC evidence restoration creating v3 legitimately advances invalidated v2
  const restoredV3 = makeDraft({
    id: 'draft-split',
    leadId: lead.id,
    lead,
    status: 'internal_draft',
    version: 3,
  });
  assert.equal(mergeMonotonicOutreachDraft(invalidatedV2, restoredV3)?.version, 3);
  assert.equal(mergeMonotonicOutreachDraft(invalidatedV2, restoredV3)?.status, 'internal_draft');

  // List merge preserves known v3 against stale v2 and projects DNC from lead summary
  const knownLeads = new Map([[dncLead.id, dncLead]]);
  const mergedLeads = mergeMonotonicLeadSummaries(knownLeads, [lead]);
  assert.equal(mergedLeads[0].dnc, true);

  const knownDrafts = new Map([[invalidatedV3.leadId, invalidatedV3]]);
  const mergedList = mergeMonotonicOutreachDraftList(knownDrafts, [readyV2], mergedLeads);
  assert.equal(mergedList.length, 1);
  assert.equal(mergedList[0].version, 3);
  assert.equal(mergedList[0].status, 'invalidated');
  assert.equal(mergedList[0].lead.dnc, true);

  const dncProjected = applyLeadDncToDraft(readyV2, dncLead);
  assert.equal(dncProjected.lead.dnc, true);
  assert.equal(dncProjected.status, 'invalidated');
  assert.equal(shouldProjectRemoteDraftUpdate(readyV2, invalidatedV3), true);
  assert.equal(shouldProjectRemoteDraftUpdate(invalidatedV3, invalidatedV3), false);

  // Refreshing pauses both finalize and mark-sent until the refresh settles
  const internalV1 = makeDraft({status: 'internal_draft', version: 1});
  const internalForm = draftToEditorForm(internalV1, 'company-qa');
  assert.equal(
    canFinalizeOutreachDraft({
      draft: internalV1,
      form: internalForm,
      gates: internalV1.gates,
      dirty: false,
      busy: false,
      refreshing: true,
    }),
    false,
  );
  assert.equal(
    canFinalizeOutreachDraft({
      draft: internalV1,
      form: internalForm,
      gates: internalV1.gates,
      dirty: false,
      busy: false,
      refreshing: false,
    }),
    true,
  );

  const readyForm = draftToEditorForm(readyV2, 'company-qa');
  assert.equal(
    canMarkOutreachSent({
      draft: readyV2,
      form: readyForm,
      gates: readyV2.gates,
      dirty: false,
      busy: false,
      refreshing: true,
    }),
    false,
  );
  assert.equal(
    canMarkOutreachSent({
      draft: readyV2,
      form: readyForm,
      gates: readyV2.gates,
      dirty: false,
      busy: false,
      refreshing: false,
    }),
    true,
  );
});

test('PAUL-9 Tab 4: bound mailbox one-click send, pending receipt lock, company isolation, and truthful batch summary', () => {
  const mailbox = {
    senderEmail: 'sales@example.test',
    mailChannel: 'gmail_mcp' as const,
    companyId: 'company-qa',
  };
  assert.equal(mailChannelLabel('gmail'), 'Gmail');
  assert.equal(mailChannelLabel('gmail_mcp'), 'Gmail MCP');

  const draft = makeDraft({id: 'd-1', leadId: 'lead-1', status: 'internal_draft', version: 2});
  const form = draftToEditorForm(draft, 'company-qa');

  // Allowed when mailbox company matches and all 8 gates pass
  assert.equal(
    canOneClickSendDraft({
      draft,
      mailbox,
      currentCompanyId: 'company-qa',
      form,
      gates: draft.gates,
      busy: false,
      refreshing: false,
      hasConflict: false,
      ready: true,
      selectedLeadId: 'lead-1',
    }),
    true,
  );

  // Blocked when mailbox company mismatches current company
  assert.equal(
    canOneClickSendDraft({
      draft,
      mailbox,
      currentCompanyId: 'company-other',
      form,
      gates: draft.gates,
      busy: false,
      refreshing: false,
      hasConflict: false,
      ready: true,
      selectedLeadId: 'lead-1',
    }),
    false,
  );

  // Pending unknown receipt locks edits & fresh resend, enabling lookup-only recovery
  const pendingDraft = makeDraft({
    id: 'd-1',
    leadId: 'lead-1',
    status: 'send_failed',
    pendingSendOpId: 'op-timeout-1',
    sendError: '发送结果未确认',
    version: 3,
  });
  assert.equal(isOutreachDraftReadOnly(pendingDraft, true), true);
  assert.equal(canSaveOutreachDraft({draft: pendingDraft, busy: false, ready: true}), false);
  assert.equal(
    canOneClickSendDraft({
      draft: pendingDraft,
      mailbox,
      currentCompanyId: 'company-qa',
      form,
      gates: pendingDraft.gates,
      busy: false,
      refreshing: false,
      hasConflict: false,
      ready: true,
      selectedLeadId: 'lead-1',
    }),
    false,
  );
  assert.equal(
    canRecoverPendingSend({
      draft: pendingDraft,
      mailbox,
      currentCompanyId: 'company-qa',
      busy: false,
      ready: true,
      selectedLeadId: 'lead-1',
    }),
    true,
  );

  // Unlocking needs the same access, plus a send old enough for "nothing found" to be trusted.
  const access = {draft: pendingDraft, mailbox, currentCompanyId: 'company-qa', busy: false, ready: true, selectedLeadId: 'lead-1'};
  const justSent = {...pendingDraft, sendClaimedAt: new Date().toISOString()};
  assert.equal(canReleasePendingSend({...access, draft: justSent}), false);
  assert.match(describePendingSendReleaseWait(justSent), /还要等 15 分钟/);
  assert.equal(canReleasePendingSend({...access, draft: {...pendingDraft, sendClaimedAt: undefined}}), false);
  const aged = {...pendingDraft, sendClaimedAt: new Date(Date.now() - 16 * 60_000).toISOString()};
  assert.equal(canReleasePendingSend({...access, draft: aged}), true);
  assert.equal(canReleasePendingSend({...access, draft: aged, busy: true}), false);
  assert.equal(canReleasePendingSend({...access, draft: aged, selectedLeadId: 'lead-other'}), false);
  assert.equal(describePendingSendReleaseWait(aged), '');

  // Sent status is terminal and wins monotonic merge
  const sentDraft = makeDraft({
    id: 'd-1',
    leadId: 'lead-1',
    status: 'sent',
    senderEmail: mailbox.senderEmail,
    mailChannel: 'gmail_mcp',
    providerMessageId: 'msg-1',
    providerThreadId: 'thr-1',
    sentAt: '2026-12-29T04:00:00Z',
    pendingSendOpId: null,
    version: 4,
  });
  assert.equal(outreachStatusMeta('sent', sentDraft.gates).label, '已发送');
  assert.equal(isOutreachDraftReadOnly(sentDraft, true), true);
  assert.equal(mergeMonotonicOutreachDraft(sentDraft, pendingDraft)?.status, 'sent');

  // Batch payload filters out non-sendable drafts and attaches exact versions
  const dncLead = makeLead({id: 'lead-2', companyName: 'Blocked Co.', dnc: true});
  const blockedDraft = makeDraft({
    id: 'd-2',
    leadId: dncLead.id,
    lead: dncLead,
    status: 'invalidated',
    version: 1,
  });
  assert.equal(isDraftBatchSendable(draft, mailbox, 'company-qa'), true);
  assert.equal(isDraftBatchSendable(blockedDraft, mailbox, 'company-qa'), false);
  const payload = buildBatchSendPayload({
    selectedDraftIds: [draft.id, blockedDraft.id, draft.id],
    drafts: [draft, blockedDraft],
    mailbox,
    currentCompanyId: 'company-qa',
    opId: 'batch-1',
  });
  assert.deepEqual(payload, {
    opId: 'batch-1',
    draftIds: [draft.id],
    versions: {[draft.id]: draft.version},
    finalizeAndSend: true,
    currentCompanyId: 'company-qa',
    senderEmail: mailbox.senderEmail,
    mailChannel: mailbox.mailChannel,
  });

  const batchSummary = summarizeBatchSendResult(
    {
      items: [
        {draftId: draft.id, ok: true, draft: sentDraft},
        {draftId: blockedDraft.id, ok: false, error: '已永久禁联'},
      ],
    },
    [draft, blockedDraft],
  );
  assert.equal(batchSummary.succeeded, 1);
  assert.equal(batchSummary.failed, 1);
  assert.equal(batchSummary.failedItems[0].companyName, 'Blocked Co.');
  assert.equal(batchSummary.failedItems[0].error, '已永久禁联');
});

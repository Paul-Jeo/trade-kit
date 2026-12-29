import assert from 'node:assert/strict';
import test from 'node:test';
import type {LeadSummary} from '../prospect-types.ts';
import {
  PERMANENT_DNC_WARNING,
  canResolveFollowupItem,
  canSubmitContactEvent,
  computeAnalyticsBreakdown,
  contactLogKindMeta,
  filterFollowupItems,
  followupStatusMeta,
  followupStepLabel,
  formatReplyRate,
  formatShanghaiDateTime,
  formatSyncRepliesFeedback,
  isPermanentDncConfirmed,
  isPermanentDncEvent,
  permanentDncConfirmationKey,
  summarizeFollowupQueue,
  type FollowupQueueItem,
} from './followups-state.ts';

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

function makeFollowup(overrides: Partial<FollowupQueueItem> = {}): FollowupQueueItem {
  return {
    id: 'fu-1',
    leadId: 'lead-1',
    draftId: 'draft-1',
    contactLogId: 'log-1',
    stepKind: 'day_3',
    dueAt: '2026-12-30T06:30:00.000Z',
    status: 'scheduled',
    cancelReason: null,
    resolvedAt: null,
    createdAt: '2026-12-25T06:30:00.000Z',
    updatedAt: '2026-12-25T06:30:00.000Z',
    lead: makeLead(),
    stopped: false,
    ...overrides,
  };
}

test('U08 followup status mapping, step labels, queue filtering, and Asia/Shanghai formatting', () => {
  assert.equal(followupStepLabel('day_3'), 'D+3 工作日');
  assert.equal(followupStepLabel('day_7'), 'D+7 工作日');

  // 2026-12-30T06:30:00.000Z -> 2026-12-30 14:30 in Asia/Shanghai (UTC+8)
  assert.equal(formatShanghaiDateTime('2026-12-30T06:30:00.000Z'), '2026-12-30 14:30');

  assert.deepEqual(followupStatusMeta('scheduled', {stopped: false}), {label: '待跟进', tone: 'info'});
  assert.deepEqual(followupStatusMeta('completed'), {label: '已完成', tone: 'ok'});
  assert.deepEqual(followupStatusMeta('cancelled'), {label: '已停发', tone: 'warn'});
  assert.deepEqual(followupStatusMeta('blocked_dnc'), {label: '禁联拦截', tone: 'danger'});
  assert.deepEqual(followupStatusMeta('scheduled', {stopped: true, dnc: true}), {
    label: '禁联拦截',
    tone: 'danger',
  });

  const items: FollowupQueueItem[] = [
    makeFollowup({id: 'fu-1', status: 'scheduled', stopped: false}),
    makeFollowup({id: 'fu-2', stepKind: 'day_7', status: 'completed'}),
    makeFollowup({id: 'fu-3', status: 'cancelled', cancelReason: '已回信', stopped: true}),
    makeFollowup({id: 'fu-4', status: 'blocked_dnc', cancelReason: '已退订', stopped: true, lead: makeLead({dnc: true})}),
  ];

  assert.equal(canResolveFollowupItem(items[0]), true);
  assert.equal(canResolveFollowupItem(items[2]), false);
  assert.equal(canResolveFollowupItem(items[3]), false);

  assert.deepEqual(summarizeFollowupQueue(items), {
    total: 4,
    scheduled: 1,
    completed: 1,
    stopped: 2,
    blockedDnc: 1,
  });
  assert.equal(filterFollowupItems(items, 'scheduled').length, 1);
  assert.equal(filterFollowupItems(items, 'completed').length, 1);
  assert.equal(filterFollowupItems(items, 'stopped').length, 2);

  assert.deepEqual(contactLogKindMeta('manual_first_touch'), {label: '已手工联系', tone: 'info'});
  assert.deepEqual(contactLogKindMeta('unsubscribed'), {label: '退订', tone: 'danger'});
});

test('U08 permanent DNC events bind secondary confirmation strictly to leadId + eventKind', () => {
  assert.match(PERMANENT_DNC_WARNING, /永久写入获客与 CRM 双向禁联名单/);
  assert.equal(isPermanentDncEvent('unsubscribed'), true);
  assert.equal(isPermanentDncEvent('refused'), true);
  assert.equal(isPermanentDncEvent('replied'), false);
  assert.equal(isPermanentDncEvent('bounced'), false);
  assert.equal(isPermanentDncEvent('out_of_office'), false);

  const alphaUnsubKey = permanentDncConfirmationKey('lead-alpha', 'unsubscribed');
  assert.equal(alphaUnsubKey, 'lead-alpha:unsubscribed');
  assert.equal(permanentDncConfirmationKey('lead-alpha', 'replied'), null);

  assert.equal(
    canSubmitContactEvent({
      leadId: 'lead-alpha',
      eventKind: 'replied',
      confirmedDncKey: null,
      submitting: false,
    }),
    true,
  );
  assert.equal(
    canSubmitContactEvent({
      leadId: 'lead-alpha',
      eventKind: 'unsubscribed',
      confirmedDncKey: null,
      submitting: false,
    }),
    false,
  );
  assert.equal(
    canSubmitContactEvent({
      leadId: 'lead-alpha',
      eventKind: 'unsubscribed',
      confirmedDncKey: alphaUnsubKey,
      submitting: false,
    }),
    true,
  );

  // Switching lead from alpha -> bravo invalidates alpha's confirmation immediately
  assert.equal(
    isPermanentDncConfirmed({
      leadId: 'lead-bravo',
      eventKind: 'unsubscribed',
      confirmedDncKey: alphaUnsubKey,
    }),
    false,
  );
  assert.equal(
    canSubmitContactEvent({
      leadId: 'lead-bravo',
      eventKind: 'unsubscribed',
      confirmedDncKey: alphaUnsubKey,
      submitting: false,
    }),
    false,
  );

  // Switching eventKind from unsubscribed -> refused on same lead also invalidates confirmation
  assert.equal(
    canSubmitContactEvent({
      leadId: 'lead-alpha',
      eventKind: 'refused',
      confirmedDncKey: alphaUnsubKey,
      submitting: false,
    }),
    false,
  );
});

test('PAUL-9 Tab 5: outreach analytics reply rate, funnel breakdown, auto_sent log label, and sync feedback', () => {
  assert.equal(formatReplyRate(0, 0), '—');
  assert.equal(formatReplyRate(0.5, 4), '50%');
  assert.equal(formatReplyRate(1 / 3, 3), '33.3%');

  assert.deepEqual(
    computeAnalyticsBreakdown({sentCount: 0, repliedCount: 0, bouncedCount: 0, unbouncedCount: 0}),
    {repliedPct: 0, bouncedPct: 0, pendingPct: 0},
  );
  assert.deepEqual(
    computeAnalyticsBreakdown({sentCount: 4, repliedCount: 1, bouncedCount: 1, unbouncedCount: 3}),
    {repliedPct: 25, bouncedPct: 25, pendingPct: 50},
  );

  assert.deepEqual(contactLogKindMeta('auto_sent'), {label: '邮件已发送', tone: 'info'});
  assert.match(
    formatSyncRepliesFeedback({
      syncedCount: 2,
      repliedCount: 1,
      bouncedCount: 1,
      skippedCount: 3,
      logs: [],
    }),
    /新增 2 条事件.*回信 1 条.*退信 1 条.*忽略 3 条/,
  );
  assert.match(
    formatSyncRepliesFeedback({
      syncedCount: 0,
      repliedCount: 0,
      bouncedCount: 0,
      skippedCount: 0,
      logs: [],
    }),
    /暂未发现新的回信或退信事件/,
  );
});

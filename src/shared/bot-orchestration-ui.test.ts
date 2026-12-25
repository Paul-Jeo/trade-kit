import assert from 'node:assert/strict';
import {afterEach, describe, it} from 'node:test';
import type {BotDecisionRecord, BotDiffPreview, BotOrchestrationPlan, BotProfile} from '../bot-types.ts';
import {
  BOTS_INVALIDATE_EVENT,
  BOTS_SESSION_RESET_EVENTS,
  BotsRequestError,
  type BotsWindowLike,
} from './bots-client.ts';
import {
  canRetryPlanStep,
  extractPlanIdFromDecision,
  formatDiffActionBadge,
  formatPlanPermissionError,
  isBotInternalSurfaceAllowed,
  preserveSucceededStepsOnTransientFailure,
  resolveDecisionByRoute,
  upsertOrchestrationPlan,
} from './bot-orchestration-state.ts';
import {
  createPendingDecisionsController,
  mountPendingDecisionsController,
  type PendingDecisionsSnapshot,
} from './bot-pending-decisions.ts';
import {
  buildPlanStepRePreviewRequest,
  buildQuickActionChangesPayload,
  classifyQuickActionError,
  evaluateDiffPreview,
  isDiffPreviewExpired,
  pickQuickActionEligibleBots,
} from './bot-quick-action-state.ts';
import {setClientModeFlag} from './presentation-state.ts';

function makePlan(overrides: Partial<BotOrchestrationPlan> = {}): BotOrchestrationPlan {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    managerBotId: '22222222-2222-4222-8222-222222222222',
    chatId: '33333333-3333-4333-8333-333333333333',
    contextScopeKey: null,
    goal: '核查客户资料并生成更新预览',
    budgetLimit: 4,
    maxDepth: 1,
    status: 'awaiting_approval',
    decisionId: '44444444-4444-4444-8444-444444444444',
    approvedBy: null,
    approvedAt: null,
    createdAt: '2026-12-25T00:00:00Z',
    updatedAt: '2026-12-25T00:00:00Z',
    steps: [
      {
        stepIndex: 0,
        input: {
          specialistBotId: '55555555-5555-4555-8555-555555555555',
          targetModule: 'crm',
          objectId: 'cust-1',
          actionKind: 'inspect',
        },
        output: {missingFields: ['cycle']},
        status: 'succeeded',
        errorMessage: null,
        attemptCount: 1,
        retryable: false,
        startedAt: '2026-12-25T00:01:00Z',
        finishedAt: '2026-12-25T00:01:02Z',
      },
      {
        stepIndex: 1,
        input: {
          specialistBotId: '55555555-5555-4555-8555-555555555555',
          targetModule: 'orders',
          objectId: 'order-1',
          actionKind: 'preview',
          changes: {condition: 'CIF Manila'},
        },
        output: null,
        status: 'failed',
        errorMessage: '临时服务繁忙，请重试',
        attemptCount: 1,
        retryable: true,
        startedAt: '2026-12-25T00:01:03Z',
        finishedAt: '2026-12-25T00:01:05Z',
      },
    ],
    ...overrides,
  };
}

function makeFakeWindow(): BotsWindowLike & {fire(type: string): void} {
  const map = new Map<string, Set<(event: Event) => void>>();
  return {
    addEventListener(type, listener) {
      let set = map.get(type);
      if (!set) {
        set = new Set();
        map.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      map.get(type)?.delete(listener);
    },
    dispatchEvent(event) {
      for (const fn of [...(map.get(event.type) ?? [])]) fn(event);
      return true;
    },
    fire(type) {
      const evt = {type} as Event;
      for (const fn of [...(map.get(type) ?? [])]) fn(evt);
    },
  };
}

afterEach(() => {
  setClientModeFlag(false);
});

describe('M3 orchestration decision routing & partial retry state', () => {
  it('routes decisions containing payload.planId strictly to resolveBotPlan and never resolveBotDecision', async () => {
    const planCalls: Array<{planId: string; action: string; version: number; opId: string}> = [];
    const decisionCalls: string[] = [];
    const approvedPlan = makePlan({status: 'approved', approvedBy: 'user-1', approvedAt: '2026-12-25T00:05:00Z'});

    const decision: BotDecisionRecord = {
      id: 'dec-plan-1',
      botId: '22222222-2222-4222-8222-222222222222',
      kind: 'decision_propose',
      state: 'pending',
      version: 1,
      reason: '总管多步编排',
      payload: {planId: approvedPlan.id, topic: '总管多步编排', stepCount: 2, budgetLimit: 4},
      sourceVersions: {},
      createdAt: '2026-12-25T00:00:00Z',
      expiresAt: '2026-12-26T00:00:00Z',
      decidedAt: null,
      receiptRef: null,
    };

    assert.equal(extractPlanIdFromDecision(decision), approvedPlan.id);

    const res = await resolveDecisionByRoute(
      {decisionId: decision.id, version: decision.version, payload: decision.payload},
      'approve',
      'op:plan-approve-1',
      {
        resolvePlan: async (planId, req) => {
          planCalls.push({planId, action: req.action, version: req.expectedVersion, opId: req.opId});
          return approvedPlan;
        },
        resolveDecision: async id => {
          decisionCalls.push(id);
          throw new Error('must not call resolveBotDecision for plan decision');
        },
      },
    );

    assert.equal(res.route, 'plan');
    assert.equal(res.plan.status, 'approved');
    assert.deepEqual(planCalls, [
      {planId: approvedPlan.id, action: 'approve', version: 1, opId: 'op:plan-approve-1'},
    ]);
    assert.deepEqual(decisionCalls, []);
  });

  it('routes non-plan decisions to resolveBotDecision without calling resolveBotPlan', async () => {
    const planCalls: string[] = [];
    const decisionCalls: string[] = [];
    const regularDecision: BotDecisionRecord = {
      id: 'dec-crm-1',
      botId: '22222222-2222-4222-8222-222222222222',
      kind: 'crm_propose',
      state: 'pending',
      version: 2,
      reason: '补充客户画像',
      payload: {changes: []},
      sourceVersions: {},
      createdAt: '2026-12-25T00:00:00Z',
      expiresAt: '2026-12-26T00:00:00Z',
      decidedAt: null,
      receiptRef: null,
    };

    const res = await resolveDecisionByRoute(
      {decisionId: regularDecision.id, version: regularDecision.version, payload: regularDecision.payload},
      'reject',
      'op:dec-reject-1',
      {
        resolvePlan: async id => {
          planCalls.push(id);
          throw new Error('must not call resolveBotPlan for non-plan decision');
        },
        resolveDecision: async id => {
          decisionCalls.push(id);
          return {decision: {...regularDecision, state: 'rejected'}, receiptRef: null};
        },
      },
    );

    assert.equal(res.route, 'decision');
    assert.deepEqual(decisionCalls, ['dec-crm-1']);
    assert.deepEqual(planCalls, []);
  });

  it('allows single-step retry only on partial_failed retryable step and preserves succeeded step outputs', () => {
    const partial = makePlan({status: 'partial_failed'});
    assert.equal(canRetryPlanStep(partial, partial.steps[0]), false);
    assert.equal(canRetryPlanStep(partial, partial.steps[1]), true);

    const exhausted = makePlan({
      status: 'partial_failed',
      budgetLimit: 2,
    });
    assert.equal(canRetryPlanStep(exhausted, exhausted.steps[1]), false);

    const afterTransient = preserveSucceededStepsOnTransientFailure(partial, 1, '网络波动，请重试');
    assert.equal(afterTransient.status, 'partial_failed');
    assert.deepEqual(afterTransient.steps[0].output, {missingFields: ['cycle']});
    assert.equal(afterTransient.steps[0].status, 'succeeded');
    assert.equal(afterTransient.steps[1].errorMessage, '网络波动，请重试');

    const updatedList = upsertOrchestrationPlan([partial], {...partial, status: 'completed'});
    assert.equal(updatedList.length, 1);
    assert.equal(updatedList[0].status, 'completed');

    const permMsg = formatPlanPermissionError(new BotsRequestError(403, 'forbidden', {code: 'SOURCE_DENIED'}));
    assert.match(permMsg, /权限|重新提交/);
  });
});

describe('M3 quick-action diff evaluation & error handling', () => {
  it('disables confirmation on empty diff, expired preview, or manual-protected conflict and enables on clean diff', () => {
    const nowMs = Date.parse('2026-12-25T00:30:00Z');
    const futureIso = '2026-12-25T01:00:00Z';
    const pastIso = '2026-12-25T00:00:00Z';

    const emptyPreview: BotDiffPreview = {
      previewId: 'prev-empty',
      expiresAt: futureIso,
      targetModule: 'crm',
      objectId: 'cust-1',
      diff: [],
    };
    const emptyEval = evaluateDiffPreview(emptyPreview, nowMs);
    assert.equal(emptyEval.canConfirm, false);
    assert.equal(emptyEval.hasEmptyDiff, true);
    assert.equal(emptyEval.isExpired, false);

    const conflictPreview: BotDiffPreview = {
      previewId: 'prev-conflict',
      expiresAt: futureIso,
      targetModule: 'crm',
      objectId: 'cust-1',
      diff: [
        {field: 'needs', before: '已有人工填写需求', after: 'Bot 新需求', action: 'conflict', protectedByManual: true},
        {field: 'cycle', before: null, after: '月度补货', action: 'add', protectedByManual: false},
      ],
    };
    const conflictEval = evaluateDiffPreview(conflictPreview, nowMs);
    assert.equal(conflictEval.canConfirm, false);
    assert.equal(conflictEval.hasProtectedConflict, true);
    assert.equal(conflictEval.protectedCount, 1);
    assert.equal(formatDiffActionBadge(conflictPreview.diff[0]).label, '人工保护（冲突）');

    const expiredPreview: BotDiffPreview = {
      previewId: 'prev-expired',
      expiresAt: pastIso,
      targetModule: 'orders',
      objectId: 'ord-1',
      diff: [
        {field: 'condition', before: null, after: 'CIF Manila', action: 'add', protectedByManual: false},
      ],
    };
    assert.equal(isDiffPreviewExpired(expiredPreview, nowMs), true);
    const expiredEval = evaluateDiffPreview(expiredPreview, nowMs);
    assert.equal(expiredEval.isExpired, true);
    assert.equal(expiredEval.canConfirm, false);
    assert.match(expiredEval.disabledReason, /重新生成预览/);

    const cleanPreview: BotDiffPreview = {
      previewId: 'prev-clean',
      expiresAt: futureIso,
      targetModule: 'orders',
      objectId: 'ord-1',
      diff: [
        {field: 'condition', before: null, after: 'CIF Manila', action: 'add', protectedByManual: false},
        {field: 'terms', before: '', after: '30% TT', action: 'fill_empty', protectedByManual: false},
      ],
    };
    assert.equal(isDiffPreviewExpired(cleanPreview, nowMs), false);
    const cleanEval = evaluateDiffPreview(cleanPreview, nowMs);
    assert.equal(cleanEval.canConfirm, true);
    assert.equal(cleanEval.isExpired, false);
    assert.equal(cleanEval.writableCount, 2);
  });

  it('builds complete rePreviewRequest from plan step for 409/expired recovery across modules', () => {
    const plan = makePlan();
    const orderStep = plan.steps[1];
    const orderReq = buildPlanStepRePreviewRequest(plan, orderStep);
    assert.deepEqual(orderReq, {
      managerBotId: plan.managerBotId,
      specialistBotId: orderStep.input.specialistBotId,
      targetModule: 'orders',
      objectId: 'order-1',
      changes: {condition: 'CIF Manila'},
    });

    const kbReq = buildPlanStepRePreviewRequest(plan, {
      input: {
        specialistBotId: '55555555-5555-4555-8555-555555555555',
        targetModule: 'kb',
        objectId: 'entry-1',
        companyId: 'co-1',
        actionKind: 'preview',
        changes: {topic: ' 报价红线 ', searchAliases: 'MOQ'},
      },
      output: {
        previewId: 'prev-kb-expired',
        expiresAt: '2026-12-20T00:00:00Z',
        targetModule: 'kb',
        objectId: 'entry-1',
        companyId: 'co-1',
        diff: [{field: 'topic', before: '旧主题', after: '报价红线', action: 'update', protectedByManual: false}],
      },
    });
    assert.deepEqual(kbReq, {
      managerBotId: plan.managerBotId,
      specialistBotId: '55555555-5555-4555-8555-555555555555',
      targetModule: 'kb',
      objectId: 'entry-1',
      companyId: 'co-1',
      changes: {topic: '报价红线', searchAliases: 'MOQ'},
    });

    // Fallback to diff entries when step.input.changes is omitted
    const fallbackReq = buildPlanStepRePreviewRequest(plan, {
      input: {
        specialistBotId: '55555555-5555-4555-8555-555555555555',
        targetModule: 'crm',
        objectId: 'cust-1',
        actionKind: 'preview',
      },
      output: {
        previewId: 'prev-crm-1',
        expiresAt: '2026-12-20T00:00:00Z',
        targetModule: 'crm',
        objectId: 'cust-1',
        diff: [{field: 'cycle', before: null, after: '季度采购', action: 'add', protectedByManual: false}],
      },
    });
    assert.deepEqual(fallbackReq, {
      managerBotId: plan.managerBotId,
      specialistBotId: '55555555-5555-4555-8555-555555555555',
      targetModule: 'crm',
      objectId: 'cust-1',
      changes: {cycle: '季度采购'},
    });

    // Simulate 409 on plan diff apply -> re-preview with built request -> fresh preview re-enables confirm
    const conflict = classifyQuickActionError(new BotsRequestError(409, 'preview expired'));
    assert.equal(conflict.needsRePreview, true);
    assert.ok(orderReq !== null);
    const freshNow = Date.parse('2026-12-25T06:00:00Z');
    const refreshedPreview: BotDiffPreview = {
      previewId: 'prev-order-refreshed',
      expiresAt: '2026-12-25T07:00:00Z',
      targetModule: orderReq.targetModule,
      objectId: orderReq.objectId,
      diff: [{field: 'condition', before: null, after: orderReq.changes.condition, action: 'add', protectedByManual: false}],
    };
    const refreshedEval = evaluateDiffPreview(refreshedPreview, freshNow);
    assert.equal(refreshedEval.isExpired, false);
    assert.equal(refreshedEval.canConfirm, true);
  });

  it('classifies 409 version conflict as needing re-preview and filters eligible bots and allowed fields', () => {
    const conflict = classifyQuickActionError(new BotsRequestError(409, 'conflict'));
    assert.equal(conflict.kind, 'conflict');
    assert.equal(conflict.needsRePreview, true);
    assert.match(conflict.message, /重新生成预览/);

    const forbidden = classifyQuickActionError(new BotsRequestError(403, '当前角色不可写入知识库'));
    assert.equal(forbidden.kind, 'forbidden');
    assert.equal(forbidden.needsRePreview, false);

    const payload = buildQuickActionChangesPayload('orders', {
      condition: '  FOB Ningbo ',
      terms: '   ',
      ignoredField: 'hack',
    });
    assert.deepEqual(payload, {condition: 'FOB Ningbo'});

    const bots: BotProfile[] = [
      {
        id: 'b1', name: '总管', description: '', avatar: 'robot', presetKind: 'crm',
        agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: false,
        soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: true},
        coreGrants: {
          schemaVersion: 2, enabled: true, writeMode: 'direct',
          modules: {overview: true, crm: true, orders: true, products: false, glossary: false, companies: false, templates: false, kb: false, chat: true, settings: false},
          allowAllAccounts: true, accountIds: [], allowAllCompanies: true, companyIds: [], allowAllCustomers: true, allowProposals: true,
        },
        createdAt: '', updatedAt: '',
      },
      {
        id: 'b2', name: '暂停Bot', description: '', avatar: 'robot', presetKind: 'custom',
        agent: 'codex', model: 'gpt-5.4', reasoningEffort: 'medium', paused: true,
        soul: '', memory: '', enabledMcpIds: [], capabilities: {crmSync: true, orderPrefill: false},
        coreGrants: {
          schemaVersion: 2, enabled: true, writeMode: 'direct',
          modules: {overview: true, crm: true, orders: true, products: false, glossary: false, companies: false, templates: false, kb: true, chat: true, settings: false},
          allowAllAccounts: true, accountIds: [], allowAllCompanies: true, companyIds: [], allowAllCustomers: true, allowProposals: true,
        },
        createdAt: '', updatedAt: '',
      },
    ];
    assert.deepEqual(pickQuickActionEligibleBots(bots, 'orders').map(b => b.id), ['b1']);
    assert.deepEqual(pickQuickActionEligibleBots(bots, 'kb').map(b => b.id), []);
  });
});

describe('M3 pending decisions controller synchronization & presentation isolation', () => {
  it('refreshes on BOTS_INVALIDATE_EVENT and resets on session reset', async () => {
    const win = makeFakeWindow();
    let count = 2;
    let calls = 0;

    const controller = createPendingDecisionsController({
      module: 'crm',
      objectId: 'cust-1',
      enabled: true,
      getWindow: () => win,
      fetchPending: async (mod, objId) => {
        calls += 1;
        assert.equal(mod, 'crm');
        assert.equal(objId, 'cust-1');
        return {count, decisions: []};
      },
    });

    await controller.refresh();
    assert.equal(calls, 1);
    assert.equal(controller.getSnapshot().count, 2);

    count = 0;
    win.fire(BOTS_INVALIDATE_EVENT);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(calls, 2);
    assert.equal(controller.getSnapshot().count, 0);

    win.fire(BOTS_SESSION_RESET_EVENTS[0]);
    assert.equal(controller.getSnapshot().loaded, false);
    assert.equal(controller.getSnapshot().count, 0);

    controller.dispose();
  });

  it('completely hides and fires zero requests in presentation mode, openAccess, or /share/ routes', async () => {
    const win = makeFakeWindow();
    let calls = 0;
    const fetchPending = async () => {
      calls += 1;
      return {count: 3, decisions: []};
    };

    assert.equal(isBotInternalSurfaceAllowed({clientMode: true}), false);
    assert.equal(isBotInternalSurfaceAllowed({openAccess: true}), false);
    assert.equal(isBotInternalSurfaceAllowed({pathname: '/share/abc123'}), false);

    setClientModeFlag(true);
    assert.equal(isBotInternalSurfaceAllowed({}), false);

    const controller = createPendingDecisionsController({
      module: 'orders',
      enabled: true,
      clientMode: true,
      getWindow: () => win,
      fetchPending,
    });

    await controller.refresh();
    win.fire(BOTS_INVALIDATE_EVENT);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(calls, 0);
    assert.equal(controller.getSnapshot().count, 0);

    // Switching from allowed to clientMode clears existing state immediately
    setClientModeFlag(false);
    controller.updateTarget({module: 'orders', enabled: true, clientMode: false});
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(calls, 1);
    assert.equal(controller.getSnapshot().count, 3);

    controller.updateTarget({module: 'orders', enabled: true, clientMode: true});
    assert.equal(controller.getSnapshot().count, 0);
    assert.deepEqual(controller.getSnapshot().decisions, []);

    controller.dispose();
  });

  it('survives React.StrictMode double mount/unmount and still fetches and reacts to BOTS_INVALIDATE_EVENT', async () => {
    const win = makeFakeWindow();
    const signals: Array<AbortSignal | undefined> = [];
    let count = 2;
    let calls = 0;
    const snapshots: PendingDecisionsSnapshot[] = [];

    const fetchPending = async (_mod: string, _objId?: string, signal?: AbortSignal) => {
      calls += 1;
      signals.push(signal);
      await new Promise(resolve => setTimeout(resolve, 5));
      return {count, decisions: []};
    };

    const opts = {
      module: 'crm' as const,
      objectId: 'cust-strict',
      enabled: true,
      clientMode: false,
      openAccess: false,
      pathname: '/customers',
      getWindow: () => win,
      fetchPending,
    };

    // StrictMode cycle 1: mount -> immediate unmount
    const firstMount = mountPendingDecisionsController(opts, snap => {
      snapshots.push(snap);
    });
    assert.equal(calls, 1);
    firstMount.cleanup();
    assert.equal(signals[0]?.aborted, true, 'first mount in-flight request must be aborted on cleanup');

    // StrictMode cycle 2: remount with fresh controller
    const secondMount = mountPendingDecisionsController(opts, snap => {
      snapshots.push(snap);
    });
    assert.equal(calls, 2);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(snapshots.at(-1)?.loaded, true);
    assert.equal(snapshots.at(-1)?.count, 2);

    // Firing BOTS_INVALIDATE_EVENT must trigger exactly one refresh (only active mount listens)
    count = 1;
    win.fire(BOTS_INVALIDATE_EVENT);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(calls, 3);
    assert.equal(snapshots.at(-1)?.count, 1);

    // Final unmount cleans up listeners so further invalidations fire zero requests
    secondMount.cleanup();
    win.fire(BOTS_INVALIDATE_EVENT);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(calls, 3);
  });
});

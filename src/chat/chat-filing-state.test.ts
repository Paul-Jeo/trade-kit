import assert from 'node:assert/strict';
import test from 'node:test';
import type {ChatThread} from '../chat-types.ts';
import type {CrmFilingItemResult} from '../crm-domain.ts';
import {
  clearThreadFilingConflict,
  countExtractedFilingItems,
  deriveChatFilingViewModel,
  finishThreadFilingError,
  finishThreadFilingSuccess,
  getThreadFilingRuntime,
  shouldApplyThreadFilingOutcome,
  startThreadFiling,
  type ThreadFilingStore,
} from './chat-filing-state.ts';

function makeThread(overrides: Partial<ChatThread> = {}): ChatThread {
  return {
    id: '00000000-0000-4000-8000-000000000101',
    waAccountId: '00000000-0000-4000-8000-000000000001',
    memberId: '00000000-0000-4000-8000-000000000010',
    memberName: '张三',
    peerJid: '84901111111@s.whatsapp.net',
    peerPhone: '+84 901 111 111',
    peerName: 'Alpha Solar',
    isGroup: false,
    customerId: null,
    customer: null,
    customerCandidates: [],
    detectedLang: 'en',
    lastMessageAt: '2026-12-25T01:00:00Z',
    lastDirection: 'in',
    lastPreview: 'Need quote for 500pcs',
    needsReply: true,
    messageCount: 3,
    ...overrides,
  };
}

test('聊天页建档状态机：状态 1 未建档提供一键建档与关联已有客户', () => {
  const thread = makeThread({customerId: null});
  const vm = deriveChatFilingViewModel({thread, clientMode: false});
  assert.equal(vm.visible, true);
  assert.equal(vm.state, 'unfiled');
  assert.equal(vm.label, '未建档');
  assert.equal(vm.actions.canOneClickFile, true);
  assert.equal(vm.actions.canLinkExisting, true);
  assert.equal(vm.actions.canResolveConflict, false);
  assert.equal(vm.actions.canReanalyze, false);
});

test('聊天页建档状态机：状态 2 自动处理中切换会话不串台、不丢状态', () => {
  const threadA = makeThread({id: '00000000-0000-4000-8000-000000000101', customerId: null});
  const threadB = makeThread({id: '00000000-0000-4000-8000-000000000102', customerId: 'cust-b'});

  let store: ThreadFilingStore = {};
  const startedA = startThreadFiling(store, threadA.id);
  store = startedA.store;

  // Thread A shows processing
  const vmA = deriveChatFilingViewModel({
    thread: threadA,
    clientMode: false,
    runtime: getThreadFilingRuntime(store, threadA.id),
  });
  assert.equal(vmA.state, 'processing');
  assert.equal(vmA.label, '自动处理中');
  assert.equal(vmA.actions.canOneClickFile, false);

  // Switch to Thread B: Thread B MUST stay in 'filed', never leak Thread A's processing state!
  const vmB = deriveChatFilingViewModel({
    thread: threadB,
    clientMode: false,
    runtime: getThreadFilingRuntime(store, threadB.id),
    extractedCount: 2,
  });
  assert.equal(vmB.state, 'filed');
  assert.equal(vmB.label, '已建档 · 2 项');

  // Passing Thread A's runtime accidentally while rendering Thread B also MUST NOT leak!
  const vmBWithMismatchedRuntime = deriveChatFilingViewModel({
    thread: threadB,
    clientMode: false,
    runtime: getThreadFilingRuntime(store, threadA.id),
  });
  assert.equal(vmBWithMismatchedRuntime.state, 'filed');

  // Thread A finishes while user is still viewing Thread B -> store retains Thread A's result cleanly
  assert.equal(
    shouldApplyThreadFilingOutcome({
      mounted: true,
      threadId: threadA.id,
      requestSeq: startedA.requestSeq,
      store,
    }),
    true,
  );
  const createdResult: CrmFilingItemResult = {
    threadId: threadA.id,
    accountId: threadA.waAccountId,
    platform: 'whatsapp',
    customerId: 'cust-a',
    customerName: 'Alpha Solar',
    status: 'created',
    statusLabel: '新建',
    updatedFields: ['owner'],
    addedTagIds: [],
    protectedFields: [],
    conflictCandidates: [],
    evidenceRefs: [
      {
        kind: 'message',
        platform: 'whatsapp',
        accountId: threadA.waAccountId,
        threadId: threadA.id,
        messageId: '00000000-0000-4000-8000-000000000999',
      },
    ],
    evidenceExcerpts: [{quote: 'Need quote for 500pcs', location: '客户发来'}],
    deduplicated: false,
  };
  store = finishThreadFilingSuccess(store, {
    threadId: threadA.id,
    requestSeq: startedA.requestSeq,
    result: createdResult,
  });

  // Switching back to Thread A reflects the completed state with preserved evidence
  const vmAAfter = deriveChatFilingViewModel({
    thread: {...threadA, customerId: 'cust-a'},
    clientMode: false,
    runtime: getThreadFilingRuntime(store, threadA.id),
    extractedCount: countExtractedFilingItems({lastResult: createdResult}),
  });
  assert.equal(vmAAfter.state, 'filed');
  assert.equal(vmAAfter.extractedCount, 1);
  assert.equal(vmAAfter.evidenceExcerpts.length, 1);
});

test('聊天页建档状态机：状态 3 已建档展示提取项数、查看依据、重新分析、修改', () => {
  const thread = makeThread({customerId: 'cust-1'});
  const vm = deriveChatFilingViewModel({
    thread,
    clientMode: false,
    extractedCount: 4,
  });
  assert.equal(vm.visible, true);
  assert.equal(vm.state, 'filed');
  assert.equal(vm.label, '已建档 · 4 项');
  assert.equal(vm.actions.canViewEvidence, true);
  assert.equal(vm.actions.canReanalyze, true);
  assert.equal(vm.actions.canEdit, true);
  assert.equal(vm.actions.canOneClickFile, false);
});

test('聊天页建档状态机：状态 4 存在身份冲突提示冲突并提供核对并关联', () => {
  const thread = makeThread({
    customerId: null,
    customerCandidates: [
      {id: 'c1', name: 'SunPower A', phone: '+84 901111111', contact: 'A'},
      {id: 'c2', name: 'SunPower B', phone: '+84 901111111', contact: 'B'},
    ],
  });
  const vmFromCandidates = deriveChatFilingViewModel({thread, clientMode: false});
  assert.equal(vmFromCandidates.state, 'conflict');
  assert.equal(vmFromCandidates.conflictCount, 2);
  assert.equal(vmFromCandidates.label, '存在身份冲突（2 位）');
  assert.equal(vmFromCandidates.actions.canResolveConflict, true);
  assert.equal(vmFromCandidates.actions.canOneClickFile, false);

  // Also works from server needs_review filing result & clears after manual link
  let store: ThreadFilingStore = {};
  const started = startThreadFiling(store, thread.id);
  store = finishThreadFilingSuccess(started.store, {
    threadId: thread.id,
    requestSeq: started.requestSeq,
    result: {
      threadId: thread.id,
      accountId: thread.waAccountId,
      platform: 'whatsapp',
      customerId: null,
      customerName: null,
      status: 'needs_review',
      statusLabel: '需核对',
      updatedFields: [],
      addedTagIds: [],
      protectedFields: [],
      conflictCandidates: [
        {id: 'c1', name: 'SunPower A', phone: '+84 901111111', contact: 'A', matchReason: 'phone'},
        {id: 'c2', name: 'SunPower B', phone: '+84 901111111', contact: 'B', matchReason: 'name'},
      ],
      evidenceRefs: [],
      evidenceExcerpts: [],
      deduplicated: false,
    },
  });
  const vmFromResult = deriveChatFilingViewModel({
    thread: makeThread({id: thread.id, customerId: null}),
    clientMode: false,
    runtime: getThreadFilingRuntime(store, thread.id),
  });
  assert.equal(vmFromResult.state, 'conflict');
  assert.equal(vmFromResult.conflictCandidates.length, 2);

  store = clearThreadFilingConflict(store, thread.id);
  assert.equal(getThreadFilingRuntime(store, thread.id).lastResult, null);
});

test('对外展示模式、只读分享与群聊彻底隐藏内部建档状态带与动作', () => {
  const unfiled = makeThread({customerId: null});
  const filed = makeThread({customerId: 'cust-1'});
  const group = makeThread({isGroup: true, customerId: null});

  for (const thread of [unfiled, filed]) {
    const clientVm = deriveChatFilingViewModel({thread, clientMode: true});
    assert.equal(clientVm.visible, false);
    assert.equal(Object.values(clientVm.actions).some(Boolean), false);

    const shareVm = deriveChatFilingViewModel({thread, clientMode: false, readOnlyShare: true});
    assert.equal(shareVm.visible, false);
    assert.equal(Object.values(shareVm.actions).some(Boolean), false);
  }

  const groupVm = deriveChatFilingViewModel({thread: group, clientMode: false});
  assert.equal(groupVm.visible, false);

  // Error path preserves readable message without breaking unfiled retry
  let store: ThreadFilingStore = {};
  const started = startThreadFiling(store, unfiled.id);
  store = finishThreadFilingError(started.store, {
    threadId: unfiled.id,
    requestSeq: started.requestSeq,
    error: '单聊建档失败，请稍后重试。',
  });
  const errVm = deriveChatFilingViewModel({
    thread: unfiled,
    clientMode: false,
    runtime: getThreadFilingRuntime(store, unfiled.id),
  });
  assert.equal(errVm.state, 'unfiled');
  assert.equal(errVm.errorMessage, '单聊建档失败，请稍后重试。');
  assert.equal(errVm.actions.canOneClickFile, true);
});

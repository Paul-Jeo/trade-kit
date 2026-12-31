import assert from 'node:assert/strict';
import test from 'node:test';
import type {
  ChatCustomerContextResponse,
  ChatSuggestionRecord,
  ChatThread,
} from '../chat-types.ts';
import {
  ChatApiError,
  adoptChatSuggestion,
  clearChatSessionState,
  commitSuggestionWrite,
  fetchThreadCustomerContext,
  generateChatSuggestions,
  getSuggestionWriteRecords,
  getSuggestionWriteVersion,
  getThreadWriteRecords,
  getThreadWriteVersion,
  isAbortError,
  linkThreadCustomer,
  quickCreateThreadCustomer,
  subscribeChatWrites,
  syncChatSessionScope,
  type ChatWriteEvent,
} from './chat-client.ts';
import {
  MAX_QUICK_CUSTOMER_NOTE_LENGTH,
  MAX_RECENT_SUGGESTIONS,
  QUICK_CUSTOMER_LANGUAGE_OPTIONS,
  applyAdoptedSuggestion,
  canSubmitQuickCustomer,
  canTakeoverBlockedSuggestion,
  cancelSuggestionGeneration,
  cancelSuggestionGenerationForVersion,
  citationTierPresentation,
  clearQuickCustomerDraft,
  closeQuickCustomerForm,
  dismissSuggestionSnapshot,
  finishQuickCustomerSubmitError,
  finishSuggestionGenerationError,
  finishSuggestionGenerationSuccess,
  formatBlockedLastSentAt,
  formatOrderDate,
  getQuickCustomerDraft,
  getSuggestionDraft,
  isDuplicateCustomerNameConflict,
  isSuggestionBlocked,
  normalizeRecommendedAssets,
  normalizeSuggestionTextList,
  openQuickCustomerForm,
  orderStagePresentation,
  orderTargetPath,
  reconcileContextWithThreadLink,
  reconcileCustomerContextSnapshot,
  resolveLinkedCustomerForThread,
  resolveOptionForeignText,
  resolveSuggestionBlocked,
  resolveSuggestionLines,
  resolveTakeoverGenerateOptions,
  restoreSuggestionSnapshot,
  shouldApplyContactCopyOutcome,
  shouldApplyCustomerContextResponse,
  shouldApplySuggestResponse,
  shouldApplySuggestionActionOutcome,
  startQuickCustomerSubmit,
  startSuggestionGeneration,
  suggestionGeneratingLabel,
  updateQuickCustomerFields,
  updateSuggestionIntent,
  updateSuggestionRevisionQuote,
  upsertRecentSuggestion,
  type ContactCopyToken,
  type QuickCustomerDraftStore,
  type QuickCustomerFieldPatch,
  type RevisionQuoteTarget,
  type SuggestionActionToken,
  type SuggestionDraftStore,
} from './chat-right-panel-state.ts';

function makeThread(overrides: Partial<ChatThread> = {}): ChatThread {
  return {
    id: '00000000-0000-4000-8000-000000000011',
    waAccountId: '00000000-0000-4000-8000-000000000001',
    memberId: '00000000-0000-4000-8000-000000000010',
    memberName: '张三',
    peerJid: '84900000001@s.whatsapp.net',
    peerPhone: '+84 900000001',
    peerName: 'Minh Co',
    isGroup: false,
    customerId: null,
    customer: null,
    customerCandidates: [],
    detectedLang: 'vi',
    lastMessageAt: '2026-12-17T01:00:00Z',
    lastDirection: 'in',
    lastPreview: 'Xin báo giá',
    needsReply: true,
    messageCount: 4,
    ...overrides,
  };
}

function makeSuggestion(overrides: Partial<ChatSuggestionRecord> = {}): ChatSuggestionRecord {
  return {
    id: '00000000-0000-4000-8000-000000000101',
    threadId: '00000000-0000-4000-8000-000000000011',
    triggerMessageId: '00000000-0000-4000-8000-000000000201',
    userIntent: '说交期 12 天，问要多少数量',
    targetLang: 'vi',
    suggestions: [
      {
        strategy: '稳健报盘',
        foreignText: 'Thời gian giao hàng dự kiến khoảng 12 ngày. Anh/chị cần số lượng bao nhiêu ạ?',
        chineseMeaning: '预计交期约 12 天，请问您需要多少数量？',
      },
      {
        strategy: '推进锁单',
        foreignText: 'Chúng tôi có thể giao trong 12 ngày. Xin vui lòng xác nhận số lượng đặt hàng để tôi báo giá tốt nhất.',
        chineseMeaning: '我们可在 12 天内交货，请确认订购数量以便给您最优报价。',
      },
    ],
    adoptedIndex: null,
    provider: 'gemini',
    createdAt: '2026-12-17T02:00:00Z',
    ...overrides,
  };
}

function makeContext(
  overrides: Partial<ChatCustomerContextResponse> = {},
): ChatCustomerContextResponse {
  return {
    threadId: '00000000-0000-4000-8000-000000000011',
    linkedCustomer: null,
    candidates: [],
    recentSuggestions: [],
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

test('suggestion drafts stay isolated per threadId and survive errors and cancellation', () => {
  let store: SuggestionDraftStore = {};
  store = updateSuggestionIntent(store, 'thr-a', '说交期 12 天，问数量');

  const startedA = startSuggestionGeneration(store, 'thr-a');
  store = startedA.store;
  assert.equal(getSuggestionDraft(store, 'thr-a').generating, true);
  assert.equal(getSuggestionDraft(store, 'thr-a').intent, '');
  assert.equal(getSuggestionDraft(store, 'thr-a').pendingIntent, '说交期 12 天，问数量');

  // Switch to thread B and edit separate intent.
  store = updateSuggestionIntent(store, 'thr-b', '问下目的港');
  assert.equal(getSuggestionDraft(store, 'thr-b').intent, '问下目的港');

  // 429 rate-limit error on thread A auto-restores intent when bottom box is empty.
  store = finishSuggestionGenerationError(store, {
    threadId: 'thr-a',
    activeThreadId: 'thr-a',
    requestVersion: startedA.requestVersion,
    error: '生成建议次数过多，请一分钟后再试。',
    errorStatus: 429,
  });
  const draftA = getSuggestionDraft(store, 'thr-a');
  assert.equal(draftA.generating, false);
  assert.equal(draftA.intent, '说交期 12 天，问数量');
  assert.equal(draftA.failedIntent, '说交期 12 天，问数量');
  assert.equal(draftA.errorStatus, 429);

  // Retry then cancel: intent still preserved and late success for cancelled version is ignored.
  const retryA = startSuggestionGeneration(store, 'thr-a');
  store = retryA.store;
  store = cancelSuggestionGeneration(store, 'thr-a');
  assert.equal(getSuggestionDraft(store, 'thr-a').generating, false);
  assert.equal(getSuggestionDraft(store, 'thr-a').intent, '说交期 12 天，问数量');

  const lateRecord = makeSuggestion({id: 'sug-late', threadId: 'thr-a'});
  const afterLate = finishSuggestionGenerationSuccess(store, {
    threadId: 'thr-a',
    activeThreadId: 'thr-a',
    requestVersion: retryA.requestVersion,
    suggestion: lateRecord,
  });
  assert.equal(afterLate, store);
});

test('R1 BLOCKER 2 & 5: separates failed/cancelled snapshots from new bottom draft and isolates intentOverride', () => {
  let store: SuggestionDraftStore = {};
  store = updateSuggestionIntent(store, 'thr-a', 'FIRST_FAILED');
  const req1 = startSuggestionGeneration(store, 'thr-a');
  store = req1.store;
  assert.equal(getSuggestionDraft(store, 'thr-a').intent, '');
  assert.equal(getSuggestionDraft(store, 'thr-a').pendingIntent, 'FIRST_FAILED');

  // User starts typing a new unsent draft while req1 is in flight.
  store = updateSuggestionIntent(store, 'thr-a', 'SECOND_UNSENT');
  assert.equal(getSuggestionDraft(store, 'thr-a').intent, 'SECOND_UNSENT');
  assert.equal(getSuggestionDraft(store, 'thr-a').pendingIntent, 'FIRST_FAILED');

  // req1 fails: bottom draft SECOND_UNSENT stays intact AND FIRST_FAILED snapshot is preserved.
  store = finishSuggestionGenerationError(store, {
    threadId: 'thr-a',
    activeThreadId: 'thr-a',
    requestVersion: req1.requestVersion,
    error: '生成失败',
    errorStatus: 500,
  });
  let draft = getSuggestionDraft(store, 'thr-a');
  assert.equal(draft.intent, 'SECOND_UNSENT');
  assert.equal(draft.failedIntent, 'FIRST_FAILED');
  assert.equal(draft.error, '生成失败');

  // Continuing to edit SECOND_UNSENT must not wipe the separate failed snapshot.
  store = updateSuggestionIntent(store, 'thr-a', 'SECOND_UNSENT_2');
  draft = getSuggestionDraft(store, 'thr-a');
  assert.equal(draft.intent, 'SECOND_UNSENT_2');
  assert.equal(draft.failedIntent, 'FIRST_FAILED');
  assert.equal(draft.error, '生成失败');

  // Retrying with intentOverride strictly submits FIRST_FAILED and keeps SECOND_UNSENT_2 untouched.
  const retryReq = startSuggestionGeneration(store, 'thr-a', {
    intentOverride: draft.failedIntent ?? '',
  });
  store = retryReq.store;
  draft = getSuggestionDraft(store, 'thr-a');
  assert.equal(draft.pendingIntent, 'FIRST_FAILED');
  assert.equal(draft.intent, 'SECOND_UNSENT_2');

  // Cancelling while bottom draft exists preserves BOTH NEXT_DRAFT and cancelledIntent.
  store = cancelSuggestionGeneration(store, 'thr-a');
  draft = getSuggestionDraft(store, 'thr-a');
  assert.equal(draft.intent, 'SECOND_UNSENT_2');
  assert.equal(draft.cancelledIntent, 'FIRST_FAILED');

  // Restore action puts FIRST_FAILED back into bottom input and clears cancelledIntent.
  const restoredStore = restoreSuggestionSnapshot(store, 'thr-a');
  assert.equal(getSuggestionDraft(restoredStore, 'thr-a').intent, 'FIRST_FAILED');
  assert.equal(getSuggestionDraft(restoredStore, 'thr-a').cancelledIntent, null);

  // Dismiss action clears cancelledIntent while keeping bottom draft intact.
  const dismissedStore = dismissSuggestionSnapshot(store, 'thr-a');
  assert.equal(getSuggestionDraft(dismissedStore, 'thr-a').intent, 'SECOND_UNSENT_2');
  assert.equal(getSuggestionDraft(dismissedStore, 'thr-a').cancelledIntent, null);

  // BLOCKER 5: Deep-mode card re-draft carries card's own userIntent without clearing bottom draft.
  store = updateSuggestionIntent(dismissedStore, 'thr-a', 'UNSENT_DRAFT');
  const deepReq = startSuggestionGeneration(store, 'thr-a', {
    deepMode: true,
    intentOverride: 'OLDER_INTENT',
  });
  store = deepReq.store;
  draft = getSuggestionDraft(store, 'thr-a');
  assert.equal(draft.pendingIntent, 'OLDER_INTENT');
  assert.equal(draft.intent, 'UNSENT_DRAFT');
  assert.equal(draft.generatingKind, 'deep');
});

test('delayed suggest response is rejected on thread switch, refresh, customer link change, or abort', () => {
  assert.equal(
    shouldApplySuggestResponse({
      requestEpoch: 2,
      currentEpoch: 2,
      requestThreadId: 'thr-a',
      currentThreadId: 'thr-a',
      requestCustomerId: 'cust-1',
      currentCustomerId: 'cust-1',
      requestVersion: 3,
      currentVersion: 3,
      aborted: false,
    }),
    true,
  );
  // Switched thread
  assert.equal(
    shouldApplySuggestResponse({
      requestEpoch: 2,
      currentEpoch: 2,
      requestThreadId: 'thr-a',
      currentThreadId: 'thr-b',
      requestCustomerId: 'cust-1',
      currentCustomerId: 'cust-1',
      requestVersion: 3,
      currentVersion: 3,
      aborted: false,
    }),
    false,
  );
  // Linked/unlinked customer while suggest was in-flight
  assert.equal(
    shouldApplySuggestResponse({
      requestEpoch: 2,
      currentEpoch: 2,
      requestThreadId: 'thr-a',
      currentThreadId: 'thr-a',
      requestCustomerId: null,
      currentCustomerId: 'cust-1',
      requestVersion: 3,
      currentVersion: 3,
      aborted: false,
    }),
    false,
  );
  // Refresh bumped epoch
  assert.equal(
    shouldApplySuggestResponse({
      requestEpoch: 2,
      currentEpoch: 3,
      requestThreadId: 'thr-a',
      currentThreadId: 'thr-a',
      requestCustomerId: 'cust-1',
      currentCustomerId: 'cust-1',
      requestVersion: 3,
      currentVersion: 3,
      aborted: false,
    }),
    false,
  );
});

test('quick-create customer draft preserves inputs per threadId including on 409 duplicate name conflict', () => {
  let store: QuickCustomerDraftStore = {};
  store = openQuickCustomerForm(store, 'thr-a', '+84 900000001');
  assert.equal(getQuickCustomerDraft(store, 'thr-a', '+84 900000001').phone, '+84 900000001');

  store = updateQuickCustomerFields(
    store,
    'thr-a',
    {name: '越星玻璃', contact: '阮明', language: 'vi', currency: 'USD', note: '老客户介绍'},
    '+84 900000001',
  );
  assert.equal(canSubmitQuickCustomer(getQuickCustomerDraft(store, 'thr-a')), true);

  // Switch to another thread without losing thr-a draft.
  store = openQuickCustomerForm(store, 'thr-b', '+1 5550100');
  assert.equal(getQuickCustomerDraft(store, 'thr-b').phone, '+1 5550100');
  assert.equal(getQuickCustomerDraft(store, 'thr-a').name, '越星玻璃');

  // 409 conflict preserves all typed fields and marks duplicateConflict=true.
  store = startQuickCustomerSubmit(store, 'thr-a', '+84 900000001');
  const errMsg = '已有同名客户，请关联已有客户';
  assert.equal(isDuplicateCustomerNameConflict(409, errMsg), true);
  store = finishQuickCustomerSubmitError(store, 'thr-a', errMsg, true);
  const failed = getQuickCustomerDraft(store, 'thr-a');
  assert.equal(failed.open, true);
  assert.equal(failed.submitting, false);
  assert.equal(failed.duplicateConflict, true);
  assert.equal(failed.name, '越星玻璃');
  assert.equal(failed.contact, '阮明');
  assert.equal(failed.phone, '+84 900000001');
  assert.equal(failed.language, 'vi');
  assert.equal(failed.currency, 'USD');
  assert.equal(failed.note, '老客户介绍');

  // Closing preserves edits; clearing on success removes the draft.
  store = closeQuickCustomerForm(store, 'thr-a');
  assert.equal(getQuickCustomerDraft(store, 'thr-a').name, '越星玻璃');
  store = clearQuickCustomerDraft(store, 'thr-a');
  assert.equal(getQuickCustomerDraft(store, 'thr-a').name, '');
});

test('customer-context reconciliation prevents stale GET from overwriting newer link or adopted suggestion', () => {
  const threadId = '00000000-0000-4000-8000-000000000011';
  const oldSuggestion = makeSuggestion({
    id: 'sug-1',
    threadId,
    adoptedIndex: null,
    createdAt: '2026-12-17T01:00:00Z',
  });
  const adoptedSuggestion = makeSuggestion({
    id: 'sug-1',
    threadId,
    adoptedIndex: 1,
    createdAt: '2026-12-17T01:00:00Z',
  });
  const newerSuggestion = makeSuggestion({
    id: 'sug-2',
    threadId,
    adoptedIndex: null,
    createdAt: '2026-12-17T02:00:00Z',
  });

  const staleFetched = makeContext({
    threadId,
    linkedCustomer: null,
    candidates: [{id: 'cust-1', name: '越星玻璃', phone: '+84 900000001', contact: '阮明'}],
    recentSuggestions: [oldSuggestion],
  });

  const threadWrites = new Map([
    [
      threadId,
      {
        version: 2,
        thread: makeThread({
          id: threadId,
          customerId: 'cust-1',
          customer: {id: 'cust-1', name: '越星玻璃', phone: '+84 900000001', contact: '阮明'},
        }),
      },
    ],
  ]);
  const suggestionWrites = new Map([
    ['sug-1', {version: 2, suggestion: adoptedSuggestion}],
    ['sug-2', {version: 3, suggestion: newerSuggestion}],
  ]);

  const reconciled = reconcileCustomerContextSnapshot(staleFetched, {
    threadReadVersion: 1,
    threadWrites,
    suggestionReadVersion: 1,
    suggestionWrites,
  });

  // Stale customer link state detected so caller won't clobber new customer.
  assert.equal(reconciled.customerStale, true);
  // Newer suggestion and newer adoptedIndex both preserved in order.
  assert.equal(reconciled.context.recentSuggestions.length, 2);
  assert.equal(reconciled.context.recentSuggestions[0]?.id, 'sug-2');
  assert.equal(reconciled.context.recentSuggestions[1]?.id, 'sug-1');
  assert.equal(reconciled.context.recentSuggestions[1]?.adoptedIndex, 1);

  assert.equal(
    shouldApplyCustomerContextResponse({
      requestEpoch: 4,
      currentEpoch: 4,
      requestThreadId: threadId,
      currentThreadId: threadId,
      aborted: false,
    }),
    true,
  );
  assert.equal(
    shouldApplyCustomerContextResponse({
      requestEpoch: 4,
      currentEpoch: 4,
      requestThreadId: threadId,
      currentThreadId: 'other-thread',
      aborted: false,
    }),
    false,
  );
});

test('copy/fill/adopt action token allows any displayed card in thread stream and rejects stale thread/opSeq/unmount', () => {
  const olderToken: SuggestionActionToken = {
    threadId: 'thr-a',
    suggestionId: 'sug-1',
    index: 0,
    opSeq: 5,
  };
  const displayed = new Set(['sug-2', 'sug-1']);

  assert.equal(
    shouldApplySuggestionActionOutcome(olderToken, {
      mounted: true,
      threadId: 'thr-a',
      displayedSuggestionIds: displayed,
      latestOpSeq: 5,
    }),
    true,
  );
  // Switched thread before clipboard/fill resolved
  assert.equal(
    shouldApplySuggestionActionOutcome(olderToken, {
      mounted: true,
      threadId: 'thr-b',
      displayedSuggestionIds: displayed,
      latestOpSeq: 5,
    }),
    false,
  );
  // Suggestion no longer displayed in current thread stream
  assert.equal(
    shouldApplySuggestionActionOutcome(olderToken, {
      mounted: true,
      threadId: 'thr-a',
      displayedSuggestionIds: new Set(['sug-2']),
      latestOpSeq: 5,
    }),
    false,
  );
  // Superseded by newer action
  assert.equal(
    shouldApplySuggestionActionOutcome(olderToken, {
      mounted: true,
      threadId: 'thr-a',
      displayedSuggestionIds: displayed,
      latestOpSeq: 6,
    }),
    false,
  );
  // Unmounted component
  assert.equal(
    shouldApplySuggestionActionOutcome(olderToken, {
      mounted: false,
      threadId: 'thr-a',
      displayedSuggestionIds: displayed,
      latestOpSeq: 5,
    }),
    false,
  );
});

test('B6: contact copy token rejects delayed clipboard feedback after switching thread, customer, or value', () => {
  const token: ContactCopyToken = {
    threadId: 'thr-ph',
    customerId: 'cust-ph',
    liveKey: '',
    field: 'phone',
    value: '+63 948 364 9939',
    seq: 3,
  };
  assert.equal(
    shouldApplyContactCopyOutcome(token, {
      mounted: true,
      threadId: 'thr-ph',
      customerId: 'cust-ph',
      liveKey: '',
      value: '+63 948 364 9939',
      latestSeq: 3,
    }),
    true,
  );
  // Switched thread
  assert.equal(
    shouldApplyContactCopyOutcome(token, {
      mounted: true,
      threadId: 'thr-vn',
      customerId: null,
      liveKey: '',
      value: '+84 908 123 456',
      latestSeq: 3,
    }),
    false,
  );
  // Same thread but customer relinked / email changed
  assert.equal(
    shouldApplyContactCopyOutcome(
      {...token, field: 'email', value: 'a@ph.com'},
      {
        mounted: true,
        threadId: 'thr-ph',
        customerId: 'cust-other',
        liveKey: '',
        value: 'b@ph.com',
        latestSeq: 3,
      },
    ),
    false,
  );
  // Superseded sequence or unmounted
  assert.equal(
    shouldApplyContactCopyOutcome(token, {
      mounted: true,
      threadId: 'thr-ph',
      customerId: 'cust-ph',
      liveKey: '',
      value: '+63 948 364 9939',
      latestSeq: 4,
    }),
    false,
  );
  assert.equal(
    shouldApplyContactCopyOutcome(token, {
      mounted: false,
      threadId: 'thr-ph',
      customerId: 'cust-ph',
      liveKey: '',
      value: '+63 948 364 9939',
      latestSeq: 3,
    }),
    false,
  );
});

test('adoption syncs recentSuggestions history up to limit', () => {
  const first = makeSuggestion({id: 'sug-1', adoptedIndex: null, createdAt: '2026-12-17T01:00:00Z'});
  const second = makeSuggestion({id: 'sug-2', adoptedIndex: null, createdAt: '2026-12-17T02:00:00Z'});
  let list = upsertRecentSuggestion([first], second);
  assert.deepEqual(list.map(item => item.id), ['sug-2', 'sug-1']);

  const adoptedFirst = {...first, adoptedIndex: 1};
  list = applyAdoptedSuggestion(list, adoptedFirst);
  assert.equal(list.find(item => item.id === 'sug-1')?.adoptedIndex, 1);

  for (let i = 3; i <= MAX_RECENT_SUGGESTIONS + 3; i += 1) {
    list = upsertRecentSuggestion(
      list,
      makeSuggestion({
        id: `sug-${i}`,
        createdAt: `2026-12-17T${String(i).padStart(2, '0')}:00:00Z`,
      }),
    );
  }
  assert.equal(list.length, MAX_RECENT_SUGGESTIONS);

  // A revision pointing to an older original outside the latest 20 rounds preserves that original.
  const ancientOriginal = makeSuggestion({
    id: 'sug-ancient',
    createdAt: '2026-12-01T00:00:00Z',
  });
  const latestRevision = makeSuggestion({
    id: 'sug-rev-latest',
    createdAt: '2026-12-31T23:59:59Z',
    metadata: {
      revisionOf: {
        suggestionId: ancientOriginal.id,
        optionIndex: 0,
        lineIndex: 0,
        strategy: '稳健报盘',
        foreignText: 'Old line',
        chineseMeaning: '旧句',
      },
    },
  });
  const withRef = upsertRecentSuggestion([...list, ancientOriginal], latestRevision);
  assert.equal(withRef.some(item => item.id === ancientOriginal.id), true);
  assert.equal(withRef.some(item => item.id === latestRevision.id), true);
});

test('chat-client PR 3 methods handle AbortSignal, write versions, 409 status, and 401 session clear', async () => {
  const originalFetch = globalThis.fetch;
  const scope = 'user-1:member';
  syncChatSessionScope(scope);
  const events: ChatWriteEvent[] = [];
  const unsubscribe = subscribeChatWrites(scope, event => events.push(event));

  try {
    const threadId = '00000000-0000-4000-8000-000000000011';
    const createdThread = makeThread({
      id: threadId,
      customerId: 'cust-new',
      customer: {id: 'cust-new', name: '新星玻璃', phone: '+84 900000001', contact: '阿明'},
    });

    // 1. quickCreateThreadCustomer records thread write version and notifies listeners.
    const beforeThreadVer = getThreadWriteVersion(scope);
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({thread: createdThread, customer: createdThread.customer}),
        {status: 200, headers: {'Content-Type': 'application/json'}},
      )) as typeof fetch;

    const created = await quickCreateThreadCustomer(
      threadId,
      {name: '新星玻璃', contact: '阿明', phone: '+84 900000001', language: 'vi', currency: 'USD'},
      scope,
    );
    assert.equal(created.thread.customerId, 'cust-new');
    assert.equal(getThreadWriteVersion(scope), beforeThreadVer + 1);
    assert.equal(getThreadWriteRecords(scope).get(threadId)?.thread.customerId, 'cust-new');

    // 2. 409 duplicate conflict exposes ChatApiError with status=409.
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({error: '已有同名客户，请关联已有客户'}), {
        status: 409,
        headers: {'Content-Type': 'application/json'},
      })) as typeof fetch;
    await assert.rejects(
      () => quickCreateThreadCustomer(threadId, {name: '新星玻璃'}, scope),
      error => error instanceof ChatApiError && error.status === 409 && error.message.includes('同名客户'),
    );

    // 3. generateChatSuggestions supports AbortSignal cancellation and releases in-flight slot.
    const pendingSuggest = deferred<Response>();
    let fetchAborted = false;
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
      init?.signal?.addEventListener('abort', () => {
        fetchAborted = true;
      });
      return pendingSuggest.promise;
    }) as typeof fetch;

    const ac = new AbortController();
    const suggestPromise = generateChatSuggestions(
      {threadId, userIntent: '交期 12 天', targetLang: 'vi'},
      {signal: ac.signal, scopeKey: scope},
    );
    ac.abort();
    await assert.rejects(() => suggestPromise, error => isAbortError(error));
    assert.equal(fetchAborted, true);

    // 4. Subsequent generateChatSuggestions does NOT broadcast until caller validates & commits.
    const generatedRecord = makeSuggestion({id: 'sug-new', threadId, adoptedIndex: null});
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({suggestion: generatedRecord}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      })) as typeof fetch;

    const beforeSugVer = getSuggestionWriteVersion(scope);
    const sug = await generateChatSuggestions(
      {threadId, userIntent: '交期 12 天', targetLang: 'vi'},
      {scopeKey: scope},
    );
    assert.equal(sug.id, 'sug-new');
    assert.equal(getSuggestionWriteVersion(scope), beforeSugVer);
    commitSuggestionWrite(sug, scope);
    assert.equal(getSuggestionWriteVersion(scope), beforeSugVer + 1);

    // 5. adoptChatSuggestion updates suggestion write records and notifies listeners.
    const adoptedRecord = {...generatedRecord, adoptedIndex: 0};
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({suggestion: adoptedRecord}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      })) as typeof fetch;

    const adopted = await adoptChatSuggestion('sug-new', 0, {scopeKey: scope});
    assert.equal(adopted.adoptedIndex, 0);
    assert.equal(getSuggestionWriteRecords(scope).get('sug-new')?.suggestion.adoptedIndex, 0);
    assert.equal(events.some(e => e.kind === 'suggestion' && e.suggestion.adoptedIndex === 0), true);

    // 6. fetchThreadCustomerContext clears session state on 401.
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({error: '请先登录'}), {
        status: 401,
        headers: {'Content-Type': 'application/json'},
      })) as typeof fetch;
    await assert.rejects(() => fetchThreadCustomerContext(threadId), /请先登录/);
    assert.equal(getSuggestionWriteVersion(scope), 0);

    // 7. linkThreadCustomer and quickCreateThreadCustomer share thread lock.
    const slowLink = deferred<Response>();
    globalThis.fetch = (() => slowLink.promise) as typeof fetch;
    const linkPromise = linkThreadCustomer(threadId, 'cust-1', scope);
    await assert.rejects(
      () => quickCreateThreadCustomer(threadId, {name: '并发建档'}, scope),
      /上一步操作尚未完成/,
    );
    slowLink.resolve(
      new Response(JSON.stringify({thread: createdThread}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      }),
    );
    await linkPromise;
  } finally {
    unsubscribe();
    globalThis.fetch = originalFetch;
    clearChatSessionState();
  }
});

test('presentation helpers format stages, dates, paths, and languages accurately', () => {
  assert.deepEqual(orderStagePresentation('quote'), {label: '报价', tone: 'amber'});
  assert.deepEqual(orderStagePresentation('deal'), {label: '成交', tone: 'indigo'});
  assert.deepEqual(orderStagePresentation('shipping'), {label: '发货', tone: 'emerald'});
  assert.equal(formatOrderDate('2026-12-17T03:00:00Z'), '2026-12-17');
  assert.equal(formatOrderDate('2026-11-05'), '2026-11-05');
  assert.equal(orderTargetPath({id: 'ord-1', path: '/orders/ord-1'}), '/orders/ord-1');
  assert.equal(orderTargetPath({id: 'ord-2', path: ''}), '/orders/ord-2');
  assert.deepEqual(
    QUICK_CUSTOMER_LANGUAGE_OPTIONS.map(o => o.code),
    ['zh', 'vi', 'en', 'es', 'de', 'fr'],
  );
});

test('B1: generateChatSuggestions never broadcasts stale write before caller validates epoch', async () => {
  const originalFetch = globalThis.fetch;
  const scope = 'b1-user:member';
  syncChatSessionScope(scope);
  const events: ChatWriteEvent[] = [];
  const unsubscribe = subscribeChatWrites(scope, event => events.push(event));

  try {
    const threadId = '00000000-0000-4000-8000-000000000011';
    const pending = deferred<Response>();
    globalThis.fetch = (() => pending.promise) as typeof fetch;

    const req = generateChatSuggestions({threadId, userIntent: '交期'}, {scopeKey: scope});
    // Simulate refresh bumping epoch before old response resolves.
    const requestEpoch = 1;
    const currentEpoch = 2;
    pending.resolve(
      new Response(JSON.stringify({suggestion: makeSuggestion({id: 'sug-stale', threadId})}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      }),
    );
    const stale = await req;
    assert.equal(stale.id, 'sug-stale');
    // Must not have broadcast or polluted write store.
    assert.equal(events.length, 0);
    assert.equal(getSuggestionWriteVersion(scope), 0);
    assert.equal(
      shouldApplySuggestResponse({
        requestEpoch,
        currentEpoch,
        requestThreadId: threadId,
        currentThreadId: threadId,
        requestCustomerId: null,
        currentCustomerId: null,
        requestVersion: 1,
        currentVersion: null,
        aborted: false,
      }),
      false,
    );
  } finally {
    unsubscribe();
    globalThis.fetch = originalFetch;
    clearChatSessionState();
  }
});

test('B2: reconcileContextWithThreadLink immediately invalidates stale linkedCustomer on unlink or relink', () => {
  const threadId = '00000000-0000-4000-8000-000000000011';
  const prev = makeContext({
    threadId,
    linkedCustomer: {
      id: 'cust-1',
      name: 'First Ltd',
      phone: '+84 900000001',
      contact: 'Minh',
      email: 'a@b.com',
      address: 'Hanoi',
      registration: '',
      currency: 'USD',
      language: 'vi',
      note: '内部备注',
      recentOrders: [
        {
          id: 'ord-1',
          number: 'DM-1',
          stage: 'deal',
          currency: 'USD',
          total: '1,000.00',
          itemCount: 1,
          updated: '2026-12-16',
          path: '/orders/ord-1',
        },
      ],
    },
    recentSuggestions: [makeSuggestion({id: 'sug-keep', threadId})],
  });

  // Unlink -> linkedCustomer cleared immediately, candidates restored, recentSuggestions preserved.
  const unlinkedThread = makeThread({
    id: threadId,
    customerId: null,
    customer: null,
    customerCandidates: [{id: 'cust-1', name: 'First Ltd', phone: '+84 900000001', contact: 'Minh'}],
  });
  const afterUnlink = reconcileContextWithThreadLink(prev, unlinkedThread);
  assert.equal(afterUnlink?.linkedCustomer, null);
  assert.equal(afterUnlink?.candidates.length, 1);
  assert.equal(afterUnlink?.recentSuggestions.length, 1);
  assert.equal(resolveLinkedCustomerForThread(prev, unlinkedThread), null);

  // Relink to cust-2 -> old cust-1 detail is cleared until fresh context arrives.
  const relinkedThread = makeThread({
    id: threadId,
    customerId: 'cust-2',
    customer: {id: 'cust-2', name: 'Second Ltd', phone: '+84 900000002', contact: 'Lan'},
  });
  const afterRelink = reconcileContextWithThreadLink(prev, relinkedThread);
  assert.equal(afterRelink?.linkedCustomer, null);
  assert.equal(afterRelink?.candidates.length, 0);
  assert.equal(resolveLinkedCustomerForThread(prev, relinkedThread), null);
});

test('B3: adoptChatSuggestion serializes per suggestionId and keeps only final choice across 0 -> 1 and 0 -> 1 -> 0', async () => {
  const originalFetch = globalThis.fetch;
  const scope = 'b3-user:member';
  syncChatSessionScope(scope);
  const events: ChatWriteEvent[] = [];
  const unsubscribe = subscribeChatWrites(scope, event => events.push(event));

  try {
    const sid = '00000000-0000-4000-8000-000000000101';
    const sentIndices: number[] = [];
    const gates: Array<ReturnType<typeof deferred<Response>>> = [];
    let serverAdopted: number | null = null;

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {adoptedIndex: number};
      sentIndices.push(body.adoptedIndex);
      const gate = deferred<Response>();
      gates.push(gate);
      return gate.promise;
    }) as typeof fetch;

    // 1. Click 0 -> 1 while 0 is in-flight: must serialize so 1 is NOT sent until 0 returns, and 0 never broadcasts.
    const p0 = adoptChatSuggestion(sid, 0, {scopeKey: scope});
    const p1 = adoptChatSuggestion(sid, 1, {scopeKey: scope});
    assert.deepEqual(sentIndices, [0]);

    serverAdopted = 0;
    gates[0].resolve(
      new Response(JSON.stringify({suggestion: makeSuggestion({id: sid, adoptedIndex: 0})}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      }),
    );
    await p0;
    // Superseded 0 must NOT broadcast or overwrite write cache.
    assert.equal(events.length, 0);
    assert.equal(getSuggestionWriteRecords(scope).get(sid), undefined);

    // Wait a microtask for queued 1 to dispatch.
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(sentIndices, [0, 1]);
    serverAdopted = 1;
    gates[1].resolve(
      new Response(JSON.stringify({suggestion: makeSuggestion({id: sid, adoptedIndex: 1})}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      }),
    );
    const final1 = await p1;
    assert.equal(final1.adoptedIndex, 1);
    assert.equal(serverAdopted, 1);
    assert.equal(getSuggestionWriteRecords(scope).get(sid)?.suggestion.adoptedIndex, 1);
    assert.deepEqual(
      events.map(e => (e.kind === 'suggestion' ? e.suggestion.adoptedIndex : -1)),
      [1],
    );

    // 2. Rapid 0 -> 1 -> 0 while first 0 is in-flight coalesces intermediate 1 and finishes at 0.
    sentIndices.length = 0;
    gates.length = 0;
    events.length = 0;
    const r0 = adoptChatSuggestion(sid, 0, {scopeKey: scope});
    const r1 = adoptChatSuggestion(sid, 1, {scopeKey: scope});
    const r2 = adoptChatSuggestion(sid, 0, {scopeKey: scope});
    assert.deepEqual(sentIndices, [0]);

    gates[0].resolve(
      new Response(JSON.stringify({suggestion: makeSuggestion({id: sid, adoptedIndex: 0})}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      }),
    );
    await r0;
    await new Promise(resolve => setTimeout(resolve, 0));
    // Intermediate 1 was coalesced; final 0 runs next.
    assert.deepEqual(sentIndices, [0, 0]);
    gates[1].resolve(
      new Response(JSON.stringify({suggestion: makeSuggestion({id: sid, adoptedIndex: 0})}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      }),
    );
    const [res1, res2] = await Promise.all([r1, r2]);
    assert.equal(res1.adoptedIndex, 0);
    assert.equal(res2.adoptedIndex, 0);
    assert.equal(getSuggestionWriteRecords(scope).get(sid)?.suggestion.adoptedIndex, 0);
    assert.deepEqual(
      events.map(e => (e.kind === 'suggestion' ? e.suggestion.adoptedIndex : -1)),
      [0],
    );
  } finally {
    unsubscribe();
    globalThis.fetch = originalFetch;
    clearChatSessionState();
  }
});

test('NIT1: quick-create note validation matches server UTF-16 length limit including non-BMP characters', () => {
  const base: QuickCustomerFieldPatch = {name: '边界测试客户'};
  let store: QuickCustomerDraftStore = {};
  store = updateQuickCustomerFields(store, 'thr-1', {...base, note: 'a'.repeat(MAX_QUICK_CUSTOMER_NOTE_LENGTH)});
  assert.equal(canSubmitQuickCustomer(getQuickCustomerDraft(store, 'thr-1')), true);

  store = updateQuickCustomerFields(store, 'thr-1', {...base, note: 'a'.repeat(MAX_QUICK_CUSTOMER_NOTE_LENGTH + 1)});
  assert.equal(canSubmitQuickCustomer(getQuickCustomerDraft(store, 'thr-1')), false);

  // Non-BMP emoji is 2 UTF-16 code units: 2000 emoji = 4000 (allowed), 2001 emoji = 4002 (rejected).
  store = updateQuickCustomerFields(store, 'thr-1', {...base, note: '😀'.repeat(2000)});
  assert.equal(getQuickCustomerDraft(store, 'thr-1').note.length, 4000);
  assert.equal(canSubmitQuickCustomer(getQuickCustomerDraft(store, 'thr-1')), true);

  store = updateQuickCustomerFields(store, 'thr-1', {...base, note: '😀'.repeat(2001)});
  assert.equal(getQuickCustomerDraft(store, 'thr-1').note.length, 4002);
  assert.equal(canSubmitQuickCustomer(getQuickCustomerDraft(store, 'thr-1')), false);
});

test('B1/B2 R2: cancelSuggestionGenerationForVersion resets stale version without clearing a newer in-flight request', () => {
  let store: SuggestionDraftStore = {};
  store = updateSuggestionIntent(store, 'thr-1', '确认数量和交期');
  const first = startSuggestionGeneration(store, 'thr-1');
  store = first.store;
  assert.equal(getSuggestionDraft(store, 'thr-1').generating, true);

  // Customer ID changed while first request was in flight -> cancel only matching requestVersion.
  store = cancelSuggestionGenerationForVersion(store, 'thr-1', first.requestVersion);
  assert.equal(getSuggestionDraft(store, 'thr-1').generating, false);
  assert.equal(getSuggestionDraft(store, 'thr-1').intent, '确认数量和交期');

  // User starts a newer request (second); a late settle for first must NOT clear second's loading state.
  const second = startSuggestionGeneration(store, 'thr-1');
  store = second.store;
  store = cancelSuggestionGenerationForVersion(store, 'thr-1', first.requestVersion);
  assert.equal(getSuggestionDraft(store, 'thr-1').generating, true);
  assert.equal(getSuggestionDraft(store, 'thr-1').activeRequestVersion, second.requestVersion);
});

test('B2 R2: unlinked thread ignores stale customerContext while preserving suggestion intent', () => {
  const threadId = '00000000-0000-4000-8000-000000000011';
  const staleContext = makeContext({
    threadId,
    linkedCustomer: {
      id: 'cust-vi',
      name: 'First Ltd',
      contact: 'Minh',
      phone: '+84 912345678',
      email: '',
      address: '',
      registration: '',
      currency: 'USD',
      language: 'vi',
      note: '',
      recentOrders: [],
    },
  });
  const unlinkedThread = makeThread({id: threadId, detectedLang: '', customerId: null, customer: null});
  const matchedLinked = resolveLinkedCustomerForThread(staleContext, unlinkedThread);
  assert.equal(matchedLinked, null);

  let store: SuggestionDraftStore = {};
  store = updateSuggestionIntent(store, threadId, '保留意图');
  assert.equal(getSuggestionDraft(store, threadId).intent, '保留意图');
});

test('deep mode and forceTakeover state tracks generatingKind, preserves retry flags on error, and guards company switch', () => {
  let store: SuggestionDraftStore = {};
  store = updateSuggestionIntent(store, 'thr-kb', '报 CIF 报价并确认交期');

  const deep = startSuggestionGeneration(store, 'thr-kb', {deepMode: true});
  store = deep.store;
  let draft = getSuggestionDraft(store, 'thr-kb');
  assert.equal(draft.generating, true);
  assert.equal(draft.generatingKind, 'deep');
  assert.equal(draft.lastDeepMode, true);
  assert.equal(draft.lastForceTakeover, false);
  assert.equal(suggestionGeneratingLabel(draft.generatingKind), '深度分析中…');

  // Error preserves lastDeepMode so retry replays deepMode.
  store = finishSuggestionGenerationError(store, {
    threadId: 'thr-kb',
    activeThreadId: 'thr-kb',
    requestVersion: deep.requestVersion,
    error: '生成回复建议失败，请稍后重试。',
    errorStatus: 500,
  });
  draft = getSuggestionDraft(store, 'thr-kb');
  assert.equal(draft.generating, false);
  assert.equal(draft.generatingKind, null);
  assert.equal(draft.lastDeepMode, true);
  assert.equal(draft.intent, '报 CIF 报价并确认交期');

  // Takeover request sets generatingKind='takeover' and resets flags on success.
  const takeover = startSuggestionGeneration(store, 'thr-kb', {
    deepMode: true,
    forceTakeover: true,
  });
  store = takeover.store;
  draft = getSuggestionDraft(store, 'thr-kb');
  assert.equal(draft.generatingKind, 'takeover');
  assert.equal(suggestionGeneratingLabel(draft.generatingKind), '正在接手起草…');
  assert.equal(draft.lastForceTakeover, true);

  store = finishSuggestionGenerationSuccess(store, {
    threadId: 'thr-kb',
    activeThreadId: 'thr-kb',
    requestVersion: takeover.requestVersion,
    suggestion: makeSuggestion({id: 'sug-ok', threadId: 'thr-kb'}),
  });
  draft = getSuggestionDraft(store, 'thr-kb');
  assert.equal(draft.generating, false);
  assert.equal(draft.generatingKind, null);
  assert.equal(draft.lastDeepMode, false);
  assert.equal(draft.lastForceTakeover, false);
  assert.equal(draft.pendingIntent, '');
  assert.equal(draft.failedIntent, null);

  // Company switch invalidates stale response while preserving backwards compatibility when omitted.
  assert.equal(
    shouldApplySuggestResponse({
      requestEpoch: 1,
      currentEpoch: 1,
      requestThreadId: 'thr-kb',
      currentThreadId: 'thr-kb',
      requestCustomerId: null,
      currentCustomerId: null,
      requestCompanyId: 'comp-a',
      currentCompanyId: 'comp-b',
      requestVersion: 2,
      currentVersion: 2,
      aborted: false,
    }),
    false,
  );
  assert.equal(
    shouldApplySuggestResponse({
      requestEpoch: 1,
      currentEpoch: 1,
      requestThreadId: 'thr-kb',
      currentThreadId: 'thr-kb',
      requestCustomerId: null,
      currentCustomerId: null,
      requestCompanyId: 'comp-a',
      currentCompanyId: 'comp-a',
      requestVersion: 2,
      currentVersion: 2,
      aborted: false,
    }),
    true,
  );
});

test('KB suggestion metadata helpers format citations, blocked takeover, assets, and lines cleanly', () => {
  assert.deepEqual(citationTierPresentation('rule'), {label: '红线', tone: 'danger'});
  assert.deepEqual(citationTierPresentation('quote'), {label: '算式', tone: 'info'});
  assert.deepEqual(citationTierPresentation('fact'), {label: '事实', tone: 'neutral'});
  assert.deepEqual(citationTierPresentation('asset'), {label: '素材', tone: 'ok'});
  assert.deepEqual(citationTierPresentation('playbook'), {label: '策略', tone: 'neutral'});
  assert.deepEqual(citationTierPresentation('unknown'), {label: '依据', tone: 'neutral'});

  const blockedRecord = makeSuggestion({
    suggestions: [],
    metadata: {
      blocked: {
        reason: '同公司业务员 2 小时内已联系过该客户',
        colleagueName: '李四',
        lastSentAt: '2026-12-19T06:30:00Z',
      },
      metrics: {
        latencyMs: 1840,
        cachedTokens: 3200,
        deepMode: true,
        toolFallbackUsed: true,
      },
    },
  });
  assert.equal(isSuggestionBlocked(blockedRecord), true);
  assert.equal(resolveSuggestionBlocked(blockedRecord)?.colleagueName, '李四');
  assert.equal(canTakeoverBlockedSuggestion(blockedRecord, true), true);
  assert.equal(canTakeoverBlockedSuggestion(blockedRecord, false), false);
  assert.deepEqual(resolveTakeoverGenerateOptions(blockedRecord), {
    forceTakeover: true,
    deepMode: true,
    intentOverride: blockedRecord.userIntent,
  });
  assert.equal(formatBlockedLastSentAt('2026-12-19T06:30:00Z'), '12-19 14:30');
  assert.equal(formatBlockedLastSentAt('今天 14:20'), '今天 14:20');

  // Legacy record without metadata degrades gracefully.
  const legacyRecord = makeSuggestion({metadata: undefined});
  assert.equal(isSuggestionBlocked(legacyRecord), false);
  assert.equal(canTakeoverBlockedSuggestion(legacyRecord, true), false);
  assert.deepEqual(resolveTakeoverGenerateOptions(legacyRecord), {
    forceTakeover: true,
    intentOverride: legacyRecord.userIntent,
  });

  // Text lists & recommended assets normalize cleanly.
  assert.deepEqual(normalizeSuggestionTextList([' 交期需工厂复核 ', '', '   ']), ['交期需工厂复核']);
  const assets = normalizeRecommendedAssets([
    {
      id: 'a1',
      filename: '2026-catalog.pdf',
      title: '产品目录',
      sendPolicy: 'allow',
    },
    {
      id: 'a2',
      filename: 'vn-cert.pdf',
      title: '越南认证证书',
      sendPolicy: 'allow',
      cautionNote: '附带最新版认证',
    },
    {
      id: 'a-legacy',
      filename: 'legacy-restricted.pdf',
      title: '旧版限区资料',
      sendPolicy: 'restricted' as unknown as 'allow',
    },
    {
      id: 'a-banned',
      filename: 'internal-cost.xlsx',
      title: '内部成本表',
      sendPolicy: 'forbidden' as unknown as 'allow',
    },
    {
      id: 'a3',
      filename: '',
      title: '',
      sendPolicy: 'allow',
    },
  ]);
  assert.equal(assets.length, 2);
  assert.equal(assets[1]?.cautionNote, '附带最新版认证');

  // Lines breakdown and fallback foreign text resolution.
  const withLines = {
    strategy: '分段推进',
    foreignText: '',
    chineseMeaning: '完整中文',
    lines: [
      {foreignText: 'Lead time is 12 days.', chineseMeaning: '交期为 12 天。'},
      {foreignText: 'How many sets do you need?', chineseMeaning: '您需要多少套？'},
      {foreignText: '   ', chineseMeaning: ''},
    ],
  };
  assert.equal(resolveSuggestionLines(withLines).length, 2);
  assert.equal(
    resolveOptionForeignText(withLines),
    'Lead time is 12 days.\nHow many sets do you need?',
  );
  const legacyOption = {
    strategy: '稳健报盘',
    foreignText: 'Hello there.',
    chineseMeaning: '你好。',
  };
  assert.deepEqual(resolveSuggestionLines(legacyOption), []);
  assert.equal(resolveOptionForeignText(legacyOption), 'Hello there.');
});

test('revisionTarget persists across error/cancel snapshots and forwards through generateChatSuggestions', async () => {
  const revisionTarget = {suggestionId: '00000000-0000-4000-8000-000000000101', optionIndex: 0, lineIndex: 1};
  let store: SuggestionDraftStore = {};
  store = updateSuggestionIntent(store, 'thr-rev', '再短一点');

  const started = startSuggestionGeneration(store, 'thr-rev', {revisionTarget});
  store = started.store;
  let draft = getSuggestionDraft(store, 'thr-rev');
  assert.equal(draft.generatingKind, 'revision');
  assert.equal(suggestionGeneratingLabel(draft.generatingKind), '改写中…');
  assert.deepEqual(draft.pendingRevisionTarget, revisionTarget);

  store = finishSuggestionGenerationError(store, {
    threadId: 'thr-rev',
    activeThreadId: 'thr-rev',
    requestVersion: started.requestVersion,
    error: '找不到这条会话中的原回复建议',
    errorStatus: 404,
  });
  draft = getSuggestionDraft(store, 'thr-rev');
  assert.equal(draft.intent, '再短一点');
  assert.equal(draft.failedIntent, '再短一点');
  assert.deepEqual(draft.failedRevisionTarget, revisionTarget);

  const retry = startSuggestionGeneration(store, 'thr-rev', {
    intentOverride: draft.failedIntent ?? '',
    revisionTarget: draft.failedRevisionTarget ?? undefined,
  });
  store = finishSuggestionGenerationSuccess(retry.store, {
    threadId: 'thr-rev',
    activeThreadId: 'thr-rev',
    requestVersion: retry.requestVersion,
    suggestion: makeSuggestion({id: 'sug-rev-ok', threadId: 'thr-rev'}),
  });
  draft = getSuggestionDraft(store, 'thr-rev');
  assert.equal(draft.pendingRevisionTarget, null);
  assert.equal(draft.failedRevisionTarget, null);

  const originalFetch = globalThis.fetch;
  const scope = 'rev-user:member';
  syncChatSessionScope(scope);
  let capturedBody: Record<string, unknown> | null = null;
  try {
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({suggestion: makeSuggestion({id: 'sug-rev-direct', threadId: 'thr-rev'})}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    }) as typeof fetch;

    await generateChatSuggestions(
      {threadId: 'thr-rev', userIntent: '再短一点', revisionTarget},
      {scopeKey: scope},
    );
    assert.deepEqual(capturedBody?.['revisionTarget'], revisionTarget);
    assert.equal(capturedBody?.['userIntent'], '再短一点');
  } finally {
    globalThis.fetch = originalFetch;
    clearChatSessionState();
  }
});

test('R1 BLOCKER 2: restoreSuggestionSnapshot atomically restores both text and revisionQuote (and clears active quote for normal snapshots)', () => {
  const quoteA: RevisionQuoteTarget = {
    threadId: 'thr-r1',
    waAccountId: 'acc-1',
    suggestionId: 'sug-a',
    optionIndex: 0,
    lineIndex: 1,
    isMultiLine: true,
    displayNumber: 2,
    strategy: '轻松口语',
    foreignText: 'Line A foreign',
    chineseMeaning: '原句 A',
    sourceCreatedAt: '2026-12-31T06:16:00Z',
  };
  const quoteB: RevisionQuoteTarget = {
    threadId: 'thr-r1',
    waAccountId: 'acc-1',
    suggestionId: 'sug-b',
    optionIndex: 0,
    lineIndex: 0,
    isMultiLine: true,
    displayNumber: 1,
    strategy: '直接报盘',
    foreignText: 'Line B foreign',
    chineseMeaning: '原句 B',
    sourceCreatedAt: '2026-12-31T06:17:00Z',
  };

  // Case 1: Revision A fails while user types a new draft -> user clicks B -> restore brings back BOTH text and quote A.
  let store: SuggestionDraftStore = {};
  store = updateSuggestionRevisionQuote(store, 'thr-r1', quoteA);
  store = updateSuggestionIntent(store, 'thr-r1', '把 A 改更礼貌');
  const reqA = startSuggestionGeneration(store, 'thr-r1');
  store = reqA.store;
  assert.equal(getSuggestionDraft(store, 'thr-r1').intent, '');
  assert.equal(getSuggestionDraft(store, 'thr-r1').revisionQuote, null);
  assert.deepEqual(getSuggestionDraft(store, 'thr-r1').pendingRevisionQuote, quoteA);

  store = updateSuggestionIntent(store, 'thr-r1', '期间输入的新草稿');
  store = finishSuggestionGenerationError(store, {
    threadId: 'thr-r1',
    activeThreadId: 'thr-r1',
    requestVersion: reqA.requestVersion,
    error: '改写失败，请重试。',
    errorStatus: 500,
  });
  store = updateSuggestionRevisionQuote(store, 'thr-r1', quoteB);
  assert.deepEqual(getSuggestionDraft(store, 'thr-r1').revisionQuote, quoteB);

  store = restoreSuggestionSnapshot(store, 'thr-r1');
  let draft = getSuggestionDraft(store, 'thr-r1');
  assert.equal(draft.intent, '把 A 改更礼貌');
  assert.deepEqual(draft.revisionQuote, quoteA);

  // Case 2: Revision A is cancelled while user types a new draft -> user clicks B -> restore brings back BOTH text and quote A.
  const reqCancelA = startSuggestionGeneration(store, 'thr-r1');
  store = updateSuggestionIntent(reqCancelA.store, 'thr-r1', '停止前的临时草稿');
  store = cancelSuggestionGeneration(store, 'thr-r1');
  store = updateSuggestionRevisionQuote(store, 'thr-r1', quoteB);
  assert.deepEqual(getSuggestionDraft(store, 'thr-r1').revisionQuote, quoteB);

  store = restoreSuggestionSnapshot(store, 'thr-r1');
  draft = getSuggestionDraft(store, 'thr-r1');
  assert.equal(draft.intent, '把 A 改更礼貌');
  assert.deepEqual(draft.revisionQuote, quoteA);

  // Case 3: Normal (non-revision) request fails -> user clicks B -> restore brings back normal text AND clears active quote B.
  let normalStore: SuggestionDraftStore = {};
  normalStore = updateSuggestionIntent(normalStore, 'thr-r1', '普通回复意图');
  const reqNormal = startSuggestionGeneration(normalStore, 'thr-r1');
  normalStore = updateSuggestionIntent(reqNormal.store, 'thr-r1', '另一条草稿');
  normalStore = finishSuggestionGenerationError(normalStore, {
    threadId: 'thr-r1',
    activeThreadId: 'thr-r1',
    requestVersion: reqNormal.requestVersion,
    error: '生成失败',
    errorStatus: 500,
  });
  normalStore = updateSuggestionRevisionQuote(normalStore, 'thr-r1', quoteB);
  assert.deepEqual(getSuggestionDraft(normalStore, 'thr-r1').revisionQuote, quoteB);

  normalStore = restoreSuggestionSnapshot(normalStore, 'thr-r1');
  const normalDraft = getSuggestionDraft(normalStore, 'thr-r1');
  assert.equal(normalDraft.intent, '普通回复意图');
  assert.equal(normalDraft.revisionQuote, null);
});

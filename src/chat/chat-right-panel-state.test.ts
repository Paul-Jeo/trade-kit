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
  cancelSuggestionGeneration,
  cancelSuggestionGenerationForVersion,
  clearQuickCustomerDraft,
  closeQuickCustomerForm,
  effectiveSuggestionTargetLang,
  finishQuickCustomerSubmitError,
  finishSuggestionGenerationError,
  finishSuggestionGenerationSuccess,
  formatOrderDate,
  getQuickCustomerDraft,
  getSuggestionDraft,
  isDuplicateCustomerNameConflict,
  openQuickCustomerForm,
  orderStagePresentation,
  orderTargetPath,
  reconcileContextWithThreadLink,
  reconcileCustomerContextSnapshot,
  resolveLinkedCustomerForThread,
  resolveSuggestionDefaultTargetLang,
  resolveVisibleSuggestion,
  selectSuggestionRecord,
  shouldApplyContactCopyOutcome,
  shouldApplyCustomerContextResponse,
  shouldApplySuggestResponse,
  shouldApplySuggestionActionOutcome,
  startQuickCustomerSubmit,
  startSuggestionGeneration,
  updateQuickCustomerFields,
  updateSuggestionIntent,
  updateSuggestionTargetLang,
  upsertRecentSuggestion,
  type ContactCopyToken,
  type QuickCustomerDraftStore,
  type QuickCustomerFieldPatch,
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
  store = updateSuggestionTargetLang(store, 'thr-a', 'vi');

  const startedA = startSuggestionGeneration(store, 'thr-a');
  store = startedA.store;
  assert.equal(getSuggestionDraft(store, 'thr-a').generating, true);

  // Switch to thread B and edit separate intent.
  store = updateSuggestionIntent(store, 'thr-b', '问下目的港');
  assert.equal(getSuggestionDraft(store, 'thr-b').intent, '问下目的港');
  assert.equal(effectiveSuggestionTargetLang(getSuggestionDraft(store, 'thr-b'), 'en'), 'en');

  // 429 rate-limit error on thread A preserves intent and targetLang for retry.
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
  assert.equal(draftA.targetLang, 'vi');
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
  assert.equal(getSuggestionDraft(afterLate, 'thr-a').selectedSuggestionId, null);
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

test('copy/fill/adopt action token rejects callbacks after thread switch, suggestion change, or unmount', () => {
  const token: SuggestionActionToken = {
    threadId: 'thr-a',
    suggestionId: 'sug-1',
    index: 0,
    opSeq: 5,
  };

  assert.equal(
    shouldApplySuggestionActionOutcome(token, {
      mounted: true,
      threadId: 'thr-a',
      suggestionId: 'sug-1',
      latestOpSeq: 5,
    }),
    true,
  );
  // Switched thread before clipboard/fill resolved
  assert.equal(
    shouldApplySuggestionActionOutcome(token, {
      mounted: true,
      threadId: 'thr-b',
      suggestionId: 'sug-1',
      latestOpSeq: 5,
    }),
    false,
  );
  // Switched to another suggestion record
  assert.equal(
    shouldApplySuggestionActionOutcome(token, {
      mounted: true,
      threadId: 'thr-a',
      suggestionId: 'sug-2',
      latestOpSeq: 5,
    }),
    false,
  );
  // Superseded by newer action
  assert.equal(
    shouldApplySuggestionActionOutcome(token, {
      mounted: true,
      threadId: 'thr-a',
      suggestionId: 'sug-1',
      latestOpSeq: 6,
    }),
    false,
  );
  // Unmounted component
  assert.equal(
    shouldApplySuggestionActionOutcome(token, {
      mounted: false,
      threadId: 'thr-a',
      suggestionId: 'sug-1',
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

test('adoption syncs both visible suggestion and recentSuggestions history up to limit', () => {
  const first = makeSuggestion({id: 'sug-1', adoptedIndex: null, createdAt: '2026-12-17T01:00:00Z'});
  const second = makeSuggestion({id: 'sug-2', adoptedIndex: null, createdAt: '2026-12-17T02:00:00Z'});
  let list = upsertRecentSuggestion([first], second);
  assert.deepEqual(list.map(item => item.id), ['sug-2', 'sug-1']);

  const adoptedFirst = {...first, adoptedIndex: 1};
  list = applyAdoptedSuggestion(list, adoptedFirst);
  assert.equal(list.find(item => item.id === 'sug-1')?.adoptedIndex, 1);
  assert.equal(resolveVisibleSuggestion(list, 'sug-1')?.adoptedIndex, 1);
  assert.equal(resolveVisibleSuggestion(list, null)?.id, 'sug-2');

  let draftStore: SuggestionDraftStore = {};
  draftStore = selectSuggestionRecord(draftStore, first.threadId, 'sug-1');
  assert.equal(getSuggestionDraft(draftStore, first.threadId).selectedSuggestionId, 'sug-1');

  for (let i = 3; i <= 8; i += 1) {
    list = upsertRecentSuggestion(
      list,
      makeSuggestion({id: `sug-${i}`, createdAt: `2026-12-17T0${i}:00:00Z`}),
    );
  }
  assert.equal(list.length, MAX_RECENT_SUGGESTIONS);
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

test('presentation helpers format stages, dates, paths, languages, and default targetLang accurately', () => {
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
  assert.equal(
    resolveSuggestionDefaultTargetLang({detectedLang: ''}, {language: 'es'}, {language: 'fr'}),
    'es',
  );
  assert.equal(
    resolveSuggestionDefaultTargetLang({detectedLang: 'vi'}, {language: 'es'}, {language: 'fr'}),
    'vi',
  );
  assert.equal(
    resolveSuggestionDefaultTargetLang({detectedLang: 'zh'}, {language: 'zh'}, null),
    'en',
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

test('B2 R2: unlinked thread with stale vi customerContext (e.g. after 409 + 503) falls back to en while preserving manual override', () => {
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

  const defaultLang = resolveSuggestionDefaultTargetLang(unlinkedThread, matchedLinked, null);
  assert.equal(defaultLang, 'en');

  // Without manual override -> en; with manual override (fr) -> stays fr.
  let store: SuggestionDraftStore = {};
  store = updateSuggestionIntent(store, threadId, '保留意图');
  assert.equal(effectiveSuggestionTargetLang(getSuggestionDraft(store, threadId), defaultLang), 'en');
  store = updateSuggestionTargetLang(store, threadId, 'fr');
  assert.equal(effectiveSuggestionTargetLang(getSuggestionDraft(store, threadId), defaultLang), 'fr');
  assert.equal(getSuggestionDraft(store, threadId).intent, '保留意图');
});

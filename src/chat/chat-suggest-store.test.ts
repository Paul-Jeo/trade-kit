import assert from 'node:assert/strict';
import test from 'node:test';
import type {BotChatSuggestInput, BotChatSuggestResult} from '../bot-desktop-bridge.ts';
import type {
  ChatSuggestCommitRequest,
  ChatSuggestPrepareResponse,
  ChatSuggestRequest,
  ChatSuggestionRecord,
} from '../chat-types.ts';
import {CURRENT_COMPANY_CHANGED_EVENT} from '../shared/current-company.ts';
import {ChatApiError} from './chat-client.ts';
import {getSuggestionDraft} from './chat-right-panel-state.ts';
import {bindChatSuggestResetEvents, createChatSuggestStore} from './chat-suggest-store.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

function makePrepared(input: ChatSuggestRequest): ChatSuggestPrepareResponse {
  return {
    blocked: false,
    prepared: {
      threadId: input.threadId,
      waAccountId: 'acc-1',
      customerId: input.threadId === 'thr-a' ? 'cust-a' : 'cust-b',
      targetLang: 'en',
      userIntent: input.userIntent ?? '',
      companyId: input.companyId,
      kbRevision: 1,
      deepMode: Boolean(input.deepMode),
      forceTakeover: Boolean(input.forceTakeover),
      triggerMessage: null,
      systemPrompt: 'sys',
      userPayload: {threadId: input.threadId},
      schema: {},
      prefixMode: 'inline',
      rulesTruncated: false,
      shortened: false,
    },
  };
}

function makeSuggestion(
  input: Pick<ChatSuggestCommitRequest, 'threadId' | 'userIntent'>,
  id = `sug-${input.threadId}`,
): ChatSuggestionRecord {
  return {
    id,
    threadId: input.threadId,
    triggerMessageId: null,
    userIntent: input.userIntent ?? '',
    targetLang: 'en',
    adoptedIndex: null,
    provider: 'codex',
    createdAt: '2026-12-31T04:00:00Z',
    suggestions: [
      {
        strategy: '直接报价',
        foreignText: `Reply for ${input.threadId}: ${input.userIntent}`,
        chineseMeaning: `回复 ${input.threadId}`,
      },
    ],
  };
}

test('PAUL-45: Customer A keeps generating across switch to B, B runs independently, and A commits in background', async () => {
  const runGates = new Map<string, ReturnType<typeof deferred<BotChatSuggestResult>>>();
  const committed: ChatSuggestCommitRequest[] = [];
  const written: Array<{suggestion: ChatSuggestionRecord; scopeKey?: string}> = [];
  const cancelledRunIds: string[] = [];
  let opSeq = 0;

  const store = createChatSuggestStore({
    hasChatSuggestSupport: () => true,
    prepareChatSuggestions: async input => makePrepared(input),
    runChatSuggest: async (input: BotChatSuggestInput) => {
      const gate = deferred<BotChatSuggestResult>();
      runGates.set(input.runId ?? 'unknown', gate);
      return gate.promise;
    },
    cancelChatSuggest: async runId => {
      cancelledRunIds.push(runId);
      runGates.get(runId)?.resolve({
        ok: false,
        runId,
        provider: 'codex',
        model: 'gpt-5.4',
        accountId: null,
        cancelled: true,
        error: '已取消生成',
      });
      return {ok: true, cancelled: true};
    },
    commitChatSuggestions: async input => {
      committed.push(input);
      return makeSuggestion(input);
    },
    commitSuggestionWrite: (suggestion, scopeKey) => {
      written.push({suggestion, scopeKey});
    },
    generateOperationId: () => `copilot:run-${++opSeq}`,
  });

  store.syncSession('user-1:comp-1');
  store.updateIntent('thr-a', '报 FOB 价格并问数量');
  const promiseA = store.startGeneration({
    sessionScopeKey: 'user-1:comp-1',
    chatWriteScopeKey: 'user-1:admin',
    threadId: 'thr-a',
    customerId: 'cust-a',
    companyId: 'comp-1',
  });

  // Immediately after starting A, prompt is cleared from composer and held in pendingIntent.
  let draftA = getSuggestionDraft(store.getSnapshot().drafts, 'thr-a');
  assert.equal(draftA.generating, true);
  assert.equal(draftA.intent, '');
  assert.equal(draftA.pendingIntent, '报 FOB 价格并问数量');
  assert.equal(store.hasActiveRun('thr-a'), true);

  // Switch to Customer B and start an independent suggestion run on B.
  store.updateIntent('thr-b', '确认样品快递地址');
  const promiseB = store.startGeneration({
    sessionScopeKey: 'user-1:comp-1',
    chatWriteScopeKey: 'user-1:admin',
    threadId: 'thr-b',
    customerId: 'cust-b',
    companyId: 'comp-1',
  });

  // Wait a microtask so both prepare calls advance into runChatSuggest.
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(store.activeRunCount(), 2);
  assert.equal(cancelledRunIds.length, 0);
  assert.equal(getSuggestionDraft(store.getSnapshot().drafts, 'thr-a').generating, true);
  assert.equal(getSuggestionDraft(store.getSnapshot().drafts, 'thr-a').intent, '');
  assert.equal(getSuggestionDraft(store.getSnapshot().drafts, 'thr-b').generating, true);

  // Finish A in background while user is viewing B.
  runGates.get('copilot:run-1')?.resolve({
    ok: true,
    runId: 'copilot:run-1',
    provider: 'codex',
    model: 'gpt-5.4',
    accountId: null,
    rawReply: {suggestions: []},
    error: '',
  });
  const resultA = await promiseA;

  assert.ok(resultA);
  assert.equal(resultA.threadId, 'thr-a');
  assert.equal(committed.length, 1);
  assert.equal(committed[0].threadId, 'thr-a');
  assert.equal(written.length, 1);
  assert.equal(written[0].suggestion.threadId, 'thr-a');
  assert.equal(written[0].scopeKey, 'user-1:admin');

  draftA = getSuggestionDraft(store.getSnapshot().drafts, 'thr-a');
  assert.equal(draftA.generating, false);
  assert.equal(draftA.pendingIntent, '');
  assert.equal(draftA.intent, '');
  assert.equal(draftA.error, '');
  // B is still running undisturbed.
  assert.equal(getSuggestionDraft(store.getSnapshot().drafts, 'thr-b').generating, true);
  assert.equal(store.hasActiveRun('thr-b'), true);

  // Now finish B as well.
  runGates.get('copilot:run-2')?.resolve({
    ok: true,
    runId: 'copilot:run-2',
    provider: 'codex',
    model: 'gpt-5.4',
    accountId: null,
    rawReply: {suggestions: []},
    error: '',
  });
  const resultB = await promiseB;
  assert.equal(resultB?.threadId, 'thr-b');
  assert.equal(committed.length, 2);
  assert.equal(store.activeRunCount(), 0);
});

test('PAUL-45: background run finishes & commits while ChatPage is unmounted, and remounting with same session preserves state', async () => {
  const runGate = deferred<BotChatSuggestResult>();
  const committed: ChatSuggestCommitRequest[] = [];
  const written: ChatSuggestionRecord[] = [];
  let mounted = true;
  const notices: string[] = [];

  const store = createChatSuggestStore({
    hasChatSuggestSupport: () => true,
    prepareChatSuggestions: async input => makePrepared(input),
    runChatSuggest: async () => runGate.promise,
    cancelChatSuggest: async () => ({ok: true, cancelled: true}),
    commitChatSuggestions: async input => {
      committed.push(input);
      return makeSuggestion(input, 'sug-bg-1');
    },
    commitSuggestionWrite: suggestion => {
      written.push(suggestion);
    },
    generateOperationId: () => 'copilot:unmount-1',
  });

  store.syncSession('user-1:comp-1');
  store.updateIntent('thr-a', '切页后台生成测试');
  const runPromise = store.startGeneration({
    sessionScopeKey: 'user-1:comp-1',
    threadId: 'thr-a',
    customerId: 'cust-a',
    companyId: 'comp-1',
    onNotify: msg => {
      if (mounted) notices.push(msg.text);
    },
  });
  await Promise.resolve();

  // Simulate navigating to /overview (ChatPage unmounts).
  mounted = false;
  assert.equal(store.hasActiveRun('thr-a'), true);

  // Run finishes while unmounted.
  runGate.resolve({
    ok: true,
    runId: 'copilot:unmount-1',
    provider: 'codex',
    model: 'gpt-5.4',
    accountId: null,
    switchedAccountNotice: '已自动切换账号',
    rawReply: {suggestions: []},
    error: '',
  });
  const saved = await runPromise;

  assert.equal(saved?.id, 'sug-bg-1');
  assert.equal(committed.length, 1);
  assert.equal(written.length, 1);
  assert.equal(written[0].id, 'sug-bg-1');
  assert.deepEqual(notices, []);

  // Remount ChatPage with same sessionScopeKey: syncSession must be a no-op (does not wipe drafts or modes).
  store.syncSession('user-1:comp-1');
  const draftA = getSuggestionDraft(store.getSnapshot().drafts, 'thr-a');
  assert.equal(draftA.generating, false);
  assert.equal(draftA.intent, '');
  assert.equal(draftA.pendingIntent, '');
  assert.equal(draftA.error, '');
});

test('PAUL-45: explicit user Stop on Customer A aborts only A and restores pendingIntent, without affecting B', async () => {
  const runGates = new Map<string, ReturnType<typeof deferred<BotChatSuggestResult>>>();
  const cancelledRunIds: string[] = [];
  let opSeq = 0;

  const store = createChatSuggestStore({
    hasChatSuggestSupport: () => true,
    prepareChatSuggestions: async input => makePrepared(input),
    runChatSuggest: async input => {
      const gate = deferred<BotChatSuggestResult>();
      runGates.set(input.runId ?? 'unknown', gate);
      return gate.promise;
    },
    cancelChatSuggest: async runId => {
      cancelledRunIds.push(runId);
      runGates.get(runId)?.resolve({
        ok: false,
        runId,
        provider: 'codex',
        model: 'gpt-5.4',
        accountId: null,
        cancelled: true,
        error: '已取消生成',
      });
      return {ok: true, cancelled: true};
    },
    commitChatSuggestions: async input => makeSuggestion(input),
    commitSuggestionWrite: () => {},
    generateOperationId: () => `copilot:stop-${++opSeq}`,
  });

  store.syncSession('user-1:comp-1');
  store.updateIntent('thr-a', '原意图 A');
  const promiseA = store.startGeneration({
    sessionScopeKey: 'user-1:comp-1',
    threadId: 'thr-a',
    customerId: 'cust-a',
    companyId: 'comp-1',
  });
  store.updateIntent('thr-b', '原意图 B');
  const promiseB = store.startGeneration({
    sessionScopeKey: 'user-1:comp-1',
    threadId: 'thr-b',
    customerId: 'cust-b',
    companyId: 'comp-1',
  });

  await Promise.resolve();
  await Promise.resolve();

  // Explicit Stop on A only.
  store.cancelThread('thr-a');
  const resultA = await promiseA;

  assert.equal(resultA, null);
  assert.deepEqual(cancelledRunIds, ['copilot:stop-1']);
  const draftA = getSuggestionDraft(store.getSnapshot().drafts, 'thr-a');
  assert.equal(draftA.generating, false);
  assert.equal(draftA.pendingIntent, '');
  assert.equal(draftA.intent, '原意图 A');

  // B must remain running unaffected.
  assert.equal(store.hasActiveRun('thr-b'), true);
  assert.equal(getSuggestionDraft(store.getSnapshot().drafts, 'thr-b').generating, true);

  runGates.get('copilot:stop-2')?.resolve({
    ok: true,
    runId: 'copilot:stop-2',
    provider: 'codex',
    model: 'gpt-5.4',
    accountId: null,
    rawReply: {suggestions: []},
    error: '',
  });
  const resultB = await promiseB;
  assert.equal(resultB?.threadId, 'thr-b');
});

test('PAUL-45: sessionScopeKey change aborts all in-flight runs and resets drafts and mode memory', async () => {
  const runGates = new Map<string, ReturnType<typeof deferred<BotChatSuggestResult>>>();
  const cancelledRunIds: string[] = [];
  let opSeq = 0;

  const store = createChatSuggestStore({
    hasChatSuggestSupport: () => true,
    prepareChatSuggestions: async input => makePrepared(input),
    runChatSuggest: async input => {
      const gate = deferred<BotChatSuggestResult>();
      runGates.set(input.runId ?? 'unknown', gate);
      return gate.promise;
    },
    cancelChatSuggest: async runId => {
      cancelledRunIds.push(runId);
      runGates.get(runId)?.resolve({
        ok: false,
        runId,
        provider: 'codex',
        model: 'gpt-5.4',
        accountId: null,
        cancelled: true,
        error: '已取消生成',
      });
      return {ok: true, cancelled: true};
    },
    commitChatSuggestions: async input => makeSuggestion(input),
    commitSuggestionWrite: () => {},
    generateOperationId: () => `copilot:sess-${++opSeq}`,
  });

  store.syncSession('user-1:comp-1');
  store.setMode('chat:thr-a', 'chat', 'user-1:comp-1');
  store.updateIntent('thr-a', '租户 1 机密草稿');
  const pA = store.startGeneration({
    sessionScopeKey: 'user-1:comp-1',
    threadId: 'thr-a',
    customerId: 'cust-a',
    companyId: 'comp-1',
  });
  store.updateIntent('thr-b', '租户 1 草稿 B');
  const pB = store.startGeneration({
    sessionScopeKey: 'user-1:comp-1',
    threadId: 'thr-b',
    customerId: 'cust-b',
    companyId: 'comp-1',
  });
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(store.getMode('chat:thr-a', 'user-1:comp-1'), 'chat');
  assert.equal(store.activeRunCount(), 2);

  // Switch company / tenant.
  store.syncSession('user-1:comp-2');
  const [resA, resB] = await Promise.all([pA, pB]);

  assert.equal(resA, null);
  assert.equal(resB, null);
  assert.deepEqual(cancelledRunIds.sort(), ['copilot:sess-1', 'copilot:sess-2']);
  assert.equal(store.activeRunCount(), 0);
  assert.deepEqual(store.getSnapshot().drafts, {});
  assert.deepEqual(store.getSnapshot().modeByScope, {});
  assert.equal(store.getMode('chat:thr-a', 'user-1:comp-2'), 'suggest');
});

test('PAUL-45: per-storageScopeKey mode persists across remounts, isolates scopes, and resets on logout', () => {
  const store = createChatSuggestStore();
  store.syncSession('user-1:comp-1');

  assert.equal(store.getMode('chat:thr-a', 'user-1:comp-1'), 'suggest');
  store.setMode('chat:thr-a', 'chat', 'user-1:comp-1');
  assert.equal(store.getMode('chat:thr-a', 'user-1:comp-1'), 'chat');
  assert.equal(store.getMode('chat:thr-b', 'user-1:comp-1'), 'suggest');

  // Same session sync (e.g. remounting ChatPage after /overview) preserves mode.
  store.syncSession('user-1:comp-1');
  assert.equal(store.getMode('chat:thr-a', 'user-1:comp-1'), 'chat');
  // Reading with mismatched session returns default 'suggest' (no flash).
  assert.equal(store.getMode('chat:thr-a', 'user-2:comp-1'), 'suggest');

  // Logout / empty session wipes mode memory.
  store.syncSession('');
  assert.equal(store.getMode('chat:thr-a'), 'suggest');
  assert.deepEqual(store.getSnapshot().modeByScope, {});
});

test('PAUL-45: commit 409 conflict records visible error + restores intent, and rebinding invalidates only target thread', async () => {
  const runGates = new Map<string, ReturnType<typeof deferred<BotChatSuggestResult>>>();
  const conflictThreads: string[] = [];
  const cancelledRunIds: string[] = [];
  let opSeq = 0;

  const store = createChatSuggestStore({
    hasChatSuggestSupport: () => true,
    prepareChatSuggestions: async input => makePrepared(input),
    runChatSuggest: async input => {
      const gate = deferred<BotChatSuggestResult>();
      runGates.set(input.runId ?? 'unknown', gate);
      return gate.promise;
    },
    cancelChatSuggest: async runId => {
      cancelledRunIds.push(runId);
      runGates.get(runId)?.resolve({
        ok: false,
        runId,
        provider: 'codex',
        model: 'gpt-5.4',
        accountId: null,
        cancelled: true,
        error: '已取消生成',
      });
      return {ok: true, cancelled: true};
    },
    commitChatSuggestions: async input => {
      if (input.threadId === 'thr-a') {
        throw new ChatApiError(409, '会话关联已更改，请重新生成');
      }
      return makeSuggestion(input);
    },
    commitSuggestionWrite: () => {},
    generateOperationId: () => `copilot:err-${++opSeq}`,
  });

  store.syncSession('user-1:comp-1');
  store.updateIntent('thr-a', '冲突测试草稿');
  const pA = store.startGeneration({
    sessionScopeKey: 'user-1:comp-1',
    threadId: 'thr-a',
    customerId: 'cust-a',
    companyId: 'comp-1',
    onBindingConflict: id => conflictThreads.push(id),
  });
  store.updateIntent('thr-b', '正常线程 B');
  const pB = store.startGeneration({
    sessionScopeKey: 'user-1:comp-1',
    threadId: 'thr-b',
    customerId: 'cust-b',
    companyId: 'comp-1',
  });
  await Promise.resolve();
  await Promise.resolve();

  // Rebinding thr-b to a different customer cancels ONLY thr-b, never thr-a.
  store.invalidateThreadIfBindingChanged('thr-b', 'cust-b-new', 'comp-1');
  assert.equal(await pB, null);
  assert.deepEqual(cancelledRunIds, ['copilot:err-2']);
  assert.equal(store.hasActiveRun('thr-a'), true);

  // thr-a finishes LLM call and hits 409 on commit -> records visible error & failedIntent.
  runGates.get('copilot:err-1')?.resolve({
    ok: true,
    runId: 'copilot:err-1',
    provider: 'codex',
    model: 'gpt-5.4',
    accountId: null,
    rawReply: {suggestions: []},
    error: '',
  });
  assert.equal(await pA, null);

  const draftA = getSuggestionDraft(store.getSnapshot().drafts, 'thr-a');
  assert.equal(draftA.generating, false);
  assert.equal(draftA.error, '会话关联已更改，请重新生成');
  assert.equal(draftA.errorStatus, 409);
  assert.equal(draftA.failedIntent, '冲突测试草稿');
  assert.equal(draftA.intent, '冲突测试草稿');
  assert.deepEqual(conflictThreads, ['thr-a']);
});

test('PAUL-45: company switch event while ChatPage is unmounted immediately aborts in-flight runs and resets store', async () => {
  const runGate = deferred<BotChatSuggestResult>();
  const cancelledRunIds: string[] = [];
  const committed: ChatSuggestCommitRequest[] = [];
  const events = new EventTarget();

  const store = createChatSuggestStore({
    hasChatSuggestSupport: () => true,
    prepareChatSuggestions: async input => makePrepared(input),
    runChatSuggest: async () => runGate.promise,
    cancelChatSuggest: async runId => {
      cancelledRunIds.push(runId);
      runGate.resolve({
        ok: false,
        runId,
        provider: 'codex',
        model: 'gpt-5.4',
        accountId: null,
        cancelled: true,
        error: '已取消生成',
      });
      return {ok: true, cancelled: true};
    },
    commitChatSuggestions: async input => {
      committed.push(input);
      return makeSuggestion(input);
    },
    commitSuggestionWrite: () => {},
    generateOperationId: () => 'copilot:company-switch-1',
  });
  const unbind = bindChatSuggestResetEvents(events, store);

  try {
    store.syncSession('user-1:comp-1');
    store.setMode('chat:thr-a', 'chat', 'user-1:comp-1');
    store.updateIntent('thr-a', '公司 A 未完成请求');
    const runPromise = store.startGeneration({
      sessionScopeKey: 'user-1:comp-1',
      threadId: 'thr-a',
      customerId: 'cust-a',
      companyId: 'comp-1',
    });
    await Promise.resolve();
    assert.equal(store.hasActiveRun('thr-a'), true);
    assert.equal(store.getMode('chat:thr-a', 'user-1:comp-1'), 'chat');

    // Simulate user switching company from /overview via App.tsx choose(id) while ChatPage is unmounted.
    events.dispatchEvent(new Event(CURRENT_COMPANY_CHANGED_EVENT));
    assert.equal(await runPromise, null);
    assert.deepEqual(cancelledRunIds, ['copilot:company-switch-1']);
    assert.equal(committed.length, 0);
    assert.equal(store.activeRunCount(), 0);
    assert.deepEqual(store.getSnapshot().drafts, {});
    assert.deepEqual(store.getSnapshot().modeByScope, {});
    assert.equal(store.getMode('chat:thr-a', 'user-1:comp-2'), 'suggest');
  } finally {
    unbind();
  }
});

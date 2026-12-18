import assert from 'node:assert/strict';
import test from 'node:test';
import type {ChatThread, WaAccount} from '../chat-types.ts';
import {
  clearChatSessionState,
  fetchChatAccounts,
  getAccountWriteRecords,
  getAccountWriteVersion,
  getThreadWriteRecords,
  getThreadWriteVersion,
  linkThreadCustomer,
  subscribeChatWrites,
  syncChatSessionScope,
  updateWaAccountStatus,
  type ChatWriteEvent,
} from './chat-client.ts';
import {
  accountStatusToast,
  canLoadMoreThreads,
  canSubmitLinkModal,
  customerLinkToast,
  reconcileAccountsSnapshot,
  reconcileLinkModalTarget,
  reconcileThreadListSnapshot,
  reconcileThreadSnapshot,
  shouldApplyMessagesResponse,
  shouldApplyThreadPage,
  shouldScrollMessagesToBottom,
  type AccountWriteRecord,
  type ThreadWriteRecord,
} from './chat-state.ts';

function makeAccount(overrides: Partial<WaAccount> = {}): WaAccount {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    memberId: '00000000-0000-4000-8000-000000000010',
    memberName: 'Member',
    waJid: '11445566@c.us',
    displayPhone: '123456',
    label: 'Origin',
    status: 'pending',
    lastCursor: 0,
    lastSeenAt: null,
    createdAt: '2026-12-10T08:00:00Z',
    updatedAt: '2026-12-10T08:00:00Z',
    ...overrides,
  };
}

function makeThread(overrides: Partial<ChatThread> = {}): ChatThread {
  return {
    id: '00000000-0000-4000-8000-000000000003',
    waAccountId: '00000000-0000-4000-8000-000000000001',
    memberId: '00000000-0000-4000-8000-000000000010',
    memberName: 'Member',
    peerJid: '84900000001@s.whatsapp.net',
    peerPhone: '+84 900000001',
    peerName: 'Alpha',
    isGroup: false,
    customerId: null,
    customer: null,
    customerCandidates: [],
    detectedLang: 'vi',
    lastMessageAt: '2026-12-17T01:00:00Z',
    lastDirection: 'in',
    lastPreview: 'hello',
    needsReply: false,
    messageCount: 10,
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

test('B1: link modal closes and blocks submit when delayed filter switches active thread from Alpha to Beta', () => {
  const alpha = makeThread({id: '00000000-0000-4000-8000-000000000003', peerName: 'Alpha'});
  const beta = makeThread({id: '00000000-0000-4000-8000-000000000004', peerName: 'Beta', needsReply: true});

  // Modal opens locked onto Alpha while Alpha is selected.
  assert.equal(reconcileLinkModalTarget(alpha, alpha.id)?.id, alpha.id);
  assert.equal(canSubmitLinkModal(alpha, alpha.id, alpha.id), true);

  // Delayed filter returns only Beta, switching selectedThreadId to Beta.
  assert.equal(reconcileLinkModalTarget(alpha, beta.id), null);
  // Even if submit races before React flushes modal close, neither Alpha nor Beta can submit.
  assert.equal(canSubmitLinkModal(alpha, alpha.id, beta.id), false);
  assert.equal(canSubmitLinkModal(alpha, beta.id, beta.id), false);
  assert.equal(canSubmitLinkModal(null, beta.id, beta.id), false);
});

test('B2: updateWaAccountStatus coalesces identical in-flight writes and rejects conflicting reverse status', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{url: string; body: unknown}> = [];
  const firstResponse = deferred<Response>();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({url: String(input), body: init?.body ? JSON.parse(String(init.body)) : null});
    return firstResponse.promise;
  }) as typeof fetch;

  try {
    const accountId = '00000000-0000-4000-8000-000000000099';
    const approve1 = updateWaAccountStatus(accountId, 'active');
    const approve2 = updateWaAccountStatus(accountId, 'active');
    assert.equal(calls.length, 1);

    // Simulate navigating away and back, then clicking Disable while Approve is still in flight.
    await assert.rejects(
      () => updateWaAccountStatus(accountId, 'disabled'),
      /上一步操作尚未完成，请稍后刷新重试/,
    );
    assert.equal(calls.length, 1);

    const activeAccount = makeAccount({id: accountId, status: 'active'});
    firstResponse.resolve(new Response(JSON.stringify({account: activeAccount}), {status: 200}));
    const [res1, res2] = await Promise.all([approve1, approve2]);
    assert.equal(res1.status, 'active');
    assert.equal(res2.status, 'active');
    assert.deepEqual(accountStatusToast(res1), {text: '账号已启用', kind: 'success'});
    assert.deepEqual(accountStatusToast({status: 'disabled'}), {text: '账号已停用', kind: 'success'});
    assert.deepEqual(accountStatusToast({status: 'pending'}), {text: '账号当前状态：待审批', kind: 'info'});

    // After first request completes, a subsequent reverse write succeeds normally.
    const disabledAccount = makeAccount({id: accountId, status: 'disabled'});
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({url: String(input), body: init?.body ? JSON.parse(String(init.body)) : null});
      return new Response(JSON.stringify({account: disabledAccount}), {status: 200});
    }) as typeof fetch;
    const res3 = await updateWaAccountStatus(accountId, 'disabled');
    assert.equal(res3.status, 'disabled');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].body, {status: 'disabled'});
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('B2: linkThreadCustomer coalesces identical customerId and rejects conflicting link/unlink while in flight', async () => {
  const originalFetch = globalThis.fetch;
  const calls: Array<{url: string; body: unknown}> = [];
  const firstResponse = deferred<Response>();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({url: String(input), body: init?.body ? JSON.parse(String(init.body)) : null});
    return firstResponse.promise;
  }) as typeof fetch;

  try {
    const threadId = '00000000-0000-4000-8000-000000000088';
    const linkA1 = linkThreadCustomer(threadId, 'cust-A');
    const linkA2 = linkThreadCustomer(threadId, 'cust-A');
    assert.equal(calls.length, 1);

    await assert.rejects(
      () => linkThreadCustomer(threadId, 'cust-B'),
      /上一步操作尚未完成，请稍后刷新重试/,
    );
    await assert.rejects(
      () => linkThreadCustomer(threadId, null),
      /上一步操作尚未完成，请稍后刷新重试/,
    );
    assert.equal(calls.length, 1);

    const linkedThread = makeThread({
      id: threadId,
      customerId: 'cust-A',
      customer: {id: 'cust-A', name: 'Buyer A', phone: '', contact: ''},
    });
    firstResponse.resolve(new Response(JSON.stringify({thread: linkedThread}), {status: 200}));
    const [r1, r2] = await Promise.all([linkA1, linkA2]);
    assert.equal(r1.customerId, 'cust-A');
    assert.equal(r2.customerId, 'cust-A');
    assert.deepEqual(customerLinkToast(r1), {text: '已关联客户', kind: 'success'});
    assert.deepEqual(customerLinkToast({customerId: null}), {text: '已解除客户关联', kind: 'success'});
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('B3: stale GET snapshots started before POST completion never overwrite newer approval or customer link', () => {
  // Path 1: GET /messages started at readVersion=0, POST /link-customer succeeded at version=1.
  const staleThread = makeThread({id: 'thr-alpha', customerId: null, customer: null});
  const linkedThread = makeThread({
    id: 'thr-alpha',
    customerId: 'cust-sample',
    customer: {id: 'cust-sample', name: 'SampleBuyer', phone: '+84 900', contact: 'Lin'},
    customerCandidates: [],
  });
  const threadWrites = new Map<string, ThreadWriteRecord>([
    ['thr-alpha', {version: 1, thread: linkedThread}],
  ]);

  const reconciledFromStale = reconcileThreadSnapshot(staleThread, 0, threadWrites);
  assert.equal(reconciledFromStale.customerId, 'cust-sample');
  assert.equal(reconciledFromStale.customer?.name, 'SampleBuyer');
  assert.equal(reconcileThreadListSnapshot([staleThread], 0, threadWrites)[0].customerId, 'cust-sample');

  // Fresh GET started at readVersion=1 (after POST) is allowed to reflect later server changes.
  const unlinkedLater = makeThread({id: 'thr-alpha', customerId: null, customer: null});
  assert.equal(reconcileThreadSnapshot(unlinkedLater, 1, threadWrites).customerId, null);

  // Path 2: GET /accounts started at readVersion=0, POST /accounts/:id/status succeeded at version=1.
  const stalePending = makeAccount({id: 'acc-1', status: 'pending'});
  const disabledAfterPost = makeAccount({id: 'acc-1', status: 'disabled'});
  const otherAccount = makeAccount({id: 'acc-2', status: 'active', waJid: '998877@c.us'});
  const accountWrites = new Map<string, AccountWriteRecord>([
    ['acc-1', {version: 1, account: disabledAfterPost}],
  ]);

  const reconciledAccounts = reconcileAccountsSnapshot([stalePending, otherAccount], 0, accountWrites);
  assert.equal(reconciledAccounts[0].status, 'disabled');
  assert.equal(reconciledAccounts[1].status, 'active');

  // Fresh GET started after POST (readVersion=1) applies cleanly.
  const reenabledLater = makeAccount({id: 'acc-1', status: 'active'});
  assert.equal(reconcileAccountsSnapshot([reenabledLater], 1, accountWrites)[0].status, 'active');
});

test('B3 cross-mount: Instance 1 unlink -> unmount -> Instance 2 stale GET messages -> POST finishes -> fresh list -> late messages never roll back', async () => {
  const originalFetch = globalThis.fetch;
  const scopeKey = 'admin-1:admin';
  clearChatSessionState();
  syncChatSessionScope(scopeKey);

  const alphaId = '00000000-0000-4000-8000-000000000003';
  const linkedAlpha = makeThread({
    id: alphaId,
    peerName: 'Alpha',
    needsReply: true,
    customerId: 'cust-sample',
    customer: {id: 'cust-sample', name: 'SampleBuyer', phone: '+84 900', contact: 'Buyer'},
  });
  const unlinkedAlpha = makeThread({
    id: alphaId,
    peerName: 'Alpha',
    needsReply: true,
    customerId: null,
    customer: null,
  });

  const unlinkResponse = deferred<Response>();
  globalThis.fetch = (async () => unlinkResponse.promise) as typeof fetch;

  try {
    // 1. Instance 1 starts unlink POST, then unmounts.
    const instance1Post = linkThreadCustomer(alphaId, null, scopeKey);

    // 2. Instance 2 mounts under the same session scope, subscribes to writes,
    //    and starts GET /messages capturing startedAtVersion = 0.
    const broadcastEvents: ChatWriteEvent[] = [];
    const unsubscribe = subscribeChatWrites(scopeKey, event => broadcastEvents.push(event));
    const lateMessagesStartedAtVersion = getThreadWriteVersion(scopeKey);
    assert.equal(lateMessagesStartedAtVersion, 0);

    // 3. Instance 1's unlink POST resolves while Instance 2 is mounted.
    unlinkResponse.resolve(new Response(JSON.stringify({thread: unlinkedAlpha}), {status: 200}));
    const postResult = await instance1Post;
    assert.equal(postResult.customerId, null);
    assert.equal(broadcastEvents.length, 1);
    assert.equal(broadcastEvents[0].kind, 'thread');
    assert.equal(getThreadWriteVersion(scopeKey), 1);

    // 4. Fresh filtered list starts at version 1 and resolves with unlinked Alpha.
    const freshListStartedAtVersion = getThreadWriteVersion(scopeKey);
    const freshList = reconcileThreadListSnapshot(
      [unlinkedAlpha],
      freshListStartedAtVersion,
      getThreadWriteRecords(scopeKey),
    );
    assert.equal(freshList[0].customerId, null);

    // 5. Late GET /messages started at version 0 finally returns stale SampleBuyer snapshot.
    const reconciledLate = reconcileThreadSnapshot(
      linkedAlpha,
      lateMessagesStartedAtVersion,
      getThreadWriteRecords(scopeKey),
    );
    assert.equal(reconciledLate.customerId, null);
    assert.equal(reconciledLate.customer, null);

    // 6. Switching login user clears previous session writes so no data leaks across users.
    syncChatSessionScope('member-2:member');
    assert.equal(getThreadWriteVersion('member-2:member'), 0);
    assert.equal(getThreadWriteRecords('member-2:member').size, 0);
    assert.equal(getAccountWriteVersion('member-2:member'), 0);
    assert.equal(getAccountWriteRecords('member-2:member').size, 0);

    unsubscribe();
  } finally {
    globalThis.fetch = originalFetch;
    clearChatSessionState();
  }
});

test('B4: thread pagination blocks load-more during filter reload and drops stale epoch responses', () => {
  const pageEpoch1 = {
    epoch: 1,
    filter: {needsReply: false},
    offset: 100,
    hasMore: true,
  };
  assert.equal(
    canLoadMoreThreads({
      threadsLoading: false,
      loadingMoreThreads: false,
      committedPage: pageEpoch1,
      currentEpoch: 1,
    }),
    true,
  );

  // Switching to needsReply increments epoch to 2, sets threadsLoading=true, and clears committedPage.
  assert.equal(
    canLoadMoreThreads({
      threadsLoading: true,
      loadingMoreThreads: false,
      committedPage: pageEpoch1,
      currentEpoch: 2,
    }),
    false,
  );
  assert.equal(
    canLoadMoreThreads({
      threadsLoading: true,
      loadingMoreThreads: false,
      committedPage: null,
      currentEpoch: 2,
    }),
    false,
  );

  // Delayed epoch-1 load-more response must be discarded once epoch moves to 2.
  assert.equal(shouldApplyThreadPage(1, 2, false), false);
  assert.equal(shouldApplyThreadPage(2, 2, true), false);
  assert.equal(shouldApplyThreadPage(2, 2, false), true);
});

test('B5: same-thread refresh increments messages epoch so delayed older page cannot splice gaps', () => {
  const threadId = 'thr-alpha';
  // Request started in epoch 1 (offset=100), then user refreshed same thread (epoch becomes 2).
  assert.equal(
    shouldApplyMessagesResponse({
      requestEpoch: 1,
      currentEpoch: 2,
      requestThreadId: threadId,
      currentThreadId: threadId,
      aborted: false,
    }),
    false,
  );
  // Aborted or switched-thread responses are also rejected.
  assert.equal(
    shouldApplyMessagesResponse({
      requestEpoch: 2,
      currentEpoch: 2,
      requestThreadId: threadId,
      currentThreadId: threadId,
      aborted: true,
    }),
    false,
  );
  assert.equal(
    shouldApplyMessagesResponse({
      requestEpoch: 2,
      currentEpoch: 2,
      requestThreadId: threadId,
      currentThreadId: 'thr-beta',
      aborted: false,
    }),
    false,
  );
  // Matching epoch + thread + not aborted applies.
  assert.equal(
    shouldApplyMessagesResponse({
      requestEpoch: 2,
      currentEpoch: 2,
      requestThreadId: threadId,
      currentThreadId: threadId,
      aborted: false,
    }),
    true,
  );
});

test('NIT 3: narrow viewport waits until message pane is visible before consuming initial scroll-to-bottom', () => {
  // While mobile pane is display:none (clientHeight=0), do NOT consume scrollToBottom.
  assert.equal(
    shouldScrollMessagesToBottom({
      pendingBottomScroll: true,
      messagesLoading: false,
      containerClientHeight: 0,
    }),
    false,
  );
  // Still loading -> wait.
  assert.equal(
    shouldScrollMessagesToBottom({
      pendingBottomScroll: true,
      messagesLoading: true,
      containerClientHeight: 497,
    }),
    false,
  );
  // Once user opens the thread on mobile (clientHeight=497) and messages finished loading -> scroll!
  assert.equal(
    shouldScrollMessagesToBottom({
      pendingBottomScroll: true,
      messagesLoading: false,
      containerClientHeight: 497,
    }),
    true,
  );
});

test('fetchChatAccounts passes optional platform query param cleanly', async () => {
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(JSON.stringify({accounts: []}), {status: 200});
  }) as typeof fetch;

  try {
    await fetchChatAccounts();
    await fetchChatAccounts(undefined, 'whatsapp');
    await fetchChatAccounts(undefined, 'zalo');
    assert.deepEqual(urls, [
      '/api/chat/accounts',
      '/api/chat/accounts?platform=whatsapp',
      '/api/chat/accounts?platform=zalo',
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

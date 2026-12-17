import assert from 'node:assert/strict';
import test from 'node:test';
import type {ChatMessage, ChatThread, ChatTranslateResponse} from '../chat-types.ts';
import {
  clearChatSessionState,
  isAbortError,
  syncChatSessionScope,
  translateChatDraft,
  translateChatMessage,
} from './chat-client.ts';
import {
  applyDetectedLangToThread,
  applyDetectedLangToThreads,
  applyDraftTranslationError,
  applyDraftTranslationResult,
  applyMessageTranslationToList,
  cancelDraftTranslation,
  clearDraftText,
  effectiveDraftTargetLang,
  finishMessageTranslationError,
  finishMessageTranslationSuccess,
  getThreadDraft,
  isPendingBarCollapsed,
  reconcileDraftDefaultTargetLang,
  resolveEffectiveThread,
  shouldApplyCopyOutcome,
  shouldApplyMessageTranslation,
  startDraftTranslation,
  startMessageTranslation,
  updateDraftTargetLang,
  updateDraftText,
  visibleDraftResult,
  type CopyActionToken,
  type DraftStore,
  type MessageTranslationMap,
} from './chat-translate-state.ts';
import {resolveDefaultTargetLang} from './chat-utils.ts';

function makeThread(overrides: Partial<ChatThread> = {}): ChatThread {
  return {
    id: 'thr-1',
    waAccountId: 'acc-1',
    memberId: 'mem-1',
    memberName: '张三',
    peerJid: '84900000001@s.whatsapp.net',
    peerPhone: '+84 900000001',
    peerName: 'Alpha',
    isGroup: false,
    customerId: null,
    customer: null,
    customerCandidates: [],
    detectedLang: '',
    lastMessageAt: '2026-12-17T01:00:00Z',
    lastDirection: 'in',
    lastPreview: 'hello',
    needsReply: true,
    messageCount: 2,
    ...overrides,
  };
}

function makeMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'msg-1',
    waAccountId: 'acc-1',
    threadId: 'thr-1',
    externalMsgId: 'ext-1',
    canonicalKey: null,
    direction: 'in',
    msgType: 'chat',
    bodyText: 'Please quote 5000 pcs FOB Ningbo',
    translatedText: '',
    translatedLang: '',
    ack: null,
    sentAt: '2026-12-17T01:00:00Z',
    firstSentAt: null,
    editedAt: null,
    deletedAt: null,
    media: [],
    revisionsCount: 0,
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

test('draft state preserves drafts and valid results per threadId across thread switches', () => {
  let store: DraftStore = {};
  store = updateDraftText(store, 'thr-a', '交期 15 天，FOB 宁波');
  store = updateDraftTargetLang(store, 'thr-a', 'vi');
  const started = startDraftTranslation(store, 'thr-a', 'vi');
  store = started.store;
  store = applyDraftTranslationResult(store, {
    threadId: 'thr-a',
    activeThreadId: 'thr-a',
    requestVersion: started.requestVersion,
    targetLang: 'vi',
    effectiveTargetLang: 'vi',
    response: {
      translatedText: 'Thời gian giao hàng 15 ngày, FOB Ninh Ba',
      backTranslation: '交货期 15 天，宁波离岸价',
      targetLang: 'vi',
      sourceLang: 'zh',
      cached: false,
      provider: 'gemini',
    },
  });

  // Switch to thread B and write a separate draft.
  store = updateDraftText(store, 'thr-b', '单价 0.35 美元');
  assert.equal(getThreadDraft(store, 'thr-b').text, '单价 0.35 美元');
  assert.equal(effectiveDraftTargetLang(getThreadDraft(store, 'thr-b'), 'en'), 'en');

  // Switch back to thread A: draft text, chosen language, and translated result are all preserved.
  const draftA = getThreadDraft(store, 'thr-a');
  assert.equal(draftA.text, '交期 15 天，FOB 宁波');
  assert.equal(effectiveDraftTargetLang(draftA, 'en'), 'vi');
  assert.equal(visibleDraftResult(draftA, 'vi')?.translatedText, 'Thời gian giao hàng 15 ngày, FOB Ninh Ba');
  assert.equal(visibleDraftResult(draftA, 'vi')?.backTranslation, '交货期 15 天，宁波离岸价');
});

test('editing draft text or changing target language immediately clears stale translation result', () => {
  let store: DraftStore = {};
  store = updateDraftText(store, 'thr-a', '单价 1.2 USD');
  const started = startDraftTranslation(store, 'thr-a', 'en');
  store = started.store;
  store = applyDraftTranslationResult(store, {
    threadId: 'thr-a',
    activeThreadId: 'thr-a',
    requestVersion: started.requestVersion,
    targetLang: 'en',
    effectiveTargetLang: 'en',
    response: {
      translatedText: 'Unit price is 1.2 USD',
      backTranslation: '单价 1.2 美元',
      targetLang: 'en',
      sourceLang: 'zh',
      cached: false,
      provider: 'gemini',
    },
  });
  assert.ok(getThreadDraft(store, 'thr-a').result);

  // Editing price from 1.2 to 1.5 must immediately clear stale translation result.
  store = updateDraftText(store, 'thr-a', '单价 1.5 USD');
  assert.equal(getThreadDraft(store, 'thr-a').result, null);
  assert.equal(getThreadDraft(store, 'thr-a').text, '单价 1.5 USD');

  // Translate again, then switch target language -> stale result is cleared too.
  const second = startDraftTranslation(store, 'thr-a', 'en');
  store = applyDraftTranslationResult(second.store, {
    threadId: 'thr-a',
    activeThreadId: 'thr-a',
    requestVersion: second.requestVersion,
    targetLang: 'en',
    effectiveTargetLang: 'en',
    response: {
      translatedText: 'Unit price is 1.5 USD',
      backTranslation: '单价 1.5 美元',
      targetLang: 'en',
      sourceLang: 'zh',
      cached: false,
      provider: 'gemini',
    },
  });
  assert.ok(getThreadDraft(store, 'thr-a').result);
  store = updateDraftTargetLang(store, 'thr-a', 'es');
  assert.equal(getThreadDraft(store, 'thr-a').result, null);
  assert.equal(getThreadDraft(store, 'thr-a').targetLang, 'es');

  // Clearing draft removes text and result while preserving manually selected target language.
  store = clearDraftText(store, 'thr-a');
  assert.equal(getThreadDraft(store, 'thr-a').text, '');
  assert.equal(getThreadDraft(store, 'thr-a').targetLang, 'es');
});

test('delayed draft translation responses after edit or thread switch are rejected by version and activeThreadId', () => {
  let store: DraftStore = {};
  store = updateDraftText(store, 'thr-a', '原价 100 美元');
  const req1 = startDraftTranslation(store, 'thr-a', 'en');
  store = req1.store;
  assert.equal(getThreadDraft(store, 'thr-a').translating, true);

  // Case 1: User edits text while req1 is still in flight.
  store = updateDraftText(store, 'thr-a', '改价 120 美元');
  assert.equal(getThreadDraft(store, 'thr-a').translating, false);

  const staleResponse: ChatTranslateResponse = {
    translatedText: 'Original price 100 USD',
    backTranslation: '原价 100 美元',
    targetLang: 'en',
    sourceLang: 'zh',
    cached: false,
    provider: 'gemini',
  };
  const afterStaleEdit = applyDraftTranslationResult(store, {
    threadId: 'thr-a',
    activeThreadId: 'thr-a',
    requestVersion: req1.requestVersion,
    targetLang: 'en',
    effectiveTargetLang: 'en',
    response: staleResponse,
  });
  assert.equal(afterStaleEdit, store);
  assert.equal(getThreadDraft(afterStaleEdit, 'thr-a').result, null);

  // Case 2: Start req2 on thr-a, then switch to thr-b (cancelling in-flight translation but keeping text).
  const req2 = startDraftTranslation(store, 'thr-a', 'en');
  store = cancelDraftTranslation(req2.store, 'thr-a');
  assert.equal(getThreadDraft(store, 'thr-a').text, '改价 120 美元');
  assert.equal(getThreadDraft(store, 'thr-a').translating, false);

  // Delayed req2 response arrives while activeThreadId is thr-b -> dropped!
  const afterThreadSwitch = applyDraftTranslationResult(store, {
    threadId: 'thr-a',
    activeThreadId: 'thr-b',
    requestVersion: req2.requestVersion,
    targetLang: 'en',
    effectiveTargetLang: 'en',
    response: staleResponse,
  });
  assert.equal(afterThreadSwitch, store);
  assert.equal(getThreadDraft(afterThreadSwitch, 'thr-a').result, null);
  assert.equal(getThreadDraft(afterThreadSwitch, 'thr-b').result, null);

  // Even if user switches back to thr-a before req2 settles, cancelled version still drops it.
  const afterSwitchBack = applyDraftTranslationResult(store, {
    threadId: 'thr-a',
    activeThreadId: 'thr-a',
    requestVersion: req2.requestVersion,
    targetLang: 'en',
    effectiveTargetLang: 'en',
    response: staleResponse,
  });
  assert.equal(afterSwitchBack, store);
  assert.equal(getThreadDraft(afterSwitchBack, 'thr-a').result, null);
});

test('B1: auto-detected language or same-thread refresh invalidates stale default-language draft results & in-flight requests while preserving manual override', () => {
  const enResponse: ChatTranslateResponse = {
    translatedText: 'Hello there',
    backTranslation: '你好',
    targetLang: 'en',
    sourceLang: 'zh',
    cached: false,
    provider: 'gemini',
  };

  // Path 1A (inbound detect while EN draft is IN FLIGHT):
  let thread = makeThread({id: 'thr-a', detectedLang: ''});
  let store: DraftStore = updateDraftText({}, thread.id, '你好');
  const defaultBefore = resolveDefaultTargetLang(thread, null);
  assert.equal(defaultBefore, 'en');
  const inFlightEn = startDraftTranslation(store, thread.id, defaultBefore);
  store = inFlightEn.store;

  // Inbound message translation detects 'vi' before EN draft returns.
  thread = applyDetectedLangToThread(thread, 'vi');
  const defaultAfterDetect = resolveDefaultTargetLang(thread, null);
  assert.equal(defaultAfterDetect, 'vi');
  const recInFlight = reconcileDraftDefaultTargetLang(store, thread.id, defaultAfterDetect);
  assert.equal(recInFlight.invalidated, true);
  store = recInFlight.store;
  assert.equal(getThreadDraft(store, thread.id).text, '你好');
  assert.equal(getThreadDraft(store, thread.id).translating, false);

  // Late EN response arrives -> rejected by both version and effectiveTargetLang!
  const afterLateEn = applyDraftTranslationResult(store, {
    threadId: thread.id,
    activeThreadId: thread.id,
    requestVersion: inFlightEn.requestVersion,
    targetLang: 'en',
    effectiveTargetLang: defaultAfterDetect,
    response: enResponse,
  });
  assert.equal(getThreadDraft(afterLateEn, thread.id).result, null);
  assert.equal(visibleDraftResult(getThreadDraft(afterLateEn, thread.id), 'vi'), null);

  // Path 1B (EN draft finishes FIRST, then inbound detect or refresh changes default to 'vi'):
  let thread2 = makeThread({id: 'thr-b', detectedLang: ''});
  let store2: DraftStore = updateDraftText({}, thread2.id, '你好');
  const doneEn = startDraftTranslation(store2, thread2.id, 'en');
  store2 = applyDraftTranslationResult(doneEn.store, {
    threadId: thread2.id,
    activeThreadId: thread2.id,
    requestVersion: doneEn.requestVersion,
    targetLang: 'en',
    effectiveTargetLang: 'en',
    response: enResponse,
  });
  assert.equal(visibleDraftResult(getThreadDraft(store2, thread2.id), 'en')?.translatedText, 'Hello there');
  // Even before reconcile runs, visibleDraftResult hides mismatched language result!
  assert.equal(visibleDraftResult(getThreadDraft(store2, thread2.id), 'vi'), null);

  // Same-thread refresh returns detectedLang='vi'.
  thread2 = {...thread2, detectedLang: 'vi'};
  const recAfterFinish = reconcileDraftDefaultTargetLang(
    store2,
    thread2.id,
    resolveDefaultTargetLang(thread2, null),
  );
  assert.equal(recAfterFinish.invalidated, true);
  assert.equal(getThreadDraft(recAfterFinish.store, thread2.id).text, '你好');
  assert.equal(getThreadDraft(recAfterFinish.store, thread2.id).result, null);

  // Path 2 (same-thread refresh while EN draft is IN FLIGHT):
  let store3: DraftStore = updateDraftText({}, 'thr-c', '交期 15 天');
  const reqC = startDraftTranslation(store3, 'thr-c', 'en');
  const recRefresh = reconcileDraftDefaultTargetLang(reqC.store, 'thr-c', 'vi');
  assert.equal(recRefresh.invalidated, true);
  assert.equal(getThreadDraft(recRefresh.store, 'thr-c').text, '交期 15 天');
  assert.equal(getThreadDraft(recRefresh.store, 'thr-c').translating, false);
  const lateAfterRefresh = applyDraftTranslationResult(recRefresh.store, {
    threadId: 'thr-c',
    activeThreadId: 'thr-c',
    requestVersion: reqC.requestVersion,
    targetLang: 'en',
    effectiveTargetLang: 'vi',
    response: enResponse,
  });
  assert.equal(getThreadDraft(lateAfterRefresh, 'thr-c').result, null);

  // Path 3 (User manually locked targetLang='fr' -> auto-detect/refresh to 'vi' MUST NOT invalidate):
  let store4: DraftStore = updateDraftText({}, 'thr-d', '你好');
  store4 = updateDraftTargetLang(store4, 'thr-d', 'fr');
  const reqFr = startDraftTranslation(store4, 'thr-d', 'fr');
  store4 = applyDraftTranslationResult(reqFr.store, {
    threadId: 'thr-d',
    activeThreadId: 'thr-d',
    requestVersion: reqFr.requestVersion,
    targetLang: 'fr',
    effectiveTargetLang: 'fr',
    response: {
      translatedText: 'Bonjour',
      backTranslation: '你好',
      targetLang: 'fr',
      sourceLang: 'zh',
      cached: false,
      provider: 'gemini',
    },
  });
  const recManual = reconcileDraftDefaultTargetLang(store4, 'thr-d', 'vi');
  assert.equal(recManual.invalidated, false);
  assert.equal(effectiveDraftTargetLang(getThreadDraft(recManual.store, 'thr-d'), 'vi'), 'fr');
  assert.equal(visibleDraftResult(getThreadDraft(recManual.store, 'thr-d'), 'fr')?.translatedText, 'Bonjour');
});

test('R2 B1 incremental: delayed stale thread list never downgrades activeThreadDetail detectedLang or cancels valid vi draft', () => {
  const detailVi = makeThread({id: 'thr-alpha', detectedLang: 'vi'});
  const staleListSnapshot = [makeThread({id: 'thr-alpha', detectedLang: ''})];

  // Effective thread must prefer activeThreadDetail when IDs match.
  const effective = resolveEffectiveThread('thr-alpha', detailVi, staleListSnapshot);
  assert.equal(effective?.detectedLang, 'vi');
  assert.equal(resolveDefaultTargetLang(effective, null), 'vi');

  // Case A: completed 'vi' draft survives delayed empty-lang thread list response.
  let storeDone: DraftStore = updateDraftText({}, 'thr-alpha', '你好');
  const reqDone = startDraftTranslation(storeDone, 'thr-alpha', 'vi');
  storeDone = applyDraftTranslationResult(reqDone.store, {
    threadId: 'thr-alpha',
    activeThreadId: 'thr-alpha',
    requestVersion: reqDone.requestVersion,
    targetLang: 'vi',
    effectiveTargetLang: 'vi',
    response: {
      translatedText: 'Xin chào',
      backTranslation: '你好',
      targetLang: 'vi',
      sourceLang: 'zh',
      cached: false,
      provider: 'gemini',
    },
  });
  const recDone = reconcileDraftDefaultTargetLang(
    storeDone,
    'thr-alpha',
    resolveDefaultTargetLang(effective, null),
  );
  assert.equal(recDone.invalidated, false);
  assert.equal(visibleDraftResult(getThreadDraft(recDone.store, 'thr-alpha'), 'vi')?.translatedText, 'Xin chào');

  // Case B: in-flight 'vi' draft is NOT cancelled by delayed empty-lang thread list response.
  let storeFlight: DraftStore = updateDraftText({}, 'thr-alpha', '你好');
  const reqFlight = startDraftTranslation(storeFlight, 'thr-alpha', 'vi');
  storeFlight = reqFlight.store;
  const recFlight = reconcileDraftDefaultTargetLang(
    storeFlight,
    'thr-alpha',
    resolveDefaultTargetLang(effective, null),
  );
  assert.equal(recFlight.invalidated, false);
  assert.equal(getThreadDraft(recFlight.store, 'thr-alpha').translating, true);
  const completedFlight = applyDraftTranslationResult(recFlight.store, {
    threadId: 'thr-alpha',
    activeThreadId: 'thr-alpha',
    requestVersion: reqFlight.requestVersion,
    targetLang: 'vi',
    effectiveTargetLang: 'vi',
    response: {
      translatedText: 'Xin chào',
      backTranslation: '你好',
      targetLang: 'vi',
      sourceLang: 'zh',
      cached: false,
      provider: 'gemini',
    },
  });
  assert.equal(visibleDraftResult(getThreadDraft(completedFlight, 'thr-alpha'), 'vi')?.translatedText, 'Xin chào');

  // When selected thread switches to a different thread, resolveEffectiveThread falls back to list.
  const otherList = [makeThread({id: 'thr-beta', detectedLang: 'es'})];
  assert.equal(resolveEffectiveThread('thr-beta', detailVi, otherList)?.detectedLang, 'es');
});

test('R2 B3 incremental: isPendingBarCollapsed only collapses when more than one pending account exists', () => {
  assert.equal(isPendingBarCollapsed(7, true), true);
  assert.equal(isPendingBarCollapsed(7, false), false);
  assert.equal(isPendingBarCollapsed(2, true), true);
  // Collapsing with 7 pending accounts then refreshing to 1 or 0 must immediately expand / un-collapse.
  assert.equal(isPendingBarCollapsed(1, true), false);
  assert.equal(isPendingBarCollapsed(0, true), false);
});

test('B2: delayed clipboard completion is ignored after switching threads, editing draft, changing language, or unmounting', () => {
  const token: CopyActionToken = {
    threadId: 'thr-alpha',
    draftVersion: 3,
    targetLang: 'en',
    translatedText: 'For Alpha',
    copySeq: 1,
  };

  // Same thread, same version, same text, mounted -> accepted.
  assert.equal(
    shouldApplyCopyOutcome(token, {
      mounted: true,
      threadId: 'thr-alpha',
      draftVersion: 3,
      targetLang: 'en',
      translatedText: 'For Alpha',
      latestCopySeq: 1,
    }),
    true,
  );

  // Switched to Beta before Alpha's clipboard Promise settled -> rejected!
  assert.equal(
    shouldApplyCopyOutcome(token, {
      mounted: true,
      threadId: 'thr-beta',
      draftVersion: 3,
      targetLang: 'en',
      translatedText: 'For Beta',
      latestCopySeq: 2,
    }),
    false,
  );

  // Edited draft in Alpha before clipboard Promise settled -> rejected!
  assert.equal(
    shouldApplyCopyOutcome(token, {
      mounted: true,
      threadId: 'thr-alpha',
      draftVersion: 4,
      targetLang: 'en',
      translatedText: '',
      latestCopySeq: 2,
    }),
    false,
  );

  // Changed target language or unmounted -> rejected!
  assert.equal(
    shouldApplyCopyOutcome(token, {
      mounted: true,
      threadId: 'thr-alpha',
      draftVersion: 3,
      targetLang: 'vi',
      translatedText: 'For Alpha',
      latestCopySeq: 1,
    }),
    false,
  );
  assert.equal(
    shouldApplyCopyOutcome(token, {
      mounted: false,
      threadId: 'thr-alpha',
      draftVersion: 3,
      targetLang: 'en',
      translatedText: 'For Alpha',
      latestCopySeq: 1,
    }),
    false,
  );
});

test('draft translation failure preserves Chinese draft text and allows clean retry', () => {
  let store: DraftStore = {};
  store = updateDraftText(store, 'thr-a', '付款方式 30% 预付，见提单副本付尾款');
  const req1 = startDraftTranslation(store, 'thr-a', 'en');
  store = applyDraftTranslationError(req1.store, {
    threadId: 'thr-a',
    activeThreadId: 'thr-a',
    requestVersion: req1.requestVersion,
    targetLang: 'en',
    effectiveTargetLang: 'en',
    error: '翻译次数过多，请一分钟后再试。',
  });

  const failedDraft = getThreadDraft(store, 'thr-a');
  assert.equal(failedDraft.translating, false);
  assert.equal(failedDraft.text, '付款方式 30% 预付，见提单副本付尾款');
  assert.equal(failedDraft.error, '翻译次数过多，请一分钟后再试。');
  assert.equal(failedDraft.result, null);

  // Retry succeeds cleanly.
  const req2 = startDraftTranslation(store, 'thr-a', 'en');
  assert.equal(getThreadDraft(req2.store, 'thr-a').error, '');
  store = applyDraftTranslationResult(req2.store, {
    threadId: 'thr-a',
    activeThreadId: 'thr-a',
    requestVersion: req2.requestVersion,
    targetLang: 'en',
    effectiveTargetLang: 'en',
    response: {
      translatedText: 'Payment terms: 30% deposit, balance against copy of B/L',
      backTranslation: '付款条款：30% 定金，余款见提单副本支付',
      targetLang: 'en',
      sourceLang: 'zh',
      cached: false,
      provider: 'gemini',
    },
  });
  assert.equal(getThreadDraft(store, 'thr-a').error, '');
  assert.equal(
    getThreadDraft(store, 'thr-a').result?.translatedText,
    'Payment terms: 30% deposit, balance against copy of B/L',
  );
});

test('message translation updates current list, syncs empty detectedLang, and isolates across refresh/thread switches', () => {
  const m1 = makeMessage({id: 'msg-1', bodyText: 'Xin chao, bao gia 5000 cai'});
  const m2 = makeMessage({id: 'msg-2', bodyText: 'Thank you'});

  let statusMap: MessageTranslationMap = {};
  const started = startMessageTranslation(statusMap, 'msg-1', {targetLang: 'zh', force: false});
  statusMap = started.map;
  assert.equal(statusMap['msg-1'].loading, true);

  // Cross-refresh (epoch changed) or cross-thread (thread changed) or aborted -> rejected!
  assert.equal(
    shouldApplyMessageTranslation({
      requestEpoch: 1,
      currentEpoch: 2,
      requestThreadId: 'thr-1',
      currentThreadId: 'thr-1',
      requestVersion: started.requestVersion,
      currentVersion: statusMap['msg-1']?.requestVersion,
      aborted: false,
    }),
    false,
  );
  assert.equal(
    shouldApplyMessageTranslation({
      requestEpoch: 1,
      currentEpoch: 1,
      requestThreadId: 'thr-1',
      currentThreadId: 'thr-2',
      requestVersion: started.requestVersion,
      currentVersion: statusMap['msg-1']?.requestVersion,
      aborted: false,
    }),
    false,
  );
  assert.equal(
    shouldApplyMessageTranslation({
      requestEpoch: 1,
      currentEpoch: 1,
      requestThreadId: 'thr-1',
      currentThreadId: 'thr-1',
      requestVersion: started.requestVersion,
      currentVersion: statusMap['msg-1']?.requestVersion,
      aborted: true,
    }),
    false,
  );
  assert.equal(
    shouldApplyMessageTranslation({
      requestEpoch: 1,
      currentEpoch: 1,
      requestThreadId: 'thr-1',
      currentThreadId: 'thr-1',
      requestVersion: started.requestVersion,
      currentVersion: statusMap['msg-1']?.requestVersion,
      aborted: false,
    }),
    true,
  );

  // Apply translation to current message list without mutating unrelated messages.
  const updatedMessages = applyMessageTranslationToList([m1, m2], 'msg-1', {
    translatedText: '你好，请报 5000 个的价格',
    targetLang: 'zh',
  });
  assert.equal(updatedMessages[0].translatedText, '你好，请报 5000 个的价格');
  assert.equal(updatedMessages[0].translatedLang, 'zh');
  assert.equal(updatedMessages[0].bodyText, 'Xin chao, bao gia 5000 cai');
  assert.equal(updatedMessages[1].translatedText, '');

  // Message not in list does not contaminate another thread's list.
  const untouched = applyMessageTranslationToList([m2], 'msg-1', {
    translatedText: '不该写入',
    targetLang: 'zh',
  });
  assert.equal(untouched[0].translatedText, '');

  // Success clears transient status entry.
  statusMap = finishMessageTranslationSuccess(statusMap, 'msg-1', started.requestVersion);
  assert.equal(statusMap['msg-1'], undefined);

  // Failure retains original message & records retryable error.
  const retryStart = startMessageTranslation(statusMap, 'msg-1', {targetLang: 'zh', force: true});
  statusMap = finishMessageTranslationError(
    retryStart.map,
    'msg-1',
    retryStart.requestVersion,
    '聊天翻译服务暂时连不上，请稍后重试',
  );
  assert.equal(statusMap['msg-1'].loading, false);
  assert.equal(statusMap['msg-1'].error, '聊天翻译服务暂时连不上，请稍后重试');
  assert.equal(updatedMessages[0].bodyText, 'Xin chao, bao gia 5000 cai');

  // Sync detectedLang only when originally empty and sourceLang is a real non-zh language.
  const emptyLangThread = makeThread({id: 'thr-1', detectedLang: ''});
  assert.equal(applyDetectedLangToThread(emptyLangThread, 'vi').detectedLang, 'vi');
  assert.equal(applyDetectedLangToThread(emptyLangThread, 'zh').detectedLang, '');
  assert.equal(applyDetectedLangToThread(emptyLangThread, 'auto').detectedLang, '');
  const presetThread = makeThread({id: 'thr-2', detectedLang: 'es'});
  assert.equal(applyDetectedLangToThread(presetThread, 'vi').detectedLang, 'es');

  const updatedThreads = applyDetectedLangToThreads([emptyLangThread, presetThread], 'thr-1', 'vi');
  assert.equal(updatedThreads[0].detectedLang, 'vi');
  assert.equal(updatedThreads[1].detectedLang, 'es');
});

test('chat-client translateChatMessage deduplicates concurrent clicks, supports AbortSignal, and formats 429 errors', async () => {
  const originalFetch = globalThis.fetch;
  clearChatSessionState();
  syncChatSessionScope('member-1:member');

  const calls: Array<{url: string; body: Record<string, unknown>; signal?: AbortSignal | null}> = [];
  const pending = deferred<Response>();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      signal: init?.signal,
    });
    return pending.promise;
  }) as typeof fetch;

  try {
    const p1 = translateChatMessage('msg-dup');
    const p2 = translateChatMessage('msg-dup');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/chat/translate');
    assert.deepEqual(calls[0].body, {mode: 'message', messageId: 'msg-dup', targetLang: 'zh'});

    // Conflicting force flag while normal translate is in flight is blocked cleanly.
    await assert.rejects(
      () => translateChatMessage('msg-dup', {force: true}),
      /该消息正在翻译中，请稍候。/,
    );

    const payload: ChatTranslateResponse = {
      translatedText: '请报 5000 个单价',
      targetLang: 'zh',
      sourceLang: 'en',
      cached: false,
      provider: 'gemini',
    };
    pending.resolve(new Response(JSON.stringify(payload), {status: 200}));
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.deepEqual(r1, payload);
    assert.deepEqual(r2, payload);

    // AbortSignal aborts underlying request when the sole waiter aborts.
    let capturedSignal: AbortSignal | null | undefined;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedSignal = init?.signal;
      return new Promise<Response>((_res, rej) => {
        init?.signal?.addEventListener('abort', () => {
          rej(new DOMException('Aborted', 'AbortError'));
        });
      });
    }) as typeof fetch;
    const ac = new AbortController();
    const abortedCall = translateChatMessage('msg-abort', {signal: ac.signal});
    ac.abort();
    await assert.rejects(() => abortedCall, err => isAbortError(err));
    assert.equal(capturedSignal?.aborted, true);

    // 429 rate-limit response surfaces friendly Chinese error even without JSON body.
    globalThis.fetch = (async () => new Response('Too Many Requests', {status: 429})) as typeof fetch;
    await assert.rejects(
      () => translateChatDraft({text: '你好', targetLang: 'en', threadId: 'thr-1'}),
      /翻译次数过多，请一分钟后再试。/,
    );
  } finally {
    globalThis.fetch = originalFetch;
    clearChatSessionState();
  }
});

test('B3: live: temp draft reconciles default language mid-flight and ignores late success or error', () => {
  const liveKey = 'live:8619803844898@s.whatsapp.net::639483649939@s.whatsapp.net';
  let store: DraftStore = {};
  store = updateDraftText(store, liveKey, '明天发最新报价');
  const started = startDraftTranslation(store, liveKey, 'en');
  store = started.store;
  assert.equal(getThreadDraft(store, liveKey).translating, true);

  // Switching global default send language to vi while in-flight cancels & resets translating
  const reconciled = reconcileDraftDefaultTargetLang(store, liveKey, 'vi');
  assert.equal(reconciled.invalidated, true);
  store = reconciled.store;
  const afterReset = getThreadDraft(store, liveKey);
  assert.equal(afterReset.translating, false);
  assert.equal(afterReset.text, '明天发最新报价');
  assert.equal(afterReset.targetLang, null);
  assert.equal(afterReset.result, null);

  // Late success and late error for the old en request are both ignored cleanly
  const afterLateOk = applyDraftTranslationResult(store, {
    threadId: liveKey,
    activeThreadId: liveKey,
    requestVersion: started.requestVersion,
    targetLang: 'en',
    effectiveTargetLang: 'vi',
    response: {
      translatedText: 'Sending latest quote tomorrow',
      backTranslation: '明天发最新报价',
      targetLang: 'en',
      sourceLang: 'zh',
      cached: false,
      provider: 'gemini',
    },
  });
  assert.equal(getThreadDraft(afterLateOk, liveKey).result, null);
  assert.equal(getThreadDraft(afterLateOk, liveKey).translating, false);

  const afterLateErr = applyDraftTranslationError(store, {
    threadId: liveKey,
    activeThreadId: liveKey,
    requestVersion: started.requestVersion,
    targetLang: 'en',
    effectiveTargetLang: 'vi',
    error: '翻译超时',
  });
  assert.equal(getThreadDraft(afterLateErr, liveKey).error, '');
  assert.equal(getThreadDraft(afterLateErr, liveKey).translating, false);
});

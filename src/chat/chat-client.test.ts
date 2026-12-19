import assert from 'node:assert/strict';
import {after, test} from 'node:test';

const events = new EventTarget();
Object.defineProperty(globalThis, 'window', {value: events, configurable: true});
const client = await import('./chat-client.ts');
after(() => { Reflect.deleteProperty(globalThis, 'window'); });

function pendingResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(finish => { resolve = finish; });
  return {resolve, promise};
}

for (const change of ['clear', 'scope', 'trade-kit-session-changed', 'trade-kit-session-expired', '401']) {
  test(`adopt 0 → 1 settles both waiters on ${change}`, {timeout: 1500}, async t => {
    const pending = pendingResponse();
    const signals: (AbortSignal | null | undefined)[] = [];
    t.mock.method(globalThis, 'fetch', (_path: string, options: RequestInit) => {
      signals.push(options.signal);
      return pending.promise;
    });
    const first = client.adoptChatSuggestion('s', 0, {scopeKey: 'A'});
    const second = client.adoptChatSuggestion('s', 1, {scopeKey: 'A'});
    const settled = Promise.all([first, second].map(p => assert.rejects(p, {name: 'AbortError'})));
    if (change === 'clear') client.clearChatSessionState();
    else if (change === 'scope') client.syncChatSessionScope('B');
    else if (change === '401') pending.resolve(Response.json({}, {status: 401}));
    else events.dispatchEvent(new Event(change));
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('adopt waiter still pending')), 800);
    });
    try {
      await Promise.race([settled, timeout]);
      assert.equal(signals.length, 1);
      assert.equal(signals[0]?.aborted, true);
    } finally {
      clearTimeout(timer!);
      pending.resolve(Response.json({suggestion: {id: 's'}}));
      client.clearChatSessionState();
    }
  });
}

test('a late 401 cannot expire a subsequent login or erase its writes', async t => {
  const old = pendingResponse();
  const expired = t.mock.fn();
  events.addEventListener('trade-kit-session-expired', expired);
  t.after(() => events.removeEventListener('trade-kit-session-expired', expired));
  t.mock.method(globalThis, 'fetch', (path: string) =>
    path.endsWith('/adopt') ? Response.json({suggestion: {id: 'new'}}) : old.promise);
  client.syncChatSessionScope('A');
  const request = client.fetchChatAccounts();
  await client.adoptChatSuggestion('new', 1, {scopeKey: 'B'});
  const records = client.getSuggestionWriteRecords('B');
  old.resolve(Response.json({}, {status: 401}));
  await assert.rejects(request, {name: 'AbortError'});
  assert.equal(expired.mock.callCount(), 0);
  assert.equal(client.getSuggestionWriteVersion('B'), 1);
  events.dispatchEvent(new Event('trade-kit-session-changed'));
  assert.equal(records.size, 0);
  assert.equal(client.getSuggestionWriteVersion('B'), 0);
});

test('generateChatSuggestions forwards companyId, deepMode, and forceTakeover and omits blank/false values', async t => {
  const bodies: Array<Record<string, unknown>> = [];
  t.mock.method(globalThis, 'fetch', (_path: string, options: RequestInit) => {
    bodies.push(JSON.parse(String(options.body ?? '{}')) as Record<string, unknown>);
    return Promise.resolve(
      Response.json({
        suggestion: {
          id: `sug-${bodies.length}`,
          threadId: 'thr-1',
          triggerMessageId: null,
          userIntent: '',
          targetLang: 'en',
          suggestions: [],
          adoptedIndex: null,
          provider: 'gemini',
          createdAt: '2026-12-19T08:00:00Z',
        },
      }),
    );
  });

  try {
    await client.generateChatSuggestions(
      {
        threadId: 'thr-1',
        userIntent: '报价 12 天交期',
        targetLang: 'en',
        companyId: ' comp-a ',
        deepMode: true,
        forceTakeover: true,
      },
      {scopeKey: 'suggest-scope'},
    );
    assert.deepEqual(bodies[0], {
      threadId: 'thr-1',
      userIntent: '报价 12 天交期',
      targetLang: 'en',
      companyId: 'comp-a',
      deepMode: true,
      forceTakeover: true,
    });

    await client.generateChatSuggestions(
      {
        threadId: 'thr-1',
        userIntent: '   ',
        targetLang: 'vi',
        companyId: '   ',
        deepMode: false,
        forceTakeover: false,
      },
      {scopeKey: 'suggest-scope'},
    );
    assert.deepEqual(bodies[1], {
      threadId: 'thr-1',
      targetLang: 'vi',
    });
  } finally {
    client.clearChatSessionState();
  }
});

test('generateChatSuggestions deduplicates identical signatures and rejects conflicting companyId/deepMode/forceTakeover', async t => {
  const pending = pendingResponse();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', () => {
    calls += 1;
    return pending.promise;
  });

  try {
    const first = client.generateChatSuggestions(
      {threadId: 'thr-dedup', targetLang: 'en', companyId: 'comp-1', deepMode: false},
      {scopeKey: 'dedup-scope'},
    );
    // Identical normalized payload (omitted deepMode === false) coalesces onto the same request.
    const same = client.generateChatSuggestions(
      {threadId: 'thr-dedup', targetLang: 'en', companyId: ' comp-1 '},
      {scopeKey: 'dedup-scope'},
    );
    assert.equal(calls, 1);

    // Different deepMode / forceTakeover / companyId while in-flight must reject instead of coalescing.
    await assert.rejects(
      () =>
        client.generateChatSuggestions(
          {threadId: 'thr-dedup', targetLang: 'en', companyId: 'comp-1', deepMode: true},
          {scopeKey: 'dedup-scope'},
        ),
      /正在生成回复建议/,
    );
    await assert.rejects(
      () =>
        client.generateChatSuggestions(
          {threadId: 'thr-dedup', targetLang: 'en', companyId: 'comp-1', forceTakeover: true},
          {scopeKey: 'dedup-scope'},
        ),
      /正在生成回复建议/,
    );
    await assert.rejects(
      () =>
        client.generateChatSuggestions(
          {threadId: 'thr-dedup', targetLang: 'en', companyId: 'comp-2'},
          {scopeKey: 'dedup-scope'},
        ),
      /正在生成回复建议/,
    );

    pending.resolve(
      Response.json({
        suggestion: {
          id: 'sug-dedup',
          threadId: 'thr-dedup',
          triggerMessageId: null,
          userIntent: '',
          targetLang: 'en',
          suggestions: [],
          adoptedIndex: null,
          provider: 'gemini',
          createdAt: '2026-12-19T08:00:00Z',
        },
      }),
    );
    const [r1, r2] = await Promise.all([first, same]);
    assert.equal(r1.id, 'sug-dedup');
    assert.equal(r2.id, 'sug-dedup');
  } finally {
    client.clearChatSessionState();
  }
});

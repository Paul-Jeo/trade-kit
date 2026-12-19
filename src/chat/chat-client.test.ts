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

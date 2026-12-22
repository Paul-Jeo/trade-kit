import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as turn} from 'node:timers/promises';
import {chatClient, readSession} from './local-queue.mjs';
import {TranslationScheduler} from './translation-queue.mjs';

const base = {memberId: 'member', accountId: 'account', threadId: 'thread', messageId: 'msg',
  direction: 'in', textDigest: 'digest', targetLang: 'zh', scopeKey: 'view1', poolKey: 'pool1'};
const now = Date.UTC(2026, 9, 1);
function clock(t) {
  t.mock.timers.enable({apis: ['Date', 'setTimeout'], now});
  return async ms => {
    t.mock.timers.tick(ms);
    await turn();
  };
}

test('chat and session errors preserve numeric and HTTP-date Retry-After values', async t => {
  clock(t);
  const signal = new AbortController().signal;
  for (const [header, seconds] of [['8', 8], ['0', 0], [new Date(now + 31000).toUTCString(), 31],
    [new Date(now - 2000).toUTCString(), 0], ['-1', undefined], ['invalid', undefined], [null, undefined]]) {
    const client = {fetch: async () => Response.json({error: 'busy'},
      {status: 429, headers: header === null ? {} : {'Retry-After': header}})};
    const origin = 'https://workbench.example';
    for (const call of [() => chatClient(client, origin, signal)('translate', {}), () => readSession(client, origin, signal)]) {
      await assert.rejects(call(), error => {
        assert.equal(error.status, 429);
        assert.equal(error.retryAfterSec, seconds);
        return true;
      });
    }
  }
});

test('in-flight subscriptions share only matching seven-field identities, never message content in stats', async () => {
  const scheduler = new TranslationScheduler({debounceMs: 0});
  const task = Promise.withResolvers();
  const a = scheduler.schedule({...base, text: 'secret input'}, () => task.promise);
  await turn();
  const b = scheduler.schedule({...base, scopeKey: 'view2', priority: 'manual'}, assert.fail);
  const fields = ['memberId', 'accountId', 'threadId', 'messageId', 'direction', 'textDigest', 'targetLang'];
  const others = fields.map(key => scheduler.schedule({...base, [key]: 'different'}, () => key));
  assert.deepEqual(await Promise.all(others), fields);
  task.resolve('secret output');
  assert.deepEqual(await Promise.all([a, b]), ['secret output', 'secret output']);
  assert.equal(scheduler.stats().candidates, 9);
  assert.equal(scheduler.stats().dedupHits, 1);
  assert.equal(scheduler.stats().upstreamRequests, 8);
  assert.doesNotMatch(JSON.stringify(scheduler.stats()), /secret|digest|member|view1|pool1/);
  assert.equal(await scheduler.schedule(base, () => 'fresh'), 'fresh');
});

test('manual > visible > latestInbound with stable order and a hard default concurrency of two', async () => {
  const scheduler = new TranslationScheduler({debounceMs: 0});
  const calls = [];
  const jobs = ['latestInbound', 'visible', 'manual', 'visible', 'manual'].map((priority, index) => {
    const gate = Promise.withResolvers();
    const result = scheduler.schedule({...base, messageId: String(index), priority}, () => {
      calls.push(index);
      return gate.promise;
    });
    return {gate, result};
  });
  await turn();
  assert.deepEqual(calls, [2, 4]);
  for (const index of [4, 2, 1]) {
    jobs[index].gate.resolve(index);
    await turn();
  }
  assert.deepEqual(calls, [2, 4, 1, 3, 0]);
  jobs[3].gate.resolve(3);
  jobs[0].gate.resolve(0);
  assert.deepEqual(await Promise.all(jobs.map(job => job.result)), [0, 1, 2, 3, 4]);
});

test('automatic first screen merges for 500ms and manual promotion starts without waiting', async t => {
  const tick = clock(t);
  const scheduler = new TranslationScheduler();
  const calls = [];
  const first = scheduler.schedule(base, () => calls.push('first'));
  await tick(250);
  const duplicate = scheduler.schedule(base, assert.fail);
  const last = scheduler.schedule({...base, messageId: 'last', priority: 'latestInbound'}, () => calls.push('last'));
  await tick(499);
  assert.deepEqual(calls, []);
  await tick(1);
  await Promise.all([first, duplicate, last]);
  assert.deepEqual(calls, ['first', 'last']);
  const automatic = scheduler.schedule(base, () => 'normal');
  const manual = scheduler.schedule({...base, priority: 'manual'}, () => 'forced');
  await tick(0);
  assert.deepEqual(await Promise.all([automatic, manual]), ['forced', 'forced']);
});

test('429 honors Retry-After without rejecting or blocking another pool, then resumes automatically', async t => {
  const tick = clock(t);
  const scheduler = new TranslationScheduler({concurrency: 1, debounceMs: 0});
  const calls = [];
  const busy = scheduler.schedule(base, () => { throw Object.assign(new Error('busy'), {status: 429, retryAfterSec: 7}); });
  const queued = scheduler.schedule({...base, messageId: 'next'}, () => calls.push('next'));
  const free = scheduler.schedule({...base, messageId: 'free', poolKey: 'other'}, () => calls.push('other'));
  await tick(0);
  assert.equal(await busy, undefined);
  await free;
  assert.equal(scheduler.stats('pool1').cooldownUntil, now + 7000);
  assert.equal(scheduler.stats('other').cooldownUntil, 0);
  assert.equal(scheduler.stats().rateLimited, 1);
  await tick(6999);
  assert.deepEqual(calls, ['other']);
  await tick(1);
  await queued;
  assert.deepEqual(calls, ['other', 'next']);
  assert.equal(scheduler.stats().cooldownUntil, 0);
  await assert.rejects(scheduler.schedule(base, () => { throw new Error('offline'); }), /offline/);
});

test('missing Retry-After uses bounded jittered backoff that resets on successful requests', async t => {
  const tick = clock(t);
  const scheduler = new TranslationScheduler({debounceMs: 0});
  const random = t.mock.method(Math, 'random', () => 0.5);
  const busy = () => { throw Object.assign(new Error('busy'), {status: 429}); };
  let initial;
  for (let i = 0; i < 9; i++) {
    await scheduler.schedule(base, busy);
    const ms = scheduler.stats().cooldownUntil - Date.now();
    if (!i) initial = ms;
    assert.ok(ms >= 1000 && ms <= 60000);
    if (i === 1) assert.ok(ms > initial);
    await tick(ms);
  }
  assert.ok(random.mock.callCount() >= 9);
  await scheduler.schedule(base, () => 'ok');
  await scheduler.schedule(base, busy);
  assert.equal(scheduler.stats().cooldownUntil - Date.now(), initial);
});

test('a concurrent success cannot clear a newer cooldown for the same pool', async t => {
  const tick = clock(t);
  const scheduler = new TranslationScheduler({debounceMs: 0});
  const other = Promise.withResolvers();
  const first = scheduler.schedule(base, () => other.promise);
  const limited = scheduler.schedule({...base, messageId: 'limited'}, async () => {
    throw Object.assign(new Error('busy'), {status: 429, retryAfterSec: 2});
  });
  const next = scheduler.schedule({...base, messageId: 'queued'}, () => 'done');
  await limited;
  other.resolve('ok');
  await first;
  await tick(1999);
  assert.equal(scheduler.stats().upstreamRequests, 2);
  await tick(1);
  assert.equal(await next, 'done');
});

test('scope cancellation removes waiting work and detaches only its own in-flight subscription', async () => {
  const scheduler = new TranslationScheduler({concurrency: 1, debounceMs: 0});
  const gate = Promise.withResolvers();
  let signal;
  const running = scheduler.schedule(base, s => { signal = s; return gate.promise; });
  await turn();
  const shared = scheduler.schedule({...base, scopeKey: 'view2'}, assert.fail);
  const queued = scheduler.schedule({...base, messageId: 'queued'}, assert.fail);
  const survivor = scheduler.schedule({...base, scopeKey: 'view2', messageId: 'other'}, () => 'other');
  scheduler.cancelScope('view1');
  assert.equal(signal.aborted, false);
  assert.deepEqual(await Promise.all([running, queued]), [undefined, undefined]);
  gate.resolve('result');
  assert.deepEqual(await Promise.all([shared, survivor]), ['result', 'other']);
  const old = Promise.withResolvers();
  const stale = scheduler.schedule(base, s => { signal = s; return old.promise; });
  await turn();
  scheduler.cancelScope('view1');
  assert.equal(signal.aborted, true);
  assert.equal(await stale, undefined);
  const fresh = scheduler.schedule(base, () => 'fresh');
  old.resolve('stale');
  assert.equal(await fresh, 'fresh');
});

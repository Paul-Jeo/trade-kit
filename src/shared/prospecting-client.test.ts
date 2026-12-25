import assert from 'node:assert/strict';
import test from 'node:test';
import {setClientModeFlag} from './presentation-state.ts';
import {prospectingClient} from './prospecting-client.ts';
import {readableError} from './ui-errors.ts';

test('prospectingClient parses non-JSON 502 HTML and 404 text errors into readable HTTP messages', async t => {
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response('<html><body><h1>502 Bad Gateway</h1></body></html>', {
        status: 502,
        headers: {'Content-Type': 'text/html'},
      }),
  );

  await assert.rejects(prospectingClient.workspace(), err => {
    assert.ok(err instanceof Error);
    assert.notEqual(err.name, 'SyntaxError');
    assert.match(err.message, /HTTP 502/);
    assert.equal(readableError(err.message, 'fallback'), err.message);
    return true;
  });

  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response('Not Found', {
        status: 404,
        headers: {'Content-Type': 'text/plain'},
      }),
  );

  await assert.rejects(prospectingClient.batch('missing-id'), err => {
    assert.ok(err instanceof Error);
    assert.notEqual(err.name, 'SyntaxError');
    assert.match(err.message, /HTTP 404/);
    assert.equal(readableError(err.message, 'fallback'), err.message);
    return true;
  });

  t.mock.method(globalThis, 'fetch', async () => new Response('', {status: 503}));
  await assert.rejects(prospectingClient.workspace(), err => {
    assert.ok(err instanceof Error);
    assert.notEqual(err.name, 'SyntaxError');
    assert.match(err.message, /HTTP 503/);
    assert.equal(readableError(err.message, 'fallback'), err.message);
    return true;
  });
});

test('prospectingClient preserves JSON error messages and rejects non-JSON 200 payloads cleanly', async t => {
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(JSON.stringify({error: '请填写产品名称'}), {
        status: 400,
        headers: {'Content-Type': 'application/json'},
      }),
  );
  await assert.rejects(prospectingClient.createReport({productName: ''}), /请填写产品名称/);

  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response('null', {
        status: 400,
        headers: {'Content-Type': 'application/json'},
      }),
  );
  await assert.rejects(prospectingClient.workspace(), /HTTP 400/);

  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response('<!doctype html><html></html>', {
        status: 200,
        headers: {'Content-Type': 'text/html'},
      }),
  );
  await assert.rejects(prospectingClient.workspace(), err => {
    assert.ok(err instanceof Error);
    assert.notEqual(err.name, 'SyntaxError');
    assert.match(err.message, /返回数据格式异常/);
    assert.equal(readableError(err.message, 'fallback'), err.message);
    return true;
  });
});

test('prospectingClient returns valid JSON payloads and enforces presentation mode after fetch', async t => {
  const payload = {
    permissions: {canResearch: true, canProspect: true},
    reports: [],
    batches: [],
  };
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      }),
  );
  assert.deepEqual(await prospectingClient.workspace(), payload);

  t.mock.method(globalThis, 'fetch', async () => {
    setClientModeFlag(true);
    return new Response(JSON.stringify(payload), {status: 200});
  });
  try {
    await assert.rejects(prospectingClient.workspace(), /当前模式/);
  } finally {
    setClientModeFlag(false);
  }
});

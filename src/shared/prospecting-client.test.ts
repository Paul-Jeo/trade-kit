import assert from 'node:assert/strict';
import test from 'node:test';
import {setClientModeFlag} from './presentation-state.ts';
import {
  ProspectingRequestError,
  isProspectingConflictError,
  prospectingClient,
} from './prospecting-client.ts';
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

test('prospectingClient exposes HTTP status on ProspectingRequestError for 409 drift recovery', async t => {
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(JSON.stringify({error: '客户资料已变化，请重新预览并确认'}), {
        status: 409,
        headers: {'Content-Type': 'application/json'},
      }),
  );

  await assert.rejects(
    prospectingClient.convertToCrm('lead-1', {
      opId: 'op-1',
      crmVersionToken: 'tok-1',
      decisions: {},
    }),
    err => {
      assert.ok(err instanceof ProspectingRequestError);
      assert.equal(err.status, 409);
      assert.equal(isProspectingConflictError(err), true);
      assert.equal(err.message, '客户资料已变化，请重新预览并确认');
      return true;
    },
  );
  assert.equal(isProspectingConflictError(new ProspectingRequestError(500, '服务暂不可用')), false);
});

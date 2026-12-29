import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createAutopilotOpId,
  parseAutopilotChatCommand,
  runProspectingAutopilot,
} from './prospect-autopilot-client.ts';

test('parseAutopilotChatCommand extracts product and optional region from Chinese autopilot triggers', () => {
  assert.deepEqual(parseAutopilotChatCommand('普通问答'), {matched: false, productName: ''});
  assert.deepEqual(parseAutopilotChatCommand('一键开发客户'), {matched: true, productName: ''});
  assert.deepEqual(parseAutopilotChatCommand('帮我一键开发客户：光伏组件 越南'), {
    matched: true,
    productName: '光伏组件',
    region: '越南',
  });
  assert.deepEqual(parseAutopilotChatCommand('请一键开发客户 LED灯具'), {
    matched: true,
    productName: 'LED灯具',
  });
  assert.match(createAutopilotOpId(), /^autopilot-/);
});

test('runProspectingAutopilot blocks share routes before calling fetch', async t => {
  const originalLocation = globalThis.location;
  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = (async () => {
    fetchCalled = true;
    return Response.json({});
  }) as typeof fetch;
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: {pathname: '/share/token-123'},
  });
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalLocation === undefined) {
      delete (globalThis as {location?: Location}).location;
    } else {
      Object.defineProperty(globalThis, 'location', {configurable: true, value: originalLocation});
    }
  });
  await assert.rejects(
    runProspectingAutopilot({
      opId: 'op-share-1',
      botId: '11111111-1111-4111-8111-111111111111',
      productName: '光伏板',
      currentCompanyId: 'seller',
    }),
    /无法访问 Bot 工作流/,
  );
  assert.equal(fetchCalled, false);
});

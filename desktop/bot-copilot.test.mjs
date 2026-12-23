import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { extractJsonObject } from './bot-providers.mjs';
import { CodexRunner } from './bot-runner.mjs';

const memoryStorage = {
  isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from('enc:' + value, 'utf8'),
  decryptString: buf => {
    const text = buf.toString('utf8');
    if (!text.startsWith('enc:')) throw new Error('bad cipher');
    return text.slice(4);
  },
};

test('extractJsonObject parses plain JSON, fenced JSON, and <think>-prefixed JSON', () => {
  assert.deepEqual(extractJsonObject('{"suggestions":[{"strategy":"a"}]}'), {
    suggestions: [{ strategy: 'a' }],
  });
  assert.deepEqual(
    extractJsonObject('<think>analyzing buyer inquiry</think>\n```json\n{"suggestions":[{"strategy":"b"}]}\n```'),
    { suggestions: [{ strategy: 'b' }] },
  );
  assert.deepEqual(
    extractJsonObject('Here is the JSON:\n{"suggestions":[{"strategy":"c"}]}\nThanks!'),
    { suggestions: [{ strategy: 'c' }] },
  );
  assert.throws(() => extractJsonObject('not json at all'));
  assert.throws(() => extractJsonObject('[1,2,3]'));
});

test('CodexRunner.runChatSuggest executes via API provider without touching translation API or CRM lock', async t => {
  const root = mkdtempSync(join(tmpdir(), 'vela-copilot-test-'));
  const receivedBodies = [];
  const sseReply = JSON.stringify({
    suggestions: [
      {
        strategy: '专业推进',
        foreignText: 'Here is the spec sheet.\nDoes it fit your project?',
        chineseMeaning: '这是规格书。\n符合您的项目吗？',
        lines: [
          { foreignText: 'Here is the spec sheet.', chineseMeaning: '这是规格书。' },
          { foreignText: 'Does it fit your project?', chineseMeaning: '符合您的项目吗？' },
        ],
      },
      {
        strategy: '轻跟进',
        foreignText: 'Let me know if you need a quote.',
        chineseMeaning: '如需报价请告诉我。',
      },
    ],
  });
  const fetcher = async (_url, init) => {
    receivedBodies.push(JSON.parse(init.body));
    const chunks = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: sseReply } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ finish_reason: 'stop', delta: {} }], usage: { prompt_tokens: 320, completion_tokens: 80, prompt_tokens_details: { cached_tokens: 120 } } })}\n\n`,
      'data: [DONE]\n\n',
    ];
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      body: (async function* () {
        for (const chunk of chunks) yield Buffer.from(chunk, 'utf8');
      })(),
    };
  };
  const runner = new CodexRunner({
    root,
    identity: { origin: 'http://127.0.0.1:4173', workspaceId: 'ws-test', memberId: '11111111-1111-4111-8111-111111111111' },
    storage: memoryStorage,
    generation: 1,
    send: () => {},
    fetcher,
    homeDir: root,
  });
  t.after(() => {
    runner.dispose();
    rmSync(root, { recursive: true, force: true });
  });

  runner.saveProviderApiAccount({
    provider: 'deepseek',
    label: 'DeepSeek 测试账号',
    apiKey: 'sk-test-copilot-123456',
    baseUrl: 'https://api.deepseek.com/v1',
  });

  const result = await runner.runChatSuggest({
    runId: 'copilot-test-1',
    provider: 'deepseek',
    model: 'deepseek-chat',
    systemPrompt: '你是外贸回复助手',
    userPayload: { userIntent: '发规格书', targetLang: 'en' },
    schema: { type: 'object', required: ['suggestions'] },
  });

  assert.equal(result.ok, true, result.error);
  assert.equal(result.provider, 'deepseek');
  assert.equal(result.model, 'deepseek-chat');
  assert.equal(result.usage?.promptTokens, 320);
  assert.equal(result.usage?.cachedTokens, 120);
  assert.equal(result.rawReply.suggestions.length, 2);
  assert.equal(result.rawReply.suggestions[0].lines.length, 2);
  assert.deepEqual(receivedBodies[0].response_format, { type: 'json_object' });
});

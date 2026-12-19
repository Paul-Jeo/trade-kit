import '../tests/translation/unit-isolation.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_TRANSLATION_BASE_URL,
  DEFAULT_TRANSLATION_MODEL,
  readUnifiedTranslationConfig,
  saveUnifiedTranslationConfig,
  testUnifiedTranslationConfig,
  translationConfigStatus,
} from './translation-config.ts';
import { translateBatch, translationPrompt } from './gemini.ts';
import { translationBudget } from './translation-budget.ts';

test('unified translation config stores securely, never leaks API key, and powers document translateBatch', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'unified-trans-'));
  const oldCfg = process.env.QUOTE_TRANSLATION_API_CONFIG;
  const oldKey = process.env.QUOTE_TRANSLATION_API_KEY;
  process.env.QUOTE_TRANSLATION_API_CONFIG = join(dir, 'translation-api-config.json');
  delete process.env.QUOTE_TRANSLATION_API_KEY;
  t.after(async () => {
    if (oldCfg === undefined) delete process.env.QUOTE_TRANSLATION_API_CONFIG;
    else process.env.QUOTE_TRANSLATION_API_CONFIG = oldCfg;
    if (oldKey === undefined) delete process.env.QUOTE_TRANSLATION_API_KEY;
    else process.env.QUOTE_TRANSLATION_API_KEY = oldKey;
    await rm(dir, { recursive: true, force: true });
  });

  assert.deepEqual(await translationConfigStatus(), {
    configured: false,
    baseUrl: DEFAULT_TRANSLATION_BASE_URL,
    model: DEFAULT_TRANSLATION_MODEL,
  });
  assert.equal(await readUnifiedTranslationConfig(), null);

  const saved = await saveUnifiedTranslationConfig({
    apiKey: 'sk-unified-secret-value',
    baseUrl: 'https://api.example.com/v1/',
    model: 'qwen-plus',
  });
  assert.deepEqual(saved, {
    configured: true,
    baseUrl: 'https://api.example.com/v1',
    model: 'qwen-plus',
  });
  assert.ok(!JSON.stringify(saved).includes('sk-unified-secret-value'));
  if (process.platform !== 'win32') {
    assert.equal((await stat(process.env.QUOTE_TRANSLATION_API_CONFIG!)).mode & 0o777, 0o600);
  }
  assert.ok((await readFile(process.env.QUOTE_TRANSLATION_API_CONFIG!, 'utf8')).includes('sk-unified-secret-value'));

  // Updating model preserves stored API key
  await saveUnifiedTranslationConfig({ model: 'deepseek-chat' });
  assert.equal((await readUnifiedTranslationConfig())?.apiKey, 'sk-unified-secret-value');
  assert.equal((await readUnifiedTranslationConfig())?.model, 'deepseek-chat');

  // Document translation calls unified OpenAI-compatible endpoint (never Gemini)
  t.mock.method(translationBudget, 'reserve', async () => ({} as any));
  let seenUrl = '';
  let seenAuth = '';
  t.mock.method(globalThis, 'fetch', async (url: unknown, options: any) => {
    seenUrl = String(url);
    seenAuth = options.headers.Authorization;
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'deepseek-chat');
    assert.ok(body.messages[0].content.startsWith(translationPrompt));
    return new Response(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ translations: [{ id: '0', text: 'Trong suốt __K0__' }] }) } }],
      usage: { prompt_tokens: 12, completion_tokens: 6 },
    }));
  });

  const out = await translateBatch([{ id: 'p0', path: ['p0'], source: '透明 500 ml', context: '产品名称', mode: 'translate' }]);
  assert.equal(seenUrl, 'https://api.example.com/v1/chat/completions');
  assert.equal(seenAuth, 'Bearer sk-unified-secret-value');
  assert.equal(out.provider, 'openai');
  assert.deepEqual(out.translations, ['Trong suốt 500 ml']);

  // Connectivity test uses unified endpoint
  t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    assert.equal(String(url), 'https://api.example.com/v1/chat/completions');
    return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
  });
  const ping = await testUnifiedTranslationConfig({});
  assert.equal(ping.ok, true);
  assert.equal(ping.model, 'deepseek-chat');

  // Clear key
  const cleared = await saveUnifiedTranslationConfig({ clearKey: true });
  assert.equal(cleared.configured, false);
  assert.equal(await readUnifiedTranslationConfig(), null);
});

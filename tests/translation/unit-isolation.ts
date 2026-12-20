import { beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'translation-unit-'));
const names = [
  'QUOTE_TRANSLATION_API_CONFIG',
  'QUOTE_TRANSLATION_API_KEY',
  'QUOTE_TRANSLATION_BASE_URL',
  'QUOTE_TRANSLATION_MODEL',
  'QUOTE_CHAT_OPENAI_CONFIG',
  'QUOTE_CHAT_OPENAI_API_KEY',
  'QUOTE_GEMINI_CONFIG',
  'QUOTE_DEEPSEEK_CONFIG',
  'GEMINI_API_KEY',
] as const;
const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
const configFile = join(dir, 'translation-api-config.json');
const legacyFile = join(dir, 'chat-openai-config.json');

function reset() {
  process.env.QUOTE_TRANSLATION_API_CONFIG = configFile;
  process.env.QUOTE_CHAT_OPENAI_CONFIG = legacyFile;
  process.env.QUOTE_TRANSLATION_API_KEY = 'synthetic-unit-key';
  delete process.env.QUOTE_TRANSLATION_BASE_URL;
  delete process.env.QUOTE_TRANSLATION_MODEL;
  delete process.env.QUOTE_CHAT_OPENAI_API_KEY;
  delete process.env.QUOTE_GEMINI_CONFIG;
  delete process.env.QUOTE_DEEPSEEK_CONFIG;
  delete process.env.GEMINI_API_KEY;
}
reset();

beforeEach(t => {
  assert.ok('mock' in t);
  reset();
  rmSync(configFile, { force: true });
  rmSync(legacyFile, { force: true });
  let unexpected = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    unexpected++;
    throw new Error('Unmocked fetch in translation unit test');
  });
  t.after(() => assert.equal(unexpected, 0, 'Translation test attempted an unmocked fetch'));
});

after(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const name of names) {
    if (previous[name] === undefined) delete process.env[name];
    else process.env[name] = previous[name];
  }
});

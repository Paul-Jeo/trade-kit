// Second review F4: opening a preview whose default language is a foreign one only reads the
// saved translation. Translating spends translation requests, so it starts only from a click.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {seed} from './domain.ts';
import {createOrder} from './documents.ts';
import {generateTranslation, readTranslation} from './translation-client.ts';

test('opening a German preview reads the German translation and never asks for a new one', async t => {
 const data = seed(); const q = createOrder(data.templates[0], data);
 const calls: {url: string; method: string}[] = [];
 t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => { calls.push({url, method: options?.method ?? 'GET'}); return new Response(JSON.stringify({localization: null})); });
 for (const language of ['de', 'vi'] as const) assert.equal(await readTranslation(q, language), null);
 assert.deepEqual(calls, [{url: `/api/quotes/${q.id}/localization?language=de`, method: 'GET'}, {url: `/api/quotes/${q.id}/localization`, method: 'GET'}]);
 // Only the click handler generates; nothing in the preview starts it on its own.
 await generateTranslation(q, 'de');
 assert.deepEqual(calls.at(-1), {url: `/api/quotes/${q.id}/localization`, method: 'POST'});
});

test('no preview component starts a translation by itself', () => {
 for (const file of ['TranslationPreview.tsx', 'LiveQuotePreview.tsx', 'OrderWizard.tsx']) {
  const source = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
  assert.ok(!/autoStart/.test(source), `${file} has no automatic start`);
 }
 const preview = readFileSync(new URL('./TranslationPreview.tsx', import.meta.url), 'utf8');
 const starts = [...preview.matchAll(/void generate\(\)/g)].map(m => preview.slice(Math.max(0, m.index! - 30), m.index));
 assert.ok(starts.length > 0 && starts.every(s => /onClick=\{\(\)=>$/.test(s)), 'every start of a translation is a click');
});

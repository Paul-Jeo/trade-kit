// Phase 001 (T017): translations carry a language. Each language is kept apart, and the four
// languages that print the English name and address refuse an order without them.
import '../tests/translation/unit-isolation.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {seed, type Quote} from '../src/domain.ts';
import {createOrder} from '../src/documents.ts';
import {translationFields} from '../src/localization.ts';
import {checkTargetLanguage, currentLocalization, enqueueLocalization, runLocalization} from './localization-service.ts';
import {store} from './store.ts';
import {translationBudget} from './translation-budget.ts';
import {translationPrompt} from './gemini.ts';

function order(nameEn = 'Example Co., Ltd.', addressEn = '1 Example Road') {
 const data = seed(); const q = createOrder(data.templates[0], data);
 Object.assign(q.company, {nameEn, addressEn}); q.schemes[0].products[0].name = '待翻译特殊玻璃瓶';
 return q;
}

test('English, Spanish, German and French refuse an order missing its English name or address', async t => {
 for (const [nameEn, addressEn, missing] of [['', '1 Example Road', '名称'], ['Example Co., Ltd.', '', '地址'], ['  ', ' \t', '名称和地址']]) {
  const q = order(nameEn, addressEn);
  for (const language of ['en', 'es', 'de', 'fr'] as const) assert.throws(() => checkTargetLanguage(q, language), {status: 400, message: new RegExp(`还没有英文${missing}，`)});
  assert.doesNotThrow(() => checkTargetLanguage(q, 'vi'), 'Vietnamese does not need English');
  // Generating stops before anything is written or sent.
  t.mock.method(store, 'quote', async () => ({quote: q, workspaceRevision: 1}));
  const transaction = t.mock.method(store, 'transaction', async () => { throw new Error('must not write'); });
  await assert.rejects(enqueueLocalization(q.id, q.revision, 'de'), /还没有英文/);
  assert.equal(transaction.mock.callCount(), 0);
 }
 const legacy = seed().quotes[0];
 assert.throws(() => checkTargetLanguage(legacy, 'en'), /旧报价单只有中文和越南文/);
});

test('each language reads and reuses only its own translation', async t => {
 const q = order(); const queries: unknown[][] = [];
 t.mock.method(store, 'migrate', async () => {});
 t.mock.method(store.pool, 'query', async (_sql: string, args: unknown[]) => { queries.push(args); return {rowCount: 0, rows: []}; });
 assert.equal(await currentLocalization(q, 'fr'), null);
 assert.equal(await currentLocalization(q), null);
 assert.deepEqual(queries.map(a => a[3]), ['gemini-fr-v1', 'gemini-vi-v3']);
});

test('a German job sends the German prompt, keeps the English seller name and stores German entries', async t => {
 const q = order(); let saved: any[] = []; const prior: unknown[] = []; let prompt = '';
 t.mock.method(store, 'glossary', async () => ({}));
 t.mock.method(store.pool, 'query', async (sql: string, args: any[]) => {
  if (sql.startsWith('SELECT entries')) { prior.push(args[2]); return {rows: []}; }
  if (sql.startsWith('UPDATE localizations SET entries')) { saved = JSON.parse(args[2]); return {rowCount: 1}; }
  throw new Error(sql);
 });
 t.mock.method(translationBudget, 'reserve', async () => ({} as any));
 t.mock.method(globalThis, 'fetch', async (_url: unknown, options: any) => {
  const body = JSON.parse(options.body); prompt = body.systemInstruction.parts[0].text;
  const batch = JSON.parse(body.contents[0].parts[0].text);
  return new Response(JSON.stringify({candidates: [{finishReason: 'STOP', content: {parts: [{text: JSON.stringify(batch.map((x: any) => ({id: x.id, text: x.text.replace(/[㐀-鿿，：（）。、]+/g, 'Wort')})))}]}}]}));
 });
 await runLocalization({id: 'job', quote_id: q.id, revision: 1, quote: q, strategy: 'gemini-de-v1', token: 'token', usage: {}}, new AbortController().signal);
 assert.deepEqual(prior, ['gemini-de-v1']);
 assert.match(prompt, /^你是中文到德语（Deutsch）的外贸单据翻译器。/);
 assert.notEqual(prompt, translationPrompt);
 assert.equal(saved.find(e => e.id === 'company/name').text, 'Example Co., Ltd.');
 assert.equal(saved.find(e => e.id === 'company/address').text, '1 Example Road');
 assert.equal(saved.length, translationFields(q, 'de').length);
 assert.ok(!saved.some(e => /[㐀-鿿]/.test(e.text) && e.mode === 'translate'));
});

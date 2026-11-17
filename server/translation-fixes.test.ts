// T027 findings 1, 5 and 6: a wrong line no longer voids the batch; the four new languages
// get the ± and column-name rules, and a leading column name is dropped from their answers.
import '../tests/translation/unit-isolation.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {seed} from '../src/domain.ts';
import {createOrder} from '../src/documents.ts';
import {translationFields, type TranslationEntry} from '../src/localization.ts';
import {protectedText, stripLabelPrefix, translationPrompt, translationPromptFor, validateTranslations} from './gemini.ts';
import {runLocalization} from './localization-service.ts';
import {store} from './store.ts';
import {translationBudget} from './translation-budget.ts';

const field = (source: string, context = '原产地') => ({id: source, path: [], source, context, mode: 'translate' as const, ...protectedText(source)});

test('one line with a wrong number is left out; the others are kept; only a wholly wrong answer fails', () => {
 const fields = [field('上下百分之十'), field('海运', '运输方式')];
 const r = validateTranslations([{id: '0', text: '±__K0__'}, {id: '1', text: 'Sea freight 99'}], fields, 'de');
 assert.deepEqual(r.translations, ['±10%', null]);
 assert.equal(r.failed.length, 1); assert.match(r.failed[0], /运输方式「海运」.*数字/);
 assert.throws(() => validateTranslations([{id: '0', text: 'oops'}, {id: '1', text: 'Sea 1'}], fields, 'de'), /数字|不完整/);
});

test('a leading column name is dropped for the new languages only, never with a number or when the source has one', () => {
 assert.equal(stripLabelPrefix('Country of Origin: China', '中国'), 'China');
 assert.equal(stripLabelPrefix('Port of Loading: Tianjin Port', '天津港'), 'Tianjin Port');
 assert.equal(stripLabelPrefix('Trade Terms: FOB.', '贸易条款：FOB。'), 'Trade Terms: FOB.', 'the source has its own label');
 assert.equal(stripLabelPrefix('Box 3: 2 cartons', '两箱'), 'Box 3: 2 cartons', 'a prefix with a number is never dropped');
 assert.equal(stripLabelPrefix('Pack: 2 cartons', '三箱'), 'Pack: 2 cartons', 'nor when the rest no longer matches the numbers');
 assert.equal(stripLabelPrefix('This is a long sentence that happens to have: a colon', '句子'), 'This is a long sentence that happens to have: a colon');
 const china = [field('中国')];
 assert.deepEqual(validateTranslations([{id: '0', text: 'Country of Origin: China'}], china, 'en').translations, ['China']);
 assert.deepEqual(validateTranslations([{id: '0', text: 'Xuất xứ: Trung Quốc'}], china, 'vi').translations, ['Xuất xứ: Trung Quốc'], 'Vietnamese is left as before');
});

test('the four new prompts ask for ± and forbid column names; the Vietnamese prompt is unchanged', () => {
 assert.equal(createHash('sha256').update(translationPrompt).digest('hex'), 'c18705f534c037d0967d990d1fd960e455a44d296dc2f701defb91410cd2522c');
 for (const language of ['en', 'es', 'de', 'fr'] as const) {
  const prompt = translationPromptFor(language);
  assert.ok(prompt.includes('“上下 X%”“正负 X%”“±X%”要译成表示正负的写法（如 ±10%），不能只写 X%'), language);
  assert.ok(prompt.includes('text 里不要再写栏目名'), language);
  assert.ok(prompt.includes('计量单位按 context 说明的单数或复数翻译'), language);
 }
});

test('the worker keeps the good lines of a batch, leaves the wrong one empty, and a retry sends only that one', async t => {
 const data = seed(); const q = createOrder(data.templates[0], data);
 Object.assign(q.company, {nameEn: 'Example Co.', addressEn: '1 Road'});
 q.schemes[0].products[0].name = '特殊玻璃瓶'; q.doc!.docs!.proforma.terms[0].text = '数量会有上下百分之十的浮动';
 let saved: TranslationEntry[] = []; const statuses: string[] = []; const sent: string[][] = [];
 t.mock.method(store.pool, 'query', async (sql: string, args: any[]) => {
  if (sql.startsWith('SELECT entries')) return {rows: [{entries: saved}]};
  if (sql.startsWith('UPDATE localizations SET entries')) { saved = JSON.parse(args[2]); statuses.push(args[4]); return {rowCount: 1}; }
  throw new Error(sql);
 });
 t.mock.method(translationBudget, 'reserve', async () => ({} as any));
 let wrong = true;
 t.mock.method(globalThis, 'fetch', async (_url: unknown, options: any) => {
  const batch = JSON.parse(JSON.parse(options.body).contents[0].parts[0].text); sent.push(batch.map((x: any) => x.text));
  const items = batch.map((x: any) => ({id: x.id, text: x.text.includes('浮动') && wrong ? 'Toleranz 15%' : x.text.replace(/[　-〿㐀-鿿＀-￯]+/g, 'Text') || 'Text'}));
  return new Response(JSON.stringify({candidates: [{finishReason: 'STOP', content: {parts: [{text: JSON.stringify(items)}]}}]}));
 });
 const job = {id: 'job', quote_id: q.id, revision: 1, quote: q, strategy: 'gemini-de-v1', token: 'token', usage: {}};
 await assert.rejects(runLocalization(job, new AbortController().signal), /有 1 条译文里的数字和原文对不上.*修改德语/);
 const total = translationFields(q, 'de').length;
 assert.equal(saved.length, total - 1, 'every other line is saved');
 assert.ok(!saved.some(e => e.source.includes('浮动')));
 wrong = false;
 await runLocalization(job, new AbortController().signal);
 assert.equal(sent.length, 2); assert.equal(sent[1].length, 1, 'the retry sends only the missing line'); assert.match(sent[1][0], /浮动/);
 assert.equal(statuses.at(-1), 'succeeded'); assert.equal(saved.length, total);
});

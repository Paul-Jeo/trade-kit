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

test('only the exact column name of that field is dropped; words of the text are never lost (F6)', () => {
 assert.equal(stripLabelPrefix('Country of Origin: China', '中国', '原产地', 'en'), 'China');
 assert.equal(stripLabelPrefix('País de origen: China', '中国', '原产地', 'es'), 'China');
 assert.equal(stripLabelPrefix('Port of Loading: Tianjin Port', '天津港', '起运地', 'en'), 'Tianjin Port');
 assert.equal(stripLabelPrefix('Xuất xứ: Trung Quốc', '中国', '原产地', 'vi'), 'Trung Quốc', 'Vietnamese too (Yuri 2026-11-17)');
 // Text that merely contains a colon stays whole.
 const remark = '单证备注条款，保留段内换行';
 assert.equal(stripLabelPrefix('Do not stack: fragile glass', '易碎玻璃禁止堆叠', remark, 'en'), 'Do not stack: fragile glass');
 assert.equal(stripLabelPrefix('Cấm xếp chồng: thủy tinh dễ vỡ', '易碎玻璃禁止堆叠', remark, 'vi'), 'Cấm xếp chồng: thủy tinh dễ vỡ');
 assert.equal(stripLabelPrefix('Kit: jar and lid', '储物罐套装', '产品名称', 'en'), 'Kit: jar and lid', 'a product name with a colon');
 assert.equal(stripLabelPrefix('Lid: bamboo, ring: silicone', '竹盖，硅胶圈', '产品规格', 'de'), 'Lid: bamboo, ring: silicone', 'a specification with colons');
 assert.equal(stripLabelPrefix('Origin: China', '中国', '运输方式', 'en'), 'Origin: China', 'a column name of another field stays');
 assert.equal(stripLabelPrefix('Trade Terms: FOB.', '贸易条款：FOB。', '贸易术语及指定地点', 'en'), 'Trade Terms: FOB.', 'the source has its own label');
 assert.equal(stripLabelPrefix('Origin: 2 China', '中国', '原产地', 'en'), 'Origin: 2 China', 'never when the numbers would change');
 const stack = [field('易碎玻璃禁止堆叠', remark)];
 assert.deepEqual(validateTranslations([{id: '0', text: 'Do not stack: fragile glass'}], stack, 'en').translations, ['Do not stack: fragile glass']);
 assert.deepEqual(validateTranslations([{id: '0', text: 'Country of Origin: China'}], [field('中国')], 'en').translations, ['China']);
});

test('Vietnamese results are the same as before the change except the exact column names', () => {
 // Each line: context, source, model answer, result before phase 001 (stripContextEcho only).
 const cases: [string, string, string, string][] = [
  ['产品名称', '装辣椒的食品储存罐', 'Tên sản phẩm: Hũ đựng ớt', 'Hũ đựng ớt'],
  ['产品规格', '高度：', 'Thông số sản phẩm: Chiều cao:', 'Chiều cao:'],
  ['产品规格', '500 ml', 'Quy cách sản phẩm: 500 ml', '500 ml'],
  ['单证备注条款，保留段内换行', '易碎玻璃禁止堆叠', 'Cấm xếp chồng: thủy tinh dễ vỡ', 'Cấm xếp chồng: thủy tinh dễ vỡ'],
  ['付款方式', 'T/T，下单预付 50%', 'T/T, thanh toán trước 50%', 'T/T, thanh toán trước 50%'],
  ['运输方式', '海运', 'Vận chuyển đường biển', 'Vận chuyển đường biển'],
  ['产品名称', '双层玻璃咖啡杯', 'Cốc cà phê thủy tinh hai lớp', 'Cốc cà phê thủy tinh hai lớp'],
 ];
 const fields = cases.map(([context, source]) => field(source, context));
 const answer = cases.map(([, , text], i) => ({id: String(i), text: protectedText(cases[i][1]).values.reduce((t, v, k) => t.replace(v, `__K${k}__`), text)}));
 assert.deepEqual(validateTranslations(answer, fields, 'vi').translations, cases.map(c => c[3]));
 // The one intended change: an exact column name in front of the origin.
 assert.deepEqual(validateTranslations([{id: '0', text: 'Xuất xứ: Trung Quốc'}], [field('中国')], 'vi').translations, ['Trung Quốc']);
});

test('the four new prompts ask for ± and forbid column names; the Vietnamese prompt only gains the column-name sentence', () => {
 assert.equal(createHash('sha256').update(translationPrompt).digest('hex'), 'cb3be1b6d73b1ddaba43438c0501c04e449db783ad1821e02b56209aeedb0305');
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
 t.mock.method(store, 'glossary', async () => ({}));
 t.mock.method(store.pool, 'query', async (sql: string, args: any[]) => {
  if (sql.startsWith('SELECT entries')) return {rows: [{entries: saved}]};
  if (sql.startsWith('UPDATE localizations SET entries')) { saved = JSON.parse(args[2]); statuses.push(args[4]); return {rowCount: 1}; }
  throw new Error(sql);
 });
 t.mock.method(translationBudget, 'reserve', async () => ({} as any));
 let wrong = true;
 t.mock.method(globalThis, 'fetch', async (_url: unknown, options: any) => {
  const batch = JSON.parse(JSON.parse(options.body).messages[1].content); sent.push(batch.map((x: any) => x.text));
  const items = batch.map((x: any) => ({id: x.id, text: x.text.includes('浮动') && wrong ? 'Toleranz 15%' : x.text.replace(/[　-〿㐀-鿿＀-￯]+/g, 'Text') || 'Text'}));
  return new Response(JSON.stringify({choices: [{finish_reason: 'stop', message: {content: JSON.stringify({translations: items})}}]}));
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

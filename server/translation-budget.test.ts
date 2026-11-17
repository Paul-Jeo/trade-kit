// Phase 001 (T025): at most 200 translation requests a day unless configured otherwise.
import test from 'node:test';
import assert from 'node:assert/strict';
import {TranslationBudget, effectiveLimits, translationDailyCap} from './translation-budget.ts';

// A stand-in for the translation_budgets row, so no database is needed.
function database() {
 const row = {day_start: '1970-01-01', month_start: '1970-01-01', day_used: 0, month_used: 0};
 const client = {query: async (sql: string, args: any[]) => {
  if (sql.startsWith('INSERT INTO translation_budgets')) return {rows: []};
  if (sql.startsWith('SELECT day_start')) return {rows: [{...row}]};
  if (sql.startsWith('UPDATE translation_budgets')) { Object.assign(row, {day_start: args[1], month_start: args[2], day_used: args[3], month_used: args[4]}); return {rows: []}; }
  throw new Error(sql);
 }};
 return {row, db: {migrate: async () => {}, transaction: async (fn: any) => fn(client)} as any};
}
function withEnv(values: Record<string, string | undefined>, fn: () => Promise<void> | void) {
 const names = ['QUOTE_TRANSLATION_DAILY_CAP', 'QUOTE_GEMINI_DAILY_LIMIT', 'QUOTE_GEMINI_MONTHLY_LIMIT'];
 const previous = Object.fromEntries(names.map(n => [n, process.env[n]]));
 for (const n of names) { if (values[n] === undefined) delete process.env[n]; else process.env[n] = values[n]; }
 return Promise.resolve(fn()).finally(() => { for (const n of names) { if (previous[n] === undefined) delete process.env[n]; else process.env[n] = previous[n]; } });
}

test('the daily cap is 200 unless set to a whole number; other values fall back to 200 and are logged', t => {
 const logged: string[] = []; t.mock.method(process.stderr, 'write', (s: string) => { logged.push(s); return true; });
 assert.equal(translationDailyCap({}), 200);
 assert.equal(translationDailyCap({QUOTE_TRANSLATION_DAILY_CAP: '2'}), 2);
 assert.equal(translationDailyCap({QUOTE_TRANSLATION_DAILY_CAP: '0'}), 0);
 assert.equal(logged.length, 0);
 for (const value of ['', 'abc', '-1', '1.5', 'unlimited', '9007199254740992']) assert.equal(translationDailyCap({QUOTE_TRANSLATION_DAILY_CAP: value}), 200, value);
 assert.equal(logged.length, 6);
 assert.ok(logged.every(s => s.includes('translation-daily-cap-invalid')));
});

test('the smaller of the cap and the Gemini daily limit counts', () => {
 assert.deepEqual(effectiveLimits({}), {daily: 200, monthly: null, capped: true});
 assert.deepEqual(effectiveLimits({QUOTE_GEMINI_DAILY_LIMIT: '50'}), {daily: 50, monthly: null, capped: false});
 assert.deepEqual(effectiveLimits({QUOTE_GEMINI_DAILY_LIMIT: '500', QUOTE_GEMINI_MONTHLY_LIMIT: '900'}), {daily: 200, monthly: 900, capped: true});
 assert.deepEqual(effectiveLimits({QUOTE_GEMINI_DAILY_LIMIT: 'unlimited', QUOTE_TRANSLATION_DAILY_CAP: '2'}), {daily: 2, monthly: null, capped: true});
});

test('the third request of a day capped at two is refused in plain words; reading still works', () => withEnv({QUOTE_TRANSLATION_DAILY_CAP: '2'}, async () => {
 const {row, db} = database();
 const budget = new TranslationBudget(db, 'test', () => new Date('2026-11-17T10:00:00.000Z'));
 await budget.reserve(); await budget.reserve();
 await assert.rejects(budget.reserve(), {status: 429, message: '今天的翻译次数用完了，明天恢复（北京时间 11月18日 08:00 起）。已经翻好的内容可以照常查看、修改和下载。'});
 assert.equal(row.day_used, 2, 'a refused request is not counted');
 const status = await budget.read();
 assert.equal(status.blocked, true); assert.equal(status.daily.limit, 2); assert.equal(status.daily.used, 2);
 assert.equal(status.retryAt, '2026-11-18T00:00:00.000Z');
 // The next day starts again.
 const tomorrow = new TranslationBudget(db, 'test', () => new Date('2026-11-18T00:00:01.000Z'));
 await tomorrow.reserve(); assert.equal(row.day_used, 1);
}));

test('a lower Gemini daily limit keeps its own message', () => withEnv({QUOTE_GEMINI_DAILY_LIMIT: '1'}, async () => {
 const {db} = database();
 const budget = new TranslationBudget(db, 'test', () => new Date('2026-11-17T10:00:00.000Z'));
 await budget.reserve();
 await assert.rejects(budget.reserve(), /日次数已达上限/);
}));

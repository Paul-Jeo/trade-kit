import { test } from 'node:test';
import assert from 'node:assert/strict';
import { translationLimits, utcPeriods } from '../../server/translation-budget.ts';

test('limits default to unlimited; zero is explicit stop', () => {
 assert.deepEqual(translationLimits({QUOTE_TRANSLATION_DAILY_REQUEST_LIMIT:'2',QUOTE_GEMINI_DAILY_LIMIT:'4',QUOTE_TRANSLATION_DAILY_CHAR_LIMIT:'500'}), {daily:2,monthly:null,dailyChars:500});
 assert.deepEqual(translationLimits({}), {daily:null,monthly:null});
 assert.deepEqual(translationLimits({QUOTE_GEMINI_DAILY_LIMIT:'unlimited',QUOTE_GEMINI_MONTHLY_LIMIT:'unlimited'}), {daily:null,monthly:null});
 assert.deepEqual(translationLimits({QUOTE_GEMINI_DAILY_LIMIT:'0',QUOTE_GEMINI_MONTHLY_LIMIT:'35'}), {daily:0,monthly:35});
 for (const value of ['', ' ', '-1', '1.5', 'NaN', 'Infinity', '2e2', '20x', '9007199254740992']) {
  for (const name of ['QUOTE_GEMINI_DAILY_LIMIT','QUOTE_GEMINI_MONTHLY_LIMIT','QUOTE_TRANSLATION_DAILY_CHAR_LIMIT','QUOTE_TRANSLATION_DAILY_REQUEST_LIMIT'])
   assert.throws(() => translationLimits({[name]:value}), /配置无效.*外发已停止/);
 }
});
test('UTC calendar boundaries include leap day and year change', () => {
 assert.deepEqual(utcPeriods(new Date('2028-02-28T23:59:59.999Z')), {
  day:'2028-02-28',month:'2028-02-01',dayReset:'2028-02-29T00:00:00.000Z',monthReset:'2028-03-01T00:00:00.000Z',
 });
 assert.equal(utcPeriods(new Date('2028-02-29T23:59:59.999Z')).dayReset,'2028-03-01T00:00:00.000Z');
 const year=utcPeriods(new Date('2026-12-31T19:00:00-05:00'));
 assert.equal(year.day,'2027-01-01');assert.equal(year.monthReset,'2027-02-01T00:00:00.000Z');
 assert.throws(()=>utcPeriods(new Date('invalid')),/Invalid budget clock/);
});

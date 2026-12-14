import assert from 'node:assert/strict';
import {test} from 'node:test';
import {layoutLanguages} from './companies.ts';
import {previewLanguage} from './orders/preview.ts';

test('preview keeps legacy language precedence and falls back to Chinese when unavailable', () => {
  const formal = layoutLanguages('formal');
  const dongming = layoutLanguages('dongming');
  assert.equal(previewLanguage(formal, 'fr', 'es', 'vi'), 'fr');
  assert.equal(previewLanguage(formal, undefined, 'es', 'vi'), 'es');
  assert.equal(previewLanguage(formal, undefined, undefined, 'vi'), 'vi');
  assert.equal(previewLanguage(formal), 'zh');
  assert.equal(previewLanguage(dongming, undefined, 'es', 'vi'), 'zh');
  assert.equal(previewLanguage(dongming, 'es', 'vi', 'zh'), 'zh');
});

test('preview prefers the order language when available and respects a manual selection', () => {
  assert.equal(previewLanguage(layoutLanguages('formal'), undefined, 'en', 'vi', 'es'), 'es');
  assert.equal(previewLanguage(layoutLanguages('dongming'), undefined, 'vi', 'zh', 'es'), 'vi');
  assert.equal(previewLanguage(layoutLanguages('formal'), 'fr', 'en', 'vi', 'es'), 'fr');
});

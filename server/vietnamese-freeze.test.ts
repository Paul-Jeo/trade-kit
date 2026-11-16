// Locked by phase 001 (T004). Vietnamese order documents (quotation, PI, CI, packing list
// and the bilingual contract) keep the same text and page count in both layouts.
// The order is stored as it was saved before phase 001 (no company id, no foreign names).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildRenderInput} from './render-input.ts';
import {validateQuote} from './quote-validation.ts';
import {currentRenderer, fakeLocalization, fontFingerprint, pdfText, readJson, render} from '../tests/freeze/helpers.ts';

const {order, vi} = readJson('vietnamese-order.json');
const baseline = readJson('vietnamese-baseline.json');
const views = ['quotation', 'proforma', 'commercial', 'packing', 'contract'] as const;

test('the stored order is still accepted', () => {
  assert.doesNotThrow(() => validateQuote(structuredClone(order)));
  assert.equal(order.companyId, undefined);
  assert.deepEqual(Object.keys(baseline.cases).sort(), ['formal', 'dongming'].flatMap(l => views.map(v => `${l}/${v}`)).sort());
});

test('Vietnamese order documents keep their text and page count', t => {
  if (fontFingerprint() !== baseline.fonts) return t.skip('fonts differ from the machine that recorded the baseline; text extraction depends on fonts');
  const dir = mkdtempSync(join(tmpdir(), 'vi-freeze-'));
  try {
    const localization = fakeLocalization(order, vi);
    for (const layout of ['formal', 'dongming'] as const) for (const view of views) {
      const name = `${layout}-${view}`;
      render(currentRenderer, buildRenderInput(structuredClone(order), layout, localization, view), dir, name);
      const pages = pdfText(join(dir, name, 'quote.pdf'));
      const expected = baseline.cases[`${layout}/${view}`];
      assert.equal(pages.length, expected.pageCount, `${name}: page count`);
      assert.deepEqual(pages, expected.pages, `${name}: text`);
    }
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

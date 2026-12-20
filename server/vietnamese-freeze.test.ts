import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {numericIdentity} from '../src/translation-numbers.ts';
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

test('Vietnamese order documents keep their text and page count', () => {
  const sameFonts = fontFingerprint() === baseline.fonts;
  const dir = mkdtempSync(join(tmpdir(), 'vi-freeze-'));
  try {
    const localization = fakeLocalization(order, vi);
    for (const entry of localization.entries)
      assert.equal(numericIdentity(entry.source), numericIdentity(entry.text), entry.id);
    for (const layout of ['formal', 'dongming'] as const) for (const view of views) {
      const name = `${layout}-${view}`;
      render(currentRenderer, buildRenderInput(structuredClone(order), layout, localization, view), dir, name);
      const pages = pdfText(join(dir, name, 'quote.pdf'));
      const expected = baseline.cases[`${layout}/${view}`];
      const text = pages.join('').replace(/\s/g, '');
      for (const value of [order.company.name, order.customer, order.doc.docs[view].number, 'Trang',
        ...(view === 'contract' ? ['货物购销合同', 'HỢP ĐỒNG MUA BÁN HÀNG HÓA'] : ['WB-500'])])
        assert.ok(text.includes(value.replace(/\s/g, '')), name + ' missing ' + value);
      if (sameFonts) {
        const trimLines = (ps: string[]) => ps.map(p => p.split('\n').map(l => l.trim()).join('\n'));
        assert.equal(pages.length, expected.pageCount, name);
        assert.deepEqual(trimLines(pages), trimLines(expected.pages), name);
      }
    }
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

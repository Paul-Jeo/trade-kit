import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {currentRenderer, fakeLocalization, fontFingerprint, pdfText, readJson, render} from '../tests/freeze/helpers.ts';
import {buildRenderInput} from './render-input.ts';

const {order, vi} = readJson('vietnamese-order.json');
// Recorded before phase 002 changed the renderer. The sales contract is bilingual.
const baseline = JSON.parse(readFileSync(new URL('./phase2-guard-baseline.json', import.meta.url), 'utf8'));
const views = ['quotation', 'proforma', 'commercial', 'packing', 'contract'] as const;
const fonts = fontFingerprint();

for (const layout of ['formal', 'dongming'] as const) {
  for (const language of ['zh', 'vi'] as const) {
    test(`phase 002 preserves all five documents for ${layout}/${language}`, t => {
      if (fonts !== baseline.fonts) return t.skip('fonts differ from the machine that recorded the baseline');
      const dir = mkdtempSync(join(tmpdir(), 'phase2-guard-'));
      try {
        const localization = language === 'vi' ? fakeLocalization(order, vi) : undefined;
        for (const view of views) {
          const expected = baseline.cases[`${layout}/${language}/${view}`];
          render(currentRenderer, buildRenderInput(structuredClone(order), layout, localization, view), dir, view);
          const pages = pdfText(join(dir, view, 'quote.pdf'));
          const trimLines = (ps: string[]) => ps.map(p => p.split('\n').map(l => l.trim()).join('\n'));
          assert.equal(pages.length, expected.pageCount, `${view}: page count`);
          assert.deepEqual(trimLines(pages), trimLines(expected.pages), `${view}: text`);
        }
      } finally { rmSync(dir, {recursive: true, force: true}); }
    });
  }
}

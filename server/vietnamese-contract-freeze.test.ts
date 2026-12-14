import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildRenderInput} from './render-input.ts';
import {currentRenderer, fakeLocalization, fontFingerprint, readJson, render} from '../tests/freeze/helpers.ts';

const {order, vi} = readJson('vietnamese-order.json');
const fixture = (file: string) => new URL(`../src/fixtures/${file}`, import.meta.url);
// Recorded with eee35bc before phase 005 changed the renderer or its inputs.
const baseline = JSON.parse(readFileSync(fixture('vi-contract-render-input.json'), 'utf8'));
const baselineFonts = '1cc536078dffcd4a0213338de477c2bdd95d0bce2219146f53e424f34f6c556a';
const input = (layout: 'formal' | 'dongming') =>
  buildRenderInput(structuredClone(order), layout, fakeLocalization(order, vi), 'contract');

test('Vietnamese contract render input matches the pre-phase-005 baseline', () => {
  for (const layout of ['formal', 'dongming'] as const) {
    assert.deepEqual(input(layout), baseline[layout], layout);
  }
});

test('Vietnamese formal and Dongming contract PDFs match the baseline byte for byte', t => {
  if (fontFingerprint() !== baselineFonts) return t.skip('fonts differ from the recorded PDF baseline');
  const dir = mkdtempSync(join(tmpdir(), 'vi-contract-freeze-'));
  try {
    for (const layout of ['formal', 'dongming'] as const) {
      const actual = render(currentRenderer, input(layout), dir, layout);
      const expected = readFileSync(fixture(`vi-contract-${layout}.pdf`));
      assert.ok(actual.equals(expected), layout);
    }
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

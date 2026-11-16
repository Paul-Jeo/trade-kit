// Locked by phase 001 (T003). Legacy multi-scheme quotations must render byte-identical
// PDFs in Chinese and Vietnamese. Baselines come from the code before the phase started.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildRenderInput} from './render-input.ts';
import {baselineRenderer, currentRenderer, fakeLocalization, fontFingerprint, readJson, render, sha256} from '../tests/freeze/helpers.ts';

const {quotes, vi} = readJson('legacy-quotes.json');
const baseline = readJson('legacy-baseline.json');
const cases = quotes.flatMap((c: {name: string; quote: any}) => ['zh', 'vi'].map(language => ({...c, language, key: `${c.name}/${language}`})));
const input = (c: typeof cases[number]) => buildRenderInput(c.quote, c.quote.template.layout, c.language === 'vi' ? fakeLocalization(c.quote, vi) : undefined);

test('legacy quotations have no docType and cover both languages', () => {
  assert.equal(cases.length, 8);
  for (const c of cases) assert.equal(c.quote.docType, undefined);
  assert.deepEqual(Object.keys(baseline.cases).sort(), cases.map((c: {key: string}) => c.key).sort());
});

test('legacy quotation render input is unchanged', () => {
  for (const c of cases) assert.equal(sha256(JSON.stringify(input(c))), baseline.cases[c.key].input, c.key);
});

test('legacy quotation PDFs are byte-identical to the renderer before phase 001', () => {
  const dir = mkdtempSync(join(tmpdir(), 'legacy-freeze-'));
  try {
    const before = baselineRenderer(dir);
    for (const c of cases) {
      const now = render(currentRenderer, input(c), dir, `${c.name}-${c.language}-now`);
      const old = render(before, input(c), dir, `${c.name}-${c.language}-old`);
      assert.ok(now.equals(old), `${c.key}: PDF bytes differ from the baseline renderer`);
    }
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('legacy quotation PDFs match the recorded checksums on the baseline fonts', t => {
  if (fontFingerprint() !== baseline.fonts) return t.skip('fonts differ from the machine that recorded the baseline; byte comparison against the baseline renderer still runs');
  const dir = mkdtempSync(join(tmpdir(), 'legacy-freeze-'));
  try {
    for (const c of cases) assert.equal(sha256(render(currentRenderer, input(c), dir, `${c.name}-${c.language}`)), baseline.cases[c.key].pdf, c.key);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

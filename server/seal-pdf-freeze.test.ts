import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {currentRenderer, fontFingerprint, python, render, sha256} from '../tests/freeze/helpers.ts';
import {sealBaselineRenderer, sealPdfCases, sealPdfInput} from './seal-pdf.fixture.ts';

const recorded = JSON.parse(readFileSync(new URL('./seal-pdf-baseline.json', import.meta.url), 'utf8'));
test('unstamped PDF bytes match the pre-seal renderer across every supported layout, document and language', () => {
  assert.deepEqual(Object.keys(recorded.cases).sort(), sealPdfCases.map(c => c.key).sort());
  const dir = mkdtempSync(join(tmpdir(), 'seal-freeze-'));
  const previewScale = process.env.QUOTE_PREVIEW_SCALE;
  process.env.QUOTE_PREVIEW_SCALE = '0.25';
  try {
    const before = sealBaselineRenderer(dir);
    const reportlab = execFileSync(python, ['-c', 'import reportlab; print(reportlab.Version)'], {encoding:'utf8'}).trim();
    const recordedEnvironment = fontFingerprint() === recorded.fonts && reportlab === recorded.reportlab;
    for (const c of sealPdfCases) {
      const input = sealPdfInput(c);
      const baseline = render(before, input, dir, c.key + '-baseline');
      const current = render(currentRenderer, input, dir, c.key);
      assert.ok(current.equals(baseline), `${c.key}: PDF bytes changed`);
      if (recordedEnvironment) assert.equal(sha256(current), recorded.cases[c.key], c.key);
    }
  } finally {
    if (previewScale === undefined) delete process.env.QUOTE_PREVIEW_SCALE;
    else process.env.QUOTE_PREVIEW_SCALE = previewScale;
    rmSync(dir, {recursive: true, force: true});
  }
});

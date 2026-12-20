import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {currentRenderer, fontFingerprint, sealBaselineRenderer, pdfText, python, render, sha256} from '../tests/freeze/helpers.ts';
import {sealPdfCases, sealPdfInput} from './seal-pdf.fixture.ts';

const recorded = JSON.parse(readFileSync(new URL('./seal-pdf-baseline.json', import.meta.url), 'utf8'));
test('unstamped PDF bytes match the historical layout for every supported document and language', () => {
  assert.deepEqual(Object.keys(recorded.cases).sort(), sealPdfCases.map(c => c.key).sort());
  const dir = mkdtempSync(join(tmpdir(), 'seal-freeze-'));
  const previewScale = process.env.QUOTE_PREVIEW_SCALE;
  process.env.QUOTE_PREVIEW_SCALE = '0.25';
  try {
    const before = sealBaselineRenderer(dir);
    // 40986b5 added a seller panel to the header shared by formal and parameter quotations.
    const sellerPanel = sealBaselineRenderer(dir, '40986b54314917ad949f4467643da201501ea440');
    const reportlab = execFileSync(python, ['-c', 'import reportlab; print(reportlab.Version)'], {encoding:'utf8'}).trim();
    const recordedEnvironment = fontFingerprint() === recorded.fonts && reportlab === recorded.reportlab;
    for (const c of sealPdfCases) {
      const input = sealPdfInput(c);
      const baseline = render(before, input, dir, c.key + '-baseline');
      const current = render(currentRenderer, input, dir, c.key);
      if (recordedEnvironment) assert.equal(sha256(baseline), recorded.cases[c.key], c.key);
      if (c.view === 'contract' && c.language === 'vi') {
        const text = pdfText(join(dir, c.key, 'quote.pdf')).join('').replace(/\s/g, '');
        for (const label of ['货物购销合同', 'HỢPĐỒNGMUABÁNHÀNGHÓA', 'CONTRACT-SEAL-QA', 'ExampleBuyer'])
          assert.ok(text.includes(label), c.key + ' missing ' + label);
      } else if (c.view === 'quotation' && (c.layout === 'formal' || c.layout === 'paramSheet')) {
        const withSeller = render(sellerPanel, input, dir, c.key + '-seller');
        assert.ok(current.equals(withSeller), `${c.key}: seller panel changed`);
        const contact = {...input, company: {...input.company, partner: 'Local contact'}};
        const oldPanel = render(before, contact, dir, c.key + '-contact-baseline');
        assert.ok(render(currentRenderer, contact, dir, c.key + '-contact').equals(oldPanel), `${c.key}: contact panel changed`);
      } else {
        assert.ok(current.equals(baseline), `${c.key}: PDF bytes changed`);
      }
    }
  } finally {
    if (previewScale === undefined) delete process.env.QUOTE_PREVIEW_SCALE;
    else process.env.QUOTE_PREVIEW_SCALE = previewScale;
    rmSync(dir, {recursive: true, force: true});
  }
});

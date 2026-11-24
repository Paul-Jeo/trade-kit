import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import type {DocType, Quote} from '../src/domain.ts';
import {translationFields, type Localization, type TranslationLanguage} from '../src/localization.ts';
import {currentRenderer, pdfText, readJson, render} from '../tests/freeze/helpers.ts';
import {buildRenderInput} from './render-input.ts';

const {order: sample} = readJson('vietnamese-order.json');
function order(): Quote {
  const q: Quote = structuredClone(sample);
  q.currency = 'USD';
  Object.assign(q.company, {nameEn: 'Example Seller', addressEn: 'Example Seller Road'});
  const s = q.schemes[0];
  s.products = [s.products[0]];
  const p = s.products[0];
  Object.assign(p, {quantity: '2', unit: 'pcs', price: '1500', image: ''});
  Object.assign(p.packing!, {cartons: '1234', netWeight: '1234.5', grossWeight: '2345.6', volume: '1234.567'});
  Object.assign(s, {fees: [{id: 'fee', name: 'Tooling', amount: '1234.5'}], discount: '', freight: '', insurance: ''});
  return q;
}

function documentText(q: Quote, language: TranslationLanguage, view: DocType, dir: string) {
  const entries = translationFields(q, language).map(f => ({...f, text: f.fixed ?? f.source, origin: 'manual' as const}));
  const localization: Localization = {
    id: 'number-format', quoteId: q.id, revision: q.revision, version: 1,
    status: 'succeeded', model: 'test', entries, language,
  };
  render(currentRenderer, buildRenderInput(q, 'formal', localization, view), dir, view);
  return pdfText(join(dir, view, 'quote.pdf')).join('\n');
}

function assertPrinted(text: string, values: string[]) {
  for (const value of values) {
    const literal = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.match(text, new RegExp(`(?<![\\d.,\u202f])${literal}(?![\\d.,\u202f])`), `PDF should print ${JSON.stringify(value)}`);
  }
}

const cases = {
  en: {invoice: ['1,500.00', '3,000.00', '1,234.50', 'USD 4,234.50'], packing: ['1,234 CTNS', '1,234.50 KG', '2,345.60 KG', '1,234.567 CBM']},
  es: {invoice: ['1.500,00', '3.000,00', '1.234,50', 'USD 4.234,50'], packing: ['1.234 CTNS', '1.234,50 KG', '2.345,60 KG', '1.234,567 CBM']},
  de: {invoice: ['1.500,00', '3.000,00', '1.234,50', 'USD 4.234,50'], packing: ['1.234 CTNS', '1.234,50 KG', '2.345,60 KG', '1.234,567 CBM']},
  fr: {invoice: ['1\u202f500,00', '3\u202f000,00', '1\u202f234,50', 'USD 4\u202f234,50'], packing: ['1\u202f234 CTNS', '1\u202f234,50 KG', '2\u202f345,60 KG', '1\u202f234,567 CBM']},
} as const;

for (const language of ['en', 'es', 'de', 'fr'] as const) {
  test(`formal PI and packing list print numbers in ${language}`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'number-format-'));
    try {
      const q = order();
      assertPrinted(documentText(q, language, 'proforma', dir), [...cases[language].invoice, '2 pcs']);
      assertPrinted(documentText(q, language, 'packing', dir), [...cases[language].packing, '2 pcs']);
    } finally { rmSync(dir, {recursive: true, force: true}); }
  });
}

test('a VND invoice uses the language grouping and no decimal places', () => {
  const dir = mkdtempSync(join(tmpdir(), 'number-format-'));
  try {
    const q = order();
    q.currency = 'VND';
    const text = documentText(q, 'de', 'proforma', dir);
    assertPrinted(text, ['1.500', '3.000', '1.235', 'VND 4.235']);
    assert.doesNotMatch(text, /\b(?:1\.500|3\.000|1\.235|4\.235),\d/);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

// T027 finding 4: a French or Spanish label equal to its English caption prints once.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {seed} from '../src/seed.fixture.ts';
import {createOrder} from '../src/documents.ts';
import {translationFields, type TranslationLanguage} from '../src/localization.ts';
import {buildRenderInput} from './render-input.ts';
import {currentRenderer, pdfText, render} from '../tests/freeze/helpers.ts';

test('no label is printed twice in French and Spanish', () => {
 const data = seed(); const q = createOrder(data.templates[0], data);
 Object.assign(q.company, {nameEn: 'Example Co., Ltd.', addressEn: '1 Example Road'}); q.customer = 'Buyer';
 Object.assign(q.schemes[0].products[0], {name: '保温杯', quantity: '10', price: '2'});
 q.doc!.bank = {beneficiary: 'EXAMPLE CO', account: '0000', bank: 'EXAMPLE BANK', swift: 'EXAMPX', bankAddress: '1 ROAD'};
 const dir = mkdtempSync(join(tmpdir(), 'captions-'));
 try {
  for (const language of ['fr', 'es'] as const satisfies readonly TranslationLanguage[]) for (const view of ['quotation', 'proforma'] as const) {
   const loc = {id: language, quoteId: q.id, revision: 1, version: 1, status: 'succeeded' as const, model: 't', language,
    entries: translationFields(q, language).map(f => ({...f, text: f.fixed ?? (/[㐀-鿿]/.test(f.source) ? 'Texte' : f.source), origin: 'manual' as const}))};
   render(currentRenderer, buildRenderInput(q, 'formal', loc, view), dir, `${language}-${view}`);
   const text = pdfText(join(dir, `${language}-${view}`, 'quote.pdf')).join(' ').replace(/\s+/g, ' ');
   for (const repeated of ['Signature Signature', 'Date Date', 'Subtotal Subtotal', 'SWIFT Swift', 'Incoterm Incoterm', 'Total TOTAL'])
    assert.ok(!text.includes(repeated), `${language} ${view}: ${repeated}`);
  }
 } finally { rmSync(dir, {recursive: true, force: true}); }
});

// Second review F5: an empty Chinese address must not drop the English address from English,
// Spanish, German and French documents. Vietnamese is unchanged.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {seed} from '../src/seed.fixture.ts';
import {createOrder} from '../src/documents.ts';
import {newCompany, saveCompany, upgradeCompanies} from '../src/companies.ts';
import {translationFields, type TranslationLanguage} from '../src/localization.ts';
import {buildRenderInput} from './render-input.ts';
import {currentRenderer, pdfText, render} from '../tests/freeze/helpers.ts';

function order() {
 const data = saveCompany(upgradeCompanies(seed()), {...newCompany(), id: 'company-a', name: '虚构机械有限公司', address: '',
  nameEn: 'Example Machinery Co., Ltd.', addressEn: 'No. 1 Industry Road, Example City'});
 const q = createOrder(data.templates[0], data, 'company-a'); q.customer = 'Example Buyer';
 Object.assign(q.schemes[0].products[0], {name: '保温杯', quantity: '10', price: '2'});
 return q;
}
const localization = (q: ReturnType<typeof order>, language: TranslationLanguage) => ({id: language, quoteId: q.id, revision: q.revision, version: 1, status: 'succeeded' as const, model: 'test', language,
 entries: translationFields(q, language).map(f => ({...f, text: f.fixed ?? (/[㐀-鿿]/.test(f.source) ? 'Text' : f.source), origin: 'manual' as const}))});

test('with an empty Chinese address the English address is in the render input and the PDF of all four languages', () => {
 const q = order(); assert.equal(q.company.address, '');
 const dir = mkdtempSync(join(tmpdir(), 'foreign-address-'));
 try {
  for (const language of ['en', 'es', 'de', 'fr'] as const) {
   assert.equal(translationFields(q, language).find(f => f.id === 'company/address')?.fixed, 'No. 1 Industry Road, Example City');
   for (const view of ['quotation', 'proforma'] as const) {
    const input = buildRenderInput(q, 'formal', localization(q, language), view) as any;
    assert.equal(input.company.address, 'No. 1 Industry Road, Example City', `${language} ${view}: render input`);
    assert.equal(input.company.name, 'Example Machinery Co., Ltd.');
    render(currentRenderer, input, dir, `${language}-${view}`);
    const text = pdfText(join(dir, `${language}-${view}`, 'quote.pdf')).join('\n').replace(/\s+/g, '');
    assert.ok(text.includes('No.1IndustryRoad,ExampleCity'), `${language} ${view}: PDF`);
   }
  }
  // Vietnamese keeps its earlier behaviour: no address field when the Chinese one is empty.
  assert.equal(translationFields(q, 'vi').find(f => f.id === 'company/address'), undefined);
  assert.equal((buildRenderInput(q, 'formal', localization(q, 'vi'), 'proforma') as any).company.address, '');
 } finally { rmSync(dir, {recursive: true, force: true}); }
});

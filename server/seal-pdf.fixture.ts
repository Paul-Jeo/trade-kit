import {type Language, type Quote, type Template} from '../src/domain.ts';
import {seed} from '../src/seed.fixture.ts';
import {createOrder, docTypes} from '../src/documents.ts';
import {newCompany, saveCompany, upgradeCompanies} from '../src/companies.ts';
import {translationFields, type Localization, type TranslationLanguage} from '../src/localization.ts';
import {buildRenderInput} from './render-input.ts';

export function sealOrder() {
  const data = saveCompany(upgradeCompanies(seed()), {
    ...newCompany(), id: 'seal-test', name: '样品制造厂', address: '工业路 1 号',
    nameEn: 'Example Seller', addressEn: '1 Industry Road',
  });
  const q = createOrder(data.templates[0], data, 'seal-test');
  Object.assign(q, {id: 'seal-order', date: '2026-11-27', number: 'OR-SEAL-QA', customer: 'Example Buyer'});
  Object.assign(q.doc!, {place: '示例城市', latePolicy: '按约定', law: '中国法律', forum: '示例仲裁机构', prepayment: '30', inspectionDays: '7'});
  for (const view of docTypes) Object.assign(q.doc!.docs![view], {number: view.toUpperCase() + '-SEAL-QA', date: q.date, terms: []});
  Object.assign(q.schemes[0].products[0], {
    name: '产品样品', model: 'QA-01', spec: 'Sample', quantity: '100', price: '1.25', hsCode: '7013370000',
    packing: {packing: 'Carton', perCarton: '10', netPerCarton: '2', grossPerCarton: '3', length: '30', width: '20', height: '10', cartons: '', netWeight: '', grossWeight: '', volume: ''},
  });
  return {q, data};
}

export function sealLocalization(q: Quote, language: TranslationLanguage): Localization {
  const entries = translationFields(q, language).map(f => ({
    ...f, origin: 'manual' as const,
    text: f.fixed ?? (f.mode !== 'preserve' && /[㐀-鿿]/.test(f.source) ? 'Example text' : f.source),
  }));
  return {id: 'seal-test-' + language, quoteId: q.id, revision: q.revision, version: 1, status: 'succeeded', model: 'test', entries, language};
}

const allLanguages = ['zh', 'vi', 'en', 'es', 'de', 'fr'] as const;
const layouts = ['formal', 'modern', 'standard', 'dongming', 'paramSheet'] as const;
export const sealPdfCases = layouts.flatMap(layout =>
  docTypes.filter(view => layout !== 'paramSheet' || view === 'quotation').flatMap(view =>
    (layout === 'formal' || layout === 'paramSheet' ? allLanguages : allLanguages.slice(0, 2))
      .filter(language => view !== 'contract' || language !== 'zh')
      .map(language => ({layout, view, language, key: `${layout}-${view}-${language}`}))));

export function sealPdfInput(c: {layout: NonNullable<Template['layout']>; view: typeof docTypes[number]; language: Language}, remarks = 0) {
  const {q} = sealOrder();
  delete q.companyTemplate;
  q.template.layout = c.layout;
  q.doc!.docs![c.view].terms = Array.from({length: remarks}, (_, i) => ({id: 'note-' + i, text: '短备注'}));
  return buildRenderInput(q, c.layout, c.language === 'zh' ? undefined : sealLocalization(q, c.language), c.view);
}

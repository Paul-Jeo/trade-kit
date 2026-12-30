import {applyTranslations, usesEnglishIdentity, type Localization} from '../src/localization.ts';
import type {DocType, Product, Quote} from '../src/domain.ts';
import {companyDocumentLayout, documentTemplate, documentView, packingSummary} from '../src/documents.ts';

const sharesPreviousBlock = (row: Product, previous?: Product) =>
  row.block && previous?.block?.id === row.block.id;

function selectedImages(q: Quote) {
  if (q.doc?.showImages === false) return [];
  const rows = q.schemes[0].products;
  return rows.flatMap((row, i) =>
    sharesPreviousBlock(row, rows[i - 1]) ? [] : row.printImages?.slice(0, 3) ?? []);
}

export async function loadParamSheetImages(q: Quote, read: (ids: string[]) => Promise<ReadonlyMap<string, string>>) {
  const ids = [...new Set(selectedImages(q))];
  return ids.length ? read(ids) : new Map<string, string>();
}

// Shared by the worker and database-free pipeline tests.
// A localization without a language is Vietnamese, as saved before other languages existed.
export function buildRenderInput(q: Quote, layout: Quote['template']['layout'], localization?: Localization, view?: DocType, images: ReadonlyMap<string, string> = new Map(), custom = false) {
  const language = localization?.language ?? "vi";
  const source = localization ? applyTranslations(q, localization.entries, language, view) : q;
  // English, Spanish, German and French print the snapshot's English name and address as saved.
  if (localization && usesEnglishIdentity(language)) source.company = {...source.company, name: q.company.nameEn ?? "", address: q.company.addressEn ?? ""};
  const shown: Quote = view ? documentView(source, view) : source;
  if (q.docType === "order") {
    const template = documentTemplate(q, view);
    shown.template = {...shown.template, layout: template ? companyDocumentLayout(template, view) : layout};
  }
  if (custom && source.doc && shown.doc) {
    const {origin, loadingPlace, destination, transport, vehicle, shipDate, marks, showImages, leadTime, incoterm, payment, paymentMethods, declaration, buyerEmail, reference, stamp} = source.doc;
    shown.doc = {
      origin, loadingPlace, destination, transport, vehicle, shipDate, marks, showImages, leadTime, incoterm, payment, reference, stamp,
      ...(paymentMethods !== undefined ? {paymentMethods} : {}),
      ...(declaration !== undefined ? {declaration} : {}),
      ...(buyerEmail !== undefined ? {buyerEmail} : {}),
      ...shown.doc,
    };
    shown.schemes[0].products = shown.schemes[0].products.map((row, i, rows) => ({
      ...row, printImages: showImages === false || sharesPreviousBlock(row, rows[i - 1])
        ? [] : row.printImages?.slice(0, 3).flatMap(id => images.get(id) ?? []),
    }));
    const contractZh = view === 'contract' && localization ? documentView(q, 'contract').doc : undefined;
    return {
      ...shown,
      ...(localization ? {_language: language, _companyZh: q.company} : {}),
      ...(contractZh ? {_contractZh: contractZh} : {}),
    };
  }
  if (view === 'quotation' && shown.template.layout === 'paramSheet') {
    const rows = shown.schemes[0].products;
    const missing = selectedImages(shown).some(id => !images.has(id));
    shown.schemes[0].products = rows.map((row, i) => row.printImages === undefined ? row : {
      ...row,
      printImages: shown.doc?.showImages === false || sharesPreviousBlock(row, rows[i - 1])
        ? [] : row.printImages.slice(0, 3).flatMap(id => images.get(id) ?? []),
    });
    return {...shown, ...(localization ? {_language: language, _companyZh: q.company} : {}), _missingPrintImages: missing};
  }
  if (view === "contract" && usesEnglishIdentity(language)) {
    return {...documentView(q, "contract"), template: shown.template, _foreign: shown, _language: language, _companyZh: q.company};
  }
  // A Vietnamese contract prints both versions side by side.
  const translated = view === "contract" ? {...documentView(q, "contract"), template: shown.template, _vi: shown} : localization ? {...shown, _language: language} : shown;
  // Packing totals are calculated once in TypeScript so the editor and PDF agree.
  const formalInput = localization && shown.template.layout === "formal" ? {...translated, _companyZh: q.company} : translated;
  return view === "packing" || (view && view !== "contract" && shown.template.packingColumns) ? {...formalInput, _packing: packingSummary(shown)} : formalInput;
}

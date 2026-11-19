import {applyTranslations, usesEnglishIdentity, type Localization} from '../src/localization.ts';
import type {DocType, Quote} from '../src/domain.ts';
import {documentTemplate, documentView, packingSummary} from '../src/documents.ts';

// Shared by the worker and database-free pipeline tests.
// A localization without a language is Vietnamese, as saved before other languages existed.
export function buildRenderInput(q: Quote, layout: Quote['template']['layout'], localization?: Localization, view?: DocType) {
  const language = localization?.language ?? "vi";
  const source = localization ? applyTranslations(q, localization.entries, language) : q;
  // English, Spanish, German and French print the snapshot's English name and address as saved.
  if (localization && usesEnglishIdentity(language)) source.company = {...source.company, name: q.company.nameEn ?? "", address: q.company.addressEn ?? ""};
  const shown: Quote = view ? documentView(source, view) : source;
  if (q.docType === "order") shown.template = {...shown.template, layout: documentTemplate(q, view)?.layout ?? layout};
  // A contract prints Chinese and Vietnamese side by side, so it keeps both versions.
  const translated = view === "contract" ? {...documentView(q, "contract"), template: shown.template, _vi: shown} : localization ? {...shown, _language: language} : shown;
  // Packing totals are calculated once in TypeScript so the editor and PDF agree.
  const formalInput = localization && shown.template.layout === "formal" ? {...translated, _companyZh: q.company} : translated;
  return view === "packing" || (view && view !== "contract" && shown.template.packingColumns) ? {...formalInput, _packing: packingSummary(shown)} : formalInput;
}

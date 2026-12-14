import {docTypes, presetCompanyTemplates} from '../company-templates.ts';
import {languages} from '../companies.ts';
import {docTypeNames, type CompanyTemplate, type TemplateLabels} from '../domain.ts';
import {isTranslationLanguage, type TranslationLanguage} from '../localization.ts';

export const labelLanguages = languages.filter(isTranslationLanguage);
export const templateDefaultTitles = {...docTypeNames, contract: '玻璃器皿购销合同（简版）'};

export function customTemplateLabels(template: CompanyTemplate): string[] {
  const preset = presetCompanyTemplates().find(t => t.layout === template.layout)!;
  const names = new Set<string>();
  for (const type of docTypes) {
    const {title, columns} = template.docs[type];
    if (title.trim() && title.replace(/\s+/g, '') !== templateDefaultTitles[type]) names.add(title.trim());
    for (const {key, label} of columns) {
      const text = label.trim();
      if (text && text !== preset.docs[type].columns.find(c => c.key === key)?.label) names.add(text);
    }
  }
  return [...names];
}

export function pendingTemplateLabels(template: CompanyTemplate, language: TranslationLanguage, names = customTemplateLabels(template)) {
  return names.filter(name => !Object.hasOwn(template.labels, name) || !template.labels[name][language]?.text.trim());
}

export function mergeTemplateLabels(labels: TemplateLabels, language: TranslationLanguage, items: {text: string; translation: string}[]): TemplateLabels {
  const result = {...labels};
  for (const {text, translation} of items) {
    const existing = Object.hasOwn(result, text) ? result[text] : {};
    if (existing[language]?.manual || existing[language]?.text.trim() || !translation.trim()) continue;
    Object.defineProperty(result, text, {value: {...existing, [language]: {text: translation, manual: false}}, enumerable: true, writable: true, configurable: true});
  }
  return result;
}

export async function translateMissingTemplateLabels(template: CompanyTemplate, names = customTemplateLabels(template)) {
  let labels = template.labels;
  let message = '';
  for (const language of labelLanguages) {
    const texts = pendingTemplateLabels({...template, labels}, language, names);
    if (!texts.length) continue;
    try {
      const response = await fetch('/api/template-labels', {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({texts, language}),
      });
      const result = await response.json();
      if (response.status === 429) {
        message = typeof result.error === 'string' ? result.error : '现在不能翻译，请稍后再翻一次。';
        break;
      }
      if (!response.ok) { message = '外文名称还没翻译，可以稍后再翻一次或手动填写。'; continue; }
      labels = mergeTemplateLabels(labels, language, result.items);
    } catch { message = '外文名称还没翻译，可以稍后再翻一次或手动填写。'; }
  }
  return {labels, message};
}

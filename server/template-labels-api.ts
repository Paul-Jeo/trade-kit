import {defineApi} from './api-plugin.ts';
import {isTranslationLanguage, type TranslationField} from '../src/localization.ts';
import {translateBatch} from './gemini.ts';
import {templatePost} from './template-api.ts';
import {ApiError} from './api-error.ts';

const unavailable = '外文名称还没翻译。可以稍后再翻一次，或手动填写。';
export async function translateTemplateLabels(body: unknown, signal?: AbortSignal, translate = translateBatch) {
  const {texts, language} = (body ?? {}) as {texts?: unknown; language?: unknown};
  if (!isTranslationLanguage(language) || !Array.isArray(texts) || !texts.length || texts.length > 600 ||
    texts.some(text => typeof text !== 'string' || !text.trim()) ||
    texts.reduce((size, text) => size + text.length, 0) > 60000) {
    throw new ApiError(400, '请选择外文语言，并检查待翻译的名称是否为空或太长。');
  }
  const sources: string[] = [...new Set<string>(texts.map(text => text.trim()))];
  const fields: TranslationField[] = sources.map((source, i) => ({
    id: String(i), path: [], source, context: '外贸单据标题或栏目名称', mode: 'translate',
  }));
  let translations;
  try { ({translations} = await translate(fields, signal, language)); }
  catch (e) {
    if (e instanceof ApiError && e.status === 429) {
      const message = /翻译次数用完/.test(e.message) ? e.message : '现在不能翻译，请稍后再翻一次。';
      throw new ApiError(429, message);
    }
    throw new ApiError(503, unavailable);
  }
  return {items: sources.flatMap((text, i) => translations[i] ? [{text, translation: translations[i]}] : [])};
}

export const templateLabelsMiddleware = () => templatePost('/api/template-labels', 1024 * 1024, unavailable, translateTemplateLabels);

export const templateLabelsApi = defineApi('template-labels-api', templateLabelsMiddleware);

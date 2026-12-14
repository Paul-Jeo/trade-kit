import type {Quote} from '../domain.ts';
import {needsContractTranslation, type Localization, type TranslationLanguage} from '../localization.ts';
import {languageNames} from '../companies.ts';
// Each language has its own translation; requests without one are Vietnamese.
const localizationUrl=(quote:Quote,language:TranslationLanguage)=>`/api/quotes/${encodeURIComponent(quote.id)}/localization${language==='vi'?'':`?language=${language}`}`;
export async function translationRequest(url:string,method='GET',body?:unknown){
 const r=await fetch(url,{method,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
 if(r.status===401)window.dispatchEvent(new Event('trade-kit-session-expired'));
 const data=await r.json();if(!r.ok)throw new Error(data.error||'翻译服务暂不可用');return data;
}

export const clearSavedDraft = (current: string, submitted: string) => current === submitted ? '' : current;

// Opening a preview only reads the saved translation of that language; it never starts one.
export const readTranslation = async (quote: Quote, language: TranslationLanguage = 'vi'): Promise<Localization | null> =>
  (await translationRequest(localizationUrl(quote, language))).localization;
// Starting a translation spends translation requests, so only a click calls this.
export const generateTranslation = (quote: Quote, language: TranslationLanguage = 'vi'): Promise<Localization> =>
  translationRequest(localizationUrl(quote, 'vi'), 'POST', {revision: quote.revision, ...(language === 'vi' ? {} : {language})});

export async function ensureTranslation(quote: Quote, language: TranslationLanguage = 'vi', includeContract = false): Promise<Localization> {
  let loc: Localization | null = (await translationRequest(localizationUrl(quote, language))).localization;
  if (!loc || loc.revision !== quote.revision || loc.status === 'failed' ||
    (includeContract && loc.status === 'succeeded' && needsContractTranslation(quote, loc.entries, language))) {
    loc = await generateTranslation(quote, language);
  }
  while (loc && (loc.status === 'queued' || loc.status === 'running')) {
    await new Promise(resolve => setTimeout(resolve, 1500));
    loc = await translationRequest(`/api/localizations/${encodeURIComponent(loc.id)}`);
  }
  if (!loc || loc.status !== 'succeeded' || loc.revision !== quote.revision) throw new Error(language === 'vi' ? '越南文没有生成完成，请重试。' : `${languageNames[language]}译文没有生成完成，请重试。`);
  return loc;
}

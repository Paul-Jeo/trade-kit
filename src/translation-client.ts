import type {Quote} from './domain.ts';
import type {Localization} from './localization.ts';
export async function translationRequest(url:string,method='GET',body?:unknown){
 const r=await fetch(url,{method,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
 if(r.status===401)window.dispatchEvent(new Event('trade-kit-session-expired'));
 const data=await r.json();if(!r.ok)throw new Error(data.error||'翻译服务暂不可用');return data;
}

export const generateTranslation = (quote: Quote): Promise<Localization> =>
  translationRequest(`/api/quotes/${encodeURIComponent(quote.id)}/localization`, 'POST', {revision: quote.revision});

export async function ensureTranslation(quote: Quote): Promise<Localization> {
  const base = `/api/quotes/${encodeURIComponent(quote.id)}/localization`;
  let loc: Localization | null = (await translationRequest(base)).localization;
  if (!loc || loc.revision !== quote.revision || loc.status === 'failed') loc = await generateTranslation(quote);
  while (loc && (loc.status === 'queued' || loc.status === 'running')) {
    await new Promise(resolve => setTimeout(resolve, 1500));
    loc = await translationRequest(`/api/localizations/${encodeURIComponent(loc.id)}`);
  }
  if (!loc || loc.status !== 'succeeded' || loc.revision !== quote.revision) throw new Error('越南文没有生成完成，请重试。');
  return loc;
}

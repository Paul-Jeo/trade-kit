import {uid, type TradeDocument} from '../domain.ts';
export const tradeCodes = ['EXW', 'FOB', 'CFR', 'CIF', 'DAP', 'DDP'] as const;
export function parseTrade(value: string) {
  const match = value.trimStart().match(/^(EXW|FOB|CFR|CIF|DAP|DDP)(?:\s+(.*))?$/i);
  return match ? {code: match[1].toUpperCase(), place: match[2] ?? '', custom: ''} : {code: '其他', place: '', custom: value};
}
// Places name different ends of the journey across these two groups.
export function switchTrade(value: string, code: string) {
  const previous = parseTrade(value);
  const group = (term: string) => ['EXW', 'FOB'].includes(term) ? 'origin' : ['CFR', 'CIF', 'DAP', 'DDP'].includes(term) ? 'destination' : '';
  const clearPlace = !!group(previous.code) && !!group(code) && group(previous.code) !== group(code);
  return {value: code === '其他' ? '' : [code, clearPlace ? '' : previous.place].filter(Boolean).join(' ').trim(), clearPlace};
}
export function suggestedTradeCode(code: string, freight?: string, insurance?: string) {
  if (code !== 'EXW' && code !== 'FOB') return undefined;
  return insurance?.trim() ? 'CIF' : freight?.trim() ? 'CFR' : undefined;
}
export function tradeTerm(value: string) {
  const {code, place} = parseTrade(value);
  const descriptions: Record<string, string> = {
    EXW: '工厂交货，买方自行提货，运费、保险及出口手续由买方负责。',
    FOB: '以上价格均按 FOB 条款报价，不含海运费和保险费。',
    CFR: '以上价格含海运费，不含保险费。', CIF: '以上价格含海运费和保险费。',
    DAP: '以上价格含运费送至指定地点，不含进口关税和清关费用。',
    DDP: '以上价格含运费、保险费、进口关税及清关费用，送货到指定地点。',
  };
  return descriptions[code] ? `贸易条款：${[code, place.trim()].filter(Boolean).join(' ')}。${descriptions[code]}` : '';
}
export function changeTrade(d: TradeDocument, value: string) {
  const previous = tradeTerm(d.incoterm ?? '');
  const clause = previous && d.docs?.quotation.terms.find(term => term.text === previous);
  d.incoterm = value;
  const next = tradeTerm(value);
  if (next && clause) clause.text = next;
}
export function updateTradeTerm(d: TradeDocument) {
  const text = tradeTerm(d.incoterm ?? '');
  if (!text || !d.docs) return;
  const terms = d.docs.quotation.terms;
  if (terms.some(term => term.text === text)) return;
  const clause = terms.find(term => {
    const match = term.text.match(/^贸易条款：(.+)。[^。]+。$/);
    return match && tradeTerm(match[1]) === term.text;
  });
  if (clause) clause.text = text;
  else terms.push({id: uid(), text});
}

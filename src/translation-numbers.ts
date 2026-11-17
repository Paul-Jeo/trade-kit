const digits: Record<string, number> = {零:0,〇:0,一:1,二:2,两:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9};
function chineseInteger(s: string): string {
  let total=0, section=0, n=0;
  for (const c of s) {
    if (c in digits) n=digits[c];
    else if(c==='万'){total+=(section+n)*10000;section=0;n=0;}
    else {section+=(n||1)*({十:10,百:100,千:1000}[c]||1);n=0;}
  }
  return String(total+section+n);
}
// Normalize count/ordinal contexts only; names and ordinary prose stay untouched.
// 百分之十 is the percentage 10%, so it compares with a translated "10%"; likewise
// 千分之三 is 0.3% and 万分之五 is 0.05%.
const fraction = (n: string, divisor: number) => `${Number(chineseInteger(n)) / divisor}%`;
export function normalizeNumbers(text: string): string {
  return text.replace(/万分之([零〇一二两三四五六七八九十百千]+)/g, (_m, n) => fraction(n, 100))
    .replace(/千分之([零〇一二两三四五六七八九十百]+)/g, (_m, n) => fraction(n, 10))
    .replace(/百分之([零〇一二两三四五六七八九十百千]+)/g, (_m, n) => `${chineseInteger(n)}%`)
    .replace(/([零〇一二两三四五六七八九十百千万]+)(?=\s*(?:款|种|个|瓶|只|套|箱|件|天|日|周|年|次|毫升))/g, chineseInteger)
    .replace(/(报价|方案)([一二三四五六七八九十百]+)(?=\s*[:：、（(]|$)/g, (_m,p,n)=>p+chineseInteger(n));
}
export const numericIdentity=(text:string)=>(normalizeNumbers(text).match(/\d+(?:[.,]\d+)*/g)||[]).sort().join('|');

export function structuredVietnamese(source: string): string | undefined {
  const text=normalizeNumbers(source).trim();
  const m=text.match(/^(\d+)\s*款瓶型[，,]\s*每款(?:分|有)\s*((?:\d+(?:\.\d+)?\s*ml\s*[、,，]?\s*)+)$/i);
  if(m) return `${m[1]} kiểu chai, mỗi kiểu có dung tích: ${m[2].trim().replace(/\s*[、，,]\s*/g, ', ')}`;
  return undefined;
}

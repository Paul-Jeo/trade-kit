// A numbered paste must start at 1 and continue sequentially; decimals are not markers.
export function splitNumberedPaste(value:string):string[]|null {
  const lines=value.replaceAll('\r\n','\n').trim().split('\n');
  const matches=lines.map(line=>line.match(/^\s*(\d+)[.、．)]\s*(?!\d)(\S.*)$/));
  if(lines.length<2||matches.some((match,i)=>!match||Number(match[1])!==i+1))return null;
  return matches.map(match=>match![2]);
}

const importantPrefix = /^\s*(?:!|【重要】|\[IMPORTANT\])\s*/i;
export const isImportantTerm = (text: string) => importantPrefix.test(text);
export function toggleImportantTerm(text: string): string {
  if (isImportantTerm(text)) return text.replace(importantPrefix, '');
  const trimmed = text.trimStart();
  return trimmed ? `! ${trimmed}` : '! ';
}

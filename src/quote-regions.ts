import type {Scheme} from './domain.ts';

export function tradeSentence(value:string) {
  const trade=value.trim();
  return trade?`贸易条款：${trade}。以上产品价格均按 ${trade} 条款报价。`:'';
}

export function isRedundantTradeLine(trade:string,line:string) {
  const fixed=tradeSentence(trade);
  // Ignore an existing list marker only for comparison, never in retained notes.
  const normalize=(value:string)=>value.replace(/^\s*\d+[.、．)）]\s*(?!\d)/,'').replace(/\s+/g,'').replace(/[。.]$/,'');
  const duplicates=new Set([fixed,`贸易条款：${trade.trim()}`,`以上产品价格均按 ${trade.trim()} 条款报价。`].map(normalize));
  return !!fixed && duplicates.has(normalize(line));
}

export function termLines(s:Pick<Scheme,'trade'|'terms'>) {
  const fixed=tradeSentence(s.trade);
  const notes=s.terms.split('\n').map(line=>line.trim()).filter(Boolean).filter(line=>!isRedundantTradeLine(s.trade,line));
  return [...(fixed?[fixed]:[]),...notes];
}

export function termGroups(schemes:Scheme[]) {
  const groups:{key:string;ids:string[];names:string[]}[]=[];
  schemes.forEach((s,i)=>{
    const key=JSON.stringify(termLines(s));
    const group=groups.find(g=>g.key===key);
    const name=s.name.trim()||`报价方案 ${i+1}`;
    if(group){group.ids.push(s.id);group.names.push(name);}
    else groups.push({key,ids:[s.id],names:[name]});
  });
  return groups;
}

export function quoteRegions(sections:string[]) {
  const names:Record<string,string>={'公司抬头':'公司抬头','客户与报价信息':'客户与贸易信息','产品报价方案':'产品报价明细','条款与说明':'条款与说明','页脚':'页脚'};
  let index=0;
  return sections.map(key=>({key,title:['公司抬头','页脚'].includes(key)?names[key]:`${'一二三'[index++]}、${names[key]}`}));
}

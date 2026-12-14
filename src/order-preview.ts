import {quoteIssues, type Data, type Quote, type DocType, type Language} from './domain.ts';
import {orderDocumentTypes, documentView} from './documents.ts';
import type {Localization, TranslationLanguage} from './localization.ts';
import {phase5} from './features.ts';
import {cachedPdf, effectivePdfLayout, generatePdf, pdfKey} from './pdf-client.ts';

export function previewLanguage(languages: readonly Language[], selected?: Language, template?: Language, company?: Language, preferred?: Language): Language {
 if (selected === undefined && preferred !== undefined && languages.includes(preferred)) return preferred;
 const picked = selected ?? template ?? company ?? 'zh';
 return languages.includes(picked) ? picked : 'zh';
}

export const documentIssues=(q:Quote,type:DocType)=>orderDocumentTypes(q).includes(type)?quoteIssues(documentView(q,type)):[];
export function supportsDocumentTranslation(q:Quote,view:DocType,language:TranslationLanguage){
 if(language==='vi')return true;
 const layout=effectivePdfLayout(q,view);
 return view==='contract'?phase5.enabled&&layout==='formal':layout!=='dongming';
}

// A contract prints Chinese beside one foreign language: the chosen one when the contract
// can pair with it, otherwise Vietnamese (classic layout, or phase 5 switched off).
export function contractLanguage(q:Quote,language:Language):TranslationLanguage{
 return language!=='zh'&&language!=='vi'&&supportsDocumentTranslation(q,'contract',language)?language:'vi';
}
const contractShort:Record<TranslationLanguage,string>={vi:'越',en:'英',es:'西',de:'德',fr:'法'};
export const contractLanguageName=(language:TranslationLanguage)=>`中${contractShort[language]}对照`;

// Other documents have a Chinese PDF and a translated PDF. A contract is bilingual.
export function previewJobs(q:Quote,loc:Localization|null,sealHash?:string,issues?:readonly {view:DocType}[]){
 const language=loc?.language??'vi';
 const localization=loc?.status==='succeeded'&&loc.revision===q.revision?{id:loc.id,version:loc.version,...(loc.language?{language:loc.language}:{})}:undefined;
 return orderDocumentTypes(q).flatMap(view=>{
  if(issues?issues.some(i=>i.view===view):documentIssues(q,view).length)return [];
  const versions:(typeof localization)[]=view==='contract'?[]:[undefined];
  if(localization&&supportsDocumentTranslation(q,view,language))versions.push(localization);
  return versions.map(localization=>({view,localization,sealHash,key:pdfKey(q,localization,view,sealHash)}));
 });
}
// Workers stop taking queued work after the saved order changes.
export async function preparePreviews(q:Quote,jobs:ReturnType<typeof previewJobs>,current:()=>boolean,changed:(key:string,error?:boolean)=>void){
 let index=0;
 await Promise.all(Array.from({length:Math.min(3,jobs.length)},async()=>{
  while(current()&&index<jobs.length){
   const job=jobs[index++];
   const cached=cachedPdf(q,job.localization,job.view,job.sealHash);
   if(cached&&!cached.usesGlossary)continue;
   try{await generatePdf(q,undefined,job.localization,job.view,{sealHash:job.sealHash});if(current())changed(job.key);}
   catch{if(current())changed(job.key,true);}
  }
 }));
}

// A render can finish after the user edited the order, or even removed it.
export function markOrderPreviewed(data: Data, id: string, revision: number): Data {
  const index = data.quotes.findIndex(q => q.id === id && q.revision === revision);
  if (index < 0 || data.quotes[index].previewRevision === revision) return data;
  const quotes = [...data.quotes];
  quotes[index] = {...quotes[index], previewRevision: revision};
  return {...data, quotes};
}

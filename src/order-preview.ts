import {quoteIssues, type Quote, type DocType, type Language} from './domain.ts';
import {orderDocumentTypes, documentTemplate, documentView} from './documents.ts';
import type {Localization} from './localization.ts';
import {cachedPdf, generatePdf, pdfKey} from './pdf-client.ts';

export function previewLanguage(languages: readonly Language[], selected?: Language, template?: Language, company?: Language, preferred?: Language): Language {
 if (selected === undefined && preferred !== undefined && languages.includes(preferred)) return preferred;
 const picked = selected ?? template ?? company ?? 'zh';
 return languages.includes(picked) ? picked : 'zh';
}

export const documentIssues=(q:Quote,type:DocType)=>orderDocumentTypes(q).includes(type)?quoteIssues(documentView(q,type)):[];
// Chinese plus the translated language in use; the contract needs the Vietnamese one.
export function previewJobs(q:Quote,loc:Localization|null){
 const language=loc?.language??'vi';
 const localization=loc?.status==='succeeded'&&loc.revision===q.revision?{id:loc.id,version:loc.version,...(loc.language?{language:loc.language}:{})}:undefined;
 return orderDocumentTypes(q).flatMap(view=>{
  if(documentIssues(q,view).length)return [];
  const versions:(typeof localization)[]=view==='contract'?[]:[undefined];
  if(localization&&(language==='vi'||(view!=='contract'&&documentTemplate(q,view)?.layout!=='dongming')))versions.push(localization);
  return versions.map(localization=>({view,localization,key:pdfKey(q,localization,view)}));
 });
}
// Workers stop taking queued work after the saved order changes.
export async function preparePreviews(q:Quote,jobs:ReturnType<typeof previewJobs>,current:()=>boolean,changed:(key:string,error?:boolean)=>void){
 let index=0;
 await Promise.all(Array.from({length:Math.min(3,jobs.length)},async()=>{
  while(current()&&index<jobs.length){
   const job=jobs[index++];
   const cached=cachedPdf(q,job.localization,job.view);
   if(cached&&!cached.usesGlossary)continue;
   try{await generatePdf(q,undefined,job.localization,job.view);if(current())changed(job.key);}
   catch{if(current())changed(job.key,true);}
  }
 }));
}

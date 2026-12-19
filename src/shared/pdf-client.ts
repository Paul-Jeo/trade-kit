import type { CompanyProfile, DocType, Quote } from '../domain.ts';
import {documentTemplate, documentView, orderLayout} from '../documents.ts';
import {canStampDocument, sealForDocument} from '../companies.ts';
import {contractTranslationCode, type TranslationLanguage} from '../localization.ts';
// A translated PDF names its localization; the language travels with it (Vietnamese when absent).
export type PdfLocalization = {id:string;version:number;language?:TranslationLanguage};
export type PdfResult = { sealHash?: string; language?: "zh" | TranslationLanguage; localizationId?: string; localizationVersion?: number; usesGlossary?: boolean; createdAt?: string; id: string; filename: string; url: string; downloadUrl: string; pageCount: number; pages: {url: string; width: number; height: number}[]; warnings: string[]; revision: number; sha256: string; rendererVersion: string };
type PdfOptions = {sealHash?: string; download?: boolean};
export const sealChangedMessage = '印章刚改过，请刷新页面后再下载';

export async function sealHashForDocument(quote: Quote, companies: readonly CompanyProfile[], view: DocType = 'proforma'): Promise<string> {
 const value=sealForDocument(quote,companies,view);
 if(!value)return '';
 // Asset ids hash the PNG data URL, including its MIME prefix.
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
 return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}

export function effectivePdfSealHash(quote:Quote,view:DocType|undefined,sealHash:string) {
 return canStampDocument(quote,view) ? sealHash : '';
}
export function checkPdfSeal(pdf:PdfResult,expected?:string) {
 if(expected!==undefined && (pdf.sealHash??'')!==expected)throw new Error(sealChangedMessage);
}
export type PdfProgress = 'queued' | 'running';
type Job = {jobId:string;status:PdfProgress|'succeeded'|'failed';result?:PdfResult;error?:string};
export class PdfJobError extends Error {jobId:string;constructor(message:string,jobId:string){super(message);this.jobId=jobId;}}
type Pending = {promise:Promise<PdfResult>;listeners:Set<(status:PdfProgress)=>void>;status?:PdfProgress};
const pending=new Map<string,Pending>();
const completed=new Map<string,PdfResult>();
const failedJobs=new Map<string,string>();
const previous=new Map<string,PdfResult>();
let active=0;
const queue:(()=>void)[]=[];
async function limited<T>(run:()=>Promise<T>):Promise<T> {
 if(active>=3)await new Promise<void>(resolve=>queue.push(resolve));
 else active++;
 try{return await run();}finally{const next=queue.shift();if(next)next();else active--;}
}
type OrderLayout = 'formal' | 'dongming';
// The workspace supplies the layout for orders saved before company profiles.
let legacyLayout: (quote: Quote, view?: DocType) => OrderLayout | undefined = () => undefined;
export function setPdfLayout(layout?: OrderLayout | typeof legacyLayout) { legacyLayout = typeof layout === 'function' ? layout : () => layout; }
export function effectivePdfLayout(quote: Quote, view?: DocType) {
 const fallback = !documentTemplate(quote, view) && !(quote.companyId && quote.template.layout) ? legacyLayout(quote, view) : undefined;
 return orderLayout(quote, fallback ? {layout: fallback} : undefined, view);
}
export function pdfKey(quote:Quote,localization?:PdfLocalization,view?:DocType,sealHash='') {
 const snapshot=quote.docType==='order'&&view?documentView(quote,view):{...quote};
 if(quote.docType==='order')snapshot.template={...snapshot.template,layout:effectivePdfLayout(quote,view)};
 delete (snapshot as Partial<Quote>).previewRevision;
 if(quote.docType==='order'){delete (snapshot as Partial<Quote>).revision;delete (snapshot as Partial<Quote>).updated;}
 return JSON.stringify([snapshot,view,localization?.id,localization?.version,effectivePdfSealHash(quote,view,sealHash)]);
}
const slot=(quote:Quote,localization:PdfLocalization|undefined,view:DocType|undefined,sealHash='')=>JSON.stringify([quote.id,view,localization?localization.language??'vi':'zh',effectivePdfSealHash(quote,view,sealHash)]);
export const cachedPdf=(quote:Quote,localization?:PdfLocalization,view?:DocType,sealHash='')=>completed.get(pdfKey(quote,localization,view,sealHash));
export const previousPdf=(quote:Quote,localization?:PdfLocalization,view?:DocType,sealHash='')=>previous.get(slot(quote,localization,view,sealHash));
async function preload(pdf:PdfResult){
 if(typeof Image==='undefined')return;
 for(let i=0;i<pdf.pages.length;i+=3){
  await Promise.all(pdf.pages.slice(i,i+3).map(page=>new Promise<void>((resolve,reject)=>{
   const img=new Image();img.onload=()=>resolve();img.onerror=()=>reject(new Error('预览图片未能加载，请重试。'));img.src=page.url;
  })));
 }
}
function remember(quote:Quote,localization:PdfLocalization|undefined,view:DocType|undefined,pdf:PdfResult){
 completed.set(pdfKey(quote,localization,view,pdf.sealHash),pdf);previous.set(slot(quote,localization,view,pdf.sealHash),pdf);
 for(const cache of [completed,previous])if(cache.size>100)cache.delete(cache.keys().next().value!);
}
async function jsonResponse(response:Response) {
 if(response.status===401 && typeof window!=='undefined')window.dispatchEvent(new Event('trade-kit-session-expired'));
 const data=await response.json();
 if(!response.ok){
  const error=new Error(data.error||'生成失败，请重试');
  if(data.code===contractTranslationCode)Object.assign(error,{code:contractTranslationCode});
  throw error;
 }
 return data;
}
function shared(key:string,onProgress:((s:PdfProgress)=>void)|undefined,run:(report:(s:PdfProgress)=>void)=>Promise<PdfResult>) {
 const existing=pending.get(key);if(existing){if(onProgress){existing.listeners.add(onProgress);if(existing.status)onProgress(existing.status);}return existing.promise;}
 const listeners=new Set<(s:PdfProgress)=>void>();if(onProgress)listeners.add(onProgress);
 const entry:Pending={listeners,promise:null!};
 entry.promise=run(status=>{entry.status=status;for(const listener of listeners)listener(status);});pending.set(key,entry);
 void entry.promise.then(()=>pending.delete(key),()=>pending.delete(key));return entry.promise;
}
async function getJob(jobId:string):Promise<Job> {
 try{return await jsonResponse(await fetch(`/api/jobs/${encodeURIComponent(jobId)}`));}
 catch(e){throw new PdfJobError(e instanceof Error?e.message:'无法读取生成进度，请重试',jobId);}
}
async function pollJob(jobId:string,report:(s:PdfProgress)=>void):Promise<PdfResult> {
 while(true) {
  const job=await getJob(jobId);
  if(job.status==='succeeded' && job.result)return job.result;
  if(job.status==='failed')throw new PdfJobError(job.error||'生成失败，请重试',jobId);
  if(job.status!=='queued' && job.status!=='running')throw new PdfJobError('生成进度无法确认，请重试',jobId);
  report(job.status);await new Promise(resolve=>setTimeout(resolve,1000));
 }
}
// Pending rendering is shared across remounts. A successful result is shown only
// after the durable job reports success; a 202 response is never a PDF result.
export function generatePdf(quote:Quote,onProgress?:(s:PdfProgress)=>void,localization?:PdfLocalization,view?:DocType,options:PdfOptions={}):Promise<PdfResult> {
 const sealHash=options.sealHash===undefined ? undefined : effectivePdfSealHash(quote,view,options.sealHash);
 const {previewRevision:_previewRevision,...snapshot}=quote;
 const body=JSON.stringify({quote:snapshot,view,sealHash,...(localization?{language:localization.language??"vi",localizationId:localization.id,localizationVersion:localization.version}:{})});
 const key=pdfKey(quote,localization,view,sealHash);
 async function request(report:(s:PdfProgress)=>void):Promise<PdfResult> {
  const response=await fetch('/api/pdf',{method:'POST',headers:{'Content-Type':'application/json'},body});
  const data=await jsonResponse(response);
  if(response.status!==202)return data as PdfResult;
  if(typeof data.jobId!=='string'||!['queued','running'].includes(data.status))throw new Error('生成任务无法确认，请重试');
  report(data.status);
  return pollJob(data.jobId,report);
 }
 if(options.download)return limited(async()=>{
  const pdf=await request(onProgress??(()=>{}));
  checkPdfSeal(pdf,sealHash);
  return pdf;
 });

 // The server checks referenced glossary revisions before reusing these PDFs.
 const cached=completed.get(key);if(cached&&!cached.usesGlossary)return Promise.resolve(cached);
 return shared(key,onProgress,report=>limited(async()=>{
  try{
   const failed=failedJobs.get(key);
   const pdf=failed ? await retryPdfJob(failed,report,sealHash) : await request(report);
   checkPdfSeal(pdf,sealHash);
   await preload(pdf);remember(quote,localization,view,pdf);failedJobs.delete(key);
   return pdf;
  }catch(error){
   if(error instanceof PdfJobError){
    failedJobs.set(key,error.jobId);
    if(failedJobs.size>50)failedJobs.delete(failedJobs.keys().next().value!);
   }
   throw error;
  }
 }));
}
export function downloadPdf(quote:Quote,onProgress?:(s:PdfProgress)=>void,localization?:PdfLocalization,view?:DocType,sealHash='') {
 return generatePdf(quote,onProgress,localization,view,{download:true,sealHash});
}
export function retryPdfJob(jobId:string,onProgress?:(s:PdfProgress)=>void,sealHash?:string):Promise<PdfResult> {
 return shared(JSON.stringify(['job',jobId,sealHash]),onProgress,async report=>{
  if(sealHash===undefined) {
   const job=await getJob(jobId);
   if(job.status==='succeeded'&&job.result)return job.result;
   if(job.status!=='failed')return pollJob(jobId,report);
  }
  try {
   const r=await fetch(`/api/jobs/${encodeURIComponent(jobId)}/retry`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sealHash})});
   const result=await jsonResponse(r);
   if(r.status===200){checkPdfSeal(result,sealHash);return result as PdfResult;}
   if(typeof result.jobId!=='string')throw new Error('重试任务无法确认');
   jobId=result.jobId;
  } catch(e) { throw new PdfJobError(e instanceof Error?e.message:'重试失败',jobId); }
  const pdf=await pollJob(jobId,report);
  checkPdfSeal(pdf,sealHash);
  return pdf;
 });
}
export async function getPdfHistory(quoteId:string):Promise<PdfResult[]> {
 const result=await jsonResponse(await fetch(`/api/quotes/${encodeURIComponent(quoteId)}/exports`));
 if(!Array.isArray(result.exports))throw new Error('无法读取历史 PDF，请重试');return result.exports;
}

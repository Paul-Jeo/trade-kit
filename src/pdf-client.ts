import type { DocType, Quote } from './domain';
export type PdfResult = { language?: "zh" | "vi"; localizationId?: string; localizationVersion?: number; createdAt?: string; id: string; filename: string; url: string; downloadUrl: string; pageCount: number; pages: {url: string; width: number; height: number}[]; warnings: string[]; revision: number; sha256: string; rendererVersion: string };
export type PdfProgress = 'queued' | 'running';
type Job = {jobId:string;status:PdfProgress|'succeeded'|'failed';result?:PdfResult;error?:string};
export class PdfJobError extends Error {jobId:string;constructor(message:string,jobId:string){super(message);this.jobId=jobId;}}
type Pending = {promise:Promise<PdfResult>;listeners:Set<(status:PdfProgress)=>void>;status?:PdfProgress};
const pending=new Map<string,Pending>();
async function jsonResponse(response:Response) {
 if(response.status===401 && typeof window!=='undefined')window.dispatchEvent(new Event('trade-kit-session-expired'));
 const data=await response.json();if(!response.ok)throw new Error(data.error||'生成失败，请重试');return data;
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
export function generatePdf(quote:Quote,onProgress?:(s:PdfProgress)=>void,localization?:{id:string;version:number},view?:DocType):Promise<PdfResult> {
 const {previewRevision:_previewRevision,...snapshot}=quote;const body=JSON.stringify({quote:snapshot,...(view?{view}:{}),...(localization?{language:"vi",localizationId:localization.id,localizationVersion:localization.version}:{})});
 return shared(body,onProgress,async report=>{
  const response=await fetch('/api/pdf',{method:'POST',headers:{'Content-Type':'application/json'},body});const data=await jsonResponse(response);
  if(response.status!==202)return data as PdfResult;
  if(typeof data.jobId!=='string'||!['queued','running'].includes(data.status))throw new Error('生成任务无法确认，请重试');
  report(data.status);return pollJob(data.jobId,report);
 });
}
export function retryPdfJob(jobId:string,onProgress?:(s:PdfProgress)=>void):Promise<PdfResult> {
 return shared(`job:${jobId}`,onProgress,async report=>{
  const job=await getJob(jobId);
  if(job.status==='succeeded'&&job.result)return job.result;
  if(job.status==='failed') {
   try {const r=await fetch(`/api/jobs/${encodeURIComponent(jobId)}/retry`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});const result=await jsonResponse(r);if(r.status===200)return result as PdfResult;if(typeof result.jobId!=='string')throw new Error('重试任务无法确认');jobId=result.jobId;}
   catch(e){throw new PdfJobError(e instanceof Error?e.message:'重试失败',jobId);}
  }
  return pollJob(jobId,report);
 });
}
export async function getPdfHistory(quoteId:string):Promise<PdfResult[]> {
 const result=await jsonResponse(await fetch(`/api/quotes/${encodeURIComponent(quoteId)}/exports`));
 if(!Array.isArray(result.exports))throw new Error('无法读取历史 PDF，请重试');return result.exports;
}

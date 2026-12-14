import {readableError} from '../shared/ui-errors';
import { PdfHistory } from './PdfHistory';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Quote } from '../domain';

import { generatePdf, retryPdfJob, PdfJobError, type PdfProgress, type PdfResult } from '../shared/pdf-client';

type GeneratedPreviewProps = {quote: Quote; onGenerated: (revision: number) => void; localization?: {id: string; version: number}};
type FilePreviewProps = {url: string; title: string};
function PdfActions({heading, children}: {heading: ReactNode; children: ReactNode}) {
  return <div className="pdf-actions"><div>{heading}</div><div className="row-actions">{children}</div></div>;
}

export function PdfPreview(props: GeneratedPreviewProps | FilePreviewProps) {
  if ('url' in props) return <div className="pdf-workspace">
    <PdfActions heading={<strong>{props.title}</strong>}><a className="btn" href={props.url} target="_blank" rel="noreferrer">打开 PDF 原文件</a></PdfActions>
    <iframe className="template-preview-file" src={props.url} title={props.title}/>
  </div>;
  return <GeneratedPdfPreview {...props}/>;
}

function GeneratedPdfPreview({quote, onGenerated, localization}: GeneratedPreviewProps) {
  const language=localization?'越南语':'中文';
  const [progress,setProgress]=useState<PdfProgress>('queued');const [failedJob,setFailedJob]=useState('');
  const [pdf,setPdf]=useState<PdfResult|null>(null);const [busy,setBusy]=useState(true);const [error,setError]=useState('');const request=useRef<AbortController|null>(null);
  useEffect(()=>{setFailedJob('');void generate();return()=>request.current?.abort();},[quote.id,quote.revision,localization?.id,localization?.version]);
  async function generate(retryJob = '') {
    request.current?.abort();const controller=new AbortController();request.current=controller;setBusy(true);setError('');setPdf(null);
    try {
      const report=(status:PdfProgress)=>{if(!controller.signal.aborted)setProgress(status);};
      const data=await (retryJob?retryPdfJob(retryJob,report):generatePdf(quote,report,localization));
      if(!controller.signal.aborted){setPdf(data);onGenerated(data.revision);}
    } catch(e) {if(!controller.signal.aborted){setError(e instanceof Error?e.message:'生成失败，请重试');setFailedJob(e instanceof PdfJobError?e.jobId:'');}}
    finally {if(!controller.signal.aborted)setBusy(false);}
  }
  return <div className="pdf-workspace"><PdfActions heading={<><strong>{pdf ? `${language} PDF · ${pdf.pageCount} 页` : busy ? `正在准备${language}预览` : `${language} PDF 预览`}</strong><p>{pdf ? '预览与下载文件一致。' : '按当前内容生成 A4 报价文件，自动排列产品明细、续页表头和页码。'}</p></>}>{pdf && <button className="btn" onClick={()=>void generate()}>重新生成</button>}{pdf && <><a className="btn" href={pdf.url} target="_blank" rel="noreferrer">打开 PDF 原文件</a><a className="btn primary" href={pdf.downloadUrl} download={pdf.filename}>下载{language} PDF</a></>}</PdfActions>
    {error && <div className="validation" role="alert"><strong>未能生成 PDF</strong><p>{readableError(error,'PDF 生成失败，请重试。')}</p><button className="btn" onClick={()=>void generate(failedJob)}>重试生成</button></div>}
    {busy && <div className="pdf-empty" role="status"><span className="pdf-spinner" /><h3>{progress==='queued'?'正在准备报价 PDF':'正在生成报价 PDF'}</h3><p>{progress==='queued'?'等待生成。刷新后可以继续查看进度。':'当前报价正在生成，完成后自动显示。'}</p></div>}

    {pdf && <><div className="pdf-meta"><span>文件：{pdf.filename}</span><span>修改报价后，返回此页会自动更新预览</span></div>{pdf.warnings.map(w=><p className="pdf-notice" key={w}>{w}</p>)}<div className="pdf-pages">{pdf.pages.map((p,i)=><figure key={p.url}><figcaption>第 {i+1} / {pdf.pageCount} 页</figcaption><a href={pdf.url+`#page=${i+1}`} target="_blank" rel="noreferrer" aria-label={`打开 PDF 第 ${i+1} 页`}><img src={p.url} width={p.width} height={p.height} alt={`${language}报价 PDF 第 ${i+1} 页`} /></a></figure>)}</div></>}
    <PdfHistory quoteId={quote.id} refresh={pdf?.id} />
  </div>;
}

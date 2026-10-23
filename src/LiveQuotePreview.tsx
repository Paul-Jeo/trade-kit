import {previewWidth} from './preview-size';
import {useConfirmDiscard} from './UnsavedChanges';
import {readableError} from './ui-errors';
import {useEffect, useRef, useState, type ReactNode, type RefObject} from 'react';
import {CaretLeft, CaretRight, Minus, Plus, ArrowsOutSimple} from '@phosphor-icons/react';
import {docTypeNames, quoteIssues, type DocType, type Quote, type QuoteIssue} from './domain';
import {documentView} from './documents';
import {generatePdf, retryPdfJob, PdfJobError, type PdfResult} from './pdf-client';
import {TranslationPreview} from './TranslationPreview';

export type ReadyPdf = {pdf: PdfResult; revision: number; language: string};

// One render at a time. Edits made during rendering are coalesced into the
// latest saved revision; an obsolete result never becomes downloadable.
export function LivePdf({quote, enabled, localization, onReady, cache, disabledReason, view}: {
  quote: Quote; enabled: boolean; disabledReason?:string; localization?: {id:string;version:number}; onReady: (ready: ReadyPdf | null) => void; cache?:RefObject<Map<string,PdfResult>>; view?: DocType;
}) {
  const key=JSON.stringify([quote.id,quote.revision,view,localization?.id,localization?.version]);
  const name=view?docTypeNames[view]:'报价单';
  const [result,setResult]=useState<{pdf:PdfResult;key:string}|null>(()=>{const pdf=cache?.current.get(key);return pdf?{pdf,key}:null;});
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[retry,setRetry]=useState(0);
  const [page,setPage]=useState(0),[zoom,setZoom]=useState<number | null>(null);
  const paperScroll=useRef<HTMLDivElement>(null);
  const [space,setSpace]=useState({width:0,height:0});
  useEffect(()=>{
    const el=paperScroll.current;if(!el)return;
    const measure=()=>{const style=getComputedStyle(el);setSpace({width:el.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight),height:el.clientHeight-parseFloat(style.paddingTop)-parseFloat(style.paddingBottom)});};
    const observer=new ResizeObserver(measure);observer.observe(el);measure();return()=>observer.disconnect();
  },[]);
  useEffect(()=>{paperScroll.current?.scrollTo({top:0,left:0});},[page]);
  const running=useRef(false), mounted=useRef(true), failedJob=useRef<{key:string;id:string}|null>(null), failedKey=useRef('');
  const callback=useRef(onReady);callback.current=onReady;
  const latest=useRef(key);latest.current=enabled?key:'';
  const [settled,setSettled]=useState(0);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;callback.current(null);};},[]);
  useEffect(()=>{callback.current(enabled&&result?.key===key?{pdf:result.pdf,revision:quote.revision,language:localization?'vi':'zh'}:null);},[key,enabled,result]);
  useEffect(()=>{
    if(!enabled||running.current||result?.key===key||failedKey.current===key)return;
    setError('');
    const cached=cache?.current.get(key);if(cached){setResult({pdf:cached,key});return;}
    const timer=setTimeout(async()=>{
      if(running.current)return;
      running.current=true;setBusy(true);
      try {
        const job=failedJob.current?.key===key?failedJob.current.id:'';
        const pdf=await (job?retryPdfJob(job):generatePdf(quote,undefined,localization,view));
        if(mounted.current&&latest.current===key){if(cache){cache.current.set(key,pdf);if(cache.current.size>6)cache.current.delete(cache.current.keys().next().value!);}setResult({pdf,key});setPage(p=>Math.min(p,pdf.pageCount-1));failedJob.current=null;}
      } catch(e) {
        if(mounted.current&&latest.current===key){failedKey.current=key;setError(e instanceof Error?readableError(e.message,'PDF 预览未能更新，请重试。'):'无法更新预览');if(e instanceof PdfJobError)failedJob.current={key,id:e.jobId};}
      } finally {running.current=false;if(mounted.current){setBusy(false);setSettled(n=>n+1);}}
    },1200);
    return()=>clearTimeout(timer);
    // settled intentionally wakes the latest revision only after a prior job.
  },[key,enabled,retry,settled]);
  // A failed revision waits for explicit retry rather than repeatedly creating jobs.
  const stale=result?.key!==key||!enabled;
  const currentError=failedKey.current===key?error:'';
  const currentPage=result?.pdf.pages[Math.min(page,result.pdf.pageCount-1)];
  const width=currentPage?previewWidth(space,currentPage,zoom):0;
  const percent=space.width?width/space.width*100:100;
  return <div className="live-pdf">
    <div className="live-pdf-status" role="status">{currentError?'预览更新失败':!enabled?(disabledReason||'等待保存当前内容'):busy?'正在更新 PDF 预览…':stale?'等待更新预览…':'预览已更新 · 与下载文件一致'}
      <div className="preview-zoom"><button onClick={()=>setZoom(null)} aria-pressed={zoom===null}>整页</button><button aria-label="缩小预览" disabled={percent<=10} onClick={()=>setZoom(Math.max(10,percent-10))}><Minus/></button><button onClick={()=>setZoom(100)} title="适合宽度">适合宽度</button><button aria-label="放大预览" disabled={percent>=180} onClick={()=>setZoom(Math.min(180,percent+10))}><Plus/></button>{result&&!stale&&<a href={result.pdf.url} target="_blank" rel="noreferrer" aria-label="打开 PDF 原文件"><ArrowsOutSimple/></a>}</div>
    </div>
    {currentError&&<div className="live-preview-error" role="alert">{currentError}<button className="btn" onClick={()=>{failedKey.current='';setError('');setRetry(n=>n+1);}}>重试预览</button></div>}
    {result&&stale&&<div className="preview-stale">以下为上次预览，尚未包含当前修改。更新后才可下载。</div>}
    <div className="live-paper-scroll" ref={paperScroll}>
      {currentPage?<figure style={{width:width||'100%'}} className={stale?'is-stale':''}><img src={currentPage.url} width={currentPage.width} height={currentPage.height} alt={`${localization?'越南语':'中文'}${name} PDF 第 ${page+1} 页`}/></figure>:<div className="preview-placeholder"><strong>{busy?`正在排版${name}`:`${name}预览`}</strong><p>{enabled?`${name}生成后会显示在这里。`:`把必填内容填完后，${name}预览会自动显示。`}</p><div className="paper-skeleton" aria-hidden="true"><i/><i/><i/><i/><i/></div></div>}
    </div>
    {result&&<div className="live-pagination"><button aria-label="上一页" disabled={page===0} onClick={()=>setPage(p=>p-1)}><CaretLeft/></button><select aria-label="选择 PDF 页码" value={page} onChange={e=>setPage(Number(e.target.value))}>{result.pdf.pages.map((_,index)=><option key={index} value={index}>第 {index+1} 页 / 共 {result.pdf.pageCount} 页</option>)}</select><button aria-label="下一页" disabled={page>=result.pdf.pageCount-1} onClick={()=>setPage(p=>p+1)}><CaretRight/></button>{result.pdf.pageCount>1&&<span className="pagination-hint">请核对全部页面</span>}</div>}
    {result?.pdf.warnings.map(w=><p className="pdf-notice" key={w}>{w}</p>)}
  </div>;
}

export function LiveQuotePreview({quote,saved,onReady,onLocate,title='报价预览',bilingual=false,view}: {quote:Quote;saved:boolean;title?:string;bilingual?:boolean;view?:DocType;onLocate?:(issue:QuoteIssue)=>void;onReady:(ready:ReadyPdf|null)=>void}) {
  // A bilingual document has one PDF that always needs the Vietnamese text.
  const [language,setLanguage]=useState(bilingual?'vi':'zh');
  const confirmDiscard=useConfirmDiscard();
  const cache=useRef(new Map<string,PdfResult>());
  // An order is checked as the document being previewed.
  const errors=quoteIssues(view?documentView(quote,view):quote);
  const ready=saved&&!errors.length;
  const chooseLanguage=async(value:string)=>{if(value!==language&&await confirmDiscard()){onReady(null);setLanguage(value);}};
  return <aside className="live-preview" aria-label="常驻报价预览">
    <div className="live-preview-heading"><h2>{title}</h2>{bilingual?<span className="badge">中越对照</span>:<div className="language-tabs" role="group" aria-label="预览语言"><button aria-pressed={language==='zh'} onClick={()=>chooseLanguage('zh')}>中文</button><button aria-pressed={language==='vi'} onClick={()=>chooseLanguage('vi')}>越南语</button></div>}</div>
    {language==='zh'?<LivePdf cache={cache} quote={quote} view={view} enabled={ready} disabledReason={!saved?'正在保存…':`还有 ${errors.length} 项需要填写`} onReady={onReady}/>:ready?<div className="live-translation"><TranslationPreview quote={quote} embedded onInvalidate={()=>onReady(null)} renderPdf={(localization)=><LivePdf cache={cache} quote={quote} view={view} enabled={ready} localization={localization} onReady={onReady}/>}/></div>:<div className="preview-placeholder"><strong>先把必填内容填完</strong><p>填完并保存后，就可以生成越南文。改了中文内容，记得再核对一遍越南文。</p></div>}
    {!!errors.length&&<details className="preview-validation"><summary>还有 {errors.length} 项待填写</summary><ul>{errors.map((e,i)=><li key={i}><button onClick={()=>onLocate?.(e)}>{e.message} →</button></li>)}</ul></details>}
  </aside>;
}

export function SplitWorkspace({editor,preview}: {editor:ReactNode;preview:ReactNode}) {
  const [ratio,setRatio]=useState(53);
  const host=useRef<HTMLDivElement>(null);
  const resize=(clientX:number)=>{const rect=host.current?.getBoundingClientRect();if(rect)setRatio(Math.max(38,Math.min(65,(clientX-rect.left)/rect.width*100)));};
  return <div className="split-workspace" ref={host} style={{'--editor-width':`${ratio}%`} as React.CSSProperties}>
    <div className="workbench-form">{editor}</div>
    <div className="split-handle" role="separator" tabIndex={0} aria-label="调整填写区和预览区宽度" aria-orientation="vertical" aria-valuenow={Math.round(ratio)} aria-valuemin={38} aria-valuemax={65}
      onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);resize(e.clientX);}}
      onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))resize(e.clientX);}}
      onPointerUp={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);}}
      onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();setRatio(r=>Math.max(38,Math.min(65,r+(e.key==='ArrowLeft'?-2:2))));}if(e.key==='Home')setRatio(53);}}><span>⋮</span></div>
    {preview}
  </div>;
}

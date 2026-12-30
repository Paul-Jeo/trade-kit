import {createPortal} from 'react-dom';
import {contractLanguageName, needsContractTranslation, usesEnglishIdentity, type Localization, type TranslationLanguage} from '../localization';
import {previewWidth,readPreviewZoom,savePreviewZoom} from './preview-size';
import {useConfirmDiscard} from '../shared/UnsavedChanges';
import {Btn} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {useEffect, useMemo, useRef, useState, type ReactNode, type RefObject} from 'react';
import {CaretLeft, CaretRight, Minus, Plus, ArrowsOutSimple} from '@phosphor-icons/react';
import {Link} from 'react-router-dom';
import {docTypeNames, quoteIssues, type DocType, type Language, type Quote, type QuoteIssue} from '../domain';
import {documentTemplate, documentView, englishIdentityAction, fillEnglishIdentity} from '../documents';
import {languageNames, orderCompany} from '../companies';
import {buildBrowserTemplatePreviewHtml, canRenderBrowserSandboxPreview} from '../template-browser-preview';
import {useStore} from '../shared/store-context';
import {generatePdf, retryPdfJob, PdfJobError, cachedPdf, previousPdf, pdfKey, type PdfLocalization, type PdfResult} from '../shared/pdf-client';
import {TranslationPreview} from './TranslationPreview';
import {ensureTranslation} from '../shared/translation-client';
import {contractLanguage, supportsDocumentTranslation} from './preview';
import {phase5} from '../features';

export type ReadyPdf = {pdf: PdfResult; revision: number; language: Language};

// Orders render on demand. Legacy quotations keep their live preview.
export function LivePdf({quote, enabled, localization, onReady, cache, disabledReason, view, sealHash}: {
  quote: Quote; enabled: boolean; sealHash?: string; disabledReason?:string; localization?: PdfLocalization; onReady: (ready: ReadyPdf | null) => void; cache?:RefObject<Map<string,PdfResult>>; view?: DocType;
}) {
  const manual = quote.docType === 'order';
  const key=pdfKey(quote,localization,view,sealHash);
  const name=view?docTypeNames[view]:'报价单';
  const [result,setResult]=useState<{pdf:PdfResult;key:string}|null>(()=>{const pdf=cachedPdf(quote,localization,view,sealHash)??cache?.current.get(key);const old=manual?previousPdf(quote,localization,view,sealHash):undefined;return pdf?{pdf,key}:old?{pdf:old,key:''}:null;});
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const [page,setPage]=useState(0),[zoom,setZoom]=useState<number | null | undefined>(readPreviewZoom);
  const chooseZoom=(value:number|null)=>{setZoom(value);savePreviewZoom(value);};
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
  const language=localization?localization.language??'vi':'zh';
  useEffect(()=>{callback.current(enabled&&result?.key===key?{pdf:result.pdf,revision:quote.revision,language}:null);},[key,enabled,result,quote.revision]);
  async function renderPreview() {
    if (!enabled || running.current) return;
    running.current = true;
    failedKey.current = '';
    setError('');
    setBusy(true);
    try {
      const job = failedJob.current?.key === key ? failedJob.current.id : '';
      const pdf = await (job && !manual ? retryPdfJob(job, undefined, sealHash)
        : generatePdf(quote, undefined, localization, view, {sealHash}));
      if (!mounted.current || latest.current !== key) return;
      if (cache) {
        cache.current.set(key, pdf);
        if (cache.current.size > 6) cache.current.delete(cache.current.keys().next().value!);
      }
      setResult({pdf, key});
      setPage(p => Math.min(p, pdf.pageCount - 1));
      failedJob.current = null;
    } catch (e) {
      if (!mounted.current || latest.current !== key) return;
      failedKey.current = key;
      setError(readableError(e instanceof Error ? e.message : '', 'PDF 预览未能更新，请重试。'));
      if (e instanceof PdfJobError) failedJob.current = {key, id: e.jobId};
    } finally {
      running.current = false;
      if (mounted.current) { setBusy(false); setSettled(n => n + 1); }
    }
  }
  useEffect(() => {
    const cached = cachedPdf(quote, localization, view, sealHash) ?? cache?.current.get(key);
    if (enabled && cached) {
      setResult({pdf: cached, key});
      setPage(p => Math.min(p, cached.pageCount - 1));
      return;
    }
    if (manual || !enabled || running.current || result?.key === key || failedKey.current === key) return;
    const timer = setTimeout(() => void renderPreview(), 2000);
    return () => clearTimeout(timer);
  }, [key, enabled, settled, manual]);
  const stale=result?.key!==key||!enabled;
  const currentError=failedKey.current===key?error:'';
  const currentPage=result?.pdf.pages[Math.min(page,result.pdf.pageCount-1)];
  const width=currentPage?previewWidth(space,currentPage,zoom):0;
  const percent=space.width?width/space.width*100:100;
  return <div className="live-pdf">
    <div className="live-pdf-status" role="status">{currentError?'预览更新失败':!enabled?(disabledReason||'等待保存当前内容'):busy?'正在准备…':stale?manual?'尚未生成当前预览':'等待更新预览…':'预览已更新 · 与下载文件一致'}
      {result && <div className="preview-zoom"><button onClick={()=>chooseZoom(null)} aria-pressed={zoom===null}>整页</button><button aria-label="缩小预览" disabled={percent<=10} onClick={()=>chooseZoom(Math.max(10,percent-10))}><Minus/></button><button onClick={()=>chooseZoom(100)} aria-pressed={zoom===100} title="适合宽度">适合宽度</button><button aria-label="放大预览" disabled={percent>=180} onClick={()=>chooseZoom(Math.min(180,percent+10))}><Plus/></button>{result&&!stale&&<a href={result.pdf.url} target="_blank" rel="noreferrer" aria-label="打开 PDF 原文件"><ArrowsOutSimple/></a>}</div>}
    </div>
    {currentError && <div className="live-preview-error" role="alert">{currentError}
      <Btn disabled={!enabled || busy} onClick={() => void renderPreview()}>重试预览</Btn>
    </div>}
    {result && stale && (!manual || result.key !== key) && <div className="preview-stale">
      {manual ? '订单内容已更新，以下是上次预览。' : '以下为上次预览，尚未包含当前修改。'}
      {manual && !currentError && <Btn disabled={!enabled || busy} onClick={() => void renderPreview()}>
        {busy ? '正在更新…' : '更新预览'}
      </Btn>}
    </div>}
    <div className="live-paper-scroll" ref={paperScroll}>
      {currentPage?<figure style={{width:width||'100%'}} className={stale?'is-stale':''}><img src={currentPage.url} width={currentPage.width} height={currentPage.height} alt={`${languageNames[language]}${name} PDF 第 ${page+1} 页`}/></figure>:manual ? (
        <div className="preview-placeholder">
          {!currentError && <Btn disabled={!enabled || busy} onClick={() => void renderPreview()}>
            {busy ? '正在生成预览…' : `生成${name}预览`}
          </Btn>}
        </div>
      ) : <div className="preview-placeholder"><strong>{busy?`正在排版${name}`:`${name}预览`}</strong><p>{enabled?`${name}生成后会显示在这里。`:`把必填内容填完后，${name}预览会自动显示。`}</p><div className="paper-skeleton" aria-hidden="true"><i/><i/><i/><i/><i/></div></div>}
    </div>
    {result&&<div className="live-pagination"><button aria-label="上一页" disabled={page===0} onClick={()=>setPage(p=>p-1)}><CaretLeft/></button><select aria-label="选择 PDF 页码" value={page} onChange={e=>setPage(Number(e.target.value))}>{result.pdf.pages.map((_,index)=><option key={index} value={index}>第 {index+1} 页 / 共 {result.pdf.pageCount} 页</option>)}</select><button aria-label="下一页" disabled={page>=result.pdf.pageCount-1} onClick={()=>setPage(p=>p+1)}><CaretRight/></button>{result.pdf.pageCount>1&&<span className="pagination-hint">请核对全部页面</span>}</div>}
    {result?.pdf.warnings.map(w=><p className="pdf-notice" key={w}>{w}</p>)}
  </div>;
}

// The contract pairs Chinese with one foreign language. Other foreign documents use the appropriate seller name and address.
export function PreparedOrderPreview({quote,view,saved,localization,onReady,onLocate,onLocalization,language,languages,onLanguage,sealHash}: {sealHash?:string;onLocalization:(loc:Localization|null)=>void;quote:Quote;view:DocType;saved:boolean;localization?:PdfLocalization;onReady:(ready:ReadyPdf|null)=>void;onLocate:(issue:QuoteIssue)=>void;language:Language;languages:Language[];onLanguage:(language:Language)=>void}) {
 const {data,updateQuote}=useStore();
 const [translationTarget,setTranslationTarget]=useState<HTMLDivElement|null>(null);
 const [available,setAvailable]=useState<boolean|null>(null);
 const chosen:Language=view==='contract'?contractLanguage(quote,language):language;
 // A translation saved before phase 5 covers the other documents but not the contract's own terms.
 const [latest,setLatest]=useState<Localization|null>(null);
 const [filling,setFilling]=useState(false),[fillError,setFillError]=useState('');
 const receive=(loc:Localization|null)=>{setLatest(loc);onLocalization(loc);};
 const contractGap=view==='contract'&&chosen!=='vi'&&!!latest&&(latest.language??'vi')===chosen&&latest.status==='succeeded'&&latest.revision===quote.revision&&needsContractTranslation(quote,latest.entries,chosen as TranslationLanguage);
 async function fillContract(){
  setFilling(true);setFillError('');
  try{receive(await ensureTranslation(quote,chosen as TranslationLanguage,true));}
  catch(e){setFillError(e instanceof Error?e.message:'补翻没有成功，请重试。');}
  finally{setFilling(false);}
 }
 const contractLanguages=languages.filter((l):l is TranslationLanguage=>l==='vi'||(l!=='zh'&&supportsDocumentTranslation(quote,'contract',l)));
 const shown=documentView(quote,view);
 const errors=quoteIssues(shown);
 const template=documentTemplate(quote,view);
 const untranslatedColumns=template&&chosen!=='zh'&&view!=='packing'&&view!=='contract'
   ? (shown.schemes[0].productColumns??[]).filter(c=>c.type &&
     !(Object.hasOwn(template.labels,c.label)&&template.labels[c.label][chosen]?.text.trim()) &&
     shown.schemes[0].products.some(p=>p.extras.some(f=>f.columnKey===c.key&&f.showInPdf!==false&&f.value.trim())))
   : [];
 const translated=chosen!=='zh';
 const name=chosen==='vi'?'越南文':languageNames[chosen];
 const profile=orderCompany(data,quote);
 const english=usesEnglishIdentity(chosen)?englishIdentityAction(quote,profile):'none';
 const lastLocalization=useRef(localization);if(localization)lastLocalization.current=localization;
 const displayLocalization=localization??((lastLocalization.current?.language??'vi')===chosen?lastLocalization.current:undefined);
 const supportsInstant=canRenderBrowserSandboxPreview(template,view);
 const [previewMode,setPreviewMode]=useState<'instant'|'pdf'>('instant');
 const useInstant=supportsInstant&&previewMode==='instant';
 const instantHtml=useMemo(()=>{
  if(!useInstant||!template||english!=='none'||errors.length)return '';
  try{return buildBrowserTemplatePreviewHtml(template,view,chosen,quote,translated?latest??undefined:undefined);}
  catch{return '';}
 },[useInstant,template,view,chosen,quote,translated,latest,english,errors.length]);
 return <aside className="live-preview">
  <div className="live-preview-heading"><h2>{docTypeNames[view]}预览</h2><div className="preview-language">
   {supportsInstant&&<div className="order-sandbox-mode" role="group" aria-label="预览模式">
    <button type="button" className={previewMode==='instant'?'is-active':''} aria-pressed={previewMode==='instant'} onClick={()=>setPreviewMode('instant')}>即时预览</button>
    <button type="button" className={previewMode==='pdf'?'is-active':''} aria-pressed={previewMode==='pdf'} onClick={()=>setPreviewMode('pdf')}>正式 PDF</button>
   </div>}
   <select aria-label="预览语言" value={view==='contract'?chosen:language} onChange={e=>{onReady(null);onLanguage(e.target.value as Language);}}>{view==='contract'?contractLanguages.map(l=><option key={l} value={l}>{contractLanguageName(l)}</option>):languages.map(l=><option key={l} value={l}>{languageNames[l]}</option>)}</select>
   {english==='none'&&<TranslationPreview key={chosen==='zh'?'vi':chosen} quote={quote} language={chosen==='zh'?'vi':chosen} saved={saved} compact embedded onLocalization={receive} onTranslationAvailable={setAvailable} renderGenerate={button=>translated&&translationTarget?createPortal(button,translationTarget):null}/>}
  </div></div>
  <div className="order-preview-notices">
  {view==='contract'&&!phase5.enabled&&usesEnglishIdentity(language)&&<p role="status">合同目前只有中文越南文对照版。其他单据可以出{languageNames[language]}，一键下载全部单据时不含合同。</p>}
  {view!=='contract'&&!languages.some(usesEnglishIdentity)&&<p className="order-note">这种版式只有中文和越南文，换成正式版式可以出其他语言。</p>}
  {english==='profile'&&<p role="alert">请先在公司资料里填英文名称和地址，{name}单据要用到。<Link className="btn quiet" to="/settings">去填写</Link></p>}
  {english==='fill'&&<p role="alert">这张订单还没有英文名称和地址。<button className="btn" onClick={()=>{if(profile)updateQuote(quote.id,q=>fillEnglishIdentity(q,profile));}}>用公司资料里的英文名称和地址</button></p>}
  {!!untranslatedColumns.length&&<p className="order-note" role="status">这些栏目还没翻译，会先用中文：{untranslatedColumns.map(c=>c.label).join('、')}。</p>}
  {!!errors.length&&<div className="preview-validation"><strong>还有 {errors.length} 项需要填写</strong><ul>{errors.map((issue,i)=><li key={i}><span>{issue.message}</span> <button onClick={()=>onLocate(issue)}>去填写</button></li>)}</ul></div>}
  {english==='none'&&translated&&available===false&&<p role="status">{view==='contract'?`销售合同是中文和${name}对照，需要先翻译成${name}。`:`这张订单还没有最新的${name}，点下面的按钮开始翻译（会用掉翻译次数）。`}</p>}
  {contractGap&&<p role="status">合同里还有几项（如适用法律、补充条款）没有{name}。<button className="btn" disabled={filling} onClick={()=>void fillContract()}>{filling?'正在补翻…':'补翻这几项'}</button></p>}
  {fillError&&<p role="alert">{fillError}</p>}
  <div className="order-preview-translate-action" ref={setTranslationTarget}/>
  </div>
  {english==='none'&&!errors.length&&(useInstant&&instantHtml
   ? <div className="order-sandbox-stage"><iframe sandbox="" srcDoc={instantHtml} title={`${docTypeNames[view]}即时预览`} className="order-sandbox-frame"/></div>
   : (!translated||displayLocalization)&&<LivePdf key={`${view}:${chosen}`} quote={quote} view={view} localization={translated?displayLocalization:undefined} sealHash={sealHash} enabled={saved&&sealHash!==undefined&&(!translated||!!localization)&&!contractGap} disabledReason={contractGap?`等合同补翻${name}`:translated&&!localization?`等待最新${name}`:'正在保存…'} onReady={onReady}/>)}
 </aside>;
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
  const [paneMode,setPaneMode]=useState<'editor'|'preview'>('editor');
  const host=useRef<HTMLDivElement>(null);
  const resize=(clientX:number)=>{const rect=host.current?.getBoundingClientRect();if(rect)setRatio(Math.max(38,Math.min(65,(clientX-rect.left)/rect.width*100)));};
  return <div className={`split-workspace ${paneMode==='preview'?'is-pane-preview':'is-pane-editor'}`} ref={host} style={{'--editor-width':`${ratio}%`} as React.CSSProperties}>
    <div className="order-pane-toggle-bar">
      <div className="order-pane-toggle" role="tablist" aria-label="切换编辑或预览纸张">
        <button type="button" role="tab" aria-selected={paneMode==='editor'} className={paneMode==='editor'?'is-active':''} onClick={()=>setPaneMode('editor')}>编辑</button>
        <button type="button" role="tab" aria-selected={paneMode==='preview'} className={paneMode==='preview'?'is-active':''} onClick={()=>setPaneMode('preview')}>预览纸张</button>
      </div>
    </div>
    <div className="workbench-form">{editor}</div>
    <div className="split-handle" role="separator" tabIndex={0} aria-label="调整填写区和预览区宽度" aria-orientation="vertical" aria-valuenow={Math.round(ratio)} aria-valuemin={38} aria-valuemax={65}
      onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);resize(e.clientX);}}
      onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))resize(e.clientX);}}
      onPointerUp={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);}}
      onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();setRatio(r=>Math.max(38,Math.min(65,r+(e.key==='ArrowLeft'?-2:2))));}if(e.key==='Home')setRatio(53);}}><span>⋮</span></div>
    {preview}
  </div>;
}

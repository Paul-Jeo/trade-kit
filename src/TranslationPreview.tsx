import {readableError} from './ui-errors';
import {useUnsavedChanges} from './UnsavedChanges';
import {useEffect,useRef,useState,type ReactNode} from 'react';
import {docTypeNames, type Quote} from './domain';
import {translationFields,sameField,type Localization} from './localization';
import {PdfPreview} from './PdfPreview';
type BudgetStatus={daily:{used:number;limit:number|null;resetsAt:string};monthly:{used:number;limit:number|null;resetsAt:string};blocked:boolean;retryAt:string|null};
const localTime=(value:string)=>new Date(value).toLocaleString('zh-CN',{hour12:false});
function BudgetHint({budget,details=false}:{budget:BudgetStatus;details?:boolean}){
 const disabled=budget.daily.limit===0||budget.monthly.limit===0;
 const count=(period:BudgetStatus['daily'])=>period.limit===null?`${period.used} 次（不限次数）`:`${period.used}/${period.limit} 次`;
 return <p role="status">翻译次数：今日 {count(budget.daily)}，本月 {count(budget.monthly)}。{disabled?'平台翻译服务已暂停；如需恢复，请联系平台管理员。':budget.blocked&&budget.retryAt?`已达上限，${localTime(budget.retryAt)} 后可重试。`:''}{details&&!disabled&&budget.daily.limit!==null?`今日次数将于 ${localTime(budget.daily.resetsAt)} 重新计算。`:''}{details&&!disabled&&budget.monthly.limit!==null?`本月次数将于 ${localTime(budget.monthly.resetsAt)} 重新计算。`:''}{details?'已完成的译文再次使用不计次数；翻译失败或中断仍计次数。':''}</p>;
}
async function request(url:string,method='GET',body?:unknown){
 const r=await fetch(url,{method,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
 if(r.status===401)window.dispatchEvent(new Event('trade-kit-session-expired'));
 const data=await r.json();if(!r.ok)throw new Error(data.error||'翻译服务暂不可用');return data;
}
export function TranslationPreview({quote,embedded=false,renderPdf,onInvalidate}:{quote:Quote;embedded?:boolean;onInvalidate?:()=>void;renderPdf?:(localization:{id:string;version:number})=>ReactNode}){
 const [loc,setLoc]=useState<Localization|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[editing,setEditing]=useState(false),[edits,setEdits]=useState<Record<string,string>>({}),[showPdf,setShowPdf]=useState(false);
 useUnsavedChanges(Object.keys(edits).length>0);
 const invalidate=useRef(onInvalidate);invalidate.current=onInvalidate;
 useEffect(()=>{invalidate.current?.();},[editing,busy,loc?.id,loc?.version]);
 const pdfRegion=useRef<HTMLElement|null>(null);
 const [previewRequest,setPreviewRequest]=useState(0);
 useEffect(()=>{
  if(embedded||!previewRequest||!pdfRegion.current)return;
  pdfRegion.current.focus({preventScroll:true});
  pdfRegion.current.scrollIntoView({block:'start'});
 },[previewRequest]);
 function openPdf(){setEditing(false);setShowPdf(true);setPreviewRequest(value=>value+1);}
 const base=`/api/quotes/${encodeURIComponent(quote.id)}/localization`;
 const [budget,setBudget]=useState<BudgetStatus|null>(null),[budgetError,setBudgetError]=useState('');
 useEffect(()=>{let active=true;request('/api/translation-usage').then(d=>{if(active){setBudget(d);setBudgetError('');}}).catch(e=>{if(active)setBudgetError(e.message);});return()=>{active=false;};},[base,quote.revision,loc?.status]);
 useEffect(()=>{let active=true;setLoading(true);setLoc(null);setShowPdf(false);setEdits({});setError('');request(base).then(d=>{if(active){setLoc(d.localization);if(embedded&&d.localization?.status==='succeeded')setShowPdf(true);}}).catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setLoading(false);});return()=>{active=false;};},[base,quote.revision]);
 useEffect(()=>{
  if(!loc||!['queued','running'].includes(loc.status))return;
  let active=true;let timer:ReturnType<typeof setTimeout>;const poll=async()=>{try{const d=await request(`/api/localizations/${loc.id}`);if(active){setLoc(d);if(embedded&&d.status==='succeeded')setShowPdf(true);if(['queued','running'].includes(d.status))timer=setTimeout(poll,1500);}}catch(e){if(active)setError((e as Error).message);}};timer=setTimeout(poll,1000);
  return()=>{active=false;clearTimeout(timer);};
 },[loc?.id,loc?.status]);
 const fields=loc?translationFields(quote).map(f=>loc.entries.find(e=>e.id===f.id&&sameField(e,f))??{...f,text:f.fixed||(f.mode==='preserve'||!/[\u3400-\u9fff]/.test(f.source)?f.source:''),origin:'preserved'}):[];
 const working=busy||loading||loc?.status==='queued'||loc?.status==='running';
 async function generate(){setBusy(true);setError('');setShowPdf(false);try{const next=await request(base,'POST',{revision:quote.revision});setLoc(next);setShowPdf(embedded&&next.status==='succeeded');}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function save(){if(!loc)return;setBusy(true);setError('');try{const next=await request(`/api/localizations/${loc.id}`,'PATCH',{version:loc.version,edits:Object.entries(edits).map(([id,text])=>({id,text}))});setLoc(next);setEdits({});setEditing(false);setShowPdf(embedded);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 return <div className={`translation-workspace ${embedded?'embedded':''}`}>
  <section className="panel"><div className="translation-heading"><div><h2>{quote.docType==='order'?'越南文':quote.docType?`越南语${docTypeNames[quote.docType]}`:"越南语报价"}</h2><p>{embedded?(quote.docType==='order'?'一次翻译整张订单，五份单据共用。改了中文后，只需重新翻译改动的部分。':'核对中越对照后下载。修改中文内容后，译文会重新核对。'):'公司名称和地址使用固定越南语内容。其他文字由平台翻译服务翻译，条款保留分点，数字、金额和型号沿用原报价。请核对数量关系和条款含义后导出。'}</p></div></div>
  {(error||loc?.error)&&<div role="alert" className="validation">{readableError(error||loc?.error,'翻译未完成，请重试或手动补全译文。')}</div>}
  {budget&&(embedded?<details className="translation-usage"><summary>翻译用量与说明</summary><BudgetHint budget={budget}/><p>仅生成新译文时计次数；翻译失败或中断仍计次数。</p></details>:<BudgetHint budget={budget}/>)} {budgetError&&<p role="status">用量读取失败：{readableError(budgetError,'暂时无法读取翻译次数，请稍后再试。')}</p>}
  {working?<p role="status">{loading?'正在读取已保存译文…':loc?.status==='running'?'正在翻译新增内容…':'正在准备翻译…'}</p>:loc?.status==='succeeded'?<div className="row-actions"><span>译文已保存 · 可预览</span><button className="btn" onClick={()=>{setEditing(!editing);if(editing)setEdits({});setShowPdf(embedded&&editing);}}>{editing?'取消修改':'中越对照与修改'}</button>{!embedded&&<button className="btn primary" disabled={Object.keys(edits).length>0} onClick={openPdf}>生成越南语 PDF 预览</button>}</div>:<button className="btn primary" onClick={()=>void generate()}>{loc?.status==='failed'?'重试翻译':'生成越南文'}</button>}
  {loc?.status==='failed'&&!working&&<button className="btn" onClick={()=>setEditing(!editing)}>手动补全译文</button>}
  {loc&&['succeeded','failed'].includes(loc.status)&&editing&&<><div className="translation-fields">{fields.map(e=><label className="translation-field" key={e.id}><div><small>{e.context.endsWith('保留段内换行')?'备注条款':e.context==='字段标签'?'栏目名称':e.context} · {e.origin==='manual'?'已人工修改':e.origin==='gemini'?'自动翻译':e.origin==='fixed'?'固定译文':'原文保留'}</small><p>{e.source}</p></div><textarea readOnly={e.id.startsWith('company/')&&!!e.fixed} aria-label={`译文：${e.source}`} value={edits[e.id]??e.text} onChange={event=>setEdits({...edits,[e.id]:event.target.value})} /></label>)}</div><div className="row-actions"><button className="btn primary" disabled={busy||!Object.keys(edits).length} onClick={()=>void save()}>保存译文</button><button className="btn" onClick={()=>{setEdits({});setEditing(false);setShowPdf(embedded&&loc?.status==='succeeded');}}>取消修改</button></div></>}
  </section>
  {loc?.status==='succeeded'&&showPdf&&!Object.keys(edits).length&&<section ref={pdfRegion} tabIndex={-1} aria-label="越南语 PDF 预览" style={{scrollMarginTop:24}}>{renderPdf?renderPdf({id:loc.id,version:loc.version}):<PdfPreview key={`${loc.id}:${loc.version}`} quote={quote} localization={{id:loc.id,version:loc.version}} onGenerated={()=>{}}/>}</section>}
 </div>;
}
export function TranslationSettings(){
 const [status,setStatus]=useState<{available:boolean;budget:BudgetStatus}|null>(null),[message,setMessage]=useState('');
 useEffect(()=>{let active=true;request('/api/translation-status').then(d=>{if(active)setStatus(d);}).catch(e=>{if(active)setMessage(e.message);});return()=>{active=false;};},[]);
 return <section className="panel settings-translation"><h2>越南语翻译</h2><p>越南语翻译由平台统一提供，无需个人配置。在报价预览中选择“越南语”，即可生成译文。</p><p>{status?(status.available?'自动翻译可用': '服务暂不可用，请联系平台管理员'):'正在检查翻译是否可用…'}</p>{status?.budget&&<BudgetHint budget={status.budget} details/>}{message&&<p role="status">{readableError(message,'暂时无法读取翻译状态，请稍后再试。')}</p>}</section>;
}

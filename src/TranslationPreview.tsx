import {useEffect,useRef,useState} from 'react';
import {Link} from 'react-router-dom';
import type {Quote} from './domain';
import type {Localization} from './localization';
import {PdfPreview} from './PdfPreview';
type BudgetStatus={daily:{used:number;limit:number|null;resetsAt:string};monthly:{used:number;limit:number|null;resetsAt:string};blocked:boolean;retryAt:string|null};
const utcTime=(value:string)=>value.replace('T',' ').replace('.000Z',' UTC');
function BudgetHint({budget,details=false}:{budget:BudgetStatus;details?:boolean}){
 const disabled=budget.daily.limit===0||budget.monthly.limit===0;
 const count=(period:BudgetStatus['daily'])=>period.limit===null?`${period.used} 次（不限次数）`:`${period.used}/${period.limit} 次`;
 return <p role="status">工作空间 Gemini 外发：今日 {count(budget.daily)}，本月 {count(budget.monthly)}。{disabled?'管理员已停用外发；如需恢复，请联系系统维护者。':budget.blocked&&budget.retryAt?`已达上限，${utcTime(budget.retryAt)} 后可重试。`:''}{details&&!disabled?`日计数于 ${utcTime(budget.daily.resetsAt)} 重置；月计数于 ${utcTime(budget.monthly.resetsAt)} 重置。`:''}{details?'缓存不消耗次数；失败或中断请求仍计数。Google 自身额度仍然适用。':''}</p>;
}
async function request(url:string,method='GET',body?:unknown){
 const r=await fetch(url,{method,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
 if(r.status===401)window.dispatchEvent(new Event('trade-kit-session-expired'));
 const data=await r.json();if(!r.ok)throw new Error(data.error||'翻译服务暂不可用');return data;
}
export function TranslationPreview({quote}:{quote:Quote}){
 const [loc,setLoc]=useState<Localization|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[editing,setEditing]=useState(false),[edits,setEdits]=useState<Record<string,string>>({}),[showPdf,setShowPdf]=useState(false);
 const pdfRegion=useRef<HTMLElement|null>(null);
 const [previewRequest,setPreviewRequest]=useState(0);
 useEffect(()=>{
  if(!previewRequest||!pdfRegion.current)return;
  pdfRegion.current.focus({preventScroll:true});
  pdfRegion.current.scrollIntoView({block:'start'});
 },[previewRequest]);
 function openPdf(){setEditing(false);setShowPdf(true);setPreviewRequest(value=>value+1);}
 const base=`/api/quotes/${encodeURIComponent(quote.id)}/localization`;
 const [budget,setBudget]=useState<BudgetStatus|null>(null),[budgetError,setBudgetError]=useState('');
 useEffect(()=>{let active=true;request('/api/translation-usage').then(d=>{if(active){setBudget(d);setBudgetError('');}}).catch(e=>{if(active)setBudgetError(e.message);});return()=>{active=false;};},[base,quote.revision,loc?.status]);
 useEffect(()=>{let active=true;setLoading(true);setLoc(null);setShowPdf(false);setEdits({});setError('');request(base).then(d=>{if(active)setLoc(d.localization);}).catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setLoading(false);});return()=>{active=false;};},[base,quote.revision]);
 useEffect(()=>{
  if(!loc||!['queued','running'].includes(loc.status))return;
  let active=true;const timer=setInterval(()=>{request(`/api/localizations/${loc.id}`).then(d=>{if(active)setLoc(d);}).catch(e=>{if(active){setError(e.message);clearInterval(timer);}});},1000);
  return()=>{active=false;clearInterval(timer);};
 },[loc?.id,loc?.status]);
 const working=busy||loading||loc?.status==='queued'||loc?.status==='running';
 async function generate(){setBusy(true);setError('');setShowPdf(false);try{setLoc(await request(base,'POST',{revision:quote.revision}));}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function save(){if(!loc)return;setBusy(true);setError('');try{const next=await request(`/api/localizations/${loc.id}`,'PATCH',{version:loc.version,edits:Object.entries(edits).map(([id,text])=>({id,text}))});setLoc(next);setEdits({});setEditing(false);setShowPdf(false);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 return <div className="translation-workspace">
  <section className="panel"><div className="translation-heading"><div><h2>越南语报价</h2><p>公司名称和地址使用已确认的固定越南语内容。其他文字由 Gemini 翻译，条款保留分点，数字、金额和型号沿用原报价。客户名称保留原文，可按需修改。</p></div><Link to="/settings" className="btn">翻译设置</Link></div>
  {(error||loc?.error)&&<div role="alert" className="validation">{error||loc?.error}</div>}
  {budget&&<BudgetHint budget={budget}/>} {budgetError&&<p role="status">用量读取失败：{budgetError}</p>}
  {working?<p role="status">{loading?'正在读取已保存译文…':loc?.status==='running'?'正在翻译新增内容…':'正在准备翻译…'}</p>:loc?.status==='succeeded'?<div className="row-actions"><span>译文已保存 · 可预览</span><button className="btn" onClick={()=>{setEditing(!editing);setShowPdf(false);}}>中越对照与修改</button><button className="btn primary" disabled={Object.keys(edits).length>0} onClick={openPdf}>生成越南语 PDF 预览</button></div>:<button className="btn primary" onClick={()=>void generate()}>{loc?.status==='failed'?'重试翻译':'生成越南语译文'}</button>}
  {loc?.status==='succeeded'&&editing&&<><div className="translation-fields">{loc.entries.map(e=><label className="translation-field" key={e.id}><div><small>{e.context} · {e.origin==='manual'?'已人工修改':e.origin==='gemini'?'Gemini':e.origin==='fixed'?'固定译文':'原文保留'}</small><p>{e.source}</p></div><textarea readOnly={e.id.startsWith('company/')&&!!e.fixed} aria-label={`译文：${e.source}`} value={edits[e.id]??e.text} onChange={event=>setEdits({...edits,[e.id]:event.target.value})} /></label>)}</div><div className="row-actions"><button className="btn primary" disabled={busy||!Object.keys(edits).length} onClick={()=>void save()}>保存译文</button><button className="btn" onClick={()=>{setEdits({});setEditing(false);}}>取消修改</button></div></>}
  </section>
  {loc?.status==='succeeded'&&showPdf&&!Object.keys(edits).length&&<section ref={pdfRegion} tabIndex={-1} aria-label="越南语 PDF 预览" style={{scrollMarginTop:24}}><PdfPreview key={`${loc.id}:${loc.version}`} quote={quote} localization={{id:loc.id,version:loc.version}} onGenerated={()=>{}}/></section>}
 </div>;
}
export function TranslationSettings(){
 const [key,setKey]=useState(''),[status,setStatus]=useState<{configured:boolean;managedByEnvironment?:boolean;budget:BudgetStatus}|null>(null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{request('/api/translation-config').then(setStatus).catch(e=>setMessage(e.message));},[]);
 async function save(){setBusy(true);setMessage('');try{setStatus(await request('/api/translation-config','PUT',{apiKey:key.trim()}));setKey('');setMessage('密钥已保存。现在可以在报价预览中生成越南语译文。');}catch(e){setMessage((e as Error).message);}finally{setBusy(false);}}
 return <section className="panel settings-translation"><h2>越南语翻译</h2><p>Gemini 3.1 Flash-Lite · {status?(status.configured?'已配置':'尚未配置'):'配置状态未读取'}</p>{status?.budget&&<BudgetHint budget={status.budget} details/>}<p>如需调整上限，请联系系统维护者。次数和 token 记录不代表 Google 账单，也不保证免费层可用。</p><p>密钥仅保存在服务端，不写入报价或浏览器存储。费用与 Google 额度以 Google 项目设置为准。免费层内容可能用于改进 Google 产品。</p>{status&&!status.managedByEnvironment&&<><label>Gemini API 密钥<input type="password" autoComplete="new-password" value={key} onChange={e=>setKey(e.target.value)} placeholder={status.configured?'留空保留现有密钥':'粘贴 API 密钥'}/></label><button className="btn primary" disabled={busy||!key.trim()} onClick={()=>void save()}>保存密钥</button></>}{status?.managedByEnvironment&&<p>密钥由服务端环境变量管理。</p>}{message&&<p role="status">{message}</p>}</section>;
}

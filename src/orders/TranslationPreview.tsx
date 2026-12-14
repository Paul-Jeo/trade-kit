import {AutoTextarea, Modal} from '../shared/ui';
import {translationRequest as request, clearSavedDraft, generateTranslation, readTranslation} from '../shared/translation-client';
import {useSession} from '../shared/Accounts';
import {readableError} from '../shared/ui-errors';
import {useConfirmDiscard, useUnsavedChanges} from '../shared/UnsavedChanges';
import {useEffect,useRef,useState,type ReactNode} from 'react';
import {docTypeNames, type Quote} from '../domain';
import {translationFields,sameField,type Localization,type TranslationLanguage} from '../localization';
import {languageNames} from '../companies';
import {PdfPreview} from './PdfPreview';
type BudgetStatus={daily:{used:number;limit:number|null;resetsAt:string};monthly:{used:number;limit:number|null;resetsAt:string};blocked:boolean;retryAt:string|null};
const localTime=(value:string)=>new Date(value).toLocaleString('zh-CN',{hour12:false});
function BudgetHint({budget,details=false}:{budget:BudgetStatus;details?:boolean}){
 const disabled=budget.daily.limit===0||budget.monthly.limit===0;
 const count=(period:BudgetStatus['daily'])=>period.limit===null?`${period.used} 次（不限次数）`:`${period.used}/${period.limit} 次`;
 return <p role="status">翻译次数：今日 {count(budget.daily)}，本月 {count(budget.monthly)}。{disabled?'平台翻译服务已暂停；如需恢复，请联系平台管理员。':budget.blocked&&budget.retryAt?`已达上限，${localTime(budget.retryAt)} 后可重试。`:''}{details&&!disabled&&budget.daily.limit!==null?`今日次数将于 ${localTime(budget.daily.resetsAt)} 重新计算。`:''}{details&&!disabled&&budget.monthly.limit!==null?`本月次数将于 ${localTime(budget.monthly.resetsAt)} 重新计算。`:''}{details?'已完成的译文再次使用不计次数；翻译失败或中断仍计次数。':''}</p>;
}
// One language at a time; orders may use any of the five, legacy quotations Vietnamese only.
// Opening only reads the saved translation; a new one starts when the user clicks.
export function TranslationPreview({quote,language='vi',embedded=false,renderPdf,onInvalidate,onLocalization,onTranslationAvailable,renderGenerate,saved=true,compact=false}:{quote:Quote;language?:TranslationLanguage;compact?:boolean;embedded?:boolean;saved?:boolean;onTranslationAvailable?:(available:boolean|null)=>void;renderGenerate?:(button:ReactNode)=>ReactNode;onLocalization?:(loc:Localization|null)=>void;onInvalidate?:()=>void;renderPdf?:(localization:{id:string;version:number})=>ReactNode}){
 const [loc,setLoc]=useState<Localization|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[editing,setEditing]=useState(false),[edits,setEdits]=useState<Record<string,string>>({}),[showPdf,setShowPdf]=useState(false);
 const [saving,setSaving]=useState(false);
 useUnsavedChanges(Object.keys(edits).length>0);
 const confirmDiscard=useConfirmDiscard();
 const invalidate=useRef(onInvalidate);invalidate.current=onInvalidate;
 useEffect(()=>{invalidate.current?.();},[editing,busy,loc?.id,loc?.version]);
 const localizationCallback=useRef(onLocalization);localizationCallback.current=onLocalization;
 useEffect(()=>{localizationCallback.current?.(!loading&&!busy&&!editing&&loc?.revision===quote.revision?loc:null);},[loc,loading,busy,editing,quote.revision]);
 const availabilityCallback=useRef(onTranslationAvailable);availabilityCallback.current=onTranslationAvailable;
 useEffect(()=>{availabilityCallback.current?.(loading?null:loc?.status==='succeeded'&&loc.revision===quote.revision);},[loading,loc,quote.revision]);
 const pdfRegion=useRef<HTMLElement|null>(null);
 const [previewRequest,setPreviewRequest]=useState(0);
 useEffect(()=>{
  if(embedded||!previewRequest||!pdfRegion.current)return;
  pdfRegion.current.focus({preventScroll:true});
  pdfRegion.current.scrollIntoView({block:'start'});
 },[previewRequest]);
 function openPdf(){setEditing(false);setShowPdf(true);setPreviewRequest(value=>value+1);}
 const base=`/api/quotes/${encodeURIComponent(quote.id)}/localization${language==='vi'?'':`?language=${language}`}`;
 const name=language==='vi'?'越南文':languageNames[language];
 const [budget,setBudget]=useState<BudgetStatus|null>(null),[budgetError,setBudgetError]=useState('');
 useEffect(()=>{if(compact||quote.docType==='order')return;let active=true;request('/api/translation-usage').then(d=>{if(active){setBudget(d);setBudgetError('');}}).catch(e=>{if(active)setBudgetError(e.message);});return()=>{active=false;};},[base,quote.revision,loc?.status]);
 useEffect(()=>{let active=true;setLoading(true);setLoc(null);setShowPdf(false);setEdits({});setError('');if(!saved)return;readTranslation(quote,language).then(found=>{if(active){setLoc(onLocalization&&found?.revision!==quote.revision?null:found);if(embedded&&found?.status==='succeeded')setShowPdf(true);}}).catch(e=>{if(active)setError(e.message);}).finally(()=>{if(active)setLoading(false);});return()=>{active=false;};},[base,quote.revision,saved]);
 useEffect(()=>{
  if(!loc||!['queued','running'].includes(loc.status))return;
  let active=true;let timer:ReturnType<typeof setTimeout>;const poll=async()=>{try{const d=await request(`/api/localizations/${loc.id}`);if(active){setLoc(d);if(embedded&&d.status==='succeeded')setShowPdf(true);if(['queued','running'].includes(d.status))timer=setTimeout(poll,1500);}}catch(e){if(active)setError((e as Error).message);}};timer=setTimeout(poll,1000);
  return()=>{active=false;clearTimeout(timer);};
 },[loc?.id,loc?.status]);
 const fields=loc?translationFields(quote,language).map(f=>loc.entries.find(e=>e.id===f.id&&sameField(e,f))??{...f,text:f.fixed||(f.mode==='preserve'||!/[\u3400-\u9fff]/.test(f.source)?f.source:''),origin:'preserved'}):[];
 const working=busy||saving||loading||loc?.status==='queued'||loc?.status==='running';
 const latest = useRef(''); latest.current = `${quote.id}:${quote.revision}:${saved}`;
 async function generate(){const identity = latest.current; setBusy(true);setError('');setShowPdf(false);try{const next=await generateTranslation(quote,language);if(identity !== latest.current)return;setLoc(next);setShowPdf(embedded&&next.status==='succeeded');}catch(e){if(identity === latest.current)setError((e as Error).message);}finally{setBusy(false);}}
 async function save(){
  if(!loc||busy||saving)return;
  setSaving(true);setError('');
  try {
   const next=await request(`/api/localizations/${loc.id}`,'PATCH',{version:loc.version,edits:Object.entries(edits).map(([id,text])=>({id,text}))});
   setLoc(next);setEdits({});setEditing(false);setShowPdf(embedded);
  } catch(e) {
   setError((e as Error).message);
  } finally {
   setSaving(false);
  }
 }
 const close = async () => {
  if (busy || saving || (Object.keys(edits).length && !(await confirmDiscard()))) return;
  setEdits({});setEditing(false);setShowPdf(embedded&&loc?.status==='succeeded');
 };
 if (compact) {
  const failed = !!error || loc?.status === 'failed';
  // The daily limit says when translating starts again; other failures keep the finished part.
  const reason = /翻译次数用完|对不上/.test(error || loc?.error || '') ? readableError(error || loc?.error) : `${name}没有全部翻完，已翻好的部分保留了。可以点“重试”，也可以点“修改${name}”自己补上。`;
  const button = <button className="btn quiet" disabled={working || !saved} onClick={()=>void generate()}>{failed ? '重试' : `翻译成${name}`}</button>;
  return <span className="translation-compact">
   {working && <small role="status">{saving?'正在保存译文…':'正在翻译…'}</small>}
   {failed && <small role="alert">{reason}{button}</small>}
   {!working && !failed && (!loc || loc.revision !== quote.revision) && renderGenerate?.(button)}
   {loc && ['succeeded','failed'].includes(loc.status) && <button className="text-add" disabled={working} onClick={()=>setEditing(true)}>修改{name}</button>}
   {editing && loc && <Modal title={`修改${name}`} onClose={close} closeDisabled={saving} wide><div className="translation-fields">{fields.map(e=><label className="translation-field" key={e.id}><div><p>{e.source}</p>{!loc.entries.some(x=>x.id===e.id)&&!e.text&&<small className="validation">这一条没翻好，请在右边填上，或关掉后点“重试”。</small>}</div><AutoTextarea disabled={saving} readOnly={e.id.startsWith('company/')&&!!e.fixed} aria-label={`译文：${e.source}`} value={edits[e.id]??e.text} onChange={event=>setEdits({...edits,[e.id]:event.target.value})}/></label>)}</div>{error && <p role="alert">译文未能保存，请重试。</p>}<div className="modal-actions"><button className="btn" disabled={saving||busy} onClick={close}>取消</button><button className="btn primary" disabled={saving||busy||!Object.keys(edits).length} onClick={()=>void save()}>{saving?'正在保存…':'保存译文'}</button></div></Modal>}
  </span>;
 }
 const generateButton=<button className="btn primary" onClick={()=>void generate()}>{loc?.status==='failed'?'重试翻译':'生成越南文'}</button>;
 return <div className={`translation-workspace ${embedded?'embedded':''}`}>
  <section className="panel"><div className="translation-heading"><div><h2>{quote.docType==='order'?'越南文':quote.docType?`越南语${docTypeNames[quote.docType]}`:"越南语报价"}</h2><p>{embedded?(quote.docType==='order'?'一次翻译整张订单，五份单据共用。改了中文后，只需重新翻译改动的部分。':'核对中越对照后下载。修改中文内容后，译文会重新核对。'):'公司名称和地址使用固定越南语内容。其他文字由平台翻译服务翻译，条款保留分点，数字、金额和型号沿用原报价。请核对数量关系和条款含义后导出。'}</p></div></div>
  {(error||loc?.error)&&<div role="alert" className="validation">{readableError(error||loc?.error,'翻译未完成，请重试或手动补全译文。')}</div>}
  {budget&&(embedded?<details className="translation-usage"><summary>翻译用量与说明</summary><BudgetHint budget={budget}/><p>仅生成新译文时计次数；翻译失败或中断仍计次数。</p></details>:<BudgetHint budget={budget}/>)} {budgetError&&<p role="status">用量读取失败：{readableError(budgetError,'暂时无法读取翻译次数，请稍后再试。')}</p>}
  {working?<p role="status">{saving?'正在保存译文…':loading?'正在读取已保存译文…':loc?.status==='running'?'正在翻译新增内容…':'正在准备翻译…'}</p>:loc?.status==='succeeded'?<div className="row-actions"><span>译文已保存 · 可预览</span><button className="btn" onClick={()=>{if(editing)void close();else{setEditing(true);setShowPdf(false);}}}>{editing?'取消修改':'中越对照与修改'}</button>{!embedded&&<button className="btn primary" disabled={Object.keys(edits).length>0} onClick={openPdf}>生成越南语 PDF 预览</button>}</div>:(renderGenerate?renderGenerate(generateButton):generateButton)}
  {loc?.status==='failed'&&!working&&<button className="btn" onClick={()=>{if(editing)void close();else setEditing(true);}}>{editing?'取消修改':'手动补全译文'}</button>}
  {loc&&['succeeded','failed'].includes(loc.status)&&editing&&<><div className="translation-fields">{fields.map(e=><label className="translation-field" key={e.id}><div><small>{e.context.endsWith('保留段内换行')?'备注条款':e.context==='字段标签'?'栏目名称':e.context} · {e.origin==='manual'?'已人工修改':(e.origin==='gemini'||e.origin==='deepseek')?'自动翻译':e.origin==='fixed'?'固定译文':'原文保留'}</small><p>{e.source}</p></div><textarea disabled={saving} readOnly={e.id.startsWith('company/')&&!!e.fixed} aria-label={`译文：${e.source}`} value={edits[e.id]??e.text} onChange={event=>setEdits({...edits,[e.id]:event.target.value})} /></label>)}</div><div className="row-actions"><button className="btn primary" disabled={saving||busy||!Object.keys(edits).length} onClick={()=>void save()}>{saving?'正在保存…':'保存译文'}</button><button className="btn" disabled={saving||busy} onClick={close}>取消修改</button></div></>}
  </section>
  {loc?.status==='succeeded'&&showPdf&&!Object.keys(edits).length&&<section ref={pdfRegion} tabIndex={-1} aria-label="越南语 PDF 预览" style={{scrollMarginTop:24}}>{renderPdf?renderPdf({id:loc.id,version:loc.version}):<PdfPreview key={`${loc.id}:${loc.version}`} quote={quote} localization={{id:loc.id,version:loc.version}} onGenerated={()=>{}}/>}</section>}
 </div>;
}
export function TranslationSettings(){
 const {user}=useSession();
 const [backup,setBackup]=useState<{configured:boolean}|null>(null),[key,setKey]=useState(''),[version,setVersion]=useState(''),[saving,setSaving]=useState(false);
 useUnsavedChanges(!!key||!!version);
 useEffect(()=>{if(user.role!=='admin')return;let active=true;request('/api/deepseek-config').then(d=>{if(active)setBackup(d);}).catch(()=>{if(active)setMessage('备用翻译设置暂时无法读取，请稍后再试。');});return()=>{active=false;};},[user.role]);
 async function saveBackup(){
  if(saving)return;
  const submittedKey=key,submittedVersion=version;
  const apiKey=submittedKey.trim(),model=submittedVersion.trim();
  setSaving(true);setMessage('');
  try {
   const next=await request('/api/deepseek-config','PUT',{...(apiKey?{apiKey}:{}),...(model?{model}:{})});
   setBackup(next);
   setKey(current=>clearSavedDraft(current,submittedKey));
   setVersion(current=>clearSavedDraft(current,submittedVersion));
   setMessage('备用翻译设置已保存。');
  } catch {
   setMessage('备用翻译设置未能保存，请稍后再试。');
  } finally {
   setSaving(false);
  }
 }

 const [status,setStatus]=useState<{available:boolean;budget:BudgetStatus}|null>(null),[message,setMessage]=useState('');
 useEffect(()=>{let active=true;request('/api/translation-status').then(d=>{if(active)setStatus(d);}).catch(e=>{if(active)setMessage(e.message);});return()=>{active=false;};},[]);
 return <section className="panel settings-translation"><h2>翻译</h2><p>翻译由平台统一提供，无需个人配置。在单据预览里选择客户的语言（越南语、英语、西班牙语、德语、法语），就能生成译文。每天最多翻译 200 次，已翻好的内容再次使用不算次数。</p><p>{status?(status.available?'自动翻译可用': '服务暂不可用，请联系平台管理员'):'正在检查翻译是否可用…'}</p>{status?.budget&&<BudgetHint budget={status.budget} details/>}{user.role==='admin'&&<div><h3>自动备用翻译</h3><p>谷歌翻译暂时无法完成时，自动使用备用翻译。已完成的译文会保留。</p><p>密钥：{backup?(backup.configured?'已设置':'未设置'):'正在读取…'}</p><label>备用翻译密钥<input type="password" autoComplete="new-password" disabled={saving} value={key} onChange={e=>setKey(e.target.value)} placeholder="留空保留现有密钥" /></label><details><summary>备用翻译选项</summary><label>翻译版本<input disabled={saving} value={version} onChange={e=>setVersion(e.target.value)} placeholder="留空沿用当前设置" /></label></details><button className="btn" disabled={saving||!backup||!(key.trim()||version.trim())} onClick={()=>void saveBackup()}>{saving?'正在保存…':'保存备用翻译设置'}</button></div>}{message&&<p role="status">{readableError(message,'暂时无法读取翻译状态，请稍后再试。')}</p>}</section>;
}

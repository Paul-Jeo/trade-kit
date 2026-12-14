import {readableError} from '../shared/ui-errors';
import {useUnsavedChanges} from '../shared/UnsavedChanges';
import {useRef,useState} from 'react';
import type {ContractDefaults, DocumentSettings} from '../domain';
import {emptyContractDefaults} from '../documents';
const contractTexts:[('place'|'latePolicy'|'law'|'forum'),string][]=[['place','签订地点'],['latePolicy','逾期付款、逾期交货的处理方式'],['law','适用法律'],['forum','争议处理机构 / 法院']];
const contractNumbers:[('prepayment'|'inspectionDays'),string][]=[['prepayment','预付款比例 %'],['inspectionDays','验收工作日']];
// Seller details come from company profiles; these are the contract defaults.
export function DocumentSettingsEditor({settings,onSave}:{settings:DocumentSettings;onSave:(settings:DocumentSettings)=>Promise<boolean>}) {
 const [draft,setDraft]=useState(()=>structuredClone(settings));const [busy,setBusy]=useState(false);const [error,setError]=useState('');const [notice,setNotice]=useState('');const baseline=useRef(JSON.stringify(settings));
 const dirty=JSON.stringify(draft)!==baseline.current;useUnsavedChanges(dirty);
 const contract=draft.contract??emptyContractDefaults();
 const editContract=(fn:(c:ContractDefaults)=>void)=>{const next=structuredClone(draft);next.contract??=emptyContractDefaults();fn(next.contract);setDraft(next);setNotice('');};
 async function save(){setError('');setNotice('');setBusy(true);try{if(await onSave(structuredClone(draft))){baseline.current=JSON.stringify(draft);setNotice('合同默认值已保存，之后新建的订单会用到。');}else setError('还没有保存成功，请先处理页面上方的提示。');}catch(e){setError(e instanceof Error?e.message:'保存失败');}finally{setBusy(false);}}
 return <section className="panel document-settings"><div className="section-heading"><h2>合同默认值</h2></div>
  <p>新建订单时自动带入销售合同，可以逐单修改。填了越南文的常用值会直接使用，不再另外翻译。余款比例按 100% 减预付款自动计算。</p>
  <p className="order-note">卖方、收款账号和当地联系方在“公司资料”里填写，新建订单时自动带入，也可以在每张订单里修改。</p>
  {contractTexts.map(([k,label])=><div className="form-grid two" key={k}><label className="form-field"><span>{label}</span><input aria-label={`默认${label}`} value={contract[k].zh} onChange={e=>editContract(c=>{c[k].zh=e.target.value;})}/></label><label className="form-field"><span>{label}（越南文）</span><input aria-label={`默认${label}越南文`} value={contract[k].vi} onChange={e=>editContract(c=>{c[k].vi=e.target.value;})}/></label></div>)}
  <div className="form-grid two">{contractNumbers.map(([k,label])=><label className="form-field" key={k}><span>{label}</span><input aria-label={`默认${label}`} inputMode="decimal" value={contract[k]} onChange={e=>editContract(c=>{c[k]=e.target.value;})}/></label>)}</div>
  {error&&<div className="validation" role="alert">{readableError(error,'还没有保存成功，请重试。')}</div>}{notice&&<p role="status">{notice}</p>}
  <div className="settings-save"><span>{dirty?'有未保存的修改':''}</span><button className="btn primary" disabled={busy||!dirty} onClick={()=>void save()}>{busy?'正在保存…':'保存合同默认值'}</button></div>
 </section>;
}

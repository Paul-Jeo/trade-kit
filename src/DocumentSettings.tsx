import {readableError} from './ui-errors';
import {useUnsavedChanges} from './UnsavedChanges';
import {useRef,useState} from 'react';
import type {BankInfo, ContractDefaults, DocumentSettings, SellerKey, SellerProfile} from './domain';
import {emptyContractDefaults, sellerNames} from './documents';
const contractTexts:[('place'|'latePolicy'|'law'|'forum'),string][]=[['place','签订地点'],['latePolicy','逾期付款、逾期交货的处理方式'],['law','适用法律'],['forum','争议处理机构 / 法院']];
const contractNumbers:[('prepayment'|'balance'|'inspectionDays'),string][]=[['prepayment','预付款比例 %'],['balance','余款比例 %'],['inspectionDays','验收工作日']];
const profileLabels:Record<Exclude<keyof SellerProfile,'bank'>,string>={name:'公司名称',address:'公司地址',contact:'联系人',phone:'联系电话',email:'电子邮箱',registration:'统一社会信用代码 / 企业注册号'};
const bankLabels:Record<keyof BankInfo,string>={beneficiary:'收款人户名',account:'银行账号',bank:'开户银行',swift:'SWIFT',bankAddress:'银行地址'};
export function DocumentSettingsEditor({settings,onSave}:{settings:DocumentSettings;onSave:(settings:DocumentSettings)=>Promise<boolean>}) {
 const [draft,setDraft]=useState(()=>structuredClone(settings));const [busy,setBusy]=useState(false);const [error,setError]=useState('');const [notice,setNotice]=useState('');const baseline=useRef(JSON.stringify(settings));
 const dirty=JSON.stringify(draft)!==baseline.current;useUnsavedChanges(dirty);
 const edit=(fn:(d:DocumentSettings)=>void)=>{const next=structuredClone(draft);fn(next);setDraft(next);setNotice('');};
 const contract=draft.contract??emptyContractDefaults();
 const editContract=(fn:(c:ContractDefaults)=>void)=>edit(d=>{d.contract??=emptyContractDefaults();fn(d.contract);});
 async function save(){setError('');setNotice('');setBusy(true);try{if(await onSave(structuredClone(draft))){baseline.current=JSON.stringify(draft);setNotice('单证资料已保存。新建单证使用新资料，已有单证不变。');}else setError('单证资料尚未保存，请先完成上方的保存或恢复。');}catch(e){setError(e instanceof Error?e.message:'单证资料保存失败');}finally{setBusy(false);}}
 return <section className="panel document-settings"><div className="section-heading"><h2>单证资料</h2></div>
  <p>形式发票等单证的卖方统一使用这里选择的公司。</p>
  <div className="seller-choice" role="radiogroup" aria-label="单证卖方">{(['dongming','huawang'] as SellerKey[]).map(key=><label key={key}><input type="radio" name="document-seller" checked={draft.seller===key} onChange={()=>edit(d=>{d.seller=key;})}/>{sellerNames[key]}{draft.profiles[key].name&&`（${draft.profiles[key].name}）`}</label>)}</div>
  {(['dongming','huawang'] as SellerKey[]).map(key=><div key={key}><h3>{sellerNames[key]}</h3>
   <div className="form-grid two">{(Object.keys(profileLabels) as (keyof typeof profileLabels)[]).map(k=><label className="form-field" key={k}><span>{profileLabels[k]}</span><input aria-label={`${sellerNames[key]}${profileLabels[k]}`} value={draft.profiles[key][k]} onChange={e=>edit(d=>{d.profiles[key][k]=e.target.value;})}/></label>)}</div>
   <div className="form-grid two">{(Object.keys(bankLabels) as (keyof BankInfo)[]).map(k=><label className="form-field" key={k}><span>{bankLabels[k]}</span><input aria-label={`${sellerNames[key]}${bankLabels[k]}`} value={draft.profiles[key].bank[k]} onChange={e=>edit(d=>{d.profiles[key].bank[k]=e.target.value;})}/></label>)}</div>
  </div>)}
  <h3>销售合同默认值</h3>
  <p>新建合同时自动带入，每份合同可以修改。填写越南文的常用值在合同中直接使用该译文，不再调用翻译。</p>
  {contractTexts.map(([k,label])=><div className="form-grid two" key={k}><label className="form-field"><span>{label}</span><input aria-label={`默认${label}`} value={contract[k].zh} onChange={e=>editContract(c=>{c[k].zh=e.target.value;})}/></label><label className="form-field"><span>{label}（越南文）</span><input aria-label={`默认${label}越南文`} value={contract[k].vi} onChange={e=>editContract(c=>{c[k].vi=e.target.value;})}/></label></div>)}
  <div className="form-grid two">{contractNumbers.map(([k,label])=><label className="form-field" key={k}><span>{label}</span><input aria-label={`默认${label}`} inputMode="decimal" value={contract[k]} onChange={e=>editContract(c=>{c[k]=e.target.value;})}/></label>)}</div>
  {error&&<div className="validation" role="alert">{readableError(error,'单证资料尚未保存，请重试。')}</div>}{notice&&<p role="status">{notice}</p>}
  <div className="settings-save"><span>{dirty?'有未保存的修改':''}</span><button className="btn primary" disabled={busy||!dirty} onClick={()=>void save()}>{busy?'正在保存…':'保存单证资料'}</button></div>
 </section>;
}

import {useState} from 'react';
import {uid, validOptions, type Extra, type FieldType, type FieldOption} from '../domain';
import {Modal, Input, Select, Btn, preventImeSubmit} from '../shared/ui';
import {OptionEditor} from './OptionEditor';
const fieldNames = {text: '文字', number: '数字', date: '日期', select: '下拉', image: '图片'};

export function AddFieldModal({ onAdd, onClose }: { onAdd: (f: Extra) => void; onClose: () => void }) {
  const [label,setLabel]=useState(''),[type,setType]=useState<FieldType>('text');const [options,setOptions]=useState<FieldOption[]>([]);
  return <Modal title="添加字段" subtitle="添加后，所有产品都可以填写这一项。" onClose={onClose}><form onKeyDown={preventImeSubmit} onSubmit={e=>{e.preventDefault();if(label.trim()&&(type!=='select'||validOptions(options)))onAdd({id:uid(),label:label.trim(),type,value:'',...(type==='select'?{options:structuredClone(options)}:{})});}}>
    <Input label="字段名称" value={label} onChange={setLabel} required/>
    <Select label="字段类型" value={type} onChange={v=>{setType(v as FieldType);setOptions([]);}}>{Object.entries(fieldNames).map(([value,label])=><option key={value} value={value}>{label==='下拉'?'下拉选项':label}</option>)}</Select>
    {type==='select'&&<OptionEditor options={options} onChange={setOptions} selected=""/>}
    {type==='number'&&<p className="region-help">数字只展示，不参与金额计算。</p>}
    <div className="modal-actions"><Btn onClick={onClose}>取消</Btn><Btn primary type="submit" disabled={!label.trim()||(type==='select'&&!validOptions(options))}>添加</Btn></div>
  </form></Modal>;
}

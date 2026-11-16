import {useRef, useState} from 'react';
import {Plus} from '@phosphor-icons/react';
import {activeCompanies, companiesOf, companyProblems, languageNames, layoutLanguages, newCompany, saveCompany} from './companies';
import type {BankInfo, CompanyProfile} from './domain';
import {useUnsavedChanges} from './UnsavedChanges';
import {useStore} from './store-context';
import {ImagePicker} from './ImagePicker';
import {Badge, Btn, Input, Select} from './ui';
import {colors} from './TemplateSettings';

type TextKey = 'name' | 'address' | 'nameEn' | 'addressEn' | 'nameVi' | 'addressVi' | 'contact' | 'phone' | 'zalo' | 'email' | 'registration' | 'partner' | 'partnerAddress';
const names: [TextKey, string, boolean?][] = [['name', '中文名称', true], ['address', '中文地址'], ['nameEn', '英文名称'], ['addressEn', '英文地址'], ['nameVi', '越南文名称'], ['addressVi', '越南文地址']];
const contacts: [TextKey, string][] = [['contact', '联系人'], ['phone', '电话'], ['zalo', 'Zalo'], ['email', '电子邮箱'], ['registration', '统一社会信用代码 / 注册号']];
const bankLabels: [keyof BankInfo, string][] = [['beneficiary', '收款人户名'], ['account', '银行账号'], ['bank', '开户银行'], ['swift', 'SWIFT'], ['bankAddress', '银行地址']];
export const editNotice = '修改后只影响以后新建的订单，已有订单不变。';

// One company's details. Saving returns false when the workspace could not be saved.
export function CompanyEditor({initial, onSave, onCancel, title}: {initial: CompanyProfile; onSave: (p: CompanyProfile) => Promise<boolean>; onCancel: () => void; title: string}) {
  const {data} = useStore();
  const [draft, setDraft] = useState(() => structuredClone(initial));
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const baseline = useRef(JSON.stringify(initial));
  const dirty = JSON.stringify(draft) !== baseline.current; useUnsavedChanges(dirty);
  const edit = (fn: (p: CompanyProfile) => void) => { const next = structuredClone(draft); fn(next); setDraft(next); setError(''); };
  const others = companiesOf(data).filter(c => c.id !== draft.id);
  async function save() {
    const problems = companyProblems(draft, others);
    if (problems.length) { setError(problems.join('；')); return; }
    setBusy(true);
    try { if (await onSave(structuredClone(draft))) baseline.current = JSON.stringify(draft); else setError('还没有保存成功，请先处理页面上方的提示。'); }
    finally { setBusy(false); }
  }
  const text = ([key, label, required]: [TextKey, string, boolean?]) => <Input key={key} label={label} required={required} value={draft[key]} onChange={v => edit(p => { p[key] = v; })}/>;
  return <section className="panel company-editor"><h2>{title}</h2><p className="order-note">{editNotice}</p>
    <h3>名称和地址</h3><p className="order-note">英语、西班牙语、德语、法语的单据用英文名称和地址；越南语单据用越南文，没填就用英文。</p>
    <div className="form-grid two">{names.map(text)}</div>
    <h3>联系方式</h3><div className="form-grid two">{contacts.map(text)}</div>
    <h3>收款账号</h3><p className="order-note">印在形式发票和商业发票上。</p>
    <div className="form-grid two">{bankLabels.map(([key, label]) => <Input key={key} label={label} value={draft.bank[key]} onChange={v => edit(p => { p.bank[key] = v; })}/>)}</div>
    <h3>当地联系方</h3><p className="order-note">只印在报价单抬头，没填就不印。</p>
    <div className="form-grid two">{text(['partner', '公司名称'])}{text(['partnerAddress', '地址'])}</div>
    <h3>默认条款</h3><p className="order-note">新建订单时带入，可以逐单修改。</p>
    <label className="form-field"><span>报价单条款（每行一条）</span><textarea rows={4} value={draft.defaults.quotationTerms.join('\n')} onChange={e => edit(p => { p.defaults.quotationTerms = e.target.value.split('\n'); })}/></label>
    <div className="form-grid two"><Input label="贸易术语" value={draft.defaults.incoterm} onChange={v => edit(p => { p.defaults.incoterm = v; })}/><Input label="付款方式" value={draft.defaults.payment} onChange={v => edit(p => { p.defaults.payment = v; })}/><Input label="交货期" value={draft.defaults.leadTime} onChange={v => edit(p => { p.defaults.leadTime = v; })}/></div>
    <h3>单据样子</h3>
    <div className="form-grid two">
      <Select label="默认版式" value={draft.layout} onChange={v => edit(p => { p.layout = v as CompanyProfile['layout']; if (!layoutLanguages(p.layout).includes(p.language)) p.language = 'zh'; })}><option value="formal">正式</option><option value="dongming">东明经典</option></Select>
      <Select label="默认语言" value={draft.language} onChange={v => edit(p => { p.language = v as CompanyProfile['language']; })}>{layoutLanguages(draft.layout).map(l => <option key={l} value={l}>{languageNames[l]}</option>)}</Select>
    </div>
    {draft.layout === 'dongming' && <p className="order-note">这种版式只有中文和越南文，换成正式版式可以出其他语言。</p>}
    <div className="order-colors"><span>默认颜色</span><div role="group" aria-label="默认颜色">{colors.map(([color, name]) => <button key={color} type="button" title={name} aria-label={name} aria-pressed={draft.accent.toUpperCase() === color} style={{backgroundColor: color}} onClick={() => edit(p => { p.accent = color; })}/>)}</div></div>
    <div className="form-field"><span>公司标志（印在正式版式的抬头）</span><ImagePicker label="公司标志" value={draft.logo} onChange={v => edit(p => { p.logo = v; })}/></div>
    {error && <div className="validation" role="alert">{error}</div>}
    <div className="settings-save"><span>{dirty ? '有未保存的修改' : ''}</span><div className="row-actions"><Btn onClick={onCancel}>{dirty ? '放弃修改' : '返回'}</Btn><Btn primary disabled={busy || !dirty} onClick={() => void save()}>{busy ? '正在保存…' : '保存公司资料'}</Btn></div></div>
  </section>;
}

// Settings · company profiles: create, edit, disable and restore. There is no delete.
export function CompanySettings({currentId}: {currentId: string}) {
  const {data, setData, flush, notify} = useStore();
  const [editing, setEditing] = useState<CompanyProfile | null>(null);
  const companies = companiesOf(data);
  async function save(p: CompanyProfile, message: string) {
    setData(d => saveCompany(d, p));
    const ok = await flush(); if (ok) notify(message); return ok;
  }
  if (editing) return <CompanyEditor key={editing.id} title={companies.some(c => c.id === editing.id) ? `修改公司资料 · ${editing.name}` : '新建公司资料'} initial={editing}
    onCancel={() => setEditing(null)} onSave={async p => { const ok = await save(p, '公司资料已保存。'); if (ok) setEditing(null); return ok; }}/>;
  return <section className="panel company-settings"><div className="section-heading"><h2>公司资料</h2><Btn primary onClick={() => setEditing(newCompany())}><Plus size={16}/>新建公司资料</Btn></div>
    <p>每家公司各存一份抬头、联系方式、收款账号和默认条款。新建订单时自动带入当前公司的资料。{editNotice}</p>
    <ul className="company-list">{companies.map(c => <li key={c.id} className={c.disabled ? 'disabled' : ''}>
      <div><strong>{c.name || '未填写名称'}</strong>{c.id === currentId && <Badge>正在使用</Badge>}{c.disabled && <Badge>已停用</Badge>}<small>{c.nameEn || '还没有填英文名称'}</small></div>
      <div className="row-actions"><Btn onClick={() => setEditing(structuredClone(c))}>修改</Btn>
        {c.disabled ? <Btn quiet onClick={() => void save({...c, disabled: false}, `已恢复 ${c.name}。`)}>恢复</Btn> : <Btn quiet onClick={() => void save({...c, disabled: true}, `已停用 ${c.name}，它的订单仍然保留。`)}>停用</Btn>}</div>
    </li>)}</ul>
    <p className="order-note">停用的公司不出现在“选择公司”里，它的订单仍然保留，随时可以恢复。</p>
  </section>;
}

// Shown before anything else when this browser has no company in use.
export function CompanyPicker({notice, onChoose, onCancel}: {notice: string; onChoose: (id: string) => void; onCancel?: () => void}) {
  const {data, setData, flush} = useStore();
  const [creating, setCreating] = useState<CompanyProfile | null>(null);
  if (creating) return <main className="main-shell company-picker-page"><div className="page"><CompanyEditor title="新建公司资料" initial={creating} onCancel={() => setCreating(null)}
    onSave={async p => { setData(d => saveCompany(d, p)); const ok = await flush(); if (ok) onChoose(p.id); return ok; }}/></div></main>;
  const list = activeCompanies(data);
  return <main className="account-screen"><section className="account-card company-picker"><div className="account-brand">Trade Kit <span>外贸业务工作台</span></div>
    <h1>选择公司</h1><p>选好以后，只显示这家公司的订单。下次打开会直接进入。</p>
    {notice && <p className="validation" role="status">{notice}</p>}
    <ul className="company-choices">{list.map(c => <li key={c.id}><button type="button" className="btn full-width" onClick={() => onChoose(c.id)}><strong>{c.name || '未填写名称'}</strong>{c.nameEn && <small>{c.nameEn}</small>}</button></li>)}</ul>
    {!list.length && <p>还没有可用的公司，请先新建一份公司资料。</p>}
    <button type="button" className="btn primary full-width" onClick={() => setCreating(newCompany())}><Plus size={16}/>新建公司资料</button>
    {onCancel && <button type="button" className="btn quiet full-width" onClick={onCancel}>返回</button>}
  </section></main>;
}

import {useRef, useState} from 'react';
import {LinearBuildingIcon, LinearChevronLeftIcon, LinearPlusIcon} from '../shared/LinearIcons';
import {activeCompanies, companiesOf, companyProblems, newCompany, saveCompany} from '../companies';
import {uid, type BankInfo, type CompanyProfile} from '../domain';
import {emptyBank} from '../documents';
import {useUnsavedChanges} from '../shared/UnsavedChanges';
import {useStore} from '../shared/store-context';
import {BrandMark} from '../shared/BrandMark';
import {useSession} from '../shared/Accounts';
import {SettingsBand, SettingsHeader} from '../shared/SettingsFrame';
import {Badge, Btn, Input} from '../shared/ui';
import {SealPicker} from '../shared/SealPicker';
import {phase6} from '../features';

type TextKey = 'name' | 'address' | 'nameEn' | 'addressEn' | 'nameVi' | 'addressVi' | 'contact' | 'phone' | 'zalo' | 'whatsapp' | 'email' | 'registration' | 'partner' | 'partnerAddress';
const names: [TextKey, string, boolean?][] = [['name', '中文名称', true], ['address', '中文地址'], ['nameEn', '英文名称'], ['addressEn', '英文地址'], ['nameVi', '越南文名称'], ['addressVi', '越南文地址']];
const contacts: [TextKey, string][] = [['contact', '联系人'], ['phone', '电话'], ['zalo', 'Zalo'], ['whatsapp', 'WhatsApp'], ['email', '电子邮箱'], ['registration', '统一社会信用代码 / 注册号']];
const bankPairs: [keyof BankInfo, string][] = [['beneficiary', '收款人户名'], ['account', '银行账号'], ['bank', '开户银行'], ['swift', 'SWIFT']];
export const editNotice = '修改后只影响以后新建的订单，已有订单不变。';

// One company's details. Saving returns false when the workspace could not be saved.
export function CompanyEditor({initial, onSave, onCancel, title}: {initial: CompanyProfile; onSave: (p: CompanyProfile) => Promise<boolean>; onCancel: () => void; title: string}) {
  const {data} = useStore();
  const [draft, setDraft] = useState(() => structuredClone(initial));
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const errorRef = useRef<HTMLDivElement>(null);
  const baseline = useRef(JSON.stringify(initial));
  const dirty = JSON.stringify(draft) !== baseline.current; useUnsavedChanges(dirty);
  const edit = (fn: (p: CompanyProfile) => void) => { const next = structuredClone(draft); fn(next); setDraft(next); setError(''); };
  const others = companiesOf(data).filter(c => c.id !== draft.id);
  const showError = (message: string) => {
    setError(message);
    requestAnimationFrame(() => {
      errorRef.current?.scrollIntoView({block: 'nearest'});
      errorRef.current?.focus({preventScroll: true});
    });
  };
  async function save() {
    const problems = companyProblems(draft, others);
    if (draft.banks?.some(b => !b.name.trim())) problems.push('请填写每个收款账号的名称');
    if (problems.length) { showError(problems.join('；')); return; }
    setBusy(true);
    try { if (await onSave(structuredClone(draft))) baseline.current = JSON.stringify(draft); else showError('还没有保存成功，请先处理页面上方的提示。'); }
    finally { setBusy(false); }
  }
  const text = ([key, label, required]: [TextKey, string, boolean?]) => <Input key={key} label={label} required={required} value={draft[key] ?? ''} onChange={v => edit(p => {
    if (key === 'whatsapp') { if (v) p.whatsapp = v; else delete p.whatsapp; }
    else p[key] = v;
  })}/>;

  return (
    <section className="panel company-editor">
      <SettingsHeader
        title={title}
        help={editNotice}
        actions={
          <>
            <Btn quiet onClick={onCancel}><LinearChevronLeftIcon size={14}/>{dirty ? '放弃修改' : '返回列表'}</Btn>
            <Btn primary disabled={busy || !dirty} onClick={() => void save()}>{busy ? '正在保存…' : '保存公司资料'}</Btn>
          </>
        }
      />

      {error && <div ref={errorRef} className="validation" role="alert" tabIndex={-1}>{error}</div>}

      <SettingsBand
        title="名称与地址"
        help="英语、西班牙语、德语、法语的单据用英文名称和地址；越南语单据用越南文，没填就用英文。"
      >
        <div className="form-grid two">{names.map(text)}</div>
      </SettingsBand>

      <SettingsBand title="联系方式">
        <div className="form-grid two">{contacts.map(text)}</div>
      </SettingsBand>

      <SettingsBand
        title="收款账号"
        help="在模板里选账号。停用后，新订单可以改用其他账号。"
        action={
          <Btn onClick={() => edit(p => {
            (p.banks ??= []).push({...emptyBank(), id: uid(), name: '', disabled: false});
          })}><LinearPlusIcon size={14}/>添加收款账号</Btn>
        }
      >
        {draft.banks?.length ? draft.banks.map((bank, index) => (
          <div className="st-subitem" key={bank.id}>
            <div className="st-subitem-head">
              <h4>
                <span className="st-subitem-title">{bank.name || '新收款账号'}</span>
                {bank.disabled && <Badge>已停用</Badge>}
              </h4>
              <Btn quiet onClick={() => edit(p => { p.banks![index].disabled = !bank.disabled; })}>
                {bank.disabled ? '恢复' : '停用'}
              </Btn>
            </div>
            <div className="form-grid two">
              <Input className="span-2" label="账号名称" required value={bank.name} onChange={v => edit(p => { p.banks![index].name = v; })}/>
              {bankPairs.map(([key, label]) => (
                <Input key={key} label={label} value={bank[key] ?? ''} onChange={v => edit(p => { p.banks![index][key] = v; })}/>
              ))}
              <Input className="span-2" label="银行地址" value={bank.bankAddress} onChange={v => edit(p => { p.banks![index].bankAddress = v; })}/>
              <Input className="span-2" label="收款人地址（选填）" value={bank.beneficiaryAddress ?? ''} onChange={v => edit(p => {
                if (v) p.banks![index].beneficiaryAddress = v; else delete p.banks![index].beneficiaryAddress;
              })}/>
            </div>
          </div>
        )) : <p className="st-empty-note">暂未添加收款账号。</p>}
      </SettingsBand>

      <SettingsBand title="当地联系方" help="只印在报价单抬头，没填就不印。">
        <div className="form-grid two">{text(['partner', '公司名称'])}{text(['partnerAddress', '地址'])}</div>
      </SettingsBand>

      {phase6.enabled && (
        <SettingsBand
          title="公司印章"
          help="盖在形式发票、商业发票、装箱单和销售合同的卖方落款处，报价单不盖。换章后，已有订单重新下载就用新章。"
        >
          <div className="seal-field">
            <SealPicker value={draft.seal ?? ''} onChange={v => edit(p => { p.seal = v; })}/>
            <p className="seal-cautions">仅印章图片，非法律电子签名。</p>
          </div>
        </SettingsBand>
      )}

      <div className="st-form-actions">
        <span className="st-dirty-text">{dirty ? '有未保存的修改' : ''}</span>
        <div className="row-actions">
          <Btn onClick={onCancel}>{dirty ? '放弃修改' : '返回'}</Btn>
          <Btn primary disabled={busy || !dirty} onClick={() => void save()}>{busy ? '正在保存…' : '保存公司资料'}</Btn>
        </div>
      </div>
    </section>
  );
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
  if (editing) {
    return (
      <CompanyEditor
        key={editing.id}
        title={companies.some(c => c.id === editing.id) ? `修改公司资料 · ${editing.name}` : '新建公司资料'}
        initial={editing}
        onCancel={() => setEditing(null)}
        onSave={async p => { const ok = await save(p, '公司资料已保存。'); if (ok) setEditing(null); return ok; }}
      />
    );
  }
  return (
    <section className="panel company-settings">
      <SettingsHeader
        title="公司资料"
        help="每家公司独立维护抬头、联系方式与收款账号；修改资料仅影响新订单（换章后重下已有单据生效），停用后仍保留历史订单并可随时恢复。"
        actions={<Btn primary onClick={() => setEditing(newCompany())}><LinearPlusIcon size={14}/>新建公司资料</Btn>}
      />
      <ul className="st-list">
        {companies.map(c => (
          <li key={c.id} className={`st-list-row${c.disabled ? ' is-disabled' : ''}`}>
            <div className="st-list-main">
              <span className={`st-row-icon${c.id === currentId ? ' is-active' : ''}`} aria-hidden="true">
                <LinearBuildingIcon size={15}/>
              </span>
              <div className="st-row-info">
                <div className="st-row-title">
                  <strong>{c.name || '未填写名称'}</strong>
                  {c.id === currentId && <Badge color="blue">正在使用</Badge>}
                  {c.disabled && <Badge>已停用</Badge>}
                </div>
                {c.nameEn && <span className="st-row-sub">{c.nameEn}</span>}
              </div>
            </div>
            <div className="row-actions">
              <Btn onClick={() => setEditing(structuredClone(c))}>修改</Btn>
              {c.disabled
                ? <Btn quiet onClick={() => void save({...c, disabled: false}, `已恢复 ${c.name}。`)}>恢复</Btn>
                : <Btn quiet onClick={() => void save({...c, disabled: true}, `已停用 ${c.name}，它的订单仍然保留。`)}>停用</Btn>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Shown before anything else when this browser has no company in use.
export function CompanyPicker({notice, onChoose, onCancel, onSignOut}: {
  notice: string; onChoose: (id: string) => void; onCancel?: () => void; onSignOut?: () => void;
}) {
  const canCreate = useSession().user.role === 'admin';
  const {data, setData, flush} = useStore();
  const [creating, setCreating] = useState<CompanyProfile | null>(() => canCreate && !companiesOf(data).length && !onCancel ? newCompany() : null);
  if (creating) return <main className="main-shell company-picker-page"><div className="page"><CompanyEditor title="新建公司资料" initial={creating} onCancel={() => setCreating(null)}
    onSave={async p => { setData(d => saveCompany(d, p)); const ok = await flush(); if (ok) onChoose(p.id); return ok; }}/></div></main>;
  const list = activeCompanies(data);
  return <main className="account-screen"><section className="account-card company-picker"><div className="account-brand"><BrandMark size={28}/><span>Vela</span></div>
    <h1>选择公司</h1>
    {notice && <p className="validation" role="status">{notice}</p>}
    <ul className="company-choices">{list.map(c => <li key={c.id}><button type="button" className="btn full-width" onClick={() => onChoose(c.id)}><strong>{c.name || '未填写名称'}</strong>{c.nameEn && <small>{c.nameEn}</small>}</button></li>)}</ul>
    {canCreate ? <>
      {!list.length && <p>还没有可用的公司，请先新建一份公司资料。</p>}
      <Btn primary className="full-width" onClick={() => setCreating(newCompany())}><LinearPlusIcon size={14}/>新建公司资料</Btn>
    </> : !list.length && <>
      <p>暂无可选公司。请联系管理员添加公司后刷新。</p>
      <Btn primary className="full-width" onClick={() => window.location.reload()}>刷新公司列表</Btn>
    </>}
    {onSignOut && <Btn quiet className="full-width" onClick={onSignOut}>退出登录</Btn>}
    {onCancel && <button type="button" className="btn quiet full-width" onClick={onCancel}>返回</button>}
  </section></main>;
}

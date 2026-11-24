import {useMemo, useState} from 'react';
import {Link} from 'react-router-dom';
import {MagnifyingGlass, Plus, Receipt} from '@phosphor-icons/react';
import {currencyNames, type Customer, type Language} from './domain';
import {create, disable, findSameName, ordersOf, restore, update} from './customers';
import {languageNames} from './companies';
import {useStore} from './store-context';
import {Badge, Btn, Empty, Modal} from './ui';

type Draft = Omit<Customer, 'id' | 'version' | 'updated' | 'disabled'>;
const emptyDraft = (): Draft => ({name: '', address: '', contact: '', phone: '', registration: '', email: '', note: ''});
const toDraft = ({id: _i, version: _v, updated: _u, disabled: _d, ...rest}: Customer): Draft => ({...rest});
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const languages = Object.keys(languageNames) as Language[];

export function CustomerLibraryPage() {
  const {data, setData, notify} = useStore();
  const customers = data.customers ?? [];
  const [query, setQuery] = useState(''), [showDisabled, setShowDisabled] = useState(false);
  const [selected, setSelected] = useState<string | 'new' | null>(customers.find(c => !c.disabled)?.id ?? null);
  const [draft, setDraft] = useState<Draft | null>(() => { const first = customers.find(c => !c.disabled); return first ? toDraft(first) : null; });
  const [leaving, setLeaving] = useState<string | 'new' | null>(null);
  const [duplicate, setDuplicate] = useState<Customer | null>(null);
  const current = selected && selected !== 'new' ? customers.find(c => c.id === selected) : undefined;
  const dirty = !!draft && (selected === 'new' ? !same(draft, emptyDraft()) : !!current && !same(draft, toDraft(current)));
  const counts = useMemo(() => new Map(customers.map(c => [c.id, ordersOf(data, c.id).length])), [customers, data]);
  const list = useMemo(() => {
    const words = query.trim().toLowerCase();
    return customers.filter(c => (showDisabled || !c.disabled) && (!words || [c.name, c.contact, c.phone, c.email].join(' ').toLowerCase().includes(words)));
  }, [customers, query, showDisabled]);

  const open = (id: string | 'new') => {
    if (dirty && id !== selected) { setLeaving(id); return; }
    setSelected(id); setLeaving(null);
    setDraft(id === 'new' ? emptyDraft() : toDraft(customers.find(c => c.id === id)!));
  };
  const write = (fn: (items: Customer[]) => Customer[]) => setData(d => ({...d, customers: fn(d.customers ?? [])}));
  const clean = (d: Draft): Draft => {
    const next: Draft = {...d, name: d.name.trim()};
    if (!next.language) delete next.language;
    if (!next.currency) delete next.currency;
    return next;
  };
  const saveNew = (value: Draft) => {
    const made = create(value);
    write(items => [made, ...items]); setSelected(made.id); setDraft(toDraft(made));
    notify('客户已保存，新建订单时可以直接选');
  };
  const save = () => {
    if (!draft) return;
    if (!draft.name.trim()) { notify('请先填写客户名称'); return; }
    const value = clean(draft);
    const twin = findSameName(customers.filter(c => c.id !== current?.id), value.name);
    if (twin) { setDuplicate(twin); return; }
    if (selected === 'new') saveNew(value);
    else if (current) { const saved = update(current, value); write(items => items.map(c => c.id === saved.id ? saved : c)); setDraft(toDraft(saved)); notify('客户资料已保存；已有订单不受影响'); }
  };

  return <div className="page library-page customer-page">
    <div className="page-heading library-heading">
      <div><h1>客户</h1><p>买方的名称、地址、联系人存一次，新建订单时在“买方信息”里直接选。所有公司共用；改这里不影响已经出过的订单。</p></div>
      <Btn primary onClick={() => open('new')}><Plus size={16}/>新建客户</Btn>
    </div>
    <div className="library-layout">
      <aside className="library-list" aria-label="客户列表">
        <label className="library-search"><MagnifyingGlass size={16} aria-hidden/><input type="search" placeholder="搜名称、联系人、电话" value={query} onChange={e => setQuery(e.target.value)} aria-label="搜索客户"/></label>
        <label className="check-field library-toggle"><input type="checkbox" checked={showDisabled} onChange={e => setShowDisabled(e.target.checked)}/>显示已停用</label>
        {!list.length ? <p className="library-empty">{customers.length ? '没有符合的客户' : '还没有客户。点右上角“新建客户”，或在订单里填好买方后点“存为客户”。'}</p> :
          <ul>{list.map(c => <li key={c.id}><button type="button" aria-current={selected === c.id ? 'true' : undefined} className={c.disabled ? 'is-disabled' : ''} onClick={() => open(c.id)}>
            <span className="library-item-text"><strong>{c.name || '未命名客户'}</strong><small>{[c.contact, c.phone, counts.get(c.id) ? `${counts.get(c.id)} 张订单` : ''].filter(Boolean).join(' · ') || '—'}</small></span>
            {c.disabled && <Badge>已停用</Badge>}
          </button></li>)}</ul>}
      </aside>
      <section className="library-editor">
        {!draft ? <Empty title="选一个客户，或新建一个"/> : <CustomerEditor key={selected ?? ''} draft={draft} setDraft={setDraft} isNew={selected === 'new'} customer={current} dirty={dirty}
          onSave={save} onRevert={() => setDraft(current ? toDraft(current) : emptyDraft())}
          onToggle={current ? () => { const next = current.disabled ? restore(current) : disable(current); write(items => items.map(c => c.id === next.id ? next : c)); notify(current.disabled ? '已恢复，新建订单时可以选' : '已停用：新订单里选不到，已有订单照常出单'); } : undefined}/>}
      </section>
    </div>
    {leaving && <Modal title="这个客户还没保存" subtitle="离开会丢掉刚才的修改。" onClose={() => setLeaving(null)}>
      <div className="modal-actions"><Btn onClick={() => setLeaving(null)}>继续编辑</Btn><Btn danger onClick={() => { const id = leaving; setLeaving(null); setSelected(id); setDraft(id === 'new' ? emptyDraft() : toDraft(customers.find(c => c.id === id)!)); }}>不保存，离开</Btn></div>
    </Modal>}
    {duplicate && draft && <Modal title="已有同名客户" subtitle={`客户资料里已经有“${duplicate.name}”${duplicate.disabled ? '（已停用）' : ''}。同一个客户存两份，以后选的时候容易选错。`} onClose={() => setDuplicate(null)}>
      <div className="modal-actions">
        <Btn onClick={() => { const id = duplicate.id; setDuplicate(null); if (selected === 'new') { setSelected(id); setDraft(toDraft(duplicate)); } }}>{selected === 'new' ? '打开已有的' : '返回修改'}</Btn>
        <Btn primary onClick={() => { const value = clean(draft); setDuplicate(null);
          if (selected === 'new') saveNew(value);
          else if (current) { const saved = update(current, value); write(items => items.map(c => c.id === saved.id ? saved : c)); setDraft(toDraft(saved)); notify('客户资料已保存'); } }}>仍然保存</Btn>
      </div>
    </Modal>}
  </div>;
}

function CustomerEditor({draft, setDraft, isNew, customer, dirty, onSave, onRevert, onToggle}: {
  draft: Draft; setDraft: (d: Draft) => void; isNew: boolean; customer?: Customer; dirty: boolean;
  onSave: () => void; onRevert: () => void; onToggle?: () => void;
}) {
  const {data} = useStore();
  const set = (patch: Partial<Draft>) => setDraft({...draft, ...patch});
  const orders = customer ? ordersOf(data, customer.id).sort((a, b) => b.date.localeCompare(a.date)) : [];
  const companyName = (id?: string) => data.companies?.find(c => c.id === id)?.name;
  return <form className="library-form" onSubmit={e => { e.preventDefault(); onSave(); }}>
    <header className="library-form-head">
      <div><h2>{isNew ? '新建客户' : draft.name || '未命名客户'}</h2>{customer && <small>{customer.disabled ? '已停用 · ' : ''}最后保存 {new Date(customer.updated).toLocaleString('zh-CN', {hour12: false})}</small>}</div>
      <div className="row-actions">
        {onToggle && <Btn quiet onClick={onToggle}>{customer?.disabled ? '恢复使用' : '停用'}</Btn>}
        {dirty && !isNew && <Btn onClick={onRevert}>撤销修改</Btn>}
        <Btn primary type="submit" disabled={!dirty}>保存</Btn>
      </div>
    </header>

    <div className="library-basics">
      <label className="form-field wide"><span>客户名称 <b className="required">*</b></span><input value={draft.name} onChange={e => set({name: e.target.value})} placeholder="印在单据“买方”一栏"/></label>
      <label className="form-field wide"><span>地址</span><input value={draft.address} onChange={e => set({address: e.target.value})}/></label>
      <label className="form-field"><span>联系人</span><input value={draft.contact} onChange={e => set({contact: e.target.value})}/></label>
      <label className="form-field"><span>电话</span><input value={draft.phone} onChange={e => set({phone: e.target.value})}/></label>
      <label className="form-field"><span>税号 / 注册号</span><input value={draft.registration} onChange={e => set({registration: e.target.value})}/></label>
      <label className="form-field"><span>邮箱</span><input type="email" value={draft.email} onChange={e => set({email: e.target.value})}/></label>
    </div>

    <section className="library-block" aria-labelledby="customer-defaults">
      <div className="library-block-head"><h3 id="customer-defaults">出单习惯</h3><p>选这个客户时自动带进订单。订单里已经填了价格的，不会改币种。</p></div>
      <div className="library-basics customer-defaults">
        <label className="form-field"><span>常用单据语言</span><select value={draft.language ?? ''} onChange={e => set({language: (e.target.value || undefined) as Language | undefined})}>
          <option value="">跟模板走</option>{languages.map(l => <option key={l} value={l}>{languageNames[l]}</option>)}</select></label>
        <label className="form-field"><span>币种</span><select value={draft.currency ?? ''} onChange={e => set({currency: e.target.value || undefined})}>
          <option value="">不指定</option>{Object.entries(currencyNames).map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
      </div>
    </section>

    <section className="library-block" aria-labelledby="customer-note">
      <div className="library-block-head"><h3 id="customer-note">备注</h3><p>只给自己看，不印在单据上，邮箱也一样。</p></div>
      <textarea className="paste-area" rows={3} value={draft.note} onChange={e => set({note: e.target.value})} aria-label="备注" placeholder="比如：收货港口、付款习惯"/>
    </section>

    {customer && <section className="library-block" aria-labelledby="customer-orders">
      <div className="library-block-head"><h3 id="customer-orders">下过的订单</h3><p>选了这个客户的订单。</p></div>
      {!orders.length ? <p className="library-empty">还没有订单选过这个客户。</p> :
        <ul className="customer-orders">{orders.map(q => <li key={q.id}><Link to={`/orders/${q.id}/buyer`}>
          <Receipt size={18} aria-hidden/><strong>{q.number}</strong><span>{q.date}</span><span className="customer-order-company">{companyName(q.companyId) ?? ''}</span>
        </Link></li>)}</ul>}
    </section>}
  </form>;
}

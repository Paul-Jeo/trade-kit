import {useMemo, useState} from 'react';
import {AddressBook, BookmarkSimple, LinkBreak, MagnifyingGlass, UserPlus, Warning} from '@phosphor-icons/react';
import type {Customer, CustomerFields, Quote} from '../domain';
import {changedFields, create, findSameName, pickIntoOrder, unlink, writeBack, type CustomerField} from '../customers';
import {useCrmSnapshot} from '../shared/crm-store';
import {confirmedTagsByCustomer, customerPickerRow} from '../shared/crm-view-model';
import {useStore} from '../shared/store-context';
import {Badge, Btn, Modal} from '../shared/ui';

const fieldNames: Record<CustomerField, string> = {name: '买方名称', address: '地址', contact: '联系人', phone: '电话', registration: '税号 / 注册号', email: '邮箱'};
const orderFields = (q: Quote): CustomerFields => ({
  name: q.customer, address: q.doc?.buyerAddress ?? '', contact: q.customerContact, phone: q.phone,
  registration: q.doc?.buyerRegistration ?? '',
  ...(q.doc?.buyerEmail !== undefined ? {email: q.doc.buyerEmail} : {}),
});
const shown = (value?: string) => value?.trim() || '（空）';

// The customer link above the buyer fields: pick, save as, write back, change or unlink.
export function OrderCustomerBar({q, edit}: {q: Quote; edit: (fn: (x: Quote) => void) => void}) {
  const {data, setData, notify} = useStore();
  const customers = data.customers ?? [];
  const pick = q.doc?.customerPick;
  const linked = pick ? customers.find(c => c.id === pick.customerId) : undefined;
  const changes = changedFields(q);
  const [picking, setPicking] = useState(false), [twin, setTwin] = useState<Customer | null>(null), [writing, setWriting] = useState(false);

  function choose(customer: Customer) {
    // Apply to the latest stored order, never a copy of the rendered one: revision and other fields stay current.
    const {currencyKept} = pickIntoOrder(q, customer);
    edit(x => {
      const {order} = pickIntoOrder(x, customer);
      Object.assign(x, {customer: order.customer, customerContact: order.customerContact, phone: order.phone, currency: order.currency, doc: order.doc});
    });
    setPicking(false); setTwin(null);
    notify(currencyKept && customer.currency !== q.currency
      ? `已填入“${customer.name}”。这张订单已有价格，币种仍用 ${q.currency}（客户常用 ${customer.currency}）`
      : `已填入“${customer.name}”，在这里改不影响客户资料`);
  }
  function saveNew() {
    const fields = orderFields(q);
    const made = create({...fields, name: fields.name.trim(), email: fields.email?.trim() ?? '', note: '', currency: q.currency,
      ...(q.doc?.language ? {language: q.doc.language} : {})});
    setData(d => ({...d, customers: [made, ...(d.customers ?? [])]}));
    edit(x => { x.doc!.customerPick = {customerId: made.id, version: made.version, fields: {...fields, name: made.name}}; });
    setTwin(null); notify(`已存为客户“${made.name}”，下次新建订单可以直接选`);
  }
  function saveAs() {
    const same = findSameName(customers, q.customer);
    if (same) setTwin(same); else saveNew();
  }

  return <div className="order-customer-bar">
    {pick ? <>
      <span className="order-customer-link"><AddressBook size={16} aria-hidden/>
        {linked ? <>关联客户：<strong>{linked.name}</strong>{linked.disabled && <Badge>已停用</Badge>}</> : <>关联的客户已不在客户资料里</>}
      </span>
      <span className="row-actions">
        {linked && changes.length > 0 && <Btn quiet onClick={() => setWriting(true)}><BookmarkSimple size={15}/>存回客户资料</Btn>}
        <Btn quiet onClick={() => setPicking(true)}>换客户</Btn>
        <Btn quiet onClick={() => { edit(x => { if (x.doc) x.doc = unlink(x).doc; }); notify('已解除关联，买方信息保留在这张订单里'); }}><LinkBreak size={15}/>解除关联</Btn>
      </span>
      {changes.includes('name') && <p className="order-customer-hint"><Warning size={14} aria-hidden/>买方名称和关联客户不同。如果这是另一个客户，请先解除关联，再选客户或存为客户。</p>}
    </> : <>
      <span className="order-customer-link muted"><AddressBook size={16} aria-hidden/>没有关联客户</span>
      <span className="row-actions">
        <Btn onClick={() => setPicking(true)}><AddressBook size={15}/>从客户资料选</Btn>
        {q.customer.trim() && <Btn quiet onClick={saveAs}><UserPlus size={15}/>存为客户</Btn>}
      </span>
    </>}
    {picking && <CustomerPicker q={q} customers={customers.filter(c => !c.disabled)} onClose={() => setPicking(false)} onPick={choose}/>}
    {twin && <Modal title="已有同名客户" subtitle={`客户资料里已经有“${twin.name}”${twin.disabled ? '（已停用）' : ''}。`} onClose={() => setTwin(null)}>
      <p className="table-note">用已有的：这张订单的买方信息会换成客户资料里的内容。仍然新建：再存一份同名客户。</p>
      <div className="modal-actions"><Btn onClick={() => setTwin(null)}>取消</Btn>
        {!twin.disabled && <Btn onClick={() => choose(twin)}>用已有的</Btn>}
        <Btn primary onClick={saveNew}>仍然新建</Btn></div>
    </Modal>}
    {writing && linked && <CustomerWriteBack q={q} customer={linked} onClose={() => setWriting(false)} onSave={(fields, overwrite) => {
      const result = writeBack(linked, q, fields, overwrite);
      if (result.conflicts.length) { notify({text: '客户资料刚被改过，请重新确认', kind: 'error'}); return; }
      setData(d => ({...d, customers: (d.customers ?? []).map(c => c.id === result.customer.id ? result.customer : c)}));
      const pickAfter = result.order.doc!.customerPick;
      edit(x => { if (x.doc) x.doc.customerPick = pickAfter; }); setWriting(false);
      notify('已存回客户资料；以后选这个客户会用新的内容，已有订单不变');
    }}/>}
  </div>;
}

function CustomerPicker({q, customers, onClose, onPick}: {q: Quote; customers: Customer[]; onClose: () => void; onPick: (c: Customer) => void}) {
  const [query, setQuery] = useState(''), [chosen, setChosen] = useState<string | null>(null);
  const {snapshot} = useCrmSnapshot();
  const rows = useMemo(() => {
    const profiles = new Map(snapshot?.profiles.map(p => [p.customerId, p]));
    const tags = snapshot && confirmedTagsByCustomer(snapshot);
    return customers.map(c => ({c, ...customerPickerRow(c, profiles.get(c.id), tags?.get(c.id))}));
  }, [customers, snapshot]);
  const term = query.trim().toLowerCase();
  const list = rows.filter(row => row.search.includes(term));
  const filled = Object.values(orderFields(q)).some(v => v.trim());
  const customer = customers.find(c => c.id === chosen);
  return <Modal title="从客户资料选" subtitle={filled ? '会替换这张订单现在的买方信息；在订单里改不影响客户资料。' : '选中的客户会填进买方信息；在订单里改不影响客户资料。'} onClose={onClose} wide>
    {!customers.length ? <p className="library-empty">客户资料里还没有客户。可以先在这里手填买方，再点“存为客户”。</p> : <>
      <label className="library-search"><MagnifyingGlass size={16} aria-hidden/><input type="search" name="customerSearch" autoComplete="off" placeholder="搜客户名、电话、港口、标签或需求…" value={query} onChange={e => setQuery(e.target.value)} aria-label="搜索客户"/></label>
      <ul className="picker-list">{list.map(({c, identity, summary}) => <li key={c.id}><label className={chosen === c.id ? 'is-chosen' : ''}>
        <input type="radio" name="customer" checked={chosen === c.id} onChange={() => setChosen(c.id)}/>
        <span className="library-item-text"><strong>{c.name}</strong>
          {identity && <small>{identity}</small>}
          {summary && <small>{summary}</small>}
        </span>
      </label></li>)}</ul>
      {!list.length && <p className="library-empty">没有符合的客户</p>}
    </>}
    <div className="modal-actions"><Btn onClick={onClose}>取消</Btn><Btn primary disabled={!customer} onClick={() => customer && onPick(customer)}>填入买方</Btn></div>
  </Modal>;
}

function CustomerWriteBack({q, customer, onClose, onSave}: {q: Quote; customer: Customer; onClose: () => void; onSave: (fields: CustomerField[], overwrite: CustomerField[]) => void}) {
  const pick = q.doc!.customerPick!;
  const current = orderFields(q);
  const changes = changedFields(q).map(field => ({field, conflict: customer.version > pick.version && (customer[field] ?? '') !== (pick.fields[field] ?? '')}));
  const [picked, setPicked] = useState<CustomerField[]>(() => changes.filter(c => !c.conflict).map(c => c.field));
  const toggle = (f: CustomerField) => setPicked(x => x.includes(f) ? x.filter(y => y !== f) : [...x, f]);
  return <Modal title="存回客户资料" subtitle={`把这张订单里改过的买方信息写回“${customer.name}”。没勾的保持客户资料原样。`} onClose={onClose} wide>
    <table className="records writeback-table customer-writeback"><thead><tr><th scope="col"><span className="visually-hidden">选择</span></th><th scope="col">内容</th><th scope="col">订单里</th><th scope="col">客户资料里</th></tr></thead>
      <tbody>{changes.map(c => <tr key={c.field} className={c.conflict ? 'is-conflict' : ''}>
        <td><input type="checkbox" aria-label={`存回${fieldNames[c.field]}`} checked={picked.includes(c.field)} onChange={() => toggle(c.field)}/></td>
        <th scope="row">{fieldNames[c.field]}{c.conflict && <Badge><Warning size={12}/>客户资料也改过</Badge>}</th>
        <td>{shown(current[c.field])}</td><td>{shown(customer[c.field])}</td>
      </tr>)}</tbody></table>
    {changes.some(c => c.conflict) && <p className="table-note"><Warning size={14}/> 标了“客户资料也改过”的，是你选这个客户之后别人在客户资料里改过的。默认不勾，保留客户资料里的；确认要用订单里的才勾上。</p>}
    <div className="modal-actions"><Btn onClick={onClose}>取消</Btn><Btn primary disabled={!picked.length} onClick={() => onSave(picked, picked.filter(f => changes.find(c => c.field === f)?.conflict))}>存回 {picked.length} 项</Btn></div>
  </Modal>;
}

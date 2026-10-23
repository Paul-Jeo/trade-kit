import {useState} from 'react';
import {useSession} from './Accounts';
import {documentSettings} from './documents';
import type {Quote} from './domain';
import {useStore} from './store-context';

const layouts = [
  {id: 'formal', name: '正式', description: '宋体标题、清晰分区，适合正式贸易单据。'},
  {id: 'dongming', name: '东明经典', description: '沿用东明经典抬头和表格，简洁易读。'},
] as const;
const colors = [['#194D85','经典蓝'],['#1E5D57','深青'],['#6B2737','酒红'],['#24513D','墨绿'],['#3D4A5C','石板灰'],['#5C4A1F','古铜'],['#14213D','黑蓝']];

export function TemplateSettings() {
  const {data,setData,flush,notify} = useStore();
  const [busy,setBusy] = useState(false);
  const selected = documentSettings(data).layout ?? 'formal';
  async function choose(layout: 'formal' | 'dongming') {
    setBusy(true);
    try {
      setData(d => ({...d,documentSettings:{...documentSettings(d),layout}}));
      notify(await flush() ? '默认模板已保存。' : '还没有保存成功，请处理页面上方的提示。');
    } finally { setBusy(false); }
  }
  return <section className="panel"><h2>模板管理</h2><p>新建订单和未单独选择版式的旧订单会使用默认模板。已下载的 PDF 不变。</p><div className="template-cards">{layouts.map(layout => <article className={`template-card${selected === layout.id ? ' is-default' : ''}`} key={layout.id}>
    <img src={`/templates/${layout.id}.png`} alt={`${layout.name}形式发票样张`}/><h3>{layout.name} {selected === layout.id && <span className="badge">默认</span>}</h3><p>{layout.description}</p>{selected !== layout.id && <button className="btn" disabled={busy} onClick={() => void choose(layout.id)}>设为默认</button>}
  </article>)}</div></section>;
}

export function OrderColors({q}: {q: Quote}) {
  const {user} = useSession();
  const {setData,updateQuote} = useStore();
  if (user.role !== 'admin') return null;
  function choose(accent: string) {
    updateQuote(q.id, order => { order.template.accent = accent; });
    setData(d => ({...d,documentSettings:{...documentSettings(d),accent}}));
  }
  return <div className="order-colors"><div role="group" aria-label="单据颜色">{colors.map(([color,name]) => <button key={color} type="button" title={name} aria-label={name} aria-pressed={q.template.accent.toUpperCase() === color} style={{backgroundColor:color}} onClick={() => choose(color)}/>)}</div><small>换颜色只影响这张订单和以后新建的订单。</small></div>;
}

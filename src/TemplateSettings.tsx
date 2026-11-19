import {useState} from 'react';
import {useSession} from './Accounts';
import {layoutLanguages, orderCompanyId, updateCompany} from './companies';
import {useCompany} from './current-company';
import type {Quote} from './domain';
import {Modal} from './ui';
import {useStore} from './store-context';

const layouts = [
  {id: 'formal', name: '正式', description: '宋体标题、清晰分区，适合正式贸易单据。'},
  {id: 'dongming', name: '东明经典', description: '沿用东明经典抬头和表格，简洁易读。'},
] as const;
export const colors = [['#194D85','经典蓝'],['#1E5D57','深青'],['#6B2737','酒红'],['#24513D','墨绿'],['#3D4A5C','石板灰'],['#5C4A1F','古铜'],['#14213D','黑蓝']];

export function TemplateSettings() {
  const {user} = useSession();
  const {setData,flush,notify} = useStore();
  const {company} = useCompany();
  const [busy,setBusy] = useState(false);
  const [pending,setPending] = useState<(typeof layouts)[number] | null>(null);
  const [preview,setPreview] = useState<{src:string;name:string} | null>(null);
  const selected = company.layout;
  const documents = [['quotation','报价单'],['proforma','形式发票'],['contract','销售合同'],['commercial','商业发票'],['packing','装箱单']];
  async function choose(layout: 'formal' | 'dongming') {
    if (user.role !== 'admin' || busy) return;
    setBusy(true); setPending(null);
    try {
      setData(d => updateCompany(d, company.id, p => { p.layout = layout; if (!layoutLanguages(layout).includes(p.language)) p.language = 'zh'; }));
      notify(await flush() ? '公司模板已切换。' : '还没有保存成功，请处理页面上方的提示。');
    } finally { setBusy(false); }
  }
  return <section className="panel template-management"><h2>模板管理</h2><p>{company.name}以后新建的订单使用所选模板，已有订单和已下载的 PDF 不变。以下为版式样张。</p>
    {layouts.map(layout => <article className="template-block" key={layout.id}>
      <div className="template-block-heading"><div><h3>{layout.name} {selected === layout.id && <span className="badge">正在使用</span>}</h3><p>{layout.description}</p></div>
      {user.role === 'admin' && selected !== layout.id && <button className="btn" disabled={busy} onClick={() => setPending(layout)}>切换到这个模板</button>}</div>
      <div className="template-samples">{documents.map(([id,name]) => <button key={id} className="template-sample" onClick={() => setPreview({src:`/templates/${layout.id}-${id}-large.png`,name:`${layout.name} · ${name}`})}><img src={`/templates/${layout.id}-${id}.png`} alt={`${layout.name}${name}样张`}/><span>{name}</span></button>)}</div>
    </article>)}
    {pending && <Modal title="切换公司模板" onClose={()=>setPending(null)}><p>切换后，{company.name}以后新建的订单改用“{pending.name}”模板。已有订单和已下载的 PDF 不变。</p><div className="row-actions"><button className="btn" onClick={()=>setPending(null)}>取消</button><button className="btn primary" disabled={busy} onClick={()=>void choose(pending.id)}>确认切换</button></div></Modal>}
    {preview && <Modal wide title={preview.name} subtitle="样张展示全部页面，实际内容以订单为准。" onClose={()=>setPreview(null)}><img className="template-large" src={preview.src} alt={preview.name}/></Modal>}
  </section>;
}

export function OrderColors({q}: {q: Quote}) {
  const {user} = useSession();
  const {setData,updateQuote} = useStore();
  if (user.role !== 'admin') return null;
  function choose(accent: string) {
    updateQuote(q.id, order => { order.template.accent = accent; if (order.companyTemplate) order.companyTemplate.accent = accent; });
    setData(d => updateCompany(d, orderCompanyId(q), p => { p.accent = accent; }));
  }
  return <details className="order-disclosure order-color-disclosure"><summary>单据颜色<span className="order-color-dot" style={{backgroundColor:q.template.accent}}/></summary><div className="order-colors"><div role="group" aria-label="单据颜色">{colors.map(([color,name]) => <button key={color} type="button" title={name} aria-label={name} aria-pressed={q.template.accent.toUpperCase() === color} style={{backgroundColor:color}} onClick={() => choose(color)}/>)}</div><small>换颜色只影响这张订单和以后新建的订单。</small></div></details>;
}

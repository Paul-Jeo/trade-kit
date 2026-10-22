import {readableError} from './ui-errors';
import {NumberedTerms} from './NumberedTerms';
import {normalizeNumericInput, type TermItem, type QuoteIssue} from './domain';
import {termLines, termGroups, quoteRegions} from './quote-regions';
import {useConfirmDiscard,useHasUnsavedChanges} from './UnsavedChanges';
import {CompanyDefaultsEditor} from './CompanyDefaultsEditor';
import {DocumentSettingsEditor} from './DocumentSettings';
import {createDocument, docTypeFromPath, docTypes, documentPath, documentSettings, emptyPacking, generateDocuments, formatMeasure, isQuotation, packingProduct, packingRow, packingSummary} from './documents';
import {LiveQuotePreview, SplitWorkspace, type ReadyPdf} from './LiveQuotePreview';
import {schemeTotalLabel} from './domain';
import { TranslationPreview, TranslationSettings } from "./TranslationPreview";
import { CommonTermsSettings } from './CommonTerms';
import { OptionEditor, OptionSelect } from './OptionEditor';
import { ImagePicker } from './ImagePicker';
import { AccountGate, Members, useSession } from './Accounts';
import { TemplateEditor } from './TemplateEditor';
import { disableTemplate } from './templates';
import { PersistenceUI, usePersistence } from './PersistenceUI';
import { PdfHistory } from './PdfHistory';
import { PdfPreview } from './PdfPreview';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useNavigate, useParams, useLocation } from 'react-router-dom';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowSquareOut, ArrowUp, Buildings, CaretDown, CaretRight, Check, CheckCircle, Copy, FileText, FloppyDisk, GearSix, GlobeHemisphereEast, Handshake, ImageSquare, Info, MagnifyingGlass, NotePencil, Package, Plus, Receipt, SquaresFour, Trash, Translate, UploadSimple, WarningCircle, X } from '@phosphor-icons/react';
import { fieldDisplayValue, validDecimal, validOptions, type FieldOption, columnsFor, addProductColumn, moveColumn, reorderColumn, removeProductColumn, setProductField, type ProductColumn, company as initialCompany, copyScheme, createQuote, currencyNames, digits, lineAmount, money, product, quoteErrors, scheme, seed, totals, uid, type Company, type Data, type Extra, type FieldType, type Product, type Quote, type Scheme, type Template, type DocType, type TradeDocument, type BankInfo, type PackingInfo, docTypeNames, docNumberLabels } from './domain';

type Context = { data: Data; setData: (fn: (d: Data) => Data) => void; updateQuote: (id: string, fn: (q: Quote) => void) => void; saveState: string; flush: () => Promise<boolean>; notify: (message: string) => void };
const Store = createContext<Context>(null!);
const useStore = () => useContext(Store);
const profileLabels: Record<keyof Company, string> = { name: '报价公司', address: '公司地址', contact: '联系人', phone: '联系电话', zalo: 'Zalo', email: '电子邮箱', partner: '越南业务联系方', partnerAddress: '越南联系地址' };
const fieldNames: Record<FieldType, string> = { text: '文字', number: '数字', date: '日期', image: '图片', select: '下拉' };

function Btn({ children, onClick, primary = false, quiet = false, danger = false, disabled = false, className = '', type = 'button', title }: { children: ReactNode; onClick?: () => void; primary?: boolean; quiet?: boolean; danger?: boolean; disabled?: boolean; className?: string; type?: 'button' | 'submit'; title?: string }) {
  return <button type={type} title={title} disabled={disabled} onClick={onClick} className={`btn ${primary ? 'primary' : quiet ? 'quiet' : ''} ${danger ? 'danger' : ''} ${className}`}>{children}</button>;
}
function IconBtn({ label, children, onClick, disabled }: { label: string; children: ReactNode; onClick: () => void; disabled?: boolean }) { return <button type="button" className="icon-btn" aria-label={label} title={label} onClick={onClick} disabled={disabled}>{children}</button>; }
function Input({ label, value, onChange, type = 'text', placeholder = '', required, hint, className = '', step }: { label: string; value: string; onChange: (v: string) => void; type?: string; placeholder?: string; required?: boolean; hint?: string; className?: string; step?: string }) {
  return <label className={`form-field ${className}`}><span>{label}{required && <b className="required"> *</b>}</span><input type={type} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} step={step} />{hint && <small>{hint}</small>}</label>;
}
function Select({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string) => void; children: ReactNode }) { return <label className="form-field"><span>{label}</span><select aria-label={label} value={value} onChange={e => onChange(e.target.value)}>{children}</select></label>; }
function Textarea({ label, value, onChange, placeholder, rows = 3 }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; rows?: number }) { return <label className="form-field"><span>{label}</span><textarea rows={rows} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} /></label>; }
function Modal({ title, subtitle, children, onClose, wide = false }: { title: string; subtitle?: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement; const old = document.body.style.overflow; document.body.style.overflow = 'hidden';
    (ref.current?.querySelector<HTMLElement>('input, select, textarea')||ref.current?.querySelector<HTMLElement>('button'))?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab') {
        const items = ref.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input, select, textarea, a[href]');
        if (!items?.length) return; const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('keydown', key); document.body.style.overflow = old; previous?.focus(); };
  }, []);
  return <div className="modal-scrim" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}><div ref={ref} className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}><div className="modal-heading"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><IconBtn label="关闭弹窗" onClick={onClose}><X /></IconBtn></div>{children}</div></div>;
}
function Empty({ title, children }: { title: string; children?: ReactNode }) { return <div className="empty"><FileText size={32} /><h3>{title}</h3>{children}</div>; }
function Badge({ children, color = '' }: { children: ReactNode; color?: string }) { return <span className={`badge ${color}`}>{children}</span>; }

function ScrollReset() { const { pathname } = useLocation(); useEffect(() => { window.scrollTo(0, 0); }, [pathname]); return null; }

export default function App() { return <AccountGate><WorkspaceApp /></AccountGate>; }

function WorkspaceApp() {
  const {user,logout}=useSession();
  const confirmDiscard=useConfirmDiscard();
  const { store, data: savedData, setData, saveState, flush } = usePersistence();
  store.quotesOnly = user.role === "member";
  const data = savedData || { version: 1 as const, company: initialCompany, templates: [], quotes: [] };
  const [toast, setToast] = useState('');
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 4200); return () => clearTimeout(t); }, [toast]);
  const updateQuote = (id: string, fn: (q: Quote) => void) => setData(d => { const next = structuredClone(d); const q = next.quotes.find(x => x.id === id); if (q) { fn(q); q.revision++; q.updated = new Date().toISOString(); } return next; });
  return <Store.Provider value={{ data, setData, updateQuote, saveState, flush, notify: setToast }}><ScrollReset /><div className="app-shell workbench-shell"><a className="skip-link" href="#main-content">跳到主要内容</a><aside className="app-sidebar"><Link className="app-wordmark" to="/quotes">Trade Kit</Link><nav aria-label="主导航"><NavLink to="/quotes"><FileText size={18}/>报价单</NavLink><NavLink to="/documents/proforma"><Receipt size={18}/>形式发票</NavLink><NavLink to="/documents/contract"><Handshake size={18}/>销售合同</NavLink><NavLink to="/documents/commercial"><Receipt size={18}/>商业发票</NavLink><NavLink to="/documents/packing"><Package size={18}/>装箱单</NavLink>{user.role === 'admin' && <><NavLink to="/templates"><SquaresFour size={18}/>模板管理</NavLink><NavLink to="/settings"><GearSix size={18}/>基础设置</NavLink></>}</nav><div className="account-menu"><span>{user.name}</span><button className="btn quiet" onClick={async()=>{if(!(await confirmDiscard()))return;if(await flush()){try{await logout();}catch(e){setToast(readableError(e instanceof Error?e.message:'','退出失败，请重试。'));}}else setToast('请先完成保存或恢复，再退出登录');}}>退出</button></div></aside><main className="main-shell" id="main-content"><PersistenceUI store={store} canImport={user.role === "admin"} />{savedData && !['loading', 'load-failed'].includes(store.phase) && <Routes><Route path="/quotes" element={<QuoteList />} /><Route path="/quotes/new" element={<NewQuoteRoute />} /><Route path="/quotes/:id/edit" element={<EditorRoute />} /><Route path="/quotes/:id/history" element={<HistoryRoute />} /><Route path="/quotes/:id/preview" element={<PreviewRoute />} /><Route path="/documents/:type" element={<DocumentList />} /><Route path="/documents/:type/new" element={<NewDocumentRoute />} /><Route path="/documents/:type/:id/edit" element={<DocumentEditorRoute />} /><Route path="/documents/:type/:id/history" element={<HistoryRoute />} /><Route path="/templates" element={user.role === "admin" ? <TemplateList /> : <Navigate to="/quotes" replace/>} /><Route path="/templates/:id/edit" element={user.role === "admin" ? <TemplateEditorRoute /> : <Navigate to="/quotes" replace/>} /><Route path="/settings" element={user.role === "admin" ? <Settings /> : <Navigate to="/quotes" replace/>} /><Route path="*" element={<Navigate to="/quotes" replace />} /></Routes>}</main>{toast && <div role="status" className="toast"><CheckCircle size={19} weight="fill" />{toast}</div>}</div></Store.Provider>;
}

function QuoteList() {
  const { data, setData, notify } = useStore(); const navigate = useNavigate(); const [search, setSearch] = useState(''); const [filter, setFilter] = useState('all');
  const quotes = data.quotes.filter(isQuotation).filter(q => `${q.number} ${q.customer} ${q.phone} ${q.schemes.flatMap(s=>s.products.map(p=>p.name)).join(" ")}`.toLowerCase().includes(search.toLowerCase())).filter(q => filter === 'all' || (filter === 'preview' ? q.previewRevision === q.revision : q.previewRevision !== q.revision));
  function duplicate(q: Quote) { if (data.templates.find(t=>t.id===q.template.id)?.status === "inactive") { notify("原模板已停用，请选择可用模板新建报价"); navigate("/quotes/new"); return; } const next = createQuote(q.template, q.company, data.quotes); next.customer = q.customer; next.customerContact = q.customerContact; next.phone = q.phone; next.currency = q.currency; next.mode = q.mode; next.schemes = q.schemes.map(copyScheme); if(q.sharedTerms===undefined)delete next.sharedTerms;else next.sharedTerms=q.sharedTerms.map(t=>({...t,id:uid()})); next.extras = q.extras.map(f => ({ ...f, id: uid() })); setData(d => ({ ...d, quotes: [next, ...d.quotes] })); navigate(`/quotes/${next.id}/edit`); notify('已复制为新报价，请核对客户与价格'); }
  return <div className="page"><div className="page-heading"><div><h1>报价记录</h1><p>查找、复制和继续编辑已有报价。</p></div><Btn primary onClick={() => navigate('/quotes/new')}><Plus size={18} />新建报价</Btn></div>{data.quotes.some(q => q.id === "demo") && <div className="welcome-strip"><span className="welcome-icon"><NotePencil size={23} /></span><div><strong>先体验一份完整的报价</strong><p>示例中包含产品、折扣与固定费用。你可以编辑，也可以从空白新建。</p></div><Btn quiet onClick={() => navigate('/quotes/demo/edit')}>打开示例 <ArrowRight size={17} /></Btn></div>}<section className="record-panel"><div className="table-toolbar"><div className="tabs"><button className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>全部报价 <span>{data.quotes.filter(isQuotation).length}</span></button><button className={filter === 'draft' ? 'active' : ''} onClick={() => setFilter('draft')}>草稿</button><button className={filter === 'preview' ? 'active' : ''} onClick={() => setFilter('preview')}>已预览</button></div><label className="search"><MagnifyingGlass size={18} /><input aria-label="搜索报价" value={search} onChange={e => setSearch(e.target.value)} placeholder="搜索编号、客户或产品" /></label></div><p className="mobile-table-hint">左右滑动表格，查看状态、日期和操作。</p><div className="table-overflow"><table className="records"><thead><tr><th>报价编号</th><th>产品 / 客户</th><th>报价分组</th><th>状态</th><th>报价日期</th><th>操作</th></tr></thead><tbody>{quotes.map(q => <tr key={q.id}><td><Link className="quote-title" to={`/quotes/${q.id}/edit`}><span className="file-icon"><FileText size={22} /></span><span><strong>{q.number || '待填写报价编号'}</strong><small>{q.demo && ' · 示例数据'}</small></span></Link></td><td><strong>{[...new Set(q.schemes.flatMap(s=>s.products.map(p=>p.name)).filter(Boolean))].join('、')||'待填写产品'}</strong>{q.customer&&<div className="muted">{q.customer}</div>}</td><td>{q.schemes.length} 组报价 <span className="currency-chip">{q.currency}</span></td><td><Badge color={q.previewRevision === q.revision ? 'green' : ''}>{q.previewRevision === q.revision ? '已预览' : '草稿'}</Badge></td><td className="mono">{q.date}</td><td><div className="row-actions"><Btn quiet onClick={() => navigate(`/quotes/${q.id}/edit`)}>继续编辑</Btn><Btn quiet onClick={() => navigate(`/quotes/${q.id}/history`)}>历史 PDF</Btn><IconBtn label={`复制报价 ${q.number}`} onClick={() => duplicate(q)}><Copy size={17} /></IconBtn></div></td></tr>)}</tbody></table></div>{!quotes.length && <Empty title="没有找到报价"><p>试试其他关键词，或新建一份报价。</p></Empty>}<div className="table-footer">共 {quotes.length} 份报价<span>各方案独立计价，不合并总额</span></div></section></div>;
}

function MiniDocument({ accent = '#245897' }: { accent?: string }) { return <div className="mini-document" role="img" aria-label="报价单版式示意，非实际报价内容" style={{ '--paper-accent': accent } as React.CSSProperties}><div className="mini-company"><b>东明玻璃</b><span>QUOTATION</span></div><h3>报价单</h3><div className="mini-line" /><div className="mini-info"><span /><span /><span /><span /></div><div className="mini-table-head">产品明细 <span>数量 / 单价 / 金额</span></div>{[0, 1, 2].map(i => <div className="mini-row" key={i}><span /><span /><span /></div>)}<div className="mini-total">本方案合计 <b>00,000.00</b></div><div className="mini-foot">条款与说明</div></div>; }
function TemplateList({ select = false }: { select?: boolean }) {
  const { data, setData } = useStore(); const navigate = useNavigate();
  function useTemplate(t: Template) { const q = createQuote(t, data.company, data.quotes); setData(d => ({ ...d, quotes: [q, ...d.quotes] })); navigate(`/quotes/${q.id}/edit`); }
  return <div className="page"><div className="page-heading"><div>{select && <Link className="back-link" to="/quotes"><ArrowLeft />返回报价记录</Link>}<h1>{select ? '选择一个报价模板' : '模板管理'}</h1><p>{select ? '版式和公司资料已准备好。选好模板，就可以开始填写。' : '把常用字段与版式设置一次，让每次报价更省心。'}</p></div></div><div className="template-grid">{[...data.templates, ...(data.templateDrafts??[]).filter(t=>!data.templates.some(x=>x.id===t.id))].filter(t => t.id === 'dongming' && (!select || t.status === 'published')).map(t => <article className="template-card" key={t.id}><div className="template-card-preview"><MiniDocument accent={t.accent} /><Badge color={t.status === 'published' ? 'green' : ''}>{t.status === 'published' ? '已发布' : t.status === 'inactive' ? '已停用' : '草稿'}</Badge></div><div className="template-card-info"><small className="template-preview-caption">版式示意 · 实际内容以报价预览为准</small><h2>{t.name}</h2><p>{t.description}</p><div className="template-meta"><span>中文 · 越南语</span><span>A4 {t.paper === 'portrait' ? '竖版' : '横版'}</span><span>v{t.version}.0</span></div><div className="template-card-actions">{select ? <Btn primary onClick={() => useTemplate(t)}>使用此模板 <ArrowRight size={16} /></Btn> : <><Btn onClick={() => navigate(`/templates/${t.id}/edit`)}><NotePencil size={17} />编辑模板</Btn>{t.status === "published" && <Btn quiet onClick={() => setData(d => disableTemplate(d,t.id))}>停用</Btn>}<Btn quiet onClick={() => useTemplate(t)} disabled={t.status !== 'published'}>试填报价 <ArrowRight size={16} /></Btn></>}</div></div></article>)}</div>{!data.templates.some(t=>t.id==='dongming'&&(!select||t.status==='published'))&&<Empty title={select?'东明模板尚未发布或已停用':'尚未找到东明玻璃模板'}><p>请联系管理员准备或发布东明模板后再新建报价。历史报价仍可从报价记录打开。</p></Empty>}<div className="soft-note"><Info size={18} />当前只使用东明玻璃模板。旧报价和已生成 PDF 保留原版本，不会被删除或改版。</div></div>;
}

function NewQuoteRoute() {
  const {data,setData}=useStore();const navigate=useNavigate();const started=useRef(false);
  const template=data.templates.find(t=>t.id==='dongming'&&t.status==='published')??data.templates.find(t=>t.status==='published');
  useEffect(()=>{if(started.current||!template)return;started.current=true;const q=createQuote(template,data.company,data.quotes);q.schemes[0].kind='product';q.schemes[0].aggregateTiers=true;setData(d=>({...d,quotes:[q,...d.quotes]}));navigate(`/quotes/${q.id}/edit`,{replace:true});},[template]);
  return template?<div className="page" role="status">正在新建报价…</div>:<div className="page"><Empty title="还没有可用模板"><Link className="btn" to="/templates">查看模板</Link></Empty></div>;
}

function EditorRoute() { const { id } = useParams(); const { data } = useStore(); const q = data.quotes.find(x => x.id === id); return q ? <QuoteEditor key={q.id} q={q} /> : <NotFound />; }
function NotFound() { return <div className="page"><Empty title="没有找到这份记录"><Link className="btn primary" to="/quotes">返回报价记录</Link></Empty></div>; }

function locateIssue(issue:QuoteIssue){
    const group=issue.groupId?document.getElementById(`product-${issue.groupId}`):document.getElementById('quote-region-客户与报价信息');
    if(!group)return;
    let target:HTMLElement|null=null;
    if(issue.rowId&&issue.field){const row=group.querySelector(`[data-row-id="${issue.rowId}"]`);const field=issue.field==='unit'?'quantity':issue.field;const cell=row?.querySelector(`[data-field="${field}"]`)||group.querySelector(`[data-field="${field}"]`);target=cell?.querySelector<HTMLElement>(issue.field==='unit'?'.table-quantity input:last-child':'input,textarea,select,button')||null;}
    // Fields outside the first region (contract blanks) are found anywhere in the form.
    if(!target){const label=[...group.querySelectorAll('label'),...(issue.groupId?[]:document.querySelectorAll('.quote-edit-fields label'))].find(x=>x.textContent?.includes(issue.quoteField||issue.field||''));target=label?.querySelector<HTMLElement>('input,textarea,select')||null;}
    if(target){let parent=target.parentElement;while(parent&&parent!==group){if(parent instanceof HTMLDetailsElement)parent.open=true;parent=parent.parentElement;}target.scrollIntoView({block:'center',inline:'center'});target.focus();}else group.scrollIntoView({block:'start'});
  }

function QuoteEditor({ q }: { q: Quote }) {
  const {setData,updateQuote,saveState,notify}=useStore();
  const [ready,setReady]=useState<ReadyPdf|null>(null);
  const translationDirty=useHasUnsavedChanges();
  const [extraOpen,setExtraOpen]=useState(false);
  const [remove,setRemove]=useState<string|null>(null);
  const [removed,setRemoved]=useState<{group:Scheme;index:number}|null>(null);
  useEffect(()=>{if(ready?.revision===q.revision&&q.previewRevision!==q.revision)setData(d=>({...d,quotes:d.quotes.map(x=>x.id===q.id&&x.revision===ready.revision?{...x,previewRevision:x.revision}:x)}));},[ready?.revision,q.previewRevision,q.revision]);
  const edit=(fn:(q:Quote)=>void)=>updateQuote(q.id,fn);
  const current=ready?.revision===q.revision&&saveState==='已保存'?ready:null;
  const regions=quoteRegions(q.template.sections).filter(r=>!['公司抬头','页脚'].includes(r.key));
  function focusProduct(id:string){requestAnimationFrame(()=>document.getElementById(`product-${id}`)?.querySelector<HTMLElement>('[data-field="name"] textarea')?.focus());}
  function addGroup(){const next=scheme();next.kind='product';next.trade='';next.aggregateTiers=true;edit(x=>x.schemes.push(next));focusProduct(next.id);}
  return <div className="quote-workbench">
    <header className="workbench-heading"><div className="workbench-title"><Link to="/quotes" aria-label="返回报价记录"><ArrowLeft size={20}/></Link><h1>{q.number||'新建报价'}</h1><Badge>{q.demo?'示例':q.previewRevision===q.revision?'已预览':'草稿'}</Badge><span className={saveState==='已保存'?'saved-label':'pending-label'} role="status">{saveState}</span></div><div className="row-actions"><GenerateButton q={q}/><Link className="btn quiet" to={`/quotes/${q.id}/history`}>历史 PDF</Link>{current?<a className="btn primary" href={current.pdf.downloadUrl} download={current.pdf.filename}>下载{current.language==='vi'?'越南语':'中文'} PDF</a>:<button className="btn primary" disabled title="等待当前内容保存并完成预览">下载 PDF</button>}</div></header>
    <SplitWorkspace editor={<>{translationDirty&&<p className="translation-edit-notice" role="status">右侧有未保存的译文，请先保存或取消修改，再编辑中文报价。</p>}<fieldset className="quote-edit-fields" disabled={translationDirty}>
      <nav className="quote-region-nav" aria-label="报价填写区域">{regions.filter(r=>r.key!=='页脚').map(r=><button key={r.key} onClick={()=>document.getElementById(`quote-region-${r.key}`)?.scrollIntoView({behavior:'smooth',block:'start'})}>{r.title}</button>)}</nav>
      {regions.map(region=><section key={region.key} id={`quote-region-${region.key}`} className={`quote-region ${region.key==='客户与报价信息'?'workbench-info':''}`} aria-label={region.title}>
        <h2 className="quote-region-title">{region.title}</h2>
        {region.key==='客户与报价信息'&&<><div className="quote-info-columns"><div>
          <Input label="客户公司" value={q.customer} onChange={v=>edit(x=>x.customer=v)} placeholder="客户公司（选填）"/>
          <Input label="客户联系人" value={q.customerContact} onChange={v=>edit(x=>x.customerContact=v)}/>
          <Input label="客户联系电话" value={q.phone} onChange={v=>edit(x=>x.phone=v)}/>
          <ExtraFields fields={q.extras} onChange={fs=>edit(x=>x.extras=fs)}/><button className="text-add" onClick={()=>setExtraOpen(true)}><Plus/>添加字段</button>
        </div><div>
          <Input label="报价编号" value={q.number} onChange={v=>edit(x=>x.number=v)} required/>
          <Input label="报价日期" type="date" value={q.date} onChange={v=>edit(x=>x.date=v)} required/>
          <label className="form-field"><span>币种</span><input value={q.currency} readOnly title="直接填写最终单价，不换算汇率"/></label>
        </div></div><p className="region-help">左侧客户资料、右侧报价信息，与 PDF 对应。空的选填字段不会打印。</p></>}
        {region.key==='产品报价方案'&&<>
      <div className="workbench-products-heading"><p>按 PDF 表格填写产品、规格、数量和最终单价。</p><Btn quiet onClick={addGroup}><Plus size={17}/>添加产品</Btn></div>
      {removed&&<div className="field-undo"><span>已移除 {removed.group.name||removed.group.products[0]?.name||'产品'}</span><button onClick={()=>{edit(x=>x.schemes.splice(Math.min(removed.index,x.schemes.length),0,removed.group));setRemoved(null);}}>撤销</button></div>}
      {q.schemes.map((s,index)=><WorkbenchGroup key={s.id} s={s} q={q} index={index} onEdit={fn=>edit(x=>{const target=x.schemes.find(g=>g.id===s.id);if(target)fn(target);})} onCopy={()=>{const next=copyScheme(s);edit(x=>x.schemes.splice(index+1,0,next));focusProduct(next.id);notify('已复制，后续修改互不影响');}} onRemove={()=>setRemove(s.id)}/>)}
      <button className="add-product workbench-add" onClick={addGroup}><Plus/>添加下一款产品</button>
      <p className="workbench-footnote">各产品或方案分别报价。数量阶梯不会合并为订单总额。</p>

          <details className="workbench-details"><summary>报价计算方式</summary><Select label="本单报价模式" value={q.mode} onChange={v=>edit(x=>x.mode=v as Quote['mode'])}><option value="order">数量 × 单价</option><option value="unit">仅报单价</option></Select></details>
        </>}
        {region.key==='条款与说明'&&<SharedTerms q={q} onChange={items=>edit(x=>x.sharedTerms=items)}/>}
      </section>)}
    </fieldset></>} preview={<LiveQuotePreview quote={q} saved={saveState==='已保存'} onReady={setReady} onLocate={locateIssue}/>}/>
    {extraOpen&&<AddFieldModal onClose={()=>setExtraOpen(false)} onAdd={f=>{edit(x=>x.extras.push(f));setExtraOpen(false);}}/>}
    {remove&&<Modal title="移除这组报价？" subtitle="移除后可在本页撤销。其他分组保持不变。" onClose={()=>setRemove(null)}><div className="modal-actions"><Btn onClick={()=>setRemove(null)}>取消</Btn><Btn danger onClick={()=>{const index=q.schemes.findIndex(g=>g.id===remove);setRemoved({group:structuredClone(q.schemes[index]),index});edit(x=>x.schemes=x.schemes.filter(g=>g.id!==remove));setRemove(null);}}>移除</Btn></div></Modal>}
  </div>;
}

function WorkbenchGroup({s,q,index,onEdit,onCopy,onRemove,addLabel='添加规格 / 数量档位'}:{s:Scheme;q:Quote;index:number;onEdit:(fn:(s:Scheme)=>void)=>void;onCopy?:()=>void;onRemove?:()=>void;addLabel?:string}) {
  const [addField,setAddField]=useState(false),[imageOpen,setImageOpen]=useState(false);
  const [removed,setRemoved]=useState<{product:Product;index:number}|null>(null);
  const [removeColumn,setRemoveColumn]=useState<ProductColumn|null>(null);
  const [drag,setDrag]=useState(''),[over,setOver]=useState(''),[announcement,setAnnouncement]=useState('');
  const dragRef=useRef({source:'',target:''});const host=useRef<HTMLElement>(null);
  const grouped=s.kind==='product';const summary=totals(s,q.currency);
  const unitLabel=new Set(s.products.map(p=>p.unit.trim())).size>1?'单位':s.products[0]?.unit||'瓶';
  const editProduct=(id:string,fn:(p:Product)=>void)=>onEdit(sc=>{const p=sc.products.find(p=>p.id===id);if(p)fn(p);});
  const columns=columnsFor(s).filter(c=>(c.key!=='amount'||q.mode==='order')&&(c.key!=='model'||s.products.some(p=>p.model)));
  const focusRow=(id:string)=>requestAnimationFrame(()=>host.current?.querySelector<HTMLElement>(`[data-row-id="${id}"] [data-field="spec"] textarea`)?.focus());
  const addRow=()=>{const next={...product(),name:grouped?s.products[0]?.name||'':'',unit:s.products[0]?.unit||'瓶'};onEdit(sc=>sc.products.push(next));focusRow(next.id);};
  const amountIndex=columns.findIndex(c=>c.key==='amount');
  const labelStart=amountIndex>=2?0:amountIndex+1;
  const labelEnd=amountIndex>=2?amountIndex-1:columns.length-1;
  return <section ref={host} id={`product-${s.id}`} className="workbench-group document-entry" aria-label={`第 ${index+1} 款产品`}>
    {onCopy&&onRemove&&<div className="product-table-tools"><span>{s.name||`第 ${index+1} 款`}</span><div className="row-actions"><Btn quiet onClick={onCopy}><Copy size={15}/>复制产品</Btn><IconBtn label={`移除第 ${index+1} 款产品`} disabled={q.schemes.length===1} onClick={onRemove}><Trash size={16}/></IconBtn></div></div>}
    {s.condition&&<p className="region-help">{s.condition}</p>}
    <p className="table-order-hint">拖动表头调整列顺序；键盘聚焦表头后用左右方向键移动。</p>
    <div className="workbench-table-scroll"><table className="entry-table"><thead><tr>{columns.map(c=><th key={c.key} data-entry-column={c.key} className={`${['price','amount','quantity'].includes(c.key)||c.type==='number'?'numeric':''} ${over===c.key&&drag!==c.key?'column-drop':''} ${drag===c.key?'column-drag':''}`}>
      <button type="button" className="table-column-drag" aria-label={`拖动排序 ${c.label}`} title="拖动或使用左右方向键排序" onPointerDown={e=>{if(e.button!==0)return;e.currentTarget.setPointerCapture(e.pointerId);dragRef.current={source:c.key,target:c.key};setDrag(c.key);setOver(c.key);}} onPointerMove={e=>{if(!dragRef.current.source)return;const target=document.elementFromPoint(e.clientX,e.clientY)?.closest<HTMLElement>('[data-entry-column]');if(target&&host.current?.contains(target)){dragRef.current.target=target.dataset.entryColumn!;setOver(dragRef.current.target);}const scroller=host.current?.querySelector('.workbench-table-scroll');if(scroller){const rect=scroller.getBoundingClientRect();if(e.clientX>rect.right-28)scroller.scrollLeft+=16;else if(e.clientX<rect.left+28)scroller.scrollLeft-=16;}}} onPointerUp={e=>{const {source,target}=dragRef.current;if(source&&target&&source!==target){onEdit(sc=>reorderColumn(sc,source,target));setAnnouncement(`已移动${c.label}，PDF 将按此顺序显示`);}dragRef.current={source:'',target:''};setDrag('');setOver('');if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);}} onPointerCancel={()=>{dragRef.current={source:'',target:''};setDrag('');setOver('');}} onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();const i=columns.findIndex(x=>x.key===c.key),target=columns[i+(e.key==='ArrowLeft'?-1:1)];if(target)onEdit(sc=>reorderColumn(sc,c.key,target.key));}}}>
        <span aria-hidden="true" className="column-grip">⠿</span>{c.key==='price'?`单价（${q.currency}）`:c.key==='amount'?`金额（${q.currency}）`:c.key==='quantity'?`数量（${unitLabel}）`:c.label}
      </button>{c.type&&<button type="button" className="column-remove" aria-label={`删除字段 ${c.label}`} onClick={()=>setRemoveColumn(c)}>×</button>}
    </th>)}<th className="entry-actions-head"><button type="button" onClick={()=>setAddField(true)}>＋ 添加字段</button></th></tr></thead><tbody>
    {s.products.map((p,pi)=><tr key={p.id} data-row-id={p.id}>{columns.map(c=>{
      const merged=grouped&&['name','image'].includes(c.key);if(merged&&pi>0)return null;
      return <td key={c.key} data-field={c.key} rowSpan={merged?s.products.length:undefined} className={`${['price','amount','quantity'].includes(c.key)||c.type==='number'?'numeric':''} field-${c.key}`}>
        {merged&&c.key==='image'?<button type="button" className="entry-image" aria-label={`修改第 ${index+1} 款产品图片`} onClick={()=>setImageOpen(true)}>{s.image?<img src={s.image} alt={p.name||'产品图片'}/>:<><ImageSquare size={24}/><span>添加图片</span></>}</button>:<WorkbenchCell p={p} c={c} q={q} row={pi+1} onEdit={fn=>{if(merged&&c.key==='name')onEdit(sc=>{const first=structuredClone(sc.products[0]);fn(first);sc.products.forEach(x=>x.name=first.name);});else editProduct(p.id,fn);}}/>}
      </td>;
    })}<td className="entry-row-actions"><div className="row-actions"><IconBtn label={`复制第 ${pi+1} 行`} onClick={()=>{const next={...structuredClone(p),id:uid(),extras:p.extras.map(f=>({...f,id:uid()}))};onEdit(sc=>sc.products.splice(pi+1,0,next));focusRow(next.id);}}><Copy size={14}/></IconBtn><IconBtn label={`移除第 ${pi+1} 行`} disabled={s.products.length===1} onClick={()=>{setRemoved({product:structuredClone(p),index:pi});onEdit(sc=>sc.products=sc.products.filter(x=>x.id!==p.id));}}><Trash size={14}/></IconBtn></div></td></tr>)}
    </tbody>{q.mode==='order'&&s.aggregateTiers!==false&&<tfoot><tr>{columns.map((c,i)=>i>labelStart&&i<=labelEnd?null:<td key={c.key} data-total-column={c.key} colSpan={i===labelStart?labelEnd-labelStart+1:undefined}>{c.key==='amount'?<strong>{summary.invalid?'待填写':`${money(summary.total,q.currency)} ${q.currency}`}</strong>:i===labelStart?<b>{schemeTotalLabel(s)}</b>:null}</td>)}<td/></tr></tfoot>}</table></div>
    <span role="status" className="sr-only">{announcement}</span>
    {removed&&<div className="field-undo"><span>已移除一行</span><button onClick={()=>{onEdit(sc=>sc.products.splice(Math.min(removed.index,sc.products.length),0,removed.product));focusRow(removed.product.id);setRemoved(null);}}>撤销</button></div>}
    <div className="entry-table-bottom"><Btn quiet onClick={addRow}><Plus size={16}/>{addLabel}</Btn>{!q.docType&&(q.mode==='unit'||s.aggregateTiers===false?<span>各档分别报价</span>:<span>本款合计按展示行相加</span>)}</div>
    <details className="workbench-details"><summary>更多产品设置</summary><Input label="表格标题（选填）" value={s.name} onChange={v=>onEdit(sc=>sc.name=v)}/><Input label="采购条件（选填）" value={s.condition} onChange={v=>onEdit(sc=>sc.condition=v)}/><Input label="合计名称（选填）" value={s.totalLabel||''} onChange={v=>onEdit(sc=>sc.totalLabel=v)}/>
      <Input label={`折扣金额（${q.currency}）`} value={s.discount} type="number" onChange={v=>onEdit(sc=>sc.discount=v)}/>{s.fees.map((f,i)=><div className="fee-row" key={f.id}><Input label={`费用 ${i+1} 名称`} value={f.name} onChange={v=>onEdit(sc=>sc.fees[i].name=v)}/><Input label={`费用 ${i+1} 金额`} value={f.amount} type="number" onChange={v=>onEdit(sc=>sc.fees[i].amount=v)}/><IconBtn label={`删除费用 ${i+1}`} onClick={()=>onEdit(sc=>sc.fees.splice(i,1))}><Trash/></IconBtn></div>)}<Btn quiet onClick={()=>onEdit(sc=>sc.fees.push({id:uid(),name:'',amount:''}))}><Plus/>添加另收费用</Btn>
      {s.products.map((p,pi)=><div key={p.id}><Input label={`第 ${pi+1} 行型号`} value={p.model} onChange={v=>editProduct(p.id,x=>x.model=v)}/><ExtraFields fields={p.extras.filter(f=>!f.columnKey)} onChange={fs=>editProduct(p.id,x=>x.extras=[...x.extras.filter(f=>f.columnKey),...fs])}/></div>)}<ExtraFields fields={s.extras} onChange={fs=>onEdit(sc=>sc.extras=fs)}/>
    </details>
    {imageOpen&&<Modal title="本款产品图片" onClose={()=>setImageOpen(false)}><ImageUpload label="本款共用图片" value={s.image||''} onChange={v=>onEdit(sc=>sc.image=v)}/><div className="modal-actions"><Btn primary onClick={()=>setImageOpen(false)}>完成</Btn></div></Modal>}
    {addField&&<AddFieldModal onClose={()=>setAddField(false)} onAdd={f=>{onEdit(sc=>addProductColumn(sc,f.label,f.type,f.options));setAddField(false);}}/>}
    {removeColumn&&<Modal title={`删除字段“${removeColumn.label}”？`} subtitle="本产品所有行的该字段内容会一并删除。" onClose={()=>setRemoveColumn(null)}><div className="modal-actions"><Btn onClick={()=>setRemoveColumn(null)}>取消</Btn><Btn danger onClick={()=>{onEdit(sc=>removeProductColumn(sc,removeColumn.key));setRemoveColumn(null);}}>删除字段</Btn></div></Modal>}
  </section>;
}

function SharedTerms({q,onChange}:{q:Quote;onChange:(items:TermItem[])=>void}) {
  const [review,setReview]=useState<TermItem[]|null>(null);
  if(q.sharedTerms!==undefined)return <NumberedTerms items={q.sharedTerms} onChange={onChange}/>;
  const groups=termGroups(q.schemes);
  const legacy=<div className="legacy-terms">{groups.map(group=><div key={group.ids.join(',')}><strong>{group.names.join('、')}</strong><ol>{(JSON.parse(group.key) as string[]).map((text,i)=><li key={i}>{text}</li>)}</ol></div>)}</div>;
  return <><p className="region-help">这份历史报价保留原条款及适用产品。确认改为整单共用后，再编辑统一条款。</p>{legacy}<Btn onClick={()=>setReview(groups.length===1?(JSON.parse(groups[0].key) as string[]).map(text=>({id:uid(),text})):[])}>改为整单共用条款</Btn>
    {review&&<Modal title="核对整单共用条款" subtitle="保存后，下面的条款适用于全部产品。原条款保留在历史数据中，历史 PDF 不变。" onClose={()=>setReview(null)} wide>{groups.length>1&&<><p>原产品条款不同，请依据以下内容填写共用条款：</p>{legacy}</>}<NumberedTerms items={review} onChange={setReview}/><div className="modal-actions"><Btn onClick={()=>setReview(null)}>取消</Btn><Btn primary onClick={()=>{onChange(review);setReview(null);}}>确认使用这些共用条款</Btn></div></Modal>}
  </>;
}

function EntryImageCell({label,value,onChange}:{label:string;value:string;onChange:(value:string)=>void}) {
  const [open,setOpen]=useState(false);
  return <><button type="button" className="entry-image" aria-label={label} onClick={()=>setOpen(true)}>{value?<img src={value} alt={label}/>:<><ImageSquare size={24}/><span>添加图片</span></>}</button>{open&&<Modal title={label} onClose={()=>setOpen(false)}><ImageUpload label={label} value={value} onChange={onChange}/><div className="modal-actions"><Btn primary onClick={()=>setOpen(false)}>完成</Btn></div></Modal>}</>;
}

function WorkbenchCell({p,c,q,row,onEdit}:{p:Product;c:ProductColumn;q:Quote;row:number;onEdit:(fn:(p:Product)=>void)=>void}) {
  const label=`第 ${row} 行${c.label}`;
  if(c.type){const value=p.extras.find(f=>f.columnKey===c.key)?.value||'';return c.type==='image'?<EntryImageCell label={label} value={value} onChange={v=>onEdit(x=>setProductField(x,c,v))}/>:c.type==='select'?<OptionSelect label={label} value={value} options={c.options??[]} onChange={v=>onEdit(x=>setProductField(x,c,v))}/>:<input aria-label={label} type={c.type==='number'?'text':c.type} inputMode={c.type==='number'?'decimal':undefined} value={value} onChange={e=>onEdit(x=>setProductField(x,c,e.target.value))} onBlur={e=>{if(c.type==='number'){const normalized=normalizeNumericInput(e.target.value);if(normalized!==value)onEdit(x=>setProductField(x,c,normalized));}}}/>;}
  if(c.key==='index')return <span className="entry-index">{String(row).padStart(2,'0')}</span>;
  if(c.key==='amount')return <output aria-label={label}>{money(lineAmount(p,q.currency),q.currency)}</output>;
  if(c.key==='image')return <details className="table-image"><summary>{p.image?<img src={p.image} alt={p.name||'产品图片'}/>:<ImageSquare/>}</summary><ImageUpload label={label} value={p.image} onChange={v=>onEdit(x=>x.image=v)}/></details>;
  if(c.key==='quantity')return <div className="table-quantity"><input aria-label={label} aria-invalid={!!p.quantity&&!validDecimal(p.quantity,true)} inputMode="decimal" value={p.quantity} onChange={e=>onEdit(x=>x.quantity=e.target.value)} onBlur={e=>{const value=normalizeNumericInput(e.target.value);if(value!==p.quantity)onEdit(x=>x.quantity=value);}}/><input aria-label={`第 ${row} 行单位`} value={p.unit} onChange={e=>onEdit(x=>x.unit=e.target.value)}/></div>;
  if(c.key==='spec')return <textarea aria-label={label} rows={1} value={p.spec} onChange={e=>onEdit(x=>x.spec=e.target.value)} placeholder="容量、配件"/>;
  if(c.key==='name')return <textarea aria-label={label} rows={2} value={p.name} onChange={e=>onEdit(x=>x.name=e.target.value)}/>;
  if(['name','price','model'].includes(c.key)){const k=c.key as 'name'|'price'|'model';return <input aria-label={label} aria-invalid={k==='price'&&!!p.price&&!validDecimal(p.price)} inputMode={k==='price'?'decimal':undefined} value={p[k]} onChange={e=>onEdit(x=>x[k]=e.target.value)} onBlur={e=>{if(k==='price'){const value=normalizeNumericInput(e.target.value);if(value!==p.price)onEdit(x=>x.price=value);}}} placeholder={k==='price'?'最终单价':undefined}/>;}
  return null;
}

function CompanyForm({ value, onChange }: { value: Company; onChange: (c: Company) => void }) { return <div className="form-grid two">{(Object.keys(profileLabels) as (keyof Company)[]).map(k => <Input key={k} label={profileLabels[k]} value={value[k]} onChange={v => onChange({ ...value, [k]: v })} />)}</div>; }
function ImageUpload({value,onChange,label}:{value:string;onChange:(value:string)=>void;label:string}) {
  const {notify}=useStore();return <ImagePicker value={value} onChange={onChange} label={label} notify={notify}/>;
}

function AddFieldModal({ onAdd, onClose }: { onAdd: (f: Extra) => void; onClose: () => void }) {
  const [label,setLabel]=useState(''),[type,setType]=useState<FieldType>('text');const [options,setOptions]=useState<FieldOption[]>([]);
  return <Modal title="添加字段" subtitle="自行命名字段，添加后在表格或信息区填写内容。" onClose={onClose}><form onSubmit={e=>{e.preventDefault();if(label.trim()&&(type!=='select'||validOptions(options)))onAdd({id:uid(),label:label.trim(),type,value:'',...(type==='select'?{options:structuredClone(options)}:{})});}}>
    <Input label="字段名称" value={label} onChange={setLabel} required/>
    <Select label="字段类型" value={type} onChange={v=>{setType(v as FieldType);setOptions([]);}}>{Object.entries(fieldNames).map(([value,label])=><option key={value} value={value}>{label==='下拉'?'下拉选项':label}</option>)}</Select>
    {type==='select'&&<OptionEditor options={options} onChange={setOptions} selected=""/>}
    {type==='number'&&<p className="region-help">数字字段只展示，不参与金额计算。</p>}
    <div className="modal-actions"><Btn onClick={onClose}>取消</Btn><Btn primary type="submit" disabled={!label.trim()||(type==='select'&&!validOptions(options))}>添加</Btn></div>
  </form></Modal>;
}
function ExtraFields({ fields, onChange }: { fields: Extra[]; onChange: (fs: Extra[]) => void }) {
  if (!fields.length) return null;
  return <div className="extra-fields">{fields.map((f, i) => <div className="extra-field" key={f.id}>{f.type === 'image' ? <div><label className="extra-label">{f.label}</label><ImageUpload label={f.label} value={f.value} onChange={v => onChange(fields.map(x => x.id === f.id ? { ...x, value: v } : x))} /></div> : f.type==='select'?<OptionSelect label={f.label} value={f.value} options={f.options??[]} required={f.required} onChange={v=>onChange(fields.map(x=>x.id===f.id?{...x,value:v}:x))}/> : <Input label={f.label} required={f.required} type={f.type} value={f.value} onChange={v => onChange(fields.map(x => x.id === f.id ? { ...x, value: v } : x))} />}<div className="extra-field-actions"><IconBtn label={`上移字段 ${f.label}`} disabled={i === 0} onClick={() => { const next = [...fields]; [next[i - 1], next[i]] = [next[i], next[i - 1]]; onChange(next); }}><ArrowUp size={13} /></IconBtn><IconBtn label={`下移字段 ${f.label}`} disabled={i === fields.length - 1} onClick={() => { const next = [...fields]; [next[i + 1], next[i]] = [next[i], next[i + 1]]; onChange(next); }}><ArrowDown size={13} /></IconBtn></div><IconBtn label={`移除字段 ${f.label}`} onClick={() => onChange(fields.filter((_, n) => n !== i))}><X size={15} /></IconBtn></div>)}</div>;
}

function PaperExtras({ fields }: { fields: Extra[] }) { return <>{fields.filter(f => f.showInPdf !== false && f.value.trim() !== '').map(f => <div className="paper-extra" key={f.id}><span>{f.label}：</span>{f.type === 'image' ? <img src={f.value} alt={f.label} /> : <span>{fieldDisplayValue(f)}</span>}</div>)}</>; }
function PaperTable({s,q}:{s:Scheme;q:Quote}) {
  const units=new Set(s.products.map(p=>p.unit.trim()));const mixedUnits=units.size>1;const commonUnit=mixedUnits?'':s.products[0]?.unit.trim()||'';const headerUnit=mixedUnits?'单位':commonUnit;
  const columns=columnsFor(s).filter(c=>{
    if(c.key==='image')return s.products.some(p=>p.image);
  if(c.key==='amount')return q.mode==='order';
    if(c.key==='model')return s.products.some(p=>p.model.trim());
    if(c.key==='spec')return s.products.some(p=>p.spec.trim()||p.extras.some(f=>!f.columnKey&&f.showInPdf!==false&&f.value.trim()));
    if(c.type)return s.products.some(p=>p.extras.some(f=>f.columnKey===c.key&&f.showInPdf!==false&&f.value.trim()));
    return true;
  });
  const cell=(p:Product,c:ProductColumn,i:number):ReactNode=>{
    if(c.type){const f=p.extras.find(f=>f.columnKey===c.key&&f.showInPdf!==false);if(!f?.value)return '—';return f.type==='image'?<img className="paper-product-image" src={f.value} alt={c.label}/>:fieldDisplayValue(f);}
    switch(c.key){
      case 'index':return String(i+1).padStart(2,'0');
      case 'name':return <b>{p.name||'未填写产品名称'}</b>;
      case 'image':return p.image?<img className="paper-product-image" src={p.image} alt={p.name}/>:<span className="paper-no-image">—</span>;
      case 'model':return p.model||'—';
      case 'spec':return <>{p.spec&&<div className="pre-wrap">{p.spec}</div>}<PaperExtras fields={p.extras.filter(f=>!f.columnKey)}/></>;
      case 'quantity':return p.quantity?<>{Number(p.quantity).toLocaleString('en-US',{maximumFractionDigits:4})}{mixedUnits&&<small className="paper-row-unit"> {p.unit.trim()||'单位待填'}</small>}</>:'—';
      case 'price':return p.price?<>{p.price}{mixedUnits&&<small className="paper-row-unit">/{p.unit.trim()||'单位待填'}</small>}</>:'—';
      case 'amount':return <b>{money(lineAmount(p,q.currency),q.currency)}</b>;
    }
  };
  const weights=columns.map(c=>({index:.45,name:1.5,model:1,image:1.1,spec:2,quantity:.8,price:1,amount:1.1}[c.key]||1.15));const sum=weights.reduce((a,b)=>a+b,0);
  return <div className="paper-table-scroll"><table style={{minWidth:Math.max(460,columns.length*70)}}><colgroup>{columns.map((c,i)=><col key={c.key} style={{width:`${weights[i]/sum*100}%`}}/>)}</colgroup><thead><tr>{columns.map(c=><th key={c.key} data-paper-column={c.key} className={['quantity','price','amount'].includes(c.key)||c.type==='number'?'numeric':''}>{c.label}{c.key==='quantity'&&headerUnit&&<small>（{headerUnit}）</small>}{c.key==='price'&&<small>（{headerUnit?`${q.currency}/${headerUnit}`:q.currency}）</small>}{c.key==='amount'&&<small>（{q.currency}）</small>}</th>)}</tr></thead><tbody>{s.products.map((p,i)=><tr key={p.id}>{columns.map(c=><td key={c.key} data-paper-column={c.key} className={['quantity','price','amount'].includes(c.key)||c.type==='number'?'numeric':c.key==='index'||c.key==='image'?'centered':''}>{cell(p,c,i)}</td>)}</tr>)}</tbody></table></div>;
}

function QuotePaper({ q, compact = false, schemeOffset = 0, multiple = q.schemes.length > 1 }: { q: Quote; compact?: boolean; schemeOffset?: number; multiple?: boolean }) {
  const header = <div className="paper-header" key="header"><div><strong>{q.company.name}</strong>{q.company.address && <p>地址：{q.company.address}</p>}<p>{q.company.contact && `联系人：${q.company.contact}`}{q.company.zalo && ` ｜ Zalo：${q.company.zalo}`}{q.company.phone && ` ｜ 电话：${q.company.phone}`}</p>{q.company.email && <p>电子邮箱：{q.company.email}</p>}</div>{q.company.partner && <div><span>越南业务联系方</span><strong>{q.company.partner}</strong>{q.company.partnerAddress && <p>联系地址：{q.company.partnerAddress}</p>}</div>}</div>;
  const customerInfo = [{label:'客户',value:q.customer},{label:'联系人',value:q.customerContact},{label:'客户联系电话',value:q.phone}].filter(f => f.value.trim());
  const info = <div className="paper-section" key="info"><div className="paper-title"><h2>报价单</h2><span>QUOTATION</span></div><h3 className="paper-section-bar">一、客户与贸易信息</h3><div className="paper-info">{customerInfo.map(f => <div className="paper-info-item" key={f.label}><span>{f.label}：</span><b>{f.value}</b></div>)}<PaperExtras fields={q.extras} /><div className="paper-info-item"><span>报价编号：</span><b>{q.number}</b></div><div className="paper-info-item"><span>报价日期：</span><b>{q.date}</b></div><div className="paper-info-item"><span>币种：</span><b>{q.currency}</b></div></div></div>;
  const products = <div className="paper-section" key="products"><h3 className="paper-section-bar">二、产品报价明细</h3>{q.schemes.map((s,i) => { const t = totals(s,q.currency); return <div className="paper-scheme" key={s.id}>{(multiple || s.name.trim()) && <h3>{s.name.trim() || `报价方案 ${i+1+schemeOffset}`}</h3>}{s.condition.trim() && <p className="paper-condition">采购条件：{s.condition}</p>}{s.kind==='product'&&s.image&&<img className="group-product-image" src={s.image} alt={s.name}/> }<PaperTable s={s} q={q} />{s.fees.filter(f => f.name || f.amount).map(f => <div className="paper-fee" key={f.id}><span>{f.name || '未命名费用'}（另收）</span><b>{f.amount ? money(f.amount,q.currency) : '—'} {q.currency}</b></div>)}{s.discount && <div className="paper-fee"><span>折扣金额</span><b>− {money(s.discount,q.currency)} {q.currency}</b></div>}{q.mode === 'order' && s.aggregateTiers!==false && <div className="paper-total"><span>{schemeTotalLabel(s,multiple)}</span><strong>{t.invalid ? '待补齐价格' : money(t.total,q.currency)} <small>{q.currency}</small></strong></div>}{s.extras.some(f => f.value.trim()) && <div className="paper-scheme-extras"><PaperExtras fields={s.extras} /></div>}</div>; })}</div>;
  const terms = <div key="terms" className="paper-section paper-terms"><h3 className="paper-section-bar">三、条款与说明</h3>{q.sharedTerms!==undefined?<ol>{q.sharedTerms.filter(t=>t.text.trim()).map(t=><li className="pre-wrap" key={t.id}>{t.text}</li>)}</ol>:q.schemes.map((s,i)=><div key={s.id}>{multiple&&<b>{s.name||`报价方案 ${i+1}`}</b>}<ol>{termLines(s).map((line,n)=><li key={n}>{line}</li>)}</ol></div>)}</div>;
  const sections: Record<string,ReactNode> = { 公司抬头:header, 客户与报价信息:info, 产品报价方案:products, 条款与说明:terms, 页脚:<div key="footer" className="paper-footer"><span>{q.number} ｜ {q.currency}</span><span>页面预览 · 非正式报价文件</span></div> };
  return <article className={`quote-paper ${compact ? 'compact' : ''} ${q.template.paper === 'landscape' ? 'landscape' : ''}`} style={{ '--paper-accent': q.template.id === 'dongming' && q.template.accent === '#245897' ? '#194D85' : q.template.accent } as React.CSSProperties}>{q.template.sections.map(section => sections[section])}</article>;
}

function PreviewRoute() {
  const { id } = useParams(); const { data, setData } = useStore(); const q = data.quotes.find(x => x.id === id);
  if (!q) return <NotFound />;
  return <QuotePreview key={`${q.id}:${q.revision}`} quote={q} onGenerated={revision => setData(d => ({ ...d, quotes: d.quotes.map(x => x.id === q.id && x.revision === revision ? { ...x, previewRevision: revision } : x) }))} />;
}

function QuotePreview({quote: q, onGenerated}: {quote: Quote; onGenerated: (revision: number) => void}) {
  const navigate = useNavigate(); const [language, setLanguage] = useState('zh'); const [visitedVietnamese, setVisitedVietnamese] = useState(false);
  const errors = quoteErrors(q);
  return <div className="page preview-page"><div className="page-heading"><div><Link className="back-link" to={`/quotes/${q.id}/edit`}><ArrowLeft />返回填写</Link><h1>确认报价预览</h1><p>{q.number} <span className="separator">/</span> {q.schemes.length} 组报价 · {q.currency}</p></div><Btn onClick={() => navigate(`/quotes/${q.id}/edit`)}><NotePencil size={17} />继续修改</Btn></div><div className="preview-toolbar"><div className="tabs"><button className={language === 'zh' ? 'active' : ''} onClick={() => setLanguage('zh')}>中文版</button><button className={language === 'vi' ? 'active' : ''} onClick={() => {setVisitedVietnamese(true);setLanguage('vi');}}>越南语版</button></div><span>实际 PDF 预览与下载</span></div>{errors.length ? <div className="validation"><strong>当前内容需要补充后才能预览</strong><ul>{errors.map(e => <li key={e}>{e}</li>)}</ul><Btn primary onClick={() => navigate(`/quotes/${q.id}/edit`)}>返回补充</Btn></div> : <><div hidden={language !== 'zh'}><SavedPdf quote={q} onGenerated={onGenerated} /></div>{visitedVietnamese && <div hidden={language !== 'vi'}><TranslationPreview quote={q} /></div>}</>}</div>;
}

function TemplateEditorRoute() {
  const {id}=useParams();const {data,setData,flush,notify}=useStore();
  if(id!=='dongming')return <div className="page"><Empty title="当前只提供东明玻璃模板"><p>旧版模板仍随历史报价保留。此处不再编辑或新建其他版式。</p><Link className="btn primary" to="/templates">返回模板管理</Link></Empty></div>;
  const base=data.templateDrafts?.find(t=>t.id===id)??data.templates.find(t=>t.id===id);
  return base ? <TemplateEditor key={base.id} base={base} data={data} setData={setData} flush={flush} notify={notify}/> : <NotFound/>;
}

function Settings() {
  const {data,setData,flush}=useStore();
  const [section,setSection]=useState('company');
  const sections=[['company','公司资料'],['documents','单证资料'],['terms','常用条款'],['members','成员'],['translation','翻译服务']];
  return <div className="page settings-page"><div className="page-heading"><h1>设置</h1></div><div className="settings-layout"><nav className="settings-nav" aria-label="设置分类">{sections.map(([id,label])=><button key={id} aria-pressed={section===id} onClick={()=>setSection(id)}>{label}</button>)}</nav><div className="settings-section">
    <div hidden={section!=='company'}><CompanyDefaultsEditor company={data.company} onDraftChange={()=>{}} onSave={async company=>{setData(d=>({...d,company}));return await flush();}}/></div>
    <div hidden={section!=='documents'}><DocumentSettingsEditor settings={documentSettings(data)} onSave={async settings=>{setData(d=>({...d,documentSettings:settings}));return await flush();}}/></div>
    <div hidden={section!=='terms'}><CommonTermsSettings terms={data.commonTerms??[]} onSave={async terms=>{setData(d=>({...d,commonTerms:terms}));return await flush();}}/></div>
    <div hidden={section!=='members'}><Members/></div><div hidden={section!=='translation'}><TranslationSettings/></div>
  </div></div></div>;
}

function HistoryRoute() { const { id } = useParams(); const { data } = useStore(); const q = data.quotes.find(x => x.id === id); return q ? <div className="page"><Link className="back-link" to={`${documentPath(q)}/edit`}><ArrowLeft />{q.docType?`返回当前${docTypeNames[q.docType]}`:'返回当前报价'}</Link><h1>历史 PDF</h1><p>{q.number || "未填写编号"} · 修改当前报价不会改变已生成文件。</p><PdfHistory quoteId={q.id} /></div> : <NotFound />; }

function SavedPdf({quote, onGenerated}: {quote: Quote; onGenerated: (revision: number) => void}) {
  const {flush} = useStore(); const [ready, setReady] = useState(false); const [error, setError] = useState(false); const [attempt, setAttempt] = useState(0);
  useEffect(() => { let active = true; setReady(false); setError(false); void flush().then(ok => {if (active) {setReady(ok);setError(!ok);}}); return () => {active=false;}; }, [quote.id, quote.revision, attempt]);
  if (!ready) return <div className="persistence-panel" role="status"><h2>{error ? '请先完成报价保存' : '正在确认报价已保存'}</h2><p>{error ? '保存失败或有更新时，先在上方恢复内容，再生成当前 PDF。' : '保存完成后，自动生成当前 PDF。'}</p>{error && <button className="btn" onClick={() => setAttempt(x=>x+1)}>保存并继续预览</button>}<PdfHistory quoteId={quote.id} /></div>;
  return <PdfPreview quote={quote} onGenerated={onGenerated} />;
}

function DocumentList() {
  const {type:raw}=useParams();const type=docTypeFromPath(raw);const {data}=useStore();const navigate=useNavigate();const [search,setSearch]=useState('');
  if(!type)return <NotFound/>;
  const docs=data.quotes.filter(q=>q.docType===type).filter(q=>`${q.number} ${q.customer} ${q.schemes.flatMap(s=>s.products.map(p=>p.name)).join(' ')}`.toLowerCase().includes(search.toLowerCase()));
  return <div className="page"><div className="page-heading"><div><h1>{docTypeNames[type]}</h1></div><Btn primary onClick={()=>navigate(`/documents/${type}/new`)}><Plus size={18}/>新建{docTypeNames[type]}</Btn></div><section className="record-panel"><div className="table-toolbar"><span/><label className="search"><MagnifyingGlass size={18}/><input aria-label={`搜索${docTypeNames[type]}`} value={search} onChange={e=>setSearch(e.target.value)} placeholder="搜索编号、客户或产品"/></label></div><div className="table-overflow"><table className="records"><thead><tr><th>{docNumberLabels[type]}</th><th>{type==='proforma'?'买方':type==='contract'?'乙方':'收货人'}{type!=='contract'&&' / 产品'}</th><th>{type==='packing'?'箱数':type==='contract'?'签订地点':'金额'}</th><th>状态</th><th>日期</th><th>操作</th></tr></thead><tbody>{docs.map(q=>{const t=totals(q.schemes[0],q.currency);return <tr key={q.id}><td><Link className="quote-title" to={`${documentPath(q)}/edit`}><span className="file-icon"><Receipt size={22}/></span><span><strong>{q.number||'未填写编号'}</strong></span></Link></td><td><strong>{q.customer||'未填写'}</strong><div className="muted">{[...new Set(q.schemes[0].products.map(p=>p.name).filter(Boolean))].join('、')}</div></td><td className="mono">{type==='contract'?q.doc?.place||'—':type==='packing'?`${packingSummary(q).totals.cartons} 箱`:t.invalid?'—':`${money(t.total,q.currency)} ${q.currency}`}</td><td><Badge color={q.previewRevision===q.revision?'green':''}>{q.previewRevision===q.revision?'已预览':'草稿'}</Badge></td><td className="mono">{q.date}</td><td><div className="row-actions"><Btn quiet onClick={()=>navigate(`${documentPath(q)}/edit`)}>继续编辑</Btn><Btn quiet onClick={()=>navigate(`${documentPath(q)}/history`)}>历史 PDF</Btn></div></td></tr>;})}</tbody></table></div>{!docs.length&&<Empty title={search?'没有找到记录':`还没有${docTypeNames[type]}`}/>}<div className="table-footer">共 {docs.length} 份</div></section></div>;
}

function NewDocumentRoute() {
  const {type:raw}=useParams();const type=docTypeFromPath(raw);const {data,setData}=useStore();const navigate=useNavigate();const started=useRef(false);
  const template=data.templates.find(t=>t.id==='dongming'&&t.status==='published')??data.templates.find(t=>t.status==='published');
  useEffect(()=>{if(started.current||!template||!type)return;started.current=true;const q=createDocument(type,template,data);setData(d=>({...d,quotes:[q,...d.quotes]}));navigate(`${documentPath(q)}/edit`,{replace:true});},[template,type]);
  if(!type)return <NotFound/>;
  return template?<div className="page" role="status">正在新建…</div>:<div className="page"><Empty title="还没有可用模板"><Link className="btn" to="/templates">查看模板</Link></Empty></div>;
}

function DocumentEditorRoute() { const {type,id}=useParams();const {data}=useStore();const q=data.quotes.find(x=>x.id===id&&x.docType===docTypeFromPath(type));return q&&q.doc?<DocumentEditor key={q.id} q={q}/>:<NotFound/>; }

const bankLabels:Record<keyof BankInfo,string>={beneficiary:'收款人户名',account:'银行账号',bank:'开户银行',swift:'SWIFT',bankAddress:'银行地址'};
const sectionTitles:Record<DocType,[string,string,string]>={proforma:['买方与交易信息','产品明细','付款与备注'],commercial:['收货人与发票信息','产品明细','付款与备注'],packing:['收货人与装运信息','装箱明细','备注'],contract:['合同信息与双方','条款空白项','']};
function DocumentEditor({q}:{q:Quote}) {
  const {setData,updateQuote,saveState}=useStore();
  const [ready,setReady]=useState<ReadyPdf|null>(null);
  const translationDirty=useHasUnsavedChanges();
  useEffect(()=>{if(ready?.revision===q.revision&&q.previewRevision!==q.revision)setData(d=>({...d,quotes:d.quotes.map(x=>x.id===q.id&&x.revision===ready.revision?{...x,previewRevision:x.revision}:x)}));},[ready?.revision,q.previewRevision,q.revision]);
  const type=q.docType!;const d=q.doc!;const s=q.schemes[0];const name=docTypeNames[type];const titles=sectionTitles[type];
  const party=type==='proforma'?'买方':'收货人';
  const edit=(fn:(q:Quote)=>void)=>updateQuote(q.id,fn);
  const editDoc=(fn:(d:TradeDocument)=>void)=>edit(x=>fn(x.doc!));
  const docInput=(label:string,key:'validUntil'|'incoterm'|'payment'|'leadTime'|'reference'|'origin'|'transport'|'loadingPlace'|'destination'|'vehicle'|'shipDate',extra:{type?:string;placeholder?:string}={})=>d[key]!==undefined&&<Input label={label} type={extra.type} placeholder={extra.placeholder} value={d[key]!} onChange={v=>editDoc(x=>{x[key]=v;})}/>;
  const current=ready?.revision===q.revision&&saveState==='已保存'?ready:null;
  return <div className="quote-workbench">
    <header className="workbench-heading"><div className="workbench-title"><Link to={`/documents/${type}`} aria-label={`返回${name}列表`}><ArrowLeft size={20}/></Link><h1>{q.number||`新建${name}`}</h1><Badge>{q.previewRevision===q.revision?'已预览':'草稿'}</Badge><span className={saveState==='已保存'?'saved-label':'pending-label'} role="status">{saveState}</span></div><div className="row-actions"><GenerateButton q={q}/><Link className="btn quiet" to={`${documentPath(q)}/history`}>历史 PDF</Link>{current?<a className="btn primary" href={current.pdf.downloadUrl} download={current.pdf.filename}>下载{type==='contract'?'中越对照':current.language==='vi'?'越南语':'中文'} PDF</a>:<button className="btn primary" disabled title="等待当前内容保存并完成预览">下载 PDF</button>}</div></header>
    <SplitWorkspace editor={<>{translationDirty&&<p className="translation-edit-notice" role="status">右侧有未保存的译文，请先保存或取消修改。</p>}<fieldset className="quote-edit-fields" disabled={translationDirty}>{type==='contract'?<ContractFields q={q} edit={edit}/>:<>
      <section id="quote-region-客户与报价信息" className="quote-region workbench-info" aria-label={titles[0]}>
        <h2 className="quote-region-title">一、{titles[0]}</h2>
        <div className="quote-info-columns"><div>
          <Input label={`${party}名称`} value={q.customer} onChange={v=>edit(x=>x.customer=v)} required/>
          <Input label={`${party}地址`} value={d.buyerAddress} onChange={v=>editDoc(x=>x.buyerAddress=v)}/>
          <Input label="联系人" value={q.customerContact} onChange={v=>edit(x=>x.customerContact=v)}/>
          <Input label="电话" value={q.phone} onChange={v=>edit(x=>x.phone=v)}/>
          <Input label="税号 / 注册号" value={d.buyerRegistration} onChange={v=>editDoc(x=>x.buyerRegistration=v)}/>
        </div><div>
          <Input label={docNumberLabels[type]} value={q.number} onChange={v=>edit(x=>x.number=v)} required/>
          <Input label="单据日期" type="date" value={q.date} onChange={v=>edit(x=>x.date=v)} required/>
          {docInput(type==='packing'?'发票号':'合同号 / PI 号','reference')}
          {docInput('有效期至','validUntil',{type:'date'})}
          {type!=='packing'&&<Select label="币种" value={q.currency} onChange={v=>edit(x=>x.currency=v)}>{Object.entries(currencyNames).map(([code,label])=><option key={code} value={code}>{label}</option>)}</Select>}
          {docInput('贸易术语','incoterm',{placeholder:'如 FOB 天津'})}
          {docInput('付款方式','payment')}
          {docInput('交货期','leadTime')}
          {docInput('原产地','origin')}
        </div></div>
        {d.transport!==undefined&&<><h3 className="document-subtitle">运输信息</h3><div className="form-grid two">
          {docInput('运输方式','transport')}{docInput('起运地','loadingPlace')}{docInput('目的地','destination')}{docInput('车牌号 / 船名航次','vehicle')}{docInput('发货日期','shipDate',{type:'date'})}
        </div><Textarea label="唛头" value={d.marks??''} onChange={v=>editDoc(x=>x.marks=v)} rows={3}/></>}
        <p className="document-seller">{type==='packing'?'发货人':'卖方'}：{q.company.name||'未设置'}（在基础设置 · 单证资料中修改，只影响新建单证）</p>
      </section>
      <section id="quote-region-产品报价方案" className="quote-region" aria-label={titles[1]}>
        <h2 className="quote-region-title">二、{titles[1]}</h2>
        {type==='packing'?<PackingTable q={q} onEdit={fn=>edit(x=>fn(x.schemes[0]))}/>:<>
          <label className="check-field"><input type="checkbox" checked={!!d.showImages} onChange={e=>editDoc(x=>x.showImages=e.target.checked)}/>PDF 显示产品图片</label>
          <WorkbenchGroup s={s} q={q} index={0} addLabel="添加产品" onEdit={fn=>edit(x=>fn(x.schemes[0]))}/>
        </>}
      </section>
      <section className="quote-region" aria-label={titles[2]}>
        <h2 className="quote-region-title">三、{titles[2]}</h2>
        {d.bank&&<div className="form-grid two document-bank">{(Object.keys(bankLabels) as (keyof BankInfo)[]).map(k=><Input key={k} label={bankLabels[k]} value={d.bank![k]} onChange={v=>editDoc(x=>x.bank![k]=v)}/>)}</div>}
        <NumberedTerms items={q.sharedTerms??[]} onChange={items=>edit(x=>x.sharedTerms=items)}/>
      </section>
    </>}</fieldset></>} preview={<LiveQuotePreview title={`${name}预览`} bilingual={type==='contract'} quote={q} saved={saveState==='已保存'} onReady={setReady} onLocate={locateIssue}/>}/>
  </div>;
}

const packingInputs:[keyof PackingInfo,string][]=[['packing','包装'],['perCarton','每箱数量'],['netPerCarton','每箱净重 KG'],['grossPerCarton','每箱毛重 KG'],['length','长 cm'],['width','宽 cm'],['height','高 cm']];
const packingTotals:[ 'cartons'|'netWeight'|'grossWeight'|'volume',string][]=[['cartons','箱数'],['netWeight','净重 KG'],['grossWeight','毛重 KG'],['volume','体积 CBM']];
function PackingTable({q,onEdit}:{q:Quote;onEdit:(fn:(s:Scheme)=>void)=>void}) {
  const s=q.schemes[0];const summary=packingSummary(q);
  const editRow=(id:string,fn:(p:Product)=>void)=>onEdit(sc=>{const p=sc.products.find(p=>p.id===id);if(p){p.packing??=emptyPacking();fn(p);}});
  const numeric=(value:string,set:(v:string)=>void)=>({inputMode:'decimal' as const,value,onChange:(e:React.ChangeEvent<HTMLInputElement>)=>set(e.target.value),onBlur:(e:React.FocusEvent<HTMLInputElement>)=>{const v=normalizeNumericInput(e.target.value);if(v!==value)set(v);}});
  return <div className="document-entry">
    <p className="table-order-hint">箱数、重量和体积按每箱数据自动计算；需要时直接填写覆盖，清空恢复自动计算。</p>
    <div className="workbench-table-scroll"><table className="entry-table packing-entry"><thead><tr><th>品名</th><th>型号</th><th>规格</th><th className="numeric">数量</th><th>单位</th>{packingInputs.map(([k,l])=><th key={k} className={k==='packing'?'':'numeric'}>{l}</th>)}{packingTotals.map(([k,l])=><th key={k} className="numeric">{l}</th>)}<th/></tr></thead><tbody>
      {s.products.map((p,i)=>{const k=p.packing??emptyPacking();const row=packingRow(p);const label=(l:string)=>`第 ${i+1} 行${l}`;return <tr key={p.id} data-row-id={p.id}>
        <td data-field="name"><input aria-label={label('品名')} value={p.name} onChange={e=>editRow(p.id,x=>x.name=e.target.value)}/></td>
        <td data-field="model"><input aria-label={label('型号')} value={p.model} onChange={e=>editRow(p.id,x=>x.model=e.target.value)}/></td>
        <td data-field="spec"><input aria-label={label('规格')} value={p.spec} onChange={e=>editRow(p.id,x=>x.spec=e.target.value)}/></td>
        <td data-field="quantity" className="numeric"><input aria-label={label('数量')} {...numeric(p.quantity,v=>editRow(p.id,x=>x.quantity=v))}/></td>
        <td data-field="unit"><input aria-label={label('单位')} value={p.unit} onChange={e=>editRow(p.id,x=>x.unit=e.target.value)}/></td>
        {packingInputs.map(([key,l])=><td key={key} data-field={key} className={key==='packing'?'':'numeric'}>{key==='packing'?<input aria-label={label(l)} list="packing-kinds" value={k.packing} onChange={e=>editRow(p.id,x=>x.packing!.packing=e.target.value)}/>:<input aria-label={label(l)} {...numeric(k[key],v=>editRow(p.id,x=>x.packing![key]=v))}/>}</td>)}
        {packingTotals.map(([key,l])=><td key={key} data-field={key} className="numeric"><input aria-label={label(l)} placeholder={formatMeasure(row.auto[key],key)||'—'} {...numeric(k[key],v=>editRow(p.id,x=>x.packing![key]=v))}/></td>)}
        <td className="entry-row-actions"><div className="row-actions"><IconBtn label={`复制第 ${i+1} 行`} onClick={()=>onEdit(sc=>sc.products.splice(i+1,0,{...structuredClone(p),id:uid()}))}><Copy size={14}/></IconBtn><IconBtn label={`移除第 ${i+1} 行`} disabled={s.products.length===1} onClick={()=>onEdit(sc=>sc.products=sc.products.filter(x=>x.id!==p.id))}><Trash size={14}/></IconBtn></div></td>
      </tr>;})}
    </tbody><tfoot><tr><td colSpan={3}><b>合计</b></td><td className="numeric" colSpan={2}>{summary.totals.quantity||'—'}</td><td colSpan={packingInputs.length}/>{packingTotals.map(([key])=><td key={key} className="numeric"><strong>{summary.totals[key]}</strong></td>)}<td/></tr></tfoot></table></div>
    <datalist id="packing-kinds"><option value="纸箱"/><option value="木箱"/><option value="托盘"/></datalist>
    <div className="entry-table-bottom"><Btn quiet onClick={()=>onEdit(sc=>sc.products.push(packingProduct()))}><Plus size={16}/>添加产品</Btn></div>
  </div>;
}

const contractTip='请填写所有空白项，并由中越贸易律师核实中国出口与越南本地供货涉及的主体资格、税费、适用法律及争议解决条款。此模板为商务草案，不替代法律意见。';
function ContractFields({q,edit}:{q:Quote;edit:(fn:(q:Quote)=>void)=>void}) {
  const d=q.doc!;const editDoc=(fn:(d:TradeDocument)=>void)=>edit(x=>fn(x.doc!));
  const blank=(label:string,key:'place'|'latePolicy'|'law'|'forum',rows=0)=>{
    const known=d.knownVi?.find(t=>t.zh===(d[key]??'').trim());
    return <div key={key}>{rows?<Textarea label={label} rows={rows} value={d[key]??''} onChange={v=>editDoc(x=>{x[key]=v;})}/>:<Input label={label} required value={d[key]??''} onChange={v=>editDoc(x=>{x[key]=v;})}/>}{known&&<small className="known-vi">越南文（已确认）：{known.vi}</small>}</div>;
  };
  return <>
    <section id="quote-region-客户与报价信息" className="quote-region workbench-info" aria-label="合同信息与双方">
      <h2 className="quote-region-title">一、合同信息与双方</h2>
      <div className="quote-info-columns"><div>
        <Input label="合同编号" value={q.number} onChange={v=>edit(x=>x.number=v)} required/>
        <Input label="签订日期" type="date" value={q.date} onChange={v=>edit(x=>x.date=v)} required/>
      </div><div>
        {blank('签订地点','place')}
        <Select label="结算币种" value={q.currency} onChange={v=>edit(x=>x.currency=v)}>{Object.entries(currencyNames).map(([code,label])=><option key={code} value={code}>{label}</option>)}</Select>
      </div></div>
      <p className="document-seller">甲方（卖方）：{q.company.name||'未设置'}{d.sellerRegistration&&` · ${d.sellerRegistration}`}（在基础设置 · 单证资料中修改，只影响新建单证）</p>
      <h3 className="document-subtitle">乙方（买方）</h3>
      <div className="form-grid two">
        <Input label="乙方名称" value={q.customer} onChange={v=>edit(x=>x.customer=v)} required/>
        <Input label="注册地址" value={d.buyerAddress} onChange={v=>editDoc(x=>x.buyerAddress=v)}/>
        <Input label="企业注册号 / 税号" value={d.buyerRegistration} onChange={v=>editDoc(x=>x.buyerRegistration=v)}/>
        <Input label="联系人" value={q.customerContact} onChange={v=>edit(x=>x.customerContact=v)}/>
        <Input label="电话" value={q.phone} onChange={v=>edit(x=>x.phone=v)}/>
      </div>
    </section>
    <section className="quote-region" aria-label="条款空白项">
      <h2 className="quote-region-title">二、条款空白项</h2>
      <p className="region-help">条款正文按合同模板固定，这里只填写空白处。</p>
      <div className="form-grid two">
        <Input label="预付款比例 %" required value={d.prepayment??''} onChange={v=>editDoc(x=>{x.prepayment=v;})}/>
        <Input label="余款比例 %" required value={d.balance??''} onChange={v=>editDoc(x=>{x.balance=v;})}/>
        <Input label="验收工作日" required value={d.inspectionDays??''} onChange={v=>editDoc(x=>{x.inspectionDays=v;})}/>
      </div>
      {blank('逾期付款、逾期交货的处理方式','latePolicy',2)}
      {blank('适用法律','law')}
      {blank('争议处理机构 / 法院','forum')}
      <Textarea label="补充条款（选填）" rows={3} value={d.supplement??''} onChange={v=>editDoc(x=>{x.supplement=v;})}/>
      <p className="contract-note"><b>签署提示：</b>{contractTip}</p>
    </section>
  </>;
}

// Any quote or document can start another document; quotes choose which rows become the order.
function GenerateButton({q}:{q:Quote}) {
  const {data,setData}=useStore();
  const [open,setOpen]=useState(false);
  const targets=docTypes.filter(t=>t!==q.docType);
  const [selected,setSelected]=useState<DocType[]>(targets);
  const [made,setMade]=useState<Quote[]>([]);
  const rowsSelectable=!q.docType&&selected.some(t=>t!=='contract');
  // Quantity tiers are alternatives, so only a single-row quote is preselected.
  const defaultRows=()=>{const all=q.schemes.flatMap(sc=>sc.products.map(p=>p.id));return all.length===1?all:[];};
  const [rows,setRows]=useState<string[]>(defaultRows);
  const template=data.templates.find(t=>t.id==='dongming'&&t.status==='published')??data.templates.find(t=>t.status==='published');
  const toggle=(ids:string[],on:boolean)=>setRows(r=>on?[...new Set([...r,...ids])]:r.filter(id=>!ids.includes(id)));
  function generate(){if(!template)return;const docs=generateDocuments(q,selected,template,data,rowsSelectable?rows:undefined);setData(d=>({...d,quotes:[...docs,...d.quotes]}));setMade(docs);}
  return <><Btn quiet onClick={()=>{setRows(defaultRows());setSelected(targets);setMade([]);setOpen(true);}}>生成单证</Btn>{open&&<Modal title="生成单证" subtitle={made.length?'已生成以下单证，可以直接打开核对。':'勾选要生成的单证，可以多选。客户、币种和产品等内容会复制过去，之后各自修改。'} onClose={()=>setOpen(false)} wide={rowsSelectable&&!made.length}>
    {made.length?<><ul className="generated-list">{made.map(d=><li key={d.id}><Link to={`${documentPath(d)}/edit`} onClick={()=>setOpen(false)}>{docTypeNames[d.docType!]} · {d.number}</Link></li>)}</ul>
      <div className="modal-actions"><Btn primary onClick={()=>setOpen(false)}>完成</Btn></div></>:<>
    <div className="choice-row" role="group" aria-label="生成类型">{targets.map(t=><label key={t}><input type="checkbox" checked={selected.includes(t)} onChange={e=>setSelected(s=>e.target.checked?[...s,t]:s.filter(x=>x!==t))}/>{docTypeNames[t]}</label>)}</div>
    {rowsSelectable&&<div className="generate-rows"><p className="region-help">勾选要放进单证的产品行，多个方案的行会合并成一张订单。合同不含产品，不受影响。</p>
      {q.schemes.map((sc,si)=>{const ids=sc.products.map(p=>p.id);return <fieldset key={sc.id}><legend><label><input type="checkbox" checked={ids.every(id=>rows.includes(id))} onChange={e=>toggle(ids,e.target.checked)}/>{sc.name.trim()||sc.products[0]?.name.trim()||`第 ${si+1} 款产品`}</label></legend>
        {sc.products.map((p,pi)=><label key={p.id} className="check-field"><input type="checkbox" checked={rows.includes(p.id)} onChange={e=>toggle([p.id],e.target.checked)}/>{`${pi+1}. ${p.name||'未填写产品'}${p.spec?` · ${p.spec.split('\n')[0]}`:''}${p.quantity?` · ${p.quantity} ${p.unit}`:''}${p.price?` · ${p.price} ${q.currency}`:''}`}</label>)}
      </fieldset>;})}</div>}
    {!template&&<p className="validation">还没有可用模板，无法生成。</p>}
    <div className="modal-actions"><Btn onClick={()=>setOpen(false)}>取消</Btn><Btn primary disabled={!template||!selected.length||(rowsSelectable&&!rows.length)} onClick={generate}>{selected.length?`生成 ${selected.length} 份单证`:'请选择单证'}</Btn></div></>}
  </Modal>}</>;
}

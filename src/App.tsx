import {setPdfLayout} from './pdf-client';
import {TemplateSettings} from './TemplateSettings';
import {readableError} from './ui-errors';
import {useConfirmDiscard} from './UnsavedChanges';
import {DocumentSettingsEditor} from './DocumentSettings';
import {documentSettings, orderPath} from './documents';
import {CurrentOrderRoute, NewOrderRoute, OrderRoute, RecordsPage, currentOrderId, documentSections, linkedSections, orderProblems} from './OrderWizard';
import {TranslationSettings} from './TranslationPreview';
import {AccountGate, Members, useSession} from './Accounts';
import {Empty} from './ui';
import {Store, useStore} from './store-context';
import {PersistenceUI, usePersistence} from './PersistenceUI';
import {PdfHistory} from './PdfHistory';
import {useEffect, useState, type ReactNode} from 'react';
import {Link, NavLink, Navigate, Route, Routes, useParams, useLocation} from 'react-router-dom';
import {ArrowLeft, CheckCircle, FileText, GearSix, Plus, Receipt} from '@phosphor-icons/react';
import {company as initialCompany, type Quote} from './domain';

function ScrollReset() { const { pathname } = useLocation(); useEffect(() => { window.scrollTo(0, 0); }, [pathname]); return null; }

export default function App() { return <AccountGate><WorkspaceApp /></AccountGate>; }

function WorkspaceApp() {
  const {user,openAccess,logout}=useSession();
  const confirmDiscard=useConfirmDiscard();
  const { store, data: savedData, setData, saveState, flush } = usePersistence();
  store.quotesOnly = user.role === "member";
  const data = savedData || { version: 1 as const, company: initialCompany, templates: [], quotes: [] };
  setPdfLayout(data.documentSettings?.layout);
  const [toast, setToast] = useState('');
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 4200); return () => clearTimeout(t); }, [toast]);
  const updateQuote = (id: string, fn: (q: Quote) => void) => setData(d => { const next = structuredClone(d); const q = next.quotes.find(x => x.id === id); if (q) { fn(q); q.revision++; q.updated = new Date().toISOString(); } return next; });
  return <Store.Provider value={{ data, setData, updateQuote, saveState, flush, notify: setToast }}><ScrollReset /><div className="app-shell workbench-shell"><a className="skip-link" href="#main-content">跳到主要内容</a><OrderSidebar>{!openAccess && <div className="account-menu"><span>{user.name}</span><button className="btn quiet" onClick={async()=>{if(!(await confirmDiscard()))return;if(await flush()){try{await logout();}catch(e){setToast(readableError(e instanceof Error?e.message:'','退出失败，请重试。'));}}else setToast('请先保存订单，再退出登录');}}>退出</button></div>}</OrderSidebar><main className="main-shell" id="main-content"><PersistenceUI store={store} canInitialize={user.role === "admin"} />{savedData && !['loading', 'load-failed'].includes(store.phase) && <Routes><Route path="/" element={<CurrentOrderRoute />} /><Route path="/records" element={<RecordsPage />} /><Route path="/quotes" element={<Navigate to="/records" replace />} /><Route path="/quotes/*" element={<Navigate to="/records" replace />} /><Route path="/orders" element={<Navigate to="/records" replace />} /><Route path="/orders/new" element={<NewOrderRoute />} /><Route path="/orders/:id/history" element={<HistoryRoute />} /><Route path="/orders/:id/:section" element={<OrderRoute />} /><Route path="/orders/:id" element={<OrderRoute />} /><Route path="/settings" element={<Settings />} /><Route path="*" element={<Navigate to="/" replace />} /></Routes>}</main>{toast && <div role="status" className="toast"><CheckCircle size={19} weight="fill" />{toast}</div>}</div></Store.Provider>;
}

function NotFound() { return <div className="page"><Empty title="没有找到这份记录"><Link className="btn primary" to="/records">返回订单记录</Link></Empty></div>; }

function Settings() {
  const {data,setData,flush}=useStore();
  const [section,setSection]=useState('templates');
  const {user,openAccess}=useSession();
  if(user.role !== 'admin') return <div className="page settings-page"><h1>设置</h1><TemplateSettings/></div>;
  const sections=[['templates','模板管理'],['documents','合同默认值'],...(openAccess?[]:[['members','成员']]),['translation','翻译服务']];
  return <div className="page settings-page"><div className="page-heading"><h1>设置</h1></div><div className="settings-layout"><nav className="settings-nav" aria-label="设置分类">{sections.map(([id,label])=><button key={id} aria-pressed={section===id} onClick={()=>setSection(id)}>{label}</button>)}</nav><div className="settings-section">
    <div hidden={section!=='templates'}><TemplateSettings/></div>
    <div hidden={section!=='documents'}><DocumentSettingsEditor settings={documentSettings(data)} onSave={async settings=>{setData(d=>({...d,documentSettings:{...documentSettings(d),contract:settings.contract}}));return await flush();}}/></div>
    {!openAccess && <div hidden={section!=='members'}><Members/></div>}<div hidden={section!=='translation'}><TranslationSettings/></div>
  </div></div></div>;
}

function HistoryRoute() { const { id } = useParams(); const { data } = useStore(); const q = data.quotes.find(x => x.id === id && x.docType === 'order'); return q ? <div className="page"><Link className="back-link" to={orderPath(q)}><ArrowLeft />返回订单</Link><h1>历史 PDF</h1><p>{q.number || "未填写编号"} · 修改订单不会改变已生成的文件。</p><PdfHistory quoteId={q.id} /></div> : <NotFound />; }

// New order and records come first; the current order's steps follow; settings sit at the bottom.
function OrderSidebar({children}: {children: ReactNode}) {
  const {data} = useStore(); const location = useLocation();
  const match = location.pathname.match(/^\/orders\/([^/]+)/);
  const id = match && match[1] !== 'new' ? match[1] : currentOrderId(data.quotes);
  const current = data.quotes.find(q => q.id === id && q.docType === 'order');
  const problems = current ? orderProblems(current) : new Map();
  const link = (section: string) => current ? `/orders/${current.id}/${section}` : '/orders/new';
  const count = (section: string) => { const n = problems.get(section as never) ?? 0; return n > 0 && section !== 'preview' ? <span className="nav-count" title={`还有 ${n} 项要填`}>{n}</span> : null; };
  return <aside className="app-sidebar"><Link className="app-wordmark" to="/">Trade Kit</Link>
    <Link className="btn primary sidebar-new" to="/orders/new"><Plus size={16}/>新建订单</Link>
    <nav aria-label="主导航">
      <NavLink to="/records"><Receipt size={16}/>订单记录</NavLink>
      {current && <><div className="sidebar-order"><small>当前订单</small><strong>{current.number}</strong>{current.customer && <span>{current.customer}</span>}</div>
      <div className="nav-group">订单联动</div>
      {linkedSections.map(([key, label], i) => <NavLink key={key} to={link(key)} className={key === 'buyer' && location.pathname.endsWith('/seller') ? 'active' : undefined}><span className="nav-step">{i + 1}</span>{label}{count(key)}</NavLink>)}
      <div className="nav-group">其他单证</div>
      {documentSections.map(([key, label]) => <NavLink key={key} to={link(key)}><FileText size={16}/>{label}{count(key)}</NavLink>)}</>}
      <NavLink className="nav-settings" to="/settings"><GearSix size={16}/>设置</NavLink>
    </nav>
    {children}</aside>;
}

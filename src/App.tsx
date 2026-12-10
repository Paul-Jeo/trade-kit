import {upgradeCompanyWorkspace} from './companies';
import {setPdfLayout} from './pdf-client';
import {TemplateSettings} from './TemplateSettings';
import {readableError} from './ui-errors';
import {useConfirmDiscard, useHasUnsavedChanges} from './UnsavedChanges';
import {orderLayoutIn, orderPath} from './documents';
import {CompanyContext, readCurrentCompany, resolveCurrentCompany, saveCurrentCompany, useCompany} from './current-company';
import {CompanyPicker, CompanySettings} from './CompanySettings';
import {companyOrders} from './order-records';
import {NewOrderRoute, OrderRoute, RecordsPage, currentOrderId, documentSections, linkedSections, orderProblems} from './OrderWizard';
import {TranslationSettings} from './TranslationPreview';
import {AccountGate, Members, useSession} from './Accounts';
import {Empty} from './ui';
import {Store, useStore} from './store-context';
import {hasScrollTarget, notification, shouldTriggerUndoShortcut, type Notify} from './ui-interactions';
import {PersistenceUI, usePersistence} from './PersistenceUI';
import {PdfHistory} from './PdfHistory';
import {Fragment, useEffect, useRef, useState, type ReactNode} from 'react';
import {Link, NavLink, Navigate, Route, Routes, useNavigate, useParams, useLocation} from 'react-router-dom';
import {AddressBook, ArrowLeft, Books, CheckCircle, Eye, EyeSlash, FileText, GearSix, Info, List, Plus, Receipt, SquaresFour, Translate, WarningCircle} from '@phosphor-icons/react';
import {ProductLibraryPage} from './ProductLibrary';
import {GlossaryPage} from './GlossaryPage';
import {phase2, phase3, phase4} from './features';
import {orderStage, stageDocs, stageProblems, type Stage} from './order-stage';
import {stageNames} from './OrderStage';
import {CustomerLibraryPage} from './CustomerLibrary';
import {OverviewPage} from './OverviewPage';
import {PublicSharePage} from './PublicSharePage';
import {PresentationModeProvider, usePresentationMode} from './presentation-mode';
import './library.css';
import {company as initialCompany, type Quote} from './domain';

function ScrollReset() {
  const location = useLocation();
  useEffect(() => { if (!hasScrollTarget(location)) window.scrollTo(0, 0); }, [location.pathname]);
  return null;
}

export default function App() {
  const location = useLocation();
  const shareMatch = location.pathname.match(/^\/share\/([a-f0-9]{48})$/);
  if (shareMatch) return <PublicSharePage token={shareMatch[1]} />;
  return (
    <PresentationModeProvider>
      <AccountGate><WorkspaceApp /></AccountGate>
    </PresentationModeProvider>
  );
}

function PresentationBanner() {
  const {clientMode, setClientMode} = usePresentationMode();
  if (!clientMode) return null;
  return (
    <div className="client-mode-banner" role="status">
      <span>对外展示模式已开启：内部备注、客户 CRM 分级、销售阶段与跟进记录已自动隐藏，适合直接给客户看屏。</span>
      <button type="button" className="btn" onClick={() => setClientMode(false)}>退出展示模式</button>
    </div>
  );
}

function WorkspaceApp() {
  const {user,openAccess,logout}=useSession();
  const confirmDiscard=useConfirmDiscard();
  const { store, data: savedData, setData: editData, saveState, flush } = usePersistence();
  store.quotesOnly = user.role === "member";
  const data = (savedData && upgradeCompanyWorkspace(savedData)) || { version: 1 as const, company: initialCompany, templates: [], quotes: [] };
  const setData: typeof editData = fn => editData(d => fn(user.role === 'admin' ? upgradeCompanyWorkspace(d) : d));
  setPdfLayout((q, view) => orderLayoutIn(data, q, view) === 'dongming' ? 'dongming' : 'formal');
  const navigate = useNavigate();
  const [companyId, setCompanyId] = useState(readCurrentCompany), [picking, setPicking] = useState(false);
  const {company, notice} = resolveCurrentCompany(data, companyId);
  const ready = !!savedData && !['loading', 'load-failed'].includes(store.phase);
  const [goHome, setGoHome] = useState(false); const hasUnsaved = useHasUnsavedChanges();
  useEffect(() => { if (!goHome || hasUnsaved) return; const t = setTimeout(() => { setGoHome(false); navigate('/'); }, 0); return () => clearTimeout(t); }, [goHome, hasUnsaved]);
  const choose = (id: string) => { saveCurrentCompany(id); setCompanyId(id); setPicking(false); setGoHome(true); };
  const switchCompany = async () => { if (await confirmDiscard()) setPicking(true); };
  const {clientMode} = usePresentationMode();
  const [toast, setToast] = useState<ReturnType<typeof notification> | null>(null);
  const notify: Notify = message => setToast(notification(message));
  useEffect(() => { if (clientMode) setToast(null); }, [clientMode]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(current => current === toast ? null : current), toast.duration);
    const onKeyDown = (event: KeyboardEvent) => {
      if (!toast.action || document.querySelector('[aria-modal="true"]')) return;
      if (!shouldTriggerUndoShortcut(event)) return;
      event.preventDefault();
      setToast(current => current === toast ? null : current);
      toast.action.run();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => { clearTimeout(timer); window.removeEventListener('keydown', onKeyDown); };
  }, [toast]);
  const location = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => { setMobileMenuOpen(false); }, [location.key, picking]);
  useEffect(() => {
    if (!mobileMenuOpen) return;
    const mobile = window.matchMedia('(max-width: 760px)');
    if (!mobile.matches) { setMobileMenuOpen(false); return; }
    const sidebar = document.getElementById('app-sidebar');
    sidebar?.querySelector<HTMLElement>('a, button')?.focus();
    const closeOnResize = () => { if (!mobile.matches) setMobileMenuOpen(false); };
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      if (event.key === 'Escape') { event.preventDefault(); setMobileMenuOpen(false); }
      if (event.key === 'Tab') {
        const items = sidebar?.querySelectorAll<HTMLElement>('a[href], button:enabled');
        if (!items?.length) return;
        const first = items[0], last = items[items.length - 1];
        if (!sidebar?.contains(document.activeElement) || document.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault(); (event.shiftKey ? last : first).focus();
        }
      }
    };
    mobile.addEventListener('change', closeOnResize);
    window.addEventListener('keydown', keydown);
    return () => {
      mobile.removeEventListener('change', closeOnResize);
      window.removeEventListener('keydown', keydown);
      if (mobile.matches && (sidebar?.contains(document.activeElement) || document.activeElement === document.body)) menuTrigger.current?.focus({preventScroll: true});
    };
  }, [mobileMenuOpen]);
  const updateQuote = (id: string, fn: (q: Quote) => void) => setData(d => { const next = structuredClone(d); const q = next.quotes.find(x => x.id === id); if (q) { fn(q); q.revision++; q.updated = new Date().toISOString(); } return next; });
  const ToastIcon = toast?.kind === 'error' ? WarningCircle : toast?.kind === 'info' ? Info : CheckCircle;
  const toastNode = toast && <div className="toast" data-kind={toast.kind}>
    <span role={toast.kind === 'error' ? 'alert' : 'status'}><ToastIcon size={19} weight="fill" aria-hidden/>{toast.text}</span>
    {toast.action && <button type="button" className="btn quiet" onClick={() => { setToast(null); toast.action?.run(); }}>{toast.action.label}</button>}
  </div>;
  const value = { data, setData, updateQuote, saveState, flush, notify };
  if (ready && (picking || !company)) return <Store.Provider value={value}><PersistenceUI store={store} canInitialize={user.role === "admin"} /><CompanyPicker notice={picking ? '' : notice} onChoose={choose} onCancel={picking && company ? () => setPicking(false) : undefined}/>{toastNode}</Store.Provider>;
  const accountMenu = !openAccess && <div className="account-menu"><span>{user.name}</span><button className="btn quiet" onClick={async()=>{if(!(await confirmDiscard()))return;if(await flush()){try{await logout();}catch(e){notify({text: readableError(e instanceof Error?e.message:'','退出失败，请重试。'), kind: 'error'});}}else notify({text: '请先保存订单，再退出登录', kind: 'error'});}}>退出</button></div>;
  return <Store.Provider value={value}><ScrollReset /><div className="app-shell workbench-shell">{!mobileMenuOpen && <a className="skip-link" href="#main-content">跳到主要内容</a>}{company ? <CompanyContext.Provider value={{company, switchCompany: () => void switchCompany()}}><OrderSidebar mobileOpen={mobileMenuOpen} onClose={() => setMobileMenuOpen(false)}>{accountMenu}</OrderSidebar>{mobileMenuOpen && <div className="sidebar-scrim" aria-hidden="true" onClick={() => setMobileMenuOpen(false)}/>}<main className="main-shell" id="main-content" inert={mobileMenuOpen}><PresentationBanner /><button ref={menuTrigger} type="button" className="btn mobile-menu-trigger" aria-controls="app-sidebar" aria-expanded={mobileMenuOpen} onClick={() => setMobileMenuOpen(true)}><List size={18} aria-hidden/>菜单</button><PersistenceUI store={store} canInitialize={user.role === "admin"} />{ready && <Routes><Route path="/" element={<OverviewPage />} /><Route path="/overview" element={<OverviewPage />} /><Route path="/records" element={<RecordsPage />} />{phase2.enabled && <><Route path="/library" element={<ProductLibraryPage />} /><Route path="/glossary" element={<GlossaryPage />} /></>}{phase3.enabled && <Route path="/customers" element={<CustomerLibraryPage />} />}<Route path="/quotes" element={<Navigate to="/records" replace />} /><Route path="/quotes/*" element={<Navigate to="/records" replace />} /><Route path="/orders" element={<Navigate to="/records" replace />} /><Route path="/orders/new" element={<NewOrderRoute />} /><Route path="/orders/:id/history" element={<HistoryRoute />} /><Route path="/orders/:id/:section" element={<OrderRoute />} /><Route path="/orders/:id" element={<OrderRoute />} /><Route path="/settings" element={<Settings />} /><Route path="*" element={<Navigate to="/" replace />} /></Routes>}</main></CompanyContext.Provider> : <main className="main-shell" id="main-content"><PersistenceUI store={store} canInitialize={user.role === "admin"} />{accountMenu}</main>}{toastNode}</div></Store.Provider>;
}

function NotFound() { return <div className="page"><Empty title="没有找到这份记录"><Link className="btn primary" to="/records">返回订单记录</Link></Empty></div>; }

function Settings() {
  const [section,setSection]=useState('companies');
  const {user,openAccess}=useSession();const {company}=useCompany();
  if(user.role !== 'admin') return <div className="page settings-page"><h1>设置</h1><TemplateSettings key={company.id}/></div>;
  const sections=[['companies','公司资料'],['templates','模板管理'],...(openAccess?[]:[['members','成员']]),['translation','翻译服务']];
  return <div className="page settings-page"><div className="page-heading"><h1>设置</h1></div><div className="settings-layout"><nav className="settings-nav" aria-label="设置分类">{sections.map(([id,label])=><button key={id} aria-pressed={section===id} onClick={()=>setSection(id)}>{label}</button>)}</nav><div className="settings-section">
    <div hidden={section!=='companies'}><CompanySettings currentId={company.id}/></div>
    <div hidden={section!=='templates'}><TemplateSettings key={company.id} onCompanyDetails={()=>setSection('companies')}/></div>
    {!openAccess && <div hidden={section!=='members'}><Members/></div>}<div hidden={section!=='translation'}><TranslationSettings/></div>
  </div></div></div>;
}

function HistoryRoute() { const { id } = useParams(); const { data } = useStore(); const q = data.quotes.find(x => x.id === id && x.docType === 'order'); return q ? <div className="page"><Link className="back-link" to={orderPath(q)}><ArrowLeft />返回订单</Link><h1>历史 PDF</h1><p>{q.number || "未填写编号"} · 修改订单不会改变已生成的文件。</p><PdfHistory quoteId={q.id} /></div> : <NotFound />; }

function OrderSidebar({children, mobileOpen, onClose}: {children: ReactNode; mobileOpen: boolean; onClose: () => void}) {
  const {data} = useStore(); const location = useLocation(); const {company, switchCompany} = useCompany();
  const {clientMode, toggleClientMode} = usePresentationMode();
  const match = location.pathname.match(/^\/orders\/([^/]+)/);
  const inOrderView = Boolean(match && match[1] !== 'new');
  const id = inOrderView ? match![1] : currentOrderId(companyOrders(data.quotes, company.id));
  const current = data.quotes.find(q => q.id === id && q.docType === 'order');
  const stage = phase4.enabled && current ? orderStage(current) : undefined;
  const problems = current ? stage ? stageProblems(current) : orderProblems(current) : new Map();
  const link = (section: string) => current ? `/orders/${current.id}/${section}` : '/orders/new';
  const count = (section: string) => { const n = problems.get(section as never) ?? 0; const later = stage && documentSections.some(([key]) => key === section) && !stageDocs[stage].includes(section as never); return n > 0 && section !== 'preview' && !later ? <span className="nav-count" title={`还有 ${n} 项要填`}>{n}</span> : null; };
  const docLink = ([key, label]: (typeof documentSections)[number]) => <NavLink key={key} to={link(key)}><FileText size={16}/>{label}{count(key)}</NavLink>;
  return <aside id="app-sidebar" className={`app-sidebar${mobileOpen ? ' is-open' : ''}`}>
    <Link className="app-wordmark" to="/">Trade Kit</Link>
    {mobileOpen && <button type="button" className="btn quiet" onClick={onClose}>关闭菜单</button>}
    <div className="sidebar-company"><small>当前公司</small><strong title={company.name}>{company.name}</strong><button type="button" className="btn quiet" onClick={switchCompany}>切换</button></div>
    <Link className="btn sidebar-new" to="/orders/new"><Plus size={16}/>新建订单</Link>
    <nav aria-label="主导航">
      <div className="nav-group nav-group-top">核心业务</div>
      <NavLink to="/" end><SquaresFour size={16}/>概览</NavLink>
      <NavLink to="/records"><Receipt size={16}/>订单与单证</NavLink>
      {phase3.enabled && !clientMode && <NavLink to="/customers"><AddressBook size={16}/>客户</NavLink>}
      {current && !inOrderView && (
        <Link className="sidebar-order sidebar-order-link" to={orderPath(current)}>
          <small>继续最近订单</small>
          <strong>{current.number}</strong>
          {current.customer && <span>{current.customer}</span>}
        </Link>
      )}
      {current && inOrderView && <><div className="sidebar-order"><small>当前订单</small><strong>{current.number}</strong>{current.customer && <span>{current.customer}</span>}</div>
      <div className="nav-group">订单联动</div>
      {linkedSections.map(([key, label], i) => <NavLink key={key} to={link(key)} className={key === 'buyer' && location.pathname.endsWith('/seller') ? 'active' : undefined}><span className="nav-step">{i + 1}</span>{label}{count(key)}</NavLink>)}
      {stage ? (['quote', 'deal', 'shipping'] as Stage[]).map(s => <Fragment key={s}>
        <div className={`nav-group${s === stage ? ' is-current' : ' is-later'}`}>{stageNames[s]}{s === stage && <span className="nav-stage-now">当前</span>}</div>
        {documentSections.filter(([key]) => stageDocs[s].includes(key as never)).map(docLink)}
      </Fragment>) : <><div className="nav-group">其他单证</div>{documentSections.map(docLink)}</>}</>}
      <div className="nav-group">资料与设置</div>
      {phase2.enabled && <><NavLink to="/library"><Books size={16}/>产品库</NavLink>
      <NavLink to="/glossary"><Translate size={16}/>术语和译法</NavLink></>}
      <NavLink className="nav-settings" to="/settings"><GearSix size={16}/>设置</NavLink>
    </nav>
    <div className="sidebar-footer">
      <button type="button" className={`presentation-toggle${clientMode ? ' is-on' : ''}`} aria-pressed={clientMode} onClick={toggleClientMode}>
        <span>{clientMode ? <EyeSlash size={15} aria-hidden /> : <Eye size={15} aria-hidden />}对外展示模式</span>
        <span className="presentation-state">{clientMode ? '开' : '关'}</span>
      </button>
      {children}
    </div>
  </aside>;
}

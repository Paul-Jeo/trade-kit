import {lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties} from 'react';
import {Link, Navigate, Route, Routes, useLocation, useNavigate, useParams} from 'react-router-dom';
import {ArrowLeft, CheckCircle, Info, WarningCircle} from '@phosphor-icons/react';
import {AccountGate, useSession} from './shared/Accounts';
import {DesktopTitlebar} from './shared/DesktopTitlebar';
import {isDesktopApp} from './shared/desktop-titlebar';
import {GlobalBotProvider} from './shared/GlobalBotContext';
import {
  clampGlobalBotWidth,
  loadGlobalBotLayout,
  saveGlobalBotLayout,
  type GlobalBotLayoutPrefs,
} from './shared/global-bot-layout';
import {ShellChromeProvider, useRegisterGlobalRightPanel, useRegisterShellSidebar, useShellChrome} from './shared/shell-chrome';
import {shouldTriggerBotSidebarShortcut} from './shared/ShellRightPanelToggle';
import {ErrorBoundary} from './shared/ErrorBoundary';
import {CompanyPicker} from './settings/CompanySettings';
import {PdfHistory} from './orders/PdfHistory';
import {PersistenceUI, usePersistence} from './app/PersistenceUI';
import {useConfirmDiscard, useHasUnsavedChanges} from './shared/UnsavedChanges';
import {AppTopbar} from './app/AppTopbar';
import {GlobalBotSidebar} from './app/GlobalBotSidebar';
import {OrderSidebar, useMobileMenu} from './app/OrderSidebar';
import {
  activePrimarySection,
  effectiveSidebarCollapsed,
  isAutoCollapsedRailRoute,
  readSidebarCollapsed,
  saveSidebarCollapsed,
  shellOffsetPx,
} from './app/navigation';
import {upgradeCompanyWorkspace} from './companies';
import {CompanyContext, readCurrentCompany, resolveCurrentCompany, saveCurrentCompany, useCompany} from './shared/current-company';
import {orderLayoutIn, orderPath} from './documents';
import {company as initialCompany, initialWorkspace, type Quote} from './domain';
import {phase2, phase3} from './features';
import {allDocumentIssues} from './orders/export';
import {editQuote} from './orders/interactions';
import {setPdfLayout} from './shared/pdf-client';
import {CrmProvider} from './shared/crm-store';
import {botDesktopClient} from './shared/bot-desktop-client';
import {botsSummaryStore} from './shared/bots-client';
import {subscribeWorkspaceMutations} from './shared/mutation-events';
import {Store, useStore} from './shared/store-context';
import {Empty} from './shared/ui';
import {readableError} from './shared/ui-errors';
import {hasScrollTarget, notification, shouldTriggerUndoShortcut, type Notify} from './shared/ui-interactions';

const PublicSharePage = lazy(() => import('./share/PublicSharePage').then(m => ({default: m.PublicSharePage})));
const OverviewPage = lazy(() => import('./overview/OverviewPage').then(m => ({default: m.OverviewPage})));
const ChatPage = lazy(() => import('./chat/ChatPage').then(m => ({default: m.ChatPage})));
const ProspectingPage = lazy(() => import('./prospecting/ProspectingPage').then(m => ({default: m.ProspectingPage})));
const RecordsPage = lazy(() => import('./orders/RecordsPage').then(m => ({default: m.RecordsPage})));
const ProductLibraryPage = lazy(() => import('./products/ProductLibrary').then(m => ({default: m.ProductLibraryPage})));
const GlossaryPage = lazy(() => import('./glossary/GlossaryPage').then(m => ({default: m.GlossaryPage})));
const KnowledgeBasePage = lazy(() => import('./kb/KnowledgeBasePage').then(m => ({default: m.KnowledgeBasePage})));
const TradeGuidePage = lazy(() => import('./trade-guide/TradeGuidePage').then(m => ({default: m.TradeGuidePage})));
const CustomerLibraryPage = lazy(() => import('./crm/CustomerLibrary').then(m => ({default: m.CustomerLibraryPage})));
const ItineraryPage = lazy(() => import('./itineraries/ItineraryPage').then(m => ({default: m.ItineraryPage})));
const BotsPage = lazy(() => import('./bots/BotsPage').then(m => ({default: m.BotsPage})));
const OrderPrefillReview = lazy(() => import('./bots/OrderPrefillReview').then(m => ({default: m.OrderPrefillReview})));
const NewOrderRoute = lazy(() => import('./orders/OrderWizard').then(m => ({default: m.NewOrderRoute})));
const OrderRoute = lazy(() => import('./orders/OrderWizard').then(m => ({default: m.OrderRoute})));
const TemplateSettings = lazy(() => import('./templates/TemplateSettings').then(m => ({default: m.TemplateSettings})));
const Settings = lazy(() => import('./app/Settings'));

function ScrollReset() {
  const location = useLocation();
  useEffect(() => { if (!hasScrollTarget(location)) window.scrollTo(0, 0); }, [location.pathname]);
  return null;
}

export default function App() {
  const desktop = isDesktopApp();
  const location = useLocation();
  const shareMatch = location.pathname.match(/^\/share\/([a-f0-9]{48})$/);
  return (
    <ShellChromeProvider>
      <div className={desktop ? 'desktop-frame has-desktop-titlebar' : 'desktop-frame'}>
        <DesktopTitlebar/>
        <ErrorBoundary scope="app" resetKey={location.pathname}>
          {shareMatch ? (
            <Suspense fallback={<main className="page" role="status">正在打开…</main>}>
              <PublicSharePage token={shareMatch[1]}/>
            </Suspense>
          ) : (
            <AccountGate>
              <WorkspaceApp/>
            </AccountGate>
          )}
        </ErrorBoundary>
      </div>
    </ShellChromeProvider>
  );
}

function OrderTemplatesPage() {
  const navigate = useNavigate();
  const {user} = useSession();
  const {company} = useCompany();
  const isAdmin = user.role === 'admin';
  return <div className="page settings-page">
    <div className="settings-section">
      <TemplateSettings
        key={company.id}
        onCompanyDetails={isAdmin ? () => navigate('/settings?section=companies') : undefined}
      />
    </div>
  </div>;
}

function HistoryRoute() {
  const {id} = useParams();
  const {data} = useStore();
  const q = data.quotes.find(x => x.id === id && x.docType === 'order');
  if (!q) return <div className="page"><Empty title="没有找到这份记录"><Link className="btn primary" to="/records">返回订单记录</Link></Empty></div>;
  return <div className="page">
    <Link className="back-link" to={orderPath(q)}><ArrowLeft aria-hidden="true"/>返回订单</Link>
    <h1>历史 PDF</h1>
    <p>{q.number || '未填写编号'}</p>
    <PdfHistory quoteId={q.id}/>
  </div>;
}

function WorkspaceApp() {
  const {user, openAccess, standalone, ownerKey, logout} = useSession();
  const confirmDiscard = useConfirmDiscard();
  const {store, data: savedData, setData: editData, saveState, flush, syncExternalCustomer, syncAppliedOrder, syncExternalWorkspace} = usePersistence(ownerKey);
  store.quotesOnly = user.role === 'member';
  useEffect(() => {
    if (store.phase === 'empty' && user.role === 'admin') {
      store.edit(initialWorkspace());
      void store.flush();
    }
  }, [store, store.phase, user.role]);
  const data = (savedData && upgradeCompanyWorkspace(savedData)) || {version: 1 as const, company: initialCompany, templates: [], quotes: []};
  const setData: typeof editData = fn => editData(d => fn(user.role === 'admin' ? upgradeCompanyWorkspace(d) : d));
  setPdfLayout((q, view) => orderLayoutIn(data, q, view) === 'dongming' ? 'dongming' : 'formal');
  const navigate = useNavigate();
  const location = useLocation();
  const [companyId, setCompanyId] = useState(readCurrentCompany), [picking, setPicking] = useState(false);
  const {company, notice} = resolveCurrentCompany(data, companyId);
  const ready = !!savedData && !['loading', 'load-failed'].includes(store.phase);
  const [goHome, setGoHome] = useState(false);
  const hasUnsaved = useHasUnsavedChanges();
  useEffect(() => {
    if (!goHome || hasUnsaved) return;
    const t = setTimeout(() => { setGoHome(false); navigate('/'); }, 0);
    return () => clearTimeout(t);
  }, [goHome, hasUnsaved]);
  const choose = (id: string) => { saveCurrentCompany(id); setCompanyId(id); setPicking(false); setGoHome(true); };
  const switchCompany = async () => { if (await confirmDiscard()) setPicking(true); };
  const [toast, setToast] = useState<ReturnType<typeof notification> | null>(null);
  const notify: Notify = message => setToast(notification(message));
  useEffect(() => {
    if (openAccess) return;
    return subscribeWorkspaceMutations(
      event => {
        void syncExternalWorkspace(event.workspaceRevision);
      },
      {scopes: ['workspace', 'crm', 'settings', 'exports', 'shares']},
    );
  }, [openAccess, syncExternalWorkspace]);
  useEffect(() => {
    if (openAccess) return;
    return botDesktopClient.onBotNotificationClick(payload => {
      const params = new URLSearchParams();
      if (typeof payload.botId === 'string' && /^[0-9a-f-]{36}$/i.test(payload.botId.trim())) {
        params.set('bot', payload.botId.trim());
      }
      if (typeof payload.itemKey === 'string' && payload.itemKey.trim() && payload.itemKey.length <= 160 && !/[\x00-\x1f]/.test(payload.itemKey)) {
        params.set('item', payload.itemKey.trim());
      }
      const qs = params.toString();
      navigate(qs ? `/bots?${qs}` : '/bots');
    });
  }, [openAccess, navigate]);
  useEffect(() => {
    if (openAccess) return;
    const bridge = typeof window !== 'undefined' ? window.tradeKitDesktop : undefined;
    if (!bridge || typeof bridge.onTrayNavigateSlot !== 'function') return;
    return bridge.onTrayNavigateSlot(payload => {
      if (!payload || typeof payload.platform !== 'string' || typeof payload.slot !== 'string') return;
      navigate(`/chat?platform=${encodeURIComponent(payload.platform)}&slot=${encodeURIComponent(payload.slot)}`);
    });
  }, [openAccess, navigate]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(current => current === toast ? null : current), toast.duration);
    const onKeyDown = (event: KeyboardEvent) => {
      if (!toast.action || document.querySelector('[aria-modal="true"]') || !shouldTriggerUndoShortcut(event)) return;
      event.preventDefault();
      setToast(current => current === toast ? null : current);
      toast.action.run();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => { clearTimeout(timer); window.removeEventListener('keydown', onKeyDown); };
  }, [toast]);
  const {mobileMenuOpen, setMobileMenuOpen, menuTrigger} = useMobileMenu(picking);
  const mobileBotTrigger = useRef<HTMLButtonElement>(null);
  const [userSidebarCollapsed, setUserSidebarCollapsed] = useState(readSidebarCollapsed);
  const [routeRailOverride, setRouteRailOverride] = useState<boolean | null>(null);
  const activeNavSection = activePrimarySection(location.pathname);
  const inAutoRailRoute = isAutoCollapsedRailRoute(location.pathname);
  useEffect(() => {
    setRouteRailOverride(null);
  }, [activeNavSection]);
  const sidebarCollapsed = effectiveSidebarCollapsed({
    pathname: location.pathname,
    userCollapsed: userSidebarCollapsed,
    routeOverride: routeRailOverride,
  });
  const toggleSidebar = () => {
    if (inAutoRailRoute) {
      setRouteRailOverride(prev => !(prev ?? true));
      return;
    }
    setUserSidebarCollapsed(prev => {
      const next = !prev;
      saveSidebarCollapsed(next);
      return next;
    });
  };
  const showSidebar = Boolean(company && !(ready && (picking || !company)));
  useRegisterShellSidebar(showSidebar, sidebarCollapsed, toggleSidebar);

  const botsAllowed = showSidebar && !openAccess;
  const botsSummary = useSyncExternalStore(botsSummaryStore.subscribe, botsSummaryStore.getSnapshot);
  const pendingBotReviewCount = botsAllowed ? botsSummary.pendingReviewCount : 0;
  const [globalBotOpen, setGlobalBotOpen] = useState(false);
  const [globalBotLayout, setGlobalBotLayout] = useState<GlobalBotLayoutPrefs>(() => loadGlobalBotLayout());
  const [globalBotResizing, setGlobalBotResizing] = useState(false);
  const toggleGlobalBot = useCallback(() => setGlobalBotOpen(prev => !prev), []);
  const closeGlobalBot = useCallback(() => setGlobalBotOpen(false), []);
  const handleGlobalBotWidthChange = useCallback((width: number, persist = false) => {
    setGlobalBotLayout(prev => {
      const next: GlobalBotLayoutPrefs = {...prev, width: clampGlobalBotWidth(width)};
      if (persist) saveGlobalBotLayout(next);
      return next;
    });
  }, []);
  const handleToggleGlobalBotDock = useCallback(() => {
    setGlobalBotLayout(prev => {
      const next: GlobalBotLayoutPrefs = {...prev, dock: prev.dock === 'right' ? 'left' : 'right'};
      saveGlobalBotLayout(next);
      return next;
    });
  }, []);
  useEffect(() => {
    if (!botsAllowed) setGlobalBotOpen(false);
  }, [botsAllowed]);
  useRegisterGlobalRightPanel(
    botsAllowed,
    globalBotOpen,
    globalBotOpen ? '收起 Bot 侧栏' : '展开 Bot 侧栏',
    toggleGlobalBot,
    pendingBotReviewCount,
  );
  const {rightPanel, hasPageRightPanel} = useShellChrome();
  const rightPanelRef = useRef(rightPanel);
  rightPanelRef.current = rightPanel;
  useEffect(() => {
    if (!botsAllowed) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('[aria-modal="true"]')) return;
      if (!shouldTriggerBotSidebarShortcut(event)) return;
      if (!rightPanelRef.current) return;
      event.preventDefault();
      rightPanelRef.current.toggle();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [botsAllowed]);
  const showGlobalBotSidebar = botsAllowed && globalBotOpen && !hasPageRightPanel;
  const botSessionKey = `${user.id}:${company?.id ?? ''}`;
  const handleSignOut = async () => {
    if (!(await confirmDiscard())) return;
    if (await flush()) {
      try { await logout(); }
      catch (e) { notify({text: readableError(e instanceof Error ? e.message : '', '退出失败，请重试。'), kind: 'error'}); }
    } else notify({text: '请先保存订单，再退出登录', kind: 'error'});
  };
  const updateQuote = (id: string, fn: (q: Quote) => void) => setData(d => editQuote(d, id, fn));
  const ToastIcon = toast?.kind === 'error' ? WarningCircle : toast?.kind === 'info' ? Info : CheckCircle;
  const toastNode = toast && <div className="toast" data-kind={toast.kind}>
    <span role={toast.kind === 'error' ? 'alert' : 'status'}><ToastIcon size={19} weight="fill" aria-hidden="true"/>{toast.text}</span>
    {toast.action && <button type="button" className="btn quiet" onClick={() => { setToast(null); toast.action?.run(); }}>{toast.action.label}</button>}
  </div>;
  const value = {data, getCustomers: () => store.state.data?.customers ?? [], setData, updateQuote, saveState, flush, syncExternalCustomer, syncAppliedOrder, syncExternalWorkspace, notify};
  if (ready && (picking || !company)) {
    return <Store.Provider value={value}>
      <PersistenceUI store={store} canInitialize={user.role === 'admin'}/>
      <CompanyPicker notice={picking ? '' : notice} onChoose={choose}
        onCancel={picking && company ? () => setPicking(false) : undefined}
        onSignOut={!openAccess && !standalone && !picking ? () => void handleSignOut() : undefined}/>
      {toastNode}
    </Store.Provider>;
  }
  const fallbackAccountBar = !openAccess && <div className="account-menu">
    <span title={user.name}>{user.name}</span>
    {!standalone && <button type="button" className="btn quiet" onClick={() => void handleSignOut()}>退出</button>}
  </div>;
  const orderId = location.pathname.match(/^\/orders\/([^/]+)/i)?.[1];
  const inOrder = ready && company && orderId && !['new', 'templates'].includes(orderId.toLowerCase());
  const quote = inOrder ? data.quotes.find(q => q.id === orderId && q.docType === 'order') : undefined;
  const orderView = inOrder ? {quote, issues: quote ? allDocumentIssues(quote) : []} : undefined;
  const shellOffset = shellOffsetPx({hasSidebar: !!company, sidebarCollapsed});

  return <Store.Provider value={{...value, orderView}}>
    <CrmProvider ready={ready}>
    <GlobalBotProvider enabled={botsAllowed} sessionKey={botSessionKey}>
    <ScrollReset/>
    <div
      className={`app-shell workbench-shell${sidebarCollapsed ? ' is-sidebar-collapsed' : ' is-sidebar-expanded'}${showGlobalBotSidebar ? ` has-global-bot-open is-global-bot-${globalBotLayout.dock}` : ''}${globalBotResizing ? ' is-global-bot-resizing' : ''}`}
      style={{
        '--shell-offset-desktop': `${shellOffset}px`,
        '--global-bot-w': `${globalBotLayout.width}px`,
      } as CSSProperties}
    >
      {!mobileMenuOpen && <a className="skip-link" href="#main-content">跳到主要内容</a>}
      {company ? <CompanyContext.Provider value={{company, switchCompany: () => void switchCompany()}}>
        <OrderSidebar
          mobileOpen={mobileMenuOpen}
          onClose={() => setMobileMenuOpen(false)}
          sidebarCollapsed={sidebarCollapsed}
          onToggleSidebar={toggleSidebar}
          onSignOut={() => void handleSignOut()}
        />
        {mobileMenuOpen && <div className="sidebar-scrim" aria-hidden="true" onClick={() => setMobileMenuOpen(false)}/>}
        <main className="main-shell" id="main-content" inert={mobileMenuOpen}>
          <AppTopbar
            mobileMenuOpen={mobileMenuOpen}
            onOpenMobileMenu={() => setMobileMenuOpen(true)}
            menuTrigger={menuTrigger}
            botTrigger={mobileBotTrigger}
          />
          <PersistenceUI store={store} canInitialize={user.role === 'admin'}/>
          {ready && <ErrorBoundary scope="route" resetKey={location.pathname} onGoHome={() => navigate('/')}>
            <Suspense fallback={<div role="status" className="page">正在打开…</div>}><Routes>
            <Route path="/" element={<OverviewPage/>}/>
            <Route path="/overview" element={<OverviewPage/>}/>
            <Route path="/chat" element={<ChatPage/>}/>
            <Route path="/chat/whatsapp" element={<Navigate to="/chat?platform=whatsapp" replace/>}/>
            <Route path="/chat/zalo" element={<Navigate to="/chat?platform=zalo" replace/>}/>
            <Route path="/chat/meta" element={<Navigate to="/chat?platform=meta" replace/>}/>
            <Route path="/prospecting" element={openAccess ? <Navigate to="/" replace/> : <ProspectingPage/>}/>
            <Route path="/prospecting/*" element={openAccess ? <Navigate to="/" replace/> : <ProspectingPage/>}/>
            <Route path="/records" element={<RecordsPage/>}/>
            {phase2.enabled && <><Route path="/library" element={<ProductLibraryPage/>}/><Route path="/glossary" element={<GlossaryPage/>}/></>}
            <Route path="/knowledge" element={<KnowledgeBasePage/>}/>
            <Route path="/trade-guide" element={openAccess ? <Navigate to="/" replace/> : <TradeGuidePage/>}/>
            <Route path="/trade-guide/:section" element={openAccess ? <Navigate to="/" replace/> : <TradeGuidePage/>}/>
            <Route path="/trade-guide/:section/:slug" element={openAccess ? <Navigate to="/" replace/> : <TradeGuidePage/>}/>
            {phase3.enabled && <Route path="/customers" element={<CustomerLibraryPage/>}/>}
            {phase3.enabled && <Route path="/itineraries" element={<ItineraryPage/>}/>}
            {phase3.enabled && <Route path="/itineraries/*" element={<ItineraryPage/>}/>}
            <Route path="/bots" element={openAccess ? <Navigate to="/" replace/> : <BotsPage/>}/>
            <Route path="/bots/prefill/:runId" element={openAccess ? <Navigate to="/" replace/> : <OrderPrefillReview/>}/>
            <Route path="/bots/*" element={openAccess ? <Navigate to="/" replace/> : <BotsPage/>}/>
            <Route path="/quotes" element={<Navigate to="/records" replace/>}/>
            <Route path="/quotes/*" element={<Navigate to="/records" replace/>}/>
            <Route path="/orders" element={<Navigate to="/records" replace/>}/>
            <Route path="/orders/new" element={<NewOrderRoute/>}/>
            <Route path="/orders/templates" element={<OrderTemplatesPage/>}/>
            <Route path="/orders/:id/history" element={<HistoryRoute/>}/>
            <Route path="/orders/:id/:section" element={<OrderRoute/>}/>
            <Route path="/orders/:id" element={<OrderRoute/>}/>
            <Route path="/settings" element={<Settings/>}/>
            <Route path="*" element={<Navigate to="/" replace/>}/>
          </Routes></Suspense>
          </ErrorBoundary>}
        </main>
        <GlobalBotSidebar
          open={globalBotOpen}
          width={globalBotLayout.width}
          dock={globalBotLayout.dock}
          resizing={globalBotResizing}
          onChangeWidth={handleGlobalBotWidthChange}
          onResizingChange={setGlobalBotResizing}
          onToggleDock={handleToggleGlobalBotDock}
          onClose={closeGlobalBot}
          mobileTriggerRef={mobileBotTrigger}
        />
      </CompanyContext.Provider> : <main className="main-shell" id="main-content">
        <PersistenceUI store={store} canInitialize={user.role === 'admin'}/>{fallbackAccountBar}
      </main>}
      {toastNode}
    </div>
    </GlobalBotProvider>
    </CrmProvider>
  </Store.Provider>;
}

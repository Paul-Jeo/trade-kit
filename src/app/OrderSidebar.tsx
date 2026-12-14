import {Fragment, useEffect, useRef, useState, type ReactNode} from 'react';
import {Link, NavLink, useLocation} from 'react-router-dom';
import {AddressBook, Books, Eye, EyeSlash, FileText, GearSix, Plus, Receipt, SquaresFour, Translate} from '@phosphor-icons/react';
import {useCompany} from '../shared/current-company';
import {orderPath} from '../documents';
import {phase2, phase3, phase4} from '../features';
import {stageNames} from '../orders/OrderStage';
import {documentSections, linkedSections, orderProblems, type Section} from '../orders/disclosure';
import {companyOrders, currentOrderId} from '../orders/records';
import {orderStage, stageDocs, stageOrder, stageProblems} from '../orders/stage';
import {usePresentationMode} from '../shared/presentation-mode';
import {useStore} from '../shared/store-context';

export function useMobileMenu(picking: boolean) {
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
      if (mobile.matches && (sidebar?.contains(document.activeElement) || document.activeElement === document.body)) {
        menuTrigger.current?.focus({preventScroll: true});
      }
    };
  }, [mobileMenuOpen]);
  return {mobileMenuOpen, setMobileMenuOpen, menuTrigger};
}

export function OrderSidebar({children, mobileOpen, onClose}: {children: ReactNode; mobileOpen: boolean; onClose: () => void}) {
  const {data, orderView} = useStore();
  const location = useLocation();
  const {company, switchCompany} = useCompany();
  const {clientMode, toggleClientMode} = usePresentationMode();
  const inOrderView = !!orderView;
  const recent = !inOrderView && currentOrderId(companyOrders(data.quotes, company.id));
  const current = orderView ? orderView.quote : data.quotes.find(q => q.id === recent && q.docType === 'order');
  const stage = phase4.enabled && orderView && current ? orderStage(current) : undefined;
  const problems = orderView && current
    ? stage ? stageProblems(current, orderView.issues) : orderProblems(current, undefined, orderView.issues)
    : new Map();
  const link = (section: string) => (current ? `/orders/${current.id}/${section}` : '/orders/new');
  const count = (section: Section) => {
    const n = problems.get(section) ?? 0;
    const later = stage && documentSections.some(([key]) => key === section && !stageDocs[stage].includes(key));
    return n > 0 && section !== 'preview' && !later ? <span className="nav-count" title={`还有 ${n} 项要填`}>{n}</span> : null;
  };
  const docLink = ([key, label]: (typeof documentSections)[number]) => (
    <NavLink key={key} to={link(key)}><FileText size={16}/>{label}{count(key)}</NavLink>
  );
  return <aside id="app-sidebar" className={`app-sidebar${mobileOpen ? ' is-open' : ''}`}>
    <Link className="app-wordmark" to="/">Trade Kit</Link>
    {mobileOpen && <button type="button" className="btn quiet" onClick={onClose}>关闭菜单</button>}
    <div className="sidebar-company">
      <small>当前公司</small><strong title={company.name}>{company.name}</strong>
      <button type="button" className="btn quiet" onClick={switchCompany}>切换</button>
    </div>
    <Link className="btn sidebar-new" to="/orders/new"><Plus size={16}/>新建订单</Link>
    <nav aria-label="主导航">
      <div className="nav-group nav-group-top">核心业务</div>
      <NavLink to="/" end><SquaresFour size={16}/>概览</NavLink>
      <NavLink to="/records"><Receipt size={16}/>订单与单证</NavLink>
      {phase3.enabled && !clientMode && <NavLink to="/customers"><AddressBook size={16}/>客户</NavLink>}
      {current && !inOrderView && <Link className="sidebar-order sidebar-order-link" to={orderPath(current)}>
        <small>继续最近订单</small><strong>{current.number}</strong>{current.customer && <span>{current.customer}</span>}
      </Link>}
      {current && inOrderView && <>
        <div className="sidebar-order"><small>当前订单</small><strong>{current.number}</strong>{current.customer && <span>{current.customer}</span>}</div>
        <div className="nav-group">订单联动</div>
        {linkedSections.map(([key, label], i) => (
          <NavLink key={key} to={link(key)} className={key === 'buyer' && location.pathname.endsWith('/seller') ? 'active' : undefined}>
            <span className="nav-step">{i + 1}</span>{label}{count(key)}
          </NavLink>
        ))}
        {stage ? stageOrder.map(s => <Fragment key={s}>
          <div className={`nav-group${s === stage ? ' is-current' : ' is-later'}`}>{stageNames[s]}{s === stage && <span className="nav-stage-now">当前</span>}</div>
          {documentSections.filter(([key]) => stageDocs[s].includes(key)).map(docLink)}
        </Fragment>) : <><div className="nav-group">其他单证</div>{documentSections.map(docLink)}</>}
      </>}
      <div className="nav-group">资料与设置</div>
      {phase2.enabled && <><NavLink to="/library"><Books size={16}/>产品库</NavLink><NavLink to="/glossary"><Translate size={16}/>术语和译法</NavLink></>}
      <NavLink className="nav-settings" to="/settings"><GearSix size={16}/>设置</NavLink>
    </nav>
    <div className="sidebar-footer">
      <button type="button" className={`presentation-toggle${clientMode ? ' is-on' : ''}`} aria-pressed={clientMode} onClick={toggleClientMode}>
        <span>{clientMode ? <EyeSlash size={15} aria-hidden/> : <Eye size={15} aria-hidden/>}对外展示模式</span>
        <span className="presentation-state">{clientMode ? '开' : '关'}</span>
      </button>
      {children}
    </div>
  </aside>;
}

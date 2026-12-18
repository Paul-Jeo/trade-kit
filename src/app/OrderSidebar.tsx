import {Fragment, useEffect, useRef, useState} from 'react';
import {Link, NavLink, useLocation, useSearchParams} from 'react-router-dom';
import {
  AddressBook,
  ArrowLeft,
  Books,
  Buildings,
  CaretDoubleLeft,
  ChatCircleText,
  Eye,
  EyeSlash,
  FileText,
  GearSix,
  Layout,
  MetaLogo,
  Receipt,
  SquaresFour,
  Translate,
  Users,
  WhatsappLogo,
  X,
} from '@phosphor-icons/react';
import type {ChatPlatform} from '../chat-types';
import {phase2, phase3, phase4} from '../features';
import {stageNames} from '../orders/OrderStage';
import {documentSections, linkedSections, orderProblems, type Section} from '../orders/disclosure';
import {orderStage, stageDocs, stageOrder, stageProblems} from '../orders/stage';
import {useSession} from '../shared/Accounts';
import {usePresentationMode} from '../shared/presentation-mode';
import {useStore} from '../shared/store-context';
import {
  activePrimarySection,
  chatPlatformItems,
  chatPlatformPath,
  isOrderLinkedSectionActive,
  librarySubnavItems,
  primaryNavItems,
  resolveChatPlatform,
  resolveSettingsSection,
  settingsPath,
  settingsSections,
  subnavTitle,
  type PrimarySection,
  type SettingsSectionId,
  type SubnavKind,
} from './navigation';

const MOBILE_MEDIA_QUERY = '(max-width: 760px)';

function readIsMobile(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(MOBILE_MEDIA_QUERY).matches
    : false;
}

function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState(readIsMobile);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(MOBILE_MEDIA_QUERY);
    const update = () => setIsMobile(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return isMobile;
}

function visibleFocusableItems(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return [...root.querySelectorAll<HTMLElement>('a[href], button:enabled')].filter(el => el.getClientRects().length > 0);
}

export function useMobileMenu(picking: boolean) {
  const location = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => { setMobileMenuOpen(false); }, [location.key, picking]);
  useEffect(() => {
    if (!mobileMenuOpen) return;
    const mobile = window.matchMedia(MOBILE_MEDIA_QUERY);
    if (!mobile.matches) { setMobileMenuOpen(false); return; }
    const sidebar = document.getElementById('app-sidebar');
    visibleFocusableItems(sidebar)[0]?.focus();
    const closeOnResize = () => { if (!mobile.matches) setMobileMenuOpen(false); };
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('[aria-modal="true"]')) return;
      if (event.key === 'Escape') { event.preventDefault(); setMobileMenuOpen(false); }
      if (event.key === 'Tab') {
        const items = visibleFocusableItems(sidebar);
        if (!items.length) return;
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

function railIcon(id: PrimarySection, active: boolean) {
  const weight = active ? 'fill' : 'regular';
  if (id === 'overview') return <SquaresFour size={20} weight={weight} aria-hidden/>;
  if (id === 'chat') return <ChatCircleText size={20} weight={weight} aria-hidden/>;
  if (id === 'orders') return <Receipt size={20} weight={weight} aria-hidden/>;
  if (id === 'customers') return <AddressBook size={20} weight={weight} aria-hidden/>;
  if (id === 'library') return <Books size={20} weight={weight} aria-hidden/>;
  return <GearSix size={20} weight={weight} aria-hidden/>;
}

function settingIcon(id: SettingsSectionId) {
  if (id === 'companies') return <Buildings size={15} aria-hidden/>;
  if (id === 'templates') return <Layout size={15} aria-hidden/>;
  if (id === 'members') return <Users size={15} aria-hidden/>;
  return <Translate size={15} aria-hidden/>;
}

function chatPlatformIcon(id: ChatPlatform) {
  if (id === 'whatsapp') return <WhatsappLogo size={15} aria-hidden/>;
  if (id === 'meta') return <MetaLogo size={15} aria-hidden/>;
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4.5 11.75C4.5 7.46979 7.85786 4 12 4C16.1421 4 19.5 7.46979 19.5 11.75C19.5 16.0302 16.1421 19.5 12 19.5C10.67 19.5 9.42 19.14 8.33 18.51L4.75 19.5L5.74 16.05C4.95 14.8 4.5 13.33 4.5 11.75Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path
        d="M9.2 9.2H14.8L9.2 14.8H14.8"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function OrderSidebar({
  mobileOpen,
  onClose,
  subnavKind,
  subnavCollapsed,
  onToggleSubnav,
}: {
  mobileOpen: boolean;
  onClose: () => void;
  subnavKind: SubnavKind;
  subnavCollapsed: boolean;
  onToggleSubnav: () => void;
}) {
  const {orderView} = useStore();
  const {user, openAccess} = useSession();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const {clientMode, toggleClientMode} = usePresentationMode();

  const activePrimary = activePrimarySection(location.pathname);
  const railItems = primaryNavItems({phase2Enabled: phase2.enabled, phase3Enabled: phase3.enabled, clientMode});

  const currentOrder = subnavKind === 'order' ? orderView?.quote : undefined;
  const activeSubnav = subnavKind === 'order' && !currentOrder ? 'none' : subnavKind;
  const hasSubnav = activeSubnav !== 'none';
  const isMobile = useIsMobile();
  const drawerHidden = isMobile && !mobileOpen;
  const subnavHidden = hasSubnav && (drawerHidden || (subnavCollapsed && !mobileOpen));

  const stage = phase4.enabled && currentOrder ? orderStage(currentOrder) : undefined;
  const problems = orderView && currentOrder
    ? stage ? stageProblems(currentOrder, orderView.issues) : orderProblems(currentOrder, undefined, orderView.issues)
    : new Map<Section, number>();

  const orderLink = (section: string) => (currentOrder ? `/orders/${currentOrder.id}/${section}` : '/orders/new');
  const count = (section: Section) => {
    const n = problems.get(section) ?? 0;
    const later = stage && documentSections.some(([key]) => key === section && !stageDocs[stage].includes(key));
    return n > 0 && section !== 'preview' && !later ? <span className="nav-count" title={`还有 ${n} 项要填`}>{n}</span> : null;
  };
  const docLink = ([key, label]: (typeof documentSections)[number]) => (
    <NavLink key={key} to={orderLink(key)}><FileText size={15} aria-hidden/><span>{label}</span>{count(key)}</NavLink>
  );

  const isAdmin = user.role === 'admin';
  const settingItems = settingsSections({isAdmin, openAccess});
  const activeSetting = resolveSettingsSection(searchParams.get('section'), {isAdmin, openAccess});
  const lowerPath = location.pathname.toLowerCase();
  const pathPlatformHint = lowerPath === '/chat/zalo' ? 'zalo' : lowerPath === '/chat/meta' ? 'meta' : null;
  const activeChatPlatform = resolveChatPlatform(searchParams.get('platform') ?? pathPlatformHint);

  const sidebarClasses = [
    'app-sidebar',
    hasSubnav ? 'has-subnav' : '',
    hasSubnav && subnavCollapsed ? 'is-subnav-collapsed' : '',
    mobileOpen ? 'is-open' : '',
  ].filter(Boolean).join(' ');

  return (
    <aside
      id="app-sidebar"
      className={sidebarClasses}
      inert={drawerHidden}
      aria-hidden={drawerHidden}
      onClick={event => {
        if (mobileOpen && event.target instanceof Element && event.target.closest('a')) onClose();
      }}
    >
      <div className="rail-nav">
        <div className="rail-head">
          <Link className="rail-brand" to="/" aria-label="Trade Kit 首页" title="Trade Kit">
            <svg
              className="rail-brand-mark"
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M5 4.5C5 3.67157 5.67157 3 6.5 3H14.2L19 7.8V19.5C19 20.3284 18.3284 21 17.5 21H6.5C5.67157 21 5 20.3284 5 19.5V4.5Z"
                fill="currentColor"
                fillOpacity="0.14"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
              <path
                d="M14 3.2V7.5C14 8.05228 14.4477 8.5 15 8.5H18.8"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <rect x="8.5" y="7.2" width="3" height="2.4" rx="0.6" fill="currentColor" />
              <path
                d="M8.5 12.4H15.5M8.5 15.8H13.2"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
            <span className="rail-brand-full">Trade Kit</span>
          </Link>
          {mobileOpen && !hasSubnav && (
            <button type="button" className="icon-btn rail-close-btn" aria-label="关闭菜单" onClick={onClose}>
              <X size={16} aria-hidden/>
            </button>
          )}
        </div>

        <nav className="rail-menu" aria-label="主导航">
          {railItems.map(item => {
            const active = activePrimary === item.id;
            return (
              <Link
                key={item.id}
                to={item.to}
                className={`rail-item${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                title={item.label}
              >
                {railIcon(item.id, active)}
                <span className="rail-label">{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="rail-footer">
          <button
            type="button"
            className={`rail-presentation-btn${clientMode ? ' is-on' : ''}`}
            aria-pressed={clientMode}
            title={clientMode ? '对外展示模式已开启（点击退出）' : '开启对外展示模式（隐藏内部备注与客户分级）'}
            onClick={toggleClientMode}
          >
            {clientMode ? <EyeSlash size={20} weight="fill" aria-hidden/> : <Eye size={20} aria-hidden/>}
            <span className="rail-label">展示</span>
          </button>
        </div>
      </div>

      {activeSubnav !== 'none' && (
        <div
          id="app-sub-sidebar"
          className="sub-sidebar"
          inert={subnavHidden}
          aria-hidden={subnavHidden}
        >
          <div className="sub-sidebar-head">
            <span className="sub-sidebar-title">{subnavTitle(activeSubnav)}</span>
            {mobileOpen ? (
              <button type="button" className="icon-btn sub-close-btn" aria-label="关闭菜单" onClick={onClose}>
                <X size={16} aria-hidden/>
              </button>
            ) : (
              <button
                type="button"
                className="icon-btn sub-collapse-btn"
                aria-label="收起二级菜单"
                title="收起二级菜单"
                onClick={onToggleSubnav}
              >
                <CaretDoubleLeft size={15} aria-hidden/>
              </button>
            )}
          </div>

          <div className="sub-sidebar-body">
            {activeSubnav === 'chat' && (
              <nav className="sub-nav" aria-label="聊天渠道">
                <div className="nav-group nav-group-top">聊天渠道</div>
                {chatPlatformItems.map(item => {
                  const active = activeChatPlatform === item.id;
                  return (
                    <Link
                      key={item.id}
                      to={chatPlatformPath(item.id)}
                      className={active ? 'active' : undefined}
                      aria-current={active ? 'page' : undefined}
                    >
                      {chatPlatformIcon(item.id)}
                      <span>{item.label}</span>
                    </Link>
                  );
                })}
              </nav>
            )}

            {activeSubnav === 'order' && currentOrder && (
              <>
                <Link className="sub-back-link" to="/records">
                  <ArrowLeft size={14} aria-hidden/>
                  <span>全部订单</span>
                </Link>
                <div className="sidebar-order">
                  <small>当前订单</small>
                  <strong title={currentOrder.number || '未填写编号'}>{currentOrder.number || '未填写编号'}</strong>
                  {currentOrder.customer && <span title={currentOrder.customer}>{currentOrder.customer}</span>}
                </div>
                <nav className="sub-nav" aria-label="订单导航">
                  <div className="nav-group nav-group-top">订单联动</div>
                  {linkedSections.map(([key, label], i) => {
                    const active = isOrderLinkedSectionActive(location.pathname, currentOrder.id, key);
                    return (
                      <Link
                        key={key}
                        to={orderLink(key)}
                        className={active ? 'active' : undefined}
                        aria-current={active ? 'page' : undefined}
                      >
                        <span className="nav-step">{i + 1}</span>
                        <span>{label}</span>
                        {count(key)}
                      </Link>
                    );
                  })}
                  {stage ? stageOrder.map(s => (
                    <Fragment key={s}>
                      <div className={`nav-group${s === stage ? ' is-current' : ' is-later'}`}>
                        {stageNames[s]}
                        {s === stage && <span className="nav-stage-now">当前</span>}
                      </div>
                      {documentSections.filter(([key]) => stageDocs[s].includes(key)).map(docLink)}
                    </Fragment>
                  )) : (
                    <>
                      <div className="nav-group">其他单证</div>
                      {documentSections.map(docLink)}
                    </>
                  )}
                </nav>
              </>
            )}

            {activeSubnav === 'library' && (
              <nav className="sub-nav" aria-label="资料库导航">
                <div className="nav-group nav-group-top">基础资料</div>
                {librarySubnavItems.map(item => (
                  <NavLink key={item.to} to={item.to}>
                    {item.to === '/library' ? <Books size={15} aria-hidden/> : <Translate size={15} aria-hidden/>}
                    <span>{item.label}</span>
                  </NavLink>
                ))}
              </nav>
            )}

            {activeSubnav === 'settings' && (
              <nav className="sub-nav" aria-label="设置分类">
                <div className="nav-group nav-group-top">管理配置</div>
                {settingItems.map(item => (
                  <Link
                    key={item.id}
                    to={settingsPath(item.id)}
                    className={activeSetting === item.id ? 'active' : undefined}
                    aria-current={activeSetting === item.id ? 'page' : undefined}
                  >
                    {settingIcon(item.id)}
                    <span>{item.label}</span>
                  </Link>
                ))}
              </nav>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}

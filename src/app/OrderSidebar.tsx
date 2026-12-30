import {useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent} from 'react';
import {Link, NavLink, useLocation, useSearchParams} from 'react-router-dom';
import {
  AddressBook,
  BookOpen,
  BookOpenText,
  Books,
  Buildings,
  CalendarBlank,
  CaretRight,
  CaretUpDown,
  ChatCircleText,
  ChatTeardropText,
  Compass,
  Desktop,
  FileText,
  FlowArrow,
  FolderSimple,
  GearSix,
  Layout,
  Megaphone,
  MetaLogo,
  PlugsConnected,
  Plus,
  Receipt,
  Robot,
  SidebarSimple,
  SignOut,
  SquaresFour,
  Target,
  Translate,
  UserGear,
  Users,
  WhatsappLogo,
  X,
} from '@phosphor-icons/react';
import type {ChatPlatform} from '../chat-types';
import type {TradeGuideSectionId} from '../trade-guide/manifest';
import {phase2, phase3, phase4} from '../features';
import {stageNames} from '../orders/OrderStage';
import {documentSections, linkedSections, orderProblems, type Section} from '../orders/disclosure';
import {orderStage, stageDocs, stageOrder, stageProblems} from '../orders/stage';
import {useSession} from '../shared/Accounts';
import {botsSummaryStore} from '../shared/bots-client';
import {BrandMark} from '../shared/BrandMark';
import {DESKTOP_TITLEBAR_HEIGHT, isDesktopApp} from '../shared/desktop-titlebar';
import {useCompany} from '../shared/current-company';
import {useStore} from '../shared/store-context';
import {
  POPOVER_VIEWPORT_MARGIN,
  activePrimarySection,
  activeTradeGuideSection,
  chatPlatformItems,
  chatPlatformPath,
  clampPopoverLayout,
  isExpandableGroup,
  isOrderLinkedSectionActive,
  orderSubnavItems,
  primaryNavItems,
  readExpandedGroups,
  resolveChatPlatform,
  resolveSettingsSection,
  saveExpandedGroups,
  settingsPath,
  settingsSections,
  shouldAutoExpandOrderDocs,
  syncExpandedGroupsOnRouteChange,
  toggleExpandedGroup,
  tradeGuideSubnavItems,
  visibleLibrarySubnavItems,
  type ExpandableGroupId,
  type PrimarySection,
  type SettingsSectionId,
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

function primaryIcon(id: PrimarySection, active: boolean) {
  const weight = active ? 'fill' : 'regular';
  if (id === 'overview') return <SquaresFour size={16} weight={weight} aria-hidden="true"/>;
  if (id === 'chat') return <ChatCircleText size={16} weight={weight} aria-hidden="true"/>;
  if (id === 'prospecting') return <Target size={16} weight={weight} aria-hidden="true"/>;
  if (id === 'customers') return <AddressBook size={16} weight={weight} aria-hidden="true"/>;
  if (id === 'itineraries') return <CalendarBlank size={16} weight={weight} aria-hidden="true"/>;
  if (id === 'orders') return <Receipt size={16} weight={weight} aria-hidden="true"/>;
  if (id === 'bots') return <Robot size={16} weight={weight} aria-hidden="true"/>;
  if (id === 'library') return <Books size={16} weight={weight} aria-hidden="true"/>;
  if (id === 'trade-guide') return <Compass size={16} weight={weight} aria-hidden="true"/>;
  return <GearSix size={16} weight={weight} aria-hidden="true"/>;
}

function tradeGuideSectionIcon(id: TradeGuideSectionId) {
  if (id === 'intro') return <BookOpen size={14} aria-hidden="true"/>;
  if (id === 'workflow') return <FlowArrow size={14} aria-hidden="true"/>;
  if (id === 'marketing') return <Megaphone size={14} aria-hidden="true"/>;
  return <ChatTeardropText size={14} aria-hidden="true"/>;
}

function settingIcon(id: SettingsSectionId) {
  if (id === 'companies') return <Buildings size={14} aria-hidden="true"/>;
  if (id === 'members') return <Users size={14} aria-hidden="true"/>;
  if (id === 'ai-accounts') return <UserGear size={14} aria-hidden="true"/>;
  if (id === 'desktop') return <Desktop size={14} aria-hidden="true"/>;
  return <PlugsConnected size={14} aria-hidden="true"/>;
}

function chatPlatformIcon(id: ChatPlatform) {
  if (id === 'whatsapp') return <WhatsappLogo size={14} aria-hidden="true"/>;
  if (id === 'meta') return <MetaLogo size={14} aria-hidden="true"/>;
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4.5 11.75C4.5 7.46979 7.85786 4 12 4C16.1421 4 19.5 7.46979 19.5 11.75C19.5 16.0302 16.1421 19.5 12 19.5C10.67 19.5 9.42 19.14 8.33 18.51L4.75 19.5L5.74 16.05C4.95 14.8 4.5 13.33 4.5 11.75Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <path
        d="M9.2 9.2H14.8L9.2 14.8H14.8"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function userInitial(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed[0].toUpperCase() : 'U';
}

export function OrderSidebar({
  mobileOpen,
  onClose,
  sidebarCollapsed,
  onToggleSidebar,
  onSignOut,
}: {
  mobileOpen: boolean;
  onClose: () => void;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onSignOut: () => void;
}) {
  const {orderView} = useStore();
  const {user, openAccess, standalone} = useSession();
  const {company, switchCompany} = useCompany();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const isAdmin = user.role === 'admin';
  const desktop = isDesktopApp();
  const settingItems = settingsSections({isAdmin, openAccess, standalone, desktop});
  const activeSetting = resolveSettingsSection(searchParams.get('section'), {isAdmin, openAccess, standalone, desktop});
  const activePrimary = activePrimarySection(location.pathname);
  const items = primaryNavItems({
    phase2Enabled: phase2.enabled,
    phase3Enabled: phase3.enabled,
    openAccess,
    hasSettings: settingItems.length > 0,
  });
  const botsAllowed = !openAccess;
  const botsSummary = useSyncExternalStore(botsSummaryStore.subscribe, botsSummaryStore.getSnapshot);
  useEffect(() => botsSummaryStore.retain({enabled: botsAllowed, userKey: user.id}), [botsAllowed, user.id]);
  const pendingBotReviewCount = botsAllowed ? botsSummary.pendingReviewCount : 0;
  const isMobile = useIsMobile();
  const collapsed = sidebarCollapsed && !isMobile;
  const drawerHidden = isMobile && !mobileOpen;

  const currentOrder = orderView?.quote;
  const currentOrderId = currentOrder?.id;
  const autoExpandDocs = currentOrderId
    ? shouldAutoExpandOrderDocs(location.pathname, currentOrderId, location.search)
    : false;

  const [expandedGroups, setExpandedGroups] = useState<ExpandableGroupId[]>(() =>
    readExpandedGroups(activePrimary),
  );
  const [orderBranchState, setOrderBranchState] = useState<Record<string, boolean>>({});
  const [orderDocsState, setOrderDocsState] = useState<Record<string, boolean>>(() =>
    currentOrderId && autoExpandDocs ? {[currentOrderId]: true} : {},
  );
  const [popover, setPopover] = useState<{group: ExpandableGroupId; top: number; maxHeight: number} | null>(null);
  const popoverGroup = popover?.group ?? null;
  const popoverRef = useRef<HTMLDivElement>(null);
  const popoverTriggerRef = useRef<HTMLButtonElement | null>(null);
  const prevRouteRef = useRef<{activePrimary: PrimarySection; orderId?: string}>({
    activePrimary,
    orderId: currentOrderId,
  });

  useLayoutEffect(() => {
    const prevRoute = prevRouteRef.current;
    const nextRoute = {activePrimary, orderId: currentOrderId};
    prevRouteRef.current = nextRoute;
    setExpandedGroups(prev => {
      const next = syncExpandedGroupsOnRouteChange(prev, prevRoute, nextRoute);
      if (next.length !== prev.length || next.some((id, i) => id !== prev[i])) {
        saveExpandedGroups(next);
        return next;
      }
      return prev;
    });
    if (currentOrderId && currentOrderId !== prevRoute.orderId) {
      setOrderBranchState(prev => (prev[currentOrderId] === true ? prev : {...prev, [currentOrderId]: true}));
    }
  }, [activePrimary, currentOrderId]);

  useEffect(() => {
    if (!currentOrderId || !autoExpandDocs) return;
    setOrderBranchState(prev => (prev[currentOrderId] === true ? prev : {...prev, [currentOrderId]: true}));
    setOrderDocsState(prev => (prev[currentOrderId] === true ? prev : {...prev, [currentOrderId]: true}));
  }, [currentOrderId, autoExpandDocs]);

  useEffect(() => {
    setPopover(null);
  }, [location.key, collapsed, mobileOpen]);

  useLayoutEffect(() => {
    if (!collapsed || !popoverGroup) return;
    const syncLayout = () => {
      const el = popoverRef.current;
      const trigger = popoverTriggerRef.current;
      if (!el) return;
      const anchorTop = trigger ? trigger.getBoundingClientRect().top : 12;
      const contentHeight = el.scrollHeight + 2;
      const next = clampPopoverLayout({
        anchorTop,
        viewportHeight: window.innerHeight,
        contentHeight,
        minTop: POPOVER_VIEWPORT_MARGIN + (isDesktopApp() ? DESKTOP_TITLEBAR_HEIGHT : 0),
      });
      setPopover(prev => {
        if (!prev || prev.group !== popoverGroup) return prev;
        if (prev.top === next.top && prev.maxHeight === next.maxHeight) return prev;
        return {group: popoverGroup, top: next.top, maxHeight: next.maxHeight};
      });
    };
    syncLayout();
    const resizeObserver =
      typeof ResizeObserver !== 'undefined' && popoverRef.current
        ? new ResizeObserver(syncLayout)
        : null;
    if (resizeObserver && popoverRef.current) resizeObserver.observe(popoverRef.current);
    window.addEventListener('resize', syncLayout);
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', syncLayout);
    };
  }, [collapsed, popoverGroup, currentOrderId, orderBranchState, orderDocsState]);

  useEffect(() => {
    if (!popoverGroup) return;
    popoverRef.current?.querySelector<HTMLElement>('a[href], button:enabled')?.focus({preventScroll: true});
    const onPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !popoverRef.current?.contains(event.target) &&
        !(event.target instanceof Element && event.target.closest('[data-sb-group-trigger]'))
      ) {
        setPopover(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPopover(null);
        popoverTriggerRef.current?.focus({preventScroll: true});
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [popoverGroup]);

  const toggleGroup = (id: ExpandableGroupId) => {
    setExpandedGroups(prev => {
      const next = toggleExpandedGroup(prev, id);
      saveExpandedGroups(next);
      return next;
    });
  };

  const openCollapsedPopover = (id: ExpandableGroupId, event: ReactMouseEvent<HTMLButtonElement>) => {
    if (popover?.group === id) {
      setPopover(null);
      return;
    }
    popoverTriggerRef.current = event.currentTarget;
    const rect = event.currentTarget.getBoundingClientRect();
    const initial = clampPopoverLayout({
      anchorTop: rect.top,
      viewportHeight: window.innerHeight,
      contentHeight: 320,
      minTop: POPOVER_VIEWPORT_MARGIN + (isDesktopApp() ? DESKTOP_TITLEBAR_HEIGHT : 0),
    });
    setPopover({group: id, top: initial.top, maxHeight: initial.maxHeight});
  };

  const stage = phase4.enabled && currentOrder ? orderStage(currentOrder) : undefined;
  const problems = orderView && currentOrder
    ? stage ? stageProblems(currentOrder, orderView.issues) : orderProblems(currentOrder, undefined, orderView.issues)
    : new Map<Section, number>();

  const orderLink = (section: string) => (currentOrder ? `/orders/${currentOrder.id}/${section}` : '/orders/new');
  const visibleMissingCount = (section: Section): number => {
    const n = problems.get(section) ?? 0;
    const later = stage && documentSections.some(([key]) => key === section && !stageDocs[stage].includes(key));
    return n > 0 && section !== 'preview' && !later ? n : 0;
  };
  const missingBadge = (section: Section) => {
    const n = visibleMissingCount(section);
    return n > 0
      ? <span className="sb-badge nav-count" title={`还有 ${n} 项要填`}>{n}</span>
      : null;
  };
  const totalVisibleDocMissing = currentOrder
    ? documentSections.reduce((sum, [key]) => sum + visibleMissingCount(key), 0)
    : 0;

  const lowerPath = location.pathname.toLowerCase();
  const pathPlatformHint = lowerPath === '/chat/zalo' ? 'zalo' : lowerPath === '/chat/meta' ? 'meta' : null;
  const activeChatPlatform = resolveChatPlatform(searchParams.get('platform') ?? pathPlatformHint);
  const inOrdersList = lowerPath === '/records' || lowerPath === '/orders' || lowerPath === '/quotes';
  const inNewOrder = lowerPath === '/orders/new';
  const inOrderTemplates = lowerPath === '/orders/templates' || lowerPath.startsWith('/orders/templates/');
  const onDirectDocRoute = Boolean(
    currentOrderId &&
    documentSections.some(([key]) => lowerPath === `/orders/${currentOrderId.toLowerCase()}/${key}`),
  );

  const renderDocTree = (inPopover: boolean) => {
    const nestedClass = inPopover ? 'sb-popover-list is-nested' : 'sb-tree-list is-nested is-docs';
    if (stage) {
      return (
        <ul className={`${nestedClass}${onDirectDocRoute ? ' is-active-branch' : ''}`}>
          {stageOrder.flatMap((s, stageIdx) => {
            const docsInStage = documentSections.filter(([key]) => stageDocs[s].includes(key));
            return docsInStage.map(([key, label], docIdx) => (
              <li
                key={key}
                className={`sb-tree-item${stageIdx > 0 && docIdx === 0 ? ' is-stage-break' : ''}${s !== stage ? ' is-later' : ''}`}
              >
                <NavLink
                  to={orderLink(key)}
                  className={({isActive}) => `sb-leaf${isActive ? ' is-active' : ''}`}
                  aria-label={`${label}（${stageNames[s]}阶段）`}
                  title={`${label} · ${stageNames[s]}阶段${s === stage ? '（当前）' : ''}`}
                >
                  <span className={`sb-stage-dot-mark is-${s}`} aria-hidden="true"/>
                  <span>{label}</span>
                  {missingBadge(key)}
                </NavLink>
              </li>
            ));
          })}
        </ul>
      );
    }

    return (
      <ul className={`${nestedClass}${onDirectDocRoute ? ' is-active-branch' : ''}`}>
        {documentSections.map(([key, label]) => (
          <li key={key} className="sb-tree-item">
            <NavLink
              to={orderLink(key)}
              className={({isActive}) => `sb-leaf${isActive ? ' is-active' : ''}`}
            >
              <span className="sb-stage-dot-mark is-quote" aria-hidden="true"/>
              <span>{label}</span>
              {missingBadge(key)}
            </NavLink>
          </li>
        ))}
      </ul>
    );
  };

  const renderGroupChildren = (groupId: ExpandableGroupId, inPopover = false) => {
    const isActiveGroup = activePrimary === groupId;
    const listClass = inPopover
      ? 'sb-popover-list'
      : `sb-tree-list${isActiveGroup ? ' is-active-branch' : ''}`;

    if (groupId === 'chat') {
      return (
        <ul className={listClass}>
          {chatPlatformItems.map(item => {
            const active = activePrimary === 'chat' && activeChatPlatform === item.id;
            return (
              <li key={item.id} className="sb-tree-item">
                <Link
                  to={chatPlatformPath(item.id)}
                  className={`sb-leaf${active ? ' is-active' : ''}`}
                  aria-current={active ? 'page' : undefined}
                >
                  {chatPlatformIcon(item.id)}
                  <span>{item.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      );
    }

    if (groupId === 'orders') {
      const orderBranchOpen = inPopover || (currentOrderId ? (orderBranchState[currentOrderId] ?? true) : false);
      const docsOpen = inPopover || (currentOrderId ? (orderDocsState[currentOrderId] ?? autoExpandDocs) : false);

      return (
        <ul className={listClass}>
          {orderSubnavItems.map(item => {
            const active =
              item.to === '/records'
                ? inOrdersList
                : item.to === '/orders/templates'
                  ? inOrderTemplates
                  : inNewOrder;
            return (
              <li key={item.to} className="sb-tree-item">
                <Link
                  to={item.to}
                  className={`sb-leaf${active ? ' is-active' : ''}`}
                  aria-current={active ? 'page' : undefined}
                >
                  {item.to === '/orders/new' ? (
                    <Plus size={14} aria-hidden="true"/>
                  ) : item.to === '/orders/templates' ? (
                    <Layout size={14} aria-hidden="true"/>
                  ) : (
                    <Receipt size={14} aria-hidden="true"/>
                  )}
                  <span>{item.label}</span>
                </Link>
              </li>
            );
          })}

          {currentOrder && currentOrderId && (
            <li className={`sb-tree-item sb-tree-branch${orderBranchOpen ? ' is-expanded' : ''}`}>
              <button
                type="button"
                className="sb-subbranch-btn has-active-child"
                aria-expanded={orderBranchOpen}
                title={currentOrder.customer ? `${currentOrder.number} · ${currentOrder.customer}` : (currentOrder.number || '当前订单')}
                onClick={() => {
                  if (inPopover) return;
                  setOrderBranchState(prev => ({...prev, [currentOrderId]: !orderBranchOpen}));
                }}
              >
                <FileText size={13} aria-hidden="true"/>
                <span className="sb-order-code">{currentOrder.number || '未填写编号'}</span>
                {!inPopover && <CaretRight size={12} className="sb-caret" aria-hidden="true"/>}
              </button>

              {orderBranchOpen && (
                <ul className={inPopover ? 'sb-popover-list is-nested' : 'sb-tree-list is-nested is-active-branch'}>
                  {linkedSections.map(([key, label], index) => {
                    const active = isOrderLinkedSectionActive(location.pathname, currentOrder.id, key);
                    return (
                      <li key={key} className="sb-tree-item">
                        <Link
                          to={orderLink(key)}
                          className={`sb-leaf${active ? ' is-active' : ''}`}
                          aria-current={active ? 'page' : undefined}
                        >
                          <span className="sb-step">{index + 1}</span>
                          <span>{label}</span>
                          {missingBadge(key)}
                        </Link>
                      </li>
                    );
                  })}

                  <li className={`sb-tree-item sb-tree-branch${docsOpen ? ' is-expanded' : ''}`}>
                    <button
                      type="button"
                      className={`sb-subbranch-btn${onDirectDocRoute ? ' has-active-child' : ''}`}
                      aria-expanded={docsOpen}
                      onClick={() => {
                        if (inPopover) return;
                        setOrderDocsState(prev => ({...prev, [currentOrderId]: !docsOpen}));
                      }}
                    >
                      <FolderSimple size={13} aria-hidden="true"/>
                      <span className="sb-row-label">单据视图</span>
                      {!docsOpen && totalVisibleDocMissing > 0 && (
                        <span className="sb-badge" title={`当前阶段单据还有 ${totalVisibleDocMissing} 项要填`}>
                          {totalVisibleDocMissing}
                        </span>
                      )}
                      {!inPopover && <CaretRight size={12} className="sb-caret" aria-hidden="true"/>}
                    </button>
                    {docsOpen && renderDocTree(inPopover)}
                  </li>
                </ul>
              )}
            </li>
          )}
        </ul>
      );
    }

    if (groupId === 'library') {
      const visibleItems = visibleLibrarySubnavItems();
      return (
        <ul className={listClass}>
          {visibleItems.map(item => (
            <li key={item.to} className="sb-tree-item">
              <NavLink
                to={item.to}
                className={({isActive}) => `sb-leaf${isActive ? ' is-active' : ''}`}
              >
                {item.to === '/library' ? (
                  <Books size={14} aria-hidden="true"/>
                ) : item.to === '/knowledge' ? (
                  <BookOpenText size={14} aria-hidden="true"/>
                ) : (
                  <Translate size={14} aria-hidden="true"/>
                )}
                <span>{item.label}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      );
    }

    if (groupId === 'trade-guide') {
      const activeSection = activeTradeGuideSection(location.pathname);
      return (
        <ul className={listClass}>
          {tradeGuideSubnavItems.map(item => {
            const active = activePrimary === 'trade-guide' && activeSection === item.id;
            return (
              <li key={item.id} className="sb-tree-item">
                <Link
                  to={item.to}
                  className={`sb-leaf${active ? ' is-active' : ''}`}
                  aria-current={active ? 'page' : undefined}
                >
                  {tradeGuideSectionIcon(item.id)}
                  <span>{item.label}</span>
                  {!item.hasArticles && <span className="sb-leaf-tag">待补</span>}
                </Link>
              </li>
            );
          })}
        </ul>
      );
    }

    return (
      <ul className={listClass}>
        {settingItems.map(item => {
          const active = activePrimary === 'settings' && activeSetting === item.id;
          return (
            <li key={item.id} className="sb-tree-item">
              <Link
                to={settingsPath(item.id)}
                className={`sb-leaf${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
              >
                {settingIcon(item.id)}
                <span>{item.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    );
  };

  const sidebarClasses = [
    'app-sidebar',
    collapsed ? 'is-collapsed' : '',
    mobileOpen ? 'is-open' : '',
  ].filter(Boolean).join(' ');

  const popoverGroupItem = popover ? items.find(i => i.id === popover.group) : undefined;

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
      {(!desktop || !collapsed || isMobile) && (
        <div className="sb-head">
          <button
            type="button"
            className="sb-workspace-btn"
            onClick={switchCompany}
            title={`当前公司：${company.name}（点击切换）`}
            aria-label={`当前公司 ${company.name}，点击切换`}
          >
            {(!desktop || isMobile) && <BrandMark size={24} className="sb-brand-mark"/>}
            {desktop && !isMobile && <Buildings size={15} className="sb-workspace-caret" aria-hidden="true"/>}
            {!collapsed && (
              <>
                <span className="sb-company-name">{company.name}</span>
                <CaretUpDown size={13} className="sb-workspace-caret" aria-hidden="true"/>
              </>
            )}
          </button>

          {isMobile ? (
            <button
              type="button"
              className="icon-btn sb-toggle-btn"
              aria-label="关闭菜单"
              onClick={onClose}
            >
              <X size={16} aria-hidden="true"/>
            </button>
          ) : !collapsed && !desktop ? (
            <button
              type="button"
              className="icon-btn sb-toggle-btn"
              aria-label="收起侧边栏"
              title="收起侧边栏"
              onClick={onToggleSidebar}
            >
              <SidebarSimple size={16} aria-hidden="true"/>
            </button>
          ) : null}
        </div>
      )}

      {collapsed && !isMobile && !desktop && (
        <div className="sb-expand-row">
          <button
            type="button"
            className="icon-btn sb-expand-btn"
            aria-label="展开侧边栏"
            title="展开侧边栏"
            onClick={onToggleSidebar}
          >
            <SidebarSimple size={16} aria-hidden="true"/>
          </button>
        </div>
      )}

      <nav className="sb-nav" aria-label="主导航">
        {items.map(item => {
          const isCurrentSection = activePrimary === item.id;
          if (!isExpandableGroup(item.id)) {
            const showBotsBadge = item.id === 'bots' && pendingBotReviewCount > 0;
            const badgeText = pendingBotReviewCount > 99 ? '99+' : String(pendingBotReviewCount);
            return (
              <Link
                key={item.id}
                to={item.to}
                className={`sb-row${isCurrentSection ? ' is-active' : ''}${showBotsBadge ? ' has-sb-count' : ''}`}
                aria-current={isCurrentSection ? 'page' : undefined}
                title={collapsed ? (showBotsBadge ? `${item.label}（${pendingBotReviewCount} 条待核对）` : item.label) : undefined}
                aria-label={collapsed ? (showBotsBadge ? `${item.label}，${pendingBotReviewCount} 条待核对` : item.label) : undefined}
              >
                {primaryIcon(item.id, isCurrentSection)}
                {!collapsed && <span className="sb-row-label">{item.label}</span>}
                {showBotsBadge && (
                  <span
                    className={`sb-badge nav-count bot-tabular${collapsed ? ' is-rail' : ''}`}
                    title={`有 ${pendingBotReviewCount} 条待核对建议`}
                  >
                    {badgeText}
                  </span>
                )}
              </Link>
            );
          }

          const groupId = item.id;
          const expanded = expandedGroups.includes(groupId);

          if (collapsed) {
            const popoverOpen = popover?.group === groupId;
            return (
              <div key={groupId} className="sb-group">
                <button
                  type="button"
                  data-sb-group-trigger={groupId}
                  className={`sb-row sb-group-btn${isCurrentSection ? ' is-active' : ''}${popoverOpen ? ' is-popover-open' : ''}`}
                  aria-expanded={popoverOpen}
                  aria-label={item.label}
                  title={item.label}
                  onClick={event => openCollapsedPopover(groupId, event)}
                >
                  {primaryIcon(groupId, isCurrentSection)}
                </button>
              </div>
            );
          }

          return (
            <div key={groupId} className={`sb-group${expanded ? ' is-expanded' : ''}`}>
              <button
                type="button"
                className={`sb-row sb-group-btn${isCurrentSection ? ' has-active-child' : ''}`}
                aria-expanded={expanded}
                onClick={() => toggleGroup(groupId)}
              >
                {primaryIcon(groupId, isCurrentSection)}
                <span className="sb-row-label">{item.label}</span>
                <CaretRight size={13} className="sb-caret" aria-hidden="true"/>
              </button>
              {expanded && renderGroupChildren(groupId)}
            </div>
          );
        })}
      </nav>

      <div className="sb-footer">
        {desktop && collapsed && !isMobile && (
          <button
            type="button"
            className="sb-row"
            onClick={switchCompany}
            title={`当前公司：${company.name}（点击切换）`}
            aria-label={`当前公司 ${company.name}，点击切换`}
          >
            <Buildings size={16} aria-hidden="true"/>
          </button>
        )}

        {!openAccess && (
          <div className="sb-account">
            <span className="sb-avatar" aria-hidden="true" title={user.name}>{userInitial(user.name)}</span>
            {!collapsed && <span className="sb-user-name" title={user.name}>{user.name}</span>}
            {!standalone && (
              <button
                type="button"
                className="icon-btn sb-logout-btn"
                aria-label="退出登录"
                title="退出登录"
                onClick={onSignOut}
              >
                <SignOut size={15} aria-hidden="true"/>
              </button>
            )}
          </div>
        )}
      </div>

      {collapsed && popover && popoverGroupItem && (
        <div
          ref={popoverRef}
          className="sb-popover"
          style={{top: `${popover.top}px`, maxHeight: `${popover.maxHeight}px`}}
          role="dialog"
          aria-label={popoverGroupItem.label}
        >
          <div className="sb-popover-title">{popoverGroupItem.label}</div>
          {renderGroupChildren(popover.group, true)}
        </div>
      )}
    </aside>
  );
}

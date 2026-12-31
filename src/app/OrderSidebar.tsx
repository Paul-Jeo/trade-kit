import {useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent} from 'react';
import {Link, NavLink, useLocation, useSearchParams} from 'react-router-dom';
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
import {
  LinearAiNodeIcon,
  LinearBookIcon,
  LinearBuildingIcon,
  LinearCalPinIcon,
  LinearChatsIcon,
  LinearChevronDownIcon,
  LinearChevronLeftIcon,
  LinearChevronRightIcon,
  LinearCloseIcon,
  LinearCompassIcon,
  LinearDesktopIcon,
  LinearDockLeftIcon,
  LinearDocsIcon,
  LinearFolderIcon,
  LinearGearIcon,
  LinearGridIcon,
  LinearLayoutIcon,
  LinearListIcon,
  LinearMegaphoneIcon,
  LinearMetaIcon,
  LinearNotebookIcon,
  LinearPlugIcon,
  LinearPlusIcon,
  LinearRadarIcon,
  LinearRobotIcon,
  LinearSignOutIcon,
  LinearTranslateIcon,
  LinearUsersIcon,
  LinearWhatsAppIcon,
  LinearWorkflowIcon,
  LinearZaloIcon,
} from '../shared/LinearIcons';
import {useStore} from '../shared/store-context';
import {
  POPOVER_VIEWPORT_MARGIN,
  activePrimarySection,
  activeTradeGuideSection,
  chatPlatformItems,
  chatPlatformPath,
  clampPopoverLayout,
  customerSubnavItems,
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
  type PrimaryNavItem,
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

function primaryIcon(id: PrimarySection) {
  if (id === 'overview') return <LinearGridIcon size={16}/>;
  if (id === 'chat') return <LinearChatsIcon size={16}/>;
  if (id === 'prospecting') return <LinearRadarIcon size={16}/>;
  if (id === 'customers') return <LinearUsersIcon size={16}/>;
  if (id === 'orders') return <LinearDocsIcon size={16}/>;
  if (id === 'bots') return <LinearRobotIcon size={16}/>;
  if (id === 'library') return <LinearBookIcon size={16}/>;
  if (id === 'trade-guide') return <LinearCompassIcon size={16}/>;
  return <LinearGearIcon size={16}/>;
}

function tradeGuideSectionIcon(id: TradeGuideSectionId) {
  if (id === 'intro') return <LinearBookIcon size={14}/>;
  if (id === 'workflow') return <LinearWorkflowIcon size={14}/>;
  if (id === 'marketing') return <LinearMegaphoneIcon size={14}/>;
  return <LinearChatsIcon size={14}/>;
}

function settingIcon(id: SettingsSectionId) {
  if (id === 'companies') return <LinearBuildingIcon size={14}/>;
  if (id === 'members') return <LinearUsersIcon size={14}/>;
  if (id === 'ai-accounts') return <LinearAiNodeIcon size={14}/>;
  if (id === 'internal-channels') return <LinearChatsIcon size={14}/>;
  if (id === 'desktop') return <LinearDesktopIcon size={14}/>;
  return <LinearPlugIcon size={14}/>;
}

function chatPlatformIcon(id: ChatPlatform) {
  if (id === 'whatsapp') return <LinearWhatsAppIcon size={14}/>;
  if (id === 'meta') return <LinearMetaIcon size={14}/>;
  return <LinearZaloIcon size={14}/>;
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
  });
  const primaryZoneItems = items.filter(item => item.zone === 'primary');
  const toolZoneItems = items.filter(item => item.zone === 'tools');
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
    if (isMobile || !popoverGroup) return;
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
  }, [isMobile, collapsed, popoverGroup, currentOrderId, orderBranchState, orderDocsState]);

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

  const openPopover = (id: ExpandableGroupId, event: ReactMouseEvent<HTMLButtonElement>) => {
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
  const inCustomersList = lowerPath === '/customers' || lowerPath.startsWith('/customers/');
  const inItineraries = lowerPath === '/itineraries' || lowerPath.startsWith('/itineraries/');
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

    if (groupId === 'customers') {
      return (
        <ul className={listClass}>
          {customerSubnavItems.map(item => {
            const active = item.to === '/itineraries' ? inItineraries : inCustomersList;
            return (
              <li key={item.to} className="sb-tree-item">
                <Link
                  to={item.to}
                  className={`sb-leaf${active ? ' is-active' : ''}`}
                  aria-current={active ? 'page' : undefined}
                >
                  {item.to === '/itineraries' ? (
                    <LinearCalPinIcon size={14}/>
                  ) : (
                    <LinearListIcon size={14}/>
                  )}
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
                    <LinearPlusIcon size={14}/>
                  ) : item.to === '/orders/templates' ? (
                    <LinearLayoutIcon size={14}/>
                  ) : (
                    <LinearDocsIcon size={14}/>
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
                <LinearDocsIcon size={13}/>
                <span className="sb-order-code">{currentOrder.number || '未填写编号'}</span>
                {!inPopover && <LinearChevronRightIcon size={12} className="sb-caret"/>}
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
                      <LinearFolderIcon size={13}/>
                      <span className="sb-row-label">单据视图</span>
                      {!docsOpen && totalVisibleDocMissing > 0 && (
                        <span className="sb-badge" title={`当前阶段单据还有 ${totalVisibleDocMissing} 项要填`}>
                          {totalVisibleDocMissing}
                        </span>
                      )}
                      {!inPopover && <LinearChevronRightIcon size={12} className="sb-caret"/>}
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
                  <LinearBookIcon size={14}/>
                ) : item.to === '/knowledge' ? (
                  <LinearNotebookIcon size={14}/>
                ) : (
                  <LinearTranslateIcon size={14}/>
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

  const renderNavItem = (item: PrimaryNavItem) => {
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
          {primaryIcon(item.id)}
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
            onClick={event => openPopover(groupId, event)}
          >
            {primaryIcon(groupId)}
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
          {primaryIcon(groupId)}
          <span className="sb-row-label">{item.label}</span>
          <LinearChevronRightIcon size={13} className="sb-caret"/>
        </button>
        {expanded && renderGroupChildren(groupId)}
      </div>
    );
  };

  const sidebarClasses = [
    'app-sidebar',
    collapsed ? 'is-collapsed' : '',
    mobileOpen ? 'is-open' : '',
  ].filter(Boolean).join(' ');

  const popoverTitle = popover
    ? popover.group === 'settings'
      ? '设置'
      : items.find(i => i.id === popover.group)?.label
    : undefined;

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
            {(!desktop || isMobile) && <BrandMark size={18} className="sb-brand-mark"/>}
            {desktop && !isMobile && <LinearBuildingIcon size={15} className="sb-workspace-caret"/>}
            {!collapsed && (
              <>
                <span className="sb-company-name">{company.name}</span>
                <LinearChevronDownIcon size={13} className="sb-workspace-caret"/>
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
              <LinearCloseIcon size={16}/>
            </button>
          ) : !collapsed && !desktop ? (
            <button
              type="button"
              className="icon-btn sb-toggle-btn"
              aria-label="收起侧边栏"
              title="收起侧边栏"
              onClick={onToggleSidebar}
            >
              <LinearChevronLeftIcon size={14}/>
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
            <LinearDockLeftIcon size={16}/>
          </button>
        </div>
      )}

      <nav className="sb-nav" aria-label="主导航">
        {primaryZoneItems.map(renderNavItem)}
        {toolZoneItems.length > 0 && <div className="sb-sep" aria-hidden="true"/>}
        {toolZoneItems.map(renderNavItem)}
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
            <LinearBuildingIcon size={16}/>
          </button>
        )}

        {!openAccess && (
          <div className="sb-account" title={user.name}>
            <span className="sb-avatar" aria-hidden="true">{userInitial(user.name)}</span>
            {!collapsed && <span className="sb-user-name">{user.name}</span>}
          </div>
        )}

        <div className="sb-footer-actions">
          {settingItems.length > 0 && (
            isMobile ? (
              <Link
                to={settingsPath(activeSetting ?? settingItems[0].id)}
                className={`icon-btn sb-footer-btn${activePrimary === 'settings' ? ' is-active' : ''}`}
                aria-label="设置"
                title="设置"
                aria-current={activePrimary === 'settings' ? 'page' : undefined}
              >
                <LinearGearIcon size={16}/>
              </Link>
            ) : (
              <button
                type="button"
                data-sb-group-trigger="settings"
                className={`icon-btn sb-footer-btn${activePrimary === 'settings' || popover?.group === 'settings' ? ' is-active' : ''}`}
                aria-expanded={popover?.group === 'settings'}
                aria-label="设置"
                title="设置"
                onClick={event => openPopover('settings', event)}
              >
                <LinearGearIcon size={16}/>
              </button>
            )
          )}

          {!openAccess && !standalone && (
            <button
              type="button"
              className="icon-btn sb-logout-btn"
              aria-label="退出登录"
              title="退出登录"
              onClick={onSignOut}
            >
              <LinearSignOutIcon size={15}/>
            </button>
          )}
        </div>
      </div>

      {!isMobile && popover && popoverTitle && (
        <div
          ref={popoverRef}
          className={`sb-popover${collapsed ? '' : ' is-from-expanded'}`}
          style={{top: `${popover.top}px`, maxHeight: `${popover.maxHeight}px`}}
          role="dialog"
          aria-label={popoverTitle}
        >
          <div className="sb-popover-title">{popoverTitle}</div>
          {renderGroupChildren(popover.group, true)}
        </div>
      )}
    </aside>
  );
}

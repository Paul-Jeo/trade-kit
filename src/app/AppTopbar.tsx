import type {ReactNode, RefObject} from 'react';
import {Link} from 'react-router-dom';
import {ClockCounterClockwise, List, Plus, SidebarSimple} from '@phosphor-icons/react';
import {orderPath} from '../documents';
import type {Quote} from '../domain';
import {useCompany} from '../shared/current-company';

export function AppTopbar({
  hasSubnav,
  subnavCollapsed,
  onToggleSubnav,
  mobileMenuOpen,
  onOpenMobileMenu,
  menuTrigger,
  inOrderView,
  recentOrder,
  accountMenu,
}: {
  hasSubnav: boolean;
  subnavCollapsed: boolean;
  onToggleSubnav: () => void;
  mobileMenuOpen: boolean;
  onOpenMobileMenu: () => void;
  menuTrigger: RefObject<HTMLButtonElement | null>;
  inOrderView: boolean;
  recentOrder?: Quote;
  accountMenu?: ReactNode;
}) {
  const {company, switchCompany} = useCompany();
  const recentNumber = recentOrder?.number || '未编号';

  return (
    <header className="app-topbar">
      <div className="app-topbar-left">
        <button
          ref={menuTrigger}
          type="button"
          className="btn quiet mobile-menu-trigger"
          aria-controls="app-sidebar"
          aria-expanded={mobileMenuOpen}
          onClick={onOpenMobileMenu}
        >
          <List size={18} aria-hidden/>
          <span>菜单</span>
        </button>

        {hasSubnav && (
          <button
            type="button"
            className="btn quiet subnav-toggle"
            aria-controls="app-sub-sidebar"
            aria-expanded={!subnavCollapsed}
            title={subnavCollapsed ? '展开二级菜单' : '收起二级菜单'}
            aria-label={subnavCollapsed ? '展开二级菜单' : '收起二级菜单'}
            onClick={onToggleSubnav}
          >
            <SidebarSimple size={17} weight={subnavCollapsed ? 'regular' : 'fill'} aria-hidden/>
            <span className="subnav-toggle-label">{subnavCollapsed ? '展开导航' : '收起导航'}</span>
          </button>
        )}

        <div className="topbar-company">
          <span className="topbar-company-label">当前公司</span>
          <strong className="topbar-company-name" title={company.name}>{company.name}</strong>
          <button type="button" className="btn quiet topbar-switch-btn" onClick={switchCompany}>切换</button>
        </div>
      </div>

      <div className="app-topbar-right">
        {!inOrderView && recentOrder && (
          <Link
            className="topbar-recent-order"
            to={orderPath(recentOrder)}
            title={recentOrder.customer ? `继续最近订单：${recentNumber} · ${recentOrder.customer}` : `继续最近订单：${recentNumber}`}
          >
            <ClockCounterClockwise size={14} aria-hidden/>
            <span>继续订单 · <strong className="mono">{recentNumber}</strong></span>
          </Link>
        )}

        <Link
          className={`btn topbar-new-order${inOrderView ? ' is-subtle' : ''}`}
          to="/orders/new"
        >
          <Plus size={14} aria-hidden/>
          <span>新建订单</span>
        </Link>

        {accountMenu}
      </div>
    </header>
  );
}

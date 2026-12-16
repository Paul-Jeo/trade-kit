import type {ReactNode, RefObject} from 'react';
import {Buildings, CaretUpDown, List, SidebarSimple} from '@phosphor-icons/react';
import {useCompany} from '../shared/current-company';

export function AppTopbar({
  hasSubnav,
  subnavCollapsed,
  onToggleSubnav,
  mobileMenuOpen,
  onOpenMobileMenu,
  menuTrigger,
  accountMenu,
}: {
  hasSubnav: boolean;
  subnavCollapsed: boolean;
  onToggleSubnav: () => void;
  mobileMenuOpen: boolean;
  onOpenMobileMenu: () => void;
  menuTrigger: RefObject<HTMLButtonElement | null>;
  accountMenu?: ReactNode;
}) {
  const {company, switchCompany} = useCompany();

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
          <List size={18} aria-hidden="true" />
          <span>菜单</span>
        </button>

        {hasSubnav && subnavCollapsed && (
          <button
            type="button"
            className="icon-btn subnav-expand-btn"
            aria-controls="app-sub-sidebar"
            aria-expanded={false}
            title="展开二级菜单"
            aria-label="展开二级菜单"
            onClick={onToggleSubnav}
          >
            <SidebarSimple size={17} aria-hidden="true" />
          </button>
        )}

        <button
          type="button"
          className="topbar-workspace-btn"
          onClick={switchCompany}
          title={`当前公司：${company.name}（点击切换）`}
          aria-label={`当前公司 ${company.name}，点击切换`}
        >
          <Buildings size={15} className="topbar-workspace-icon" aria-hidden="true" />
          <span className="topbar-company-name">{company.name}</span>
          <CaretUpDown size={13} className="topbar-workspace-caret" aria-hidden="true" />
        </button>
      </div>

      {accountMenu && <div className="app-topbar-right">{accountMenu}</div>}
    </header>
  );
}

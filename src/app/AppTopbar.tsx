import type {RefObject} from 'react';
import {CaretUpDown, List} from '@phosphor-icons/react';
import {BrandMark} from '../shared/BrandMark';
import {useCompany} from '../shared/current-company';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';

export function AppTopbar({
  mobileMenuOpen,
  onOpenMobileMenu,
  menuTrigger,
  botTrigger,
}: {
  mobileMenuOpen: boolean;
  onOpenMobileMenu: () => void;
  menuTrigger: RefObject<HTMLButtonElement | null>;
  botTrigger?: RefObject<HTMLButtonElement | null>;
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

        <button
          type="button"
          className="topbar-workspace-btn"
          onClick={switchCompany}
          title={`当前公司：${company.name}（点击切换）`}
          aria-label={`当前公司 ${company.name}，点击切换`}
        >
          <BrandMark size={20} className="topbar-workspace-icon" />
          <span className="topbar-company-name">{company.name}</span>
          <CaretUpDown size={13} className="topbar-workspace-caret" aria-hidden="true" />
        </button>
      </div>

      <ShellRightPanelToggle placement="topbar" triggerRef={botTrigger}/>
    </header>
  );
}

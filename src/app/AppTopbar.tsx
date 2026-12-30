import type {RefObject} from 'react';
import {BrandMark} from '../shared/BrandMark';
import {useCompany} from '../shared/current-company';
import {LinearChevronDownIcon, LinearMenuIcon} from '../shared/LinearIcons';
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
          <LinearMenuIcon size={16} />
          <span>菜单</span>
        </button>

        <button
          type="button"
          className="topbar-workspace-btn"
          onClick={switchCompany}
          title={`当前公司：${company.name}（点击切换）`}
          aria-label={`当前公司 ${company.name}，点击切换`}
        >
          <BrandMark size={18} className="topbar-workspace-icon" />
          <span className="topbar-company-name">{company.name}</span>
          <LinearChevronDownIcon size={13} className="topbar-workspace-caret" />
        </button>
      </div>

      <ShellRightPanelToggle placement="topbar" triggerRef={botTrigger}/>
    </header>
  );
}

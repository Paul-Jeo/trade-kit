import {useEffect, useLayoutEffect} from 'react';
import {BrandMark} from './BrandMark.tsx';
import {
  desktopTitlebarClassName,
  isDesktopApp,
  resolveDesktopPlatform,
  syncDesktopWindowTheme,
} from './desktop-titlebar.ts';
import {SidebarPaneIcon, botSidebarShortcutHint} from './ShellRightPanelToggle.tsx';
import {useShellChrome} from './shell-chrome.tsx';

export function DesktopTitlebar() {
  const desktop = isDesktopApp();
  const platform = desktop ? resolveDesktopPlatform() : 'win32';
  const {hasSidebar, sidebarCollapsed, onToggleSidebar, rightPanel} = useShellChrome();

  useLayoutEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.classList.toggle('has-desktop-titlebar', desktop);
    return () => {
      root.classList.remove('has-desktop-titlebar');
    };
  }, [desktop]);

  useEffect(() => {
    if (!desktop || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      syncDesktopWindowTheme(media.matches);
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [desktop]);

  if (!desktop) return null;

  const classes = [
    desktopTitlebarClassName(platform),
    hasSidebar ? 'has-orca-shell' : '',
    hasSidebar && !sidebarCollapsed ? 'is-left-expanded' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <header
      className={classes}
      aria-label="Vela 窗口标题栏"
      data-desktop-platform={platform}
    >
      <div className="desktop-titlebar-inner">
        <div className="desktop-titlebar-left">
          <span className="desktop-titlebar-identity" title="Vela">
            <BrandMark size={16} className="desktop-titlebar-mark"/>
          </span>
          {hasSidebar && onToggleSidebar && (
            <button
              type="button"
              className={`desktop-titlebar-pane-btn${!sidebarCollapsed ? ' is-active' : ''}`}
              aria-label={sidebarCollapsed ? '展开左侧边栏' : '收起左侧边栏'}
              title={sidebarCollapsed ? '展开左侧边栏' : '收起左侧边栏'}
              aria-pressed={!sidebarCollapsed}
              onClick={onToggleSidebar}
            >
              <SidebarPaneIcon side="left" active={!sidebarCollapsed}/>
            </button>
          )}
        </div>

        <div className="desktop-titlebar-right">
          {rightPanel && (
            <button
              type="button"
              className={`desktop-titlebar-pane-btn${rightPanel.open ? ' is-active' : ''}`}
              aria-label={rightPanel.label}
              title={`${rightPanel.label}（${botSidebarShortcutHint()}）`}
              aria-pressed={rightPanel.open}
              data-shell-right-toggle="electron"
              onClick={rightPanel.toggle}
            >
              <SidebarPaneIcon side="right" active={rightPanel.open}/>
              {(rightPanel.unreadCount ?? 0) > 0 && (
                <span className="shell-rp-dot" aria-hidden="true"/>
              )}
            </button>
          )}
        </div>
      </div>
    </header>
  );
}

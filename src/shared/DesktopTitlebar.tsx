import {useEffect, useLayoutEffect} from 'react';
import {BrandMark} from './BrandMark.tsx';
import {
  desktopTitlebarClassName,
  isDesktopApp,
  resolveDesktopPlatform,
  syncDesktopWindowTheme,
} from './desktop-titlebar.ts';
import {useShellChrome} from './shell-chrome.tsx';

function SidebarPaneIcon({side, active}: {side: 'left' | 'right'; active: boolean}) {
  return (
    <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect x="2.5" y="3.5" width="15" height="13" rx="2.4" stroke="currentColor" strokeWidth="1.5"/>
      {side === 'left' ? (
        <>
          <line x1="7.5" y1="3.5" x2="7.5" y2="16.5" stroke="currentColor" strokeWidth="1.5"/>
          {active && <rect x="3.5" y="4.5" width="3.2" height="11" rx="1" fill="currentColor" opacity="0.28"/>}
        </>
      ) : (
        <>
          <line x1="12.5" y1="3.5" x2="12.5" y2="16.5" stroke="currentColor" strokeWidth="1.5"/>
          {active && <rect x="13.3" y="4.5" width="3.2" height="11" rx="1" fill="currentColor" opacity="0.28"/>}
        </>
      )}
    </svg>
  );
}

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
              title={rightPanel.label}
              aria-pressed={rightPanel.open}
              onClick={rightPanel.toggle}
            >
              <SidebarPaneIcon side="right" active={rightPanel.open}/>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}

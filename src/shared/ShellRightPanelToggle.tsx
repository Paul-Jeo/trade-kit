import type {RefObject} from 'react';
import {isDesktopApp} from './desktop-titlebar.ts';
import {useShellChrome} from './shell-chrome.tsx';

export function SidebarPaneIcon({side, active}: {side: 'left' | 'right'; active: boolean}) {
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

export function botSidebarShortcutHint(): string {
  if (typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)) {
    return '⌘.';
  }
  return 'Ctrl+.';
}

export function shouldTriggerBotSidebarShortcut(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey) return false;
  if (!(event.metaKey || event.ctrlKey)) return false;
  return event.key === '.' || event.code === 'Period';
}

/**
 * Unified right-panel toggle button for Desktop Web page headers and Mobile AppTopbar.
 * Electron renders its single toggle in DesktopTitlebar instead, ensuring strictly one entry per screen.
 */
export function ShellRightPanelToggle({
  placement = 'header',
  triggerRef,
  className = '',
}: {
  placement?: 'header' | 'topbar';
  triggerRef?: RefObject<HTMLButtonElement | null>;
  className?: string;
}) {
  const {rightPanel} = useShellChrome();
  const desktop = isDesktopApp();

  if (!rightPanel) return null;
  if (desktop && placement === 'header') return null;

  const shortcut = botSidebarShortcutHint();
  const unread = rightPanel.unreadCount ?? 0;
  const titleText = unread > 0
    ? `${rightPanel.label}（${shortcut} · ${unread} 条待处理）`
    : `${rightPanel.label}（${shortcut}）`;

  return (
    <button
      ref={triggerRef}
      type="button"
      className={`shell-rp-toggle is-${placement}${rightPanel.open ? ' is-active' : ''}${className ? ` ${className}` : ''}`}
      aria-label={rightPanel.label}
      title={titleText}
      aria-pressed={rightPanel.open}
      data-shell-right-toggle={placement}
      onClick={rightPanel.toggle}
    >
      <SidebarPaneIcon side="right" active={rightPanel.open}/>
      {unread > 0 && <span className="shell-rp-dot" aria-hidden="true"/>}
    </button>
  );
}

import {useEffect, useLayoutEffect} from 'react';
import {BrandMark} from './BrandMark.tsx';
import {
  desktopTitlebarClassName,
  isDesktopApp,
  resolveDesktopPlatform,
  syncDesktopWindowTheme,
} from './desktop-titlebar.ts';

export function DesktopTitlebar() {
  const desktop = isDesktopApp();
  const platform = desktop ? resolveDesktopPlatform() : 'win32';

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

  return (
    <header
      className={desktopTitlebarClassName(platform)}
      aria-label="Vela 窗口标题栏"
      data-desktop-platform={platform}
    >
      <div className="desktop-titlebar-inner">
        <span className="desktop-titlebar-identity">
          <BrandMark size={16} className="desktop-titlebar-mark"/>
          <span className="desktop-titlebar-brand">Vela</span>
        </span>
      </div>
    </header>
  );
}

export const DESKTOP_TITLEBAR_HEIGHT = 36;

export type DesktopPlatform = 'darwin' | 'win32' | 'linux';

export interface DesktopTitlebarBridgeLike {
  platform?: unknown;
  setWindowTheme?: (theme: 'dark' | 'light') => unknown;
}

export interface DesktopWindowLike {
  tradeKitDesktop?: unknown;
  navigator?: {
    userAgent?: string;
    platform?: string;
  };
}

function resolveWindow(win?: DesktopWindowLike | null): DesktopWindowLike | null {
  if (win !== undefined) return win;
  return typeof window !== 'undefined' ? (window as unknown as DesktopWindowLike) : null;
}

function readBridge(win?: DesktopWindowLike | null): DesktopTitlebarBridgeLike | null {
  const target = resolveWindow(win);
  if (!target || typeof target !== 'object') return null;
  const raw = target.tradeKitDesktop;
  if (!raw || typeof raw !== 'object') return null;
  return raw as DesktopTitlebarBridgeLike;
}

export function isDesktopApp(win?: DesktopWindowLike | null): boolean {
  return readBridge(win) !== null;
}

export function resolveDesktopPlatform(
  win?: DesktopWindowLike | null,
  nav?: {userAgent?: string; platform?: string} | null,
): DesktopPlatform {
  const bridge = readBridge(win);
  const rawPlatform = bridge?.platform;
  if (rawPlatform === 'darwin' || rawPlatform === 'win32' || rawPlatform === 'linux') {
    return rawPlatform;
  }
  const sourceNav =
    nav !== undefined
      ? nav
      : (resolveWindow(win)?.navigator ?? (typeof navigator !== 'undefined' ? navigator : null));
  const hint = `${sourceNav?.platform ?? ''} ${sourceNav?.userAgent ?? ''}`;
  if (/mac|darwin/i.test(hint)) return 'darwin';
  if (/win/i.test(hint)) return 'win32';
  return 'linux';
}

export function syncDesktopWindowTheme(isDark: boolean, win?: DesktopWindowLike | null): boolean {
  const bridge = readBridge(win);
  if (!bridge || typeof bridge.setWindowTheme !== 'function') return false;
  try {
    const result = bridge.setWindowTheme(isDark ? 'dark' : 'light');
    if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
      void Promise.resolve(result).catch(() => {});
    }
    return true;
  } catch {
    return false;
  }
}

export function desktopTitlebarClassName(platform: DesktopPlatform): string {
  return `desktop-titlebar is-${platform}`;
}

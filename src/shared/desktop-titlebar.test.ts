import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {
  DESKTOP_TITLEBAR_HEIGHT,
  desktopTitlebarClassName,
  isDesktopApp,
  resolveDesktopPlatform,
  syncDesktopWindowTheme,
} from './desktop-titlebar.ts';

test('isDesktopApp detects Electron desktop bridge and stays false on plain web', () => {
  assert.equal(DESKTOP_TITLEBAR_HEIGHT, 36);
  assert.equal(isDesktopApp(null), false);
  assert.equal(isDesktopApp({}), false);
  assert.equal(isDesktopApp({tradeKitDesktop: null}), false);
  assert.equal(isDesktopApp({tradeKitDesktop: {}}), true);
});

test('resolveDesktopPlatform prefers bridge platform and falls back to navigator hints', () => {
  assert.equal(resolveDesktopPlatform({tradeKitDesktop: {platform: 'darwin'}}), 'darwin');
  assert.equal(resolveDesktopPlatform({tradeKitDesktop: {platform: 'win32'}}), 'win32');
  assert.equal(resolveDesktopPlatform({tradeKitDesktop: {platform: 'linux'}}), 'linux');

  assert.equal(
    resolveDesktopPlatform({tradeKitDesktop: {}}, {userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'}),
    'darwin',
  );
  assert.equal(
    resolveDesktopPlatform({tradeKitDesktop: {}}, {userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'}),
    'win32',
  );
  assert.equal(
    resolveDesktopPlatform({tradeKitDesktop: {}}, {userAgent: 'Mozilla/5.0 (X11; Linux x86_64)'}),
    'linux',
  );

  assert.equal(desktopTitlebarClassName('darwin'), 'desktop-titlebar is-darwin');
  assert.equal(desktopTitlebarClassName('win32'), 'desktop-titlebar is-win32');
  assert.equal(desktopTitlebarClassName('linux'), 'desktop-titlebar is-linux');
});

test('syncDesktopWindowTheme forwards dark/light theme and tolerates missing or failing hooks', () => {
  const calls: string[] = [];
  assert.equal(syncDesktopWindowTheme(true, {}), false);
  assert.equal(
    syncDesktopWindowTheme(true, {
      tradeKitDesktop: {
        setWindowTheme: (theme: 'dark' | 'light') => {
          calls.push(theme);
          return Promise.resolve();
        },
      },
    }),
    true,
  );
  assert.equal(
    syncDesktopWindowTheme(false, {
      tradeKitDesktop: {
        setWindowTheme: (theme: 'dark' | 'light') => {
          calls.push(theme);
        },
      },
    }),
    true,
  );
  assert.deepEqual(calls, ['dark', 'light']);

  assert.equal(
    syncDesktopWindowTheme(true, {
      tradeKitDesktop: {
        setWindowTheme: () => {
          throw new Error('bridge unavailable');
        },
      },
    }),
    false,
  );
});

test('Orca-style 36px desktop titlebar CSS preserves Win/Mac safe zones and full-height shell offsets', () => {
  const shellCss = readFileSync(join(process.cwd(), 'src/styles/theme/shell.css'), 'utf8');
  const chatCss = readFileSync(join(process.cwd(), 'src/styles/chat.css'), 'utf8');
  const botsCss = readFileSync(join(process.cwd(), 'src/styles/theme/bots.css'), 'utf8');

  assert.match(shellCss, /--desktop-titlebar-height:\s*36px/);
  assert.match(shellCss, /-webkit-app-region:\s*drag/);
  assert.match(shellCss, /-webkit-app-region:\s*no-drag/);
  assert.match(shellCss, /\.desktop-titlebar\.is-darwin[\s\S]*padding-left:\s*78px/);
  assert.match(shellCss, /\.desktop-titlebar\.is-win32[\s\S]*padding-right:\s*140px/);
  assert.match(shellCss, /\.app-sidebar[\s\S]*top:\s*var\(--desktop-titlebar-height,\s*0px\)/);
  assert.match(chatCss, /height:\s*calc\(100dvh\s*-\s*var\(--desktop-titlebar-height,\s*0px\)\)/);
  assert.match(botsCss, /height:\s*calc\(100dvh\s*-\s*var\(--desktop-titlebar-height,\s*0px\)\)/);
});

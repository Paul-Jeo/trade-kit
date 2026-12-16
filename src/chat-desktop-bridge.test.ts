import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  isSameOriginUrl, normalizeCertFingerprint, normalizeDesktopBounds, shouldHideNativeOverlay,
} from './chat-desktop-bridge.ts';

test('desktop bounds clip within content coordinates without int32 overflow', () => {
  const viewport = {width: 900, height: 700};
  const rect = {x: 300, y: 0, width: 600, height: 200};
  assert.deepEqual(normalizeDesktopBounds({...rect, extra: true}, viewport), rect);
  assert.deepEqual(normalizeDesktopBounds({...rect, width: 2147483647, y: 699}, viewport), {...rect, y: 699, height: 1});
  for (const value of [null, [], {}, false, {width: 5}]) {
    assert.equal(normalizeDesktopBounds(value, viewport), null);
    assert.equal(normalizeDesktopBounds(rect, value), null);
  }
  for (const key of Object.keys(rect)) {
    for (const value of [-1, 0.5, NaN, Infinity, 2147483648, Number.MAX_SAFE_INTEGER, '10', null]) {
      assert.equal(normalizeDesktopBounds({...rect, [key]: value}, viewport), null);
    }
  }
  for (const patch of [{width: 0}, {height: 0}, {x: 900}, {y: 700}]) {
    assert.equal(normalizeDesktopBounds({...rect, ...patch}, viewport), null);
  }
  assert.equal(normalizeDesktopBounds(rect, {...viewport, height: Infinity}), null);
});

test('only complete SHA-256 hex or colon-separated octets normalize', () => {
  const hash = 'ab'.repeat(32);
  assert.equal(normalizeCertFingerprint(hash), hash);
  assert.equal(normalizeCertFingerprint('  ' + 'AB:'.repeat(31) + 'Ab '), hash);
  for (const value of [null, {}, 42, '', hash.slice(2), hash + '00', 'zz'.repeat(32), ':' + hash, hash + ':', hash + '\0']) {
    assert.equal(normalizeCertFingerprint(value), '');
  }
});

test('desktop origin checks scheme, hostname and port and rejects opaque and nested schemes', () => {
  const origin = 'https://example.org';
  assert.ok(isSameOriginUrl('https://EXAMPLE.org:443/chat?q=1#inbox', origin));
  assert.ok(isSameOriginUrl('http://localhost:5000/', 'http://localhost:5000'));
  for (const url of [null, '/chat', 'http://example.org', origin + ':123', origin + '.evil.com',
    'https://user@example.org', origin + '@evil.com', 'file:///tmp', 'javascript:void(0)', 'blob:' + origin + '/foo']) {
    assert.equal(isSameOriginUrl(url, origin), false);
  }
  for (const invalid of [null, 'null', 'file:///a', 'data:,hi', 'blob:' + origin + '/foo']) {
    assert.equal(isSameOriginUrl(invalid, invalid), false);
    assert.equal(isSameOriginUrl(origin, invalid), false);
  }
});

test('only a visible live chat without a modal may show the native child view', () => {
  for (const inLiveChatMode of [true, false]) for (const hasModalOpen of [true, false]) for (const visible of [true, false]) {
    assert.equal(shouldHideNativeOverlay({inLiveChatMode, hasModalOpen, visible}), !(inLiveChatMode && !hasModalOpen && visible));
  }
});

import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  normalizeWhatsAppZoom, normalizeSendTranslateConfig, normalizeDesktopPlatform,
  isSameOriginUrl, normalizeCertFingerprint, normalizeDesktopBounds, shouldHideNativeOverlay,
} from './chat-desktop-bridge.ts';
import {
  CHAT_PLATFORMS, DEFAULT_CHAT_PLATFORM, chatPlatformOfKey, isChatPlatform, isMetaKey, isZaloKey,
  normalizeChatPlatform, parseMetaPeerKey,
} from './chat-types.ts';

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

test('WhatsApp zoom validates before rounding and rejects coercion', () => {
  for (const n of [0.7, 0.85, 1, 1.2]) assert.equal(normalizeWhatsAppZoom(n), n);
  assert.equal(normalizeWhatsAppZoom(0.856), 0.86);
  for (const value of [0.69, 0.6999, 1.201, 1.21, NaN, Infinity, -Infinity, '1', null, undefined, {}, true]) {
    assert.equal(normalizeWhatsAppZoom(value), null);
  }
});

test('desktop send settings require own properties and supported foreign languages and tones', () => {
  const valid = {enabled: false, targetLang: 'follow', tone: 'standard'};
  for (const config of [valid, {...valid, targetLang: 'en', tone: 'formal'}, {...valid, enabled: true, targetLang: 'vi', tone: 'friendly'}]) {
    assert.deepEqual(normalizeSendTranslateConfig({...config, extra: 1}), config);
  }
  for (const bad of [null, undefined, [], {}, 1, Object.create(valid), {...valid, enabled: 1}]) {
    assert.equal(normalizeSendTranslateConfig(bad), null);
  }
  for (const bad of ['__proto__', 'toString', 'constructor', 'zh', '', 'unknown', null, 1, ['en']]) {
    assert.equal(normalizeSendTranslateConfig({...valid, targetLang: bad}), null);
    assert.equal(normalizeSendTranslateConfig({...valid, tone: bad}), null);
  }
});

test('chat platform helpers validate whatsapp, zalo, and meta keys strictly', () => {
  assert.deepEqual(CHAT_PLATFORMS, {whatsapp: 'WhatsApp', zalo: 'Zalo', meta: 'Meta Business'});
  assert.equal(DEFAULT_CHAT_PLATFORM, 'whatsapp');
  assert.equal(isChatPlatform('whatsapp'), true);
  assert.equal(isChatPlatform('zalo'), true);
  assert.equal(isChatPlatform('meta'), true);
  for (const bad of ['META', 'ZALO', 'facebook', 'telegram', '', null, undefined, 1, {}, 'toString', '__proto__']) {
    assert.equal(isChatPlatform(bad), false);
    assert.equal(normalizeDesktopPlatform(bad), null);
  }
  assert.equal(normalizeDesktopPlatform('whatsapp'), 'whatsapp');
  assert.equal(normalizeDesktopPlatform('zalo'), 'zalo');
  assert.equal(normalizeDesktopPlatform('meta'), 'meta');
  assert.equal(normalizeChatPlatform('ZALO'), 'zalo');
  assert.equal(normalizeChatPlatform(' META '), 'meta');
  assert.equal(normalizeChatPlatform('  whatsapp '), 'whatsapp');
  assert.equal(normalizeChatPlatform('unknown'), 'whatsapp');
  assert.equal(normalizeChatPlatform(null), 'whatsapp');

  assert.equal(isZaloKey('zalo:123456789012345678'), true);
  assert.equal(isZaloKey('zalo:g123456789012345678'), true);
  assert.equal(isZaloKey('zalo:'), false);
  assert.equal(isZaloKey('zalo:bad space'), false);
  assert.equal(chatPlatformOfKey('zalo:123456789012345678'), 'zalo');

  assert.equal(isMetaKey('meta:100001234567890'), true);
  assert.equal(isMetaKey('meta:1298205913382739_100003884558189'), true);
  assert.equal(isMetaKey('8613800138000@c.us'), false);
  assert.equal(isMetaKey('meta:'), false);
  assert.equal(isMetaKey('meta:bad/id'), false);
  assert.equal(isMetaKey('meta:' + 'a'.repeat(65)), false);
  assert.equal(chatPlatformOfKey('meta:100001234567890'), 'meta');
  assert.equal(chatPlatformOfKey('8613800138000@c.us'), 'whatsapp');
  assert.equal(chatPlatformOfKey('12345@lid'), 'whatsapp');
  assert.deepEqual(parseMetaPeerKey('meta:1298205913382739_100003884558189'), {
    pageId: '1298205913382739',
    threadFbid: '100003884558189',
  });
  for (const bad of ['meta:100003884558189', 'meta:_123', 'meta:123_', 'meta:1_2_3', '8613800@c.us', null]) {
    assert.equal(parseMetaPeerKey(bad), null);
  }
});

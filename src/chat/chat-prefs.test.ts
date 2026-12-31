import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHAT_PREFS_STORAGE_KEY,
  DEFAULT_CHAT_ZOOM,
  DEFAULT_QUICK_REPLIES,
  MAX_QUICK_REPLY_CONTENT_LENGTH,
  MAX_QUICK_REPLY_TITLE_LENGTH,
  addQuickReply,
  applyDesktopSendTranslateConfig,
  applyDesktopWhatsAppZoom,
  avatarInitials,
  avatarToneIndex,
  createDefaultChatPrefs,
  formatTranslateDuration,
  formatTranslateSettingsSummary,
  loadChatPrefs,
  removeQuickReply,
  resolveConfiguredTargetLang,
  sanitizeChatPrefs,
  saveChatPrefs,
  updateQuickReply,
  type StorageLike,
} from './chat-prefs.ts';

function makeMemoryStorage(): StorageLike & {map: Map<string, string>} {
  const map = new Map<string, string>();
  return {
    map,
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

test('loadChatPrefs returns safe defaults on missing, null, or corrupted storage', () => {
  const defaults = loadChatPrefs(null);
  assert.equal(defaults.leftRailCollapsed, false);
  assert.equal(defaults.waZoom, DEFAULT_CHAT_ZOOM);
  assert.equal(defaults.waZoom, 85);
  assert.equal(defaults.sendRealtimeTranslate, true);
  assert.equal(defaults.defaultSendLang, 'follow');
  assert.equal(defaults.translateTone, 'standard');
  assert.equal(defaults.quickReplies.length, DEFAULT_QUICK_REPLIES.length);

  const broken = makeMemoryStorage();
  broken.setItem(CHAT_PREFS_STORAGE_KEY, '{bad json');
  assert.deepEqual(loadChatPrefs(broken), createDefaultChatPrefs());
});

test('saveChatPrefs and loadChatPrefs round-trip valid settings and sanitize invalid fields', () => {
  const storage = makeMemoryStorage();
  const custom = {
    ...createDefaultChatPrefs(),
    leftRailCollapsed: true,
    waZoom: 90 as const,
    sendRealtimeTranslate: false,
    defaultSendLang: 'vi' as const,
    translateTone: 'formal' as const,
    quickReplies: [{id: 'q1', title: '跟进', content: 'Hi, checking in.'}],
  };
  assert.equal(saveChatPrefs(custom, storage), true);
  assert.deepEqual(loadChatPrefs(storage), custom);

  // Explicit empty quickReplies array stays empty (user deleted all replies)
  assert.equal(saveChatPrefs({...custom, quickReplies: []}, storage), true);
  assert.deepEqual(loadChatPrefs(storage).quickReplies, []);

  // Invalid field values fall back safely
  const sanitized = sanitizeChatPrefs({
    leftRailCollapsed: 'yes',
    waZoom: 125,
    sendRealtimeTranslate: 1,
    defaultSendLang: 'zh',
    translateTone: 'casual',
    quickReplies: 'bad',
  });
  assert.equal(sanitized.leftRailCollapsed, false);
  assert.equal(sanitized.waZoom, 85);
  assert.equal(sanitized.sendRealtimeTranslate, true);
  assert.equal(sanitized.defaultSendLang, 'follow');
  assert.equal(sanitized.translateTone, 'standard');
  assert.equal(sanitized.quickReplies.length, 4);
});

test('quick reply CRUD trims inputs, rejects empty entries, and removes by id', () => {
  const base = createDefaultChatPrefs().quickReplies;
  const unchanged = addQuickReply(base, {title: '   ', content: 'Hello'});
  assert.equal(unchanged.length, base.length);

  const added = addQuickReply(base, {
    id: 'custom-1',
    title: '  样品确认  ',
    content: '  We can ship samples in 3 days.  ',
  });
  assert.equal(added.length, base.length + 1);
  assert.deepEqual(added[added.length - 1], {
    id: 'custom-1',
    title: '样品确认',
    content: 'We can ship samples in 3 days.',
  });

  const removed = removeQuickReply(added, 'custom-1');
  assert.equal(removed.length, base.length);
  assert.equal(removed.some(item => item.id === 'custom-1'), false);
});

test('updateQuickReply updates built-in and custom entries in place, trims/clamps limits, guards invalid inputs, and round-trips through storage', () => {
  const base = addQuickReply(createDefaultChatPrefs().quickReplies, {
    id: 'qr-custom-edit',
    title: '初始标题',
    content: 'Initial body text.',
  });
  const originalBuiltin = {...base[1]};

  // Update built-in item in place preserving exact position and id
  const updatedBuiltin = updateQuickReply(base, 'builtin-specs', {
    title: '  规格与目的港确认  ',
    content: '  Please confirm wattage, quantity, and destination port.  ',
  });
  assert.equal(updatedBuiltin.length, base.length);
  assert.deepEqual(
    updatedBuiltin.map(item => item.id),
    base.map(item => item.id),
  );
  assert.deepEqual(updatedBuiltin[1], {
    id: 'builtin-specs',
    title: '规格与目的港确认',
    content: 'Please confirm wattage, quantity, and destination port.',
  });
  // Input array and original item remain unmutated
  assert.deepEqual(base[1], originalBuiltin);

  // Update custom item with over-limit strings (40 title / 800 content clamp)
  const longTitle = `  ${'A'.repeat(MAX_QUICK_REPLY_TITLE_LENGTH + 15)}  `;
  const longContent = `  ${'B'.repeat(MAX_QUICK_REPLY_CONTENT_LENGTH + 50)}  `;
  const clamped = updateQuickReply(updatedBuiltin, 'qr-custom-edit', {
    title: longTitle,
    content: longContent,
  });
  const editedCustom = clamped[clamped.length - 1];
  assert.equal(editedCustom.id, 'qr-custom-edit');
  assert.equal(editedCustom.title.length, MAX_QUICK_REPLY_TITLE_LENGTH);
  assert.equal(editedCustom.title, 'A'.repeat(MAX_QUICK_REPLY_TITLE_LENGTH));
  assert.equal(editedCustom.content.length, MAX_QUICK_REPLY_CONTENT_LENGTH);
  assert.equal(editedCustom.content, 'B'.repeat(MAX_QUICK_REPLY_CONTENT_LENGTH));

  // Empty/whitespace-only title or content or unknown id returns shallow copy unchanged
  const emptyTitle = updateQuickReply(clamped, 'builtin-specs', {title: '   ', content: 'Valid'});
  assert.notEqual(emptyTitle, clamped);
  assert.deepEqual(emptyTitle, clamped);

  const emptyContent = updateQuickReply(clamped, 'builtin-specs', {title: 'Valid', content: ' \n\t '});
  assert.notEqual(emptyContent, clamped);
  assert.deepEqual(emptyContent, clamped);

  const missingId = updateQuickReply(clamped, 'non-existent-id', {title: 'Valid', content: 'Valid'});
  assert.notEqual(missingId, clamped);
  assert.deepEqual(missingId, clamped);

  const blankId = updateQuickReply(clamped, '', {title: 'Valid', content: 'Valid'});
  assert.notEqual(blankId, clamped);
  assert.deepEqual(blankId, clamped);

  // Round-trip persistence through saveChatPrefs + loadChatPrefs
  const storage = makeMemoryStorage();
  const prefsToSave = {...createDefaultChatPrefs(), quickReplies: clamped};
  assert.equal(saveChatPrefs(prefsToSave, storage), true);
  const reloaded = loadChatPrefs(storage);
  assert.deepEqual(reloaded.quickReplies, clamped);
  assert.deepEqual(reloaded.quickReplies[1], {
    id: 'builtin-specs',
    title: '规格与目的港确认',
    content: 'Please confirm wattage, quantity, and destination port.',
  });
});

test('formatTranslateSettingsSummary and formatTranslateDuration format clean Chinese summaries', () => {
  assert.equal(
    formatTranslateSettingsSummary({defaultSendLang: 'follow', translateTone: 'standard'}, true),
    '实时译开 · 跟随客户 · 标准',
  );
  assert.equal(
    formatTranslateSettingsSummary({defaultSendLang: 'en', translateTone: 'formal'}, false),
    '实时译关 · 英语 · 商务正式',
  );
  assert.equal(formatTranslateDuration(null), '');
  assert.equal(formatTranslateDuration(45), '0.1 秒');
  assert.equal(formatTranslateDuration(920), '0.9 秒');
  assert.equal(formatTranslateDuration(1480), '1.5 秒');
});

test('applyDesktopWhatsAppZoom safely calls optional bridge method without failing when absent', () => {
  assert.equal(applyDesktopWhatsAppZoom(85, {}), false);
  assert.equal(applyDesktopWhatsAppZoom(85, {tradeKitDesktop: {}}), false);

  let capturedZoom: number | null = null;
  const ok = applyDesktopWhatsAppZoom(85, {
    tradeKitDesktop: {
      setWhatsAppZoom: async (factor: number) => {
        capturedZoom = factor;
      },
    },
  });
  assert.equal(ok, true);
  assert.equal(capturedZoom, 0.85);
});

test('avatarInitials and avatarToneIndex produce stable, clean initials and tones', () => {
  assert.equal(avatarInitials('Edward Chan'), 'EC');
  assert.equal(avatarInitials('越星玻璃'), '越');
  assert.equal(avatarInitials('+63 948 364 9939'), '39');
  assert.equal(avatarInitials(''), '?');
  const tone = avatarToneIndex('Edward Chan');
  assert.ok(tone >= 0 && tone < 5);
  assert.equal(avatarToneIndex('Edward Chan'), tone);
});

test('B4 & B5: resolveConfiguredTargetLang honors fixed send lang and saveChatPrefs returns false on quota/disabled storage', () => {
  assert.equal(resolveConfiguredTargetLang('follow', 'en'), 'en');
  assert.equal(resolveConfiguredTargetLang('follow', 'vi'), 'vi');
  assert.equal(resolveConfiguredTargetLang('vi', 'en'), 'vi');

  const failingStorage: StorageLike = {
    getItem: () => null,
    setItem: () => {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError');
    },
  };
  assert.equal(saveChatPrefs(createDefaultChatPrefs(), failingStorage), false);
  assert.equal(saveChatPrefs(createDefaultChatPrefs(), null), false);
});

test('desktop send translation settings tolerate older bridges and IPC failures', () => {
  const config = {enabled: false, targetLang: 'vi', tone: 'formal'} as const;
  for (const bridge of [undefined, {}, {setSendTranslateConfig: true}, {setSendTranslateConfig() { throw new Error(); }}]) {
    assert.equal(applyDesktopSendTranslateConfig(config, {tradeKitDesktop: bridge}), false);
  }
  const calls: unknown[] = [];
  const bridge = {async setSendTranslateConfig(value: unknown) {
    calls.push(value);
    throw new Error('offline');
  }};
  assert.equal(applyDesktopSendTranslateConfig(config, {tradeKitDesktop: bridge}), true);
  assert.deepEqual(calls, [config]);
});

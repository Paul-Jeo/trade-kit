import assert from 'node:assert/strict';
import test from 'node:test';
import {orderSection} from '../orders/disclosure.ts';
import {
  RAIL_WIDTH,
  SUBNAV_COLLAPSED_KEY,
  SUBNAV_WIDTH,
  activePrimarySection,
  chatPlatformItems,
  chatPlatformPath,
  isOrderLinkedSectionActive,
  librarySubnavItems,
  primaryNavItems,
  readSubnavCollapsed,
  resolveChatPlatform,
  resolveSettingsSection,
  resolveSubnavKind,
  saveSubnavCollapsed,
  settingsPath,
  settingsSections,
  shellOffsetPx,
  subnavTitle,
} from './navigation.ts';

test('activePrimarySection maps workspace routes to top-level rail items', () => {
  assert.equal(activePrimarySection('/'), 'overview');
  assert.equal(activePrimarySection('/overview'), 'overview');
  assert.equal(activePrimarySection('/chat'), 'chat');
  assert.equal(activePrimarySection('/Chat'), 'chat');
  assert.equal(activePrimarySection('/chat/thread-1'), 'chat');
  assert.equal(activePrimarySection('/records'), 'orders');
  assert.equal(activePrimarySection('/orders/new'), 'orders');
  assert.equal(activePrimarySection('/orders/ord-1/contract'), 'orders');
  assert.equal(activePrimarySection('/customers'), 'customers');
  assert.equal(activePrimarySection('/library'), 'library');
  assert.equal(activePrimarySection('/glossary'), 'library');
  assert.equal(activePrimarySection('/settings'), 'settings');
  assert.equal(activePrimarySection('/settings/'), 'settings');
  assert.equal(activePrimarySection('/Settings'), 'settings');
  assert.equal(activePrimarySection('/Library'), 'library');
  assert.equal(activePrimarySection('/Glossary'), 'library');
  assert.equal(activePrimarySection('/Orders/Ord-MixCase/Buyer'), 'orders');
  assert.equal(activePrimarySection('/Orders/New'), 'orders');
  assert.equal(activePrimarySection('/unknown'), 'overview');
});

test('primaryNavItems respects feature flags and hides chat and customers in client presentation mode', () => {
  const normal = primaryNavItems({phase2Enabled: true, phase3Enabled: true, clientMode: false});
  assert.deepEqual(normal.map(item => item.id), ['overview', 'chat', 'orders', 'customers', 'library', 'settings']);
  assert.deepEqual(normal[1], {id: 'chat', to: '/chat', label: '聊天'});

  const presenting = primaryNavItems({phase2Enabled: true, phase3Enabled: true, clientMode: true});
  assert.deepEqual(presenting.map(item => item.id), ['overview', 'orders', 'library', 'settings']);

  const minimal = primaryNavItems({phase2Enabled: false, phase3Enabled: false, clientMode: false});
  assert.deepEqual(minimal.map(item => item.id), ['overview', 'chat', 'orders', 'settings']);
});

test('resolveSubnavKind opens secondary panel for chat, order, library, and settings contexts', () => {
  assert.equal(resolveSubnavKind('/', {hasActiveOrder: false, phase2Enabled: true}), 'none');
  assert.equal(resolveSubnavKind('/chat', {hasActiveOrder: false, phase2Enabled: true}), 'chat');
  assert.equal(resolveSubnavKind('/Chat', {hasActiveOrder: false, phase2Enabled: true}), 'chat');
  assert.equal(resolveSubnavKind('/Chat/WhatsApp', {hasActiveOrder: false, phase2Enabled: true}), 'chat');
  assert.equal(resolveSubnavKind('/chat/zalo', {hasActiveOrder: false, phase2Enabled: true}), 'chat');
  assert.equal(resolveSubnavKind('/chat?platform=zalo', {hasActiveOrder: false, phase2Enabled: true}), 'chat');
  assert.equal(resolveSubnavKind('/chat/meta', {hasActiveOrder: false, phase2Enabled: true}), 'chat');
  assert.equal(resolveSubnavKind('/chat?platform=meta', {hasActiveOrder: false, phase2Enabled: true}), 'chat');
  assert.equal(resolveSubnavKind('/records', {hasActiveOrder: false, phase2Enabled: true}), 'none');
  assert.equal(resolveSubnavKind('/customers', {hasActiveOrder: false, phase2Enabled: true}), 'none');
  assert.equal(resolveSubnavKind('/orders/new', {hasActiveOrder: true, phase2Enabled: true}), 'none');
  assert.equal(resolveSubnavKind('/Orders/New', {hasActiveOrder: true, phase2Enabled: true}), 'none');
  assert.equal(resolveSubnavKind('/orders/ord-1/buyer', {hasActiveOrder: false, phase2Enabled: true}), 'none');
  assert.equal(resolveSubnavKind('/orders/ord-1/buyer', {hasActiveOrder: true, phase2Enabled: true}), 'order');
  assert.equal(resolveSubnavKind('/Orders/Ord-MixCase/Buyer', {hasActiveOrder: true, phase2Enabled: true}), 'order');
  assert.equal(resolveSubnavKind('/orders/ord-1/history', {hasActiveOrder: true, phase2Enabled: true}), 'order');
  assert.equal(resolveSubnavKind('/library', {hasActiveOrder: false, phase2Enabled: true}), 'library');
  assert.equal(resolveSubnavKind('/Library', {hasActiveOrder: false, phase2Enabled: true}), 'library');
  assert.equal(resolveSubnavKind('/glossary', {hasActiveOrder: false, phase2Enabled: true}), 'library');
  assert.equal(resolveSubnavKind('/library', {hasActiveOrder: false, phase2Enabled: false}), 'none');
  assert.equal(resolveSubnavKind('/settings', {hasActiveOrder: false, phase2Enabled: true}), 'settings');
  assert.equal(resolveSubnavKind('/Settings?section=templates', {hasActiveOrder: false, phase2Enabled: true}), 'settings');

  assert.equal(subnavTitle('chat'), '聊天');
  assert.equal(subnavTitle('order'), '订单导航');
  assert.equal(subnavTitle('library'), '资料库');
  assert.equal(subnavTitle('settings'), '系统设置');
  assert.deepEqual(chatPlatformItems, [
    {id: 'whatsapp', label: 'WhatsApp'},
    {id: 'zalo', label: 'Zalo'},
    {id: 'meta', label: 'Meta Business'},
  ]);
  assert.equal(resolveChatPlatform(null), 'whatsapp');
  assert.equal(resolveChatPlatform(undefined), 'whatsapp');
  assert.equal(resolveChatPlatform(''), 'whatsapp');
  assert.equal(resolveChatPlatform('whatsapp'), 'whatsapp');
  assert.equal(resolveChatPlatform('zalo'), 'zalo');
  assert.equal(resolveChatPlatform('ZALO'), 'zalo');
  assert.equal(resolveChatPlatform('meta'), 'meta');
  assert.equal(resolveChatPlatform(' META '), 'meta');
  assert.equal(resolveChatPlatform('telegram'), 'whatsapp');
  assert.equal(resolveChatPlatform('unknown'), 'whatsapp');
  assert.equal(chatPlatformPath('whatsapp'), '/chat?platform=whatsapp');
  assert.equal(chatPlatformPath('zalo'), '/chat?platform=zalo');
  assert.equal(chatPlatformPath('meta'), '/chat?platform=meta');
  assert.deepEqual(librarySubnavItems.map(item => item.to), ['/library', '/glossary']);
});

test('isOrderLinkedSectionActive highlights buyer for bare order URLs and case-insensitive static segments', () => {
  assert.equal(isOrderLinkedSectionActive('/orders/Ord-1', 'Ord-1', 'buyer'), true);
  assert.equal(isOrderLinkedSectionActive('/orders/Ord-1/', 'Ord-1', 'buyer'), true);
  assert.equal(isOrderLinkedSectionActive('/Orders/Ord-1', 'Ord-1', 'buyer'), true);
  assert.equal(isOrderLinkedSectionActive('/orders/Ord-1/buyer', 'Ord-1', 'buyer'), true);
  assert.equal(isOrderLinkedSectionActive('/Orders/Ord-1/Buyer', 'Ord-1', 'buyer'), true);
  assert.equal(isOrderLinkedSectionActive('/orders/Ord-1/seller', 'Ord-1', 'buyer'), true);
  assert.equal(isOrderLinkedSectionActive('/Orders/Ord-1/Seller', 'Ord-1', 'buyer'), true);
  assert.equal(isOrderLinkedSectionActive('/orders/Ord-1', 'Ord-1', 'products'), false);
  assert.equal(isOrderLinkedSectionActive('/Orders/Ord-1/Products', 'Ord-1', 'products'), true);
  assert.equal(isOrderLinkedSectionActive('/Orders/Ord-1/Terms', 'Ord-1', 'terms'), true);
  assert.equal(isOrderLinkedSectionActive('/Orders/Ord-1/Preview', 'Ord-1', 'preview'), true);
  assert.equal(isOrderLinkedSectionActive('/Orders/Ord-1/Quotation', 'Ord-1', 'buyer'), false);
  assert.equal(isOrderLinkedSectionActive('/Orders/Ord-1/unknown', 'Ord-1', 'buyer'), true);
  assert.equal(isOrderLinkedSectionActive('/orders/Ord-1/contract', 'Ord-1', 'buyer'), false);
  assert.equal(isOrderLinkedSectionActive('/orders/Ord-1/history', 'Ord-1', 'buyer'), false);
  assert.equal(isOrderLinkedSectionActive('/orders/Ord-1/History', 'Ord-1', 'buyer'), false);
  assert.equal(isOrderLinkedSectionActive('/orders/ord-1', 'Ord-1', 'buyer'), false);

  // Route section parsing and sidebar highlight stay in lockstep across case variations.
  assert.equal(orderSection('Products'), 'products');
  assert.equal(orderSection('Terms'), 'terms');
  assert.equal(orderSection('Preview'), 'preview');
  assert.equal(orderSection('Quotation'), 'quotation');
  assert.equal(orderSection('Seller'), 'buyer');
  assert.equal(orderSection(undefined), 'buyer');
});

test('settingsSections and resolveSettingsSection enforce role and open-access rules', () => {
  assert.deepEqual(
    settingsSections({isAdmin: true, openAccess: false}).map(s => s.id),
    ['companies', 'templates', 'members', 'translation'],
  );
  assert.deepEqual(
    settingsSections({isAdmin: true, openAccess: true}).map(s => s.id),
    ['companies', 'templates', 'translation'],
  );
  assert.deepEqual(
    settingsSections({isAdmin: false, openAccess: false}).map(s => s.id),
    ['templates'],
  );

  assert.equal(resolveSettingsSection(null, {isAdmin: true, openAccess: false}), 'companies');
  assert.equal(resolveSettingsSection('translation', {isAdmin: true, openAccess: true}), 'translation');
  assert.equal(resolveSettingsSection('members', {isAdmin: true, openAccess: true}), 'companies');
  assert.equal(resolveSettingsSection('members', {isAdmin: true, openAccess: false}), 'members');
  assert.equal(resolveSettingsSection('companies', {isAdmin: false, openAccess: false}), 'templates');
  assert.equal(resolveSettingsSection('invalid', {isAdmin: true, openAccess: false}), 'companies');
  assert.equal(settingsPath('templates'), '/settings?section=templates');
});

test('subnav collapse state persists safely and shellOffsetPx computes exact widths', () => {
  const data = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
  assert.equal(readSubnavCollapsed(mockStorage), false);
  saveSubnavCollapsed(true, mockStorage);
  assert.equal(data.get(SUBNAV_COLLAPSED_KEY), '1');
  assert.equal(readSubnavCollapsed(mockStorage), true);
  saveSubnavCollapsed(false, mockStorage);
  assert.equal(readSubnavCollapsed(mockStorage), false);

  const throwingStorage = {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
  };
  assert.equal(readSubnavCollapsed(throwingStorage), false);
  assert.doesNotThrow(() => saveSubnavCollapsed(true, throwingStorage));

  assert.equal(RAIL_WIDTH, 72);
  assert.equal(SUBNAV_WIDTH, 212);
  assert.equal(shellOffsetPx({hasSidebar: false, hasSubnav: true, subnavCollapsed: false}), 0);
  assert.equal(shellOffsetPx({hasSidebar: true, hasSubnav: false, subnavCollapsed: false}), 72);
  assert.equal(shellOffsetPx({hasSidebar: true, hasSubnav: true, subnavCollapsed: false}), 284);
  assert.equal(shellOffsetPx({hasSidebar: true, hasSubnav: true, subnavCollapsed: true}), 72);
});

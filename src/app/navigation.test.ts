import assert from 'node:assert/strict';
import test from 'node:test';
import {orderSection} from '../orders/disclosure.ts';
import {
  POPOVER_VIEWPORT_MARGIN,
  SIDEBAR_COLLAPSED_KEY,
  SIDEBAR_COLLAPSED_WIDTH,
  SIDEBAR_GROUPS_KEY,
  SIDEBAR_WIDTH,
  activePrimarySection,
  activeProspectingSubnav,
  activeTradeGuideSection,
  chatPlatformItems,
  chatPlatformPath,
  clampPopoverLayout,
  customerSubnavItems,
  effectiveSidebarCollapsed,
  ensureGroupExpanded,
  isAutoCollapsedRailRoute,
  isExpandableGroup,
  isOrderLinkedSectionActive,
  librarySubnavItems,
  orderSubnavItems,
  primaryNavItems,
  prospectingSubnavItems,
  readExpandedGroups,
  readSidebarCollapsed,
  resolveChatPlatform,
  resolveSettingsSection,
  saveExpandedGroups,
  saveSidebarCollapsed,
  settingsPath,
  settingsSections,
  shellOffsetPx,
  shouldAutoExpandOrderDocs,
  syncExpandedGroupsOnRouteChange,
  toggleExpandedGroup,
  visibleLibrarySubnavItems,
} from './navigation.ts';

test('activePrimarySection maps workspace routes to top-level sections', () => {
  assert.equal(activePrimarySection('/'), 'overview');
  assert.equal(activePrimarySection('/overview'), 'overview');
  assert.equal(activePrimarySection('/chat'), 'chat');
  assert.equal(activePrimarySection('/Chat'), 'chat');
  assert.equal(activePrimarySection('/chat/thread-1'), 'chat');
  assert.equal(activePrimarySection('/prospecting'), 'prospecting');
  assert.equal(activePrimarySection('/Prospecting/leads'), 'prospecting');
  assert.equal(activePrimarySection('/records'), 'orders');
  assert.equal(activePrimarySection('/orders/new'), 'orders');
  assert.equal(activePrimarySection('/orders/templates'), 'orders');
  assert.equal(activePrimarySection('/Orders/Templates'), 'orders');
  assert.equal(activePrimarySection('/orders/ord-1/contract'), 'orders');
  assert.equal(activePrimarySection('/customers'), 'customers');
  assert.equal(activePrimarySection('/itineraries'), 'customers');
  assert.equal(activePrimarySection('/Itineraries/minutes'), 'customers');
  assert.equal(activePrimarySection('/bots'), 'bots');
  assert.equal(activePrimarySection('/Bots'), 'bots');
  assert.equal(activePrimarySection('/bots/run-1'), 'bots');
  assert.equal(activePrimarySection('/library'), 'library');
  assert.equal(activePrimarySection('/glossary'), 'library');
  assert.equal(activePrimarySection('/knowledge'), 'library');
  assert.equal(activePrimarySection('/Knowledge'), 'library');
  assert.equal(activePrimarySection('/knowledge/quotes'), 'library');
  assert.equal(activePrimarySection('/trade-guide'), 'trade-guide');
  assert.equal(activePrimarySection('/Trade-Guide/sales/chat-sop-overview'), 'trade-guide');
  assert.equal(activePrimarySection('/settings'), 'settings');
  assert.equal(activeTradeGuideSection('/knowledge'), null);
  assert.equal(activeTradeGuideSection('/trade-guide'), 'sales');
  assert.equal(activeTradeGuideSection('/trade-guide/intro'), 'intro');
  assert.equal(activeTradeGuideSection('/trade-guide/workflow'), 'workflow');
  assert.equal(activeTradeGuideSection('/trade-guide/marketing'), 'marketing');
  assert.equal(activeTradeGuideSection('/trade-guide/sales/chat-sop-overview'), 'sales');
  assert.equal(activeTradeGuideSection('/trade-guide/unknown'), 'sales');
  assert.equal(activePrimarySection('/settings/'), 'settings');
  assert.equal(activePrimarySection('/Settings'), 'settings');
  assert.equal(activePrimarySection('/Library'), 'library');
  assert.equal(activePrimarySection('/Glossary'), 'library');
  assert.equal(activePrimarySection('/Orders/Ord-MixCase/Buyer'), 'orders');
  assert.equal(activePrimarySection('/Orders/New'), 'orders');
  assert.equal(activePrimarySection('/unknown'), 'overview');
});

test('primaryNavItems respects converged 5+4 Linear order with sidebar settings, zones, feature flags, and openAccess hiding', () => {
  const normal = primaryNavItems({phase2Enabled: true, phase3Enabled: true});
  assert.deepEqual(
    normal.map(item => item.id),
    ['overview', 'chat', 'prospecting', 'customers', 'orders', 'bots', 'library', 'trade-guide', 'settings'],
  );
  assert.deepEqual(
    normal.map(item => item.zone),
    ['primary', 'primary', 'primary', 'primary', 'primary', 'tools', 'tools', 'tools', 'tools'],
  );
  assert.deepEqual(normal[0], {id: 'overview', to: '/', label: '概览', zone: 'primary'});
  assert.deepEqual(normal[1], {id: 'chat', to: '/chat', label: '聊天', zone: 'primary'});
  assert.deepEqual(normal[2], {id: 'prospecting', to: '/prospecting', label: '获客', zone: 'primary'});
  assert.deepEqual(normal[3], {id: 'customers', to: '/customers', label: '客户', zone: 'primary'});
  assert.deepEqual(normal[4], {id: 'orders', to: '/records', label: '订单', zone: 'primary'});
  assert.deepEqual(normal[5], {id: 'bots', to: '/bots', label: 'Bots', zone: 'tools'});
  assert.deepEqual(normal[6], {id: 'library', to: '/library', label: '资料库', zone: 'tools'});
  assert.deepEqual(normal[7], {id: 'trade-guide', to: '/trade-guide', label: '外贸知识库', zone: 'tools'});
  assert.deepEqual(normal[8], {id: 'settings', to: '/settings', label: '设置', zone: 'tools'});

  const open = primaryNavItems({phase2Enabled: true, phase3Enabled: true, openAccess: true});
  assert.deepEqual(open.map(item => item.id), ['overview', 'chat', 'customers', 'orders', 'library', 'settings']);
  assert.equal(open.some(item => item.id === 'trade-guide'), false);

  const withoutSettings = primaryNavItems({phase2Enabled: true, phase3Enabled: true, hasSettings: false});
  assert.deepEqual(
    withoutSettings.map(item => item.id),
    ['overview', 'chat', 'prospecting', 'customers', 'orders', 'bots', 'library', 'trade-guide'],
  );

  const minimal = primaryNavItems({phase2Enabled: false, phase3Enabled: false});
  assert.deepEqual(minimal.map(item => item.id), ['overview', 'chat', 'prospecting', 'orders', 'bots', 'trade-guide', 'settings']);
});

test('expandable groups and subnav item maps cover chat, prospecting, customers, orders, library, and settings (trade-guide is single entry)', () => {
  assert.equal(isExpandableGroup('overview'), false);
  assert.equal(isExpandableGroup('prospecting'), true);
  assert.equal(isExpandableGroup('bots'), false);
  assert.equal(isExpandableGroup('trade-guide'), false);
  assert.equal(isExpandableGroup('chat'), true);
  assert.equal(isExpandableGroup('customers'), true);
  assert.equal(isExpandableGroup('orders'), true);
  assert.equal(isExpandableGroup('library'), true);
  assert.equal(isExpandableGroup('settings'), true);

  assert.deepEqual(prospectingSubnavItems, [
    {to: '/prospecting', label: '获客概览'},
    {to: '/prospecting/leads', label: '搜客'},
    {to: '/prospecting/flow', label: '自动流获客'},
    {to: '/prospecting/list', label: '搜客清单'},
    {to: '/prospecting/followups', label: '线索跟进'},
  ]);
  assert.equal(activeProspectingSubnav('/prospecting'), '/prospecting');
  assert.equal(activeProspectingSubnav('/prospecting/home'), '/prospecting');
  assert.equal(activeProspectingSubnav('/prospecting/leads'), '/prospecting/leads');
  assert.equal(activeProspectingSubnav('/prospecting/search'), '/prospecting/leads');
  assert.equal(activeProspectingSubnav('/prospecting/flow'), '/prospecting/flow');
  assert.equal(activeProspectingSubnav('/prospecting/auto'), '/prospecting/flow');
  assert.equal(activeProspectingSubnav('/prospecting/autopilot'), '/prospecting/flow');
  assert.equal(activeProspectingSubnav('/prospecting/list'), '/prospecting/list');
  assert.equal(activeProspectingSubnav('/prospecting/dossier'), '/prospecting/list');
  assert.equal(activeProspectingSubnav('/prospecting/followups'), '/prospecting/followups');
  assert.equal(activeProspectingSubnav('/prospecting/follow'), '/prospecting/followups');
  assert.equal(activeProspectingSubnav('/prospecting', '?tab=flow'), '/prospecting/flow');
  assert.equal(activeProspectingSubnav('/prospecting', '?tab=auto'), '/prospecting/flow');
  assert.equal(activeProspectingSubnav('/prospecting', '?tab=search'), '/prospecting/leads');
  assert.equal(activeProspectingSubnav('/prospecting', '?tab=follow'), '/prospecting/followups');
  assert.equal(activeProspectingSubnav('/prospecting', '?tab=list'), '/prospecting/list');
  assert.equal(activeProspectingSubnav('/prospecting', '?tab=dossier'), '/prospecting/list');
  assert.equal(activeProspectingSubnav('/prospecting/research'), null);
  assert.equal(activeProspectingSubnav('/prospecting/outreach'), null);
  assert.equal(activeProspectingSubnav('/prospecting', '?tab=research'), null);
  assert.equal(activeProspectingSubnav('/prospecting', '?tab=outreach'), null);
  assert.equal(activeProspectingSubnav('/customers'), null);

  assert.deepEqual(chatPlatformItems, [
    {id: 'whatsapp', label: 'WhatsApp'},
    {id: 'zalo', label: 'Zalo'},
    {id: 'meta', label: 'Meta Business'},
  ]);
  assert.deepEqual(customerSubnavItems, [
    {to: '/customers', label: '客户列表'},
    {to: '/itineraries', label: '行程与纪要'},
  ]);
  assert.deepEqual(orderSubnavItems.map(item => item.to), ['/records', '/orders/new', '/orders/templates']);
  assert.deepEqual(orderSubnavItems.map(item => item.label), ['全部订单', '新建订单', '模板管理']);
  assert.deepEqual(librarySubnavItems.map(item => item.to), ['/library', '/glossary', '/knowledge']);
  assert.deepEqual(librarySubnavItems.map(item => item.label), ['产品库', '术语和译法', '企业知识库']);
  assert.deepEqual(visibleLibrarySubnavItems().map(item => item.to), ['/library', '/glossary', '/knowledge']);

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
});

test('multi-open group expansion persists safely and preserves active group visibility', () => {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
  };

  assert.deepEqual(readExpandedGroups('overview', mockStorage), []);
  assert.deepEqual(readExpandedGroups('chat', mockStorage), ['chat']);

  const multi = toggleExpandedGroup(toggleExpandedGroup(['chat'], 'orders'), 'settings');
  assert.deepEqual(multi, ['chat', 'orders', 'settings']);
  assert.deepEqual(toggleExpandedGroup(multi, 'orders'), ['chat', 'settings']);

  saveExpandedGroups(multi, mockStorage);
  assert.equal(store.get(SIDEBAR_GROUPS_KEY), '["chat","orders","settings"]');
  assert.deepEqual(readExpandedGroups('overview', mockStorage), ['chat', 'orders', 'settings']);
  assert.deepEqual(readExpandedGroups('library', mockStorage), ['chat', 'orders', 'library', 'settings']);

  assert.deepEqual(ensureGroupExpanded(['chat'], 'settings'), ['chat', 'settings']);
  assert.deepEqual(ensureGroupExpanded(['chat'], 'customers'), ['chat', 'customers']);
  assert.deepEqual(ensureGroupExpanded(['chat'], 'bots'), ['chat']);

  store.set(SIDEBAR_GROUPS_KEY, '{bad-json');
  assert.deepEqual(readExpandedGroups('orders', mockStorage), ['orders']);

  const throwingStorage = {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
  };
  assert.deepEqual(readExpandedGroups('settings', throwingStorage), ['settings']);
  assert.doesNotThrow(() => saveExpandedGroups(['chat'], throwingStorage));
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
  assert.equal(isOrderLinkedSectionActive('/orders/Ord-1/history', 'Ord-1', 'buyer'), false);
  assert.equal(isOrderLinkedSectionActive('/orders/Ord-1/HISTORY', 'Ord-1', 'buyer'), false);
  assert.equal(isOrderLinkedSectionActive('/orders/Ord-2/buyer', 'Ord-1', 'buyer'), false);
  assert.equal(isOrderLinkedSectionActive('/orders/ord-1/buyer', 'Ord-1', 'buyer'), false);
  assert.equal(orderSection('Buyer'), 'buyer');
  assert.equal(orderSection('Products'), 'products');
  assert.equal(orderSection('QUOTATION'), 'quotation');
});

test('settingsSections and resolveSettingsSection enforce role and open-access boundaries', () => {
  const adminLocked = settingsSections({isAdmin: true, openAccess: false});
  assert.deepEqual(
    adminLocked.map(item => item.id),
    ['companies', 'members', 'ai-accounts', 'ai-mcp'],
  );
  assert.equal(resolveSettingsSection('members', {isAdmin: true, openAccess: false}), 'members');
  assert.equal(resolveSettingsSection('ai-accounts', {isAdmin: true, openAccess: false}), 'ai-accounts');
  assert.equal(resolveSettingsSection('ai-mcp', {isAdmin: true, openAccess: false}), 'ai-mcp');
  // Legacy settings section aliases redirect cleanly to ai-accounts
  assert.equal(resolveSettingsSection('ai-personal', {isAdmin: true, openAccess: false}), 'ai-accounts');
  assert.equal(resolveSettingsSection('translation', {isAdmin: true, openAccess: false}), 'ai-accounts');
  assert.equal(resolveSettingsSection('ai-orchestration', {isAdmin: true, openAccess: false}), 'ai-accounts');
  assert.equal(resolveSettingsSection('invalid', {isAdmin: true, openAccess: false}), 'companies');

  const adminOpen = settingsSections({isAdmin: true, openAccess: true});
  assert.deepEqual(adminOpen.map(item => item.id), ['companies']);
  assert.equal(resolveSettingsSection('members', {isAdmin: true, openAccess: true}), 'companies');
  assert.equal(resolveSettingsSection('ai-accounts', {isAdmin: true, openAccess: true}), 'companies');
  assert.equal(resolveSettingsSection('ai-mcp', {isAdmin: true, openAccess: true}), 'companies');

  const memberLocked = settingsSections({isAdmin: false, openAccess: false});
  assert.deepEqual(memberLocked.map(item => item.id), ['ai-accounts', 'ai-mcp']);
  assert.equal(resolveSettingsSection('companies', {isAdmin: false, openAccess: false}), 'ai-accounts');
  assert.equal(resolveSettingsSection('members', {isAdmin: false, openAccess: false}), 'ai-accounts');
  assert.equal(resolveSettingsSection('ai-accounts', {isAdmin: false, openAccess: false}), 'ai-accounts');
  assert.equal(resolveSettingsSection('ai-mcp', {isAdmin: false, openAccess: false}), 'ai-mcp');
  assert.equal(resolveSettingsSection('ai-personal', {isAdmin: false, openAccess: false}), 'ai-accounts');

  const memberOpen = settingsSections({isAdmin: false, openAccess: true});
  assert.deepEqual(memberOpen.map(item => item.id), []);
  assert.equal(resolveSettingsSection('ai-accounts', {isAdmin: false, openAccess: true}), null);
  assert.equal(resolveSettingsSection('ai-mcp', {isAdmin: false, openAccess: true}), null);

  const adminStandalone = settingsSections({isAdmin: true, openAccess: false, standalone: true});
  assert.deepEqual(adminStandalone.map(item => item.id), ['companies', 'ai-accounts', 'ai-mcp']);
  assert.equal(resolveSettingsSection('members', {isAdmin: true, openAccess: false, standalone: true}), 'companies');
  assert.equal(resolveSettingsSection('ai-accounts', {isAdmin: true, openAccess: false, standalone: true}), 'ai-accounts');

  assert.equal(settingsPath('ai-accounts'), '/settings?section=ai-accounts');
  assert.equal(settingsPath('ai-mcp'), '/settings?section=ai-mcp');
  assert.equal(settingsPath('desktop'), '/settings?section=desktop');

  const adminDesktop = settingsSections({isAdmin: true, openAccess: false, desktop: true});
  assert.deepEqual(
    adminDesktop.map(item => item.id),
    ['companies', 'members', 'ai-accounts', 'ai-mcp', 'desktop'],
  );
  assert.equal(resolveSettingsSection('desktop', {isAdmin: true, openAccess: false, desktop: true}), 'desktop');
  assert.equal(resolveSettingsSection('desktop', {isAdmin: false, openAccess: false, desktop: true}), 'desktop');
  assert.equal(resolveSettingsSection('desktop', {isAdmin: true, openAccess: true, desktop: true}), 'companies');
});

test('sidebar collapse state persists safely and shellOffsetPx computes exact widths', () => {
  const data = new Map<string, string>();
  const mockStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
  assert.equal(readSidebarCollapsed(mockStorage), false);
  saveSidebarCollapsed(true, mockStorage);
  assert.equal(data.get(SIDEBAR_COLLAPSED_KEY), '1');
  assert.equal(readSidebarCollapsed(mockStorage), true);
  saveSidebarCollapsed(false, mockStorage);
  assert.equal(readSidebarCollapsed(mockStorage), false);

  const throwingStorage = {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
  };
  assert.equal(readSidebarCollapsed(throwingStorage), false);
  assert.doesNotThrow(() => saveSidebarCollapsed(true, throwingStorage));

  assert.equal(SIDEBAR_WIDTH, 216);
  assert.equal(SIDEBAR_COLLAPSED_WIDTH, 54);
  assert.equal(shellOffsetPx({hasSidebar: false, sidebarCollapsed: false}), 0);
  assert.equal(shellOffsetPx({hasSidebar: true, sidebarCollapsed: false}), 216);
  assert.equal(shellOffsetPx({hasSidebar: true, sidebarCollapsed: true}), 54);
});

test('trade-guide auto-collapses primary sidebar to 54px rail without overriding user preference on exit', () => {
  assert.equal(isAutoCollapsedRailRoute('/trade-guide'), true);
  assert.equal(isAutoCollapsedRailRoute('/Trade-Guide/sales/chat-sop-overview'), true);
  assert.equal(isAutoCollapsedRailRoute('/settings'), false);
  assert.equal(isAutoCollapsedRailRoute('/knowledge'), false);

  // Expanded user preference auto-collapses in trade-guide and restores on exit
  assert.equal(effectiveSidebarCollapsed({pathname: '/overview', userCollapsed: false}), false);
  assert.equal(effectiveSidebarCollapsed({pathname: '/trade-guide/sales/chat-sop-overview', userCollapsed: false}), true);
  assert.equal(effectiveSidebarCollapsed({pathname: '/settings?section=ai-mcp', userCollapsed: false}), false);

  // Manually collapsed user preference stays collapsed both inside and outside trade-guide
  assert.equal(effectiveSidebarCollapsed({pathname: '/trade-guide', userCollapsed: true}), true);
  assert.equal(effectiveSidebarCollapsed({pathname: '/settings', userCollapsed: true}), true);

  // Transient override inside trade-guide does not affect non-trade-guide routes
  assert.equal(
    effectiveSidebarCollapsed({pathname: '/trade-guide/intro', userCollapsed: false, routeOverride: false}),
    false,
  );
  assert.equal(
    effectiveSidebarCollapsed({pathname: '/customers', userCollapsed: true, routeOverride: false}),
    true,
  );
});

test('syncExpandedGroupsOnRouteChange re-expands orders when entering an order after collapsing on /records', () => {
  assert.deepEqual(
    syncExpandedGroupsOnRouteChange(
      ['settings'],
      {activePrimary: 'orders', orderId: undefined},
      {activePrimary: 'orders', orderId: 'ord-1'},
    ),
    ['orders', 'settings'],
  );
  assert.deepEqual(
    syncExpandedGroupsOnRouteChange(
      ['settings'],
      {activePrimary: 'orders', orderId: 'ord-1'},
      {activePrimary: 'orders', orderId: 'ord-1'},
    ),
    ['settings'],
  );
  assert.deepEqual(
    syncExpandedGroupsOnRouteChange(
      ['settings'],
      {activePrimary: 'orders', orderId: 'ord-1'},
      {activePrimary: 'orders', orderId: 'ord-2'},
    ),
    ['orders', 'settings'],
  );
  assert.deepEqual(
    syncExpandedGroupsOnRouteChange(
      ['orders'],
      {activePrimary: 'orders', orderId: 'ord-1'},
      {activePrimary: 'chat', orderId: undefined},
    ),
    ['chat', 'orders'],
  );
});

test('clampPopoverLayout keeps collapsed popovers inside short viewports and scrollable when taller', () => {
  const fitsShiftedUp = clampPopoverLayout({
    anchorTop: 176,
    viewportHeight: 600,
    contentHeight: 541,
  });
  assert.equal(fitsShiftedUp.top, 47);
  assert.equal(fitsShiftedUp.maxHeight, 541);
  assert.ok(fitsShiftedUp.top + fitsShiftedUp.maxHeight <= 600 - POPOVER_VIEWPORT_MARGIN);

  const shortViewport = clampPopoverLayout({
    anchorTop: 176,
    viewportHeight: 480,
    contentHeight: 541,
  });
  assert.equal(shortViewport.top, POPOVER_VIEWPORT_MARGIN);
  assert.equal(shortViewport.maxHeight, 480 - POPOVER_VIEWPORT_MARGIN * 2);
  assert.ok(shortViewport.top + shortViewport.maxHeight <= 480 - POPOVER_VIEWPORT_MARGIN);

  const tallViewport = clampPopoverLayout({
    anchorTop: 220,
    viewportHeight: 900,
    contentHeight: 180,
  });
  assert.equal(tallViewport.top, 220);
  assert.equal(tallViewport.maxHeight, 900 - 220 - POPOVER_VIEWPORT_MARGIN);

  const desktopTitlebarSafe = clampPopoverLayout({
    anchorTop: 40,
    viewportHeight: 600,
    contentHeight: 540,
    minTop: POPOVER_VIEWPORT_MARGIN + 36,
  });
  assert.equal(desktopTitlebarSafe.top, 48);
  assert.ok(desktopTitlebarSafe.top + desktopTitlebarSafe.maxHeight <= 600 - POPOVER_VIEWPORT_MARGIN);
});

test('shouldAutoExpandOrderDocs expands only on direct document routes or valid preview?doc queries', () => {
  assert.equal(shouldAutoExpandOrderDocs('/orders/ord-1/buyer', 'ord-1'), false);
  assert.equal(shouldAutoExpandOrderDocs('/orders/ord-1', 'ord-1'), false);
  assert.equal(shouldAutoExpandOrderDocs('/orders/ord-1/products', 'ord-1'), false);
  assert.equal(shouldAutoExpandOrderDocs('/orders/ord-1/preview', 'ord-1'), false);
  assert.equal(shouldAutoExpandOrderDocs('/orders/ord-1/preview', 'ord-1', '?doc=invalid'), false);
  assert.equal(shouldAutoExpandOrderDocs('/orders/ord-1/history', 'ord-1'), false);
  assert.equal(shouldAutoExpandOrderDocs('/orders/ord-1/quotation', 'ord-1'), true);
  assert.equal(shouldAutoExpandOrderDocs('/Orders/ord-1/Contract', 'ord-1'), true);
  assert.equal(shouldAutoExpandOrderDocs('/orders/ord-1/packing', 'ord-1'), true);
  assert.equal(shouldAutoExpandOrderDocs('/orders/ord-1/preview', 'ord-1', '?doc=contract'), true);
  assert.equal(shouldAutoExpandOrderDocs('/orders/ord-2/packing', 'ord-1'), false);
});

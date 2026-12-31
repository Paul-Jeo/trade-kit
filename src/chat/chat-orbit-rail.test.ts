import assert from 'node:assert/strict';
import test from 'node:test';
import type {DesktopSyncStatus} from '../chat-desktop-bridge.ts';
import {describeDesktopStatus, hasBlockingOverlay} from './chat-desktop-state.ts';
import {
  MAX_SLOT_ALIAS_LENGTH,
  ORBIT_RAIL_COMPACT_WIDTH,
  ORBIT_RAIL_EXPANDED_WIDTH,
  ORBIT_RAIL_STORAGE_KEY,
  buildOrbitSlotItems,
  createDefaultOrbitRailPrefs,
  filterOrbitSlotsForUnread,
  findNextUnreadSlot,
  formatOrbitMicroAlias,
  loadOrbitRailPrefs,
  reconcileOrbitPrefsFromAccounts,
  removeSlotMetadata,
  reorderOrbitSlotKeys,
  resolveNextRailFocusIndex,
  resolveOrbitSlotMicroBadge,
  sanitizeOrbitRailPrefs,
  saveOrbitRailPrefs,
  setSlotAlias,
  setSlotCompanyId,
  shouldHandleRailKeyboardEvent,
  slotCompositeKey,
} from './chat-orbit-rail.ts';
import type {StorageLike} from './chat-prefs.ts';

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

function makeStatus(overrides: Partial<DesktopSyncStatus> = {}): DesktopSyncStatus {
  return {
    platform: 'whatsapp',
    slot: 'primary',
    slots: ['primary', 'slot-2'],
    slotsByPlatform: {
      whatsapp: ['primary', 'slot-2'],
      zalo: ['primary'],
      meta: ['primary'],
    },
    waState: 'ready',
    waJid: '8613800000001@c.us',
    accountName: 'WA Main',
    accountStatus: 'active',
    pendingQueue: 0,
    pendingMedia: 0,
    unreadCount: 0,
    lastSyncAt: null,
    lastError: '',
    liveViews: [
      {platform: 'whatsapp', slot: 'primary', waState: 'ready', warm: true, active: true, accountName: 'WA Main', unreadCount: 0},
      {platform: 'whatsapp', slot: 'slot-2', waState: 'ready', warm: true, active: false, accountName: 'WA Sales', unreadCount: 4},
      {platform: 'zalo', slot: 'primary', waState: 'ready', warm: true, active: false, accountName: 'Zalo VN', unreadCount: 12},
      {platform: 'meta', slot: 'primary', waState: 'ready', warm: true, active: false, accountName: 'Meta Page', unreadCount: 2},
    ],
    ...overrides,
  };
}

test('orbit rail dimensions follow 8px grid and prefs persist/sanitize safely', () => {
  assert.equal(ORBIT_RAIL_COMPACT_WIDTH % 8, 0);
  assert.equal(ORBIT_RAIL_EXPANDED_WIDTH % 8, 0);

  const storage = makeMemoryStorage();
  assert.deepEqual(loadOrbitRailPrefs(storage), createDefaultOrbitRailPrefs());

  const custom = {
    compact: true,
    unreadOnly: true,
    slotOrder: ['zalo:primary', 'whatsapp:slot-2', 'whatsapp:primary'],
    aliases: {'zalo:primary': '越南大客户', 'whatsapp:slot-2': '欧美业务号'},
  };
  assert.equal(saveOrbitRailPrefs(custom, storage), true);
  assert.deepEqual(loadOrbitRailPrefs(storage), custom);

  storage.setItem(ORBIT_RAIL_STORAGE_KEY, '{corrupt');
  assert.deepEqual(loadOrbitRailPrefs(storage), createDefaultOrbitRailPrefs());

  const sanitized = sanitizeOrbitRailPrefs({
    compact: 'yes',
    unreadOnly: 1,
    slotOrder: ['whatsapp:primary', 'invalid-key', 'unknown:slot', 'whatsapp:primary'],
    aliases: {
      'whatsapp:primary': `  ${'A'.repeat(50)}  `,
      'bad:key': 'ignored',
      'zalo:primary': '   ',
    },
  });
  assert.equal(sanitized.compact, false);
  assert.equal(sanitized.unreadOnly, false);
  assert.deepEqual(sanitized.slotOrder, ['whatsapp:primary']);
  assert.equal(sanitized.aliases['whatsapp:primary'].length, MAX_SLOT_ALIAS_LENGTH);
  assert.equal(sanitized.aliases['zalo:primary'], undefined);
});

test('drag-to-reorder persists exact slot order across and within platforms and cleans removed slots', () => {
  const status = makeStatus();
  const statusView = describeDesktopStatus(status, 'whatsapp');

  const initialKeys = [
    slotCompositeKey('whatsapp', 'primary'),
    slotCompositeKey('whatsapp', 'slot-2'),
    slotCompositeKey('zalo', 'primary'),
    slotCompositeKey('meta', 'primary'),
  ];

  // Cross-platform drag: move zalo:primary to top
  const reordered = reorderOrbitSlotKeys(initialKeys, 'zalo:primary', 'whatsapp:primary');
  assert.deepEqual(reordered, [
    'zalo:primary',
    'whatsapp:primary',
    'whatsapp:slot-2',
    'meta:primary',
  ]);

  // Within-platform drag: move whatsapp:slot-2 before whatsapp:primary
  const reordered2 = reorderOrbitSlotKeys(reordered, 'whatsapp:slot-2', 'whatsapp:primary');
  assert.deepEqual(reordered2, [
    'zalo:primary',
    'whatsapp:slot-2',
    'whatsapp:primary',
    'meta:primary',
  ]);

  const storage = makeMemoryStorage();
  const prefs = {
    compact: false,
    unreadOnly: false,
    slotOrder: reordered2,
    aliases: {'zalo:primary': '胡志明团队'},
  };
  saveOrbitRailPrefs(prefs, storage);

  // Simulated restart restores exact slot order and custom alias
  const restoredPrefs = loadOrbitRailPrefs(storage);
  const items = buildOrbitSlotItems({
    activePlatform: 'whatsapp',
    desktopStatus: status,
    desktopStatusView: statusView,
    latestStatus: status,
    prefs: restoredPrefs,
  });
  assert.deepEqual(items.map(i => i.key), reordered2);
  assert.equal(items[0].displayName, '胡志明团队');
  assert.equal(items[0].unreadBadge, '9+');

  // Removing a slot cleans up its alias and order entry
  const afterRemove = removeSlotMetadata(restoredPrefs, 'zalo:primary');
  assert.equal(afterRemove.aliases['zalo:primary'], undefined);
  assert.equal(afterRemove.slotOrder.includes('zalo:primary'), false);
});

test('setSlotAlias trims, caps length, and clears back to default title on blank input', () => {
  let aliases: Record<string, string> = {};
  aliases = setSlotAlias(aliases, 'whatsapp:slot-2', '  欧洲展厅号  ');
  assert.equal(aliases['whatsapp:slot-2'], '欧洲展厅号');

  aliases = setSlotAlias(aliases, 'whatsapp:slot-2', '   ');
  assert.equal(aliases['whatsapp:slot-2'], undefined);

  aliases = setSlotAlias(aliases, 'invalid', 'ignored');
  assert.deepEqual(aliases, {});
});

test('unread-only filter preserves active account and reports empty state when 0 unread', () => {
  const status = makeStatus();
  const statusView = describeDesktopStatus(status, 'whatsapp');
  const items = buildOrbitSlotItems({
    activePlatform: 'whatsapp',
    desktopStatus: status,
    desktopStatusView: statusView,
    latestStatus: status,
    prefs: createDefaultOrbitRailPrefs(),
  });

  // Active account whatsapp:primary has 0 unread, others have 4, 12, 2
  const filtered = filterOrbitSlotsForUnread(items, true);
  assert.equal(filtered.hasAnyUnread, true);
  assert.equal(filtered.totalUnread, 18);
  assert.equal(filtered.unreadAccountCount, 3);
  assert.ok(filtered.visibleItems.some(item => item.key === 'whatsapp:primary'));
  assert.equal(filtered.visibleItems.length, 4);

  // When 0 unread across all accounts: active account stays visible, hasAnyUnread is false
  const zeroStatus = makeStatus({
    liveViews: [
      {platform: 'whatsapp', slot: 'primary', waState: 'ready', warm: true, active: true, unreadCount: 0},
      {platform: 'whatsapp', slot: 'slot-2', waState: 'ready', warm: true, active: false, unreadCount: 0},
      {platform: 'zalo', slot: 'primary', waState: 'ready', warm: true, active: false, unreadCount: 0},
      {platform: 'meta', slot: 'primary', waState: 'ready', warm: true, active: false, unreadCount: 0},
    ],
  });
  const zeroItems = buildOrbitSlotItems({
    activePlatform: 'whatsapp',
    desktopStatus: zeroStatus,
    desktopStatusView: describeDesktopStatus(zeroStatus, 'whatsapp'),
    latestStatus: zeroStatus,
    prefs: createDefaultOrbitRailPrefs(),
  });
  const emptyFiltered = filterOrbitSlotsForUnread(zeroItems, true);
  assert.equal(emptyFiltered.hasAnyUnread, false);
  assert.equal(emptyFiltered.totalUnread, 0);
  assert.deepEqual(emptyFiltered.visibleItems.map(i => i.key), ['whatsapp:primary']);
});

test('findNextUnreadSlot picks highest unread when active has 0 and cycles through unread slots otherwise', () => {
  const status = makeStatus();
  const items = buildOrbitSlotItems({
    activePlatform: 'whatsapp',
    desktopStatus: status,
    desktopStatusView: describeDesktopStatus(status, 'whatsapp'),
    latestStatus: status,
    prefs: createDefaultOrbitRailPrefs(),
  });

  // Active whatsapp:primary has 0 unread -> jumps to highest unread (zalo:primary with 12)
  const first = findNextUnreadSlot(items, 'whatsapp:primary');
  assert.equal(first?.key, 'zalo:primary');

  // When active is zalo:primary (unread=12) -> cycles in rail order to meta:primary -> whatsapp:slot-2 -> zalo:primary
  const second = findNextUnreadSlot(items, 'zalo:primary');
  assert.equal(second?.key, 'meta:primary');

  const third = findNextUnreadSlot(items, 'meta:primary');
  assert.equal(third?.key, 'whatsapp:slot-2');

  const fourth = findNextUnreadSlot(items, 'whatsapp:slot-2');
  assert.equal(fourth?.key, 'zalo:primary');

  // Zero unread returns null
  const noUnread = items.map(item => ({...item, unreadCount: 0, unreadBadge: ''}));
  assert.equal(findNextUnreadSlot(noUnread, 'whatsapp:primary'), null);
});

test('keyboard navigation helpers never hijack input focus and wrap cleanly on the rail', () => {
  assert.equal(shouldHandleRailKeyboardEvent({tagName: 'BUTTON'}), true);
  assert.equal(shouldHandleRailKeyboardEvent({tagName: 'INPUT'}), false);
  assert.equal(shouldHandleRailKeyboardEvent({tagName: 'TEXTAREA'}), false);
  assert.equal(shouldHandleRailKeyboardEvent({tagName: 'SELECT'}), false);
  assert.equal(shouldHandleRailKeyboardEvent({tagName: 'DIV', isContentEditable: true}), false);

  assert.equal(resolveNextRailFocusIndex('ArrowDown', 0, 3), 1);
  assert.equal(resolveNextRailFocusIndex('ArrowDown', 2, 3), 0);
  assert.equal(resolveNextRailFocusIndex('ArrowUp', 0, 3), 2);
  assert.equal(resolveNextRailFocusIndex('ArrowUp', 1, 3), 0);
  assert.equal(resolveNextRailFocusIndex('Home', 2, 3), 0);
  assert.equal(resolveNextRailFocusIndex('End', 0, 3), 2);
  assert.equal(resolveNextRailFocusIndex('KeyA', 0, 3), null);
  assert.equal(resolveNextRailFocusIndex('ArrowDown', 0, 0), null);
});

test('hasBlockingOverlay detects floating slot context menu so WebContentsView yields cleanly', () => {
  const docWithMenu = {
    querySelector: (selector: string) => (selector === '.chat-slot-context-menu' ? {} : null),
  };
  assert.equal(hasBlockingOverlay(docWithMenu, null), true);
});

test('Scheme A Orbit micro-badge omits default 主 on single slots and shows index or short alias only when needed', () => {
  assert.equal(formatOrbitMicroAlias(''), '');
  assert.equal(formatOrbitMicroAlias('ih'), 'IH');
  assert.equal(formatOrbitMicroAlias('越南大客'), '越');
  assert.equal(formatOrbitMicroAlias('Indonesia Hub'), 'IH');

  // Single default slot -> clean brand logo with zero micro-badge (never '主')
  assert.equal(resolveOrbitSlotMicroBadge({alias: '', platformIndex: 0, platformSlotCount: 1}), '');
  // Single slot with explicit custom alias -> short alias micro-badge
  assert.equal(resolveOrbitSlotMicroBadge({alias: 'IH', platformIndex: 0, platformSlotCount: 1}), 'IH');
  // Multi-slot platform without alias -> numeric slot index 1, 2, ...
  assert.equal(resolveOrbitSlotMicroBadge({alias: '', platformIndex: 0, platformSlotCount: 2}), '1');
  assert.equal(resolveOrbitSlotMicroBadge({alias: '', platformIndex: 1, platformSlotCount: 2}), '2');
  // Multi-slot platform with custom alias -> short alias takes precedence over numeric index
  assert.equal(resolveOrbitSlotMicroBadge({alias: 'IH', platformIndex: 2, platformSlotCount: 3}), 'IH');

  const status = makeStatus({
    slots: ['primary', 'slot-2', 'slot-3'],
    slotsByPlatform: {
      whatsapp: ['primary', 'slot-2', 'slot-3'],
      zalo: ['primary'],
      meta: ['primary'],
    },
    liveViews: [
      {platform: 'whatsapp', slot: 'primary', waState: 'ready', warm: true, active: true, accountName: 'WA 主号', unreadCount: 4},
      {platform: 'whatsapp', slot: 'slot-2', waState: 'ready', warm: true, active: false, accountName: 'WA 售后', unreadCount: 0},
      {platform: 'whatsapp', slot: 'slot-3', waState: 'qr', warm: true, active: false, accountName: 'WA 印尼', unreadCount: 1},
      {platform: 'zalo', slot: 'primary', waState: 'ready', warm: true, active: false, accountName: 'Zalo 业务', unreadCount: 2},
      {platform: 'meta', slot: 'primary', waState: 'ready', warm: true, active: false, accountName: 'Meta 询盘', unreadCount: 1},
    ],
  });
  const prefs = {
    ...createDefaultOrbitRailPrefs(),
    aliases: {'whatsapp:slot-3': 'IH'},
  };
  const items = buildOrbitSlotItems({
    activePlatform: 'whatsapp',
    desktopStatus: status,
    desktopStatusView: describeDesktopStatus(status, 'whatsapp'),
    latestStatus: status,
    prefs,
  });
  const byKey = new Map(items.map(i => [i.key, i]));
  assert.equal(byKey.get('whatsapp:primary')?.microBadge, '1');
  assert.equal(byKey.get('whatsapp:slot-2')?.microBadge, '2');
  assert.equal(byKey.get('whatsapp:slot-3')?.microBadge, 'IH');
  assert.equal(byKey.get('zalo:primary')?.microBadge, '');
  assert.equal(byKey.get('meta:primary')?.microBadge, '');
  for (const item of items) {
    assert.notEqual(item.microBadge, '主');
  }
});

test('orbit rail companyIds persist, reconcile two-way from server WA/Zalo/Meta accounts, and preserve inactive slot edits', () => {
  const storage = makeMemoryStorage();
  const base = createDefaultOrbitRailPrefs();
  const updatedCompanyIds = setSlotCompanyId(base.companyIds, 'zalo:slot-offline', 'factory-vn');
  const nextPrefs = {
    ...base,
    aliases: setSlotAlias(base.aliases, 'zalo:slot-offline', '离线越南号'),
    companyIds: updatedCompanyIds,
  };
  assert.equal(saveOrbitRailPrefs(nextPrefs, storage), true);
  const reloaded = loadOrbitRailPrefs(storage);
  assert.equal(reloaded.aliases['zalo:slot-offline'], '离线越南号');
  assert.equal(reloaded.companyIds?.['zalo:slot-offline'], 'factory-vn');

  // Reconcile server accounts back into local prefs across WA/Zalo/Meta without clobbering existing local edits
  const reconciled = reconcileOrbitPrefsFromAccounts({
    prefs: reloaded,
    accounts: [
      {
        id: 'acc-wa',
        companyId: 'factory-a',
        memberId: 'u1',
        memberName: 'Alice',
        waJid: '8613800000001@c.us',
        displayPhone: '+8613800000001',
        label: '华妍-WA主号',
        status: 'active',
        lastCursor: 0,
        lastSeenAt: null,
        createdAt: '2026-12-30T00:00:00Z',
        updatedAt: '2026-12-30T00:00:00Z',
      },
      {
        id: 'acc-meta',
        companyId: 'factory-m',
        memberId: 'u1',
        memberName: 'Alice',
        waJid: 'meta:100001',
        displayPhone: '',
        label: '中东-Meta',
        status: 'pending',
        lastCursor: 0,
        lastSeenAt: null,
        createdAt: '2026-12-30T00:00:00Z',
        updatedAt: '2026-12-30T00:00:00Z',
      },
    ],
    liveViews: [
      {platform: 'whatsapp', slot: 'primary', waState: 'ready', warm: true, active: true, waJid: '8613800000001@c.us', accountName: 'WA Main', unreadCount: 0},
      {platform: 'meta', slot: 'primary', waState: 'idle', warm: false, active: false, waJid: 'meta:100001', accountName: 'Meta Page', unreadCount: 0},
    ],
  });
  assert.equal(reconciled.aliases['whatsapp:primary'], '华妍-WA主号');
  assert.equal(reconciled.companyIds?.['whatsapp:primary'], 'factory-a');
  assert.equal(reconciled.aliases['meta:primary'], '中东-Meta');
  assert.equal(reconciled.companyIds?.['meta:primary'], 'factory-m');
  assert.equal(reconciled.aliases['zalo:slot-offline'], '离线越南号');
  assert.equal(reconciled.companyIds?.['zalo:slot-offline'], 'factory-vn');

  const cleaned = removeSlotMetadata(reconciled, 'zalo:slot-offline');
  assert.equal(cleaned.aliases['zalo:slot-offline'], undefined);
  assert.equal(cleaned.companyIds?.['zalo:slot-offline'], undefined);

  // Cloud PATCH (rename, reassign company, or clear companyId=null) overrides stale localStorage for bound accounts
  const cloudUpdatedAccounts = [
    {
      id: 'acc-wa',
      companyId: null,
      memberId: 'u1',
      memberName: 'Alice',
      waJid: '8613800000001@c.us',
      displayPhone: '+8613800000001',
      label: '云端改名-WA',
      status: 'active' as const,
      lastCursor: 0,
      lastSeenAt: null,
      createdAt: '2026-12-30T00:00:00Z',
      updatedAt: '2026-12-31T00:00:00Z',
    },
    {
      id: 'acc-meta',
      companyId: 'factory-new',
      memberId: 'u1',
      memberName: 'Alice',
      waJid: 'meta:100001',
      displayPhone: '',
      label: '',
      status: 'active' as const,
      lastCursor: 0,
      lastSeenAt: null,
      createdAt: '2026-12-30T00:00:00Z',
      updatedAt: '2026-12-31T00:00:00Z',
    },
  ];
  const liveViews = [
    {platform: 'whatsapp' as const, slot: 'primary', waState: 'ready' as const, warm: true, active: true, waJid: '8613800000001@c.us', accountName: 'WA Main', unreadCount: 0},
    {platform: 'meta' as const, slot: 'primary', waState: 'ready' as const, warm: true, active: false, waJid: 'meta:100001', accountName: 'Meta Page', unreadCount: 0},
  ];
  const overridden = reconcileOrbitPrefsFromAccounts({
    prefs: reconciled,
    accounts: cloudUpdatedAccounts,
    liveViews,
  });
  assert.equal(overridden.aliases['whatsapp:primary'], '云端改名-WA');
  assert.equal(overridden.companyIds?.['whatsapp:primary'], undefined);
  assert.equal(overridden.aliases['meta:primary'], undefined);
  assert.equal(overridden.companyIds?.['meta:primary'], 'factory-new');

  // Even BEFORE reconcile runs, buildOrbitSlotItems reflects server-authoritative values over stale localStorage
  const built = buildOrbitSlotItems({
    activePlatform: 'whatsapp',
    desktopStatus: makeStatus({
      slots: ['primary'],
      slotsByPlatform: {whatsapp: ['primary'], zalo: [], meta: ['primary']},
      liveViews,
    }),
    desktopStatusView: null,
    latestStatus: null,
    prefs: reconciled,
    accounts: cloudUpdatedAccounts,
    companies: [
      {id: 'factory-a', name: '旧厂'},
      {id: 'factory-new', name: '新厂'},
    ],
  });
  const waItem = built.find(i => i.key === 'whatsapp:primary');
  const metaItem = built.find(i => i.key === 'meta:primary');
  assert.equal(waItem?.alias, '云端改名-WA');
  assert.equal(waItem?.companyId, '');
  assert.equal(metaItem?.alias, '');
  assert.equal(metaItem?.companyId, 'factory-new');
  assert.equal(metaItem?.companyName, '新厂');

  // Pending offline override is preserved until server matches, then auto-cleared
  const withPending = {
    ...reconciled,
    aliases: {...reconciled.aliases, 'whatsapp:primary': '离线刚改名'},
    pendingSync: {'whatsapp:primary': {alias: true}},
  };
  const keptPending = reconcileOrbitPrefsFromAccounts({
    prefs: withPending,
    accounts: cloudUpdatedAccounts,
    liveViews,
  });
  assert.equal(keptPending.aliases['whatsapp:primary'], '离线刚改名');
  assert.equal(keptPending.pendingSync?.['whatsapp:primary']?.alias, true);
  const clearedPending = reconcileOrbitPrefsFromAccounts({
    prefs: withPending,
    accounts: [{...cloudUpdatedAccounts[0], label: '离线刚改名'}],
    liveViews,
  });
  assert.equal(clearedPending.pendingSync?.['whatsapp:primary'], undefined);
});

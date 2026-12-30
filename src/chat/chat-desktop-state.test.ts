import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_META_LAYOUT_PREFS,
  clampMetaListWidth,
  mergeMetaLayoutPrefs,
  normalizeMetaLayoutPrefs,
  type DesktopActiveChat,
  type DesktopSyncStatus,
} from '../chat-desktop-bridge.ts';
import type {ChatThread, WaAccount} from '../chat-types.ts';
import {
  acceptsDesktopChat,
  acceptsDesktopStatus,
  computeHostDesktopRect,
  computeWhatsAppLayoutPayload,
  describeDesktopStatus,
  desktopActiveChatDisplayTitle,
  desktopActiveChatKey,
  evaluateFillComposerResult,
  formatAutoTranslateSkipHint,
  formatDesktopSlotLabel,
  getDesktopBridge,
  getDesktopFillComposer,
  hasBlockingOverlay,
  hasOpenModalInDocument,
  isSameDesktopActiveChat,
  isSameWhatsAppLayout,
  liveDraftConflictKey,
  liveDraftKeyForChat,
  matchActiveChatThread,
  matchesDesktopActiveChat,
  migrateLiveDraftToThread,
  resolveDesktopActiveThreadId,
  resolveLiveFillTarget,
  reminderFillInput,
  canApplyLiveFillTarget,
} from './chat-desktop-state.ts';
import {runReloadDesktopSlot, runRemoveDesktopSlot, runResetDesktopSlot, type SlotActionEnv} from './chat-slot-actions.ts';
import {
  clearDraftText,
  startDraftTranslation,
  updateDraftTargetLang,
  updateDraftText,
  type DraftStore,
} from './chat-translate-state.ts';

function makeAccount(overrides: Partial<WaAccount> = {}): WaAccount {
  return {
    id: 'acc-1',
    memberId: 'mem-1',
    memberName: '张三',
    waJid: '8613800000001@c.us',
    displayPhone: '+86 13800000001',
    label: '主力号',
    status: 'active',
    lastCursor: 10,
    lastSeenAt: '2026-12-17T02:00:00Z',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-17T02:00:00Z',
    ...overrides,
  };
}

function makeThread(overrides: Partial<ChatThread> = {}): ChatThread {
  return {
    id: 'thread-1',
    waAccountId: 'acc-1',
    memberId: 'mem-1',
    memberName: '张三',
    peerJid: '84900000001@c.us',
    peerPhone: '84900000001',
    peerName: 'Minh Co',
    isGroup: false,
    customerId: null,
    customer: null,
    customerCandidates: [],
    detectedLang: 'vi',
    lastMessageAt: '2026-12-17T02:00:00Z',
    lastDirection: 'in',
    lastPreview: 'Xin báo giá',
    needsReply: true,
    messageCount: 3,
    ...overrides,
  };
}

function makeStatus(overrides: Partial<DesktopSyncStatus> = {}): DesktopSyncStatus {
  return {
    waState: 'ready',
    waJid: '8613800000001@c.us',
    accountStatus: 'active',
    pendingQueue: 0,
    pendingMedia: 0,
    lastSyncAt: '2026-12-17T02:00:00Z',
    lastError: '',
    slot: 'primary',
    slots: ['primary'],
    ...overrides,
  };
}

test('computeWhatsAppLayoutPayload hides overlay across full visibility matrix', () => {
  const validRect = {left: 72.2, top: 104.4, right: 872.8, bottom: 700.6, width: 800.6, height: 596.2};
  const viewport = {width: 1280, height: 800};

  const visiblePayload = computeWhatsAppLayoutPayload({
    hasBridge: true,
    blocked: false,
    mode: 'live',
    hasModalOpen: false,
    pageVisible: true,
    narrowPanelActive: false,
    rect: validRect,
    viewport,
  });
  assert.deepEqual(visiblePayload, {
    visible: true,
    bounds: {x: 73, y: 105, width: 799, height: 595},
  });

  // Non-live mode, modal open, hidden page, blocked, narrow right panel, missing bridge, zero rect -> all hidden
  const hiddenCases = [
    {mode: 'archive' as const},
    {hasModalOpen: true},
    {pageVisible: false},
    {blocked: true},
    {hasBridge: false},
    {narrowPanelActive: true},
    {rect: {left: 72, top: 100, width: 0, height: 500}},
    {rect: {left: 72, top: 100, width: 500, height: 0}},
    {rect: null},
    {rect: {left: 1300, top: 100, width: 200, height: 300}},
    {viewport: {width: 0, height: 800}},
  ];

  for (const patch of hiddenCases) {
    const payload = computeWhatsAppLayoutPayload({
      hasBridge: true,
      blocked: false,
      mode: 'live',
      hasModalOpen: false,
      pageVisible: true,
      narrowPanelActive: false,
      rect: validRect,
      viewport,
      ...patch,
    });
    assert.deepEqual(payload, {visible: false, bounds: null});
  }
});

test('computeHostDesktopRect clips negative/overflowing floats to safe integer bounds', () => {
  assert.deepEqual(
    computeHostDesktopRect({x: -10.4, y: -5.2, width: 310.8, height: 205.9}, {width: 250, height: 180}),
    {x: 0, y: 0, width: 250, height: 180},
  );
  assert.deepEqual(
    computeHostDesktopRect({left: 100, top: 50, right: 500, bottom: 450, width: 400, height: 400}, {width: 1280, height: 800}),
    {x: 100, y: 50, width: 400, height: 400},
  );
  assert.equal(computeHostDesktopRect({x: Number.NaN, y: 0, width: 100, height: 100}, {width: 1280, height: 800}), null);
  assert.equal(computeHostDesktopRect({x: 10, y: 10, width: -10, height: 100}, {width: 1280, height: 800}), null);
});

test('isSameWhatsAppLayout compares layout payloads accurately', () => {
  const hidden = {visible: false, bounds: null};
  const a = {visible: true, bounds: {x: 72, y: 100, width: 800, height: 500}};
  const b = {visible: true, bounds: {x: 72, y: 100, width: 800, height: 500}};
  const c = {visible: true, bounds: {x: 72, y: 100, width: 801, height: 500}};
  assert.equal(isSameWhatsAppLayout(hidden, {visible: false, bounds: null}), true);
  assert.equal(isSameWhatsAppLayout(a, b), true);
  assert.equal(isSameWhatsAppLayout(a, c), false);
  assert.equal(isSameWhatsAppLayout(a, hidden), false);
  assert.equal(isSameWhatsAppLayout(null, hidden), false);
});

test('matchActiveChatThread prioritizes threadId then waJid+peerJid without cross-account leakage', () => {
  const acc1 = makeAccount({id: 'acc-1', waJid: '8613800000001@c.us'});
  const acc2 = makeAccount({id: 'acc-2', waJid: '8613800000002@c.us'});
  const t1 = makeThread({id: 'thread-1', waAccountId: 'acc-1', peerJid: '84900000001@c.us'});
  const t2 = makeThread({id: 'thread-2', waAccountId: 'acc-2', peerJid: '84900000001@c.us'});
  const tDetail = makeThread({id: 'thread-99', waAccountId: 'acc-1', peerJid: '84900000099@c.us'});

  const byThreadId: DesktopActiveChat = {
    waJid: '8613800000001@c.us',
    peerJid: '84900000001@c.us',
    peerPhone: '84900000001',
    peerName: 'Minh Co',
    isGroup: false,
    threadId: 'thread-2',
  };
  assert.equal(matchActiveChatThread(byThreadId, [t1, t2], [acc1, acc2])?.id, 'thread-2');
  assert.equal(resolveDesktopActiveThreadId(byThreadId, [], [acc1, acc2]), 'thread-2');

  const byDetailId: DesktopActiveChat = {
    waJid: '8613800000001@c.us',
    peerJid: '84900000099@c.us',
    peerPhone: '84900000099',
    peerName: 'Detail Peer',
    isGroup: false,
    threadId: 'thread-99',
  };
  assert.equal(matchActiveChatThread(byDetailId, [t1], [acc1], tDetail)?.id, 'thread-99');

  // Same peerJid on different waJid must match the corresponding waAccountId only
  const acc2Active: DesktopActiveChat = {
    waJid: '8613800000002@c.us',
    peerJid: '84900000001@c.us',
    peerPhone: '84900000001',
    peerName: 'Minh Co',
    isGroup: false,
  };
  assert.equal(matchActiveChatThread(acc2Active, [t1, t2], [acc1, acc2])?.id, 'thread-2');
  assert.equal(resolveDesktopActiveThreadId(acc2Active, [t1, t2], [acc1, acc2]), 'thread-2');

  // Unknown waJid must not match another account's thread even when peerJid matches
  const unknownAccountActive: DesktopActiveChat = {
    waJid: '8613999999999@c.us',
    peerJid: '84900000001@c.us',
    peerPhone: '84900000001',
    peerName: 'Minh Co',
    isGroup: false,
  };
  assert.equal(matchActiveChatThread(unknownAccountActive, [t1, t2], [acc1, acc2]), null);
  assert.equal(resolveDesktopActiveThreadId(unknownAccountActive, [t1, t2], [acc1, acc2]), null);

  // Stranger / unsynced peer returns null (no stale fallback)
  const stranger: DesktopActiveChat = {
    waJid: '8613800000001@c.us',
    peerJid: '84900009999@c.us',
    peerPhone: '84900009999',
    peerName: 'New Lead',
    isGroup: false,
  };
  assert.equal(matchActiveChatThread(stranger, [t1, t2], [acc1, acc2]), null);
  assert.equal(matchActiveChatThread(null, [t1, t2], [acc1, acc2]), null);
});

test('evaluateFillComposerResult blocks false success and adoption when ok is false', () => {
  assert.deepEqual(evaluateFillComposerResult({ok: true}), {
    ok: true,
    shouldAdopt: true,
    toast: {text: '已填入发送框', kind: 'success'},
  });

  assert.deepEqual(evaluateFillComposerResult({ok: false, reason: '输入框已有草稿'}), {
    ok: false,
    shouldAdopt: false,
    toast: {text: '输入框已有草稿', kind: 'error'},
  });

  assert.deepEqual(evaluateFillComposerResult({ok: false, reason: '   '}), {
    ok: false,
    shouldAdopt: false,
    toast: {text: '未能填入发送框，请改用复制。', kind: 'error'},
  });

  assert.deepEqual(evaluateFillComposerResult(undefined), {
    ok: false,
    shouldAdopt: false,
    toast: {text: '未能填入发送框，请改用复制。', kind: 'error'},
  });
});

test('describeDesktopStatus covers all waState, accountStatus, queue, and error branches', () => {
  assert.equal(describeDesktopStatus(null).waLabel, '正在连接 WhatsApp…');

  const states: Array<[DesktopSyncStatus['waState'], string, string]> = [
    ['idle', '等待连接 WhatsApp', 'neutral'],
    ['loading', '正在打开 WhatsApp…', 'neutral'],
    ['qr', '请扫码登录 WhatsApp', 'warn'],
    ['ready', 'WhatsApp 已连接', 'ok'],
    ['error', 'WhatsApp 连接中断', 'danger'],
    ['unsupported', '当前页面暂不支持自动读取', 'warn'],
  ];
  for (const [waState, label, tone] of states) {
    const result = describeDesktopStatus(makeStatus({waState}));
    assert.equal(result.waLabel, label);
    assert.equal(result.waTone, tone);
  }

  const pending = describeDesktopStatus(
    makeStatus({accountStatus: 'pending', lastError: '待管理员审批'}),
  );
  assert.equal(pending.accountLabel, '等待管理员启用同步');
  assert.equal(pending.accountTone, 'warn');
  assert.equal(pending.errorLabel, '');

  const active = describeDesktopStatus(makeStatus({accountStatus: 'active'}));
  assert.equal(active.accountLabel, '已启用同步');
  assert.equal(active.accountTone, 'ok');
  assert.equal(active.queueLabel, '');

  const disabled = describeDesktopStatus(
    makeStatus({accountStatus: 'disabled', lastError: '账号已停用'}),
  );
  assert.equal(disabled.accountLabel, '同步已停用，请联系管理员');
  assert.equal(disabled.accountTone, 'danger');
  assert.equal(disabled.errorLabel, '');

  const unregisteredReady = describeDesktopStatus(
    makeStatus({waState: 'ready', accountStatus: 'unregistered'}),
  );
  assert.equal(unregisteredReady.accountLabel, '正在核对账号');
  assert.equal(
    describeDesktopStatus(makeStatus({waState: 'qr', accountStatus: 'unregistered'})).accountLabel,
    '',
  );

  const unknownReady = describeDesktopStatus(
    makeStatus({waState: 'ready', accountStatus: 'unknown'}),
  );
  assert.equal(unknownReady.accountLabel, '待刷新同步状态');
  assert.equal(unknownReady.accountTone, 'warn');

  assert.equal(
    describeDesktopStatus(makeStatus({pendingQueue: 2, pendingMedia: 0})).queueLabel,
    '待上传 2 批消息',
  );
  assert.equal(
    describeDesktopStatus(makeStatus({pendingQueue: 0, pendingMedia: 3})).queueLabel,
    '待上传 3 个附件',
  );
  assert.equal(
    describeDesktopStatus(makeStatus({pendingQueue: 2, pendingMedia: 3})).queueLabel,
    '待上传 2 批消息 · 3 个附件',
  );
  assert.equal(
    describeDesktopStatus(makeStatus({lastError: 'WhatsApp 加载失败，请重试'})).errorLabel,
    'WhatsApp 加载失败，请重试',
  );
});

test('slot formatting, bridge detection, modal detection, and active chat display helpers work safely', () => {
  assert.equal(
    formatDesktopSlotLabel('primary', 0, {slot: 'primary', waJid: '8613800000001@c.us'}),
    '主账号 (8613800000001)',
  );
  assert.equal(
    formatDesktopSlotLabel('slot-uuid-2', 1, {slot: 'primary', waJid: '8613800000001@c.us'}),
    '账号 2',
  );

  assert.equal(getDesktopBridge({}), null);
  assert.equal(getDesktopFillComposer({}), null);
  const mockBridge = {
    setWhatsAppLayout: async () => {},
    getStatus: async () => makeStatus(),
    onStatus: () => () => {},
    onActiveChat: () => () => {},
    fillComposer: async () => ({ok: true}),
  };
  assert.ok(getDesktopBridge({tradeKitDesktop: mockBridge}));
  assert.equal(typeof getDesktopFillComposer({tradeKitDesktop: mockBridge}), 'function');

  assert.equal(hasOpenModalInDocument(null), false);
  assert.equal(hasOpenModalInDocument({querySelector: () => null}), false);
  assert.equal(hasOpenModalInDocument({querySelector: selector => (selector === '[aria-modal="true"]' ? {} : null)}), true);

  assert.equal(
    desktopActiveChatDisplayTitle({
      waJid: '1@c.us',
      peerJid: '84900000001@c.us',
      peerPhone: '+84 900000001',
      peerName: '',
      isGroup: false,
    }),
    '+84 900000001',
  );
  assert.equal(
    desktopActiveChatKey({
      waJid: ' 1@c.us ',
      peerJid: ' 2@c.us ',
      peerPhone: '',
      peerName: '',
      isGroup: false,
    }),
    '1@c.us::2@c.us',
  );
});

test('hasBlockingOverlay detects aria-modal, inert host ancestor, and mobile sidebar scrim', () => {
  const emptyDoc = {querySelector: () => null};
  const normalHost = {closest: () => null};
  assert.equal(hasBlockingOverlay(emptyDoc, normalHost), false);
  assert.equal(
    hasBlockingOverlay(
      {querySelector: selector => (selector === '[aria-modal="true"]' ? {} : null)},
      normalHost,
    ),
    true,
  );
  assert.equal(
    hasBlockingOverlay(emptyDoc, {closest: selector => (selector === '[inert]' ? {} : null)}),
    true,
  );
  assert.equal(
    hasBlockingOverlay(
      {querySelector: selector => (selector === '.sidebar-scrim' ? {} : null)},
      normalHost,
    ),
    true,
  );
  assert.equal(
    hasBlockingOverlay(
      {querySelector: selector => (selector === '.sb-popover' ? {} : null)},
      normalHost,
    ),
    true,
  );
});

test('isSameDesktopActiveChat and matchesDesktopActiveChat guard replay deduplication and peer checks', () => {
  const chatA: DesktopActiveChat = {
    waJid: '111@c.us',
    peerJid: '444@c.us',
    peerPhone: '444',
    peerName: 'Peer444',
    isGroup: false,
  };
  const chatAReplay: DesktopActiveChat = {...chatA};
  const chatAWithThread: DesktopActiveChat = {...chatA, threadId: 't444'};
  const chatOtherAccount: DesktopActiveChat = {...chatA, waJid: '222@c.us'};

  assert.equal(isSameDesktopActiveChat(null, null), true);
  assert.equal(isSameDesktopActiveChat(chatA, chatAReplay), true);
  assert.equal(isSameDesktopActiveChat(chatA, chatAWithThread), false);
  assert.equal(isSameDesktopActiveChat(chatA, null), false);

  assert.equal(matchesDesktopActiveChat(chatA, {waJid: '111@c.us', peerJid: '444@c.us'}), true);
  assert.equal(matchesDesktopActiveChat(chatOtherAccount, {waJid: '111@c.us', peerJid: '444@c.us'}), false);
  assert.equal(matchesDesktopActiveChat(chatA, {waJid: '111@c.us', peerJid: '555@c.us'}), false);
  assert.equal(matchesDesktopActiveChat(null, {waJid: '111@c.us', peerJid: '444@c.us'}), false);

  // B1: resolveLiveFillTarget & canApplyLiveFillTarget require non-empty waJid + peerJid and block chat switches
  assert.equal(resolveLiveFillTarget(null), null);
  assert.equal(resolveLiveFillTarget({...chatA, peerJid: '  '}), null);
  assert.equal(resolveLiveFillTarget({...chatA, waJid: ''}), null);
  const validTarget = resolveLiveFillTarget(chatA);
  assert.deepEqual(validTarget, {waJid: '111@c.us', peerJid: '444@c.us'});
  assert.equal(canApplyLiveFillTarget(null, chatA), false);
  assert.equal(canApplyLiveFillTarget({waJid: '', peerJid: '444@c.us'}, chatA), false);
  assert.equal(canApplyLiveFillTarget({waJid: '111@c.us', peerJid: ''}, chatA), false);
  assert.equal(canApplyLiveFillTarget(validTarget, chatA), true);
  assert.equal(canApplyLiveFillTarget(validTarget, {...chatA, peerJid: '555@c.us'}), false);
  assert.equal(canApplyLiveFillTarget(validTarget, chatOtherAccount), false);
  assert.equal(canApplyLiveFillTarget(validTarget, null), false);
});

test('migrateLiveDraftToThread preserves temp draft and manual language without overwriting existing or crossing accounts', () => {
  const key = liveDraftKeyForChat('111@c.us', '444@c.us');
  assert.equal(key, 'live:111@c.us::444@c.us');

  let store: DraftStore = {};
  store = updateDraftText(store, key, '新客户的报价，100美元');
  store = updateDraftTargetLang(store, key, 'vi');
  const started = startDraftTranslation(store, key, 'vi');
  store = started.store;

  // Cross-account must NEVER migrate
  const crossAccount = migrateLiveDraftToThread(store, {
    waJid: '111@c.us',
    peerJid: '444@c.us',
    targetThreadId: 't444-other',
    targetThreadWaJid: '222@c.us',
    targetThreadPeerJid: '444@c.us',
  });
  assert.equal(crossAccount.migrated, false);
  assert.equal(crossAccount.store[key]?.text, '新客户的报价，100美元');
  assert.equal(crossAccount.store['t444-other'], undefined);

  // Target with existing cloud draft must NOT be overwritten and reports a conflictKey
  const storeWithExisting = updateDraftText(store, 't444', '云端已有草稿');
  const handledConflicts = new Set<string>();
  const conflict = migrateLiveDraftToThread(storeWithExisting, {
    waJid: '111@c.us',
    peerJid: '444@c.us',
    targetThreadId: 't444',
    targetThreadWaJid: '111@c.us',
    targetThreadPeerJid: '444@c.us',
    handledConflicts,
  });
  assert.equal(conflict.migrated, false);
  assert.equal(conflict.store['t444']?.text, '云端已有草稿');
  assert.equal(conflict.conflictKey, liveDraftConflictKey(key, store[key].version, 't444'));
  handledConflicts.add(conflict.conflictKey!);

  // Clearing t444 and re-running migration must NOT refill the consumed conflict draft
  const clearedAfterConflict = clearDraftText(conflict.store, 't444');
  const blockedRefill = migrateLiveDraftToThread(clearedAfterConflict, {
    waJid: '111@c.us',
    peerJid: '444@c.us',
    targetThreadId: 't444',
    targetThreadWaJid: '111@c.us',
    targetThreadPeerJid: '444@c.us',
    handledConflicts,
  });
  assert.equal(blockedRefill.migrated, false);
  assert.equal(blockedRefill.conflictKey, null);
  assert.equal(blockedRefill.store['t444']?.text, '');
  assert.equal(blockedRefill.store['t444']?.targetLang, null);

  // Typing a genuinely NEW temp draft bumps source.version and migrates cleanly
  const newTempDraftStore = updateDraftText(clearedAfterConflict, key, '新一轮临时草稿');
  const freshMigration = migrateLiveDraftToThread(newTempDraftStore, {
    waJid: '111@c.us',
    peerJid: '444@c.us',
    targetThreadId: 't444',
    targetThreadWaJid: '111@c.us',
    targetThreadPeerJid: '444@c.us',
    handledConflicts,
  });
  assert.equal(freshMigration.migrated, true);
  assert.equal(freshMigration.store[key], undefined);
  assert.equal(freshMigration.store['t444']?.text, '新一轮临时草稿');

  // Clean upgrade migrates text + manual targetLang, clears temp key, and resets in-flight request version
  const upgraded = migrateLiveDraftToThread(store, {
    waJid: '111@c.us',
    peerJid: '444@c.us',
    targetThreadId: 't444',
    targetThreadWaJid: '111@c.us',
    targetThreadPeerJid: '444@c.us',
  });
  assert.equal(upgraded.migrated, true);
  assert.equal(upgraded.cancelledOldKey, key);
  assert.equal(upgraded.store[key], undefined);
  assert.equal(upgraded.store['t444']?.text, '新客户的报价，100美元');
  assert.equal(upgraded.store['t444']?.targetLang, 'vi');
  assert.equal(upgraded.store['t444']?.translating, false);
  assert.equal(upgraded.store['t444']?.activeRequestVersion, null);
  assert.ok((upgraded.store['t444']?.version ?? 0) > started.requestVersion);
});

test('multi-platform Zalo and Meta Business status copy, slot accountName, thread matching, and layout diffing', () => {
  assert.equal(describeDesktopStatus(null, 'zalo').waLabel, '正在连接 Zalo…');
  assert.equal(describeDesktopStatus(null, 'meta').waLabel, '正在连接 Meta Business…');

  const zaloStates: Array<[DesktopSyncStatus['waState'], string, string]> = [
    ['idle', '等待连接 Zalo', 'neutral'],
    ['loading', '正在打开 Zalo…', 'neutral'],
    ['qr', '请扫码登录 Zalo', 'warn'],
    ['ready', 'Zalo 已连接', 'ok'],
    ['error', 'Zalo 连接中断', 'danger'],
    ['unsupported', '当前页面暂不支持自动读取', 'warn'],
  ];
  for (const [waState, label, tone] of zaloStates) {
    const byArg = describeDesktopStatus(makeStatus({waState}), 'zalo');
    assert.equal(byArg.waLabel, label);
    assert.equal(byArg.waTone, tone);
    const byStatusPlatform = describeDesktopStatus(makeStatus({waState, platform: 'zalo'}));
    assert.equal(byStatusPlatform.waLabel, label);
    assert.equal(byStatusPlatform.waTone, tone);
  }

  const metaStates: Array<[DesktopSyncStatus['waState'], string, string]> = [
    ['idle', '等待连接 Meta Business', 'neutral'],
    ['loading', '正在打开 Meta Business…', 'neutral'],
    ['login', '请登录 Meta Business', 'warn'],
    ['ready', 'Meta Business 已连接', 'ok'],
    ['error', 'Meta Business 连接中断', 'danger'],
    ['unsupported', '当前页面暂不支持自动读取', 'warn'],
  ];
  for (const [waState, label, tone] of metaStates) {
    const viaStatus = describeDesktopStatus(makeStatus({platform: 'meta', waState}));
    assert.equal(viaStatus.waLabel, label);
    assert.equal(viaStatus.waTone, tone);
    const viaArg = describeDesktopStatus(makeStatus({waState}), 'meta');
    assert.equal(viaArg.waLabel, label);
    assert.equal(viaArg.waTone, tone);
  }

  assert.equal(
    formatDesktopSlotLabel('primary', 0, {
      slot: 'primary',
      waJid: 'zalo:9876543210',
      accountName: 'Minh Zalo',
    }),
    '主账号 (Minh Zalo)',
  );
  assert.equal(
    formatDesktopSlotLabel('primary', 0, {
      slot: 'primary',
      waJid: 'zalo:9876543210',
      accountName: '   ',
    }),
    '主账号 (9876543210)',
  );
  assert.equal(
    formatDesktopSlotLabel('primary', 0, {
      slot: 'primary',
      waJid: 'meta:100001234567890',
      accountName: 'Acciurets Store',
    }),
    '主账号 (Acciurets Store)',
  );
  assert.equal(
    formatDesktopSlotLabel('primary', 0, {
      slot: 'primary',
      waJid: 'meta:100001234567890',
      accountName: '   ',
    }),
    '主账号 (100001234567890)',
  );

  const zaloAcc = makeAccount({id: 'z-acc-1', waJid: 'zalo:1001', label: 'Zalo 业务号', displayPhone: ''});
  const zaloThread = makeThread({
    id: 'z-thr-1',
    waAccountId: 'z-acc-1',
    peerJid: 'zalo:2002',
    peerPhone: '',
    peerName: 'Lan Nguyen',
  });
  const zaloActive: DesktopActiveChat = {
    platform: 'zalo',
    waJid: 'zalo:1001',
    peerJid: 'zalo:2002',
    peerPhone: '',
    peerName: 'Lan Nguyen',
    isGroup: false,
  };
  assert.equal(matchActiveChatThread(zaloActive, [zaloThread], [zaloAcc])?.id, 'z-thr-1');
  assert.equal(resolveDesktopActiveThreadId(zaloActive, [zaloThread], [zaloAcc]), 'z-thr-1');
  assert.equal(
    isSameDesktopActiveChat(zaloActive, {...zaloActive, platform: 'whatsapp'}),
    false,
  );

  const metaAcc1 = makeAccount({id: 'meta-acc-1', waJid: 'meta:100001234567890', label: 'Page One'});
  const metaAcc2 = makeAccount({id: 'meta-acc-2', waJid: 'meta:200009876543210', label: 'Page Two'});
  const metaThread1 = makeThread({
    id: 'meta-thr-1',
    waAccountId: 'meta-acc-1',
    peerJid: 'meta:100001234567890_99887766',
    peerPhone: '',
    peerName: 'John Buyer',
  });
  const metaThread2 = makeThread({
    id: 'meta-thr-2',
    waAccountId: 'meta-acc-2',
    peerJid: 'meta:200009876543210_99887766',
    peerPhone: '',
    peerName: 'John Buyer',
  });
  const activeMetaChat: DesktopActiveChat = {
    platform: 'meta',
    waJid: 'meta:100001234567890',
    peerJid: 'meta:100001234567890_99887766',
    peerPhone: '',
    peerName: 'John Buyer',
    isGroup: false,
  };
  assert.equal(
    matchActiveChatThread(activeMetaChat, [metaThread1, metaThread2], [metaAcc1, metaAcc2])?.id,
    'meta-thr-1',
  );
  assert.equal(
    desktopActiveChatDisplayTitle({...activeMetaChat, peerName: ''}),
    '99887766',
  );

  const validRect = {left: 284, top: 88, right: 1084, bottom: 788, width: 800, height: 700};
  const viewport = {width: 1440, height: 900};
  const waLayout = computeWhatsAppLayoutPayload({
    hasBridge: true,
    blocked: false,
    mode: 'live',
    hasModalOpen: false,
    pageVisible: true,
    platform: 'whatsapp',
    rect: validRect,
    viewport,
  });
  const zaloLayout = computeWhatsAppLayoutPayload({
    hasBridge: true,
    blocked: false,
    mode: 'live',
    hasModalOpen: false,
    pageVisible: true,
    platform: 'zalo',
    rect: validRect,
    viewport,
  });
  const metaLayout = computeWhatsAppLayoutPayload({
    hasBridge: true,
    blocked: false,
    mode: 'live',
    hasModalOpen: false,
    pageVisible: true,
    platform: 'meta',
    rect: validRect,
    viewport,
  });
  assert.equal(waLayout.platform, 'whatsapp');
  assert.equal(zaloLayout.platform, 'zalo');
  assert.equal(metaLayout.platform, 'meta');
  assert.equal(isSameWhatsAppLayout(waLayout, zaloLayout), false);
  assert.equal(isSameWhatsAppLayout(waLayout, metaLayout), false);
  assert.equal(isSameWhatsAppLayout(zaloLayout, metaLayout), false);
  assert.equal(isSameWhatsAppLayout(zaloLayout, {...zaloLayout}), true);
  assert.equal(isSameWhatsAppLayout(metaLayout, {...metaLayout}), true);
  assert.equal(isSameWhatsAppLayout({visible: false, bounds: null}, {visible: false, bounds: null, platform: 'meta'}), false);
  assert.deepEqual(
    computeWhatsAppLayoutPayload({
      hasBridge: true,
      blocked: false,
      mode: 'archive',
      hasModalOpen: false,
      pageVisible: true,
      platform: 'zalo',
      rect: validRect,
      viewport,
    }),
    {visible: false, bounds: null, platform: 'zalo'},
  );
});

test('desktop switches keep the target shell neutral and reject late platform, slot and session events', () => {
  const start = makeStatus({platform: 'whatsapp', generation: 1, switchSeq: 1});
  const zalo = makeStatus({platform: 'zalo', generation: 1, switchSeq: 2});
  const meta = makeStatus({platform: 'meta', generation: 1, switchSeq: 3});
  assert.equal(acceptsDesktopStatus(start, zalo, 'zalo'), true);
  assert.equal(acceptsDesktopStatus(zalo, meta, 'meta'), true);
  assert.equal(acceptsDesktopStatus(meta, zalo, 'zalo'), false);
  assert.equal(acceptsDesktopStatus(meta, {...meta, generation: 0, switchSeq: 99}, 'meta'), false);
  assert.equal(acceptsDesktopStatus(meta, {...meta, slot: 'bad'}, 'meta'), false);
  assert.equal(acceptsDesktopStatus(meta, {...zalo, switchSeq: 4}, 'meta'), false);
  assert.equal(acceptsDesktopStatus(meta, {...start, waState: 'idle', generation: 2}, 'meta'), true);
  for (const status of [start, null]) {
    const view = describeDesktopStatus(status, 'zalo', true);
    assert.doesNotMatch(view.waLabel, /正在连接|WhatsApp|已连接/);
    assert.match(view.waLabel, /Zalo/);
    assert.equal(view.accountLabel, '');
  }
  assert.equal(describeDesktopStatus(null, 'meta', true, '失败').waTone, 'danger');
});

test('new slot chat survives unscoped null, late switch response and earlier chat revisions', () => {
  const version = {platform: 'zalo' as const, slot: 'next', switchSeq: 8, generation: 2, revision: 4};
  const chat = {...version, waJid: 'zalo:123', peerJid: 'zalo:456', peerPhone: '', peerName: 'Minh', isGroup: false};
  const status = makeStatus({...version, activeChat: chat});
  assert.ok(acceptsDesktopChat(status, chat, 'zalo'));
  assert.equal(acceptsDesktopChat(status, null, 'zalo'), false);
  assert.equal(acceptsDesktopChat(status, {...chat, switchSeq: 7}, 'zalo'), false);
  assert.equal(acceptsDesktopChat(status, {...chat, slot: 'primary'}, 'zalo'), false);
  assert.equal(acceptsDesktopStatus(status, {...status, revision: 1, activeChat: null}, 'zalo'), false);
  assert.ok(acceptsDesktopStatus(status, {...status, revision: 5, activeChat: null}, 'zalo'));
  assert.ok(acceptsDesktopChat(makeStatus(), null, 'whatsapp'));
  assert.ok(acceptsDesktopStatus(makeStatus(), makeStatus({slot: 'older-client'}), 'whatsapp'));
});

test('reminder fill requires the active account, platform, page, slot, peer, thread and view generation', () => {
  const account = makeAccount({waJid: 'meta:owner'});
  const status = makeStatus({waJid: account.waJid, platform: 'meta', pageId: '123', switchSeq: 4, generation: 1});
  const chat: DesktopActiveChat = {waJid: account.waJid, peerJid: 'meta:123_456', peerName: 'Minh', peerPhone: '',
    threadId: 't', platform: 'meta', slot: status.slot, switchSeq: 4, generation: 1, isGroup: false};
  const reminder = {waAccountId: account.id, platform: 'meta', peerJid: chat.peerJid, threadId: 't', draftText: 'Hello'} as const;
  assert.deepEqual(reminderFillInput(reminder, account, status, chat),
    {platform: 'meta', waJid: account.waJid, slot: 'primary', pageId: '123', peerJid: chat.peerJid, text: 'Hello'});
  for (const patch of [{platform: 'zalo'}, {pageId: '234'}, {slot: 'other'}, {waJid: 'meta:other'}, {switchSeq: 5},
    {generation: 2}, {accountStatus: 'disabled'}] as const) {
    assert.equal(reminderFillInput(reminder, account, {...status, ...patch}, chat), null);
  }
  for (const patch of [{threadId: 'other'}, {peerJid: 'meta:123_987'}, {isGroup: true}]) {
    assert.equal(reminderFillInput(reminder, account, status, {...chat, ...patch}), null);
  }
  assert.equal(reminderFillInput(reminder, {...account, status: 'disabled'}, status, chat), null);
});

test('describeDesktopStatus surfaces concise Zalo auto-translate skip hints only when ready', () => {
  assert.equal(formatAutoTranslateSkipHint('group_chat'), '群聊暂不自动翻译');
  assert.equal(formatAutoTranslateSkipHint('unsupported_chat'), '此类型会话暂不自动翻译');
  assert.equal(formatAutoTranslateSkipHint('syncing_thread'), '等待会话同步');
  assert.equal(formatAutoTranslateSkipHint(null), '');

  const groupView = describeDesktopStatus(makeStatus({
    platform: 'zalo',
    waState: 'ready',
    autoTranslateSkipReason: 'group_chat',
  }), 'zalo');
  assert.equal(groupView.translateHint, '群聊暂不自动翻译');

  const syncingView = describeDesktopStatus(makeStatus({
    platform: 'zalo',
    waState: 'ready',
    autoTranslateSkipReason: 'syncing_thread',
  }), 'zalo');
  assert.equal(syncingView.translateHint, '等待会话同步');

  const loadingView = describeDesktopStatus(makeStatus({
    platform: 'zalo',
    waState: 'loading',
    autoTranslateSkipReason: 'group_chat',
  }), 'zalo');
  assert.equal(loadingView.translateHint, '');
});

test('cross-platform resetSlot and removeSlot preserve active platform live thread while syncing updated status', async () => {
  const notifications: Array<{text: string; kind: 'info' | 'success' | 'error'}> = [];
  let resetOrAddedCalls = 0;
  let refreshCalls = 0;
  const syncedStatuses: DesktopSyncStatus[] = [];
  const waStatus = makeStatus({platform: 'whatsapp', slot: 'primary', revision: 5});

  const makeEnv = (): SlotActionEnv => ({
    bridge: {
      setWhatsAppLayout: async () => {},
      getStatus: async () => waStatus,
      refreshSync: async () => waStatus,
      switchSlot: async () => waStatus,
      addSlot: async () => waStatus,
      resetSlot: async () => waStatus,
      removeSlot: async () => waStatus,
      fillComposer: async () => ({ok: true}),
      setAutoTranslate: async () => {},
      onStatus: () => () => {},
      onActiveChat: () => () => {},
      onSyncNotice: () => () => {},
    },
    busyAction: null,
    liveActionsDisabled: false,
    targetPlatform: 'whatsapp',
    reqSeq: 1,
    isCurrent: (p, seq) => p === 'whatsapp' && seq === 1,
    setBusy: () => {},
    syncStatus: s => { syncedStatuses.push(s); return true; },
    onSlotResetOrAdded: () => { resetOrAddedCalls++; },
    onRefresh: () => { refreshCalls++; },
    onNotify: msg => { notifications.push(msg); },
  });

  // Resetting a Zalo slot while on WhatsApp must sync status without wiping WhatsApp's active thread.
  const resetOk = await runResetDesktopSlot(makeEnv(), 'primary', 'zalo');
  assert.equal(resetOk, true);
  assert.equal(syncedStatuses.at(-1)?.platform, 'whatsapp');
  assert.equal(resetOrAddedCalls, 0);
  assert.equal(refreshCalls, 1);
  assert.match(notifications[0]?.text ?? '', /切换至该平台后可重新登录/);

  // Removing a Zalo secondary slot while on WhatsApp also preserves active WhatsApp state.
  const removeOk = await runRemoveDesktopSlot(makeEnv(), 'slot-2', 'zalo');
  assert.equal(removeOk, true);
  assert.equal(resetOrAddedCalls, 0);
  assert.equal(refreshCalls, 2);

  // Resetting the currently active platform DOES call onSlotResetOrAdded.
  const activeResetOk = await runResetDesktopSlot(makeEnv(), 'primary', 'whatsapp');
  assert.equal(activeResetOk, true);
  assert.equal(resetOrAddedCalls, 1);
});

test('Meta layout bridge contract defaults, clamps and merges preferences safely', () => {
  assert.deepEqual(DEFAULT_META_LAYOUT_PREFS, {hideRightSidebar: true, listWidthPx: null});
  assert.equal(clampMetaListWidth(150, 900), 200);
  assert.equal(clampMetaListWidth(500, 900), 460);
  assert.equal(clampMetaListWidth(350, 500), 220);
  assert.equal(clampMetaListWidth(200, 320), null);
  assert.deepEqual(normalizeMetaLayoutPrefs({hideRightSidebar: false, listWidthPx: 275.6}), {
    hideRightSidebar: false,
    listWidthPx: 276,
  });
  assert.deepEqual(
    mergeMetaLayoutPrefs({hideRightSidebar: true, listWidthPx: null}, {listWidthPx: 240}),
    {hideRightSidebar: true, listWidthPx: 240},
  );
  assert.deepEqual(
    mergeMetaLayoutPrefs({hideRightSidebar: false, listWidthPx: 240}, {listWidthPx: null}),
    {hideRightSidebar: false, listWidthPx: null},
  );
  assert.equal(mergeMetaLayoutPrefs(DEFAULT_META_LAYOUT_PREFS, {listWidthPx: 0}), null);
});

test('formatDesktopSlotLabel projects custom aliases from map, active status, and liveViews', () => {
  assert.equal(
    formatDesktopSlotLabel(
      'primary',
      0,
      {slot: 'primary', platform: 'zalo', waJid: 'zalo:9876543210', accountName: 'Lan'},
      {'zalo:primary': '华妍-Zalo'},
    ),
    '华妍-Zalo',
  );
  assert.equal(
    formatDesktopSlotLabel(
      'primary',
      0,
      {slot: 'primary', platform: 'zalo', waJid: 'zalo:9876543210', accountName: 'Lan', alias: '光伏-Zalo'},
    ),
    '光伏-Zalo',
  );
  assert.equal(
    formatDesktopSlotLabel(
      'slot-2',
      1,
      {
        slot: 'primary',
        platform: 'zalo',
        waJid: 'zalo:9876543210',
        liveViews: [
          {platform: 'zalo', slot: 'slot-2', waState: 'ready', warm: true, active: false, alias: '外贸二部-Zalo'},
        ],
      },
    ),
    '外贸二部-Zalo',
  );
});

test('runReloadDesktopSlot invokes bridge.reloadSlot without wiping session and handles unsupported bridge cleanly', async () => {
  const reloaded: Array<unknown> = [];
  const notifications: Array<{text: string; kind: 'info' | 'success' | 'error'}> = [];
  const busyTrace: Array<string | null> = [];
  let refreshCount = 0;

  const env: SlotActionEnv = {
    bridge: {
      setWhatsAppLayout: async () => {},
      getStatus: async () => makeStatus({platform: 'zalo'}),
      refreshSync: async () => makeStatus({platform: 'zalo'}),
      switchSlot: async () => makeStatus({platform: 'zalo'}),
      addSlot: async () => makeStatus({platform: 'zalo'}),
      reloadSlot: async input => {
        reloaded.push(input);
        return makeStatus({platform: 'zalo', waState: 'loading'});
      },
      fillComposer: async () => ({ok: true}),
      setAutoTranslate: async () => {},
      onStatus: () => () => {},
      onActiveChat: () => () => {},
      onSyncNotice: () => () => {},
    },
    busyAction: null,
    liveActionsDisabled: false,
    targetPlatform: 'zalo',
    reqSeq: 1,
    isCurrent: () => true,
    setBusy: action => { busyTrace.push(action); },
    syncStatus: () => true,
    onSlotResetOrAdded: () => {},
    onRefresh: () => { refreshCount += 1; },
    onNotify: msg => { notifications.push(msg); },
  };

  const ok = await runReloadDesktopSlot(env, 'primary', 'zalo');
  assert.equal(ok, true);
  assert.deepEqual(reloaded, [{slot: 'primary', platform: 'zalo'}]);
  assert.deepEqual(busyTrace, ['reload', null]);
  assert.equal(refreshCount, 1);
  assert.equal(notifications[0]?.kind, 'success');
  assert.match(notifications[0]?.text ?? '', /保留当前登录态/);

  // Bridge without reloadSlot fails cleanly with guidance
  const legacyNotifications: Array<{text: string; kind: 'info' | 'success' | 'error'}> = [];
  const legacyOk = await runReloadDesktopSlot(
    {
      ...env,
      bridge: {...env.bridge!, reloadSlot: undefined},
      onNotify: msg => { legacyNotifications.push(msg); },
    },
    'primary',
    'zalo',
  );
  assert.equal(legacyOk, false);
  assert.equal(legacyNotifications[0]?.kind, 'error');
});

test('declining the unsynced-data warning is reported as a plain cancellation, not as a failure', async () => {
  const notifications: Array<{text: string; kind: string}> = [];
  let resetCalls = 0;
  const waStatus = makeStatus({platform: 'whatsapp', slot: 'primary', revision: 5});
  const env: SlotActionEnv = {
    bridge: {
      setWhatsAppLayout: async () => {},
      getStatus: async () => waStatus,
      refreshSync: async () => waStatus,
      switchSlot: async () => waStatus,
      addSlot: async () => waStatus,
      // Electron keeps only the message of an error thrown by the desktop process.
      resetSlot: async () => {
        resetCalls++;
        throw new Error("Error invoking remote method 'tk:resetSlot': Error: 已取消清除本机数据");
      },
      removeSlot: async () => waStatus,
      fillComposer: async () => ({ok: true}),
      setAutoTranslate: async () => {},
      onStatus: () => () => {},
      onActiveChat: () => () => {},
      onSyncNotice: () => () => {},
    },
    busyAction: null,
    liveActionsDisabled: false,
    targetPlatform: 'whatsapp',
    reqSeq: 1,
    isCurrent: () => true,
    setBusy: () => {},
    syncStatus: () => true,
    onSlotResetOrAdded: () => {},
    onRefresh: () => {},
    onNotify: msg => { notifications.push(msg); },
  };

  assert.equal(await runResetDesktopSlot(env, 'primary', 'whatsapp'), false);
  assert.equal(resetCalls, 1);
  assert.deepEqual(notifications, [{text: '已取消，该账号的本机数据没有改动。', kind: 'info'}]);
});

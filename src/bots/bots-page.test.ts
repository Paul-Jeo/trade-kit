import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {
  idleBotDesktopStatus,
  idleBotSchedulerStatus,
  type BotDesktopBridge,
  type BotDesktopSchedulerStatus,
  type BotDesktopStatus,
  type BotWorkspaceMutatedEvent,
} from '../bot-desktop-bridge.ts';
import {
  ChatApiError,
  clearChatSessionState,
  parseRetryAfterSeconds,
  syncChatSessionScope,
  translateChatMessage,
} from '../chat/chat-client.ts';
import {Persistence} from '../persistence.ts';
import {seed} from '../seed.fixture.ts';
import {
  createWorkspaceMutationBus,
  type VelaDesktopMutationWindow,
} from '../shared/mutation-events.ts';
import {
  BOT_AUTOMATION_PREAMBLE_LIMITS,
  DEFAULT_BOT_CORE_GRANTS,
  buildAutomationResultsPreamble,
  rankBotAutomations,
  type BotAutomation,
  type BotAutomationResultNote,
  type BotDecisionRecord,
  type BotInboxItem,
  type BotMeResponse,
  type BotPolicy,
  type BotProfile,
  type BotReviewThreadGroup,
} from '../bot-types.ts';
import {
  botPatchFromModelPickerChange,
  computePopoverHorizontalLayout,
  createSerialQueue,
  resolvePickerModelSelection,
  resolveQueuedBotModelPatch,
} from '../shared/provider-model-picker-state.ts';
import {
  LEGACY_SHELL_UNAVAILABLE_MESSAGE,
  WEB_UNAVAILABLE_MESSAGE,
  createBotDesktopClient,
  describeBotSchedulerState,
  type BotWindowLike,
} from '../shared/bot-desktop-client.ts';
import {
  BOTS_INVALIDATE_EVENT,
  BotsRequestError,
  appendBotChatMessage,
  createBotAutomation,
  createBotRun,
  createBotsSummaryStore,
  dispatchBotsInvalidate,
  fetchBotInbox,
  fetchBotTakeoverAccounts,
  generateBotOperationId,
  listBotDecisions,
  listBotDocumentHistory,
  markBotAutomationResultsRead,
  markBotInboxItem,
  patchBotDocument,
  resolveBotDecision,
  saveBotCoreGrants,
  saveBotTakeoverAccount,
  triggerBotTask,
  type BotsFetchLike,
  type BotsWindowLike,
} from '../shared/bots-client.ts';
import {
  BOTS_THREE_PANE_MIN_WIDTH,
  BOTS_TWO_PANE_MIN_WIDTH,
  LOOK_AROUND_EVERY_OPTIONS,
  adoptServerBotDocument,
  buildBotPriorMessages,
  clampIntervalMinutes,
  computeSimpleLineDiff,
  createBotDocDraftsState,
  describeAutomationSchedule,
  describeBotJobStatus,
  describeBotPlatform,
  describeBotRunState,
  describeBotTrigger,
  describeLookAroundEvery,
  describeProviderMcpSupport,
  describeTakeoverMode,
  describeUncoveredScopeItem,
  enqueueBotTurn,
  estimateBotsViewportLayout,
  extractProfileHintEntries,
  filterReviewGroups,
  filterVisibleApprovedAccountIds,
  formatPrepaidBalanceLabel,
  isPolicyNarrowingOnly,
  listNewlyApprovedAccountIds,
  providerSupportsCoreMcp,
  providerSupportsHostMcp,
  reconcileBotDocDrafts,
  removeQueuedBotTurn,
  requiresConsentConfirmation,
  resolveActiveDrawerForLayout,
  resolveBotsLayoutMode,
  resolveUsageHealthTone,
  resolveVisibleReviewItems,
  shiftQueuedBotTurn,
} from './bots-layout.ts';
import {
  computeNeedsYouCounts,
  crmReviewCardKey,
  extractReplyDraftView,
  formatDecisionView,
  mergeInboxPages,
  mergeNeedsYouItems,
} from './needs-you-helpers.ts';

class EventMockWindow implements BotsWindowLike, BotWindowLike {
  tradeKitDesktop?: {bot?: unknown};
  private listeners = new Map<string, Set<(event: Event) => void>>();

  constructor(bot?: unknown) {
    if (bot !== undefined) this.tradeKitDesktop = {bot};
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: Event): boolean {
    for (const listener of [...(this.listeners.get(event.type) ?? [])]) {
      listener(event);
    }
    return true;
  }

  dispatch(type: string): void {
    this.dispatchEvent(new Event(type));
  }
}

function makePolicy(overrides?: Partial<BotPolicy>): BotPolicy {
  return {
    kind: 'crm_daily',
    enabled: false,
    localTime: '12:00',
    timeZone: 'Asia/Shanghai',
    nextDueAt: null,
    version: 1,
    approvedAccounts: [{accountId: 'acc-1', aclEpoch: 2}],
    attachmentMode: 'off',
    allowedDevices: [],
    dailyCap: 15,
    updatedAt: '2026-12-19T08:00:00.000Z',
    ...overrides,
  };
}

function makeMeResponse(overrides?: Partial<BotMeResponse>): BotMeResponse {
  return {
    policy: makePolicy(),
    ownAccounts: [
      {
        id: 'acc-1',
        platform: 'whatsapp',
        label: '业务主力号',
        displayPhone: '+86 13800001111',
        status: 'active',
        aclEpoch: 2,
        approved: true,
        approvalStale: false,
      },
    ],
    recentRuns: [],
    activeRun: null,
    pendingReviewCount: 3,
    quota: {
      workspaceUsed: 12,
      workspaceLimit: 200,
      personalAutoUsed: 2,
      personalAutoLimit: 15,
      dayKey: '2026-12-19',
    },
    killSwitch: {disabled: false, reason: ''},
    missedSlotNotice: null,
    serverNow: '2026-12-19T10:00:00.000Z',
    schemaVersion: 'crm-local-v2',
    ...overrides,
  };
}

test('resolveBotsLayoutMode enforces exact ±1px container breakpoints (1125/1126 and 812/813)', () => {
  assert.equal(BOTS_THREE_PANE_MIN_WIDTH, 1126);
  assert.equal(BOTS_TWO_PANE_MIN_WIDTH, 813);

  assert.equal(resolveBotsLayoutMode(1126), 'three-pane');
  assert.equal(resolveBotsLayoutMode(1125), 'two-pane-drawer');
  assert.equal(resolveBotsLayoutMode(813), 'two-pane-drawer');
  assert.equal(resolveBotsLayoutMode(812), 'single-column');
  assert.equal(resolveBotsLayoutMode(0), 'single-column');
  assert.equal(resolveBotsLayoutMode(Number.NaN), 'single-column');
});

test('estimateBotsViewportLayout matches B7 width budgets across 1440, 1366, 1280, 1024, 760, and 390', () => {
  const desktop1440 = estimateBotsViewportLayout({viewportWidthPx: 1440, sidebarCollapsed: false});
  assert.deepEqual(desktop1440, {containerWidthPx: 1216, mode: 'three-pane', centerWidthPx: 650});

  const desktop1366 = estimateBotsViewportLayout({viewportWidthPx: 1366, sidebarCollapsed: false});
  assert.deepEqual(desktop1366, {containerWidthPx: 1142, mode: 'three-pane', centerWidthPx: 576});

  const desktop1280Collapsed = estimateBotsViewportLayout({viewportWidthPx: 1280, sidebarCollapsed: true});
  assert.deepEqual(desktop1280Collapsed, {containerWidthPx: 1226, mode: 'three-pane', centerWidthPx: 660});

  const desktop1280Expanded = estimateBotsViewportLayout({viewportWidthPx: 1280, sidebarCollapsed: false});
  assert.deepEqual(desktop1280Expanded, {containerWidthPx: 1056, mode: 'two-pane-drawer', centerWidthPx: 803});

  const tablet1024Collapsed = estimateBotsViewportLayout({viewportWidthPx: 1024, sidebarCollapsed: true});
  assert.deepEqual(tablet1024Collapsed, {containerWidthPx: 970, mode: 'two-pane-drawer', centerWidthPx: 717});

  const tablet1024Expanded = estimateBotsViewportLayout({viewportWidthPx: 1024, sidebarCollapsed: false});
  assert.deepEqual(tablet1024Expanded, {containerWidthPx: 800, mode: 'single-column', centerWidthPx: 768});

  const narrow760 = estimateBotsViewportLayout({viewportWidthPx: 760, sidebarCollapsed: false});
  assert.deepEqual(narrow760, {containerWidthPx: 760, mode: 'single-column', centerWidthPx: 736});

  const mobile390 = estimateBotsViewportLayout({viewportWidthPx: 390, sidebarCollapsed: false});
  assert.deepEqual(mobile390, {containerWidthPx: 390, mode: 'single-column', centerWidthPx: 366});

  assert.equal(resolveActiveDrawerForLayout('three-pane', 'right'), 'none');
  assert.equal(resolveActiveDrawerForLayout('two-pane-drawer', 'left'), 'none');
  assert.equal(resolveActiveDrawerForLayout('two-pane-drawer', 'right'), 'right');
  assert.equal(resolveActiveDrawerForLayout('single-column', 'left'), 'left');
});

test('consent confirmation and Web narrowing policy rules enforce desktop confirmation for scope expansion', () => {
  const base = makePolicy({
    enabled: false,
    localTime: '12:00',
    approvedAccounts: [{accountId: 'acc-1', aclEpoch: 2}],
    attachmentMode: 'off',
  });

  // First-time enabling schedule requires informed consent.
  assert.equal(
    requiresConsentConfirmation(base, {enabled: true, accountIds: ['acc-1'], attachmentMode: 'off'}),
    true,
  );
  // Adding a new account requires informed consent.
  assert.equal(
    requiresConsentConfirmation(base, {enabled: false, accountIds: ['acc-1', 'acc-2'], attachmentMode: 'off'}),
    true,
  );
  assert.deepEqual(listNewlyApprovedAccountIds(base, ['acc-1', 'acc-2']), ['acc-2']);

  // Enabling attachment parsing requires informed consent.
  assert.equal(
    requiresConsentConfirmation(base, {enabled: false, accountIds: ['acc-1'], attachmentMode: 'authorized'}),
    true,
  );

  // Removing an account or pausing schedule is narrowing-only (allowed on Web without re-consent).
  const activePolicy = makePolicy({
    enabled: true,
    localTime: '12:00',
    approvedAccounts: [
      {accountId: 'acc-1', aclEpoch: 2},
      {accountId: 'acc-2', aclEpoch: 1},
    ],
    attachmentMode: 'authorized',
  });
  assert.equal(
    requiresConsentConfirmation(activePolicy, {enabled: false, accountIds: ['acc-1'], attachmentMode: 'off'}),
    false,
  );
  assert.equal(
    isPolicyNarrowingOnly(activePolicy, {
      enabled: false,
      localTime: '12:00',
      accountIds: ['acc-1'],
      attachmentMode: 'off',
    }),
    true,
  );
  // Changing schedule time is never pure narrowing (server requires desktop device proof).
  assert.equal(
    isPolicyNarrowingOnly(activePolicy, {
      enabled: true,
      localTime: '14:30',
      accountIds: ['acc-1', 'acc-2'],
      attachmentMode: 'authorized',
    }),
    false,
  );
  assert.equal(
    isPolicyNarrowingOnly(base, {
      enabled: false,
      localTime: '14:30',
      accountIds: ['acc-1'],
      attachmentMode: 'off',
    }),
    false,
  );
  // Ghost approved accounts (transferred away and missing from ownAccounts) are stripped before submit.
  assert.deepEqual(
    filterVisibleApprovedAccountIds(
      [{accountId: 'acc-1'}, {accountId: 'acc-transferred-away'}],
      [{id: 'acc-1'}, {id: 'acc-3'}],
    ),
    ['acc-1'],
  );
});

test('botsSummaryStore never fetches in openAccess/clientMode, zeroes on session switch, and refreshes on invalidate', async () => {
  const mockWin = new EventMockWindow();
  let fetchCalls = 0;
  let currentCount = 4;

  const mockFetch: BotsFetchLike = async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify(makeMeResponse({pendingReviewCount: currentCount})), {
      status: 200,
      headers: {'Content-Type': 'application/json'},
    });
  };

  const store = createBotsSummaryStore({
    fetchImpl: mockFetch,
    getWindow: () => mockWin,
  });

  // Disabled retainer (openAccess or clientMode) must never fetch.
  const releaseBlocked = store.retain({enabled: false, userKey: 'member-1'});
  await new Promise(r => setTimeout(r, 10));
  assert.equal(fetchCalls, 0);
  assert.equal(store.getSnapshot().pendingReviewCount, 0);
  releaseBlocked();

  // Normal authenticated member retains and loads badge count.
  const releaseA = store.retain({enabled: true, userKey: 'member-a'});
  await new Promise(r => setTimeout(r, 15));
  assert.equal(fetchCalls, 1);
  assert.equal(store.getSnapshot().pendingReviewCount, 4);

  // Cross-page invalidation triggers smooth refresh.
  currentCount = 2;
  dispatchBotsInvalidate('crm-store', mockWin);
  await new Promise(r => setTimeout(r, 15));
  assert.equal(fetchCalls, 2);
  assert.equal(store.getSnapshot().pendingReviewCount, 2);

  // Session expired immediately zeroes badge count.
  mockWin.dispatch('trade-kit-session-expired');
  assert.equal(store.getSnapshot().pendingReviewCount, 0);
  assert.equal(store.getSnapshot().loaded, false);

  // Re-fetch and test session changed also immediately zeroes.
  await store.refresh();
  assert.equal(store.getSnapshot().pendingReviewCount, 2);
  mockWin.dispatch('trade-kit-session-changed');
  assert.equal(store.getSnapshot().pendingReviewCount, 0);

  // Releasing last active retainer clears state.
  releaseA();
  assert.equal(store.getSnapshot().pendingReviewCount, 0);
  store.dispose();
});

test('bot-desktop-client handles Wave 2 optional bridge methods across Desktop, legacy shell, and Web', async () => {
  // 1. Web (no bridge) degrades gracefully without throwing.
  const webClient = createBotDesktopClient({getWindow: () => new EventMockWindow()});
  assert.equal(webClient.hasSchedulerSupport(), false);
  const webBind = await webClient.bindServerDevice();
  assert.equal(webBind.ok, false);
  assert.equal(webBind.error, WEB_UNAVAILABLE_MESSAGE);
  const webSave = await webClient.savePolicyWithDevice({expectedVersion: 1});
  assert.equal(webSave.ok, false);
  const webTrigger = await webClient.triggerOwnRun({operationId: 'op:12345678', kind: 'crm_daily'});
  assert.equal(webTrigger.ok, false);
  assert.equal((await webClient.getSchedulerStatus()).available, false);
  assert.equal((await webClient.setSchedulerPaused(true)).available, false);
  const file = new File(['test'], 'fixture.txt');
  assert.equal(webClient.getPathForFile(file), '');
  assert.equal((await webClient.readChatAttachments([])).error, WEB_UNAVAILABLE_MESSAGE);
  webClient.dispose();

  // 2. Legacy PR-B1 desktop bridge (missing Wave 2 optional methods) degrades gracefully.
  const baseStatus: BotDesktopStatus = {
    ...idleBotDesktopStatus(1),
    available: true,
    cliState: 'ready',
    deviceBound: true,
  };
  const legacyBridge: BotDesktopBridge = {
    async getStatus() { return baseStatus; },
    async checkCli() { return baseStatus; },
    async setDefaultEffort() { return baseStatus; },
    async startSmokeTest() {
      return {
        ok: true,
        runId: 'r1',
        phase: 'completed',
        durationMs: 10,
        timings: {resolveMs: 1, startupMs: 2, totalMs: 10},
        output: {ok: true, summary: 'ok', proposedStage: null, riskCount: 0},
        error: '',
      };
    },
    async cancelRun() { return {ok: true, cancelled: true}; },
    async revokeDevice() { return baseStatus; },
    onStatus() { return () => {}; },
    onProgress() { return () => {}; },
  };
  const legacyClient = createBotDesktopClient({getWindow: () => new EventMockWindow(legacyBridge)});
  assert.equal(legacyClient.isDesktopAvailable(), true);
  assert.equal(legacyClient.hasSchedulerSupport(), false);
  const legacyBind = await legacyClient.bindServerDevice();
  assert.equal(legacyBind.ok, false);
  assert.equal(legacyBind.error, LEGACY_SHELL_UNAVAILABLE_MESSAGE);
  assert.equal((await legacyClient.getSchedulerStatus()).available, false);
  assert.equal(legacyClient.getPathForFile(file), '');
  assert.equal((await legacyClient.readChatAttachments([])).error, LEGACY_SHELL_UNAVAILABLE_MESSAGE);
  legacyClient.dispose();

  const filesBridge: BotDesktopBridge = {
    ...legacyBridge,
    getPathForFile: selected => selected === file ? '/fixture.txt' : '',
    async readChatAttachments(paths) {
      assert.deepEqual(paths, ['/fixture.txt']);
      return {ok: true, attachments: [{name: file.name, path: paths[0], size: file.size, mimeType: 'text/plain'}]};
    },
  };
  const filesClient = createBotDesktopClient({getWindow: () => new EventMockWindow(filesBridge)});
  const read = await filesClient.readChatAttachments([filesClient.getPathForFile(file)]);
  assert.equal(read.attachments[0].name, file.name);
  filesClient.dispose();

  // 3. Wave 2 full desktop bridge supports bind, savePolicyWithDevice, triggerOwnRun, pause, and resets on session switch.
  let schedulerState: BotDesktopSchedulerStatus = {
    ...idleBotSchedulerStatus(),
    available: true,
    serverBound: true,
    deviceId: 'dev-1',
    state: 'idle',
  };
  let schedulerListener: ((s: BotDesktopSchedulerStatus) => void) | null = null;
  let schedulerUnsubCount = 0;

  const wave2Bridge: BotDesktopBridge = {
    ...legacyBridge,
    async bindServerDevice() {
      return {ok: true, deviceId: 'dev-1', fingerprintShort: 'abcd1234'};
    },
    async savePolicyWithDevice(patch) {
      return {ok: true, policy: makePolicy({version: Number(patch.expectedVersion ?? 1) + 1, enabled: true})};
    },
    async triggerOwnRun() {
      return {ok: true, runId: 'run-new', deduplicated: false};
    },
    async getSchedulerStatus() {
      return schedulerState;
    },
    async setSchedulerPaused(paused) {
      schedulerState = {...schedulerState, paused};
      schedulerListener?.(schedulerState);
      return schedulerState;
    },
    onSchedulerStatus(cb) {
      schedulerListener = cb;
      return () => {
        schedulerUnsubCount += 1;
        if (schedulerListener === cb) schedulerListener = null;
      };
    },
  };

  const mockWin = new EventMockWindow(wave2Bridge);
  const client = createBotDesktopClient({getWindow: () => mockWin});
  const unsub = client.subscribe(() => {});
  assert.equal(client.hasSchedulerSupport(), true);

  const sched = await client.getSchedulerStatus();
  assert.equal(sched.serverBound, true);
  assert.equal(client.getSnapshot().scheduler.deviceId, 'dev-1');

  const paused = await client.setSchedulerPaused(true);
  assert.equal(paused.paused, true);
  assert.equal(describeBotSchedulerState(paused.state, paused.paused).label, '队列已暂停');

  const saved = await client.savePolicyWithDevice({expectedVersion: 1, enabled: true, desktopConfirmed: true});
  assert.equal(saved.ok, true);

  const triggered = await client.triggerOwnRun({operationId: generateBotOperationId('test'), kind: 'crm_daily'});
  assert.equal(triggered.ok, true);
  assert.equal(triggered.runId, 'run-new');

  // Session switch resets scheduler state and unsubscribes.
  mockWin.dispatch('trade-kit-session-changed');
  assert.equal(client.getSnapshot().scheduler.available, false);
  assert.equal(client.getSnapshot().scheduler.deviceId, null);
  assert.equal(schedulerUnsubCount, 1);

  unsub();
  client.dispose();
});

test('review group filtering, projection, and plain Chinese helpers work reliably', () => {
  const groups: BotReviewThreadGroup[] = [
    {
      groupKey: 'g-1',
      accountId: 'acc-1',
      platform: 'whatsapp',
      threadId: 'th-1',
      customerId: 'cus-1',
      customerName: '越南光辉新能源有限公司（超长客户名称测试）',
      peerName: 'Nguyen Van A',
      bindingEpoch: 1,
      latestAt: '2026-12-19T09:00:00.000Z',
      pendingCount: 1,
      items: [
        {
          id: 'item-1',
          kind: 'tag_suggestion',
          sourceOrigin: 'desktop_scheduled',
          sourceLabel: '本机提交，待核对',
          jobId: 'job-1',
          accountId: 'acc-1',
          platform: 'whatsapp',
          threadId: 'th-1',
          customerId: 'cus-1',
          customerName: '越南光辉新能源有限公司（超长客户名称测试）',
          peerName: 'Nguyen Van A',
          bindingEpoch: 1,
          evidenceVersion: 'ev-1',
          createdAt: '2026-12-19T09:00:00.000Z',
          tagSuggestion: {
            id: 'sug-1',
            accountId: 'acc-1',
            entityType: 'customer',
            entityId: 'cus-1',
            tagId: 'concern:price',
            dedupeKey: 'k-1',
            evidenceVersion: 'ev-1',
            status: 'pending',
            evidenceRefs: [],
            payload: {
              reason: '客户明确询问 FOB 价格折扣',
              quote: 'Can we get 5% discount for 500pcs JA-580W?',
              location: '第 12 条消息',
              tagLabel: '价格',
              dimension: 'concern',
            },
          },
          uncoveredScope: ['attachments_disabled'],
        },
      ],
    },
  ];

  assert.equal(filterReviewGroups(groups, '').length, 1);
  assert.equal(filterReviewGroups(groups, '光辉').length, 1);
  assert.equal(filterReviewGroups(groups, '价格').length, 1);
  assert.equal(filterReviewGroups(groups, '不存在的词').length, 0);

  assert.equal(resolveVisibleReviewItems(groups, [], 'g-1').length, 1);
  assert.equal(resolveVisibleReviewItems(groups, [], null).length, 1);
  assert.equal(resolveVisibleReviewItems(groups, [], 'missing').length, 0);

  assert.equal(describeBotPlatform('zalo'), 'Zalo');
  assert.equal(describeBotTrigger('scheduled'), '每日定时整理');
  assert.equal(describeBotRunState('expired').label, '跨日未运行');
  assert.equal(describeBotJobStatus('skipped_up_to_date').label, '无新变化');
  assert.equal(describeUncoveredScopeItem('attachments_disabled'), '附件解析未开启，对话中的文件未纳入分析');
  assert.deepEqual(
    extractProfileHintEntries({needs: '580W 双玻组件', cityPort: '胡志明港'}),
    [
      {key: 'needs', label: '客户需求', value: '580W 双玻组件'},
      {key: 'cityPort', label: '城市或港口', value: '胡志明港'},
    ],
  );
});

test('Orca-aligned Bots workbench role/privacy gates, cross-page invalidation, untrusted text safety, and zero Emoji hold', () => {
  const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  const files = [
    'src/shared/bots-client.ts',
    'src/shared/bot-desktop-client.ts',
    'src/shared/crm-store.tsx',
    'src/app/navigation.ts',
    'src/app/OrderSidebar.tsx',
    'src/app/Settings.tsx',
    'src/App.tsx',
    'src/overview/OverviewPage.tsx',
    'src/bots/bots-layout.ts',
    'src/bots/needs-you-helpers.ts',
    'src/bots/NeedsYou.tsx',
    'src/bots/BotsPage.tsx',
    'src/bots/BotSettingsView.tsx',
    'src/bots/ProviderAccountsSettings.tsx',
    'src/bots/McpServersSettings.tsx',
    'src/styles/theme/bots.css',
  ];

  for (const relPath of files) {
    const content = readFileSync(join(process.cwd(), relPath), 'utf8');
    assert.equal(emojiRegex.test(content), false, `Found disallowed emoji in ${relPath}`);
  }

  // Untrusted text guard: never use dangerouslySetInnerHTML in Bots UI.
  for (const relPath of [
    'src/bots/NeedsYou.tsx',
    'src/bots/BotsPage.tsx',
    'src/bots/BotSettingsView.tsx',
    'src/bots/ProviderAccountsSettings.tsx',
    'src/bots/McpServersSettings.tsx',
  ]) {
    const content = readFileSync(join(process.cwd(), relPath), 'utf8');
    assert.equal(content.includes('dangerouslySetInnerHTML'), false, `Found dangerouslySetInnerHTML in ${relPath}`);
  }

  // Route, Settings, Sidebar, Overview, and CRM invalidation wiring checks.
  const appSource = readFileSync(join(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.match(appSource, /path="\/bots"[\s\S]*openAccess\s*\|\|\s*clientMode\s*\?\s*<Navigate to="\/" replace\/>/);
  assert.match(appSource, /path="\/bots\/\*"[\s\S]*openAccess\s*\|\|\s*clientMode\s*\?\s*<Navigate to="\/" replace\/>/);

  const settingsSource = readFileSync(join(process.cwd(), 'src/app/Settings.tsx'), 'utf8');
  assert.match(settingsSource, /\{allowAi\s*&&[\s\S]*<ProviderAccountsSettings[\s\S]*<McpServersSettings/);

  const crmStoreSource = readFileSync(join(process.cwd(), 'src/shared/crm-store.tsx'), 'utf8');
  assert.ok(crmStoreSource.includes(BOTS_INVALIDATE_EVENT) || crmStoreSource.includes('BOTS_INVALIDATE_EVENT'));
  assert.ok(crmStoreSource.includes('dispatchBotsInvalidate'));

  const overviewSource = readFileSync(join(process.cwd(), 'src/overview/OverviewPage.tsx'), 'utf8');
  assert.match(overviewSource, /botsAllowed\s*&&\s*pendingBotReviewCount\s*>\s*0/);
  assert.ok(overviewSource.includes('to="/bots"'));
});

test('buildAutomationResultsPreamble sorts oldest-first, skips running/read, and enforces per-result & total caps', () => {
  const longText = '外贸询盘更新'.repeat(120);
  const notes: BotAutomationResultNote[] = [
    {
      automationId: 'a-read',
      automationName: '已读任务',
      botName: 'CRM 助手',
      runId: 'r-read',
      trigger: 'schedule',
      outcome: 'finished',
      result: '已经读取',
      at: '2026-12-20T01:00:00.000Z',
      readWith: 'msg-user-1',
    },
    {
      automationId: 'a-run',
      automationName: '运行中任务',
      botName: 'CRM 助手',
      runId: 'r-run',
      trigger: 'manual',
      outcome: 'running',
      result: '还在跑',
      at: '2026-12-20T02:00:00.000Z',
    },
    {
      automationId: 'a-late',
      automationName: '午间巡检',
      botName: 'CRM 助手',
      runId: 'r-late',
      trigger: 'schedule',
      outcome: 'finished',
      result: longText,
      at: '2026-12-20T04:00:00.000Z',
    },
    {
      automationId: 'a-early',
      automationName: '早间整理',
      botName: 'CRM 助手',
      runId: 'r-early',
      trigger: 'schedule',
      outcome: 'failed',
      result: '接口超时',
      at: '2026-12-20T00:30:00.000Z',
    },
  ];

  const preamble = buildAutomationResultsPreamble(notes);
  assert.ok(preamble.includes('早间整理（未能完成）：接口超时'));
  assert.ok(preamble.includes('午间巡检（已完成）：'));
  assert.equal(preamble.includes('已读任务'), false);
  assert.equal(preamble.includes('运行中任务'), false);
  assert.ok(preamble.indexOf('早间整理') < preamble.indexOf('午间巡检'));
  assert.ok(preamble.length <= BOT_AUTOMATION_PREAMBLE_LIMITS.total);
  // Long result is truncated to ~400 chars with ellipsis
  const lateLine = preamble.split('\n').find(l => l.includes('午间巡检')) ?? '';
  assert.ok(lateLine.endsWith('…') || lateLine.endsWith('…]'));
  assert.ok(lateLine.length < 440);
});

test('rankBotAutomations orders failed -> running -> soonest daily -> manual -> paused', () => {
  const base = {
    botId: 'bot-1',
    prompt: '',
    kind: 'custom_prompt' as const,
    lastRunAt: null,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
  };
  const items: BotAutomation[] = [
    {...base, id: 'paused', name: '已暂停', scheduleKind: 'daily', localTime: '08:00', enabled: false, lastStatus: ''},
    {...base, id: 'manual', name: '手动任务', scheduleKind: 'manual', localTime: '12:00', enabled: true, lastStatus: ''},
    {...base, id: 'daily-late', name: '下午整理', scheduleKind: 'daily', localTime: '18:00', enabled: true, lastStatus: ''},
    {...base, id: 'running', name: '运行中', scheduleKind: 'daily', localTime: '20:00', enabled: true, running: true, lastStatus: ''},
    {...base, id: 'daily-early', name: '早间整理', scheduleKind: 'daily', localTime: '09:00', enabled: true, lastStatus: ''},
    {...base, id: 'failed', name: '失败任务', scheduleKind: 'daily', localTime: '15:00', enabled: true, lastStatus: '未能完成'},
  ];

  const ranked = rankBotAutomations(items);
  assert.deepEqual(
    ranked.map(a => a.id),
    ['failed', 'running', 'daily-early', 'daily-late', 'manual', 'paused'],
  );
});

test('bots-client sends autoSyncUnbound, automation_result messages, and mark-automation-read requests', async () => {
  const calls: {url: string; method?: string; body?: unknown}[] = [];
  const mockFetch: BotsFetchLike = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({
      url,
      method: init?.method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (url.endsWith('/runs')) {
      return new Response(JSON.stringify({run: {id: 'run-1'}, deduplicated: false}), {status: 200});
    }
    if (url.endsWith('/messages')) {
      return new Response(JSON.stringify({message: {id: 'msg-1'}, chat: {id: 'chat-1'}}), {status: 200});
    }
    return new Response(JSON.stringify({ok: true}), {status: 200});
  };

  await createBotRun(
    {operationId: 'op:12345678', kind: 'crm_daily', autoSyncUnbound: true, automationId: 'auto-1'},
    undefined,
    mockFetch,
  );
  await appendBotChatMessage(
    'chat-1',
    {
      role: 'automation_result',
      content: '已整理 3 位客户',
      status: 'done',
      automationResult: {
        automationId: 'auto-1',
        automationName: '每日 CRM',
        botName: 'CRM 助手',
        runId: 'run-1',
        trigger: 'manual',
        outcome: 'finished',
        result: '已整理 3 位客户',
        at: '2026-12-20T04:00:00.000Z',
      },
    },
    undefined,
    mockFetch,
  );
  await markBotAutomationResultsRead('chat-1', ['msg-1'], 'msg-user-2', undefined, mockFetch);

  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, '/api/bots/runs');
  assert.equal((calls[0].body as {autoSyncUnbound?: boolean}).autoSyncUnbound, true);
  assert.equal((calls[0].body as {automationId?: string}).automationId, 'auto-1');
  assert.equal(calls[1].url, '/api/bots/chats/chat-1/messages');
  assert.equal((calls[1].body as {role?: string}).role, 'automation_result');
  assert.equal(calls[2].url, '/api/bots/chats/chat-1/mark-automation-read');
  assert.deepEqual(calls[2].body, {messageIds: ['msg-1'], readWith: 'msg-user-2'});

  assert.equal(resolveUsageHealthTone(85), 'healthy');
  assert.equal(resolveUsageHealthTone(25), 'warning');
  assert.equal(resolveUsageHealthTone(8), 'urgent');
  assert.equal(
    formatPrepaidBalanceLabel({status: 'ok', prepaidBalances: [{currencyCode: 'CNY', total: 42.5}]}),
    '余额 ¥42.50',
  );
});

test('providerSupportsHostMcp covers CLI MCP providers, vela-core covers all 7, and buildBotPriorMessages extracts recent 16 completed turns', () => {
  assert.equal(providerSupportsHostMcp('codex'), true);
  assert.equal(providerSupportsHostMcp('claude'), true);
  assert.equal(providerSupportsHostMcp('antigravity'), true);
  assert.equal(providerSupportsHostMcp('workbuddy'), true);
  assert.equal(providerSupportsHostMcp('kimi'), true);
  assert.equal(providerSupportsHostMcp('deepseek'), false);
  assert.equal(providerSupportsHostMcp('glm'), false);
  for (const pid of ['codex', 'claude', 'antigravity', 'workbuddy', 'kimi', 'deepseek', 'glm'] as const) {
    assert.equal(providerSupportsCoreMcp(pid), true);
  }
  assert.equal(describeProviderMcpSupport('deepseek').coreMcpLabel, 'API 工具循环');
  assert.equal(describeProviderMcpSupport('codex').coreMcpLabel, '原生 MCP 通道');

  const history = [
    {role: 'system' as const, content: 'switched account', status: 'done' as const},
    {role: 'automation_result' as const, content: 'auto note', status: 'done' as const},
    ...Array.from({length: 20}, (_, idx) => ({
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `msg-${idx + 1}`,
      status: 'done' as const,
    })),
    {role: 'assistant' as const, content: 'failed turn', status: 'error' as const},
    {role: 'user' as const, content: '   ', status: 'done' as const},
  ];
  const prior = buildBotPriorMessages(history, 16);
  assert.equal(prior.length, 16);
  assert.deepEqual(prior[0], {role: 'user', content: 'msg-5'});
  assert.deepEqual(prior[15], {role: 'assistant', content: 'msg-20'});

  const botsPageSource = readFileSync(join(process.cwd(), 'src/bots/BotsPage.tsx'), 'utf8');
  assert.ok(botsPageSource.includes('buildBotPriorMessages(chatMsgs, 16)'));
  assert.ok(botsPageSource.includes('...(priorMessages.length > 0 ? {priorMessages} : {})'));
  assert.ok(botsPageSource.includes('useCoreMcp: Boolean(bot.coreGrants?.enabled)'));
  assert.ok(botsPageSource.includes('enabledSkillIds: bot.enabledSkillIds ?? []'));
  assert.ok(botsPageSource.includes('workspacePath: bot.workspacePath ?? null'));
  assert.ok(botsPageSource.includes('expectedDocRevision: bot.docRevision'));
  assert.ok(botsPageSource.includes('expectedScopeVersion: bot.scopeVersion'));
  assert.ok(botsPageSource.includes('<NeedsYou'));
  assert.ok(botsPageSource.includes('onBotNotificationClick'));
  assert.ok(botsPageSource.includes('value="interval"'));
  assert.ok(botsPageSource.includes('syncCrmPolicyWithDeviceIfNeeded'));
  assert.ok(botsPageSource.includes('botDesktopClient.savePolicyWithDevice'));

  const settingsSource = readFileSync(join(process.cwd(), 'src/bots/BotSettingsView.tsx'), 'utf8');
  assert.ok(settingsSource.includes('desktopConfirmed || (!isStandalone && timeChanged && desktopReady)'));
  assert.ok(settingsSource.includes("me.policy.timeZone === 'Asia/Shanghai' ? '北京时间' : me.policy.timeZone"));
});

test('NeedsYou helpers merge reply drafts, Bot decisions, order prefills, and enforce dedupe & category counts', () => {
  const inboxItems: BotInboxItem[] = [
    {
      key: 'reply_reminder:rem-1',
      sourceKind: 'reply_reminder',
      sourceId: 'rem-1',
      subKind: 'reply_draft',
      sourceVersion: 'v2',
      botId: 'bot-1',
      severity: 'warn',
      priority: 10,
      title: '越南光辉新能源',
      summary: 'Thanks for your inquiry, we will send the updated FOB quote shortly.',
      occurredAt: '2026-12-20T09:00:00.000Z',
      expiresAt: null,
      readAt: null,
      evidenceRefs: [],
      meta: {
        customerName: '越南光辉新能源',
        peerName: 'Nguyen',
        platform: 'whatsapp',
        threadId: 'th-1',
        overdueMinutes: 14,
        draftText: 'Thanks for reaching out! Checking the 580W stock now.',
        zhReference: '感谢咨询，我们正在核对 580W 库存并尽快报价。',
        riskFlags: ['price', 'lead_time'],
      },
    },
    {
      key: 'decision:dec-1',
      sourceKind: 'decision',
      sourceId: 'dec-1',
      subKind: 'crm_propose',
      sourceVersion: '1',
      botId: 'bot-1',
      severity: 'info',
      priority: 20,
      title: '更新客户跟进与阶段',
      summary: '根据单聊记录建议推进商机',
      occurredAt: '2026-12-20T09:05:00.000Z',
      expiresAt: '2026-12-21T09:05:00.000Z',
      readAt: null,
      evidenceRefs: [],
      meta: {},
    },
    {
      key: 'order_prefill:run-extra',
      sourceKind: 'order_prefill',
      sourceId: 'run-extra',
      subKind: 'order_prefill',
      sourceVersion: '1',
      botId: 'bot-1',
      severity: 'info',
      priority: 30,
      title: '新报价预填',
      summary: '3 行组件询价',
      occurredAt: '2026-12-20T09:10:00.000Z',
      expiresAt: null,
      readAt: null,
      evidenceRefs: [],
      meta: {},
    },
  ];

  const decisions: BotDecisionRecord[] = [
    {
      id: 'dec-1',
      botId: 'bot-1',
      kind: 'crm_propose',
      state: 'pending',
      version: 2,
      reason: '客户确认要 500 套样品',
      payload: {
        changes: [
          {kind: 'followup', customerId: 'c1', customerName: '越南光辉', summary: '客户确认样品数量 500 套'},
          {kind: 'stage', customerId: 'c1', customerName: '越南光辉', stage: 'S3'},
        ],
        evidenceExcerpts: [{quote: 'Please quote 500pcs sample order'}],
      },
      sourceVersions: {},
      createdAt: '2026-12-20T09:05:00.000Z',
      expiresAt: '2026-12-21T09:05:00.000Z',
      decidedAt: null,
      receiptRef: null,
    },
    {
      id: 'dec-other-bot',
      botId: 'bot-2',
      kind: 'decision_propose',
      state: 'pending',
      version: 1,
      reason: '其他 Bot 的事项',
      payload: {topic: '不应混入'},
      sourceVersions: {},
      createdAt: '2026-12-20T09:06:00.000Z',
      expiresAt: '2026-12-21T09:06:00.000Z',
      decidedAt: null,
      receiptRef: null,
    },
  ];

  const merged = mergeNeedsYouItems({
    botId: 'bot-1',
    inboxItems,
    decisions,
    prefills: [],
    dismissedKeys: new Set(),
  });

  assert.equal(merged.replyDrafts.length, 1);
  assert.equal(merged.replyDrafts[0].overdueLabel, '已超时 14 分钟');
  assert.equal(merged.replyDrafts[0].zhReference, '感谢咨询，我们正在核对 580W 库存并尽快报价。');
  assert.deepEqual(merged.replyDrafts[0].riskLabels, ['涉及报价或折扣', '涉及交期承诺']);

  // dec-1 is merged once (not duplicated with inbox decision item), dec-other-bot is excluded
  assert.equal(merged.decisionViews.length, 1);
  assert.equal(merged.decisionViews[0].id, 'dec-1');
  assert.equal(merged.decisionViews[0].lines.length, 2);
  assert.equal(merged.decisionViews[0].evidenceQuotes[0], 'Please quote 500pcs sample order');
  assert.equal(merged.extraPrefillItems.length, 1);

  const counts = computeNeedsYouCounts({
    reviewItems: [],
    silentHints: [],
    prefills: [],
    extraPrefillItems: merged.extraPrefillItems,
    replyDrafts: merged.replyDrafts,
    decisions: merged.decisionViews,
  });
  assert.deepEqual(counts, {all: 3, crm: 0, reply: 1, prefill: 1, decision: 1});

  // Dismissed keys hide resolved cards immediately
  const afterDismiss = mergeNeedsYouItems({
    botId: 'bot-1',
    inboxItems,
    decisions,
    prefills: [],
    dismissedKeys: new Set(['decision:dec-1', 'reply_reminder:rem-1']),
  });
  assert.equal(afterDismiss.replyDrafts.length, 0);
  assert.equal(afterDismiss.decisionViews.length, 0);

  const singleReply = extractReplyDraftView(inboxItems[0]);
  assert.equal(singleReply.platform, 'whatsapp');
  const decView = formatDecisionView(decisions[0], inboxItems[1]);
  assert.equal(decView.kindLabel, 'CRM 更新提案');

  const needsYouSource = readFileSync(join(process.cwd(), 'src/bots/NeedsYou.tsx'), 'utf8');
  assert.ok(needsYouSource.includes('if (busyKeys[cardKey]) return'));
  assert.ok(needsYouSource.includes('getStableOpId'));
  assert.ok(needsYouSource.includes('setCardErrors'));
});

test('Wave 2 bots-client endpoints handle documents 409 conflict, history, grants, decisions, inbox, tasks, takeover, and interval automations', async () => {
  const calls: {url: string; method?: string; body?: unknown}[] = [];
  const mockFetch: BotsFetchLike = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({
      url,
      method: init?.method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (url.includes('/documents/history')) {
      return new Response(
        JSON.stringify({entries: [{revision: 2, kind: 'memory', body: 'old', changedAt: '2026-12-20T00:00:00Z', reason: 'tidy', opId: 'op-1'}]}),
        {status: 200},
      );
    }
    if (url.endsWith('/documents')) {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (body.expectedDocRevision === 1) {
        return new Response(
          JSON.stringify({error: '文档版本已更新', docRevision: 3, currentBody: 'server latest'}),
          {status: 409},
        );
      }
      return new Response(JSON.stringify({bot: {id: 'b1', memory: body.body, docRevision: 4}, docRevision: 4}), {status: 200});
    }
    if (url.endsWith('/grants')) {
      return new Response(JSON.stringify({bot: {id: 'b1', scopeVersion: 2}, scopeVersion: 2}), {status: 200});
    }
    if (url.includes('/decisions/dec-1/resolve')) {
      return new Response(JSON.stringify({decision: {id: 'dec-1', state: 'applied'}, receiptRef: 'rcpt-1'}), {status: 200});
    }
    if (url.includes('/decisions')) {
      return new Response(JSON.stringify({decisions: []}), {status: 200});
    }
    if (url.endsWith('/inbox/mark')) {
      return new Response(JSON.stringify({ok: true}), {status: 200});
    }
    if (url.includes('/inbox')) {
      return new Response(JSON.stringify({items: [], totalPending: 0, counts: {crm: 0, prefill: 0, reply: 0, decision: 0}, nextCursor: null}), {status: 200});
    }
    if (url.endsWith('/tasks/trigger')) {
      return new Response(JSON.stringify({run: {id: 'tr-1', kind: 'tidy_up', state: 'waiting_device'}}), {status: 200});
    }
    if (url.endsWith('/takeover')) {
      return new Response(JSON.stringify({accounts: []}), {status: 200});
    }
    if (url.includes('/takeover/acc-1')) {
      return new Response(JSON.stringify({account: {accountId: 'acc-1', takeoverMode: 'draft_only', takeoverVersion: 2}}), {status: 200});
    }
    if (url.endsWith('/automations')) {
      return new Response(JSON.stringify({id: 'auto-1', scheduleKind: 'interval', intervalMinutes: 30}), {status: 200});
    }
    return new Response(JSON.stringify({ok: true}), {status: 200});
  };

  // 409 conflict carries docRevision and currentBody without throwing raw crash
  await assert.rejects(
    () =>
      patchBotDocument(
        'b1',
        {expectedDocRevision: 1, opId: 'op:12345678', kind: 'memory', body: 'my draft'},
        undefined,
        mockFetch,
      ),
    (err: unknown) => {
      assert.ok(err instanceof BotsRequestError);
      assert.equal(err.status, 409);
      assert.equal(err.docRevision, 3);
      assert.equal(err.currentBody, 'server latest');
      return true;
    },
  );

  const patched = await patchBotDocument(
    'b1',
    {expectedDocRevision: 3, opId: 'op:12345679', kind: 'memory', body: 'my draft'},
    undefined,
    mockFetch,
  );
  assert.equal(patched.docRevision, 4);

  const hist = await listBotDocumentHistory('b1', 'memory', undefined, mockFetch);
  assert.equal(hist.entries.length, 1);

  const grants = await saveBotCoreGrants(
    'b1',
    {expectedScopeVersion: 1, coreGrants: {...DEFAULT_BOT_CORE_GRANTS, enabled: true}},
    undefined,
    mockFetch,
  );
  assert.equal(grants.scopeVersion, 2);

  assert.deepEqual((await listBotDecisions('pending', undefined, mockFetch)).decisions, []);
  const resolved = await resolveBotDecision(
    'dec-1',
    {action: 'approve', expectedVersion: 1, opId: 'op:resolve1'},
    undefined,
    mockFetch,
  );
  assert.equal(resolved.receiptRef, 'rcpt-1');

  assert.equal((await fetchBotInbox({limit: 20}, undefined, mockFetch)).totalPending, 0);
  assert.equal(
    (await markBotInboxItem({sourceKind: 'reply_reminder', sourceKey: 'k1', sourceVersion: '1', read: true}, undefined, mockFetch)).ok,
    true,
  );

  const task = await triggerBotTask(
    {operationId: 'op:tidy1234', botId: 'b1', kind: 'tidy_up', force: true},
    undefined,
    mockFetch,
  );
  assert.equal(task.run.kind, 'tidy_up');

  assert.deepEqual((await fetchBotTakeoverAccounts(undefined, mockFetch)).accounts, []);
  const savedTakeover = await saveBotTakeoverAccount(
    'acc-1',
    {expectedVersion: 1, takeoverMode: 'draft_only', takeoverBotId: 'b1', takeoverPolicy: {delaySeconds: 600}},
    undefined,
    mockFetch,
  );
  assert.equal(savedTakeover.account.takeoverMode, 'draft_only');

  const auto = await createBotAutomation(
    'b1',
    {name: '每半小时巡检', prompt: '检查询盘', scheduleKind: 'interval', intervalMinutes: 30, runIfChanged: true},
    undefined,
    mockFetch,
  );
  assert.equal(auto.scheduleKind, 'interval');

  assert.equal(calls.some(c => c.url === '/api/bots/profiles/b1/documents/history?kind=memory'), true);
  assert.equal(calls.some(c => c.url === '/api/bots/decisions?status=pending'), true);
  assert.equal(calls.some(c => c.url === '/api/bots/inbox?limit=20'), true);
});

test('look-around options, interval clamping, takeover copy, and line diff helper work cleanly', () => {
  assert.deepEqual(
    LOOK_AROUND_EVERY_OPTIONS.map(o => o.value),
    ['10m', '15m', '30m', '2h', '4h', 'daily'],
  );
  assert.equal(describeLookAroundEvery('10m'), '每 10 分钟');
  assert.equal(clampIntervalMinutes(5), 10);
  assert.equal(clampIntervalMinutes(2000), 1440);
  assert.equal(clampIntervalMinutes(45), 45);
  assert.equal(describeAutomationSchedule({scheduleKind: 'interval', localTime: '12:00', intervalMinutes: 30}), '每 30 分钟');
  assert.equal(describeAutomationSchedule({scheduleKind: 'interval', localTime: '12:00', intervalMinutes: 120}), '每 2 小时');
  assert.equal(describeAutomationSchedule({scheduleKind: 'daily', localTime: '09:30', intervalMinutes: null}), '每天 09:30');
  assert.equal(describeAutomationSchedule({scheduleKind: 'manual', localTime: '12:00', intervalMinutes: null}), '手动');
  assert.equal(describeTakeoverMode('draft_only').label, '批量生成草稿待确认');
  assert.equal(describeTakeoverMode('auto_guarded').label, '浏览器自动化受控回复');
  assert.equal(describeTakeoverMode('auto_guarded', {deliveryChannel: 'official_api'}).label, '官方 API 受控回复');

  const diff = computeSimpleLineDiff('line1\nold\nline3', 'line1\nnew\nline3');
  assert.deepEqual(diff, [
    {type: 'same', text: 'line1'},
    {type: 'del', text: 'old'},
    {type: 'add', text: 'new'},
    {type: 'same', text: 'line3'},
  ]);
});

test('B03, B06, B09, B10: full decision visibility, doc draft preservation/adopt, inbox merge, and CRM key parity', () => {
  // B03: All 10 CRM changes visible, zero truncation
  const tenChanges = Array.from({length: 10}, (_, i) => ({
    kind: 'profile',
    customerId: `cus-${i + 1}`,
    needs: `需求 ${i + 1}`,
  }));
  const view10 = formatDecisionView({
    id: 'dec-10',
    botId: 'b1',
    kind: 'crm_propose',
    state: 'pending',
    version: 1,
    reason: '批量更新十个客户画像',
    payload: {changes: tenChanges},
    sourceVersions: {},
    createdAt: '2026-12-20T10:00:00.000Z',
    expiresAt: '2026-12-21T10:00:00.000Z',
    decidedAt: null,
    receiptRef: null,
  });
  assert.equal(view10.lines.length, 10);
  assert.equal(view10.detailsLoaded, true);
  assert.ok(view10.lines[9].detail.includes('cus-10'));

  // B03: memory_tidy exposes proposedMemory and diff against currentMemory
  const memView = formatDecisionView(
    {
      id: 'dec-mem',
      botId: 'b1',
      kind: 'memory_tidy',
      state: 'pending',
      version: 1,
      reason: '整理记忆',
      payload: {summary: '新增交期规则', memory: '旧规则\n常规交期 15 天', baseRevision: 2},
      sourceVersions: {},
      createdAt: '2026-12-20T10:00:00.000Z',
      expiresAt: '2026-12-21T10:00:00.000Z',
      decidedAt: null,
      receiptRef: null,
    },
    null,
    {currentMemory: '旧规则'},
  );
  assert.equal(memView.proposedMemory, '旧规则\n常规交期 15 天');
  assert.ok(memView.memoryDiff?.some(l => l.type === 'add' && l.text === '常规交期 15 天'));

  // B03: orders_prefill_request shows company name & threadId
  const prefillView = formatDecisionView(
    {
      id: 'dec-pre',
      botId: 'b1',
      kind: 'orders_prefill_request',
      state: 'pending',
      version: 1,
      reason: '客户要求报价单',
      payload: {companyId: 'co-1', threadId: 'th-9', reason: '客户要求正式报价'},
      sourceVersions: {},
      createdAt: '2026-12-20T10:00:00.000Z',
      expiresAt: '2026-12-21T10:00:00.000Z',
      decidedAt: null,
      receiptRef: null,
    },
    null,
    {companiesById: new Map([['co-1', '东明机电']])},
  );
  assert.ok(prefillView.lines.some(l => l.label === '归属公司' && l.detail === '东明机电'));
  assert.ok(prefillView.lines.some(l => l.label === '来源单聊' && l.detail === 'th-9'));

  // B03: Inbox-only fallback marks detailsLoaded=false so approval stays disabled
  const inboxItem = (id: string): BotInboxItem => ({
    key: `decision:${id}`,
    sourceKind: 'decision',
    sourceId: id,
    subKind: 'crm_propose',
    sourceVersion: '1',
    botId: 'b1',
    severity: 'info',
    priority: 20,
    title: 'CRM 更新提案',
    summary: '待核对',
    occurredAt: '2026-12-20T10:00:00.000Z',
    expiresAt: null,
    readAt: null,
    evidenceRefs: [],
    meta: {version: 1},
  });
  const mergedFallback = mergeNeedsYouItems({
    botId: 'b1',
    inboxItems: [inboxItem('dec-missing')],
    decisions: [],
    prefills: [],
    dismissedKeys: new Set(),
  });
  assert.equal(mergedFallback.decisionViews.length, 1);
  assert.equal(mergedFallback.decisionViews[0].detailsLoaded, false);

  // B06: Dirty MEMORY survives SOUL save and polling; adopt v2 advances baseRevision to 3
  const initial = createBotDocDraftsState({id: 'b1', soul: 'S1', memory: 'M1', docRevision: 1});
  const editedMem = {...initial, memoryDraft: 'M1-local-unsaved'};
  const afterSoulSave = reconcileBotDocDrafts(editedMem, {id: 'b1', soul: 'S2', memory: 'M1', docRevision: 2});
  assert.equal(afterSoulSave.soulDraft, 'S2');
  assert.equal(afterSoulSave.memoryDraft, 'M1-local-unsaved');
  const afterPolling = reconcileBotDocDrafts(afterSoulSave, {id: 'b1', soul: 'S2', memory: 'M-remote', docRevision: 3});
  assert.equal(afterPolling.memoryDraft, 'M1-local-unsaved');
  const adopted = adoptServerBotDocument(afterPolling, 'memory', 'M-remote', 3);
  assert.equal(adopted.memoryDraft, 'M-remote');
  assert.equal(adopted.memoryBase, 'M-remote');
  assert.equal(adopted.baseRevision, 3);

  // B09 & B10: mergeInboxPages deduplicates and crmReviewCardKey matches server inbox keys
  assert.equal(crmReviewCardKey({id: '1', kind: 'tag_suggestion'}), 'crm_suggestion:1');
  assert.equal(crmReviewCardKey({id: '2', kind: 'profile_hints'}), 'crm_job_item:2');
  assert.equal(mergeInboxPages([inboxItem('d1')], [inboxItem('d1'), inboxItem('d2')]).length, 2);
});

test('BotMarkdown parses headings, lists, code blocks, quotes, and tables safely without dangerouslySetInnerHTML', () => {
  const mdSource = readFileSync(join(process.cwd(), 'src/bots/BotMarkdown.tsx'), 'utf8');
  assert.equal(mdSource.includes('dangerouslySetInnerHTML'), false);
  const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  assert.equal(emojiRegex.test(mdSource), false);

  const botsPageSource = readFileSync(join(process.cwd(), 'src/bots/BotsPage.tsx'), 'utf8');
  assert.ok(botsPageSource.includes('<BotMarkdown content={msg.content}/>'));
  assert.ok(botsPageSource.includes('<BotMarkdown content={runningStreamText}/>'));
  assert.ok(botsPageSource.includes('rewindBotChatMessages'));
  assert.ok(botsPageSource.includes('回溯编辑'));
  assert.ok(botsPageSource.includes('重新生成'));
  assert.ok(botsPageSource.includes('引用回复'));
});

test('W4: BotsPage synchronous sendingRef lock, queue strip helpers, expectedProfileVersion, allowBrowserTools, and busy/cancelled guards', () => {
  let queues = {};
  queues = enqueueBotTurn(queues, {
    id: 'q-1',
    botId: 'b1',
    chatId: 'c1',
    prompt: '第一条追发',
    rawText: '第一条追发',
    attachments: [],
    createdAt: '2026-12-22T01:00:00Z',
  });
  queues = enqueueBotTurn(queues, {
    id: 'q-2',
    botId: 'b1',
    chatId: 'c1',
    prompt: '第二条追发',
    rawText: '第二条追发',
    attachments: [],
    createdAt: '2026-12-22T01:00:01Z',
  });
  queues = enqueueBotTurn(queues, {
    id: 'q-3',
    botId: 'b1',
    chatId: 'c1',
    prompt: '第三条追发',
    rawText: '第三条追发',
    attachments: [],
    createdAt: '2026-12-22T01:00:02Z',
  });

  // Single-item cancel removes only target item
  queues = removeQueuedBotTurn(queues, 'c1', 'q-2');
  const firstShift = shiftQueuedBotTurn(queues, 'c1');
  assert.equal(firstShift.head?.id, 'q-1');
  const secondShift = shiftQueuedBotTurn(firstShift.rest, 'c1');
  assert.equal(secondShift.head?.id, 'q-3');
  const emptyShift = shiftQueuedBotTurn(secondShift.rest, 'c1');
  assert.equal(emptyShift.head, null);
  assert.equal('c1' in emptyShift.rest, false);

  const botsPageSource = readFileSync(join(process.cwd(), 'src/bots/BotsPage.tsx'), 'utf8');
  assert.ok(botsPageSource.includes('sendingRef.current = true'));
  assert.ok(botsPageSource.includes('expectedProfileVersion: bot.profileVersion'));
  assert.ok(botsPageSource.includes('expectedProfileVersion: activeBot.profileVersion'));
  assert.ok(botsPageSource.includes('allowBrowserTools'));
  assert.ok(botsPageSource.includes('待发送队列'));
  assert.ok(botsPageSource.includes('停止当前轮'));
  assert.ok(botsPageSource.includes("result.code === 'busy'"));
  assert.ok(botsPageSource.includes('上一条还在处理，消息已保留'));
  assert.ok(botsPageSource.includes("result.code === 'cancelled'"));
  assert.ok(botsPageSource.includes('active.turnGen === myTurnGen'));
  assert.ok(botsPageSource.includes('active.bridgeGeneration'));
});

test('W4: mutation-events deduplicates opId across velaDesktop & botDesktopClient, blocks stale revisions/timestamps, and refreshes botsSummaryStore', async () => {
  const hooks: {
    velaCb: ((e: BotWorkspaceMutatedEvent) => void) | null;
    desktopCb: ((e: BotWorkspaceMutatedEvent) => void) | null;
  } = {velaCb: null, desktopCb: null};

  class MockMutationWin extends EventMockWindow implements VelaDesktopMutationWindow {
    velaDesktop = {
      onWorkspaceMutated: (cb: (e: BotWorkspaceMutatedEvent) => void) => {
        hooks.velaCb = cb;
        return () => {
          if (hooks.velaCb === cb) hooks.velaCb = null;
        };
      },
    };
  }

  const mockWin = new MockMutationWin();
  const bus = createWorkspaceMutationBus({
    getWindow: () => mockWin,
    desktopClient: {
      subscribeWorkspaceMutated: cb => {
        hooks.desktopCb = cb;
        return () => {
          if (hooks.desktopCb === cb) hooks.desktopCb = null;
        };
      },
    },
  });

  const seen: BotWorkspaceMutatedEvent[] = [];
  const crmSeen: BotWorkspaceMutatedEvent[] = [];
  const unsubAll = bus.subscribe(e => seen.push(e));
  const unsubCrm = bus.subscribe(e => crmSeen.push(e), {scopes: ['crm']});

  // Same opId arriving from both bridges is deduplicated to 1 delivery
  const evt1: BotWorkspaceMutatedEvent = {
    opId: 'op-100',
    generation: 2,
    mutatedScopes: ['workspace', 'crm'],
    workspaceRevision: 10,
    at: '2026-12-22T10:00:05.000Z',
  };
  hooks.velaCb?.(evt1);
  hooks.desktopCb?.(evt1);
  assert.equal(seen.length, 1);
  assert.equal(crmSeen.length, 1);

  // Stale workspaceRevision (9 < 10) drops workspace scope; older timestamp also drops crm
  hooks.desktopCb?.({
    opId: 'op-101',
    generation: 2,
    mutatedScopes: ['workspace', 'crm'],
    workspaceRevision: 9,
    at: '2026-12-22T10:00:01.000Z',
  });
  assert.equal(seen.length, 1);

  // CRM mutation with unchanged workspaceRevision (10) and newer timestamp still fires!
  hooks.desktopCb?.({
    opId: 'op-102',
    generation: 2,
    mutatedScopes: ['crm'],
    workspaceRevision: 10,
    at: '2026-12-22T10:00:06.000Z',
  });
  assert.equal(crmSeen.length, 2);

  // Stale generation is ignored completely
  hooks.desktopCb?.({
    opId: 'op-103',
    generation: 1,
    mutatedScopes: ['crm'],
    workspaceRevision: 11,
    at: '2026-12-22T10:00:09.000Z',
  });
  assert.equal(crmSeen.length, 2);

  // botsSummaryStore reacts to `bots` scope mutation silently
  let fetchCalls = 0;
  const mockFetch: BotsFetchLike = async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify(makeMeResponse({pendingReviewCount: fetchCalls})), {
      status: 200,
      headers: {'Content-Type': 'application/json'},
    });
  };
  const summaryStore = createBotsSummaryStore({
    fetchImpl: mockFetch,
    getWindow: () => mockWin,
    mutationBus: bus,
  });
  const release = summaryStore.retain({enabled: true, userKey: 'member-1'});
  await new Promise(r => setTimeout(r, 15));
  assert.equal(fetchCalls, 1);

  bus.emit({
    opId: 'op-bots-1',
    generation: 2,
    mutatedScopes: ['bots'],
    at: '2026-12-22T10:00:10.000Z',
  });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(fetchCalls, 2);
  assert.equal(summaryStore.getSnapshot().pendingReviewCount, 2);

  // Session reset clears opId dedupe cache
  mockWin.dispatch('trade-kit-session-changed');
  assert.equal(bus.emit(evt1), true);

  release();
  summaryStore.dispose();
  unsubAll();
  unsubCrm();
  bus.dispose();
});

test('W4: Persistence.syncExternalWorkspace handles empty hydration, clean silent refresh, and dirty-draft protection', async () => {
  const mem = () => {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };
  };
  const baseData = seed();
  let remote: {revision: number; data: ReturnType<typeof seed> | null} = {revision: 0, data: null};
  const p = new Persistence(mem(), () => {}, async (_url, opts) => {
    if (!opts) return new Response(JSON.stringify(remote), {status: 200});
    const body = JSON.parse(String(opts.body));
    remote = {revision: remote.revision + 1, data: body.data};
    return new Response(JSON.stringify(remote), {status: 200});
  });

  // 1. Initial empty workspace silently hydrates when Bot writes initial data
  await p.load();
  assert.equal(p.phase, 'empty');
  remote = {revision: 1, data: structuredClone(baseData)};
  assert.equal(await p.syncExternalWorkspace(1), 'synced');
  assert.equal(p.phase, 'saved');
  assert.equal(p.state.revision, 1);

  // 2. Clean saved workspace silently refreshes when Bot updates workspace
  const updatedByBot = structuredClone(baseData);
  updatedByBot.company.contact = 'Bot Updated Contact';
  remote = {revision: 2, data: updatedByBot};
  assert.equal(await p.syncExternalWorkspace(2), 'synced');
  assert.equal(p.state.revision, 2);
  assert.equal(p.state.data?.company.contact, 'Bot Updated Contact');
  assert.equal(p.externalUpdateNotice, '');

  // 3. Dirty draft is NEVER overwritten; sets explicit merge notice instead
  const dirtyDraft = structuredClone(p.state.data!);
  dirtyDraft.company.contact = 'User Unsaved Draft';
  p.edit(dirtyDraft);
  assert.equal(p.dirty, true);

  const remoteChanged = structuredClone(updatedByBot);
  remoteChanged.company.phone = '+86 13800009999';
  remote = {revision: 3, data: remoteChanged};
  assert.equal(await p.syncExternalWorkspace(3), 'dirty_blocked');
  assert.equal(p.state.data?.company.contact, 'User Unsaved Draft');
  assert.equal(p.externalUpdateNotice, '智能体刚更新了数据，保存或刷新后合并');
});

test('W4: chat-client forwards trigger (auto/manual), parses numeric and HTTP-date Retry-After on 429, and ChatPage throttles 429 notices', async () => {
  assert.equal(parseRetryAfterSeconds('45'), 45);
  assert.equal(parseRetryAfterSeconds('12.2'), 13);
  assert.equal(parseRetryAfterSeconds('0'), 0);
  const baseNow = Date.parse('2026-12-22T10:00:00.000Z');
  assert.equal(parseRetryAfterSeconds('Tue, 22 Dec 2026 10:00:35 GMT', baseNow), 35);
  assert.equal(parseRetryAfterSeconds('Tue, 22 Dec 2026 09:59:00 GMT', baseNow), 0);
  assert.equal(parseRetryAfterSeconds('invalid-date', baseNow), null);

  const originalFetch = globalThis.fetch;
  clearChatSessionState();
  syncChatSessionScope('member-w4:member');
  const bodies: Record<string, unknown>[] = [];
  let mode: 'ok' | '429-num' | '429-date' = 'ok';

  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
    if (mode === '429-num') {
      return new Response(JSON.stringify({error: '翻译请求过多'}), {
        status: 429,
        headers: {'Content-Type': 'application/json', 'Retry-After': '42'},
      });
    }
    if (mode === '429-date') {
      const future = new Date(Date.now() + 25_000).toUTCString();
      return new Response('Too Many Requests', {
        status: 429,
        headers: {'Retry-After': future},
      });
    }
    return new Response(
      JSON.stringify({
        translatedText: '你好',
        targetLang: 'zh',
        sourceLang: 'en',
        cached: false,
        provider: 'gemini',
      }),
      {status: 200, headers: {'Content-Type': 'application/json'}},
    );
  }) as typeof fetch;

  try {
    await translateChatMessage('m-manual', {trigger: 'manual'});
    await translateChatMessage('m-auto', {trigger: 'auto'});
    assert.equal(bodies[0].trigger, 'manual');
    assert.equal(bodies[1].trigger, 'auto');

    mode = '429-num';
    await assert.rejects(
      () => translateChatMessage('m-429-num', {trigger: 'manual'}),
      (err: unknown) => {
        assert.ok(err instanceof ChatApiError);
        assert.equal(err.status, 429);
        assert.equal(err.retryAfterSec, 42);
        return true;
      },
    );

    mode = '429-date';
    await assert.rejects(
      () => translateChatMessage('m-429-date', {trigger: 'auto'}),
      (err: unknown) => {
        assert.ok(err instanceof ChatApiError);
        assert.equal(err.status, 429);
        assert.ok(typeof err.retryAfterSec === 'number' && err.retryAfterSec >= 20 && err.retryAfterSec <= 30);
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
    clearChatSessionState();
  }

  const chatPageSource = readFileSync(join(process.cwd(), 'src/chat/ChatPage.tsx'), 'utf8');
  assert.ok(chatPageSource.includes("handleTranslateMessage(target, force, 'manual')"));
  assert.ok(chatPageSource.includes("trigger === 'auto'"));
  assert.ok(chatPageSource.includes('notifyTranslateRateLimitOnce'));
  assert.ok(chatPageSource.includes('error.retryAfterSec'));

  const appSource = readFileSync(join(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.ok(appSource.includes('subscribeWorkspaceMutations'));
  assert.ok(appSource.includes('syncExternalWorkspace'));

  const crmStoreSource = readFileSync(join(process.cwd(), 'src/shared/crm-store.tsx'), 'utf8');
  assert.ok(crmStoreSource.includes('subscribeWorkspaceMutations'));
});

test('Browser Bot Stage 3: mergeNeedsYouItems merges silent_outbox & reply_reminder with countdown, risk status, and NeedsYou/BotsPage wiring', () => {
  const items: BotInboxItem[] = [
    {
      key: 'reply_reminder:rem-auto-1',
      sourceKind: 'reply_reminder',
      sourceId: 'rem-auto-1',
      subKind: 'draft_ready',
      sourceVersion: '3',
      botId: 'bot-1',
      severity: 'warn',
      priority: 10,
      title: '胡志明太阳能源',
      summary: 'Hi, checking if you need our 580W datasheet.',
      occurredAt: '2026-12-23T02:00:00.000Z',
      expiresAt: null,
      readAt: null,
      evidenceRefs: [],
      meta: {
        accountId: 'acc-1',
        waJid: '8613800001111@s.whatsapp.net',
        peerJid: '84901234567@s.whatsapp.net',
        platform: 'whatsapp',
        threadId: 'th-auto-1',
        customerName: '胡志明太阳能源',
        peerName: 'Minh',
        activityEpoch: 4,
        draftVersion: 3,
        dueAt: '2026-12-23T02:10:00.000Z',
        draftText: 'Hi Minh, let us know if you need the 580W spec sheet.',
        draftMeta: {
          zhReference: '您好 Minh，如需 580W 规格书请随时告知。',
          scheduledSendAt: '2026-12-23T02:10:00.000Z',
          deliveryChannel: 'browser_native',
          autoSendEligible: true,
          autoSendStatus: 'scheduled',
          riskFlags: [],
        },
      },
    },
    {
      key: 'silent_outbox:so-1',
      sourceKind: 'silent_outbox',
      sourceId: 'so-1',
      subKind: 'draft_ready',
      sourceVersion: '2',
      botId: 'bot-1',
      severity: 'info',
      priority: 10,
      title: '河内电力工程',
      summary: 'Hi Tuan, following up on last week inquiry.',
      occurredAt: '2026-12-23T02:12:00.000Z',
      expiresAt: null,
      readAt: null,
      evidenceRefs: [],
      meta: {
        accountId: 'acc-1',
        peerJid: '84909998888@s.whatsapp.net',
        platform: 'whatsapp',
        threadId: 'th-silent-1',
        customerName: '河内电力工程',
        peerName: 'Tuan',
        silentDays: 9,
        activityEpoch: 2,
        draftVersion: 2,
        scheduledSendAt: '2026-12-23T02:12:00.000Z',
        deliveryChannel: 'browser_native',
        autoSendEligible: true,
        autoSendStatus: 'dispatched_unconfirmed',
        autoSendReason: '输入框未确认清空',
        draftText: 'Hi Tuan, just checking in on your Q1 solar schedule.',
        zhReference: '您好 Tuan，跟进下您一季度光伏采购计划。',
        riskFlags: ['dispatched_unconfirmed'],
      },
    },
    {
      key: 'silent_outbox:so-risk',
      sourceKind: 'silent_outbox',
      sourceId: 'so-risk',
      subKind: 'needs_review',
      sourceVersion: '1',
      botId: 'bot-1',
      severity: 'warn',
      priority: 10,
      title: '岘港光伏贸易',
      summary: 'We can offer 5% discount on FOB terms.',
      occurredAt: '2026-12-23T02:15:00.000Z',
      expiresAt: null,
      readAt: null,
      evidenceRefs: [],
      meta: {
        accountId: 'acc-1',
        platform: 'whatsapp',
        threadId: 'th-silent-2',
        customerName: '岘港光伏贸易',
        autoSendEligible: true,
        autoSendStatus: 'blocked_risk',
        autoSendReason: '包含折扣承诺',
        riskFlags: ['discount', 'payment'],
      },
    },
  ];

  const merged = mergeNeedsYouItems({
    botId: 'bot-1',
    inboxItems: items,
    decisions: [],
    prefills: [],
    dismissedKeys: new Set(),
  });

  assert.equal(merged.replyDrafts.length, 3);

  const [rem, unconfirmed, blocked] = merged.replyDrafts;
  assert.equal(rem.sourceKind, 'reply_reminder');
  assert.equal(rem.accountId, 'acc-1');
  assert.equal(rem.waJid, '8613800001111@s.whatsapp.net');
  assert.equal(rem.peerJid, '84901234567@s.whatsapp.net');
  assert.equal(rem.activityEpoch, 4);
  assert.equal(rem.draftVersion, 3);
  assert.equal(rem.deliveryChannel, 'browser_native');
  assert.equal(rem.scheduledSendAt, '2026-12-23T02:10:00.000Z');
  assert.equal(rem.autoSendEligible, true);
  assert.equal(rem.autoSendStatus, 'scheduled');

  assert.equal(unconfirmed.sourceKind, 'silent_outbox');
  assert.equal(unconfirmed.overdueLabel, '沉默 9 天待激活');
  assert.equal(unconfirmed.autoSendStatus, 'dispatched_unconfirmed');
  assert.equal(unconfirmed.autoSendEligible, false);
  assert.equal(unconfirmed.autoSendReason, '输入框未确认清空');
  assert.deepEqual(unconfirmed.riskLabels, ['已派发按键但未确认发出']);

  assert.equal(blocked.sourceKind, 'silent_outbox');
  assert.equal(blocked.autoSendStatus, 'blocked_risk');
  assert.equal(blocked.autoSendEligible, false);
  assert.deepEqual(blocked.riskLabels, ['涉及折扣让利', '涉及收款或账期']);

  // Verify NeedsYou & BotsPage wiring for immediate send, inline edit, countdown, silent activation & auto-send control
  const needsYouSource = readFileSync(join(process.cwd(), 'src/bots/NeedsYou.tsx'), 'utf8');
  for (const token of [
    'botDesktopClient.sendReplyDraftNow',
    'updateBotReplyDraftText',
    'formatAutoSendCountdown',
    'dispatched_unconfirmed',
    'blocked_risk',
    '已派发按键但未确认发出，请前往聊天核对（已停止自动重试）',
    '立即发送',
    '编辑草稿',
    '取消自动发',
    '沉默激活',
    '超时未回',
    '一键批量生成激活草稿',
  ]) {
    assert.ok(needsYouSource.includes(token), `NeedsYou.tsx missing expected Stage 3 token: ${token}`);
  }

  const botsPageSource = readFileSync(join(process.cwd(), 'src/bots/BotsPage.tsx'), 'utf8');
  for (const token of [
    'getAutoSendStatus',
    'setAutoSendPaused',
    'silent_activate',
    'browserAutomation',
    'autoSendControl',
  ]) {
    assert.ok(botsPageSource.includes(token), `BotsPage.tsx missing expected Stage 3 token: ${token}`);
  }
});

test('Orca dedupe: BotsPage reuses shared ProviderModelPicker & ProviderAccountBadge, ChatRightPanel fixes settings link, and bots.css removes dead/invalid rules', () => {
  const botsPageSource = readFileSync(join(process.cwd(), 'src/bots/BotsPage.tsx'), 'utf8');
  assert.ok(botsPageSource.includes('<ProviderModelPicker'));
  assert.ok(botsPageSource.includes('<ProviderAccountBadge'));
  assert.equal(botsPageSource.includes('bots-model-popover'), false, 'BotsPage must not duplicate model popover');
  assert.equal(botsPageSource.includes('bots-account-popover'), false, 'BotsPage must not duplicate account popover');

  const chatRightSource = readFileSync(join(process.cwd(), 'src/chat/ChatRightPanel.tsx'), 'utf8');
  const chatBotTabSource = readFileSync(join(process.cwd(), 'src/chat/ChatBotTab.tsx'), 'utf8');
  const globalBotSidebarSource = readFileSync(join(process.cwd(), 'src/app/GlobalBotSidebar.tsx'), 'utf8');
  assert.equal(chatRightSource.includes('/settings/providers'), false, 'Broken /settings/providers link must stay removed');
  assert.equal(chatBotTabSource.includes('/settings/providers'), false, 'Broken /settings/providers link must stay removed in ChatBotTab');
  assert.ok(chatBotTabSource.includes('/settings?section=ai-accounts'));
  assert.ok(chatBotTabSource.includes('<ProviderModelPicker'));
  assert.ok(globalBotSidebarSource.includes('<ProviderModelPicker'));

  const botsCss = readFileSync(join(process.cwd(), 'src/styles/theme/bots.css'), 'utf8');
  assert.equal(botsCss.includes('var(--text)'), false, 'bots.css must not use undefined var(--text) token');
  assert.equal(botsCss.includes('.bots-workbench'), false, 'Legacy Wave 2 .bots-workbench rules must stay removed');
  assert.equal(botsCss.includes('.bots-model-popover'), false, 'Duplicate .bots-model-popover CSS must stay removed');
  assert.ok(botsCss.includes('.main-shell:has(.bots-orca-shell)'));

  const controlsCss = readFileSync(join(process.cwd(), 'src/styles/theme/controls.css'), 'utf8');
  assert.ok(controlsCss.includes('.vela-mp-popover.is-up'));
  assert.ok(controlsCss.includes('.vela-mp-trigger.is-ghost'));

  const chatCss = readFileSync(join(process.cwd(), 'src/styles/chat.css'), 'utf8');
  assert.equal(chatCss.includes('.vela-mp-tabs {'), false, 'chat.css must not duplicate shared .vela-mp-* rules');
});

test('ProviderModelPicker regression: per-field PATCH, serial update queue, GLM<->GPT round-trip preferences, and narrow viewport clamping', async () => {
  const codexSummary = {
    id: 'codex' as const,
    name: 'Codex',
    kind: 'cli' as const,
    cliInstalled: true,
    cliVersion: '0.1',
    activeAccountId: 'acc-1',
    defaultModelId: 'gpt-5.4',
    models: [
      {
        id: 'gpt-5.4',
        label: 'GPT-5.4',
        provider: 'codex' as const,
        thinkingMode: 'effort' as const,
        efforts: [
          {value: 'low' as const, label: '低'},
          {value: 'medium' as const, label: '中'},
          {value: 'high' as const, label: '高'},
        ],
        defaultEffort: 'medium' as const,
        contextWindow: 200000,
      },
      {
        id: 'gpt-5.3-codex',
        label: 'GPT-5.3 Codex',
        provider: 'codex' as const,
        thinkingMode: 'effort' as const,
        efforts: [
          {value: 'low' as const, label: '低'},
          {value: 'medium' as const, label: '中'},
          {value: 'high' as const, label: '高'},
        ],
        defaultEffort: 'medium' as const,
        contextWindow: 200000,
      },
    ],
    accounts: [],
    loginInProgress: false,
    pendingLoginUrl: null,
    error: '',
  };
  const glmSummary = {
    id: 'glm' as const,
    name: 'GLM (智谱)',
    kind: 'api' as const,
    cliInstalled: false,
    cliVersion: '',
    activeAccountId: 'glm-1',
    defaultModelId: 'glm-4.7',
    models: [
      {
        id: 'glm-4.7',
        label: 'GLM-4.7',
        provider: 'glm' as const,
        thinkingMode: 'boolean' as const,
        efforts: [],
        defaultThinkingEnabled: true,
        contextWindow: 128000,
      },
    ],
    accounts: [],
    loginInProgress: false,
    pendingLoginUrl: null,
    error: '',
  };
  const providers = [codexSummary, glmSummary];

  // 1. Rapid model switch -> effort click emits per-field PATCH and executes strictly in FIFO order
  const modelSel = resolvePickerModelSelection({
    providers,
    currentProvider: 'codex',
    nextProvider: 'codex',
    nextModelId: 'gpt-5.3-codex',
    effort: 'medium',
    storedEffort: 'medium',
    thinkingEnabled: false,
    storedThinkingEnabled: false,
    defaultEffortMode: 'model-default',
  });
  const modelPatch = botPatchFromModelPickerChange(modelSel.change);
  assert.deepEqual(modelPatch, {agent: 'codex', model: 'gpt-5.3-codex', effort: 'medium'});
  assert.equal('thinkingEnabled' in modelPatch, false, 'Effort model switch must not overwrite thinkingEnabled');

  const effortPatch = botPatchFromModelPickerChange({kind: 'effort', effort: 'low'});
  assert.deepEqual(effortPatch, {effort: 'low'});
  assert.equal('model' in effortPatch, false, 'Effort click must not resend stale model');

  const enqueue = createSerialQueue();
  const appliedPatches: Array<Record<string, unknown>> = [];
  const serverState = {agent: 'codex', model: 'gpt-5.4', effort: 'medium' as string | null};
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });

  const p1 = enqueue(async () => {
    await firstGate;
    appliedPatches.push(modelPatch);
    Object.assign(serverState, modelPatch);
  });
  const p2 = enqueue(async () => {
    appliedPatches.push(effortPatch);
    Object.assign(serverState, effortPatch);
  });
  // Before p1 completes, p2 must not have started on wire
  assert.equal(appliedPatches.length, 0);
  releaseFirst();
  await Promise.all([p1, p2]);
  assert.deepEqual(serverState, {agent: 'codex', model: 'gpt-5.3-codex', effort: 'low'});
  assert.equal(appliedPatches.length, 2);

  // 1b. Reverse rapid clicks: effort=low (delayed) -> re-select GPT-5.4 or switch to GPT-5.3 Codex preserves low
  const reverseQueue = createSerialQueue();
  let latestBotState: Pick<BotProfile, 'agent' | 'model' | 'effort' | 'reasoningEffort' | 'thinkingEnabled'> = {
    agent: 'codex',
    model: 'gpt-5.4',
    effort: 'medium',
    reasoningEffort: 'medium',
    thinkingEnabled: false,
  };
  const reversePatches: Array<Record<string, unknown>> = [];
  let releaseEffort!: () => void;
  const effortGate = new Promise<void>(resolve => { releaseEffort = resolve; });

  // Stale model change emitted at t=90ms before PATCH #1 (effort=low) resolves
  const staleReselectGpt54 = resolvePickerModelSelection({
    providers,
    currentProvider: 'codex',
    nextProvider: 'codex',
    nextModelId: 'gpt-5.4',
    effort: 'medium',
    storedEffort: 'medium',
    thinkingEnabled: false,
    storedThinkingEnabled: false,
    defaultEffortMode: 'model-default',
  }).change;
  const staleSwitchCodex53 = resolvePickerModelSelection({
    providers,
    currentProvider: 'codex',
    nextProvider: 'codex',
    nextModelId: 'gpt-5.3-codex',
    effort: 'medium',
    storedEffort: 'medium',
    thinkingEnabled: false,
    storedThinkingEnabled: false,
    defaultEffortMode: 'model-default',
  }).change;

  const r1 = reverseQueue(async () => {
    await effortGate;
    const patch = resolveQueuedBotModelPatch({latestBot: latestBotState, providers, change: {kind: 'effort', effort: 'low'}});
    reversePatches.push(patch);
    latestBotState = {...latestBotState, ...patch};
  });
  const r2 = reverseQueue(async () => {
    const patch = resolveQueuedBotModelPatch({latestBot: latestBotState, providers, change: staleReselectGpt54});
    reversePatches.push(patch);
    latestBotState = {...latestBotState, ...patch};
  });
  const r3 = reverseQueue(async () => {
    const patch = resolveQueuedBotModelPatch({latestBot: latestBotState, providers, change: staleSwitchCodex53});
    reversePatches.push(patch);
    latestBotState = {...latestBotState, ...patch};
  });
  releaseEffort();
  await Promise.all([r1, r2, r3]);
  assert.deepEqual(reversePatches, [
    {effort: 'low'},
    {agent: 'codex', model: 'gpt-5.4', effort: 'low'},
    {agent: 'codex', model: 'gpt-5.3-codex', effort: 'low'},
  ]);
  assert.equal(latestBotState.model, 'gpt-5.3-codex');
  assert.equal(latestBotState.effort, 'low');

  // 2. GLM-4.7 (thinkingEnabled=false, reasoningEffort=high) -> GPT-5.4 -> GLM-4.7 preserves both preferences
  const toGpt = resolvePickerModelSelection({
    providers,
    currentProvider: 'glm',
    nextProvider: 'codex',
    nextModelId: 'gpt-5.4',
    effort: null,
    storedEffort: 'high',
    thinkingEnabled: false,
    storedThinkingEnabled: false,
    defaultEffortMode: 'model-default',
  });
  assert.deepEqual(botPatchFromModelPickerChange(toGpt.change), {
    agent: 'codex',
    model: 'gpt-5.4',
    effort: 'high',
  });

  const backToGlm = resolvePickerModelSelection({
    providers,
    currentProvider: 'codex',
    nextProvider: 'glm',
    nextModelId: 'glm-4.7',
    effort: 'high',
    storedEffort: 'high',
    thinkingEnabled: false,
    storedThinkingEnabled: false,
    defaultEffortMode: 'model-default',
  });
  assert.deepEqual(botPatchFromModelPickerChange(backToGlm.change), {
    agent: 'glm',
    model: 'glm-4.7',
    effort: null,
    thinkingEnabled: false,
  });

  // Copilot (low-default mode, no storedEffort) still defaults to low when switching from non-effort model
  const copilotToGpt = resolvePickerModelSelection({
    providers,
    currentProvider: 'glm',
    nextProvider: 'codex',
    nextModelId: 'gpt-5.4',
    effort: null,
    thinkingEnabled: false,
    defaultEffortMode: 'low',
  });
  assert.equal(copilotToGpt.preference.effort, 'low');

  // 3. Narrow viewport popover horizontal clamping keeps left/right edges inside safe bounds
  const clamp390 = computePopoverHorizontalLayout({
    rect: {left: -43, right: 297},
    boundsLeft: 12,
    boundsRight: 378,
    align: 'right',
  });
  assert.equal(clamp390.shiftX, 55);
  assert.equal(-43 + clamp390.shiftX >= 12, true);
  assert.equal(297 + clamp390.shiftX <= 378, true);

  const clamp420 = computePopoverHorizontalLayout({
    rect: {left: -13, right: 327},
    boundsLeft: 12,
    boundsRight: 408,
    align: 'right',
  });
  assert.equal(clamp420.shiftX, 25);
  assert.equal(-13 + clamp420.shiftX >= 12, true);
  assert.equal(327 + clamp420.shiftX <= 408, true);

  const clamp1440 = computePopoverHorizontalLayout({
    rect: {left: 700, right: 1040},
    boundsLeft: 456,
    boundsRight: 1120,
    align: 'right',
  });
  assert.equal(clamp1440.shiftX, 0);
});

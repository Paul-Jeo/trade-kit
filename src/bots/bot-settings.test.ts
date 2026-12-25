import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {
  BOT_BUILTIN_MCPS,
  idleBotDesktopStatus,
  idleProviderAccountsState,
  parseMcpServersPaste,
  type BotDesktopBridge,
  type BotDesktopStatus,
  type BotProgressEvent,
  type BotProviderAccountsState,
  type BotSmokeTestResult,
} from '../bot-desktop-bridge.ts';
import {
  BOT_CORE_MODULE_KEYS,
  FULL_ACCESS_BOT_CORE_GRANTS,
  botCoreGrantsExpand,
  isLegacyCoreGrantsRecord,
  normalizeBotCoreGrants,
  validateBotCoreGrants,
} from '../bot-grants.ts';
import {
  buildCrmApproveAccountsPatch,
  buildCrmPolicySavePatch,
  classifyCrmOwnAccounts,
  hasCrmPendingApprovalDrift,
  isCrmAccountEffectivelyApproved,
  resolveBotAccessPresentation,
  snapshotPendingCrmApprovals,
} from './bot-access-policy.ts';
import {
  BOT_CORE_MODULE_META,
  buildFullAccessUpgrade,
  createBotSettingsDraft,
  describeCoreGrantsDelta,
  describeProviderMcpSupport,
  describeRiskFlag,
  describeTakeoverMode,
  formatAutoSendCountdown,
  isFullAccessCoreGrants,
  normalizeTakeoverPolicy,
  providerSupportsHostMcp,
  reconcileBotSettingsDraft,
  setCoreGrantsAccountIds,
  setCoreGrantsAllowAllAccounts,
  setCoreGrantsAllowAllCompanies,
  setCoreGrantsCompanyIds,
} from './bots-layout.ts';
import {readableError} from '../shared/ui-errors.ts';
import {
  DEFAULT_PROVIDER_MODELS,
  estimateChatContextUsage,
  findProviderModel,
  parseAntigravityModelsOutput,
  parseCodexModelsCache,
  parseOpenAiModelsList,
  resolveSwitchedEffort,
} from '../bot-models.ts';
import {
  BOT_EFFORT_OPTIONS,
  WEB_UNAVAILABLE_MESSAGE,
  createBotDesktopClient,
  describeBotCliState,
  describeBotContainment,
  describeBotRunPhase,
  formatBotDuration,
  formatMcpPayloadLimit,
  probeBotDesktopBridge,
  resolveBotSurfaceMode,
  resolveBuiltinMcp,
  type BotWindowLike,
} from '../shared/bot-desktop-client.ts';

class MockWindow implements BotWindowLike {
  tradeKitDesktop?: {bot?: unknown};
  private listeners = new Map<string, Set<() => void>>();

  constructor(bot?: unknown) {
    if (bot !== undefined) this.tradeKitDesktop = {bot};
  }

  addEventListener(type: string, listener: () => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener();
    }
  }
}

function makeReadyStatus(overrides?: Partial<BotDesktopStatus>): BotDesktopStatus {
  return {
    ...idleBotDesktopStatus(2),
    available: true,
    cliState: 'ready',
    cliVersion: '0.177.4',
    cliPathVerified: true,
    containmentMode: 'windows_job_object',
    isolatedHomeReady: true,
    deviceBound: true,
    deviceFingerprintShort: 'a1b2c3d4',
    defaultEffort: 'medium',
    lastCheckedAt: '2026-12-19T10:00:00.000Z',
    ...overrides,
  };
}

function createFakeBridge(initialStatus: BotDesktopStatus) {
  let current = initialStatus;
  let statusHandler: ((status: BotDesktopStatus) => void) | null = null;
  let progressHandler: ((event: BotProgressEvent) => void) | null = null;
  let unsubStatusCount = 0;
  let unsubProgressCount = 0;
  let cancelCalls: (string | undefined)[] = [];
  let deferredSmoke: {
    resolve: (result: BotSmokeTestResult) => void;
    reject: (err: Error) => void;
  } | null = null;

  const bridge: BotDesktopBridge = {
    async getStatus() {
      return current;
    },
    async checkCli() {
      current = {...current, generation: current.generation + 1, cliState: 'ready'};
      return current;
    },
    async setDefaultEffort(effort) {
      current = {...current, defaultEffort: effort};
      return current;
    },
    async startSmokeTest() {
      return new Promise<BotSmokeTestResult>((resolve, reject) => {
        deferredSmoke = {resolve, reject};
      });
    },
    async cancelRun(runId) {
      cancelCalls.push(runId);
      return {ok: true, cancelled: true};
    },
    async revokeDevice() {
      current = {...current, deviceBound: false, deviceFingerprintShort: null};
      return current;
    },
    onStatus(cb) {
      statusHandler = cb;
      return () => {
        unsubStatusCount += 1;
        if (statusHandler === cb) statusHandler = null;
      };
    },
    onProgress(cb) {
      progressHandler = cb;
      return () => {
        unsubProgressCount += 1;
        if (progressHandler === cb) progressHandler = null;
      };
    },
  };

  return {
    bridge,
    emitStatus: (next: BotDesktopStatus) => {
      current = next;
      statusHandler?.(next);
    },
    emitProgress: (event: BotProgressEvent) => {
      progressHandler?.(event);
    },
    resolveSmoke: (result: BotSmokeTestResult) => deferredSmoke?.resolve(result),
    rejectSmoke: (err: Error) => deferredSmoke?.reject(err),
    counts: () => ({
      unsubStatusCount,
      unsubProgressCount,
      hasStatusHandler: statusHandler !== null,
      hasProgressHandler: progressHandler !== null,
      cancelCalls: [...cancelCalls],
    }),
  };
}

test('bot-desktop-client degrades gracefully on Web and older shells without throwing', async () => {
  assert.equal(probeBotDesktopBridge(null), null);
  assert.equal(probeBotDesktopBridge(new MockWindow()), null);
  assert.equal(probeBotDesktopBridge(new MockWindow({getStatus: () => null})), null);

  const webClient = createBotDesktopClient({getWindow: () => new MockWindow()});
  assert.equal(webClient.isDesktopAvailable(), false);
  assert.equal(webClient.getSnapshot().bridgePresent, false);
  assert.equal(webClient.getSnapshot().status.available, false);

  const status = await webClient.refreshStatus();
  assert.equal(status.available, false);
  assert.equal((await webClient.checkCli()).available, false);
  assert.equal((await webClient.setDefaultEffort('high')).available, false);
  assert.equal((await webClient.revokeDevice()).available, false);

  const smoke = await webClient.startSmokeTest({effort: 'low'});
  assert.equal(smoke.ok, false);
  assert.equal(smoke.error, WEB_UNAVAILABLE_MESSAGE);

  const cancelled = await webClient.cancelRun('run-1');
  assert.deepEqual(cancelled, {ok: false, cancelled: false});

  webClient.dispose();
});

test('bot-desktop-client clears state and unsubscribes on session expired/changed events', async () => {
  const ready = makeReadyStatus({generation: 3});
  const fake = createFakeBridge(ready);
  const mockWin = new MockWindow(fake.bridge);
  const client = createBotDesktopClient({getWindow: () => mockWin});

  let notifications = 0;
  const unsub = client.subscribe(() => {
    notifications += 1;
  });

  assert.equal(client.isDesktopAvailable(), true);
  assert.equal(fake.counts().hasStatusHandler, true);
  assert.equal(fake.counts().hasProgressHandler, true);

  await client.refreshStatus();
  assert.equal(client.getSnapshot().status.deviceFingerprintShort, 'a1b2c3d4');

  const smokePromise = client.startSmokeTest({effort: 'high'});
  fake.emitProgress({
    generation: 3,
    runId: 'run-42',
    phase: 'running',
    message: '正在分析合成对话…',
    updatedAt: '2026-12-19T10:01:00.000Z',
  });
  assert.equal(client.getSnapshot().progress?.runId, 'run-42');
  assert.equal(client.getSnapshot().status.activePhase, 'running');

  // Fire session expiration while smoke test is still in flight.
  mockWin.dispatch('trade-kit-session-expired');
  assert.equal(client.getSnapshot().status.available, false);
  assert.equal(client.getSnapshot().status.deviceBound, false);
  assert.equal(client.getSnapshot().progress, null);
  assert.equal(client.getSnapshot().lastSmokeResult, null);
  assert.equal(client.getSnapshot().busyAction, 'none');
  assert.equal(fake.counts().hasStatusHandler, false);
  assert.equal(fake.counts().hasProgressHandler, false);
  assert.equal(fake.counts().unsubStatusCount, 1);
  assert.equal(fake.counts().unsubProgressCount, 1);

  // Late smoke test resolution from prior session must not leak into current state.
  fake.resolveSmoke({
    ok: true,
    runId: 'run-42',
    phase: 'completed',
    durationMs: 420,
    timings: {resolveMs: 20, startupMs: 120, totalMs: 420},
    output: {ok: true, summary: '旧成员结果不应残留', proposedStage: 'S2', riskCount: 0},
    error: '',
  });
  await smokePromise;
  assert.equal(client.getSnapshot().lastSmokeResult, null);
  assert.equal(client.getSnapshot().status.available, false);

  // Re-establish after next member login, then verify trade-kit-session-changed also resets.
  await client.refreshStatus();
  assert.equal(client.getSnapshot().status.available, true);
  assert.equal(fake.counts().hasStatusHandler, true);

  // Stale generation push is ignored.
  fake.emitStatus(makeReadyStatus({generation: 1, deviceFingerprintShort: 'stale999'}));
  assert.equal(client.getSnapshot().status.deviceFingerprintShort, 'a1b2c3d4');

  mockWin.dispatch('trade-kit-session-changed');
  assert.equal(client.getSnapshot().status.available, false);
  assert.equal(fake.counts().hasStatusHandler, false);
  assert.ok(notifications > 0);

  unsub();
  client.dispose();
});

test('bot-desktop-client supports effort update, smoke test completion, cancel, and revoke', async () => {
  const ready = makeReadyStatus({generation: 1});
  const fake = createFakeBridge(ready);
  const mockWin = new MockWindow(fake.bridge);
  const client = createBotDesktopClient({getWindow: () => mockWin});
  const unsub = client.subscribe(() => {});

  await client.refreshStatus();
  await client.setDefaultEffort('high');
  assert.equal(client.getSnapshot().status.defaultEffort, 'high');

  const smokePromise = client.startSmokeTest({effort: 'high'});
  fake.emitProgress({
    generation: 1,
    runId: 'run-99',
    phase: 'validating',
    message: '正在核对结果…',
    updatedAt: '2026-12-19T10:02:00.000Z',
  });
  const cancelRes = await client.cancelRun();
  assert.deepEqual(cancelRes, {ok: true, cancelled: true});
  assert.deepEqual(fake.counts().cancelCalls, ['run-99']);

  fake.resolveSmoke({
    ok: true,
    runId: 'run-99',
    phase: 'completed',
    durationMs: 1350,
    timings: {resolveMs: 30, startupMs: 280, totalMs: 1350},
    output: {ok: true, summary: '客户询价光伏组件 200 套', proposedStage: 'S2', riskCount: 1},
    error: '',
  });
  const res = await smokePromise;
  assert.equal(res.ok, true);
  assert.equal(client.getSnapshot().lastSmokeResult?.output?.proposedStage, 'S2');

  await client.revokeDevice();
  assert.equal(client.getSnapshot().status.deviceBound, false);
  assert.equal(client.getSnapshot().lastSmokeResult, null);

  unsub();
  client.dispose();
});

test('BOT_BUILTIN_MCPS contract and drill-in resolution enforce read-only payload limits', () => {
  assert.deepEqual(BOT_BUILTIN_MCPS.map(item => item.id), ['trade-kit-crm', 'trade-kit-orders']);

  for (const server of BOT_BUILTIN_MCPS) {
    assert.ok(server.maxPayloadBytes > 0 && server.maxPayloadBytes <= 24_000);
    assert.ok(server.allowedReadScopes.length >= 2);
    assert.ok(server.forbiddenActions.length >= 2);
    assert.ok(server.authorizedBots.length >= 2);
    assert.match(server.uri, /^built-in:\/\/server\//);
  }

  const crm = resolveBuiltinMcp('trade-kit-crm');
  assert.ok(crm);
  assert.equal(crm.status, 'builtin_readonly');
  assert.deepEqual(
    crm.authorizedBots.filter(b => b.authorized).map(b => b.id),
    ['crm-daily'],
  );

  const orders = resolveBuiltinMcp(' trade-kit-orders ');
  assert.ok(orders);
  assert.equal(orders.status, 'builtin_readonly');
  assert.deepEqual(
    orders.authorizedBots.filter(b => b.authorized).map(b => b.id),
    ['order-prefill'],
  );

  assert.equal(resolveBuiltinMcp(null), null);
  assert.equal(resolveBuiltinMcp(''), null);
  assert.equal(resolveBuiltinMcp('unknown-mcp'), null);
  assert.equal(formatMcpPayloadLimit(24_000), '≤ 24,000 UTF-8 字节');
});

test('status, effort, containment, and duration helpers return plain Chinese copy', () => {
  assert.deepEqual(BOT_EFFORT_OPTIONS.map(o => o.value), ['low', 'medium', 'high']);
  assert.equal(describeBotCliState('ready', false).tone, 'muted');
  assert.equal(describeBotCliState('ready', true).tone, 'ok');
  assert.equal(describeBotCliState('missing_cli', true).tone, 'warn');
  assert.equal(describeBotCliState('blocked_shared_host', true).tone, 'danger');
  assert.equal(describeBotContainment('windows_job_object'), 'Windows 进程隔离保护');
  assert.equal(describeBotRunPhase('running'), '正在运行合成样本自检…');
  assert.equal(formatBotDuration(420), '420 ms');
  assert.equal(formatBotDuration(1520), '1.52 秒');
});

test('Orca-aligned AI settings UI sources contain zero decorative Emoji and enforce role/privacy conditional mounts', () => {
  const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  const files = [
    'src/bots/ProviderAccountsSettings.tsx',
    'src/bots/McpServersSettings.tsx',
    'src/shared/bot-desktop-client.ts',
    'src/app/Settings.tsx',
    'src/app/OrderSidebar.tsx',
    'src/app/navigation.ts',
    'src/styles/theme/bots.css',
  ];

  for (const relPath of files) {
    const content = readFileSync(join(process.cwd(), relPath), 'utf8');
    assert.equal(emojiRegex.test(content), false, `Found disallowed emoji in ${relPath}`);
  }

  const settingsSource = readFileSync(join(process.cwd(), 'src/app/Settings.tsx'), 'utf8');
  assert.match(settingsSource, /\{isAdmin\s*&&[\s\S]*?<CompanySettings/);
  assert.match(settingsSource, /\{isAdmin\s*&&\s*!openAccess\s*&&[\s\S]*?<Members/);
  assert.match(settingsSource, /\{allowAi\s*&&[\s\S]*?<ProviderAccountsSettings[\s\S]*?<McpServersSettings/);
  assert.doesNotMatch(settingsSource, /OrchestrationSettings|PersonalAiSettings|TranslationSettings/);
});

test('bot-desktop-client distinguishes desktop status failure from browser degradation and supports retry', async () => {
  let failFirst = true;
  const ready = makeReadyStatus({generation: 4, deviceFingerprintShort: 'beef1234'});
  const fake = createFakeBridge(ready);
  const flakyBridge: BotDesktopBridge = {
    ...fake.bridge,
    async getStatus() {
      if (failFirst) {
        failFirst = false;
        throw new Error('本机智能体不可用，请检查登录和设备状态后重试');
      }
      return ready;
    },
  };
  const mockWin = new MockWindow(flakyBridge);
  const client = createBotDesktopClient({getWindow: () => mockWin});

  assert.equal(resolveBotSurfaceMode(client.getSnapshot()), 'loading');

  await client.refreshStatus();
  const failedState = client.getSnapshot();
  assert.equal(failedState.bridgePresent, true);
  assert.equal(failedState.initialized, true);
  assert.equal(failedState.status.available, false);
  assert.equal(resolveBotSurfaceMode(failedState), 'desktop_error');
  assert.ok(failedState.error.length > 0);

  // Retry succeeds and transitions cleanly to desktop_ready.
  await client.refreshStatus();
  const recoveredState = client.getSnapshot();
  assert.equal(resolveBotSurfaceMode(recoveredState), 'desktop_ready');
  assert.equal(recoveredState.status.deviceFingerprintShort, 'beef1234');
  assert.equal(recoveredState.error, '');

  // Pure web environment without bridge resolves to web_degraded.
  const webClient = createBotDesktopClient({getWindow: () => new MockWindow()});
  assert.equal(resolveBotSurfaceMode(webClient.getSnapshot()), 'web_degraded');

  client.dispose();
  webClient.dispose();
});

test('bot-desktop-client resets cached smoke result across member switch even while unsubscribed', async () => {
  const memberAStatus = makeReadyStatus({generation: 3, deviceFingerprintShort: 'AAAA1111'});
  const memberBStatus = makeReadyStatus({
    generation: 4,
    deviceBound: false,
    deviceFingerprintShort: null,
    cliState: 'unverified',
  });
  let currentStatus = memberAStatus;
  const fake = createFakeBridge(memberAStatus);
  const bridge: BotDesktopBridge = {
    ...fake.bridge,
    async getStatus() {
      return currentStatus;
    },
  };
  const mockWin = new MockWindow(bridge);
  const client = createBotDesktopClient({getWindow: () => mockWin});

  // Member A opens settings, runs smoke test, then navigates away (unsubscribes).
  const unsubA = client.subscribe(() => {});
  await client.refreshStatus();
  const smokePromise = client.startSmokeTest({effort: 'medium'});
  fake.resolveSmoke({
    ok: true,
    runId: 'run-member-a',
    phase: 'completed',
    durationMs: 320,
    timings: {resolveMs: 10, startupMs: 100, totalMs: 320},
    output: {ok: true, summary: '成员 A 的自检结果', proposedStage: null, riskCount: 0},
    error: '',
  });
  await smokePromise;
  assert.equal(client.getSnapshot().lastSmokeResult?.output?.summary, '成员 A 的自检结果');
  unsubA();

  // Member A logs out and Member B logs in while PersonalAiSettings is unmounted (0 subscribers).
  currentStatus = memberBStatus;
  mockWin.dispatch('trade-kit-session-changed');

  // Even before Member B's refreshStatus completes, first render must not leak Member A's state.
  const firstFrameB = client.getSnapshot();
  assert.equal(firstFrameB.status.deviceFingerprintShort, null);
  assert.equal(firstFrameB.lastSmokeResult, null);
  assert.equal(resolveBotSurfaceMode(firstFrameB), 'loading');

  // Member B mounts Settings and refreshes status.
  const unsubB = client.subscribe(() => {});
  await client.refreshStatus();
  assert.equal(client.getSnapshot().status.deviceFingerprintShort, null);
  assert.equal(client.getSnapshot().lastSmokeResult, null);

  // Defense-in-depth: even if a session event was missed, status generation/device change wipes lastSmokeResult.
  const smokeB = client.startSmokeTest({effort: 'medium'});
  fake.resolveSmoke({
    ok: true,
    runId: 'run-member-b',
    phase: 'completed',
    durationMs: 200,
    timings: {resolveMs: 10, startupMs: 80, totalMs: 200},
    output: {ok: true, summary: '成员 B 结果', proposedStage: null, riskCount: 0},
    error: '',
  });
  await smokeB;
  assert.equal(client.getSnapshot().lastSmokeResult?.output?.summary, '成员 B 结果');
  currentStatus = makeReadyStatus({generation: 5, deviceFingerprintShort: 'CCCC3333'});
  await client.refreshStatus();
  assert.equal(client.getSnapshot().lastSmokeResult, null);
  assert.equal(client.getSnapshot().status.deviceFingerprintShort, 'CCCC3333');

  unsubB();
  client.dispose();
});

test('parseMcpServersPaste parses URL, command line, JSON mcpServers, and CLI add syntax', () => {
  const fromUrl = parseMcpServersPaste('https://mcp.example.com/sse');
  assert.equal(fromUrl.length, 1);
  assert.equal(fromUrl[0].transport, 'http');
  assert.equal(fromUrl[0].url, 'https://mcp.example.com/sse');

  const fromCmd = parseMcpServersPaste('npx -y @upstash/context7-mcp');
  assert.equal(fromCmd.length, 1);
  assert.equal(fromCmd[0].transport, 'stdio');
  assert.equal(fromCmd[0].command, 'npx');
  assert.deepEqual(fromCmd[0].args, ['-y', '@upstash/context7-mcp']);

  const fromJson = parseMcpServersPaste(JSON.stringify({
    mcpServers: {
      gmail: {url: 'https://gmail.example.com/mcp', headers: {Authorization: 'Bearer x'}},
      fs: {command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp']},
    },
  }));
  assert.equal(fromJson.length, 2);
  assert.equal(fromJson[0].name, 'gmail');
  assert.equal(fromJson[1].name, 'fs');

  const fromCli = parseMcpServersPaste('codex mcp add mytool -e KEY=VAL -- npx -y my-mcp-server');
  assert.equal(fromCli.length, 1);
  assert.equal(fromCli[0].name, 'mytool');
  assert.equal(fromCli[0].command, 'npx');
  assert.deepEqual(fromCli[0].env, {KEY: 'VAL'});
});

test('bot-models collapses Antigravity variants, steps down effort across models, supports GLM boolean thinking, and estimates context usage', () => {
  const agyStdout = [
    'Fetching models...',
    'gemini-4-neon-low\tGemini Neon (Low)',
    'gemini-4-neon-medium\tGemini Neon (Medium)',
    'gemini-4-neon-high\tGemini Neon (High)',
    'gemini-4-neon-xhigh\tGemini Neon (XHigh)',
    'claude-opus-5-5-low\tClaude Opus 5.5 (Low)',
    'claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)',
    'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
    'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
  ].join('\n');

  const collapsed = parseAntigravityModelsOutput(agyStdout);
  assert.equal(collapsed.length, 3);
  assert.equal(collapsed[0].id, 'gemini-4-neon');
  assert.equal(collapsed[0].label, 'Gemini Neon');
  assert.equal(collapsed[0].thinkingMode, 'effort');
  assert.deepEqual(collapsed[0].efforts.map(e => e.value), ['low', 'medium', 'high', 'xhigh']);

  assert.equal(collapsed[1].id, 'claude-opus-5-5');
  assert.deepEqual(collapsed[1].efforts.map(e => e.value), ['low', 'medium', 'high']);

  assert.equal(collapsed[2].id, 'gemini-pro-orchestrator-neon');
  assert.equal(collapsed[2].thinkingMode, 'none');
  assert.equal(collapsed[2].efforts.length, 0);

  // Cross-model resolveSwitchedEffort auto step-down
  assert.equal(resolveSwitchedEffort('xhigh', collapsed[1]), 'high');
  assert.equal(resolveSwitchedEffort('max', collapsed[1]), 'high');
  assert.equal(resolveSwitchedEffort('high', collapsed[2]), null);

  // GLM boolean thinking mode vs non-thinking model
  const glm47 = findProviderModel('glm', 'glm-4.7');
  assert.equal(glm47.thinkingMode, 'boolean');
  assert.equal(glm47.defaultThinkingEnabled, true);
  assert.equal(glm47.efforts.length, 0);
  const glmPlus = findProviderModel('glm', 'glm-4-plus');
  assert.equal(glmPlus.thinkingMode, 'none');
  assert.equal(DEFAULT_PROVIDER_MODELS.deepseek.find(m => m.id === 'deepseek-reasoner')?.thinkingMode, 'builtin');

  // Context usage estimation & critical threshold
  const smallUsage = estimateChatContextUsage({
    soul: '你是外贸助理',
    memory: '默认 FOB 青岛',
    messages: [{role: 'user', content: '请帮我写一封报价邮件'}],
    unreadAutomationText: '[未读自动化结果]',
    draft: '补充说明交期 15 天',
    contextWindow: 100_000,
  });
  assert.equal(smallUsage.estimated, true);
  assert.equal(smallUsage.critical, false);
  assert.ok(smallUsage.usedTokens > 300);
  assert.ok(smallUsage.rows.some(r => r.id === 'automation'));
  assert.ok(smallUsage.rows.some(r => r.id === 'draft'));

  const criticalUsage = estimateChatContextUsage({
    messages: [],
    reportedInputTokens: 85_000,
    contextWindow: 100_000,
  });
  assert.equal(criticalUsage.estimated, false);
  assert.equal(criticalUsage.critical, true);
  assert.ok(criticalUsage.percentage >= 85);
});

test('bot-desktop-client manages multi-provider accounts, degrades on Web, and clears on session switch', async () => {
  const webClient = createBotDesktopClient({getWindow: () => new MockWindow()});
  assert.equal(webClient.getSnapshot().providerAccountsSupported, false);
  const webProv = await webClient.getProviderAccounts();
  assert.equal(webProv.available, false);
  assert.equal((await webClient.setAutoSwitchEnabled(true)).available, false);
  assert.equal((await webClient.pickChatAttachments()).ok, false);
  webClient.dispose();

  const ready = makeReadyStatus({generation: 2});
  const fake = createFakeBridge(ready);
  let provListener: ((s: BotProviderAccountsState) => void) | null = null;
  let provUnsubCount = 0;
  let provState: BotProviderAccountsState = {
    ...idleProviderAccountsState(),
    available: true,
    autoSwitchEnabled: false,
    providers: [],
  };

  const refreshed: string[] = [];
  const multiBridge: BotDesktopBridge = {
    ...fake.bridge,
    async getProviderAccounts() { return provState; },
    async refreshProviderAccounts(input) {
      if (input?.provider) refreshed.push(input.provider);
      return provState;
    },
    async saveProviderApiAccount() { return provState; },
    async setAutoSwitchEnabled(enabled) {
      provState = {...provState, autoSwitchEnabled: enabled};
      provListener?.(provState);
      return provState;
    },
    async selectProviderAccount() { return provState; },
    async reorderProviderAccounts() { return provState; },
    async togglePauseProviderAccount() { return provState; },
    onProviderAccounts(cb) {
      provListener = cb;
      return () => {
        provUnsubCount += 1;
        if (provListener === cb) provListener = null;
      };
    },
  };

  const mockWin = new MockWindow(multiBridge);
  const client = createBotDesktopClient({getWindow: () => mockWin});
  const unsub = client.subscribe(() => {});

  await client.getProviderAccounts();
  assert.equal(client.getSnapshot().providerAccounts.available, true);
  await client.saveProviderApiAccount({provider: 'deepseek', apiKey: 'synthetic'});
  assert.deepEqual(refreshed, ['deepseek']);
  await client.setAutoSwitchEnabled(true);
  assert.equal(client.getSnapshot().providerAccounts.autoSwitchEnabled, true);

  mockWin.dispatch('trade-kit-session-changed');
  assert.equal(client.getSnapshot().providerAccounts.available, false);
  assert.equal(client.getSnapshot().providerAccounts.autoSwitchEnabled, false);
  assert.equal(provUnsubCount, 1);

  unsub();
  client.dispose();
});

test('BotSettingsView adheres strictly to Orca wording without fabricated depth labels or decorative Emoji and wires real Wave 2 panels', () => {
  const settingsViewSource = readFileSync(join(process.cwd(), 'src/bots/BotSettingsView.tsx'), 'utf8');
  for (const forbidden of ['推理深度', '轻量快档', '均衡中档', '深度高档']) {
    assert.equal(
      settingsViewSource.includes(forbidden),
      false,
      `BotSettingsView.tsx must not contain forbidden copy: ${forbidden}`,
    );
  }
  for (const required of [
    '访问权限',
    'resolveBotAccessPresentation',
    '开启完全访问',
    '开启自动回复',
    '防封与风控',
    '沉默客户激活',
    '含 Vela 内置浏览器',
    '本机扩展技能',
    '历史版本与恢复',
    '从本机文件导入',
    '定期巡视',
    '运行位置',
    'patchBotDocument',
    'saveBotTakeoverAccount',
    'allowChatBrowserReply',
    'setAutoSendPaused',
    'silent_activate',
  ]) {
    assert.ok(
      settingsViewSource.includes(required),
      `BotSettingsView.tsx must include real capability: ${required}`,
    );
  }
  assert.equal(
    settingsViewSource.includes('网页通道（WhatsApp / Zalo / Meta）为保护账号安全，仅生成草稿由人工确认发送，不会后台切窗自动外发'),
    false,
    'BotSettingsView.tsx must remove outdated web-channel draft-only copy',
  );
  const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  assert.equal(emojiRegex.test(settingsViewSource), false, 'BotSettingsView.tsx must contain zero emoji');
});

test('bot-desktop-client Wave 2 skills, bot home, capabilities, tidy-up, and notification click degrade cleanly on Web and work on Desktop', async () => {
  // 1. Pure Web mode degrades without throwing
  const webClient = createBotDesktopClient({getWindow: () => new MockWindow()});
  assert.equal((await webClient.listBotSkills()).available, false);
  assert.equal((await webClient.scanHostSkills()).skills.length, 0);
  assert.equal(await webClient.getBotHome({botId: 'b1'}), null);
  assert.equal(
    await webClient.syncBotHome({botId: 'b1', soul: 's', memory: 'm', docRevision: 1}),
    null,
  );
  assert.equal((await webClient.openBotWorkspace({botId: 'b1'})).ok, false);
  assert.equal((await webClient.pickBotWorkspace()).ok, false);
  assert.equal((await webClient.importBotHomeDocument({botId: 'b1', kind: 'memory'})).ok, false);
  assert.equal(await webClient.getBotCapabilities({provider: 'codex'}), null);
  assert.equal((await webClient.runBotTidyUpNow({botId: 'b1'})).ok, false);
  const webNotifUnsub = webClient.onBotNotificationClick(() => {});
  webNotifUnsub();
  webClient.dispose();

  // 2. Desktop bridge mode
  const ready = makeReadyStatus({generation: 3});
  const fake = createFakeBridge(ready);
  const notifHandlers = new Set<(p: {botId?: string | null; itemKey?: string | null; sourceKind?: string | null}) => void>();
  let notifUnsubCount = 0;

  const wave2Bridge: BotDesktopBridge = {
    ...fake.bridge,
    async listBotSkills() {
      return {
        available: true,
        skills: [
          {
            id: 'vela-builtin-vela-browser',
            name: 'vela-browser',
            description: 'Vela 内置开源加速浏览器',
            source: 'builtin',
            sourceAgent: 'Vela',
            path: 'C:\\Vela\\builtin-skills\\vela-browser\\SKILL.md',
            digest: 'sha256:abc',
            ready: true,
            requiresFullAccess: false,
          },
        ],
        lastScannedAt: '2026-12-20T10:00:00.000Z',
        error: '',
      };
    },
    async scanHostSkills() {
      return this.listBotSkills!();
    },
    async getBotHome({botId}) {
      return {
        botId,
        homeDir: 'C:\\Vela\\homes\\b1',
        workDir: 'C:\\Vela\\homes\\b1\\work',
        customWorkDir: null,
        soulPath: 'C:\\Vela\\homes\\b1\\SOUL.md',
        memoryPath: 'C:\\Vela\\homes\\b1\\MEMORY.md',
        docRevision: 2,
        localDrift: {soul: false, memory: true},
      };
    },
    async syncBotHome(input) {
      return {
        botId: input.botId,
        homeDir: 'C:\\Vela\\homes\\b1',
        workDir: 'C:\\Vela\\homes\\b1\\work',
        customWorkDir: input.workspacePath ?? null,
        soulPath: 'C:\\Vela\\homes\\b1\\SOUL.md',
        memoryPath: 'C:\\Vela\\homes\\b1\\MEMORY.md',
        docRevision: input.docRevision,
        localDrift: {soul: false, memory: false},
      };
    },
    async openBotWorkspace() {
      return {ok: true, path: 'C:\\Vela\\homes\\b1\\work'};
    },
    async pickBotWorkspace() {
      return {ok: true, path: 'D:\\TradeWork'};
    },
    async importBotHomeDocument() {
      return {ok: true, body: '# Imported Memory'};
    },
    async getBotCapabilities({provider, permissionMode, useCoreMcp}) {
      return {
        provider,
        mode: permissionMode ?? 'default',
        sandboxLabel: '工作区只读沙箱',
        shellAllowed: false,
        fileWriteScope: 'workspace',
        coreMcpActive: Boolean(useCoreMcp),
        externalMcpNames: [],
        skillNames: ['vela-browser'],
        warnings: [],
      };
    },
    async runBotTidyUpNow({botId}) {
      return {ok: true, runId: `tidy-${botId}`, changed: true, summary: '已提炼 2 条新偏好'};
    },
    onBotNotificationClick(cb) {
      notifHandlers.add(cb);
      return () => {
        notifUnsubCount += 1;
        notifHandlers.delete(cb);
      };
    },
  };

  const mockWin = new MockWindow(wave2Bridge);
  const client = createBotDesktopClient({getWindow: () => mockWin});
  const receivedNotifs: {botId?: string | null; itemKey?: string | null}[] = [];
  const unsubNotif = client.onBotNotificationClick(payload => receivedNotifs.push(payload));

  const skills = await client.scanHostSkills();
  assert.equal(skills.available, true);
  assert.equal(skills.skills[0].name, 'vela-browser');
  assert.equal(client.getSnapshot().skills.skills.length, 1);

  const home = await client.getBotHome({botId: 'b1'});
  assert.equal(home?.localDrift.memory, true);
  const imported = await client.importBotHomeDocument({botId: 'b1', kind: 'memory'});
  assert.equal(imported.body, '# Imported Memory');
  const picked = await client.pickBotWorkspace();
  assert.equal(picked.path, 'D:\\TradeWork');

  const caps = await client.getBotCapabilities({provider: 'codex', useCoreMcp: true});
  assert.equal(caps?.coreMcpActive, true);
  assert.equal(caps?.sandboxLabel, '工作区只读沙箱');

  const tidy = await client.runBotTidyUpNow({botId: 'b1'});
  assert.equal(tidy.ok, true);
  assert.equal(tidy.changed, true);

  for (const h of notifHandlers) {
    h({botId: 'b1', itemKey: 'reply_reminder:rem-1', sourceKind: 'reply_reminder'});
  }
  assert.equal(receivedNotifs.length, 1);
  assert.equal(receivedNotifs[0].itemKey, 'reply_reminder:rem-1');

  mockWin.dispatch('trade-kit-session-changed');
  assert.equal(client.getSnapshot().skills.skills.length, 0);
  assert.equal(notifUnsubCount, 1);

  unsubNotif();
  client.dispose();
});

test('live catalogues hide unavailable, duplicate and non-chat entries and keep model capabilities', () => {
  const models = parseCodexModelsCache({models: [
    {slug: 'hidden', visibility: 'hide'},
    {slug: 'gpt-6.3-astra', supported_reasoning_levels: [{effort: 'ultra'}, 'persistent', 'unknown'],
      default_reasoning_level: 'persistent'},
    {slug: 'gpt-6.2-sol', context_window: 500_000},
  ]});
  assert.deepEqual(models.map(m => m.id), ['gpt-6.3-astra', 'gpt-6.2-sol']);
  assert.equal(resolveSwitchedEffort(null, models[0]), 'persistent');
  assert.equal(resolveSwitchedEffort('ultra', models[0]), 'ultra');
  assert.equal(findProviderModel('codex', models[1].id, models).contextWindow, 500_000);
  const live = parseOpenAiModelsList('glm', {data: [{id: 'glm-4.7'}, {id: 'GLM-4.7'}, {id: 'embedding-3'}]});
  assert.equal(live.length, 1);
  assert.equal(live[0].thinkingMode, 'boolean');
});

test('bot-desktop-client forwards saveGrantsWithDevice and saveTakeoverWithDevice and degrades cleanly on Web', async () => {
  const webClient = createBotDesktopClient({getWindow: () => null});
  const webGrants = await webClient.saveGrantsWithDevice({
    botId: 'b1',
    expectedScopeVersion: 1,
    coreGrants: {enabled: true},
  });
  assert.equal(webGrants.ok, false);
  assert.equal(webGrants.error, WEB_UNAVAILABLE_MESSAGE);
  const webTakeover = await webClient.saveTakeoverWithDevice({
    accountId: 'acc-1',
    expectedVersion: 1,
    takeoverMode: 'draft_only',
  });
  assert.equal(webTakeover.ok, false);
  assert.equal(webTakeover.error, WEB_UNAVAILABLE_MESSAGE);
  webClient.dispose();

  const {bridge} = createFakeBridge(makeReadyStatus());
  const calls: string[] = [];
  bridge.saveGrantsWithDevice = async input => {
    calls.push(`grants:${input.botId}:${input.expectedScopeVersion}`);
    return {ok: true, bot: {id: input.botId, scopeVersion: 2}, scopeVersion: 2};
  };
  bridge.saveTakeoverWithDevice = async input => {
    calls.push(`takeover:${input.accountId}:${input.takeoverMode}`);
    return {ok: true, account: {accountId: input.accountId, takeoverMode: input.takeoverMode}};
  };
  const win = new MockWindow(bridge);
  const client = createBotDesktopClient({getWindow: () => win});
  const g = await client.saveGrantsWithDevice({botId: 'b1', expectedScopeVersion: 1, coreGrants: {enabled: true}});
  assert.equal(g.ok, true);
  assert.equal(g.scopeVersion, 2);
  const t = await client.saveTakeoverWithDevice({accountId: 'acc-1', expectedVersion: 1, takeoverMode: 'draft_only', takeoverBotId: 'b1'});
  assert.equal(t.ok, true);
  assert.deepEqual(calls, ['grants:b1:1', 'takeover:acc-1:draft_only']);
  client.dispose();
});

test('W4: full-access grants, allowAll* mutual exclusion, and legacy non-escalation hold', () => {
  assert.equal(BOT_CORE_MODULE_KEYS.length, 11);
  assert.deepEqual(
    BOT_CORE_MODULE_META.map(m => m.key),
    [...BOT_CORE_MODULE_KEYS],
  );

  // Only explicit full-access upgrades include prospecting.
  const upgrade = buildFullAccessUpgrade();
  assert.equal(upgrade.permissionMode, 'full-access');
  assert.equal(upgrade.coreGrants.schemaVersion, 2);
  assert.equal(upgrade.coreGrants.enabled, true);
  assert.equal(upgrade.coreGrants.writeMode, 'direct');
  assert.equal(upgrade.coreGrants.allowAllAccounts, true);
  assert.deepEqual(upgrade.coreGrants.accountIds, []);
  assert.equal(upgrade.coreGrants.allowAllCompanies, true);
  assert.deepEqual(upgrade.coreGrants.companyIds, []);
  assert.equal(upgrade.coreGrants.allowAllCustomers, true);
  assert.equal(upgrade.coreGrants.allowProposals, true);
  assert.equal(isFullAccessCoreGrants(upgrade.coreGrants, upgrade.permissionMode), true);
  assert.equal(validateBotCoreGrants(upgrade.coreGrants).ok, true);
  assert.deepEqual(upgrade.coreGrants, FULL_ACCESS_BOT_CORE_GRANTS);
  assert.equal(upgrade.coreGrants.modules.prospecting, true);
  const old = JSON.parse(JSON.stringify(upgrade.coreGrants));
  delete old.modules.prospecting;
  const validated = validateBotCoreGrants(old);
  assert.ok(validated.ok);
  assert.equal(validated.value.modules.prospecting, false);
  for (const raw of [undefined, {}, old, {modules: {prospecting: true}}]) {
    assert.equal(normalizeBotCoreGrants(raw).modules.prospecting, false);
  }

  // Mutually exclusive allowAllAccounts / accountIds and allowAllCompanies / companyIds
  const accId = '11111111-1111-4111-8111-111111111111';
  const withSpecific = setCoreGrantsCompanyIds(
    setCoreGrantsAccountIds(upgrade.coreGrants, [accId, accId]),
    ['co-1', 'co-2', 'co-1'],
  );
  assert.equal(withSpecific.allowAllAccounts, false);
  assert.deepEqual(withSpecific.accountIds, [accId]);
  assert.equal(withSpecific.allowAllCompanies, false);
  assert.deepEqual(withSpecific.companyIds, ['co-1', 'co-2']);
  assert.equal(validateBotCoreGrants(withSpecific).ok, true);

  const backToAll = setCoreGrantsAllowAllCompanies(
    setCoreGrantsAllowAllAccounts(withSpecific, true),
    true,
  );
  assert.equal(backToAll.allowAllAccounts, true);
  assert.deepEqual(backToAll.accountIds, []);
  assert.equal(backToAll.allowAllCompanies, true);
  assert.deepEqual(backToAll.companyIds, []);
  assert.equal(validateBotCoreGrants(backToAll).ok, true);

  // Contradictory allowAll* + non-empty IDs is strictly rejected by validator
  const contradictory = {...upgrade.coreGrants, allowAllAccounts: true, accountIds: [accId]};
  assert.equal(validateBotCoreGrants(contradictory).ok, false);

  // Legacy 5-module record normalizes WITHOUT silently escalating new 5 modules, writeMode, or allowAll*
  const legacyRaw = {
    enabled: true,
    modules: {chat: true, crm: true, orders: true, products: false, kb: true},
    accountIds: [accId],
    companyIds: ['co-1'],
    allowAllCustomers: false,
    allowProposals: true,
  };
  assert.equal(isLegacyCoreGrantsRecord(legacyRaw), true);
  const normalizedLegacy = normalizeBotCoreGrants(legacyRaw);
  assert.equal(normalizedLegacy.schemaVersion, 2);
  assert.equal(normalizedLegacy.writeMode, 'propose');
  assert.equal(normalizedLegacy.allowAllAccounts, false);
  assert.equal(normalizedLegacy.allowAllCompanies, false);
  assert.equal(normalizedLegacy.modules.overview, false);
  assert.equal(normalizedLegacy.modules.glossary, false);
  assert.equal(normalizedLegacy.modules.companies, false);
  assert.equal(normalizedLegacy.modules.templates, false);
  assert.equal(normalizedLegacy.modules.settings, false);
  assert.equal(normalizedLegacy.modules.chat, true);
  assert.equal(normalizedLegacy.modules.products, false);
  assert.equal(botCoreGrantsExpand(legacyRaw, normalizedLegacy), false);
  assert.equal(botCoreGrantsExpand(legacyRaw, upgrade.coreGrants), true);

  // Delta description surfaces real incremental changes
  const delta = describeCoreGrantsDelta(legacyRaw, upgrade.coreGrants);
  assert.ok(delta.some(line => line.includes('直接编辑写入')));
  assert.ok(delta.some(line => line.includes('生意概览')));
  assert.ok(delta.some(line => line.includes('全部账号自动包含')));
  assert.ok(delta.some(line => line.includes('全部公司自动包含')));

  // Dirty settings draft is NEVER silently overwritten on remote reload
  const draftState = createBotSettingsDraft('bot-1', normalizedLegacy);
  const editedState = {
    ...draftState,
    draft: {...draftState.draft, writeMode: 'direct' as const},
  };
  const remoteSnapshot = {...normalizedLegacy, allowAllCustomers: true};
  const reconciledDirty = reconcileBotSettingsDraft(editedState, 'bot-1', remoteSnapshot);
  assert.equal(reconciledDirty.draft.writeMode, 'direct');
  assert.equal(reconciledDirty.draft.allowAllCustomers, false);
  assert.equal(reconciledDirty.remoteUpdated, true);

  // Clean draft adopts remote update silently
  const reconciledClean = reconcileBotSettingsDraft(draftState, 'bot-1', remoteSnapshot);
  assert.equal(reconciledClean.draft.allowAllCustomers, true);
  assert.equal(reconciledClean.remoteUpdated, false);

  // Provider capability distinguishes Kimi CLI vs Kimi API key account
  assert.equal(providerSupportsHostMcp('kimi', 'managed_cli'), true);
  assert.equal(providerSupportsHostMcp('kimi', 'api_key'), false);
  assert.equal(describeProviderMcpSupport('kimi', 'api_key').coreMcpLabel, 'API 工具循环');
  assert.ok(describeProviderMcpSupport('kimi', 'api_key').unavailableReason?.includes('Kimi CLI'));
});

test('W4: BotSettingsView computes access honestly without permission-matrix walls and keeps dirty notice', () => {
  const settingsSource = readFileSync(join(process.cwd(), 'src/bots/BotSettingsView.tsx'), 'utf8');
  assert.ok(settingsSource.includes('resolveBotAccessPresentation'));
  assert.ok(settingsSource.includes('开启完全访问'));
  assert.ok(settingsSource.includes('配置已更新，保留你的草稿'));
  assert.equal(settingsSource.includes('高级数据权限'), false);
  assert.equal(settingsSource.includes('BOT_CORE_MODULE_META'), false);
  assert.equal(settingsSource.includes('一键全开所有权限'), false);
  assert.equal(settingsSource.includes('绑定当前电脑'), false);
  assert.equal(
    settingsSource.includes('系统会在中台分析轮次自动隔离外部写命令与浏览器登录态'),
    false,
    'Old misleading mutual-exclusion warning must be removed',
  );
  assert.equal(
    settingsSource.includes('仅在非中台、本机完全访问会话下可用'),
    false,
    'Old non-core-only skill restriction wording must be removed',
  );

  const botsPageSource = readFileSync(join(process.cwd(), 'src/bots/BotsPage.tsx'), 'utf8');
  assert.equal(botsPageSource.includes('设置 → 连接器'), false, 'Dead connectors guidance must be removed');
  assert.ok(botsPageSource.includes('设置 → 工作区能力'));

  const mcpSource = readFileSync(join(process.cwd(), 'src/bots/McpServersSettings.tsx'), 'utf8');
  assert.ok(mcpSource.includes('VELA_CORE_WRITE_TOOLS'));
  assert.ok(mcpSource.includes('项直接写入'));
  assert.equal(
    mcpSource.includes('所有写变更均进入「需要你」由人工确认后落库'),
    false,
    'Old readonly+propose-only copy in McpServersSettings must be updated',
  );
});

test('R1 BLOCKER 1 & 8: CRM policy save omits unapproved accounts and access presentation reflects actual coreGrants', () => {
  // BLOCKER 1: Disabling daily CRM sorting never attaches unapproved accounts or desktopConfirmed
  const disabling = buildCrmPolicySavePatch(
    {version: 3, enabled: true, localTime: '21:30', attachmentMode: 'off'},
    {enabled: false, localTime: '21:30', attachmentMode: 'off'},
  );
  assert.equal(disabling.needsConsent, false);
  assert.equal(disabling.needsDeviceForTime, false);
  assert.equal(disabling.patch.enabled, false);
  assert.equal(disabling.patch.expectedVersion, 3);
  assert.equal('approvedAccounts' in disabling.patch, false);
  assert.equal('desktopConfirmed' in disabling.patch, false);

  // Expanding daily schedule requires explicit consent and does not fake desktopConfirmed
  const enabling = buildCrmPolicySavePatch(
    {version: 3, enabled: false, localTime: '21:30', attachmentMode: 'off'},
    {enabled: true, localTime: '21:30', attachmentMode: 'off'},
  );
  assert.equal(enabling.needsConsent, true);
  assert.equal('desktopConfirmed' in enabling.patch, false);
  assert.equal('approvedAccounts' in enabling.patch, false);

  // Explicit account approval patch only runs after consent modal
  const accA = {
    id: 'acc-a',
    platform: 'whatsapp' as const,
    label: '旧版主号',
    displayPhone: '+86 138 0000 0001',
    status: 'active' as const,
    aclEpoch: 4,
    approved: false,
    approvalStale: true,
  };
  const accB = {
    id: 'acc-b',
    platform: 'zalo' as const,
    label: '新增副号',
    displayPhone: '+84 90 000 0002',
    status: 'active' as const,
    aclEpoch: 1,
    approved: false,
    approvalStale: false,
  };
  const accC = {
    id: 'acc-c',
    platform: 'whatsapp' as const,
    label: '有效老号',
    displayPhone: '+86 138 0000 0003',
    status: 'active' as const,
    aclEpoch: 2,
    approved: true,
    approvalStale: false,
  };

  // R2 Scenario A: stale ACL account (policy A@3 vs live A@4) is NEVER treated as approved
  assert.equal(isCrmAccountEffectivelyApproved(accA, [{accountId: 'acc-a', aclEpoch: 3}]), false);
  assert.equal(
    isCrmAccountEffectivelyApproved(
      {id: 'acc-a', status: 'active', aclEpoch: 4},
      [{accountId: 'acc-a', aclEpoch: 3}],
    ),
    false,
  );
  const scenarioA = classifyCrmOwnAccounts([accA], [{accountId: 'acc-a', aclEpoch: 3}]);
  assert.equal(scenarioA.approvedAccounts.length, 0);
  assert.equal(scenarioA.pendingAccounts.length, 1);
  assert.equal(scenarioA.pendingAccounts[0]?.account.id, 'acc-a');
  assert.equal(scenarioA.pendingAccounts[0]?.stale, true);

  // R2 Scenario B: mixed stale A@4 + new B@1 + valid C@2 -> lists A and B, never silently re-approves unlisted A@4
  const policyMixed = {
    version: 4,
    enabled: true,
    localTime: '21:30',
    attachmentMode: 'off' as const,
    approvedAccounts: [
      {accountId: 'acc-a', aclEpoch: 3},
      {accountId: 'acc-c', aclEpoch: 2},
    ],
  };
  const scenarioB = classifyCrmOwnAccounts([accA, accB, accC], policyMixed.approvedAccounts);
  assert.deepEqual(scenarioB.approvedAccounts.map(a => a.id), ['acc-c']);
  assert.deepEqual(
    scenarioB.pendingAccounts.map(p => ({id: p.account.id, stale: p.stale})),
    [{id: 'acc-a', stale: true}, {id: 'acc-b', stale: false}],
  );
  const snapshotB = snapshotPendingCrmApprovals(scenarioB.pendingAccounts);
  const builtFull = buildCrmApproveAccountsPatch(policyMixed, [accA, accB, accC], snapshotB);
  assert.equal(builtFull.ok, true);
  if (builtFull.ok) {
    assert.equal(builtFull.patch.desktopConfirmed, true);
    assert.deepEqual(builtFull.patch.approvedAccounts, [
      {accountId: 'acc-c', aclEpoch: 2},
      {accountId: 'acc-a', aclEpoch: 4},
      {accountId: 'acc-b', aclEpoch: 1},
    ]);
  }
  // Confirming only explicit [B@1] keeps valid C@2 + B@1 and NEVER silently sneaks in expired A@3 or A@4
  const builtOnlyB = buildCrmApproveAccountsPatch(
    policyMixed,
    [accA, accB, accC],
    [{accountId: 'acc-b', aclEpoch: 1}],
  );
  assert.equal(builtOnlyB.ok, true);
  if (builtOnlyB.ok) {
    assert.deepEqual(builtOnlyB.patch.approvedAccounts, [
      {accountId: 'acc-c', aclEpoch: 2},
      {accountId: 'acc-b', aclEpoch: 1},
    ]);
  }
  // Drift detection: epoch bump or new account between modal open and confirm is caught and rejected
  assert.equal(hasCrmPendingApprovalDrift(snapshotB, [accA, accB, accC], policyMixed.approvedAccounts), false);
  const bumpedA = {...accA, aclEpoch: 5};
  assert.equal(hasCrmPendingApprovalDrift(snapshotB, [bumpedA, accB, accC], policyMixed.approvedAccounts), true);
  const rejectedOnDrift = buildCrmApproveAccountsPatch(policyMixed, [bumpedA, accB, accC], snapshotB);
  assert.equal(rejectedOnDrift.ok, false);

  // BLOCKER 8: Access presentation strictly follows actual coreGrants
  const fullView = resolveBotAccessPresentation({
    permissionMode: 'full-access',
    coreGrants: FULL_ACCESS_BOT_CORE_GRANTS,
  });
  assert.equal(fullView.isFullAccess, true);
  assert.equal(fullView.badgeLabel, '完全访问');
  assert.equal(fullView.summaryDesc, '已对 Agent 开放全部工作区数据与工具');

  const disabledView = resolveBotAccessPresentation({
    permissionMode: 'full-access',
    coreGrants: {...FULL_ACCESS_BOT_CORE_GRANTS, enabled: false},
  });
  assert.equal(disabledView.isFullAccess, false);
  assert.equal(disabledView.enabled, false);
  assert.ok(disabledView.statusTitle.includes('受限访问（未完全开放）'));

  const missingGrantsView = resolveBotAccessPresentation({
    permissionMode: 'full-access',
    coreGrants: undefined,
  });
  assert.equal(missingGrantsView.isFullAccess, false);
  assert.equal(missingGrantsView.enabled, false);

  const partialView = resolveBotAccessPresentation({
    permissionMode: 'full-access',
    coreGrants: {
      ...FULL_ACCESS_BOT_CORE_GRANTS,
      modules: {...FULL_ACCESS_BOT_CORE_GRANTS.modules, prospecting: false},
    },
  });
  assert.equal(partialView.isFullAccess, false);
  assert.equal(partialView.enabled, true);
  assert.ok(partialView.summaryDesc.includes('受限访问（未完全开放）'));
});

test('W4: readableError strips Electron IPC wrappers, maps busy/cancelled, and hides mixed English diagnostics', () => {
  const fallback = '操作未完成，请稍后重试。';
  assert.equal(
    readableError("Error invoking remote method 'bot:start-chat-turn': Error: 本机正在运行，请稍后重试", fallback),
    '上一条还在处理，请稍候再试。',
  );
  assert.equal(
    readableError("Error invoking remote method 'bot:start-chat-turn': Error: busy", fallback),
    '上一条还在处理，请稍候再试。',
  );
  assert.equal(
    readableError("Error invoking remote method 'bot:start-chat-turn': Error: 请输入要发送的消息", fallback),
    '请输入要发送的消息',
  );
  assert.equal(
    readableError("Error invoking remote method 'bot:run': Error: cancelled", fallback),
    '已停止当前操作。',
  );
  assert.equal(
    readableError('执行异常：Cannot read properties of undefined', fallback),
    fallback,
  );
  assert.equal(
    readableError('启动失败：spawn codex ENOENT', fallback),
    fallback,
  );
  assert.equal(
    readableError('翻译请求已取消'),
    '翻译已取消，中文报价已保留。请重新生成译文。',
  );
});

test('W4: bot-desktop-client normalizes startBotChatTurn rejections and structured failures with code & receipts', async () => {
  const {bridge} = createFakeBridge(makeReadyStatus());
  let mode: 'reject_busy' | 'ok_receipts' | 'fail_cancelled' | 'reject_ipc_raw' = 'reject_busy';
  bridge.startBotChatTurn = async input => {
    if (mode === 'reject_busy') {
      throw new Error("Error invoking remote method 'bot:start-chat-turn': Error: 本机正在运行，请稍后重试");
    }
    if (mode === 'fail_cancelled') {
      return {
        ok: false,
        runId: 'run-c1',
        chatId: input.chatId,
        codexThreadId: null,
        text: '',
        code: 'cancelled',
        error: '已停止生成',
      };
    }
    if (mode === 'reject_ipc_raw') {
      throw new Error("Error invoking remote method 'bot:start-chat-turn': TypeError: cannot read property of null");
    }
    return {
      ok: true,
      runId: 'run-ok',
      chatId: input.chatId,
      codexThreadId: 'th-1',
      text: '已更新客户资料',
      receipts: [{opId: 'op-1', tool: 'vela_crm_update_customer', status: 'committed'}],
      error: '',
    };
  };
  const win = new MockWindow(bridge);
  const client = createBotDesktopClient({getWindow: () => win});

  const busyRes = await client.startBotChatTurn({chatId: 'c1', botName: 'B', prompt: 'hi'});
  assert.equal(busyRes.ok, false);
  assert.equal(busyRes.code, 'busy');
  assert.equal(busyRes.error, '上一条还在处理，消息已保留');

  mode = 'fail_cancelled';
  const cancelRes = await client.startBotChatTurn({chatId: 'c1', botName: 'B', prompt: 'hi'});
  assert.equal(cancelRes.ok, false);
  assert.equal(cancelRes.code, 'cancelled');
  assert.equal(cancelRes.error, '已停止生成。');

  mode = 'reject_ipc_raw';
  const rawErrRes = await client.startBotChatTurn({chatId: 'c1', botName: 'B', prompt: 'hi'});
  assert.equal(rawErrRes.ok, false);
  assert.equal(rawErrRes.code, 'error');
  assert.equal(rawErrRes.error.includes('Error invoking remote method'), false);

  mode = 'ok_receipts';
  const okRes = await client.startBotChatTurn({chatId: 'c1', botName: 'B', prompt: 'hi'});
  assert.equal(okRes.ok, true);
  assert.deepEqual(okRes.receipts, [{opId: 'op-1', tool: 'vela_crm_update_customer', status: 'committed'}]);

  client.dispose();
});

test('Browser Bot Stage 3: normalizeTakeoverPolicy defaults, clamping, describeTakeoverMode, RISK_FLAG_LABELS, and formatAutoSendCountdown', () => {
  const defaults = normalizeTakeoverPolicy();
  assert.equal(defaults.delaySeconds, 600);
  assert.equal(defaults.activeFrom, '00:00');
  assert.equal(defaults.activeTo, '00:00');
  assert.equal(defaults.weekdaysOnly, false);
  assert.equal(defaults.deliveryChannel, 'browser_native');
  assert.equal(defaults.batchPreGenerate, true);
  assert.equal(defaults.idleThresholdSeconds, 60);
  assert.equal(defaults.jitterMinSeconds, 45);
  assert.equal(defaults.jitterMaxSeconds, 120);
  assert.equal(defaults.cooldownHours, 24);
  assert.equal(defaults.maxPerHour, 5);
  assert.equal(defaults.maxPerDay, 20);
  assert.equal(defaults.guardCommercialRisk, true);
  assert.equal(defaults.allowAutoSwitchChat, true);
  assert.deepEqual(defaults.silentActivation, {
    enabled: false,
    silentDays: 7,
    dailyTime: '10:00',
    autoSendAfterMinutes: 10,
  });

  // Clamping & jitterMin <= jitterMax invariant + invalid time fallback
  const custom = normalizeTakeoverPolicy({
    delaySeconds: 10,
    activeFrom: '25:99',
    activeTo: '22:30',
    jitterMinSeconds: 180,
    jitterMaxSeconds: 60,
    idleThresholdSeconds: 2,
    silentActivation: {
      enabled: true,
      silentDays: 0,
      dailyTime: 'bad',
      autoSendAfterMinutes: 999,
    },
  });
  assert.equal(custom.delaySeconds, 60);
  assert.equal(custom.activeFrom, '00:00');
  assert.equal(custom.activeTo, '22:30');
  assert.equal(custom.jitterMinSeconds, 180);
  assert.equal(custom.jitterMaxSeconds, 180);
  assert.equal(custom.idleThresholdSeconds, 10);
  assert.deepEqual(custom.silentActivation, {
    enabled: true,
    silentDays: 1,
    dailyTime: '10:00',
    autoSendAfterMinutes: 120,
  });

  // describeTakeoverMode reflects mode + deliveryChannel accurately
  const draftMode = describeTakeoverMode('draft_only');
  assert.equal(draftMode.label, '批量生成草稿待确认');
  assert.ok(draftMode.description.includes('需要你'));

  const browserAuto = describeTakeoverMode('auto_guarded');
  assert.equal(browserAuto.label, '浏览器自动化受控回复');
  assert.ok(browserAuto.description.includes('00:00'));
  assert.equal(browserAuto.description.includes('网页通道仍只生成草稿'), false);

  const officialAuto = describeTakeoverMode('auto_guarded', {deliveryChannel: 'official_api'});
  assert.equal(officialAuto.label, '官方 API 受控回复');

  const draftFallback = describeTakeoverMode('auto_guarded', {deliveryChannel: 'draft_only'});
  assert.ok(draftFallback.label.includes('草稿'));

  // RISK_FLAG_LABELS coverage
  assert.equal(describeRiskFlag('discount'), '涉及折扣让利');
  assert.equal(describeRiskFlag('contract'), '涉及合同或正式条款');
  assert.equal(describeRiskFlag('dispatched_unconfirmed'), '已派发按键但未确认发出');
  assert.equal(describeRiskFlag('unknown'), '发送状态未明，需人工核对');
  assert.equal(describeRiskFlag('user_active'), '业务员正在操作电脑，已顺延');
  assert.equal(describeRiskFlag('auto_send_blocked'), '已停止自动发送，需人工确认');

  // formatAutoSendCountdown
  const baseNow = Date.parse('2026-12-23T02:00:00.000Z');
  assert.equal(formatAutoSendCountdown(null, baseNow), null);
  assert.equal(formatAutoSendCountdown('invalid', baseNow), null);
  assert.equal(formatAutoSendCountdown('2026-12-23T01:59:00.000Z', baseNow), '即将自动发');
  assert.equal(formatAutoSendCountdown('2026-12-23T02:00:30.000Z', baseNow), '即将自动发');
  assert.equal(formatAutoSendCountdown('2026-12-23T02:08:00.000Z', baseNow), '约 8 分钟后自动发');
  assert.equal(formatAutoSendCountdown('2026-12-23T03:15:00.000Z', baseNow), '约 1 小时 15 分钟后自动发');
});

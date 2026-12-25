import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {
  isValidBotContextScopeKey,
  normalizeBotContextScopeKey,
  type BotChatMessage,
  type BotProfile,
} from '../bot-types.ts';
import type {BotProviderSummary} from '../bot-desktop-bridge.ts';
import {
  GLOBAL_BOT_OFFLINE_COPY,
  appendScopedChatMessage,
  applySessionModelOverrideChange,
  buildExpandToBotsUrl,
  createScopedBotSessionStore,
  deriveRouteBotContext,
  mergeScopedChatMessages,
  resetScopedStoreIfSessionChanged,
  resolveEffectiveScopedModel,
  setScopedAttachments,
  setScopedDetached,
  setScopedDraft,
  shouldApplyScopedChatFetch,
  shouldApplyScopedTurnStream,
  shouldPersistScopedTurnReply,
} from './global-bot-state.ts';

const MOCK_PROVIDERS: BotProviderSummary[] = [
  {
    id: 'codex',
    name: 'Codex',
    kind: 'cli',
    cliInstalled: true,
    cliVersion: '0.1',
    activeAccountId: 'acc-1',
    defaultModelId: 'gpt-5.4',
    models: [
      {
        id: 'gpt-5.4',
        provider: 'codex',
        label: 'GPT-5.4',
        thinkingMode: 'effort',
        efforts: [
          {value: 'low', label: '低'},
          {value: 'medium', label: '中'},
          {value: 'high', label: '高'},
        ],
        defaultEffort: 'medium',
        contextWindow: 200000,
      },
    ],
    accounts: [],
    loginInProgress: false,
    pendingLoginUrl: null,
    error: '',
  },
  {
    id: 'glm',
    name: 'GLM',
    kind: 'api',
    cliInstalled: false,
    cliVersion: '',
    activeAccountId: 'glm-1',
    defaultModelId: 'glm-4.7',
    models: [
      {
        id: 'glm-4.7',
        provider: 'glm',
        label: 'GLM-4.7',
        thinkingMode: 'boolean',
        efforts: [],
        defaultThinkingEnabled: true,
        contextWindow: 128000,
      },
    ],
    accounts: [],
    loginInProgress: false,
    pendingLoginUrl: null,
    error: '',
  },
];

const MOCK_BOT: Pick<BotProfile, 'agent' | 'model' | 'effort' | 'reasoningEffort' | 'thinkingEnabled'> = {
  agent: 'codex',
  model: 'gpt-5.4',
  effort: 'medium',
  reasoningEffort: 'medium',
  thinkingEnabled: false,
};

test('context_scope_key validation accepts explicit object keys and rejects malformed values', () => {
  assert.equal(normalizeBotContextScopeKey('chat:22222222-2222-4222-8222-222222222222'), 'chat:22222222-2222-4222-8222-222222222222');
  assert.equal(normalizeBotContextScopeKey('customer:cust-a'), 'customer:cust-a');
  assert.equal(normalizeBotContextScopeKey('order:OR-2026-001'), 'order:OR-2026-001');
  assert.equal(normalizeBotContextScopeKey('product:prod_1'), 'product:prod_1');
  assert.equal(normalizeBotContextScopeKey('prospecting:dossier'), 'prospecting:dossier');
  assert.equal(isValidBotContextScopeKey('page:overview'), true);

  assert.equal(normalizeBotContextScopeKey(''), null);
  assert.equal(normalizeBotContextScopeKey('unknown:abc'), null);
  assert.equal(normalizeBotContextScopeKey('customer:bad space'), null);
  assert.equal(normalizeBotContextScopeKey('customer:bad\0null'), null);
  assert.equal(normalizeBotContextScopeKey(`customer:${'a'.repeat(170)}`), null);
});

test('deriveRouteBotContext returns null for /chat and /bots and explicit scopes for business pages', () => {
  assert.equal(deriveRouteBotContext('/chat'), null);
  assert.equal(deriveRouteBotContext('/chat/whatsapp'), null);
  assert.equal(deriveRouteBotContext('/bots'), null);
  assert.equal(deriveRouteBotContext('/bots/prefill/run-1'), null);

  assert.equal(deriveRouteBotContext('/')?.scopeKey, 'page:overview');
  assert.equal(deriveRouteBotContext('/prospecting')?.scopeKey, 'prospecting:research');
  assert.equal(deriveRouteBotContext('/prospecting/leads')?.scopeKey, 'prospecting:leads');
  assert.equal(deriveRouteBotContext('/prospecting/research')?.scopeKey, 'prospecting:research');
  assert.equal(deriveRouteBotContext('/prospecting/invalid')?.scopeKey, 'prospecting:research');
  assert.equal(deriveRouteBotContext('/prospecting', '?tab=outreach')?.scopeKey, 'prospecting:outreach');
  assert.equal(deriveRouteBotContext('/prospecting', '?tab=invalid')?.scopeKey, 'prospecting:research');
  assert.equal(deriveRouteBotContext('/customers')?.scopeKey, 'page:customers');
  assert.equal(deriveRouteBotContext('/orders/ord-9/buyer')?.scopeKey, 'order:ord-9');
  assert.equal(deriveRouteBotContext('/library')?.scopeKey, 'page:library');
});

test('scoped drafts, attachments, and chat detach/restore isolate A vs B and reset on company/account switch', () => {
  let store = createScopedBotSessionStore('user-1:company-a');
  store = setScopedDraft(store, 'customer:A', 'Ask about A delivery');
  store = setScopedDraft(store, 'customer:B', 'Ask about B price');
  store = setScopedAttachments(store, 'customer:A', [{name: 'a.pdf', mimeType: 'application/pdf', size: 120}]);
  store = setScopedDetached(store, 'chat:t1', true);

  assert.equal(store.draftByScope['customer:A'], 'Ask about A delivery');
  assert.equal(store.draftByScope['customer:B'], 'Ask about B price');
  assert.equal(store.attachmentsByScope['customer:A']?.length, 1);
  assert.equal(store.attachmentsByScope['customer:B'], undefined);
  assert.equal(store.detachedByScope['chat:t1'], true);
  assert.equal(store.detachedByScope['chat:t2'], undefined);

  store = setScopedDetached(store, 'chat:t1', false);
  assert.equal(store.detachedByScope['chat:t1'], false);

  // Switching company or account wipes all in-memory drafts, attachments, and overrides.
  const sameSession = resetScopedStoreIfSessionChanged(store, 'user-1:company-a');
  assert.equal(sameSession, store);
  const switchedCompany = resetScopedStoreIfSessionChanged(store, 'user-1:company-b');
  assert.deepEqual(switchedCompany.draftByScope, {});
  assert.deepEqual(switchedCompany.attachmentsByScope, {});
  assert.deepEqual(switchedCompany.detachedByScope, {});
  assert.deepEqual(switchedCompany.modelOverrideByScope, {});
});

test('late-response guards prevent object A delayed replies from bleeding into object B or another account', () => {
  assert.equal(
    shouldApplyScopedChatFetch({
      requestSessionKey: 'u1:c1',
      currentSessionKey: 'u1:c1',
      requestScopeKey: 'customer:A',
      currentScopeKey: 'customer:A',
      requestSeq: 2,
      latestSeq: 2,
      aborted: false,
    }),
    true,
  );
  // Switched from A to B while A fetch was in flight -> reject applying to B's view.
  assert.equal(
    shouldApplyScopedChatFetch({
      requestSessionKey: 'u1:c1',
      currentSessionKey: 'u1:c1',
      requestScopeKey: 'customer:A',
      currentScopeKey: 'customer:B',
      requestSeq: 2,
      latestSeq: 3,
      aborted: false,
    }),
    false,
  );
  // Running turn in chat-A streams only when viewing chat-A, yet still persists for same session.
  assert.equal(
    shouldApplyScopedTurnStream({
      turnSessionKey: 'u1:c1',
      currentSessionKey: 'u1:c1',
      turnChatId: 'chat-a',
      activeChatId: 'chat-b',
    }),
    false,
  );
  assert.equal(
    shouldPersistScopedTurnReply({turnSessionKey: 'u1:c1', currentSessionKey: 'u1:c1'}),
    true,
  );
  // Switched user/company -> never persist into new session.
  assert.equal(
    shouldPersistScopedTurnReply({turnSessionKey: 'u1:c1', currentSessionKey: 'u2:c1'}),
    false,
  );
});

test('session-level model/thinking overrides preserve preferences across GLM<->GPT without mutating global bot profile', () => {
  const botSnapshot = structuredClone(MOCK_BOT);
  let store = createScopedBotSessionStore('u1:c1');

  // Switch scope A to GLM and turn thinkingEnabled ON -> only scope A changes, global MOCK_BOT untouched.
  store = applySessionModelOverrideChange(store, 'chat:A', botSnapshot, MOCK_PROVIDERS, {
    kind: 'model',
    provider: 'glm',
    model: 'glm-4.7',
    effort: null,
    thinkingEnabled: true,
  });
  store = applySessionModelOverrideChange(store, 'chat:A', botSnapshot, MOCK_PROVIDERS, {
    kind: 'thinking',
    thinkingEnabled: true,
  });
  // Switch scope A back to Codex GPT-5.4 -> does NOT wipe stored thinkingEnabled for GLM round-trip!
  store = applySessionModelOverrideChange(store, 'chat:A', botSnapshot, MOCK_PROVIDERS, {
    kind: 'model',
    provider: 'codex',
    model: 'gpt-5.4',
    effort: 'high',
  });
  store = applySessionModelOverrideChange(store, 'chat:A', botSnapshot, MOCK_PROVIDERS, {
    kind: 'effort',
    effort: 'high',
  });
  // Switch back to GLM -> thinkingEnabled is still true!
  store = applySessionModelOverrideChange(store, 'chat:A', botSnapshot, MOCK_PROVIDERS, {
    kind: 'model',
    provider: 'glm',
    model: 'glm-4.7',
    effort: null,
  });

  const resolvedA = resolveEffectiveScopedModel(botSnapshot, MOCK_PROVIDERS, store.modelOverrideByScope['chat:A']);
  assert.equal(resolvedA.provider, 'glm');
  assert.equal(resolvedA.thinkingEnabled, true);

  // Scope B has no override -> still uses unmodified global bot defaults.
  const resolvedB = resolveEffectiveScopedModel(botSnapshot, MOCK_PROVIDERS, store.modelOverrideByScope['chat:B']);
  assert.equal(resolvedB.provider, 'codex');
  assert.equal(resolvedB.effort, 'medium');
  assert.deepEqual(botSnapshot, MOCK_BOT);

  assert.equal(buildExpandToBotsUrl('bot-1', 'chat-9'), '/bots?bot=bot-1&chat=chat-9');
  assert.equal(buildExpandToBotsUrl('bot-1', null), '/bots?bot=bot-1');
});

function makeMessage(id: string, role: 'user' | 'assistant', content: string, status: 'done' | 'error' = 'done'): BotChatMessage {
  return {
    id,
    botId: 'bot-1',
    chatId: 'chat-1',
    role,
    content,
    status,
    createdAt: '2026-12-25T10:00:00Z',
  };
}

test('mergeScopedChatMessages and appendScopedChatMessage preserve locally appended messages and deduplicate by id', () => {
  const m1 = makeMessage('m1', 'user', '历史提问');
  const m2 = makeMessage('m2', 'assistant', '历史回复');
  const m3 = makeMessage('m3', 'user', '刚发出的消息');
  const m4 = makeMessage('m4', 'assistant', GLOBAL_BOT_OFFLINE_COPY.replyNotice, 'error');

  // Late history fetch returning [m1, m2] must not overwrite locally appended [m3, m4].
  const mergedAfterSend = mergeScopedChatMessages([m1, m2, m3, m4], [m1, m2]);
  assert.deepEqual(mergedAfterSend.map(m => m.id), ['m1', 'm2', 'm3', 'm4']);

  // Initial history fetch returning [m1, m2] after a message was sent before history arrived keeps history first, then local message.
  const mergedInitialRace = mergeScopedChatMessages([m3], [m1, m2]);
  assert.deepEqual(mergedInitialRace.map(m => m.id), ['m1', 'm2', 'm3']);

  // Duplicate IDs across fetched and local lists collapse cleanly without duplicating entries.
  const m2Updated = makeMessage('m2', 'assistant', '服务端最新回复');
  const mergedDedup = mergeScopedChatMessages([m1, m2, m3, m3], [m1, m2Updated]);
  assert.deepEqual(mergedDedup.map(m => m.id), ['m1', 'm2', 'm3']);
  assert.equal(mergedDedup[1].content, '服务端最新回复');

  // appendScopedChatMessage appends unseen IDs and replaces existing IDs in place.
  const appended = appendScopedChatMessage([m1, m2], m3);
  assert.deepEqual(appended.map(m => m.id), ['m1', 'm2', 'm3']);
  const replaced = appendScopedChatMessage(appended, m2Updated);
  assert.deepEqual(replaced.map(m => m.id), ['m1', 'm2', 'm3']);
  assert.equal(replaced[1].content, '服务端最新回复');
});

test('offline copy across GlobalBotSidebar, ChatBotTab, and GlobalBotContext avoids false auto-processing promises', () => {
  const falseAutoPromise = /将在上线后处理|等电脑上线后处理|上线后自动处理|上线后自动回复|自动回放/;
  const copyValues = Object.values(GLOBAL_BOT_OFFLINE_COPY);
  for (const text of copyValues) {
    assert.equal(falseAutoPromise.test(text), false, `Offline copy must not promise auto-processing: ${text}`);
  }
  assert.match(GLOBAL_BOT_OFFLINE_COPY.banner, /保存.*桌面端继续处理/);
  assert.match(GLOBAL_BOT_OFFLINE_COPY.placeholder, /保存.*桌面端继续处理/);
  assert.match(GLOBAL_BOT_OFFLINE_COPY.replyNotice, /保存.*桌面端继续处理/);

  const sidebarSrc = readFileSync(join(process.cwd(), 'src/app/GlobalBotSidebar.tsx'), 'utf8');
  const chatBotTabSrc = readFileSync(join(process.cwd(), 'src/chat/ChatBotTab.tsx'), 'utf8');
  const contextSrc = readFileSync(join(process.cwd(), 'src/shared/GlobalBotContext.tsx'), 'utf8');
  for (const [name, src] of [
    ['GlobalBotSidebar.tsx', sidebarSrc],
    ['ChatBotTab.tsx', chatBotTabSrc],
    ['GlobalBotContext.tsx', contextSrc],
  ]) {
    assert.equal(falseAutoPromise.test(src), false, `${name} must not promise automatic offline processing`);
    assert.ok(src.includes('GLOBAL_BOT_OFFLINE_COPY'), `${name} should use shared GLOBAL_BOT_OFFLINE_COPY`);
  }
});

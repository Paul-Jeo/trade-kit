import assert from 'node:assert/strict';
import test from 'node:test';
import {isValidBotContextScopeKey, normalizeBotContextScopeKey, type BotProfile} from '../bot-types.ts';
import type {BotProviderSummary} from '../bot-desktop-bridge.ts';
import {
  applySessionModelOverrideChange,
  buildExpandToBotsUrl,
  createScopedBotSessionStore,
  deriveRouteBotContext,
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

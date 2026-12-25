import type {
  BotChatAttachmentInput,
  BotEffortLevel,
  BotModelCapability,
  BotProviderId,
  BotProviderSummary,
} from '../bot-desktop-bridge.ts';
import {findProviderModel, resolveSwitchedEffort} from '../bot-models.ts';
import type {BotProfile} from '../bot-types.ts';
import {
  resolveQueuedBotModelPatch,
  type ProviderModelPickerChange,
} from './provider-model-picker-state.ts';

export interface RouteBotContext {
  scopeKey: string;
  label: string;
  kindLabel: string;
  summary?: string;
}

export interface BotSessionModelOverride {
  agent: BotProviderId;
  model: string;
  effort: BotEffortLevel | null;
  thinkingEnabled?: boolean;
}

export interface ScopedBotSessionStore {
  sessionKey: string;
  draftByScope: Record<string, string>;
  attachmentsByScope: Record<string, BotChatAttachmentInput[]>;
  detachedByScope: Record<string, boolean>;
  modelOverrideByScope: Record<string, BotSessionModelOverride>;
}

export function createScopedBotSessionStore(sessionKey: string): ScopedBotSessionStore {
  return {
    sessionKey,
    draftByScope: {},
    attachmentsByScope: {},
    detachedByScope: {},
    modelOverrideByScope: {},
  };
}

export function resetScopedStoreIfSessionChanged(
  store: ScopedBotSessionStore,
  nextSessionKey: string,
): ScopedBotSessionStore {
  if (store.sessionKey === nextSessionKey) return store;
  return createScopedBotSessionStore(nextSessionKey);
}

export function setScopedDraft(
  store: ScopedBotSessionStore,
  scopeKey: string,
  draft: string,
): ScopedBotSessionStore {
  if ((store.draftByScope[scopeKey] ?? '') === draft) return store;
  return {
    ...store,
    draftByScope: {...store.draftByScope, [scopeKey]: draft},
  };
}

export function setScopedAttachments(
  store: ScopedBotSessionStore,
  scopeKey: string,
  attachments: BotChatAttachmentInput[],
): ScopedBotSessionStore {
  return {
    ...store,
    attachmentsByScope: {...store.attachmentsByScope, [scopeKey]: attachments},
  };
}

export function setScopedDetached(
  store: ScopedBotSessionStore,
  scopeKey: string,
  detached: boolean,
): ScopedBotSessionStore {
  if (Boolean(store.detachedByScope[scopeKey]) === detached) return store;
  return {
    ...store,
    detachedByScope: {...store.detachedByScope, [scopeKey]: detached},
  };
}

export function resolveEffectiveScopedModel(
  bot: Pick<BotProfile, 'agent' | 'model' | 'effort' | 'reasoningEffort' | 'thinkingEnabled'> | null,
  providers: readonly BotProviderSummary[],
  override: BotSessionModelOverride | null | undefined,
): {
  provider: BotProviderId;
  modelCap: BotModelCapability;
  effort: BotEffortLevel | null;
  storedEffort: BotEffortLevel | null;
  thinkingEnabled: boolean;
  storedThinkingEnabled: boolean | null;
} {
  const provider: BotProviderId = override?.agent ?? bot?.agent ?? 'codex';
  const summary = providers.find(p => p.id === provider) ?? null;
  const rawModel = override ? override.model : (bot?.model || summary?.defaultModelId || '');
  const modelCap = findProviderModel(provider, rawModel, summary?.models);
  const storedEffort = override !== undefined && override !== null
    ? (override.effort ?? null)
    : (bot?.effort ?? bot?.reasoningEffort ?? null);
  const effort = modelCap.thinkingMode === 'effort'
    ? resolveSwitchedEffort(storedEffort, modelCap)
    : null;
  const storedThinkingEnabled = override?.thinkingEnabled !== undefined
    ? override.thinkingEnabled
    : (bot?.thinkingEnabled ?? null);
  const thinkingEnabled = modelCap.thinkingMode === 'boolean'
    ? (storedThinkingEnabled ?? modelCap.defaultThinkingEnabled ?? false)
    : false;

  return {
    provider,
    modelCap,
    effort,
    storedEffort,
    thinkingEnabled,
    storedThinkingEnabled,
  };
}

/**
 * Applies a ProviderModelPicker change purely to the session-level override using
 * resolveQueuedBotModelPatch so global Bot defaults are never silently mutated and
 * effort / thinkingEnabled preferences survive rapid provider round-trips.
 */
export function applySessionModelOverrideChange(
  store: ScopedBotSessionStore,
  scopeKey: string,
  bot: Pick<BotProfile, 'agent' | 'model' | 'effort' | 'reasoningEffort' | 'thinkingEnabled'> | null,
  providers: readonly BotProviderSummary[],
  change: ProviderModelPickerChange,
): ScopedBotSessionStore {
  const existing = store.modelOverrideByScope[scopeKey];
  const baseBot: Pick<BotProfile, 'agent' | 'model' | 'effort' | 'reasoningEffort' | 'thinkingEnabled'> = {
    agent: existing?.agent ?? bot?.agent ?? 'codex',
    model: existing?.model ?? bot?.model ?? '',
    effort: existing !== undefined ? existing.effort : (bot?.effort ?? null),
    reasoningEffort: bot?.reasoningEffort ?? 'medium',
    thinkingEnabled: existing?.thinkingEnabled ?? bot?.thinkingEnabled,
  };
  const patch = resolveQueuedBotModelPatch({latestBot: baseBot, providers, change});
  const nextOverride: BotSessionModelOverride = {
    agent: patch.agent ?? baseBot.agent,
    model: patch.model ?? baseBot.model,
    effort: patch.effort !== undefined ? (patch.effort ?? null) : (baseBot.effort ?? null),
    ...(patch.thinkingEnabled !== undefined
      ? {thinkingEnabled: patch.thinkingEnabled}
      : baseBot.thinkingEnabled !== undefined
        ? {thinkingEnabled: baseBot.thinkingEnabled}
        : {}),
  };
  return {
    ...store,
    modelOverrideByScope: {
      ...store.modelOverrideByScope,
      [scopeKey]: nextOverride,
    },
  };
}

export function shouldApplyScopedChatFetch({
  requestSessionKey,
  currentSessionKey,
  requestScopeKey,
  currentScopeKey,
  requestSeq,
  latestSeq,
  aborted,
}: {
  requestSessionKey: string;
  currentSessionKey: string;
  requestScopeKey: string;
  currentScopeKey: string;
  requestSeq: number;
  latestSeq: number;
  aborted: boolean;
}): boolean {
  return (
    !aborted &&
    requestSessionKey === currentSessionKey &&
    requestScopeKey === currentScopeKey &&
    requestSeq === latestSeq
  );
}

export function shouldApplyScopedTurnStream({
  turnSessionKey,
  currentSessionKey,
  turnChatId,
  activeChatId,
}: {
  turnSessionKey: string;
  currentSessionKey: string;
  turnChatId: string;
  activeChatId: string | null;
}): boolean {
  return turnSessionKey === currentSessionKey && Boolean(activeChatId) && turnChatId === activeChatId;
}

export function shouldPersistScopedTurnReply({
  turnSessionKey,
  currentSessionKey,
}: {
  turnSessionKey: string;
  currentSessionKey: string;
}): boolean {
  return turnSessionKey === currentSessionKey;
}

export function buildExpandToBotsUrl(botId: string | null | undefined, chatId: string | null | undefined): string {
  const params = new URLSearchParams();
  if (botId?.trim()) params.set('bot', botId.trim());
  if (chatId?.trim()) params.set('chat', chatId.trim());
  const qs = params.toString();
  return qs ? `/bots?${qs}` : '/bots';
}

export function deriveRouteBotContext(pathname: string, search = ''): RouteBotContext | null {
  const clean = pathname.split(/[?#]/)[0].replace(/\/+$/, '').toLowerCase() || '/';
  if (clean === '/chat' || clean.startsWith('/chat/') || clean === '/bots' || clean.startsWith('/bots/')) {
    return null;
  }
  if (clean === '/' || clean === '/overview' || clean.startsWith('/overview/')) {
    return {scopeKey: 'page:overview', label: '当前页 · 生意概览', kindLabel: '页面'};
  }
  if (clean === '/prospecting' || clean.startsWith('/prospecting/')) {
    const tab = new URLSearchParams(search).get('tab')?.toLowerCase() || 'research';
    const labels: Record<string, string> = {
      research: '市场研究',
      leads: '找潜客',
      dossier: '线索背调',
      outreach: '首封开发信',
      followups: '回信与跟进',
    };
    const safeTab = Object.hasOwn(labels, tab) ? tab : 'research';
    return {
      scopeKey: `prospecting:${safeTab}`,
      label: `主动获客 · ${labels[safeTab]}`,
      kindLabel: '主动获客',
    };
  }
  if (clean === '/customers' || clean.startsWith('/customers/')) {
    return {scopeKey: 'page:customers', label: '当前页 · 客户管理', kindLabel: '页面'};
  }
  if (clean === '/records' || clean === '/orders' || clean === '/quotes') {
    return {scopeKey: 'page:records', label: '当前页 · 订单记录', kindLabel: '页面'};
  }
  if (clean === '/orders/templates' || clean.startsWith('/orders/templates/')) {
    return {scopeKey: 'page:templates', label: '当前页 · 模板管理', kindLabel: '页面'};
  }
  if (clean === '/orders/new') {
    return {scopeKey: 'page:new-order', label: '当前页 · 新建订单', kindLabel: '页面'};
  }
  const orderMatch = pathname.match(/^\/orders\/([^/]+)/i);
  if (orderMatch && orderMatch[1]) {
    const safeId = orderMatch[1].replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 120);
    if (safeId) {
      return {scopeKey: `order:${safeId}`, label: `当前订单 · ${safeId}`, kindLabel: '订单'};
    }
  }
  if (clean === '/library' || clean.startsWith('/library/')) {
    return {scopeKey: 'page:library', label: '当前页 · 产品库', kindLabel: '页面'};
  }
  if (clean === '/glossary' || clean.startsWith('/glossary/')) {
    return {scopeKey: 'glossary:main', label: '当前页 · 术语和译法', kindLabel: '页面'};
  }
  if (clean === '/knowledge' || clean.startsWith('/knowledge/')) {
    return {scopeKey: 'kb:main', label: '当前页 · 知识库', kindLabel: '页面'};
  }
  if (clean === '/settings' || clean.startsWith('/settings/')) {
    return {scopeKey: 'settings:main', label: '当前页 · 设置', kindLabel: '页面'};
  }
  return {scopeKey: 'page:overview', label: '当前页 · 工作台', kindLabel: '页面'};
}

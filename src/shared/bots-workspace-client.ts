import type {
  BotAutomation,
  BotAutomationResultNote,
  BotAvatarKey,
  BotChatAttachmentMeta,
  BotChatMessage,
  BotChatThread,
  BotCoreGrants,
  BotDocHistoryEntry,
  BotDocKind,
  BotDocPatchRequest,
  BotDocPatchResponse,
  BotMessageTrace,
  BotPresetKind,
  BotProfile,
  BotRoleTemplate,
  BotWorkspaceResponse,
} from '../bot-types.ts';
import type {BotRolePresetId} from '../bot-role-templates.ts';
import {botRequest, dispatchBotsInvalidate, type BotsFetchLike} from './bots-request.ts';

export function fetchBotWorkspace(
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotWorkspaceResponse> {
  return botRequest<BotWorkspaceResponse>('/workspace', {
    method: 'GET',
    signal,
    fetchImpl,
  });
}

export function createBotProfile(
  input: {
    name?: string;
    description?: string;
    avatar?: BotAvatarKey;
    soul?: string;
    presetKind?: BotPresetKind;
    rolePresetId?: BotRolePresetId;
    roleTemplate?: Partial<BotRoleTemplate> & {presetId?: BotRolePresetId};
    accountIds?: string[];
    companyId?: string | null;
    materialTags?: string[];
  },
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{bot: BotProfile; homeChat: BotChatThread}> {
  return botRequest<{bot: BotProfile; homeChat: BotChatThread}>('/profiles', {
    method: 'POST',
    body: input,
    signal,
    fetchImpl,
  });
}

export type BotProfileUpdatePatch = Partial<
  Pick<
    BotProfile,
    | 'name'
    | 'description'
    | 'avatar'
    | 'agent'
    | 'model'
    | 'reasoningEffort'
    | 'effort'
    | 'thinkingEnabled'
    | 'permissionMode'
    | 'autoSyncUnbound'
    | 'lookAround'
    | 'tidyUp'
    | 'notifications'
    | 'paused'
    | 'soul'
    | 'memory'
    | 'enabledMcpIds'
    | 'enabledSkillIds'
    | 'workspacePath'
    | 'capabilities'
    | 'roleTemplate'
  >
>;

export function updateBotProfile(
  botId: string,
  patch: BotProfileUpdatePatch,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotProfile> {
  return botRequest<BotProfile>(`/profiles/${encodeURIComponent(botId)}`, {
    method: 'PATCH',
    body: patch,
    signal,
    fetchImpl,
  });
}

export function deleteBotProfile(
  botId: string,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{ok: true}> {
  return botRequest<{ok: true}>(`/profiles/${encodeURIComponent(botId)}`, {
    method: 'DELETE',
    signal,
    fetchImpl,
  });
}

export function createBotChat(
  botId: string,
  titleOrOptions?: string | {title?: string; contextScopeKey?: string},
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotChatThread> {
  const body = typeof titleOrOptions === 'string'
    ? (titleOrOptions ? {title: titleOrOptions} : {})
    : {
        ...(titleOrOptions?.title ? {title: titleOrOptions.title} : {}),
        ...(titleOrOptions?.contextScopeKey ? {contextScopeKey: titleOrOptions.contextScopeKey} : {}),
      };
  return botRequest<BotChatThread>(`/profiles/${encodeURIComponent(botId)}/chats`, {
    method: 'POST',
    body,
    signal,
    fetchImpl,
  });
}

export function fetchBotChatByScope(
  botId: string,
  contextScopeKey: string,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{chat: BotChatThread | null; messages: BotChatMessage[]}> {
  const params = new URLSearchParams({botId, contextScopeKey});
  return botRequest<{chat: BotChatThread | null; messages: BotChatMessage[]}>(
    `/chats/by-scope?${params.toString()}`,
    {
      method: 'GET',
      signal,
      fetchImpl,
    },
  );
}

export function unbindProviderChats(provider: BotProfile['agent'], signal: AbortSignal, fetchImpl?: BotsFetchLike) {
  return botRequest<{ok: true}>('/chats/unbind', {method: 'POST', body: {provider}, signal, fetchImpl});
}

export function updateBotChat(
  chatId: string,
  patch: {title?: string; codexThreadId?: string | null},
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotChatThread> {
  return botRequest<BotChatThread>(`/chats/${encodeURIComponent(chatId)}`, {
    method: 'PATCH',
    body: patch,
    signal,
    fetchImpl,
  });
}

export function deleteBotChat(
  chatId: string,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{ok: true}> {
  return botRequest<{ok: true}>(`/chats/${encodeURIComponent(chatId)}`, {
    method: 'DELETE',
    signal,
    fetchImpl,
  });
}

export function fetchBotChatMessages(
  chatId: string,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{messages: BotChatMessage[]}> {
  return botRequest<{messages: BotChatMessage[]}>(`/chats/${encodeURIComponent(chatId)}/messages`, {
    method: 'GET',
    signal,
    fetchImpl,
  });
}

export function appendBotChatMessage(
  chatId: string,
  input: {
    role: 'user' | 'assistant' | 'system' | 'automation_result';
    content: string;
    status?: 'done' | 'error' | 'cancelled' | 'running';
    codexThreadId?: string | null;
    expectedProfileVersion?: number;
    automationResult?: BotAutomationResultNote | null;
    attachments?: BotChatAttachmentMeta[];
    trace?: BotMessageTrace | null;
  },
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{message: BotChatMessage; chat: BotChatThread}> {
  return botRequest<{message: BotChatMessage; chat: BotChatThread}>(
    `/chats/${encodeURIComponent(chatId)}/messages`,
    {
      method: 'POST',
      body: input,
      signal,
      fetchImpl,
    },
  );
}

export function markBotAutomationResultsRead(
  chatId: string,
  messageIds: readonly string[],
  readWith: string,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{ok: true; updatedCount?: number}> {
  return botRequest<{ok: true; updatedCount?: number}>(
    `/chats/${encodeURIComponent(chatId)}/mark-automation-read`,
    {
      method: 'POST',
      body: {messageIds: [...messageIds], readWith},
      signal,
      fetchImpl,
    },
  );
}

export function rewindBotChatMessages(
  chatId: string,
  input: {messageId: string; inclusive?: boolean},
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{chat: BotChatThread; messages: BotChatMessage[]; deletedCount: number}> {
  return botRequest<{chat: BotChatThread; messages: BotChatMessage[]; deletedCount: number}>(
    `/chats/${encodeURIComponent(chatId)}/rewind`,
    {
      method: 'POST',
      body: input,
      signal,
      fetchImpl,
    },
  );
}

export function createBotAutomation(
  botId: string,
  input: {
    name: string;
    prompt?: string;
    kind?: 'crm_daily' | 'custom_prompt';
    scheduleKind?: 'daily' | 'manual' | 'interval';
    localTime?: string;
    intervalMinutes?: number | null;
    runIfChanged?: boolean;
    enabled?: boolean;
  },
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotAutomation> {
  return botRequest<BotAutomation>(`/profiles/${encodeURIComponent(botId)}/automations`, {
    method: 'POST',
    body: input,
    signal,
    fetchImpl,
  });
}

export function updateBotAutomation(
  automationId: string,
  patch: {
    name?: string;
    prompt?: string;
    scheduleKind?: 'daily' | 'manual' | 'interval';
    localTime?: string;
    intervalMinutes?: number | null;
    runIfChanged?: boolean;
    enabled?: boolean;
    lastStatus?: string;
    markRun?: boolean;
  },
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotAutomation> {
  return botRequest<BotAutomation>(`/automations/${encodeURIComponent(automationId)}`, {
    method: 'PATCH',
    body: patch,
    signal,
    fetchImpl,
  });
}

export function deleteBotAutomation(
  automationId: string,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{ok: true}> {
  return botRequest<{ok: true}>(`/automations/${encodeURIComponent(automationId)}`, {
    method: 'DELETE',
    signal,
    fetchImpl,
  });
}

export function patchBotDocument(
  botId: string,
  req: BotDocPatchRequest,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<BotDocPatchResponse> {
  return botRequest<BotDocPatchResponse>(`/profiles/${encodeURIComponent(botId)}/documents`, {
    method: 'PATCH',
    body: req,
    signal,
    fetchImpl,
  });
}

export function listBotDocumentHistory(
  botId: string,
  kind: BotDocKind,
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{entries: BotDocHistoryEntry[]}> {
  const params = new URLSearchParams({kind});
  return botRequest<{entries: BotDocHistoryEntry[]}>(
    `/profiles/${encodeURIComponent(botId)}/documents/history?${params.toString()}`,
    {
      method: 'GET',
      signal,
      fetchImpl,
    },
  );
}

export async function saveBotCoreGrants(
  botId: string,
  payload: {expectedScopeVersion: number; coreGrants: BotCoreGrants},
  signal?: AbortSignal,
  fetchImpl?: BotsFetchLike,
): Promise<{bot: BotProfile; scopeVersion: number}> {
  const res = await botRequest<{bot: BotProfile; scopeVersion: number}>(
    `/profiles/${encodeURIComponent(botId)}/grants`,
    {
      method: 'PATCH',
      body: payload,
      signal,
      fetchImpl,
    },
  );
  dispatchBotsInvalidate('bots-core-grants');
  return res;
}

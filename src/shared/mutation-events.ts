import type {
  BotWorkspaceMutatedEvent,
  BotWorkspaceMutationScope,
} from '../bot-desktop-bridge.ts';
import {
  BOT_SESSION_RESET_EVENTS,
  botDesktopClient,
  type BotDesktopClient,
} from './bot-desktop-client.ts';

const VALID_SCOPES = new Set<BotWorkspaceMutationScope>([
  'workspace',
  'prospecting',
  'crm',
  'kb',
  'chat',
  'bots',
  'settings',
  'exports',
  'shares',
]);

const MAX_SEEN_OP_IDS = 500;

export interface VelaDesktopMutationWindow {
  velaDesktop?: {
    onWorkspaceMutated?: (cb: (event: BotWorkspaceMutatedEvent) => void) => () => void;
  };
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

export type WorkspaceMutationListener = (event: BotWorkspaceMutatedEvent) => void;

export interface WorkspaceMutationSubscribeOptions {
  scopes?: readonly BotWorkspaceMutationScope[];
}

export interface WorkspaceMutationBus {
  subscribe(
    listener: WorkspaceMutationListener,
    options?: WorkspaceMutationSubscribeOptions,
  ): () => void;
  emit(event: BotWorkspaceMutatedEvent): boolean;
  reset(): void;
  dispose(): void;
}

interface SubscriptionEntry {
  listener: WorkspaceMutationListener;
  scopes: ReadonlySet<BotWorkspaceMutationScope> | null;
}

function defaultGetWindow(): VelaDesktopMutationWindow | null {
  return typeof window !== 'undefined'
    ? (window as unknown as VelaDesktopMutationWindow)
    : null;
}

function safeUnsub(unsub: (() => void) | null): void {
  if (!unsub) return;
  try {
    unsub();
  } catch {
    /* ignore cleanup errors from detached desktop preload */
  }
}

function normalizeEvent(raw: unknown): BotWorkspaceMutatedEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const opId = typeof obj.opId === 'string' ? obj.opId.trim() : '';
  if (!opId || opId.length > 160) return null;
  if (!Array.isArray(obj.mutatedScopes)) return null;
  const scopes: BotWorkspaceMutationScope[] = [];
  const seen = new Set<BotWorkspaceMutationScope>();
  for (const s of obj.mutatedScopes) {
    if (typeof s === 'string' && VALID_SCOPES.has(s as BotWorkspaceMutationScope)) {
      const scope = s as BotWorkspaceMutationScope;
      if (!seen.has(scope)) {
        seen.add(scope);
        scopes.push(scope);
      }
    }
  }
  if (scopes.length === 0) return null;

  const workspaceRevision =
    typeof obj.workspaceRevision === 'number' &&
    Number.isSafeInteger(obj.workspaceRevision) &&
    obj.workspaceRevision >= 0
      ? obj.workspaceRevision
      : undefined;
  const generation =
    typeof obj.generation === 'number' &&
    Number.isSafeInteger(obj.generation) &&
    obj.generation >= 0
      ? obj.generation
      : undefined;
  const at = typeof obj.at === 'string' && obj.at.trim() ? obj.at.trim() : new Date().toISOString();

  return {
    opId,
    ...(typeof obj.workspaceId === 'string' && obj.workspaceId ? {workspaceId: obj.workspaceId} : {}),
    ...(typeof obj.memberId === 'string' && obj.memberId ? {memberId: obj.memberId} : {}),
    ...(generation !== undefined ? {generation} : {}),
    mutatedScopes: scopes,
    ...(workspaceRevision !== undefined ? {workspaceRevision} : {}),
    ...(obj.versions && typeof obj.versions === 'object' && !Array.isArray(obj.versions)
      ? {versions: obj.versions as Record<string, number>}
      : {}),
    ...(Array.isArray(obj.ids)
      ? {ids: obj.ids.filter((id): id is string => typeof id === 'string')}
      : {}),
    ...(typeof obj.tool === 'string' && obj.tool ? {tool: obj.tool} : {}),
    at,
  };
}

export function createWorkspaceMutationBus(options?: {
  getWindow?: () => VelaDesktopMutationWindow | null | undefined;
  desktopClient?: Pick<BotDesktopClient, 'subscribeWorkspaceMutated'> | null;
}): WorkspaceMutationBus {
  const resolveWindow = options?.getWindow ?? defaultGetWindow;
  const desktopClient = options?.desktopClient === undefined ? botDesktopClient : options.desktopClient;

  const entries = new Set<SubscriptionEntry>();
  const seenOpIds = new Set<string>();
  const latestAtByScope = new Map<BotWorkspaceMutationScope, number>();
  let maxWorkspaceRevision: number | null = null;
  let maxGeneration: number | null = null;

  let unsubDesktopClient: (() => void) | null = null;
  let unsubVelaDesktop: (() => void) | null = null;
  let windowBound = false;

  function recordOpId(opId: string): void {
    seenOpIds.add(opId);
    while (seenOpIds.size > MAX_SEEN_OP_IDS) {
      const oldest = seenOpIds.values().next().value;
      if (oldest === undefined) break;
      seenOpIds.delete(oldest);
    }
  }

  function emit(rawEvent: BotWorkspaceMutatedEvent): boolean {
    const event = normalizeEvent(rawEvent);
    if (!event) return false;
    if (seenOpIds.has(event.opId)) return false;

    if (event.generation !== undefined) {
      if (maxGeneration !== null && event.generation < maxGeneration) {
        return false;
      }
      if (maxGeneration === null || event.generation > maxGeneration) {
        maxGeneration = event.generation;
      }
    }

    const atMs = Date.parse(event.at);
    const hasValidAt = Number.isFinite(atMs);
    const rev = event.workspaceRevision;
    const isStaleWorkspaceRev =
      rev !== undefined && maxWorkspaceRevision !== null && rev < maxWorkspaceRevision;
    const isNewerWorkspaceRev =
      rev !== undefined && (maxWorkspaceRevision === null || rev > maxWorkspaceRevision);

    const survivingScopes: BotWorkspaceMutationScope[] = [];
    for (const scope of event.mutatedScopes) {
      if (scope === 'workspace' && isStaleWorkspaceRev) {
        continue;
      }
      if (hasValidAt && !isNewerWorkspaceRev) {
        const prevAt = latestAtByScope.get(scope);
        if (prevAt !== undefined && atMs < prevAt) {
          continue;
        }
      }
      survivingScopes.push(scope);
    }

    if (survivingScopes.length === 0) return false;

    recordOpId(event.opId);
    if (rev !== undefined && (maxWorkspaceRevision === null || rev > maxWorkspaceRevision)) {
      maxWorkspaceRevision = rev;
    }
    if (hasValidAt) {
      for (const scope of survivingScopes) {
        const prevAt = latestAtByScope.get(scope);
        if (prevAt === undefined || atMs > prevAt) {
          latestAtByScope.set(scope, atMs);
        }
      }
    }

    const dispatched: BotWorkspaceMutatedEvent =
      survivingScopes.length === event.mutatedScopes.length
        ? event
        : {...event, mutatedScopes: survivingScopes};

    for (const entry of [...entries]) {
      if (
        entry.scopes &&
        !dispatched.mutatedScopes.some(scope => entry.scopes!.has(scope))
      ) {
        continue;
      }
      try {
        entry.listener(dispatched);
      } catch {
        /* isolate subscriber failures */
      }
    }
    return true;
  }

  function reset(): void {
    seenOpIds.clear();
    latestAtByScope.clear();
    maxWorkspaceRevision = null;
    maxGeneration = null;
  }

  const onSessionReset = () => {
    reset();
  };

  function detachSources(): void {
    const prevDesktop = unsubDesktopClient;
    const prevVela = unsubVelaDesktop;
    unsubDesktopClient = null;
    unsubVelaDesktop = null;
    safeUnsub(prevDesktop);
    safeUnsub(prevVela);
  }

  function attachSources(): void {
    if (!unsubDesktopClient && desktopClient) {
      try {
        unsubDesktopClient = desktopClient.subscribeWorkspaceMutated(event => {
          emit(event);
        });
      } catch {
        unsubDesktopClient = null;
      }
    }
    const win = resolveWindow();
    if (!unsubVelaDesktop && typeof win?.velaDesktop?.onWorkspaceMutated === 'function') {
      try {
        unsubVelaDesktop = win.velaDesktop.onWorkspaceMutated(event => {
          emit(event);
        });
      } catch {
        unsubVelaDesktop = null;
      }
    }
    if (!windowBound && win?.addEventListener) {
      for (const evt of BOT_SESSION_RESET_EVENTS) {
        win.addEventListener(evt, onSessionReset);
      }
      windowBound = true;
    }
  }

  function detachWindowListeners(): void {
    if (!windowBound) return;
    const win = resolveWindow();
    if (win?.removeEventListener) {
      for (const evt of BOT_SESSION_RESET_EVENTS) {
        win.removeEventListener(evt, onSessionReset);
      }
    }
    windowBound = false;
  }

  function subscribe(
    listener: WorkspaceMutationListener,
    subscribeOptions?: WorkspaceMutationSubscribeOptions,
  ): () => void {
    const scopeSet =
      subscribeOptions?.scopes && subscribeOptions.scopes.length > 0
        ? new Set(subscribeOptions.scopes)
        : null;
    const entry: SubscriptionEntry = {listener, scopes: scopeSet};
    entries.add(entry);
    if (entries.size === 1) {
      attachSources();
    }
    return () => {
      entries.delete(entry);
      if (entries.size === 0) {
        detachSources();
      }
    };
  }

  function dispose(): void {
    entries.clear();
    detachSources();
    detachWindowListeners();
    reset();
  }

  return {
    subscribe,
    emit,
    reset,
    dispose,
  };
}

export const workspaceMutationBus = createWorkspaceMutationBus();

export function subscribeWorkspaceMutations(
  listener: WorkspaceMutationListener,
  options?: WorkspaceMutationSubscribeOptions,
): () => void {
  return workspaceMutationBus.subscribe(listener, options);
}

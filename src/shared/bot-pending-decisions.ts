import type {BotDecisionRecord, BotPendingDecisions, BotQuickModule} from '../bot-types.ts';
import {
  BOTS_INVALIDATE_EVENT,
  BOTS_SESSION_RESET_EVENTS,
  BotsRequestError,
  pendingBotDecisions,
  type BotsWindowLike,
} from './bots-client.ts';
import {isBotInternalSurfaceAllowed} from './bot-orchestration-state.ts';
import {readableError} from './ui-errors.ts';

export interface PendingDecisionsSnapshot {
  count: number;
  decisions: BotDecisionRecord[];
  loading: boolean;
  loaded: boolean;
  error: string;
}

export const EMPTY_PENDING_DECISIONS_SNAPSHOT: Readonly<PendingDecisionsSnapshot> = {
  count: 0,
  decisions: [],
  loading: false,
  loaded: false,
  error: '',
};

export interface PendingDecisionsControllerOptions {
  module: BotQuickModule;
  objectId?: string;
  enabled: boolean;
  clientMode?: boolean;
  openAccess?: boolean;
  pathname?: string;
  fetchPending?: (
    module: BotQuickModule,
    objectId?: string,
    signal?: AbortSignal,
  ) => Promise<BotPendingDecisions>;
  getWindow?: () => BotsWindowLike | null | undefined;
}

export interface PendingDecisionsController {
  getSnapshot(): PendingDecisionsSnapshot;
  subscribe(listener: () => void): () => void;
  refresh(): Promise<void>;
  updateTarget(next: {
    module: BotQuickModule;
    objectId?: string;
    enabled: boolean;
    clientMode?: boolean;
    openAccess?: boolean;
    pathname?: string;
  }): void;
  dispose(): void;
}

function defaultGetWindow(): BotsWindowLike | null {
  return typeof window !== 'undefined' ? (window as unknown as BotsWindowLike) : null;
}

export function createPendingDecisionsController(
  initial: PendingDecisionsControllerOptions,
): PendingDecisionsController {
  const fetchFn = initial.fetchPending ?? pendingBotDecisions;
  const resolveWindow = initial.getWindow ?? defaultGetWindow;
  const listeners = new Set<() => void>();

  let config = {
    module: initial.module,
    objectId: initial.objectId,
    enabled: initial.enabled,
    clientMode: initial.clientMode,
    openAccess: initial.openAccess,
    pathname: initial.pathname,
  };
  let state: PendingDecisionsSnapshot = {
    ...EMPTY_PENDING_DECISIONS_SNAPSHOT,
    decisions: [],
  };
  let seq = 0;
  let inFlight: AbortController | null = null;
  let disposed = false;
  let windowBound = false;

  function isAllowed(): boolean {
    return (
      config.enabled &&
      isBotInternalSurfaceAllowed({
        clientMode: config.clientMode,
        openAccess: config.openAccess,
        pathname: config.pathname,
      })
    );
  }

  function emit(): void {
    for (const listener of [...listeners]) listener();
  }

  function setState(next: PendingDecisionsSnapshot): void {
    state = next;
    emit();
  }

  function abortInFlight(): void {
    if (inFlight) {
      inFlight.abort();
      inFlight = null;
    }
  }

  function reset(): void {
    seq += 1;
    abortInFlight();
    if (
      state.count === 0 &&
      state.decisions.length === 0 &&
      !state.loading &&
      !state.loaded &&
      state.error === ''
    ) {
      return;
    }
    setState({...EMPTY_PENDING_DECISIONS_SNAPSHOT, decisions: []});
  }

  async function refresh(): Promise<void> {
    if (disposed) return;
    if (!isAllowed()) {
      reset();
      return;
    }
    abortInFlight();
    const controller = new AbortController();
    inFlight = controller;
    const runSeq = ++seq;
    setState({...state, loading: true, error: ''});
    try {
      const res = await fetchFn(config.module, config.objectId, controller.signal);
      if (disposed || runSeq !== seq || controller.signal.aborted || !isAllowed()) return;
      const decisions = Array.isArray(res.decisions) ? res.decisions : [];
      const count = Number.isFinite(res.count) ? Math.max(0, Math.floor(res.count)) : decisions.length;
      setState({
        count,
        decisions,
        loading: false,
        loaded: true,
        error: '',
      });
    } catch (err) {
      if (disposed || runSeq !== seq || controller.signal.aborted) return;
      if (err instanceof BotsRequestError && (err.status === 401 || err.status === 403)) {
        setState({...EMPTY_PENDING_DECISIONS_SNAPSHOT, decisions: [], loaded: true});
        return;
      }
      setState({
        ...state,
        loading: false,
        error: readableError(err instanceof Error ? err.message : '', '暂时无法读取待审批事项。'),
      });
    } finally {
      if (inFlight === controller) inFlight = null;
    }
  }

  const onInvalidate = () => {
    if (disposed || !isAllowed()) return;
    void refresh();
  };

  const onSessionReset = () => {
    if (disposed) return;
    reset();
  };

  function bindWindow(): void {
    if (windowBound) return;
    const win = resolveWindow();
    if (!win?.addEventListener) return;
    win.addEventListener(BOTS_INVALIDATE_EVENT, onInvalidate);
    for (const evt of BOTS_SESSION_RESET_EVENTS) {
      win.addEventListener(evt, onSessionReset);
    }
    windowBound = true;
  }

  function unbindWindow(): void {
    if (!windowBound) return;
    const win = resolveWindow();
    if (win?.removeEventListener) {
      win.removeEventListener(BOTS_INVALIDATE_EVENT, onInvalidate);
      for (const evt of BOTS_SESSION_RESET_EVENTS) {
        win.removeEventListener(evt, onSessionReset);
      }
    }
    windowBound = false;
  }

  bindWindow();

  function updateTarget(next: {
    module: BotQuickModule;
    objectId?: string;
    enabled: boolean;
    clientMode?: boolean;
    openAccess?: boolean;
    pathname?: string;
  }): void {
    const prevAllowed = isAllowed();
    const targetChanged =
      config.module !== next.module ||
      (config.objectId ?? '') !== (next.objectId ?? '');
    config = {
      module: next.module,
      objectId: next.objectId,
      enabled: next.enabled,
      clientMode: next.clientMode,
      openAccess: next.openAccess,
      pathname: next.pathname,
    };
    const nextAllowed = isAllowed();
    if (!nextAllowed) {
      reset();
      return;
    }
    if (!prevAllowed || targetChanged || (!state.loaded && !state.loading)) {
      void refresh();
    }
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function dispose(): void {
    disposed = true;
    listeners.clear();
    abortInFlight();
    unbindWindow();
  }

  return {
    getSnapshot: () => state,
    subscribe,
    refresh,
    updateTarget,
    dispose,
  };
}

export function mountPendingDecisionsController(
  initial: PendingDecisionsControllerOptions,
  onSnapshot: (snapshot: PendingDecisionsSnapshot) => void,
): {
  controller: PendingDecisionsController;
  cleanup: () => void;
} {
  const controller = createPendingDecisionsController(initial);
  const unsubscribe = controller.subscribe(() => {
    onSnapshot(controller.getSnapshot());
  });
  onSnapshot(controller.getSnapshot());
  controller.updateTarget({
    module: initial.module,
    objectId: initial.objectId,
    enabled: initial.enabled,
    clientMode: initial.clientMode,
    openAccess: initial.openAccess,
    pathname: initial.pathname,
  });
  return {
    controller,
    cleanup: () => {
      unsubscribe();
      controller.dispose();
    },
  };
}

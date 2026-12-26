import {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode} from 'react';
import type {CrmActionReceipt} from '../crm-domain';
import {useSession} from './Accounts';
import {BOTS_INVALIDATE_EVENT, dispatchBotsInvalidate} from './bots-client';
import {botDesktopClient} from './bot-desktop-client';
import {subscribeWorkspaceMutations, workspaceMutationBus} from './mutation-events';
import {
  CrmRequestError, executeCrmActions, fetchCrmSnapshot, runCrmMigration,
  type CrmClientActionRequest, type CrmMigrationResult, type CrmSnapshot,
} from './crm-client';
import {useStore} from './store-context';

export const CRM_CONFLICT_MESSAGE = '该客户刚刚有更新，请刷新后再操作';

export function isCrmConflictError(error: unknown): error is CrmRequestError {
  return error instanceof CrmRequestError && error.status === 409;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === 'AbortError'
    : Boolean(error && typeof error === 'object' && 'name' in error && (error as {name?: string}).name === 'AbortError');
}

export type CrmStoreValue = {
  snapshot: CrmSnapshot | null;
  loading: boolean;
  error: string;
  eventsRevision: number;
  refresh: () => Promise<CrmSnapshot | null>;
  execute: (request: CrmClientActionRequest, customerId?: string) => Promise<CrmActionReceipt>;
  migrate: (dryRun: boolean) => Promise<CrmMigrationResult>;
  trackRequest: <T>(run: (signal: AbortSignal) => Promise<T>) => Promise<T>;
  activate: () => () => void;
};

const CrmContext = createContext<CrmStoreValue | null>(null);

function customerSyncSignature(
  customers: {id: string; name: string; disabled: boolean}[] | undefined,
  quotes: {id: string; docType?: string; doc?: {stage?: string; customerPick?: {customerId?: string}}}[] | undefined,
): string {
  const cSig = (customers ?? []).map(c => `${c.id}:${c.disabled ? 1 : 0}:${c.name}`).join('|');
  const qSig = (quotes ?? [])
    .filter(q => q.docType === 'order' && q.doc?.customerPick?.customerId)
    .map(q => `${q.id}:${q.doc?.customerPick?.customerId}:${q.doc?.stage ?? ''}`)
    .join('|');
  return `${cSig}#${qSig}`;
}

export function CrmProvider({children, ready}: {children: ReactNode; ready: boolean}) {
  const {user, openAccess} = useSession();
  const {data, saveState} = useStore();
  const [snapshot, setSnapshot] = useState<CrmSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [eventsRevision, setEventsRevision] = useState(0);
  const [activeConsumers, setActiveConsumers] = useState(0);
  const [activationSeq, setActivationSeq] = useState(0);
  const [mutationSeq, setMutationSeq] = useState(0);

  const controllersRef = useRef(new Set<AbortController>());
  const snapshotAbortRef = useRef<AbortController | null>(null);
  const genRef = useRef(0);
  const mountedRef = useRef(true);
  const lastFetchedKeyRef = useRef('');
  const consumersCountRef = useRef(0);
  const needsRevalidateRef = useRef(false);

  const abortAll = useCallback(() => {
    genRef.current += 1;
    snapshotAbortRef.current?.abort();
    snapshotAbortRef.current = null;
    for (const ctrl of controllersRef.current) ctrl.abort();
    controllersRef.current.clear();
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortAll();
    };
  }, [abortAll]);

  const trackRequest = useCallback(async <T,>(run: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const controller = new AbortController();
    controllersRef.current.add(controller);
    const generation = genRef.current;
    try {
      const result = await run(controller.signal);
      if (generation !== genRef.current || controller.signal.aborted) {
        throw new DOMException('请求已取消', 'AbortError');
      }
      return result;
    } finally {
      controllersRef.current.delete(controller);
    }
  }, []);

  const refresh = useCallback(async (): Promise<CrmSnapshot | null> => {
    if (!ready) return null;
    snapshotAbortRef.current?.abort();
    const controller = new AbortController();
    snapshotAbortRef.current = controller;
    controllersRef.current.add(controller);
    const generation = genRef.current;
    setLoading(true);
    setError('');
    try {
      const next = await fetchCrmSnapshot({}, controller.signal);
      if (!mountedRef.current || generation !== genRef.current || controller.signal.aborted) {
        return null;
      }
      setSnapshot(next);
      setError('');
      return next;
    } catch (err) {
      if (!mountedRef.current || generation !== genRef.current || isAbortError(err)) {
        return null;
      }
      setError(err instanceof Error && err.message ? err.message : '客户数据暂时无法读取，请稍后重试');
      return null;
    } finally {
      controllersRef.current.delete(controller);
      if (snapshotAbortRef.current === controller) {
        snapshotAbortRef.current = null;
        if (mountedRef.current && generation === genRef.current) setLoading(false);
      }
    }
  }, [ready]);

  const syncSig = useMemo(() => customerSyncSignature(data.customers, data.quotes), [data.customers, data.quotes]);
  const workspaceSettled = saveState === '已保存';

  // Fetch when a CRM consumer is mounted.
  // Wait for workspace_state to be persisted ('已保存') before refreshing on local data changes,
  // so we never fetch stale server state (e.g. disabled=false) mid-save or after a failed PUT.
  // Revalidate whenever active consumers re-enter from 0 -> >0 (returning to CRM/Overview from another route),
  // retaining the pending revalidation across batched transitions or in-flight workspace saves.
  useEffect(() => {
    if (!ready || activeConsumers <= 0) return;
    const key = `${user.id}::${syncSig}`;
    if (lastFetchedKeyRef.current && !workspaceSettled) return;
    const reentered = needsRevalidateRef.current;
    if (!reentered && lastFetchedKeyRef.current === key && snapshot) return;
    needsRevalidateRef.current = false;
    lastFetchedKeyRef.current = key;
    void refresh();
  }, [ready, activeConsumers, activationSeq, mutationSeq, user.id, syncSig, workspaceSettled, snapshot, refresh]);

  const activate = useCallback(() => {
    const wasZero = consumersCountRef.current === 0;
    consumersCountRef.current += 1;
    if (wasZero) {
      needsRevalidateRef.current = true;
      setActivationSeq(s => s + 1);
    }
    setActiveConsumers(consumersCountRef.current);
    return () => {
      consumersCountRef.current = Math.max(0, consumersCountRef.current - 1);
      setActiveConsumers(consumersCountRef.current);
    };
  }, []);

  useEffect(() => {
    if (openAccess || !botDesktopClient.isDesktopAvailable()) return;
    // Scheduled runs also finish when desktop notifications are muted.
    let active = botDesktopClient.getSnapshot().scheduler.activeRunId;
    return botDesktopClient.subscribe(() => {
      const scheduler = botDesktopClient.getSnapshot().scheduler;
      const previous = active;
      active = scheduler.activeRunId;
      if (previous && !active && scheduler.state === 'idle') {
        workspaceMutationBus.emit({
          opId: `scheduler:${previous}`, mutatedScopes: ['crm', 'bots'], at: new Date().toISOString(),
        });
      }
    });
  }, [openAccess, user.id]);

  useEffect(() => {
    let timer: number;
    const scheduleRefresh = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        needsRevalidateRef.current = true;
        setMutationSeq(s => s + 1);
      }, 150);
    };
    const unsubscribe = subscribeWorkspaceMutations(scheduleRefresh, {scopes: ['crm', 'chat', 'bots']});
    const onBotsInvalidate = (event: Event) => {
      if (event instanceof CustomEvent && event.detail?.source === 'crm-store') return;
      scheduleRefresh();
    };
    window.addEventListener(BOTS_INVALIDATE_EVENT, onBotsInvalidate);
    return () => {
      unsubscribe();
      window.clearTimeout(timer);
      window.removeEventListener(BOTS_INVALIDATE_EVENT, onBotsInvalidate);
    };
  }, []);

  const execute = useCallback(async (request: CrmClientActionRequest, customerId?: string): Promise<CrmActionReceipt> => {
    const receipt = await trackRequest(signal => executeCrmActions(request, customerId, signal));
    if (mountedRef.current) {
      setEventsRevision(v => v + 1);
      dispatchBotsInvalidate('crm-store');
      await refresh();
    }
    return receipt;
  }, [trackRequest, refresh]);

  const migrate = useCallback(async (dryRun: boolean): Promise<CrmMigrationResult> => {
    const result = await trackRequest(signal => runCrmMigration({dryRun}, signal));
    if (!dryRun && mountedRef.current) {
      setEventsRevision(v => v + 1);
      await refresh();
    }
    return result;
  }, [trackRequest, refresh]);

  const value = useMemo<CrmStoreValue>(() => ({
    snapshot,
    loading,
    error,
    eventsRevision,
    refresh,
    execute,
    migrate,
    trackRequest,
    activate,
  }), [snapshot, loading, error, eventsRevision, refresh, execute, migrate, trackRequest, activate]);

  return <CrmContext.Provider value={value}>{children}</CrmContext.Provider>;
}

export function useCrmStore(): CrmStoreValue {
  const ctx = useContext(CrmContext);
  if (!ctx) throw new Error('useCrmStore must be used inside CrmProvider');
  return ctx;
}

export function useCrmSnapshot(): CrmStoreValue {
  const store = useCrmStore();
  useEffect(() => store.activate(), [store.activate]);
  return store;
}

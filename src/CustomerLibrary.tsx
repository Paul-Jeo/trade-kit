import {useEffect, useMemo, useRef, useState} from 'react';
import {Link, useNavigate, useSearchParams} from 'react-router-dom';
import {Archive, ArrowSquareOut, MagnifyingGlass, Plus, Receipt, X} from '@phosphor-icons/react';
import {currencyNames, uid, type CrmStage, type CrmTier, type Customer, type CustomerCrm, type Language} from './domain';
import {create, disable, findSameName, restore, update} from './customers';
import {languageNames} from './companies';
import {useStore} from './store-context';
import {useConfirmDiscard, useUnsavedChanges} from './UnsavedChanges';
import {Badge, Btn, Empty, Modal, preventImeSubmit} from './ui';
import {stageNames} from './OrderStage';
import {summarizeCustomers, type CustomerSummary} from './customer-views';
import {usePresentationMode} from './presentation-mode';
import {
  CRM_STAGES,
  CRM_STAGE_SHORT,
  CRM_TIER_LABELS,
  allCrmOwners,
  buildPendingFeishuPushItems,
  cleanTodoLabel,
  computeCrmDashboard,
  createCrmLog,
  filterCrmCustomers,
  isArchivedCrm,
  isDueFollowup,
  isMustReply,
  isSafeExternalUrl,
  logsForCustomer,
  mergeDrawerDraftChanges,
  mergeFeishuCustomers,
  mergeFeishuLogs,
  overlayDeferredFeishuRecord,
  patchCustomerCrm,
  reconcileQueuedFeishuItem,
  restoreArchivedCustomer,
  type CrmDisplayMode,
  type CrmQuickFilter,
  type FeishuCacheRecord,
  type FeishuLogRecord,
  type FeishuPushItem,
} from './crm-model';
import {brandTone, splitBrands, stageTone, tierTone, volumeTone} from './crm-palette';
import {
  bumpCustomerWriteEpoch,
  bumpFeishuSyncEpoch,
  enqueueFeishuWrite,
  feishuPendingWrites,
  getCustomerOpSeq,
  getCustomerWriteEpoch,
  getFeishuSyncEpoch,
  getLatestWorkspaceCustomers,
  isClientModeActive,
  nextCustomerOpSeq,
  setLatestWorkspaceCustomers,
  snapshotCustomerWriteEpochs,
} from './feishu-sync-state';

type FeishuSyncMeta = {
  live: boolean;
  mode: string;
  fetchedAt: string;
  warning?: string;
};

const FEISHU_META_KEY = 'trade-kit-feishu-sync-meta';
const FEISHU_AUTO_INTERVAL_MS = 3 * 60 * 1000;
const FEISHU_BATCH_LIMIT = 200;

function readFeishuMeta(): FeishuSyncMeta | null {
  try {
    const raw = sessionStorage.getItem(FEISHU_META_KEY);
    return raw ? (JSON.parse(raw) as FeishuSyncMeta) : null;
  } catch {
    return null;
  }
}

function saveFeishuMeta(meta: FeishuSyncMeta) {
  try { sessionStorage.setItem(FEISHU_META_KEY, JSON.stringify(meta)); } catch { /* ignore */ }
}

function formatSyncTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

type Draft = Omit<Customer, 'id' | 'version' | 'updated' | 'disabled'>;
const emptyDraft = (): Draft => ({
  name: '', address: '', contact: '', phone: '', registration: '', email: '', note: '',
  crm: {tier: 'B', stage: '① 新线索/未破冰'},
});
const toDraft = ({id: _i, version: _v, updated: _u, disabled: _d, ...rest}: Customer): Draft => ({
  ...rest,
  crm: {...(rest.crm ?? {})},
});
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const languages = Object.keys(languageNames) as Language[];
const tierCodes: CrmTier[] = ['A', 'B', 'C', 'D'];

export function CustomerLibraryPage() {
  const {data, setData, flush, notify: rawNotify} = useStore();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const {clientMode, setClientMode} = usePresentationMode();
  // Shield all internal CRM notifications & undo toasts whenever Client Presentation Mode is on.
  const notify: typeof rawNotify = message => {
    if (isClientModeActive()) return;
    rawNotify(message);
  };
  const customers = data.customers ?? [];
  const crmLogs = data.crmLogs ?? [];

  const initialView = (['list', 'kanban', 'logs', 'archived'].includes(searchParams.get('view') || '')
    ? searchParams.get('view') : 'list') as CrmDisplayMode;
  const initialFilter = (['all', 'must_reply', 'due_followup', 'tier_a', 'silent_activate'].includes(searchParams.get('filter') || '')
    ? searchParams.get('filter') : 'all') as CrmQuickFilter;

  const [displayMode, setDisplayMode] = useState<CrmDisplayMode>(initialView);
  const [quickFilter, setQuickFilter] = useState<CrmQuickFilter>(initialFilter);
  const [ownerFilter, setOwnerFilter] = useState(searchParams.get('owner') || '');
  const [tierFilter, setTierFilter] = useState(searchParams.get('tier') || '');
  const [stageFilter, setStageFilter] = useState(searchParams.get('stage') || '');
  const [brandFilter, setBrandFilter] = useState(searchParams.get('brand') || '');
  const [volumeFilter, setVolumeFilter] = useState(searchParams.get('volume') || '');
  const [query, setQuery] = useState('');
  const [showDisabledOnly, setShowDisabledOnly] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [batchStage, setBatchStage] = useState<CrmStage>('③ 已报价/方案');
  const [batchTier, setBatchTier] = useState<CrmTier>('A');
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<CrmStage | null>(null);
  const [dragOverArchive, setDragOverArchive] = useState(false);

  const [drawerId, setDrawerId] = useState<string | 'new' | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [drawerBase, setDrawerBase] = useState<Draft | null>(null);
  const [duplicate, setDuplicate] = useState<Customer | null>(null);
  const [syncingFeishu, setSyncingFeishu] = useState(false);
  const [feishuMeta, setFeishuMeta] = useState<FeishuSyncMeta | null>(readFeishuMeta);
  const syncingRef = useRef(false);
  setLatestWorkspaceCustomers(customers);
  const deferredFeishuSnapshotRef = useRef<{
    records: readonly FeishuCacheRecord[];
    logs: readonly FeishuLogRecord[];
    sourceLabel?: string;
    guardEpoch?: number;
    customerEpochs: Map<string, number>;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function applyFeishuRecords(
    incoming: readonly FeishuCacheRecord[],
    incomingLogs: readonly FeishuLogRecord[] = [],
    opts: {
      silent?: boolean;
      sourceLabel?: string;
      guardEpoch?: number;
      customerEpochs?: Map<string, number>;
      offlineFallback?: boolean;
      ignoreDirty?: boolean;
    } = {},
  ) {
    if (dirtyRef.current && !opts.ignoreDirty) {
      if (!opts.offlineFallback) {
        deferredFeishuSnapshotRef.current = {
          records: incoming,
          logs: incomingLogs,
          sourceLabel: opts.sourceLabel,
          guardEpoch: opts.guardEpoch,
          customerEpochs: opts.customerEpochs ?? snapshotCustomerWriteEpochs(),
        };
      }
      if (!opts.silent) {
        notify({
          text: opts.offlineFallback
            ? '右侧客户资料还有未保存的修改，请先点「保存资料」后再更新飞书客户'
            : '飞书最新数据已到达，因右侧有未保存修改暂未覆盖；点「保存资料」将自动核对冲突，或点「还原」载入最新值',
          kind: 'info',
        });
      }
      return;
    }
    const savedBefore = await flush();
    if (!savedBefore) {
      if (!opts.silent) {
        notify({text: '当前页面还有未保存成功的修改，请先等待保存完成后再更新客户', kind: 'error'});
      }
      return;
    }
    // Re-check shared module-level epoch AFTER flush() completes so a concurrent writeback (even across Overview/CRM pages) is never overwritten.
    if (opts.guardEpoch !== undefined && getFeishuSyncEpoch() !== opts.guardEpoch) {
      if (!opts.silent) notify({text: '刚完成本地修改回写，已跳过旧拉取快照，请再点一次「更新飞书客户」获取最新状态', kind: 'info'});
      return;
    }
    if (!opts.offlineFallback) {
      deferredFeishuSnapshotRef.current = null;
    }
    let added = 0;
    let updated = 0;
    let preservedLocal = 0;
    let unchanged = 0;
    let logsAdded = 0;
    setData(d => {
      const merged = mergeFeishuCustomers(d.customers ?? [], incoming, {
        offlineFallback: Boolean(opts.offlineFallback),
      });
      const mergedLogs = mergeFeishuLogs(d.crmLogs ?? [], incomingLogs, merged.customers);
      added = merged.added;
      updated = merged.updated;
      preservedLocal = merged.preservedLocal;
      unchanged = merged.unchanged;
      logsAdded = mergedLogs.added;
      for (const id of merged.stageOrTierChangedIds) nextCustomerOpSeq(id);
      if (added === 0 && updated === 0 && logsAdded === 0) return d;
      setLatestWorkspaceCustomers(merged.customers);
      return {...d, customers: merged.customers, crmLogs: mergedLogs.logs};
    });
    if (added === 0 && updated === 0 && logsAdded === 0) {
      if (!opts.silent) {
        const suffix = preservedLocal > 0 ? `（另有 ${preservedLocal} 位保留了本地未回写修改）` : '';
        notify(`${opts.sourceLabel || '飞书客户'}已是最新状态${suffix}`);
      }
      return;
    }
    const savedAfter = await flush();
    const parts = [
      ...(added > 0 ? [`新增 ${added} 位`] : []),
      ...(updated > 0 ? [`更新 ${updated} 位`] : []),
      ...(logsAdded > 0 ? [`新增跟进 ${logsAdded} 条`] : []),
      ...(preservedLocal > 0 ? [`保留本地修改 ${preservedLocal} 位`] : []),
      ...(added === 0 && updated === 0 && unchanged > 0 ? [`未变更 ${unchanged} 位`] : []),
    ].join('、');
    if (!savedAfter) {
      if (!opts.silent) {
        notify({text: `已合并到当前页面（${parts}），但尚未保存到服务器，请留意顶部保存提示`, kind: 'error'});
      }
      return;
    }
    if (!opts.silent) {
      notify(`${opts.sourceLabel || '飞书客户'}已实时拉取并保存：${parts}`);
    }
  }

  async function syncFromFeishu({refresh = true, silent = false}: {refresh?: boolean; silent?: boolean} = {}) {
    if (syncingRef.current) return;
    syncingRef.current = true;
    setSyncingFeishu(true);
    const startEpoch = getFeishuSyncEpoch();
    const startCustomerEpochs = snapshotCustomerWriteEpochs();
    try {
      const res = await fetch(refresh ? '/api/crm/feishu-records?refresh=1' : '/api/crm/feishu-records');
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || '暂时连不上飞书多维表格，请改用「导入客户文件」');
      // Refuse to apply a pull snapshot that started before a local Feishu writeback completed.
      if (body?.stale || getFeishuSyncEpoch() !== startEpoch) {
        if (!silent) notify({text: '刚完成本地修改回写，已跳过旧拉取快照，请再点一次「更新飞书客户」获取最新状态', kind: 'info'});
        return;
      }
      const meta: FeishuSyncMeta = {
        live: Boolean(body?.live),
        mode: String(body?.mode || 'cache'),
        fetchedAt: String(body?.fetchedAt || new Date().toISOString()),
        ...(typeof body?.warning === 'string' ? {warning: body.warning} : {}),
      };
      setFeishuMeta(meta);
      saveFeishuMeta(meta);
      await applyFeishuRecords(
        Array.isArray(body?.records) ? body.records : [],
        Array.isArray(body?.logs) ? body.logs : [],
        {
          silent,
          sourceLabel: meta.live ? '飞书线上最新数据' : '本地飞书档案',
          guardEpoch: startEpoch,
          customerEpochs: startCustomerEpochs,
          offlineFallback: !meta.live,
        },
      );
      if (!silent && meta.warning) {
        notify({text: meta.warning, kind: 'info'});
      }
    } catch (e) {
      if (!silent) {
        notify({text: e instanceof Error ? e.message : '暂时无法更新飞书客户，请稍后重试', kind: 'error'});
      }
    } finally {
      syncingRef.current = false;
      setSyncingFeishu(false);
    }
  }

  function pushUpdatesToFeishu(
    items: FeishuPushItem[],
    okMessage?: string,
    undoAction?: {label: string; run: () => void},
  ) {
    const valid = items.filter(x => /^rec[A-Za-z0-9_-]+$/.test(x.recordId));
    if (!valid.length) {
      if (okMessage) {
        notify(undoAction ? {text: okMessage, actionLabel: undoAction.label, onAction: undoAction.run} : okMessage);
      }
      return;
    }
    bumpFeishuSyncEpoch();
    for (const item of valid) {
      bumpCustomerWriteEpoch(item.customerId);
      feishuPendingWrites.set(item.customerId, (feishuPendingWrites.get(item.customerId) ?? 0) + 1);
    }
    void enqueueFeishuWrite(async () => {
      // Reconcile every queued item against the shared module-level live workspace customers
      // (survives route unmount/remount) right before sending so superseded or already-confirmed
      // edits are never sent out of order to Feishu.
      const liveById = new Map(getLatestWorkspaceCustomers().map(c => [c.id, c]));
      const reconciled: FeishuPushItem[] = [];
      for (const item of valid) {
        const fresh = reconcileQueuedFeishuItem(item, liveById.get(item.customerId));
        if (fresh) reconciled.push(fresh);
      }

      const chunks: FeishuPushItem[][] = [];
      for (let i = 0; i < reconciled.length; i += FEISHU_BATCH_LIMIT) {
        chunks.push(reconciled.slice(i, i + FEISHU_BATCH_LIMIT));
      }
      const succeededItems: FeishuPushItem[] = [];
      const failedItems: FeishuPushItem[] = [];
      let lastMode = 'lark-cli';
      let failReason = '';
      for (const chunk of chunks) {
        // Re-check against shared live workspace customers per chunk even after route remount.
        const chunkLiveById = new Map(getLatestWorkspaceCustomers().map(c => [c.id, c]));
        const liveChunk: FeishuPushItem[] = [];
        for (const item of chunk) {
          const fresh = reconcileQueuedFeishuItem(item, chunkLiveById.get(item.customerId));
          if (fresh) liveChunk.push(fresh);
        }
        if (!liveChunk.length) continue;
        try {
          const res = await fetch('/api/crm/feishu-update', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              updates: liveChunk.map(({customerId: _cid, ...patch}) => patch),
            }),
          });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(body?.error || '飞书回写未成功');
          lastMode = String(body?.mode || lastMode);
          bumpFeishuSyncEpoch();
          for (const done of liveChunk) bumpCustomerWriteEpoch(done.customerId);
          succeededItems.push(...liveChunk);
        } catch (e) {
          failedItems.push(...liveChunk);
          if (!failReason) failReason = e instanceof Error ? e.message : '连接飞书失败';
        }
      }

      const noMoreInflight = new Set<string>();
      for (const item of valid) {
        const left = Math.max(0, (feishuPendingWrites.get(item.customerId) ?? 1) - 1);
        if (left === 0) {
          feishuPendingWrites.delete(item.customerId);
          noMoreInflight.add(item.customerId);
        } else {
          feishuPendingWrites.set(item.customerId, left);
        }
      }

      if (succeededItems.length > 0) {
        const byCustId = new Map(succeededItems.map(v => [v.customerId, v]));
        const applyClear = (list: Customer[]) =>
          list.map(c => {
            const sent = byCustId.get(c.id);
            if (!sent || !c.crm) return c;
            const confirmedKeys: string[] = [];
            if (sent.tier !== undefined && c.crm.tier === sent.tier) confirmedKeys.push('tier');
            if (sent.stage !== undefined && c.crm.stage === sent.stage) confirmedKeys.push('stage');
            if (sent.latestSummary !== undefined && (c.crm.latestSummary ?? '') === sent.latestSummary) confirmedKeys.push('latestSummary');
            if (sent.nextAction !== undefined && (c.crm.nextAction ?? '') === sent.nextAction) confirmedKeys.push('nextAction');
            if (sent.needs !== undefined && (c.crm.needs ?? '') === sent.needs) confirmedKeys.push('needs');
            if (sent.cityPort !== undefined && (c.crm.cityPort ?? '') === sent.cityPort) confirmedKeys.push('cityPort');
            if (sent.whatsapp !== undefined && (c.crm.whatsapp ?? '') === sent.whatsapp) confirmedKeys.push('whatsapp');
            const confirmedSet = new Set(confirmedKeys);
            const prevPending = c.crm.pendingSyncFields ?? [];
            const remaining = prevPending.filter(k => !confirmedSet.has(k));
            const nextCrm: CustomerCrm = {...c.crm};
            const allSentMatched =
              (sent.tier === undefined || confirmedSet.has('tier')) &&
              (sent.stage === undefined || confirmedSet.has('stage')) &&
              (sent.latestSummary === undefined || confirmedSet.has('latestSummary')) &&
              (sent.nextAction === undefined || confirmedSet.has('nextAction')) &&
              (sent.needs === undefined || confirmedSet.has('needs')) &&
              (sent.cityPort === undefined || confirmedSet.has('cityPort')) &&
              (sent.whatsapp === undefined || confirmedSet.has('whatsapp'));
            if (remaining.length > 0 || !noMoreInflight.has(c.id) || !allSentMatched) {
              if (remaining.length > 0) nextCrm.pendingSyncFields = remaining;
              else delete nextCrm.pendingSyncFields;
              nextCrm.localCrmEdited = true;
            } else {
              delete nextCrm.pendingSyncFields;
              delete nextCrm.localCrmEdited;
            }
            return {...c, crm: nextCrm};
          });
        setLatestWorkspaceCustomers(applyClear(getLatestWorkspaceCustomers()));
        setData(d => ({...d, customers: applyClear(d.customers ?? [])}));
        const nowMeta: FeishuSyncMeta = {
          live: true,
          mode: lastMode,
          fetchedAt: new Date().toISOString(),
        };
        setFeishuMeta(nowMeta);
        saveFeishuMeta(nowMeta);
      }

      if (failReason) {
        const failedIds = new Set(failedItems.map(x => x.customerId));
        const partial = succeededItems.length > 0 ? `已回写 ${succeededItems.length}/${reconciled.length} 位，其余 ${failedItems.length} 位` : '';
        notify({
          text: `${okMessage ? `${okMessage}，但` : ''}${partial}暂未回写飞书（${failReason}）；已保留在工作台待重试`,
          kind: 'error',
          ...(failedIds.size > 0
            ? {
                actionLabel: '重试未完成项',
                onAction: () => retryPendingFeishu(getLatestWorkspaceCustomers().filter(c => failedIds.has(c.id))),
              }
            : {}),
        });
      } else if (okMessage && reconciled.length > 0) {
        const text = `${okMessage}（已实时回写飞书）`;
        notify(undoAction ? {text, actionLabel: undoAction.label, onAction: undoAction.run} : text);
      }
    });
  }

  async function importFeishuFile(file: File | undefined) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const records = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.records) ? parsed.records : null;
      if (!records) throw new Error('这份文件里没有找到客户名单，请确认选的是飞书导出的客户文件');
      await applyFeishuRecords(records);
    } catch (e) {
      notify({text: e instanceof Error ? e.message : '打不开这份文件，请确认选的是正确的客户文件', kind: 'error'});
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  // Quick follow-up log composer state — isolated per customerId (including owner & idempotent pendingLogId)
  type LogDraft = {channel: string; action: string; summary: string; detail: string; owner: string; pendingLogId?: string};
  const defaultLogDraft = (): LogDraft => ({channel: 'Meta Messenger', action: '日常跟进', summary: '', detail: '', owner: '彭鑫宇'});
  const [logOpen, setLogOpen] = useState(false);
  const [logCustomerId, setLogCustomerId] = useState('');
  const [logDrafts, setLogDrafts] = useState<Record<string, LogDraft>>({});
  const [savingLog, setSavingLog] = useState(false);
  const [logError, setLogError] = useState('');
  const [drawerHiddenForSync, setDrawerHiddenForSync] = useState(false);

  const activeLogKey = logCustomerId || '__none__';
  const activeLogDraft = logDrafts[activeLogKey] ?? defaultLogDraft();
  const patchLogDraft = (patch: Partial<LogDraft>) =>
    setLogDrafts(prev => ({...prev, [activeLogKey]: {...(prev[activeLogKey] ?? defaultLogDraft()), ...patch}}));
  const clearLogDraft = (custId: string) => {
    const key = custId || '__none__';
    setLogDrafts(prev => {
      if (!(key in prev)) return prev;
      const next = {...prev};
      delete next[key];
      return next;
    });
  };
  const openLogComposer = (custId: string) => {
    setLogCustomerId(custId);
    setLogError('');
    setDrawerHiddenForSync(false);
    setLogOpen(true);
  };
  const hideLogComposerKeepingDraft = () => {
    setLogError('');
    setLogOpen(false);
    setDrawerHiddenForSync(true);
  };
  const cancelLogComposer = () => {
    clearLogDraft(logCustomerId);
    setLogError('');
    setDrawerHiddenForSync(false);
    setLogOpen(false);
  };

  useEffect(() => {
    const v = searchParams.get('view');
    const f = searchParams.get('filter');
    const st = searchParams.get('stage') || '';
    const br = searchParams.get('brand') || '';
    const vol = searchParams.get('volume') || '';
    const ow = searchParams.get('owner') || '';
    const tr = searchParams.get('tier') || '';
    if (v && ['list', 'kanban', 'logs', 'archived'].includes(v)) setDisplayMode(v as CrmDisplayMode);
    if (f && ['all', 'must_reply', 'due_followup', 'tier_a', 'silent_activate'].includes(f)) {
      setQuickFilter(f as CrmQuickFilter);
      if (!v) setDisplayMode('list');
    } else if (st || br || vol || ow || tr) {
      setQuickFilter('all');
    }
    setStageFilter(st);
    setBrandFilter(br);
    setVolumeFilter(vol);
    setOwnerFilter(ow);
    setTierFilter(tr);
  }, [searchParams]);

  const current = drawerId && drawerId !== 'new' ? customers.find(c => c.id === drawerId) : undefined;
  const dirty = !!draft && (drawerId === 'new'
    ? !same(draft, emptyDraft())
    : Boolean(drawerBase && !same(draft, drawerBase)));
  useUnsavedChanges(dirty);
  const confirmDiscard = useConfirmDiscard();

  // Keep an open, untouched drawer synchronized when a background Feishu pull updates the customer.
  useEffect(() => {
    if (!drawerId || drawerId === 'new' || !current || dirty) return;
    const latest = toDraft(current);
    if (!drawerBase || !same(latest, drawerBase)) {
      setDraft(latest);
      setDrawerBase(latest);
    }
  }, [drawerId, current, dirty, drawerBase]);

  const dirtyRef = useRef(false);
  const logOpenRef = useRef(false);
  const drawerIdRef = useRef<string | 'new' | null>(null);
  const clientModeRef = useRef(false);
  dirtyRef.current = dirty;
  logOpenRef.current = logOpen;
  drawerIdRef.current = drawerId;
  clientModeRef.current = clientMode;

  useEffect(() => {
    if (clientMode) return;
    const lastTs = feishuMeta?.fetchedAt ? Date.parse(feishuMeta.fetchedAt) : 0;
    const isStale = !feishuMeta?.live || !Number.isFinite(lastTs) || Date.now() - lastTs > 2 * 60 * 1000;
    if (isStale && !dirtyRef.current && !logOpenRef.current && drawerIdRef.current === null) {
      void syncFromFeishu({refresh: false, silent: true});
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (clientModeRef.current || dirtyRef.current || logOpenRef.current || drawerIdRef.current !== null) return;
      void syncFromFeishu({refresh: true, silent: true});
    }, FEISHU_AUTO_INTERVAL_MS);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientMode]);

  const stats = useMemo(() => computeCrmDashboard(customers), [customers]);
  const disabledCount = useMemo(() => customers.filter(c => c.disabled).length, [customers]);
  const owners = useMemo(() => allCrmOwners(customers), [customers]);
  const summaryMap = useMemo(() => new Map(summarizeCustomers(data).map(s => [s.customer.id, s])), [data]);

  const visibleCustomers = useMemo(
    () =>
      filterCrmCustomers(customers, {
        archived: displayMode === 'archived',
        quickFilter: displayMode === 'archived' ? 'all' : quickFilter,
        owner: ownerFilter,
        tier: displayMode === 'archived' ? '' : tierFilter,
        stage: displayMode === 'archived' ? '' : stageFilter,
        brand: displayMode === 'archived' ? '' : brandFilter,
        volume: displayMode === 'archived' ? '' : volumeFilter,
        query,
        onlyDisabled: displayMode === 'list' && showDisabledOnly,
      }),
    [customers, displayMode, quickFilter, ownerFilter, tierFilter, stageFilter, brandFilter, volumeFilter, query, showDisabledOnly],
  );

  const pickedIds = useMemo(
    () => visibleCustomers.filter(c => selectedIds[c.id]).map(c => c.id),
    [visibleCustomers, selectedIds],
  );

  const writeCustomers = (fn: (items: Customer[]) => Customer[]) => {
    setLatestWorkspaceCustomers(fn(getLatestWorkspaceCustomers()));
    setData(d => ({...d, customers: fn(d.customers ?? [])}));
  };

  const pendingPushItems = useMemo(() => buildPendingFeishuPushItems(customers), [customers]);
  const pendingCustomerIds = useMemo(() => new Set(pendingPushItems.map(p => p.customerId)), [pendingPushItems]);

  const retryPendingFeishu = (subset?: readonly Customer[]) => {
    const source = (subset ?? getLatestWorkspaceCustomers()).filter(c => (feishuPendingWrites.get(c.id) ?? 0) === 0);
    const items = buildPendingFeishuPushItems(source);
    if (!items.length) {
      notify('当前待回写项已在发送或已由更新操作取代，无需重发旧值');
      return;
    }
    pushUpdatesToFeishu(items, `已重试回写 ${items.length} 位客户`);
  };

  const openDrawer = async (id: string | 'new') => {
    if (id === drawerId) return;
    if (dirty && !(await confirmDiscard())) return;
    setDrawerId(id);
    if (id === 'new') {
      const fresh = emptyDraft();
      setDraft(fresh);
      setDrawerBase(fresh);
    } else {
      const target = customers.find(c => c.id === id);
      const snap = target ? toDraft(target) : null;
      setDraft(snap);
      setDrawerBase(snap);
    }
  };

  const flushDeferredFeishuIfAny = () => {
    const deferred = deferredFeishuSnapshotRef.current;
    if (!deferred) return;
    deferredFeishuSnapshotRef.current = null;
    void applyFeishuRecords(deferred.records, deferred.logs, {
      silent: true,
      sourceLabel: deferred.sourceLabel,
      guardEpoch: deferred.guardEpoch,
      offlineFallback: false,
      ignoreDirty: true,
    });
  };

  const closeDrawer = async () => {
    if (dirty && !(await confirmDiscard())) return;
    setDrawerId(null);
    setDraft(null);
    setDrawerBase(null);
    flushDeferredFeishuIfAny();
  };

  const cleanDraft = (d: Draft): Draft => {
    const next: Draft = {...d, name: d.name.trim()};
    if (!next.language) delete next.language;
    if (!next.currency) delete next.currency;
    if (next.crm) {
      const cleaned: CustomerCrm = {};
      for (const [k, v] of Object.entries(next.crm)) {
        if (v !== '' && v !== undefined && v !== null) (cleaned as Record<string, unknown>)[k] = v;
      }
      next.crm = Object.keys(cleaned).length ? cleaned : undefined;
    }
    return next;
  };

  const saveNew = (value: Draft) => {
    const made = create(value);
    writeCustomers(items => [made, ...items]);
    setDrawerId(made.id);
    const snap = toDraft(made);
    setDraft(snap);
    setDrawerBase(snap);
    notify('客户已建档，可直接跟进或一键转报价单');
  };

  const commitDrawerUpdate = (target: Customer, value: Draft, toastText: string, explicitBase?: Draft | null) => {
    const latestDraft = toDraft(target);
    const rawDeferred = deferredFeishuSnapshotRef.current;
    const deferred = rawDeferred &&
      (rawDeferred.customerEpochs.get(target.id) ?? 0) === getCustomerWriteEpoch(target.id)
      ? rawDeferred
      : null;
    const effectiveLatest = deferred
      ? overlayDeferredFeishuRecord(target, latestDraft, deferred.records)
      : latestDraft;
    const base = explicitBase ?? latestDraft;
    const mergeResult = mergeDrawerDraftChanges(base, value, effectiveLatest);
    if (!mergeResult.ok) {
      notify({
        text: `飞书刚更新了该客户的「${mergeResult.conflicts.join('、')}」，与你的修改冲突；请点「还原」载入最新值后再决定是否修改`,
        kind: 'error',
      });
      return;
    }
    const mergedDraft = mergeResult.merged as Draft;
    const changedCrmKeys = mergeResult.changedCrmKeys;
    const changedSet = new Set(changedCrmKeys);
    const prevCrm = target.crm ?? {};
    const crmChanged = changedCrmKeys.length > 0;
    let nextCrm: CustomerCrm | undefined = mergedDraft.crm ? {...mergedDraft.crm} : undefined;
    if (crmChanged) {
      const pending = new Set(prevCrm.pendingSyncFields ?? []);
      if (changedSet.has('tier')) pending.add('tier');
      if (changedSet.has('stage')) pending.add('stage');
      if (changedSet.has('latestSummary')) pending.add('latestSummary');
      if (changedSet.has('nextAction')) pending.add('nextAction');
      if (changedSet.has('needs')) pending.add('needs');
      if (changedSet.has('cityPort')) pending.add('cityPort');
      if (changedSet.has('whatsapp')) pending.add('whatsapp');
      nextCrm = {
        ...(nextCrm ?? {}),
        localCrmEdited: true,
        ...(pending.size ? {pendingSyncFields: [...pending]} : {}),
      };
      if (changedSet.has('tier')) {
        if (nextCrm.tier === 'D' && prevCrm.tier !== 'D') {
          if (prevCrm.tier === 'A' || prevCrm.tier === 'B' || prevCrm.tier === 'C') {
            nextCrm.archivedPrevTier = prevCrm.tier;
          } else {
            delete nextCrm.archivedPrevTier;
          }
        } else if (nextCrm.tier && nextCrm.tier !== 'D') {
          delete nextCrm.archivedPrevTier;
        }
      }
    }
    const nextValue: Draft = {...mergedDraft, crm: nextCrm};
    const saved = update(target, nextValue);
    if (changedSet.has('stage') || changedSet.has('tier')) nextCustomerOpSeq(saved.id);
    writeCustomers(items => items.map(c => (c.id === saved.id ? saved : c)));
    const savedSnap = toDraft(saved);
    setDraft(savedSnap);
    setDrawerBase(savedSnap);
    const recId = saved.crm?.recordId;
    if (crmChanged && recId && /^rec[A-Za-z0-9_-]+$/.test(recId)) {
      const patch: FeishuPushItem = {customerId: saved.id, recordId: recId};
      if (changedSet.has('tier') && saved.crm?.tier) patch.tier = saved.crm.tier;
      if (changedSet.has('stage') && saved.crm?.stage) patch.stage = saved.crm.stage;
      if (changedSet.has('latestSummary')) patch.latestSummary = saved.crm?.latestSummary ?? '';
      if (changedSet.has('nextAction')) patch.nextAction = saved.crm?.nextAction ?? '';
      if (changedSet.has('needs')) patch.needs = saved.crm?.needs ?? '';
      if (changedSet.has('cityPort')) patch.cityPort = saved.crm?.cityPort ?? '';
      if (changedSet.has('whatsapp')) patch.whatsapp = saved.crm?.whatsapp ?? '';
      const hasFeishuField = [patch.tier, patch.stage, patch.latestSummary, patch.nextAction, patch.needs, patch.cityPort, patch.whatsapp].some(v => v !== undefined);
      if (hasFeishuField) {
        deferredFeishuSnapshotRef.current = null;
        pushUpdatesToFeishu([patch], toastText);
        return;
      }
    }
    notify(toastText);
    if (deferred) {
      flushDeferredFeishuIfAny();
    }
  };

  const saveDrawer = () => {
    if (!draft) return;
    if (!draft.name.trim()) {
      notify({text: '请先填写客户名称', kind: 'error'});
      return;
    }
    const value = cleanDraft(draft);
    const twin = findSameName(customers.filter(c => c.id !== current?.id), value.name);
    if (twin) {
      setDuplicate(twin);
      return;
    }
    if (drawerId === 'new') {
      saveNew(value);
    } else if (current) {
      commitDrawerUpdate(current, value, '客户资料与 CRM 跟进信息已保存', drawerBase);
    }
  };

  const quickUpdateCustomer = (
    id: string,
    patch: Partial<CustomerCrm>,
    toastMsg?: string,
    undoAction?: {label: string; run: () => void},
  ): number => {
    const opSeq = nextCustomerOpSeq(id);
    const target = getLatestWorkspaceCustomers().find(c => c.id === id);
    writeCustomers(items => items.map(c => (c.id === id ? patchCustomerCrm(c, patch) : c)));
    if (drawerId === id && draft) {
      setDraft(prev => (prev ? {...prev, crm: {...(prev.crm ?? {}), ...patch}} : prev));
      setDrawerBase(prev => (prev ? {...prev, crm: {...(prev.crm ?? {}), ...patch}} : prev));
    }
    if (target?.crm?.recordId && (patch.stage || patch.tier)) {
      pushUpdatesToFeishu([{
        customerId: id,
        recordId: target.crm.recordId,
        ...(patch.stage ? {stage: patch.stage} : {}),
        ...(patch.tier ? {tier: patch.tier} : {}),
      }], toastMsg, undoAction);
    } else if (toastMsg) {
      notify(undoAction ? {text: toastMsg, actionLabel: undoAction.label, onAction: undoAction.run} : toastMsg);
    }
    return opSeq;
  };

  const clearDrillParam = (key: 'stage' | 'brand' | 'volume' | 'owner' | 'tier') => {
    if (key === 'stage') setStageFilter('');
    if (key === 'brand') setBrandFilter('');
    if (key === 'volume') setVolumeFilter('');
    if (key === 'owner') setOwnerFilter('');
    if (key === 'tier') setTierFilter('');
    const next = new URLSearchParams(searchParams);
    next.delete(key);
    setSearchParams(next, {replace: true});
  };

  const resetAllFilters = () => {
    setQuickFilter('all');
    setOwnerFilter('');
    setTierFilter('');
    setStageFilter('');
    setBrandFilter('');
    setVolumeFilter('');
    setQuery('');
    setShowDisabledOnly(false);
    const next = new URLSearchParams();
    next.set('view', displayMode);
    setSearchParams(next, {replace: true});
  };

  const toggleStageSelectAll = (stageCustomers: readonly Customer[]) => {
    if (!stageCustomers.length) return;
    const allPicked = stageCustomers.every(c => selectedIds[c.id]);
    setSelectedIds(prev => {
      const next = {...prev};
      for (const c of stageCustomers) {
        if (allPicked) delete next[c.id];
        else next[c.id] = true;
      }
      return next;
    });
  };

  const moveCustomerStageWithUndo = (c: Customer, targetStage: CrmStage) => {
    const prevStage: CrmStage = c.crm?.stage ?? '① 新线索/未破冰';
    if (prevStage === targetStage) return;
    let boundOpSeq = 0;
    boundOpSeq = quickUpdateCustomer(
      c.id,
      {stage: targetStage},
      `已将「${c.name}」移至 ${CRM_STAGE_SHORT[targetStage]}`,
      {
        label: '撤回',
        run: () => {
          const latest = getLatestWorkspaceCustomers().find(x => x.id === c.id);
          if (!latest || getCustomerOpSeq(c.id) !== boundOpSeq || latest.crm?.stage !== targetStage) {
            notify({text: `「${c.name}」已有更新的状态修改，旧撤回已失效`, kind: 'info'});
            return;
          }
          quickUpdateCustomer(c.id, {stage: prevStage}, `已将「${c.name}」撤回至 ${CRM_STAGE_SHORT[prevStage]}`);
        },
      },
    );
  };

  const archiveCustomerWithUndo = (c: Customer) => {
    const prevTier: CrmTier = c.crm?.tier ?? 'B';
    if (prevTier === 'D') return;
    let boundOpSeq = 0;
    boundOpSeq = quickUpdateCustomer(
      c.id,
      {tier: 'D'},
      `已将「${c.name}」移入 D 档归档`,
      {
        label: '撤回',
        run: () => {
          const latest = getLatestWorkspaceCustomers().find(x => x.id === c.id);
          if (!latest || getCustomerOpSeq(c.id) !== boundOpSeq || latest.crm?.tier !== 'D') {
            notify({text: `「${c.name}」已有更新的状态修改，旧撤回已失效`, kind: 'info'});
            return;
          }
          quickUpdateCustomer(c.id, {tier: prevTier}, `已将「${c.name}」恢复回 ${prevTier} 档`);
        },
      },
    );
  };

  const endKanbanDrag = () => {
    setDraggingId(null);
    setDragOverStage(null);
    setDragOverArchive(false);
  };

  const handleRestoreArchived = (c: Customer) => {
    nextCustomerOpSeq(c.id);
    const restored = restoreArchivedCustomer(c);
    writeCustomers(items => items.map(x => (x.id === c.id ? restored : x)));
    if (drawerId === c.id) {
      const patchDrawer = (prev: Draft | null) => {
        if (!prev) return toDraft(restored);
        const nextCrm: CustomerCrm = {
          ...(prev.crm ?? {}),
          tier: restored.crm?.tier,
          localCrmEdited: true,
        };
        delete nextCrm.archivedPrevTier;
        return {...prev, crm: nextCrm};
      };
      setDraft(patchDrawer);
      setDrawerBase(patchDrawer);
    }
    const msg = `已将「${c.name}」恢复到 ${restored.crm?.tier ?? 'B'} 档`;
    if (restored.crm?.recordId && restored.crm?.tier) {
      pushUpdatesToFeishu([{customerId: c.id, recordId: restored.crm.recordId, tier: restored.crm.tier}], msg);
    } else {
      notify(msg);
    }
  };

  const applyBatchStage = () => {
    if (!pickedIds.length) return;
    const set = new Set(pickedIds);
    for (const id of pickedIds) nextCustomerOpSeq(id);
    const toPush: FeishuPushItem[] = customers
      .filter(c => set.has(c.id) && c.crm?.recordId)
      .map(c => ({customerId: c.id, recordId: c.crm!.recordId!, stage: batchStage}));
    writeCustomers(items => items.map(c => (set.has(c.id) ? patchCustomerCrm(c, {stage: batchStage}) : c)));
    setSelectedIds({});
    const msg = `已将 ${pickedIds.length} 位客户批量移至「${CRM_STAGE_SHORT[batchStage]}」`;
    if (toPush.length) pushUpdatesToFeishu(toPush, msg);
    else notify(msg);
  };

  const applyBatchTier = (targetTier: CrmTier) => {
    if (!pickedIds.length) return;
    const set = new Set(pickedIds);
    for (const id of pickedIds) nextCustomerOpSeq(id);
    const toPush: FeishuPushItem[] = customers
      .filter(c => set.has(c.id) && c.crm?.recordId)
      .map(c => ({customerId: c.id, recordId: c.crm!.recordId!, tier: targetTier}));
    writeCustomers(items => items.map(c => (set.has(c.id) ? patchCustomerCrm(c, {tier: targetTier}) : c)));
    setSelectedIds({});
    const msg = targetTier === 'D' ? `已批量归档 ${pickedIds.length} 位客户` : `已将 ${pickedIds.length} 位客户设为 ${targetTier} 档`;
    if (toPush.length) pushUpdatesToFeishu(toPush, msg);
    else notify(msg);
  };

  const submitFollowupLog = async (targetCustomer?: Customer) => {
    if (savingLog) return;
    const cust = targetCustomer ?? customers.find(c => c.id === logCustomerId);
    if (!cust) {
      notify({text: '请先选择关联客户', kind: 'error'});
      return;
    }
    const draftKey = cust.id || '__none__';
    const draftLog = logDrafts[draftKey] ?? activeLogDraft;
    if (!draftLog.summary.trim()) {
      notify({text: '请填写跟进摘要', kind: 'error'});
      return;
    }
    setSavingLog(true);
    setLogError('');
    try {
      const existingPendingId = draftLog.pendingLogId;
      const alreadyInWorkspace = Boolean(existingPendingId && crmLogs.some(l => l.id === existingPendingId));

      // Only flush pre-existing unrelated edits before inserting a brand-new log entry.
      // When retrying an already-queued log (same pendingLogId), skip pre-flush and upsert idempotently
      // so a transient 500 followed by retry never creates a duplicate log row.
      if (!alreadyInWorkspace) {
        const savedBefore = await flush();
        if (!savedBefore) {
          const msg = '当前页面还有未保存的修改或版本冲突。可先点下方「保留草稿并收起」，处理顶部刷新提示后再回来提交。';
          setLogError(msg);
          notify({text: msg, kind: 'error'});
          return;
        }
      }

      const logId = existingPendingId || uid();
      if (!existingPendingId) {
        setLogDrafts(prev => ({
          ...prev,
          [draftKey]: {...(prev[draftKey] ?? draftLog), pendingLogId: logId},
        }));
      }

      const interactionTime = new Date().toISOString();
      const entry = createCrmLog({
        id: logId,
        customerId: cust.id,
        customerName: cust.name,
        channel: draftLog.channel,
        actionType: draftLog.action,
        summary: draftLog.summary.trim(),
        detail: draftLog.detail.trim(),
        owner: draftLog.owner.trim() || '彭鑫宇',
      });
      const nextSummary = `${entry.time} ${entry.owner}（${entry.channel}）：${entry.summary}`;
      setData(d => {
        const prevLogs = d.crmLogs ?? [];
        const hasLog = prevLogs.some(l => l.id === entry.id);
        const nextLogs = hasLog
          ? prevLogs.map(l => (l.id === entry.id ? entry : l))
          : [entry, ...prevLogs];
        return {
          ...d,
          crmLogs: nextLogs,
          customers: (d.customers ?? []).map(c =>
            c.id === cust.id
              ? patchCustomerCrm(c, {
                  lastInteraction: interactionTime,
                  latestSummary: nextSummary,
                })
              : c,
          ),
        };
      });
      if (drawerId === cust.id) {
        setDraft(prev => prev ? {
          ...prev,
          crm: {
            ...(prev.crm ?? {}),
            lastInteraction: interactionTime,
            latestSummary: nextSummary,
            localCrmEdited: true,
          },
        } : prev);
      }
      const savedAfter = await flush();
      if (!savedAfter) {
        const msg = '跟进日志暂未保存到服务器（网络波动或在其他窗口被修改过）。草稿已保留：临时故障可直接再点「保存跟进记录」重试；如顶部提示冲突，请点「保留草稿并收起」刷新后再回来提交。';
        setLogError(msg);
        notify({text: msg, kind: 'error'});
        return;
      }
      clearLogDraft(cust.id);
      setLogError('');
      setDrawerHiddenForSync(false);
      setLogOpen(false);
      // Best-effort live writeback to Feishu log table + customer summary (never blocks local save)
      const recId = cust.crm?.recordId;
      if (recId && /^rec[A-Za-z0-9_-]+$/.test(recId)) {
        try {
          const logRes = await fetch('/api/crm/feishu-log', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
              customerRecordId: recId,
              customerName: cust.name,
              channel: entry.channel,
              actionType: entry.actionType,
              summary: entry.summary,
              detail: entry.detail,
              owner: entry.owner,
            }),
          });
          const logBody = await logRes.json().catch(() => ({}));
          if (!logRes.ok) {
            throw new Error(logBody?.error || '飞书日志写入失败');
          }
          bumpFeishuSyncEpoch();
          // Atomically re-key or deduplicate the local log entry to `feishu-log-${recordId}`,
          // preserving the user's locally entered owner/channel/detail even if a concurrent pull imported the Feishu row first.
          const feishuLogId = typeof logBody?.recordId === 'string' && logBody.recordId.trim()
            ? `feishu-log-${logBody.recordId.trim()}`
            : '';
          if (feishuLogId) {
            setData(d => {
              const prevLogs = d.crmLogs ?? [];
              const mergedEntry = {...entry, id: feishuLogId};
              const alreadyImported = prevLogs.some(l => l.id === feishuLogId && l.id !== entry.id);
              const nextLogs = alreadyImported
                ? prevLogs
                    .filter(l => l.id !== entry.id)
                    .map(l => (l.id === feishuLogId ? mergedEntry : l))
                : prevLogs.map(l => (l.id === entry.id ? mergedEntry : l));
              return {...d, crmLogs: nextLogs};
            });
            void flush();
          }
          pushUpdatesToFeishu(
            [{customerId: cust.id, recordId: recId, latestSummary: nextSummary}],
            `已为「${cust.name}」记入跟进日志`,
          );
        } catch (e) {
          notify({
            text: `已为「${cust.name}」保存到本工作台，但暂未回写飞书（${e instanceof Error ? e.message : '连接失败'}）`,
            kind: 'error',
          });
        }
      } else {
        notify(`已为「${cust.name}」记入并保存跟进日志`);
      }
    } finally {
      setSavingLog(false);
    }
  };

  const changeMode = (mode: CrmDisplayMode) => {
    setDisplayMode(mode);
    setShowDisabledOnly(false);
    setSelectedIds({});
    const next = new URLSearchParams(searchParams);
    next.set('view', mode);
    if (mode !== 'list') next.delete('filter');
    setSearchParams(next, {replace: true});
  };

  const changeFilter = (f: CrmQuickFilter) => {
    setShowDisabledOnly(false);
    setQuickFilter(f);
    setSelectedIds({});
    const next = new URLSearchParams(searchParams);
    next.set('view', 'list');
    if (f === 'all') next.delete('filter');
    else next.set('filter', f);
    setSearchParams(next, {replace: true});
  };

  const toggleAllVisible = () => {
    if (pickedIds.length === visibleCustomers.length && visibleCustomers.length > 0) {
      setSelectedIds({});
    } else {
      setSelectedIds(Object.fromEntries(visibleCustomers.map(c => [c.id, true])));
    }
  };

  if (clientMode) {
    return (
      <div className="page crm-page">
        <div className="page-heading crm-heading">
          <div>
            <h1>客户 CRM（已隐藏）</h1>
            <p>对外展示模式已开启：内部客户分级、销售阶段、内部备注与跟进记录已自动屏蔽，避免向外部客户泄露。</p>
          </div>
          <div className="crm-head-actions">
            <Link className="btn" to="/records">查看订单与单证</Link>
            <Btn primary onClick={() => setClientMode(false)}>退出对外展示模式</Btn>
          </div>
        </div>
        <div className="ov-section">
          <div className="ov-empty-wrap">
            <Empty title="内部客户资料与跟进记录已保护">
              <p>向客户展示完单据后，点击「退出对外展示模式」即可恢复全部 CRM 视图。</p>
              <div className="row-actions">
                <Link className="btn" to="/records">去查看单据</Link>
                <Btn primary onClick={() => setClientMode(false)}>退出对外展示模式</Btn>
              </div>
            </Empty>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page crm-page">
      <div className="page-heading crm-heading">
        <div>
          <h1>客户 CRM</h1>
          <p>
            活跃客户 {stats.totalActive} 位 · 刚回必回 {stats.mustReply} · 今日到期 {stats.dueFollowup} · A 档重点 {stats.tierA} · 已归档 {stats.archived}
            {feishuMeta && (
              <>
                {' · '}
                {feishuMeta.live
                  ? `飞书实时已连（${formatSyncTime(feishuMeta.fetchedAt)}）`
                  : `本地飞书档案（${formatSyncTime(feishuMeta.fetchedAt) || '离线'}）`}
              </>
            )}
          </p>
        </div>
        <div className="crm-head-actions">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={e => void importFeishuFile(e.target.files?.[0])}
          />
          <Btn quiet disabled={syncingFeishu} onClick={() => void syncFromFeishu({refresh: true})}>
            {syncingFeishu ? '正在连飞书…' : '更新飞书客户'}
          </Btn>
          <Btn quiet onClick={() => fileInputRef.current?.click()}>导入客户文件</Btn>
          <Btn onClick={() => openLogComposer(current?.id || visibleCustomers[0]?.id || '')}>
            {drawerHiddenForSync && logCustomerId && logDrafts[logCustomerId] ? '继续提交暂存跟进' : '+ 记一笔跟进'}
          </Btn>
          <Btn primary onClick={() => void openDrawer('new')}><Plus size={16} aria-hidden />新建客户</Btn>
        </div>
      </div>

      {/* Top 4 CRM Views + Filters */}
      <div className="crm-toolbar">
        <div className="cust-view-bar" role="tablist" aria-label="CRM 工作视图">
          <button type="button" role="tab" aria-selected={displayMode === 'list'} className={displayMode === 'list' ? 'is-active' : ''} onClick={() => changeMode('list')}>
            清单筛选 <span className="cust-tab-count">{stats.totalActive}</span>
          </button>
          <button type="button" role="tab" aria-selected={displayMode === 'kanban'} className={displayMode === 'kanban' ? 'is-active' : ''} onClick={() => changeMode('kanban')}>
            7 阶段看板
          </button>
          <button type="button" role="tab" aria-selected={displayMode === 'logs'} className={displayMode === 'logs' ? 'is-active' : ''} onClick={() => changeMode('logs')}>
            跟进日志 <span className="cust-tab-count">{crmLogs.length}</span>
          </button>
          <button type="button" role="tab" aria-selected={displayMode === 'archived'} className={displayMode === 'archived' ? 'is-active' : ''} onClick={() => changeMode('archived')}>
            已归档 D 档 <span className="cust-tab-count">{stats.archived}</span>
          </button>
        </div>

        {displayMode !== 'logs' && (
          <div className="crm-filter-controls">
            <select
              aria-label="按跟进人筛选"
              value={ownerFilter}
              onChange={e => {
                const val = e.target.value;
                setOwnerFilter(val);
                const next = new URLSearchParams(searchParams);
                if (val) next.set('owner', val);
                else next.delete('owner');
                setSearchParams(next, {replace: true});
              }}
            >
              <option value="">全部跟进人</option>
              {owners.map(o => <option key={o} value={o}>{o}</option>)}
              <option value="未分配">未分配</option>
            </select>
            {displayMode !== 'archived' && (
              <select
                aria-label="按档位筛选"
                value={tierFilter}
                onChange={e => {
                  const val = e.target.value;
                  setTierFilter(val);
                  const next = new URLSearchParams(searchParams);
                  if (val) next.set('tier', val);
                  else next.delete('tier');
                  setSearchParams(next, {replace: true});
                }}
              >
                <option value="">全部档位</option>
                <option value="A">A 档重点</option>
                <option value="B">B 档中档</option>
                <option value="C">C 档培育</option>
              </select>
            )}
            <label className="crm-search-box">
              <MagnifyingGlass size={15} aria-hidden />
              <input
                type="search"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="搜客户、城市、品牌、需求..."
                aria-label="搜索 CRM 客户"
              />
            </label>
          </div>
        )}
      </div>

      {/* Quick Action Filters for List & Kanban */}
      {(displayMode === 'list' || displayMode === 'kanban') && (
        <div className="crm-quick-bar" role="group" aria-label="跟进优先级快筛">
          {([
            ['all', '全部活跃', stats.totalActive],
            ['must_reply', '客户刚回 · 必回', stats.mustReply],
            ['due_followup', '超期 / 今日到期', stats.dueFollowup],
            ['tier_a', 'A 档重点', stats.tierA],
            ['silent_activate', '静默 ≥7 天待激活', stats.silentActivate],
          ] as [CrmQuickFilter, string, number][]).map(([key, label, cnt]) => (
            <button
              key={key}
              type="button"
              className={`crm-chip${!showDisabledOnly && quickFilter === key ? ' is-active' : ''}${key === 'must_reply' && cnt > 0 ? ' is-urgent' : ''}`}
              aria-pressed={!showDisabledOnly && quickFilter === key}
              onClick={() => changeFilter(key)}
            >
              <span>{label}</span>
              <span className="crm-chip-cnt">{cnt}</span>
            </button>
          ))}
          {(disabledCount > 0 || showDisabledOnly) && (
            <button
              key="disabled"
              type="button"
              className={`crm-chip${showDisabledOnly ? ' is-active' : ''}`}
              aria-pressed={showDisabledOnly}
              onClick={() => { setDisplayMode('list'); setShowDisabledOnly(v => !v); setSelectedIds({}); }}
            >
              <span>已停用</span>
              <span className="crm-chip-cnt">{disabledCount}</span>
            </button>
          )}
        </div>
      )}

      {/* Active Drilldown Filter Pills (from Big Dashboard clicks) */}
      {(stageFilter || brandFilter || volumeFilter) && (
        <div className="crm-active-filters" role="region" aria-label="已生效的大看板下钻筛选">
          <span className="crm-active-label">当前下钻：</span>
          {stageFilter && (
            <button type="button" className={`crm-pill is-${stageTone(stageFilter as CrmStage)} crm-pill-removable`} onClick={() => clearDrillParam('stage')}>
              <span>阶段：{stageFilter}</span>
              <X size={12} aria-hidden />
            </button>
          )}
          {brandFilter && (
            <button type="button" className={`crm-pill is-${brandTone(brandFilter)} crm-pill-removable`} onClick={() => clearDrillParam('brand')}>
              <span>品牌：{brandFilter}</span>
              <X size={12} aria-hidden />
            </button>
          )}
          {volumeFilter && (
            <button type="button" className={`crm-pill is-${volumeTone(volumeFilter)} crm-pill-removable`} onClick={() => clearDrillParam('volume')}>
              <span>体量：{volumeFilter}</span>
              <X size={12} aria-hidden />
            </button>
          )}
          <button type="button" className="btn quiet crm-op-btn" onClick={resetAllFilters}>清除筛选</button>
        </div>
      )}

      {/* Pending Feishu Writeback Retry Banner (visible across List, Kanban, Logs & Archived views) */}
      {!clientMode && pendingPushItems.length > 0 && (
        <div className="crm-pending-bar" role="status" aria-live="polite">
          <span>有 <strong>{pendingPushItems.length}</strong> 位客户的修改暂未回写飞书（含已归档客户），本地修改已保留</span>
          <Btn onClick={() => retryPendingFeishu()}>立即重试回写飞书</Btn>
        </div>
      )}

      {/* Batch Action Bar (works in BOTH List & Kanban views!) */}
      {(displayMode === 'list' || displayMode === 'kanban') && pickedIds.length > 0 && (
        <div className="crm-batch-bar" role="region" aria-label="批量操作">
          <span>已选 <strong>{pickedIds.length}</strong> 位客户</span>
          <div className="crm-batch-actions">
            <select aria-label="批量目标阶段" value={batchStage} onChange={e => setBatchStage(e.target.value as CrmStage)}>
              {CRM_STAGES.map(st => <option key={st} value={st}>{st}</option>)}
            </select>
            <Btn onClick={applyBatchStage}>批量移阶段</Btn>
            <select aria-label="批量目标档位" value={batchTier} onChange={e => setBatchTier(e.target.value as CrmTier)}>
              {tierCodes.map(t => <option key={t} value={t}>{CRM_TIER_LABELS[t]}</option>)}
            </select>
            <Btn onClick={() => applyBatchTier(batchTier)}>批量改档位</Btn>
            <Btn quiet onClick={() => applyBatchTier('D')}>批量归档 D 档</Btn>
            <Btn quiet onClick={() => setSelectedIds({})}>取消勾选</Btn>
          </div>
        </div>
      )}

      {/* VIEW 1: LIST */}
      {displayMode === 'list' && (
        <div className="crm-table-shell">
          {!visibleCustomers.length ? (
            <div className="ov-empty-wrap">
              <Empty title="当前筛选条件下没有客户">
                <Btn onClick={resetAllFilters}>重置筛选条件</Btn>
              </Empty>
            </div>
          ) : (
            <table className="crm-table">
              <thead>
                <tr>
                  <th className="crm-col-check">
                    <input
                      type="checkbox"
                      aria-label="全选当前列表客户"
                      checked={pickedIds.length === visibleCustomers.length && visibleCustomers.length > 0}
                      onChange={toggleAllVisible}
                    />
                  </th>
                  <th>客户 / 身份与港口</th>
                  <th>销售阶段</th>
                  <th>档位</th>
                  <th>今日待办</th>
                  <th>意向品牌与体量</th>
                  <th>跟进人</th>
                  <th className="ov-num">关联单证</th>
                  <th>快捷操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleCustomers.map(c => {
                  const sum = summaryMap.get(c.id);
                  const todo = cleanTodoLabel(c.crm?.todoStatus);
                  const urgent = isMustReply(c);
                  const due = isDueFollowup(c);
                  const st: CrmStage = c.crm?.stage ?? '① 新线索/未破冰';
                  const tier: CrmTier = c.crm?.tier ?? 'B';
                  const brands = splitBrands(c.crm?.brands);
                  const silent = typeof c.crm?.silentDays === 'number' && c.crm.silentDays >= 7;
                  const todoPillTone = urgent ? 'rose' : due ? 'amber' : silent ? 'violet' : 'emerald';
                  return (
                    <tr key={c.id} className={drawerId === c.id ? 'is-selected' : ''}>
                      <td className="crm-col-check" onClick={e => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`选择 ${c.name}`}
                          checked={Boolean(selectedIds[c.id])}
                          onChange={e => setSelectedIds(prev => ({...prev, [c.id]: e.target.checked}))}
                        />
                      </td>
                      <td className="crm-cell-main" onClick={() => void openDrawer(c.id)}>
                        <strong>
                          {c.name}
                          {pendingCustomerIds.has(c.id) && (
                            <span className="crm-pill-sm is-rose crm-inline-pending">待回写飞书</span>
                          )}
                        </strong>
                        <small>{[c.crm?.role, c.crm?.cityPort || c.address].filter(Boolean).join(' · ') || '—'}</small>
                      </td>
                      <td onClick={() => void openDrawer(c.id)}>
                        <span className={`crm-pill is-${stageTone(st)}`}>{CRM_STAGE_SHORT[st]}</span>
                      </td>
                      <td onClick={() => void openDrawer(c.id)}>
                        <span className={`crm-pill is-${tierTone(tier)}`}>{tier} 档</span>
                      </td>
                      <td onClick={() => void openDrawer(c.id)}>
                        <span className={`crm-pill is-${todoPillTone}`}>
                          {todo || (silent ? `静默 ${c.crm?.silentDays} 天` : '正常')}
                        </span>
                      </td>
                      <td className="crm-cell-brands" onClick={() => void openDrawer(c.id)}>
                        <div className="crm-pill-group">
                          {brands.slice(0, 2).map(b => (
                            <span key={b} className={`crm-pill-sm is-${brandTone(b)}`}>{b}</span>
                          ))}
                          {brands.length > 2 && <span className="crm-pill-sm is-slate">+{brands.length - 2}</span>}
                          {c.crm?.volume && (
                            <span className={`crm-pill-sm is-${volumeTone(c.crm.volume)}`}>{c.crm.volume}</span>
                          )}
                          {!brands.length && !c.crm?.volume && <span className="crm-muted-dash">—</span>}
                        </div>
                      </td>
                      <td onClick={() => void openDrawer(c.id)}>
                        <span className={c.crm?.owner ? 'crm-owner-text' : 'crm-muted-dash'}>{c.crm?.owner || '未分配'}</span>
                      </td>
                      <td className="ov-num" onClick={() => void openDrawer(c.id)}>
                        {sum && sum.orderCount > 0 ? (
                          <div className="crm-order-stat">
                            <strong>{sum.totalSummary}</strong>
                            <small>{sum.orderCount} 单</small>
                          </div>
                        ) : '—'}
                      </td>
                      <td>
                        <div className="crm-row-ops">
                          <button type="button" className="btn quiet crm-op-btn" onClick={() => navigate(`/orders/new?customerId=${encodeURIComponent(c.id)}`)}>
                            转报价
                          </button>
                          <button type="button" className="btn quiet crm-op-btn" onClick={() => void openDrawer(c.id)}>
                            详情
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* VIEW 2: 7-STAGE DRAGGABLE KANBAN */}
      {displayMode === 'kanban' && (
        <>
          <div className="crm-kanban" role="region" aria-label="7 阶段可拖拽销售看板">
            {CRM_STAGES.map(stage => {
              const col = visibleCustomers.filter(c => (c.crm?.stage ?? '① 新线索/未破冰') === stage);
              const tone = stageTone(stage);
              const pickedInCol = col.filter(c => selectedIds[c.id]).length;
              const allColPicked = col.length > 0 && pickedInCol === col.length;
              const isOver = dragOverStage === stage && Boolean(draggingId);
              return (
                <section
                  className={`crm-kanban-col${isOver ? ' is-drop-over' : ''}`}
                  key={stage}
                  aria-label={stage}
                  onDragOver={e => {
                    if (!draggingId) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (dragOverStage !== stage) setDragOverStage(stage);
                  }}
                  onDragLeave={e => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dragOverStage === stage) {
                      setDragOverStage(null);
                    }
                  }}
                  onDrop={e => {
                    e.preventDefault();
                    const droppedId = draggingId || e.dataTransfer.getData('text/plain');
                    endKanbanDrag();
                    const target = customers.find(x => x.id === droppedId);
                    if (target) moveCustomerStageWithUndo(target, stage);
                  }}
                >
                  <header className="crm-kanban-head">
                    <div className="crm-kanban-head-left">
                      <i className={`crm-dot is-${tone}`} aria-hidden="true" />
                      <strong>{stage}</strong>
                      <span className={`crm-pill-sm is-${tone}`}>{col.length}</span>
                    </div>
                    {col.length > 0 && (
                      <button
                        type="button"
                        className={`crm-col-select${allColPicked ? ' is-active' : ''}`}
                        aria-pressed={allColPicked}
                        onClick={() => toggleStageSelectAll(col)}
                      >
                        {allColPicked ? `已选 ${pickedInCol}` : pickedInCol > 0 ? `${pickedInCol}/${col.length}` : '全选'}
                      </button>
                    )}
                  </header>
                  <div className="crm-kanban-list">
                    {!col.length ? (
                      <div className="crm-kanban-empty">{isOver ? '松手移入本阶段' : '暂无客户'}</div>
                    ) : col.map(c => {
                      const todo = cleanTodoLabel(c.crm?.todoStatus);
                      const urgent = isMustReply(c);
                      const due = isDueFollowup(c);
                      const tier: CrmTier = c.crm?.tier ?? 'B';
                      const brands = splitBrands(c.crm?.brands);
                      const picked = Boolean(selectedIds[c.id]);
                      const isDragging = draggingId === c.id;
                      const todoTone = urgent ? 'rose' : due ? 'amber' : 'slate';
                      return (
                        <article
                          className={`crm-kcard${picked ? ' is-picked' : ''}${isDragging ? ' is-dragging' : ''}`}
                          key={c.id}
                          draggable
                          onDragStart={e => {
                            setDraggingId(c.id);
                            e.dataTransfer.effectAllowed = 'move';
                            e.dataTransfer.setData('text/plain', c.id);
                          }}
                          onDragEnd={endKanbanDrag}
                        >
                          <div className="crm-kcard-head-row">
                            <input
                              type="checkbox"
                              className="crm-kcard-check"
                              aria-label={`选择 ${c.name}`}
                              checked={picked}
                              onChange={e => setSelectedIds(prev => ({...prev, [c.id]: e.target.checked}))}
                            />
                            <button type="button" className="crm-kcard-name-btn" onClick={() => void openDrawer(c.id)}>
                              <strong>{c.name}</strong>
                            </button>
                            <span className={`crm-pill-sm is-${tierTone(tier)}`}>{tier} 档</span>
                          </div>
                          <button type="button" className="crm-kcard-body" onClick={() => void openDrawer(c.id)}>
                            <div className="crm-pill-group">
                              {todo && <span className={`crm-pill-sm is-${todoTone}`}>{todo}</span>}
                              {c.crm?.volume && <span className={`crm-pill-sm is-${volumeTone(c.crm.volume)}`}>{c.crm.volume}</span>}
                              {brands.slice(0, 2).map(b => (
                                <span key={b} className={`crm-pill-sm is-${brandTone(b)}`}>{b}</span>
                              ))}
                              {brands.length > 2 && <span className="crm-pill-sm is-slate">+{brands.length - 2}</span>}
                            </div>
                            {!clientMode && c.crm?.needs && <p className="crm-kcard-needs">{c.crm.needs}</p>}
                            <div className="crm-kcard-foot">
                              <span>{[c.crm?.owner || '未分配', c.crm?.cityPort].filter(Boolean).join(' · ')}</span>
                              {typeof c.crm?.silentDays === 'number' && <span>静默 {c.crm.silentDays}天</span>}
                            </div>
                          </button>
                          <div className="crm-kcard-actions">
                            <select
                              aria-label={`修改 ${c.name} 阶段`}
                              value={stage}
                              onChange={e => moveCustomerStageWithUndo(c, e.target.value as CrmStage)}
                            >
                              {CRM_STAGES.map(s => <option key={s} value={s}>{CRM_STAGE_SHORT[s]}</option>)}
                            </select>
                            <button type="button" className="btn quiet crm-op-btn" onClick={() => navigate(`/orders/new?customerId=${encodeURIComponent(c.id)}`)}>
                              报价
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>

          {/* Floating Bottom Archive Dropzone — appears smoothly while dragging a card */}
          <div
            className={`crm-archive-dropzone${draggingId ? ' is-visible' : ''}${dragOverArchive ? ' is-over' : ''}`}
            role="region"
            aria-label="拖入 D 档归档区"
            aria-hidden={!draggingId}
            onDragOver={e => {
              if (!draggingId) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (!dragOverArchive) setDragOverArchive(true);
            }}
            onDragLeave={e => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOverArchive(false);
            }}
            onDrop={e => {
              e.preventDefault();
              const droppedId = draggingId || e.dataTransfer.getData('text/plain');
              endKanbanDrag();
              const target = customers.find(x => x.id === droppedId);
              if (target) archiveCustomerWithUndo(target);
            }}
          >
            <Archive size={18} aria-hidden />
            <span>{dragOverArchive ? '松手即可移入 D 档归档（可随时撤回或恢复）' : '拖到这里移入 D 档归档（不跟进）'}</span>
          </div>
        </>
      )}

      {/* VIEW 3: FOLLOW-UP LOGS */}
      {displayMode === 'logs' && (
        <div className="crm-table-shell">
          {!crmLogs.length ? (
            <div className="ov-empty-wrap">
              <Empty title="还没有独立跟进日志">
                <Btn primary onClick={() => { setLogOpen(true); setLogCustomerId(customers[0]?.id || ''); }}>+ 记下第一笔跟进</Btn>
              </Empty>
            </div>
          ) : (
            <table className="crm-table">
              <thead>
                <tr>
                  <th>跟进时间</th>
                  <th>关联客户</th>
                  <th>渠道 / 动作</th>
                  <th>跟进摘要与报价详情</th>
                  <th>跟进人</th>
                </tr>
              </thead>
              <tbody>
                {crmLogs.map(log => (
                  <tr key={log.id}>
                    <td className="crm-mono">{log.time}</td>
                    <td>
                      {log.customerId ? (
                        <button type="button" className="crm-link-btn" onClick={() => void openDrawer(log.customerId!)}>
                          {log.customerName}
                        </button>
                      ) : <strong>{log.customerName}</strong>}
                    </td>
                    <td>{log.channel} · {log.actionType}</td>
                    <td>
                      <strong>{log.summary}</strong>
                      {!clientMode && log.detail && <div className="crm-log-detail">{log.detail}</div>}
                    </td>
                    <td>{log.owner}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* VIEW 4: ARCHIVED D TIER */}
      {displayMode === 'archived' && (
        <div className="crm-table-shell">
          {!visibleCustomers.length ? (
            <div className="ov-empty-wrap">
              <Empty title="已归档（D 档）里暂时没有客户" />
            </div>
          ) : (
            <table className="crm-table">
              <thead>
                <tr>
                  <th>客户名</th>
                  <th>归档前原档位</th>
                  <th>最后阶段</th>
                  <th>意向品牌 / 需求</th>
                  <th>跟进人</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleCustomers.map(c => (
                  <tr key={c.id}>
                    <td onClick={() => void openDrawer(c.id)} className="crm-cell-main">
                      <strong>
                        {c.name}
                        {pendingCustomerIds.has(c.id) && (
                          <span className="crm-pill-sm is-rose crm-inline-pending">待回写飞书</span>
                        )}
                      </strong>
                      <small>{c.crm?.cityPort || c.address || '—'}</small>
                    </td>
                    <td>{c.crm?.archivedPrevTier ? `${c.crm.archivedPrevTier} 档` : '未记录（默认恢复 B 档）'}</td>
                    <td>{CRM_STAGE_SHORT[c.crm?.stage ?? '① 新线索/未破冰']}</td>
                    <td className="crm-cell-brands">{[c.crm?.brands, c.crm?.needs].filter(Boolean).join(' · ') || '—'}</td>
                    <td><span className="crm-owner-text">{c.crm?.owner || '未分配'}</span></td>
                    <td>
                      <div className="crm-row-ops">
                        {pendingCustomerIds.has(c.id) && (
                          <Btn onClick={() => retryPendingFeishu([c])}>重试回写</Btn>
                        )}
                        <Btn onClick={() => handleRestoreArchived(c)}>恢复原档位</Btn>
                        <Btn quiet onClick={() => void openDrawer(c.id)}>查看</Btn>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* RIGHT UNIFIED CUSTOMER DETAIL DRAWER */}
      {drawerId && draft && !drawerHiddenForSync && (
        <div className="crm-drawer-backdrop" onClick={() => void closeDrawer()}>
          <aside className="crm-drawer" aria-label="客户完整档案与跟进抽屉" onClick={e => e.stopPropagation()}>
            <CustomerDetailDrawer
              draft={draft}
              setDraft={setDraft}
              isNew={drawerId === 'new'}
              customer={current}
              summary={current ? summaryMap.get(current.id) : undefined}
              logs={current ? logsForCustomer(crmLogs, current, customers) : []}
              dirty={dirty}
              clientMode={clientMode}
              onClose={() => void closeDrawer()}
              onSave={saveDrawer}
              onRevert={() => {
                if (deferredFeishuSnapshotRef.current && current) {
                  const overlaid = overlayDeferredFeishuRecord(current, toDraft(current), deferredFeishuSnapshotRef.current.records) as Draft;
                  setDraft(overlaid);
                  setDrawerBase(overlaid);
                  flushDeferredFeishuIfAny();
                  return;
                }
                const snap = current ? toDraft(current) : emptyDraft();
                setDraft(snap);
                setDrawerBase(snap);
              }}
              onNewQuote={() => current && navigate(`/orders/new?customerId=${encodeURIComponent(current.id)}`)}
              onRestore={() => current && handleRestoreArchived(current)}
              onAddLog={() => { if (current) openLogComposer(current.id); }}
              onToggleDisable={current ? () => {
                const next = current.disabled ? restore(current) : disable(current);
                writeCustomers(items => items.map(x => (x.id === next.id ? next : x)));
                notify(current.disabled ? '已恢复使用' : '已停用：新订单里选不到，已有订单照常出单');
              } : undefined}
            />
          </aside>
        </div>
      )}

      {/* QUICK ADD FOLLOW-UP LOG MODAL */}
      {logOpen && (
        <Modal title="记一笔跟进日志" subtitle="记录沟通渠道、关键报价或推进动作，保存后会直接显示在该客户的跟进时间线里。" onClose={cancelLogComposer}>
          <div className="crm-log-form">
            <label className="form-field">
              <span>关联客户</span>
              <select value={logCustomerId} onChange={e => setLogCustomerId(e.target.value)}>
                <option value="">请选择客户</option>
                {customers.filter(c => !c.disabled).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <div className="crm-form-2">
              <label className="form-field">
                <span>沟通渠道</span>
                <select value={activeLogDraft.channel} onChange={e => patchLogDraft({channel: e.target.value})}>
                  <option value="Meta Messenger">Meta Messenger</option>
                  <option value="WhatsApp">WhatsApp</option>
                  <option value="Gmail / 邮件">Gmail / 邮件</option>
                  <option value="电话 / 视频看仓">电话 / 视频看仓</option>
                </select>
              </label>
              <label className="form-field">
                <span>动作类型</span>
                <select value={activeLogDraft.action} onChange={e => patchLogDraft({action: e.target.value})}>
                  <option value="日常跟进">日常跟进</option>
                  <option value="发送报价">发送报价</option>
                  <option value="核对运费/条款">核对运费/条款</option>
                  <option value="视频看仓/促单">视频看仓/促单</option>
                  <option value="沉默激活">沉默激活</option>
                </select>
              </label>
            </div>
            <label className="form-field">
              <span>跟进摘要 *</span>
              <input maxLength={1000} value={activeLogDraft.summary} onChange={e => patchLogDraft({summary: e.target.value})} placeholder="例如：已发 JA 715W FOB 报价 $0.082/W，对方本周确认数量" />
            </label>
            <label className="form-field">
              <span>详细记录与报价</span>
              <textarea maxLength={4000} className="paste-area" rows={3} value={activeLogDraft.detail} onChange={e => patchLogDraft({detail: e.target.value})} placeholder="可填具体报价单号、型号、底价策略或客户顾虑" />
            </label>
            <label className="form-field">
              <span>跟进人</span>
              <input maxLength={100} value={activeLogDraft.owner} onChange={e => patchLogDraft({owner: e.target.value})} />
            </label>
            {logError && <p className="inline-error" role="alert">{logError}</p>}
            <div className="modal-actions">
              <Btn disabled={savingLog} onClick={cancelLogComposer}>放弃并关闭</Btn>
              {logError && <Btn disabled={savingLog} onClick={hideLogComposerKeepingDraft}>保留草稿并收起</Btn>}
              <Btn primary disabled={savingLog} onClick={() => void submitFollowupLog()}>{savingLog ? '保存中…' : '保存跟进记录'}</Btn>
            </div>
          </div>
        </Modal>
      )}

      {/* DUPLICATE NAME GUARD */}
      {duplicate && draft && (
        <Modal title="已有同名客户" subtitle={`客户资料里已经有“${duplicate.name}”。同一个客户存两份容易选错。`} onClose={() => setDuplicate(null)}>
          <div className="modal-actions">
            <Btn onClick={() => { const id = duplicate.id; setDuplicate(null); if (drawerId === 'new') { setDrawerId(id); setDraft(toDraft(duplicate)); } }}>
              {drawerId === 'new' ? '打开已有的' : '返回修改'}
            </Btn>
            <Btn primary onClick={() => {
              const value = cleanDraft(draft);
              setDuplicate(null);
              if (drawerId === 'new') saveNew(value);
              else if (current) commitDrawerUpdate(current, value, '客户资料与 CRM 跟进信息已保存', drawerBase);
            }}>仍然保存</Btn>
          </div>
        </Modal>
      )}
    </div>
  );
}

function CustomerDetailDrawer({
  draft, setDraft, isNew, customer, summary, logs, dirty, clientMode,
  onClose, onSave, onRevert, onNewQuote, onRestore, onAddLog, onToggleDisable,
}: {
  draft: Draft;
  setDraft: (d: Draft) => void;
  isNew: boolean;
  customer?: Customer;
  summary?: CustomerSummary;
  logs: {id: string; time: string; channel: string; actionType: string; summary: string; detail: string; owner: string}[];
  dirty: boolean;
  clientMode: boolean;
  onClose: () => void;
  onSave: () => void;
  onRevert: () => void;
  onNewQuote: () => void;
  onRestore: () => void;
  onAddLog: () => void;
  onToggleDisable?: () => void;
}) {
  const set = (patch: Partial<Draft>) => setDraft({...draft, ...patch});
  const setCrm = (patch: Partial<CustomerCrm>) => setDraft({...draft, crm: {...(draft.crm ?? {}), ...patch}});
  const crm = draft.crm ?? {};
  const orders = summary?.orders ?? [];
  const archived = customer ? isArchivedCrm(customer) : crm.tier === 'D';

  return (
    <form className="crm-drawer-form" onKeyDown={preventImeSubmit} onSubmit={e => { e.preventDefault(); onSave(); }}>
      <header className="crm-drawer-head">
        <div className="crm-drawer-title">
          <h2>{isNew ? '新建客户' : draft.name || '未命名客户'}</h2>
          {customer && (
            <small>
              {crm.role || '客户档案'}
              {summary && summary.orderCount > 0 ? ` · ${summary.orderCount} 张订单（${summary.totalSummary}）` : ''}
            </small>
          )}
        </div>
        <button type="button" className="icon-btn" aria-label="关闭客户详情" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
      </header>

      {/* Quick Action Bar */}
      {!isNew && customer && (
        <div className="crm-drawer-quickbar">
          <Btn primary onClick={onNewQuote}>为他新建报价单 →</Btn>
          <Btn onClick={onAddLog}>+ 记跟进</Btn>
          {isSafeExternalUrl(crm.whatsappUrl) && (
            <a className="btn" href={crm.whatsappUrl} target="_blank" rel="noopener noreferrer">
              WhatsApp <ArrowSquareOut size={14} aria-hidden />
            </a>
          )}
          {isSafeExternalUrl(crm.metaUrl) && (
            <a className="btn" href={crm.metaUrl} target="_blank" rel="noopener noreferrer">
              Meta 会话 <ArrowSquareOut size={14} aria-hidden />
            </a>
          )}
          {archived && <Btn onClick={onRestore}>恢复原档位</Btn>}
        </div>
      )}

      <div className="crm-drawer-scroll">
        {/* Core CRM Pipeline Controls */}
        <section className="crm-section">
          <h3>销售推进与跟进节奏</h3>
          <div className="crm-form-2">
            <label className="form-field">
              <span>销售阶段</span>
              <select value={crm.stage ?? '① 新线索/未破冰'} onChange={e => setCrm({stage: e.target.value as CrmStage})}>
                {CRM_STAGES.map(st => <option key={st} value={st}>{st}</option>)}
              </select>
            </label>
            <label className="form-field">
              <span>客户档位</span>
              <select value={crm.tier ?? 'B'} onChange={e => setCrm({tier: e.target.value as CrmTier})}>
                {tierCodes.map(t => <option key={t} value={t}>{CRM_TIER_LABELS[t]}</option>)}
              </select>
            </label>
            <label className="form-field">
              <span>跟进人</span>
              <input value={crm.owner ?? ''} onChange={e => setCrm({owner: e.target.value})} placeholder="例如：彭鑫宇 / Paul Zhou" />
            </label>
            <label className="form-field">
              <span>下次跟进日期</span>
              <input type="date" value={(crm.nextFollowup ?? '').slice(0, 10)} onChange={e => setCrm({nextFollowup: e.target.value})} />
            </label>
          </div>
        </section>

        {/* Trade Profile & Needs */}
        <section className="crm-section">
          <h3>外贸客户画像</h3>
          <div className="crm-form-2">
            <label className="form-field">
              <span>城市 / 目的港</span>
              <input maxLength={300} value={crm.cityPort ?? ''} onChange={e => setCrm({cityPort: e.target.value})} placeholder="例如：Cebu / Manila" />
            </label>
            <label className="form-field">
              <span>客户身份</span>
              <input value={crm.role ?? ''} onChange={e => setCrm({role: e.target.value})} placeholder="EPC/安装商、经销商" />
            </label>
            <label className="form-field">
              <span>体量分级</span>
              <input value={crm.volume ?? ''} onChange={e => setCrm({volume: e.target.value})} placeholder="例如：≥450kW 整柜大单" />
            </label>
            <label className="form-field">
              <span>采购周期</span>
              <input value={crm.cycle ?? ''} onChange={e => setCrm({cycle: e.target.value})} placeholder="例如：两周内 / 一个月内" />
            </label>
            <label className="form-field crm-span-2">
              <span>意向品牌</span>
              <input value={crm.brands ?? ''} onChange={e => setCrm({brands: e.target.value})} placeholder="例如：晶澳 JA, 隆基 LONGi, 古瑞瓦特 Growatt" />
            </label>
            <label className="form-field crm-span-2">
              <span>核心需求与规格</span>
              <textarea maxLength={4000} className="paste-area" rows={2} value={crm.needs ?? ''} onChange={e => setCrm({needs: e.target.value})} />
            </label>
          </div>
        </section>

        {!clientMode && (
          <section className="crm-section internal-only">
            <h3>最新摘要与下一步建议（仅内部可见）</h3>
            <div className="crm-form-2">
              <label className="form-field crm-span-2">
                <span>建议下一步</span>
                <input maxLength={2000} value={crm.nextAction ?? ''} onChange={e => setCrm({nextAction: e.target.value})} placeholder="例如：确认功率、首批数量和目的港" />
              </label>
              <label className="form-field crm-span-2">
                <span>最新对话摘要</span>
                <textarea maxLength={4000} className="paste-area" rows={3} value={crm.latestSummary ?? ''} onChange={e => setCrm({latestSummary: e.target.value})} />
              </label>
              <label className="form-field crm-span-2">
                <span>内部备注</span>
                <textarea className="paste-area" rows={2} value={draft.note} onChange={e => set({note: e.target.value})} placeholder="底价区间、特殊付款习惯等，绝不印在单据上" />
              </label>
            </div>
          </section>
        )}

        {/* Billing & Contact Info for Formal Docs */}
        <section className="crm-section">
          <h3>单证开票与联系资料</h3>
          <div className="crm-form-2">
            <label className="form-field crm-span-2">
              <span>客户 / 公司名称 <b className="required">*</b></span>
              <input value={draft.name} onChange={e => set({name: e.target.value})} placeholder="印在报价单 / PI / 合同买方栏" />
            </label>
            <label className="form-field crm-span-2">
              <span>详细地址</span>
              <input value={draft.address} onChange={e => set({address: e.target.value})} />
            </label>
            <label className="form-field">
              <span>联系人</span>
              <input value={draft.contact} onChange={e => set({contact: e.target.value})} />
            </label>
            <label className="form-field">
              <span>电话 / WhatsApp</span>
              <input value={draft.phone} onChange={e => set({phone: e.target.value})} />
            </label>
            <label className="form-field">
              <span>税号 / 注册号</span>
              <input value={draft.registration} onChange={e => set({registration: e.target.value})} />
            </label>
            <label className="form-field">
              <span>邮箱</span>
              <input type="email" value={draft.email} onChange={e => set({email: e.target.value})} />
            </label>
            <label className="form-field">
              <span>常用单据语言</span>
              <select value={draft.language ?? ''} onChange={e => set({language: (e.target.value || undefined) as Language | undefined})}>
                <option value="">跟模板走</option>
                {languages.map(l => <option key={l} value={l}>{languageNames[l]}</option>)}
              </select>
            </label>
            <label className="form-field">
              <span>常用币种</span>
              <select value={draft.currency ?? ''} onChange={e => set({currency: e.target.value || undefined})}>
                <option value="">不指定</option>
                {Object.entries(currencyNames).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
              </select>
            </label>
          </div>
        </section>

        {/* Unified Orders + Followup Timeline */}
        {customer && (
          <section className="crm-section">
            <h3>关联单证与跟进时间线</h3>
            {orders.length > 0 && (
              <ul className="customer-orders cust-timeline">
                {orders.map(o => (
                  <li key={o.id}>
                    <Link to={`/orders/${o.id}/buyer`}>
                      <Receipt size={16} aria-hidden />
                      <span className="cust-tl-main">
                        <strong>{o.number}</strong>
                        <small>{o.date || '未设日期'} · {stageNames[o.stage]}{o.companyName ? ` · ${o.companyName}` : ''}</small>
                      </span>
                      <span className="cust-tl-amount">{o.amountText}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {logs.length > 0 && (
              <ul className="crm-tl-logs">
                {logs.map(l => (
                  <li key={l.id}>
                    <div className="crm-tl-meta">{l.time} · {l.channel} · {l.actionType} · {l.owner}</div>
                    <strong>{l.summary}</strong>
                    {!clientMode && l.detail && <p>{l.detail}</p>}
                  </li>
                ))}
              </ul>
            )}
            {!orders.length && !logs.length && (
              <p className="ov-muted-empty">暂无历史单证或跟进日志，可点上方「为他新建报价单」或「+ 记跟进」。</p>
            )}
          </section>
        )}
      </div>

      <footer className="crm-drawer-foot">
        <div>
          {onToggleDisable && <Btn quiet onClick={onToggleDisable}>{customer?.disabled ? '恢复使用' : '停用'}</Btn>}
        </div>
        <div className="row-actions">
          {dirty && !isNew && <Btn onClick={onRevert}>撤销修改</Btn>}
          <Btn primary type="submit" disabled={!dirty}>保存资料</Btn>
        </div>
      </footer>
    </form>
  );
}

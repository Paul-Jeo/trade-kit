import {useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {Link, useNavigate} from 'react-router-dom';
import {
  ArrowLeft,
  ArrowSquareOut,
  ArrowsClockwise,
  BellSimple,
  ChatCircleText,
  Check,
  Clock,
  Desktop,
  FileText,
  GearSix,
  Globe,
  Info,
  List,
  MagnifyingGlass,
  Play,
  Plus,
  Quotes,
  Robot,
  ShieldWarning,
  SlidersHorizontal,
  UserFocus,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import {
  formatBotOriginLabel,
  type BotMeResponse,
  type BotOrderPrefillProposal,
  type BotPolicy,
  type BotReviewItem,
  type BotReviewResponse,
  type BotReviewThreadGroup,
  type BotSilentFollowupHint,
  type BotSilentFollowupsResponse,
} from '../bot-types';
import {findCompany, upgradeCompanyWorkspace} from '../companies';
import {CRM_STAGE_LABELS} from '../crm-domain';
import {useSession} from '../shared/Accounts';
import {
  botDesktopClient,
  describeBotSchedulerState,
  resolveBotSurfaceMode,
} from '../shared/bot-desktop-client';
import {
  BOTS_INVALIDATE_EVENT,
  botsSummaryStore,
  createBotRun,
  dispatchBotsInvalidate,
  fetchBotMe,
  fetchBotPrefills,
  fetchBotReview,
  fetchBotRun,
  fetchBotSilentFollowups,
  generateBotOperationId,
  patchBotPolicy,
  type BotRunDetail,
} from '../shared/bots-client';
import {extractThreadCrm} from '../shared/crm-client';
import {useCrmStore} from '../shared/crm-store';
import {useStore} from '../shared/store-context';
import {Btn, Empty} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  describeBotJobStatus,
  describeBotPlatform,
  describeBotRunState,
  describeBotTrigger,
  describeUncoveredScopeItem,
  extractProfileHintEntries,
  filterReviewGroups,
  formatShanghaiDateTime,
  resolveActiveDrawerForLayout,
  resolveBotsLayoutMode,
  resolveVisibleReviewItems,
  type BotsDrawerSide,
  type BotsLayoutMode,
} from './bots-layout';
import {BotSettingsView} from './BotSettingsView';
import {formatPrefillRemainingTtl, resolveExistingPrefillOrderId} from './order-prefill-builder';

type CenterSelection =
  | {kind: 'all'}
  | {kind: 'prefills'}
  | {kind: 'thread'; groupKey: string}
  | {kind: 'run'; runId: string};

function silentDismissKey(userId: string): string {
  return `trade-kit:bots-dismissed-silent:${userId || 'anon'}`;
}

function readDismissedSilentIds(userId: string, dayKey: string): Set<string> {
  if (!dayKey || typeof localStorage === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem(silentDismissKey(userId));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as {dayKey?: unknown; ids?: unknown};
    if (parsed.dayKey !== dayKey || !Array.isArray(parsed.ids)) return new Set();
    return new Set(parsed.ids.filter((id): id is string => typeof id === 'string' && Boolean(id)));
  } catch {
    return new Set();
  }
}

function saveDismissedSilentIds(userId: string, dayKey: string, ids: ReadonlySet<string>): void {
  if (!dayKey || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(silentDismissKey(userId), JSON.stringify({dayKey, ids: [...ids]}));
  } catch {
    /* ignore storage quota failures */
  }
}

function pillClass(tone: 'ok' | 'warn' | 'danger' | 'muted'): string {
  if (tone === 'ok') return 'st-status-pill is-ok';
  if (tone === 'warn') return 'st-status-pill is-warn';
  if (tone === 'danger') return 'st-status-pill is-danger';
  return 'st-status-pill is-muted';
}

function threadChatUrl(platform: BotReviewItem['platform'], threadId: string): string {
  return `/chat?platform=${encodeURIComponent(platform)}&thread=${encodeURIComponent(threadId)}`;
}

function customerDetailUrl(customerId: string): string {
  return `/customers?customer=${encodeURIComponent(customerId)}`;
}

export function BotsPage() {
  const navigate = useNavigate();
  const {user} = useSession();
  const {data: workspaceData, syncExternalCustomer, notify} = useStore();
  const crm = useCrmStore();
  const desktopState = useSyncExternalStore(
    botDesktopClient.subscribe,
    botDesktopClient.getSnapshot,
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const leftDrawerBtnRef = useRef<HTMLButtonElement | null>(null);
  const rightDrawerBtnRef = useRef<HTMLButtonElement | null>(null);
  const gearBtnRef = useRef<HTMLButtonElement | null>(null);

  const [layoutMode, setLayoutMode] = useState<BotsLayoutMode>(() =>
    typeof window !== 'undefined' ? resolveBotsLayoutMode(window.innerWidth - 224) : 'three-pane',
  );
  const [drawer, setDrawer] = useState<BotsDrawerSide>('none');
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selection, setSelection] = useState<CenterSelection>({kind: 'all'});

  const [me, setMe] = useState<BotMeResponse | null>(null);
  const [review, setReview] = useState<BotReviewResponse | null>(null);
  const [prefills, setPrefills] = useState<BotOrderPrefillProposal[]>([]);
  const [silentFollowups, setSilentFollowups] = useState<BotSilentFollowupsResponse | null>(null);
  const [dismissedSilentIds, setDismissedSilentIds] = useState<Set<string>>(() => new Set());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');

  const [runDetail, setRunDetail] = useState<BotRunDetail | null>(null);
  const [runDetailLoading, setRunDetailLoading] = useState(false);
  const [runDetailError, setRunDetailError] = useState('');

  const [decidingIds, setDecidingIds] = useState<Record<string, 'accepted' | 'rejected'>>({});
  const [triggeringThreadId, setTriggeringThreadId] = useState<string | null>(null);
  const [triggeringBatch, setTriggeringBatch] = useState(false);
  const [serverExtractingThreadId, setServerExtractingThreadId] = useState<string | null>(null);
  const [pausingSchedule, setPausingSchedule] = useState(false);

  const surfaceMode = resolveBotSurfaceMode(desktopState);
  const desktopReady = surfaceMode === 'desktop_ready';
  const scheduler = desktopState.scheduler;
  const schedulerMeta = describeBotSchedulerState(scheduler.state, scheduler.paused);

  // Measure actual content container width W via ResizeObserver.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const syncWidth = (width: number) => {
      if (!Number.isFinite(width) || width <= 0) return;
      const nextMode = resolveBotsLayoutMode(width);
      setLayoutMode(prev => (prev === nextMode ? prev : nextMode));
      setDrawer(prev => resolveActiveDrawerForLayout(nextMode, prev));
    };
    syncWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') {
      const onResize = () => syncWidth(el.clientWidth);
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }
    const observer = new ResizeObserver(entries => {
      const entry = entries[0];
      if (entry) syncWidth(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const closeDrawer = useCallback((restoreFocus = true) => {
    setDrawer(prev => {
      if (prev === 'none') return prev;
      const side = prev;
      if (restoreFocus) {
        requestAnimationFrame(() => {
          if (side === 'left') leftDrawerBtnRef.current?.focus({preventScroll: true});
          else if (side === 'right') rightDrawerBtnRef.current?.focus({preventScroll: true});
        });
      }
      return 'none';
    });
  }, []);

  // Esc closes active drawer and restores focus to its trigger button.
  useEffect(() => {
    if (drawer === 'none') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      closeDrawer(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawer, closeDrawer]);

  const loadAll = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError('');
    try {
      const [meRes, reviewRes, prefillsRes, silentRes] = await Promise.all([
        fetchBotMe(signal),
        fetchBotReview({}, signal),
        fetchBotPrefills(signal).catch(() => null),
        fetchBotSilentFollowups(signal).catch(() => null),
      ]);
      if (signal?.aborted) return;
      setMe(meRes);
      setReview(reviewRes);
      if (prefillsRes) setPrefills(prefillsRes.proposals ?? []);
      if (silentRes) setSilentFollowups(silentRes);
      botsSummaryStore.applyFromMe(meRes);
      botsSummaryStore.setPendingReviewCount(reviewRes.pendingCount);
    } catch (err) {
      if (signal?.aborted) return;
      setLoadError(readableError(err instanceof Error ? err.message : '', '暂时无法读取助理数据，请稍后重试。'));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    setMe(null);
    setReview(null);
    setPrefills([]);
    setSilentFollowups(null);
    setDismissedSilentIds(new Set());
    setRunDetail(null);
    setSelection({kind: 'all'});
    setSettingsOpen(false);
    setActionError('');
    const controller = new AbortController();
    void loadAll(controller.signal);
    void botDesktopClient.refreshStatus();
    void botDesktopClient.getSchedulerStatus();
    return () => controller.abort();
  }, [loadAll, user.id]);

  useEffect(() => {
    if (!silentFollowups?.dayKey) {
      setDismissedSilentIds(new Set());
      return;
    }
    setDismissedSilentIds(readDismissedSilentIds(user.id, silentFollowups.dayKey));
  }, [user.id, silentFollowups?.dayKey]);

  // Refresh when CRM or another page dispatches bots invalidation.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onInvalidate = () => {
      void loadAll();
    };
    window.addEventListener(BOTS_INVALIDATE_EVENT, onInvalidate);
    return () => window.removeEventListener(BOTS_INVALIDATE_EVENT, onInvalidate);
  }, [loadAll]);

  // Load selected run detail when user clicks a recent run.
  useEffect(() => {
    if (selection.kind !== 'run') {
      setRunDetail(null);
      setRunDetailError('');
      return;
    }
    const controller = new AbortController();
    setRunDetailLoading(true);
    setRunDetailError('');
    void fetchBotRun(selection.runId, controller.signal)
      .then(detail => {
        if (!controller.signal.aborted) setRunDetail(detail);
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          setRunDetailError(readableError(err instanceof Error ? err.message : '', '未能读取该次运行详情，请重试。'));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setRunDetailLoading(false);
      });
    return () => controller.abort();
  }, [selection]);

  const groups = review?.groups ?? [];
  const items = review?.items ?? [];
  const filteredGroups = useMemo(() => filterReviewGroups(groups, searchQuery), [groups, searchQuery]);

  const selectedGroup: BotReviewThreadGroup | null = useMemo(() => {
    if (selection.kind !== 'thread') return null;
    return groups.find(g => g.groupKey === selection.groupKey) ?? null;
  }, [selection, groups]);

  // If the selected thread group no longer has items after confirmation, fall back cleanly to 'all'.
  useEffect(() => {
    if (selection.kind === 'thread' && review && !selectedGroup) {
      setSelection({kind: 'all'});
    }
  }, [selection, review, selectedGroup]);

  const visibleItems = useMemo(() => {
    if (selection.kind === 'run' || selection.kind === 'prefills') return [];
    const groupKey = selection.kind === 'thread' ? selection.groupKey : null;
    return resolveVisibleReviewItems(groups, items, groupKey);
  }, [selection, groups, items]);

  const upgradedWorkspace = useMemo(() => upgradeCompanyWorkspace(workspaceData), [workspaceData]);

  const activePrefillCount = useMemo(() => {
    return prefills.filter(p => {
      if (resolveExistingPrefillOrderId(workspaceData, p)) return false;
      const ttl = formatPrefillRemainingTtl(p.expiresAt, p.expired, nowMs);
      return !ttl.isExpired && (p.state === 'completed' || p.state === 'needs_review');
    }).length;
  }, [prefills, workspaceData, nowMs]);

  const visibleSilentHints = useMemo(() => {
    const raw = silentFollowups?.hints ?? [];
    const seenCustomers = new Set<string>();
    const list: BotSilentFollowupHint[] = [];
    for (const hint of raw) {
      if (dismissedSilentIds.has(hint.id)) continue;
      if (seenCustomers.has(hint.customerId)) continue;
      seenCustomers.add(hint.customerId);
      list.push(hint);
    }
    return list;
  }, [silentFollowups, dismissedSilentIds]);

  const [openingOrderId, setOpeningOrderId] = useState<string | null>(null);

  const handleOpenAppliedOrder = async (orderId: string) => {
    if (openingOrderId) return;
    setOpeningOrderId(orderId);
    try {
      if (!workspaceData.quotes.some(q => q.id === orderId && q.docType === 'order')) {
        await syncExternalCustomer?.();
      }
      navigate(`/orders/${encodeURIComponent(orderId)}/buyer`);
    } finally {
      setOpeningOrderId(null);
    }
  };

  const handleDismissSilentHint = (hint: BotSilentFollowupHint) => {
    const dayKey = silentFollowups?.dayKey || hint.dayKey;
    setDismissedSilentIds(prev => {
      const next = new Set(prev);
      next.add(hint.id);
      saveDismissedSilentIds(user.id, dayKey, next);
      return next;
    });
  };

  const openLeftDrawer = () => {
    setDrawer(prev => (prev === 'left' ? 'none' : 'left'));
  };

  const openRightDrawer = () => {
    setDrawer(prev => (prev === 'right' ? 'none' : 'right'));
  };

  const openSettings = () => {
    setSettingsOpen(true);
    if (layoutMode !== 'three-pane') {
      setDrawer('right');
    }
  };

  const closeSettings = () => {
    setSettingsOpen(false);
    requestAnimationFrame(() => {
      gearBtnRef.current?.focus({preventScroll: true});
    });
  };

  const handleLoadMoreReview = async () => {
    if (!review?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    setActionError('');
    try {
      const next = await fetchBotReview({cursor: review.nextCursor});
      setReview(prev => {
        if (!prev) return next;
        const seenItems = new Set(prev.items.map(i => i.id));
        const mergedItems = [...prev.items, ...next.items.filter(i => !seenItems.has(i.id))];
        const groupMap = new Map(prev.groups.map(g => [g.groupKey, {...g, items: [...g.items]}]));
        for (const incoming of next.groups) {
          const existing = groupMap.get(incoming.groupKey);
          if (!existing) {
            groupMap.set(incoming.groupKey, incoming);
          } else {
            const seenInGroup = new Set(existing.items.map(i => i.id));
            existing.items.push(...incoming.items.filter(i => !seenInGroup.has(i.id)));
            existing.pendingCount = existing.items.length;
          }
        }
        return {
          items: mergedItems,
          groups: [...groupMap.values()],
          pendingCount: next.pendingCount,
          nextCursor: next.nextCursor,
        };
      });
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '加载更多建议失败，请重试。'));
    } finally {
      setLoadingMore(false);
    }
  };

  const handleDecideTag = async (item: BotReviewItem, status: 'accepted' | 'rejected') => {
    const suggestion = item.tagSuggestion;
    if (!suggestion || decidingIds[suggestion.id]) return;
    setActionError('');
    setDecidingIds(prev => ({...prev, [suggestion.id]: status}));
    try {
      const profileVersion = crm.snapshot?.versions.profiles[item.customerId];
      const expectedVersions = profileVersion !== undefined ? {profiles: {[item.customerId]: profileVersion}} : {};
      await crm.execute(
        {
          opId: generateBotOperationId('tag'),
          expectedVersions,
          commands: [
            {
              kind: 'decide_suggestion',
              id: suggestion.id,
              evidenceVersion: suggestion.evidenceVersion,
              status,
            },
          ],
        },
        item.customerId,
      );
      dispatchBotsInvalidate('bots-tag-decide');
      notify({
        text: status === 'accepted'
          ? `已确认标签「${suggestion.payload.tagLabel}」`
          : `已忽略标签「${suggestion.payload.tagLabel}」`,
        kind: 'success',
      });
      await loadAll();
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '未能保存该标签决定，请重试。'));
    } finally {
      setDecidingIds(prev => {
        const next = {...prev};
        delete next[suggestion.id];
        return next;
      });
    }
  };

  const canTriggerDesktopRun = Boolean(
    desktopReady &&
    me &&
    !me.killSwitch.disabled &&
    me.policy.approvedAccounts.length > 0,
  );

  const handleTriggerManualRun = async (threadId?: string) => {
    if (!me) return;
    if (me.killSwitch.disabled) {
      setActionError(me.killSwitch.reason || '管理员已暂时停用智能体运行。');
      return;
    }
    if (me.policy.approvedAccounts.length === 0) {
      setActionError('请先在右侧「助理设置」中勾选至少一个本人聊天账号并确认授权。');
      openSettings();
      return;
    }
    if (!desktopReady) {
      setActionError('当前在浏览器打开，本机整理需在电脑桌面端运行；你可在具体客户单聊中点击「使用服务端快速整理」。');
      return;
    }
    setActionError('');
    if (threadId) setTriggeringThreadId(threadId);
    else setTriggeringBatch(true);
    try {
      const operationId = generateBotOperationId('run');
      if (desktopState.schedulerSupported) {
        const res = await botDesktopClient.triggerOwnRun({
          operationId,
          kind: 'crm_daily',
          ...(threadId ? {threadId} : {}),
        });
        if (!res.ok) {
          setActionError(res.error || '未能启动本机整理，请稍后重试。');
          return;
        }
        notify({text: res.deduplicated ? '当前已有整理任务在进行中' : '已启动本机整理任务', kind: 'success'});
      } else {
        const res = await createBotRun({
          operationId,
          kind: 'crm_daily',
          ...(threadId ? {threadId} : {}),
        });
        notify({text: res.deduplicated ? '当前已有整理任务在队列中' : '已创建整理任务，等待电脑桌面端领取', kind: 'success'});
      }
      dispatchBotsInvalidate('bots-trigger');
      await loadAll();
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '未能启动整理任务，请稍后重试。'));
    } finally {
      setTriggeringThreadId(null);
      setTriggeringBatch(false);
    }
  };

  const handleServerQuickExtract = async (group: BotReviewThreadGroup) => {
    if (serverExtractingThreadId) return;
    setActionError('');
    setServerExtractingThreadId(group.threadId);
    try {
      const result = await extractThreadCrm(group.threadId);
      dispatchBotsInvalidate('bots-server-extract');
      notify({
        text: result.upToDate
          ? '该单聊暂无新消息变化，无需重复整理'
          : `服务端快速整理已完成，生成 ${result.suggestions.length} 条待核对建议`,
        kind: 'success',
      });
      await loadAll();
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '服务端快速整理未能完成，请稍后重试。'));
    } finally {
      setServerExtractingThreadId(null);
    }
  };

  const handleQuickPauseSchedule = async () => {
    if (!me || !me.policy.enabled || pausingSchedule) return;
    setPausingSchedule(true);
    setActionError('');
    try {
      const updated = await patchBotPolicy({
        kind: 'crm_daily',
        expectedVersion: me.policy.version,
        enabled: false,
      });
      setMe(prev => (prev ? {...prev, policy: updated} : prev));
      notify({text: '已暂停每日定时整理', kind: 'success'});
      await loadAll();
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '未能暂停定时整理，请重试。'));
    } finally {
      setPausingSchedule(false);
    }
  };

  const handlePolicySaved = (policy: BotPolicy) => {
    setMe(prev => (prev ? {...prev, policy} : prev));
    void loadAll();
  };

  const latestRun = me?.recentRuns[0] ?? null;
  const latestRunMeta = latestRun ? describeBotRunState(latestRun.state) : null;
  const activeRunMeta = me?.activeRun ? describeBotRunState(me.activeRun.state) : null;
  const pendingTotal = review?.pendingCount ?? me?.pendingReviewCount ?? 0;

  const renderLeftPane = () => (
    <aside className="bots-left-pane" aria-label="智能体与待核对会话">
      <header className="bots-pane-head">
        <h1 className="bots-pane-title">Bots</h1>
        <div className="bots-pane-head-actions">
          <button
            type="button"
            className={`icon-btn bots-head-icon-btn${searchOpen ? ' is-active' : ''}`}
            aria-label="筛选单聊"
            title="筛选单聊"
            aria-pressed={searchOpen}
            onClick={() => {
              setSearchOpen(prev => !prev);
              if (searchOpen) setSearchQuery('');
            }}
          >
            <MagnifyingGlass size={15} aria-hidden="true"/>
          </button>
          <button
            type="button"
            className="icon-btn bots-head-icon-btn"
            aria-label="立即整理"
            title={canTriggerDesktopRun ? '立即整理已授权单聊' : '打开助理设置或查看整理状态'}
            disabled={triggeringBatch}
            onClick={() => {
              if (canTriggerDesktopRun) {
                void handleTriggerManualRun();
              } else {
                openSettings();
              }
            }}
          >
            <Plus size={15} aria-hidden="true"/>
          </button>
          {layoutMode === 'single-column' && drawer === 'left' && (
            <button
              type="button"
              className="icon-btn bots-head-icon-btn"
              aria-label="关闭列表"
              onClick={() => closeDrawer(true)}
            >
              <X size={15} aria-hidden="true"/>
            </button>
          )}
        </div>
      </header>

      {searchOpen && (
        <div className="bots-left-search">
          <input
            type="search"
            value={searchQuery}
            placeholder="按客户、联系人或标签筛选…"
            aria-label="筛选待核对单聊"
            onChange={e => setSearchQuery(e.target.value)}
          />
        </div>
      )}

      <div className="bots-left-scroll">
        <div className="bots-tree-section">
          <button
            type="button"
            className={`bots-assistant-row${selection.kind === 'all' ? ' is-active' : ''}`}
            aria-current={selection.kind === 'all' ? 'page' : undefined}
            onClick={() => {
              setSelection({kind: 'all'});
              if (layoutMode === 'single-column') closeDrawer(false);
            }}
          >
            <span className="bots-assistant-icon" aria-hidden="true">
              <Robot size={16} weight="regular"/>
            </span>
            <span className="bots-assistant-copy">
              <strong className="bots-assistant-name">CRM 每日整理助理</strong>
              <span className="bots-assistant-sub">
                {me?.killSwitch.disabled
                  ? '已急停'
                  : me?.policy.enabled
                    ? `每日 ${me.policy.localTime}`
                    : '手动触发'}
              </span>
            </span>
            {pendingTotal > 0 && (
              <span className="sb-badge bot-tabular">{pendingTotal > 99 ? '99+' : pendingTotal}</span>
            )}
          </button>

          <button
            type="button"
            className={`bots-assistant-row${selection.kind === 'prefills' ? ' is-active' : ''}`}
            aria-current={selection.kind === 'prefills' ? 'page' : undefined}
            onClick={() => {
              setSelection({kind: 'prefills'});
              if (layoutMode === 'single-column') closeDrawer(false);
            }}
          >
            <span className="bots-assistant-icon" aria-hidden="true">
              <FileText size={16} weight="regular"/>
            </span>
            <span className="bots-assistant-copy">
              <strong className="bots-assistant-name">报价 / PI 预填助理</strong>
              <span className="bots-assistant-sub">单聊提取 · 核对建单</span>
            </span>
            {activePrefillCount > 0 && (
              <span className="sb-badge bot-tabular">
                {activePrefillCount > 99 ? '99+' : activePrefillCount}
              </span>
            )}
          </button>
        </div>

        <div className="bots-tree-section">
          <div className="bots-tree-heading">
            <span>待核对单聊</span>
            <span className="bot-tabular">{filteredGroups.length}</span>
          </div>
          {filteredGroups.length === 0 ? (
            <p className="bots-tree-empty">
              {searchQuery.trim() ? '未找到匹配的待核对单聊' : '当前没有待核对客户单聊'}
            </p>
          ) : (
            <ul className="bots-thread-list">
              {filteredGroups.map(group => {
                const active = selection.kind === 'thread' && selection.groupKey === group.groupKey;
                return (
                  <li key={group.groupKey}>
                    <button
                      type="button"
                      className={`bots-thread-row${active ? ' is-active' : ''}`}
                      onClick={() => {
                        setSelection({kind: 'thread', groupKey: group.groupKey});
                        if (layoutMode === 'single-column') closeDrawer(false);
                      }}
                    >
                      <span className="bots-thread-main">
                        <strong className="bots-thread-customer">{group.customerName || '未关联客户'}</strong>
                        <span className="bots-thread-meta">
                          {describeBotPlatform(group.platform)} · {group.peerName || '客户单聊'}
                        </span>
                      </span>
                      <span className="bots-thread-count bot-tabular">{group.pendingCount}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="bots-tree-section">
          <div className="bots-tree-heading">
            <span>最近运行记录</span>
            <span className="bot-tabular">{me?.recentRuns.length ?? 0}</span>
          </div>
          {!me || me.recentRuns.length === 0 ? (
            <p className="bots-tree-empty">还没有运行记录</p>
          ) : (
            <ul className="bots-run-list">
              {me.recentRuns.slice(0, 12).map(run => {
                const active = selection.kind === 'run' && selection.runId === run.id;
                const stateMeta = describeBotRunState(run.state);
                return (
                  <li key={run.id}>
                    <button
                      type="button"
                      className={`bots-run-row${active ? ' is-active' : ''}`}
                      onClick={() => {
                        setSelection({kind: 'run', runId: run.id});
                        if (layoutMode === 'single-column') closeDrawer(false);
                      }}
                    >
                      <span className="bots-run-row-top">
                        <strong>{run.kind === 'order_prefill' ? '单证预填' : describeBotTrigger(run.trigger)}</strong>
                        <span className={pillClass(stateMeta.tone)}>{stateMeta.label}</span>
                      </span>
                      <span className="bots-run-row-meta bot-tabular">
                        {formatShanghaiDateTime(run.scheduledAt)} · 完成 {run.completedCount}
                        {run.failedCount > 0 ? ` · 失败 ${run.failedCount}` : ''}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </aside>
  );

  const renderReviewItemCard = (item: BotReviewItem) => {
    const originLabel = item.sourceLabel || formatBotOriginLabel(item.sourceOrigin);
    const isLocalOrigin = item.sourceOrigin === 'desktop_manual' || item.sourceOrigin === 'desktop_scheduled';
    const profileEntries = item.kind === 'profile_hints' ? extractProfileHintEntries(item.profileHints) : [];
    const uncoveredList = item.uncoveredScope.map(describeUncoveredScopeItem).filter(Boolean);
    const tagSuggestion = item.tagSuggestion;
    const deciding = tagSuggestion ? decidingIds[tagSuggestion.id] : undefined;

    return (
      <article key={item.id} className="bots-review-card">
        <header className="bots-review-card-head">
          <div className="bots-review-identity">
            <strong className="bots-review-customer">{item.customerName || '未关联客户'}</strong>
            <span className="bot-meta-chip">{describeBotPlatform(item.platform)}</span>
            {item.peerName && <span className="bots-review-peer">{item.peerName}</span>}
          </div>
          <div className="bots-review-origin-wrap">
            <span className={`st-status-pill ${isLocalOrigin ? 'is-ok' : 'is-muted'}`}>
              {originLabel}
            </span>
            <span className="bots-review-time bot-tabular">{formatShanghaiDateTime(item.createdAt)}</span>
          </div>
        </header>

        {item.kind === 'tag_suggestion' && tagSuggestion && (
          <div className="bots-review-body">
            <div className="bots-review-finding">
              <span className="bots-finding-label">建议标签</span>
              <span className="bots-tag-pill">{tagSuggestion.payload.tagLabel}</span>
            </div>
            {tagSuggestion.payload.reason && (
              <p className="bots-plain-text">{tagSuggestion.payload.reason}</p>
            )}
            {tagSuggestion.payload.quote && (
              <blockquote className="bots-quote-block">
                <Quotes size={14} className="bots-quote-icon" aria-hidden="true"/>
                <div className="bots-quote-copy">
                  <p className="bots-plain-text">{tagSuggestion.payload.quote}</p>
                  {tagSuggestion.payload.location && (
                    <span className="bots-quote-loc">{tagSuggestion.payload.location}</span>
                  )}
                </div>
              </blockquote>
            )}
          </div>
        )}

        {item.kind === 'profile_hints' && (
          <div className="bots-review-body">
            <div className="bots-review-finding">
              <span className="bots-finding-label">客户画像建议</span>
            </div>
            {profileEntries.length > 0 ? (
              <dl className="bots-hint-list">
                {profileEntries.map(entry => (
                  <div key={entry.key} className="bots-hint-row">
                    <dt>{entry.label}</dt>
                    <dd className="bots-plain-text">{entry.value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="bots-plain-text">检测到可补充的客户档案信息，请前往客户资料核对。</p>
            )}
          </div>
        )}

        {item.kind === 'stage_hint' && item.stageHint && (
          <div className="bots-review-body">
            <div className="bots-review-finding">
              <span className="bots-finding-label">商机阶段建议</span>
              <span className="bots-tag-pill">
                {item.stageHint} · {CRM_STAGE_LABELS[item.stageHint]}
              </span>
            </div>
            <p className="bots-plain-text">
              请结合最近沟通记录在客户档案中核对并手动调整商机阶段。
            </p>
          </div>
        )}

        {item.kind === 'followup_draft' && item.followupDraft && (
          <div className="bots-review-body">
            <div className="bots-review-finding">
              <span className="bots-finding-label">跟进记录草稿</span>
            </div>
            <p className="bots-draft-summary bots-plain-text">{item.followupDraft.summary}</p>
            {item.followupDraft.detail && (
              <p className="bots-plain-text">{item.followupDraft.detail}</p>
            )}
            {item.followupDraft.evidenceExcerpts.length > 0 && (
              <div className="bots-excerpt-stack">
                {item.followupDraft.evidenceExcerpts.map((ex, idx) => (
                  <blockquote key={`${item.id}-ex-${idx}`} className="bots-quote-block">
                    <Quotes size={14} className="bots-quote-icon" aria-hidden="true"/>
                    <div className="bots-quote-copy">
                      <p className="bots-plain-text">{ex.quote}</p>
                      {ex.location && <span className="bots-quote-loc">{ex.location}</span>}
                    </div>
                  </blockquote>
                ))}
              </div>
            )}
          </div>
        )}

        {uncoveredList.length > 0 && (
          <div className="bots-uncovered-box" role="note">
            <Info size={14} aria-hidden="true"/>
            <div className="bots-uncovered-copy">
              {uncoveredList.map(note => (
                <span key={note}>{note}</span>
              ))}
            </div>
          </div>
        )}

        <footer className="bots-review-actions">
          {item.kind === 'tag_suggestion' && tagSuggestion ? (
            <>
              <Btn
                primary
                disabled={Boolean(deciding)}
                onClick={() => void handleDecideTag(item, 'accepted')}
              >
                <Check size={14} aria-hidden="true"/>
                <span>{deciding === 'accepted' ? '正在确认…' : '确认标签'}</span>
              </Btn>
              <Btn
                quiet
                disabled={Boolean(deciding)}
                onClick={() => void handleDecideTag(item, 'rejected')}
              >
                {deciding === 'rejected' ? '正在处理…' : '暂不采用'}
              </Btn>
              <Link className="btn quiet" to={threadChatUrl(item.platform, item.threadId)}>
                <ChatCircleText size={14} aria-hidden="true"/>
                <span>打开原单聊</span>
              </Link>
            </>
          ) : (
            <>
              <Link className="btn primary" to={customerDetailUrl(item.customerId)}>
                <UserFocus size={14} aria-hidden="true"/>
                <span>核对资料</span>
              </Link>
              <Link className="btn" to={threadChatUrl(item.platform, item.threadId)}>
                <ChatCircleText size={14} aria-hidden="true"/>
                <span>打开原单聊</span>
              </Link>
            </>
          )}
        </footer>
      </article>
    );
  };

  const renderRightPane = () => {
    if (settingsOpen && me) {
      return (
        <aside className="bots-right-pane" aria-label="助理设置">
          <BotSettingsView
            me={me}
            desktopState={desktopState}
            onBack={closeSettings}
            onPolicySaved={handlePolicySaved}
            onReloadMe={() => loadAll()}
          />
        </aside>
      );
    }

    return (
      <aside className="bots-right-pane" aria-label="待核对与运行设置">
        <header className="bots-pane-head">
          <div className="bots-right-bot-id">
            <span className="bots-assistant-icon" aria-hidden="true">
              <Robot size={16}/>
            </span>
            <div className="bots-right-bot-titles">
              <strong>CRM 每日整理助理</strong>
              <span>{me?.policy.enabled ? `每日 ${me.policy.localTime}（上海）` : '仅手动触发'}</span>
            </div>
          </div>
          <div className="bots-pane-head-actions">
            <button
              ref={gearBtnRef}
              type="button"
              className="icon-btn bots-head-icon-btn"
              aria-label="助理设置"
              title="助理设置"
              disabled={!me}
              onClick={openSettings}
            >
              <GearSix size={16} aria-hidden="true"/>
            </button>
            {layoutMode !== 'three-pane' && drawer === 'right' && (
              <button
                type="button"
                className="icon-btn bots-head-icon-btn"
                aria-label="关闭侧栏"
                onClick={() => closeDrawer(true)}
              >
                <X size={15} aria-hidden="true"/>
              </button>
            )}
          </div>
        </header>

        <div className="bots-right-scroll">
          <section className="bots-right-block" aria-label="待核对概览">
            <h3 className="bots-pane-section-label">待核对概览</h3>
            <div className="bot-inset-group">
              <div className="bot-inset-row is-compact">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">待核对事项</strong>
                  <span className="bot-row-desc">涉及 {groups.length} 个客户单聊</span>
                </div>
                <span className="bot-metric bot-tabular">{pendingTotal} 条</span>
              </div>
              <div className="bot-inset-row is-compact">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">已授权账号</strong>
                  <span className="bot-row-desc">仅读取本人有效单聊</span>
                </div>
                <span className="bot-metric bot-tabular">
                  {me ? `${me.policy.approvedAccounts.length} 个` : '—'}
                </span>
              </div>
              <div className="bot-inset-row is-compact">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">今日额度</strong>
                  <span className="bot-row-desc">个人自动 / 工作区总额</span>
                </div>
                <span className="bot-metric bot-tabular">
                  {me
                    ? `${me.quota.personalAutoUsed}/${me.quota.personalAutoLimit} · ${me.quota.workspaceUsed}/${me.quota.workspaceLimit}`
                    : '—'}
                </span>
              </div>
            </div>
          </section>

          <section className="bots-right-block" aria-label="定时运行状态">
            <h3 className="bots-pane-section-label">定时运行状态</h3>
            <div className="bot-inset-group">
              <div className="bot-inset-row is-compact">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">上海时间每日一次</strong>
                  <span className="bot-row-desc">
                    {me?.policy.enabled
                      ? `计划 ${me.policy.localTime}，同日关机错过补跑一次`
                      : '当前未开启定时，点击右上角齿轮配置'}
                  </span>
                </div>
                <div className="bot-row-control">
                  {me?.policy.enabled ? (
                    <Btn quiet disabled={pausingSchedule} onClick={() => void handleQuickPauseSchedule()}>
                      {pausingSchedule ? '暂停中…' : '暂停'}
                    </Btn>
                  ) : (
                    <span className="st-status-pill is-muted">已关闭</span>
                  )}
                </div>
              </div>

              <div className="bot-inset-row is-compact">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">下次计划时间</strong>
                  <span className="bot-row-desc">
                    {me?.policy.enabled ? formatShanghaiDateTime(me.policy.nextDueAt) : '未开启定时'}
                  </span>
                </div>
                <Clock size={15} className="bot-row-chevron" aria-hidden="true"/>
              </div>

              <div className="bot-inset-row is-compact">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">上次运行结果</strong>
                  <span className="bot-row-desc bot-tabular">
                    {latestRun
                      ? `${formatShanghaiDateTime(latestRun.scheduledAt)} · 完成 ${latestRun.completedCount} · 无变化 ${latestRun.skippedCount}`
                      : '暂无历史记录'}
                  </span>
                </div>
                {latestRunMeta && (
                  <span className={pillClass(latestRunMeta.tone)}>{latestRunMeta.label}</span>
                )}
              </div>

              <div className="bot-inset-row is-compact">
                <div className="bot-row-copy">
                  <strong className="bot-row-title">当前运行环境</strong>
                  <span className="bot-row-desc">
                    {desktopReady
                      ? `电脑桌面端 · ${schedulerMeta.label}`
                      : '浏览器打开（本机整理需电脑桌面端）'}
                  </span>
                </div>
                {desktopReady ? (
                  <Desktop size={15} className="bot-icon-ok" aria-hidden="true"/>
                ) : (
                  <Globe size={15} className="bot-row-chevron" aria-hidden="true"/>
                )}
              </div>
            </div>

            <div className="bots-right-cta">
              <Btn
                primary
                className="bots-full-btn"
                disabled={!canTriggerDesktopRun || triggeringBatch}
                onClick={() => void handleTriggerManualRun()}
              >
                <Play size={14} aria-hidden="true"/>
                <span>{triggeringBatch ? '正在启动整理…' : '立即整理'}</span>
              </Btn>
              {!desktopReady && (
                <p className="bots-settings-hint">
                  当前为浏览器模式，无法调用本机桌面整理；你可以在具体客户单聊中点击「使用服务端快速整理」。
                </p>
              )}
              {desktopReady && me && me.policy.approvedAccounts.length === 0 && (
                <p className="bots-settings-hint">
                  请先点击右上角设置按钮勾选要整理的本人聊天账号。
                </p>
              )}
            </div>
          </section>

          <section className="bots-right-block" aria-label="沉默跟进提示">
            <h3 className="bots-pane-section-label">
              沉默跟进提示
              {visibleSilentHints.length > 0 ? ` · ${visibleSilentHints.length}` : ''}
            </h3>
            {visibleSilentHints.length === 0 ? (
              <div className="bot-inset-group">
                <div className="bot-inset-row is-compact">
                  <div className="bot-row-copy">
                    <span className="bot-row-desc">今日暂无需要跟进的沉默客户提示</span>
                  </div>
                  <BellSimple size={15} weight="regular" className="bot-row-chevron" aria-hidden="true"/>
                </div>
              </div>
            ) : (
              <div className="bots-silent-list">
                {visibleSilentHints.map(hint => (
                  <article key={hint.id} className="bots-silent-card">
                    <div className="bots-silent-head">
                      <strong className="bots-plain-text">{hint.customerName}</strong>
                      {hint.tier && <span className="bot-meta-chip">{hint.tier} 级</span>}
                    </div>
                    <p className="bots-silent-reason bots-plain-text">{hint.reason}</p>
                    {hint.nextAction && (
                      <p className="bots-silent-meta bots-plain-text">建议动作：{hint.nextAction}</p>
                    )}
                    <div className="bots-silent-actions">
                      <Link className="btn quiet" to={customerDetailUrl(hint.customerId)}>
                        <UserFocus size={13} weight="regular" aria-hidden="true"/>
                        <span>打开客户</span>
                      </Link>
                      {hint.threadId && hint.platform && (
                        <Link className="btn quiet" to={threadChatUrl(hint.platform, hint.threadId)}>
                          <ChatCircleText size={13} weight="regular" aria-hidden="true"/>
                          <span>打开原单聊</span>
                        </Link>
                      )}
                      <button
                        type="button"
                        className="btn quiet"
                        onClick={() => handleDismissSilentHint(hint)}
                      >
                        今日不再提示
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          <div className="bots-right-links">
            <Link className="bots-text-link" to="/settings?section=ai-orchestration">
              查看编排与已绑定电脑
            </Link>
            <Link className="bots-text-link" to="/settings?section=ai-mcp">
              查看只读安全边界
            </Link>
          </div>
        </div>
      </aside>
    );
  };

  const centerTitle = selection.kind === 'run'
    ? '运行记录详情'
    : selection.kind === 'prefills'
      ? '报价 / PI 预填助理'
      : selectedGroup
        ? selectedGroup.customerName || '客户单聊'
        : 'CRM 每日整理助理';

  const centerSubtitle = selection.kind === 'run'
    ? '查看该次整理的执行结果与处理明细'
    : selection.kind === 'prefills'
      ? '短期提案保留 24 小时，默认全行仅报价，经独立核对页人工确认后才新建草稿订单'
      : selectedGroup
        ? `${describeBotPlatform(selectedGroup.platform)} · ${selectedGroup.peerName || '客户单聊'} · ${selectedGroup.pendingCount} 条待核对`
        : '所有由助理整理的客户建议均附原文出处，须人工核对后写入档案';

  return (
    <div
      ref={containerRef}
      className="bots-workbench"
      data-layout={layoutMode}
      data-drawer={drawer}
    >
      {layoutMode !== 'single-column' && renderLeftPane()}

      <section className="bots-center-pane" aria-label="整理结果与人工核对流">
        <header className="bots-center-head">
          <div className="bots-center-head-left">
            {layoutMode === 'single-column' && (
              <button
                ref={leftDrawerBtnRef}
                type="button"
                className={`icon-btn bots-head-icon-btn${drawer === 'left' ? ' is-active' : ''}`}
                aria-label="打开助理与会话列表"
                aria-expanded={drawer === 'left'}
                onClick={openLeftDrawer}
              >
                <List size={16} aria-hidden="true"/>
              </button>
            )}
            <div className="bots-center-titles">
              <h2>{centerTitle}</h2>
              <p>{centerSubtitle}</p>
            </div>
          </div>

          <div className="bots-center-head-actions">
            <Btn quiet disabled={loading} onClick={() => void loadAll()}>
              <ArrowsClockwise size={14} aria-hidden="true"/>
              <span>{loading ? '刷新中…' : '刷新'}</span>
            </Btn>
            {layoutMode !== 'three-pane' && (
              <button
                ref={rightDrawerBtnRef}
                type="button"
                className={`btn bots-drawer-toggle${drawer === 'right' ? ' is-active' : ''}`}
                aria-expanded={drawer === 'right'}
                onClick={openRightDrawer}
              >
                <SlidersHorizontal size={14} aria-hidden="true"/>
                <span>状态与设置</span>
              </button>
            )}
          </div>
        </header>

        <div className="bots-center-scroll">
          {me?.killSwitch.disabled && (
            <div className="bot-alert" role="alert">
              <ShieldWarning size={16} className="bot-icon-danger" aria-hidden="true"/>
              <span>
                工作区已开启急停保护，当前暂停所有智能体整理任务。
                {me.killSwitch.reason ? ` 原因：${me.killSwitch.reason}` : ''}
              </span>
            </div>
          )}

          {me?.missedSlotNotice && (
            <div className="bots-banner is-warn" role="status">
              <div className="bots-banner-copy">
                <Clock size={15} className="bot-icon-warn" aria-hidden="true"/>
                <span className="bots-plain-text">{me.missedSlotNotice.message}</span>
              </div>
              {canTriggerDesktopRun && (
                <Btn disabled={triggeringBatch} onClick={() => void handleTriggerManualRun()}>
                  <Play size={13} aria-hidden="true"/>
                  <span>立即整理</span>
                </Btn>
              )}
            </div>
          )}

          {surfaceMode === 'web_degraded' && (
            <div className="bots-banner is-muted" role="status">
              <div className="bots-banner-copy">
                <Globe size={15} aria-hidden="true"/>
                <span>
                  当前在浏览器打开，本机定时与后台整理需电脑桌面端在线。你仍可查看原文证据、确认或忽略建议、暂停定时或撤销设备。
                </span>
              </div>
            </div>
          )}

          {surfaceMode === 'desktop_error' && (
            <div className="bot-alert" role="alert">
              <WarningCircle size={15} className="bot-icon-danger" aria-hidden="true"/>
              <span>
                {desktopState.error || '暂时无法读取本机智能体状态，请确认已正常登录且设备未锁屏后重试。'}
              </span>
              <Btn
                disabled={desktopState.busyAction !== 'none'}
                onClick={() => void botDesktopClient.refreshStatus()}
              >
                {desktopState.busyAction === 'refresh' ? '正在重试…' : '重试'}
              </Btn>
            </div>
          )}

          {me?.activeRun && activeRunMeta && (
            <div className="bots-banner is-info" role="status">
              <div className="bots-banner-copy">
                <ArrowsClockwise size={15} aria-hidden="true"/>
                <span className="bot-tabular">
                  {describeBotTrigger(me.activeRun.trigger)}：{activeRunMeta.label} · 已完成 {me.activeRun.completedCount} 条 · 剩余 {me.activeRun.remainingCount} 条
                </span>
              </div>
            </div>
          )}

          {loadError && (
            <div className="bot-alert" role="alert">
              <WarningCircle size={16} className="bot-icon-danger" aria-hidden="true"/>
              <span>{loadError}</span>
              <Btn onClick={() => void loadAll()}>重试</Btn>
            </div>
          )}

          {actionError && (
            <div className="bot-alert" role="alert">
              <WarningCircle size={16} className="bot-icon-danger" aria-hidden="true"/>
              <span>{actionError}</span>
              <Btn quiet onClick={() => setActionError('')}>知道了</Btn>
            </div>
          )}

          {selection.kind === 'prefills' ? (
            loading && prefills.length === 0 ? (
              <div className="bots-loading-box" role="status">正在读取单证预填提案…</div>
            ) : prefills.length === 0 ? (
              <div className="bots-empty-wrap">
                <Empty title="当前没有单证预填提案">
                  <p>
                    在聊天页打开已关联客户的单聊，点击右侧客户栏底部的「生成单证预填」，即可在电脑桌面端提取商品与条款草稿。
                  </p>
                  <div className="row-actions">
                    <Link className="btn primary" to="/chat">
                      <ChatCircleText size={14} weight="regular" aria-hidden="true"/>
                      <span>前往聊天发起预填</span>
                    </Link>
                  </div>
                </Empty>
              </div>
            ) : (
              <div className="bots-review-stream">
                {prefills.map(proposal => {
                  const existingId = resolveExistingPrefillOrderId(workspaceData, proposal);
                  const ttl = formatPrefillRemainingTtl(proposal.expiresAt, proposal.expired, nowMs);
                  const stateMeta = describeBotRunState(proposal.state);
                  const companyName =
                    findCompany(upgradedWorkspace, proposal.companyId)?.name || proposal.companyId;
                  const itemCount = proposal.payload ? proposal.payload.items.length : null;
                  const readyToReview =
                    !existingId &&
                    !ttl.isExpired &&
                    (proposal.state === 'completed' || proposal.state === 'needs_review');

                  return (
                    <article key={proposal.runId} className="bots-review-card">
                      <header className="bots-review-card-head">
                        <div className="bots-review-identity">
                          <strong className="bots-review-customer">
                            {proposal.customerName || '未关联客户'}
                          </strong>
                          <span className="bot-meta-chip">{companyName}</span>
                          <span className="bot-meta-chip">{describeBotPlatform(proposal.platform)}</span>
                          {proposal.peerName && (
                            <span className="bots-review-peer">{proposal.peerName}</span>
                          )}
                        </div>
                        <div className="bots-review-origin-wrap">
                          <span className="st-status-pill is-ok">
                            {proposal.sourceLabel || '本机提交，待核对'}
                          </span>
                          {existingId ? (
                            <span className="st-status-pill is-ok">已生成订单</span>
                          ) : ttl.isExpired ? (
                            <span className="st-status-pill is-danger">已过期</span>
                          ) : (
                            <span className={pillClass(stateMeta.tone)}>{stateMeta.label}</span>
                          )}
                        </div>
                      </header>

                      <div className="bots-review-body">
                        <div className="bots-prefill-meta-row bot-tabular">
                          {itemCount !== null ? (
                            <span>提取品项：{itemCount} 行（默认全行仅报价）</span>
                          ) : readyToReview ? (
                            <span>待打开核对页确认品项与原文（默认全行仅报价）</span>
                          ) : null}
                          <span>
                            {existingId
                              ? `已生成于 ${formatShanghaiDateTime(proposal.appliedAt || proposal.updatedAt)}`
                              : ttl.label}
                          </span>
                          {proposal.payload?.currency && (
                            <span>币种：{proposal.payload.currency}</span>
                          )}
                        </div>
                        {proposal.payload?.currencyConflict && (
                          <p className="bot-row-warn bots-plain-text">
                            币种冲突：{proposal.payload.currencyConflict}
                          </p>
                        )}
                        {!proposal.payload && proposal.terminalReason && (
                          <p className="bots-plain-text">{proposal.terminalReason}</p>
                        )}
                      </div>

                      <footer className="bots-review-actions">
                        {existingId ? (
                          <>
                            <Btn
                              primary
                              disabled={openingOrderId === existingId}
                              onClick={() => void handleOpenAppliedOrder(existingId)}
                            >
                              <ArrowSquareOut size={14} weight="regular" aria-hidden="true"/>
                              <span>{openingOrderId === existingId ? '正在打开…' : '查看已建订单'}</span>
                            </Btn>
                            <Link
                              className="btn quiet"
                              to={`/bots/prefill/${encodeURIComponent(proposal.runId)}`}
                            >
                              <FileText size={14} weight="regular" aria-hidden="true"/>
                              <span>查看核对记录</span>
                            </Link>
                          </>
                        ) : (
                          <Link
                            className={`btn${readyToReview ? ' primary' : ''}`}
                            to={`/bots/prefill/${encodeURIComponent(proposal.runId)}`}
                          >
                            <FileText size={14} weight="regular" aria-hidden="true"/>
                            <span>{readyToReview ? '打开核对页' : '查看详情'}</span>
                          </Link>
                        )}
                        {proposal.threadId && (
                          <Link
                            className="btn quiet"
                            to={threadChatUrl(proposal.platform, proposal.threadId)}
                          >
                            <ChatCircleText size={14} weight="regular" aria-hidden="true"/>
                            <span>打开原单聊</span>
                          </Link>
                        )}
                      </footer>
                    </article>
                  );
                })}
              </div>
            )
          ) : selection.kind === 'run' ? (
            <div className="bots-run-detail">
              <div className="bots-run-detail-bar">
                <button
                  type="button"
                  className="bot-back-btn"
                  onClick={() => setSelection({kind: 'all'})}
                >
                  <ArrowLeft size={14} aria-hidden="true"/>
                  <span>返回待核对建议</span>
                </button>
              </div>
              {runDetailLoading ? (
                <div className="bots-loading-box" role="status">正在读取本次运行详情…</div>
              ) : runDetailError ? (
                <div className="bot-alert" role="alert">
                  <WarningCircle size={16} className="bot-icon-danger" aria-hidden="true"/>
                  <span>{runDetailError}</span>
                </div>
              ) : runDetail ? (
                <>
                  <div className="bot-inset-group">
                    <div className="bot-inset-row">
                      <div className="bot-row-copy">
                        <strong className="bot-row-title">{describeBotTrigger(runDetail.run.trigger)}</strong>
                        <span className="bot-row-desc bot-tabular">
                          计划时间：{formatShanghaiDateTime(runDetail.run.scheduledAt)}
                          {runDetail.run.completedAt ? ` · 完成于 ${formatShanghaiDateTime(runDetail.run.completedAt)}` : ''}
                        </span>
                      </div>
                      <span className={pillClass(describeBotRunState(runDetail.run.state).tone)}>
                        {describeBotRunState(runDetail.run.state).label}
                      </span>
                    </div>
                    <div className="bot-inset-row">
                      <div className="bot-row-copy">
                        <strong className="bot-row-title">整理统计</strong>
                        <span className="bot-row-desc bot-tabular">
                          完成 {runDetail.run.completedCount} · 无变化跳过 {runDetail.run.skippedCount} · 未完成 {runDetail.run.failedCount} · 待处理 {runDetail.run.remainingCount}
                        </span>
                      </div>
                    </div>
                    {runDetail.run.terminalReason && (
                      <div className="bot-inset-row">
                        <div className="bot-row-copy">
                          <strong className="bot-row-title">说明</strong>
                          <span className="bot-row-desc bots-plain-text">{runDetail.run.terminalReason}</span>
                        </div>
                      </div>
                    )}
                  </div>

                  {runDetail.jobs.length > 0 && (
                    <div className="bots-run-jobs">
                      <h3 className="bots-pane-section-label">单聊处理明细</h3>
                      <div className="bot-inset-group">
                        {runDetail.jobs.map(job => {
                          const jobMeta = describeBotJobStatus(job.status);
                          return (
                            <div key={job.id} className="bot-inset-row is-compact">
                              <div className="bot-row-copy">
                                <strong className="bot-row-title">
                                  {formatBotOriginLabel(job.origin)}
                                </strong>
                                <span className="bot-row-desc bots-plain-text">
                                  {job.reason
                                    ? job.reason
                                    : job.actionableCount !== undefined
                                      ? `产生 ${job.actionableCount} 条待核对建议`
                                      : '已完成检查'}
                                </span>
                              </div>
                              <span className={pillClass(jobMeta.tone)}>{jobMeta.label}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              ) : null}
            </div>
          ) : (
            <>
              {selectedGroup && (
                <div className="bots-thread-toolbar">
                  <div className="bots-thread-toolbar-copy">
                    <strong>{selectedGroup.customerName || '未关联客户'}</strong>
                    <span>
                      {describeBotPlatform(selectedGroup.platform)} · {selectedGroup.peerName || '客户单聊'}
                    </span>
                  </div>
                  <div className="bots-thread-toolbar-actions">
                    <Link className="btn quiet" to={customerDetailUrl(selectedGroup.customerId)}>
                      <UserFocus size={14} aria-hidden="true"/>
                      <span>核对资料</span>
                    </Link>
                    <Link className="btn quiet" to={threadChatUrl(selectedGroup.platform, selectedGroup.threadId)}>
                      <ChatCircleText size={14} aria-hidden="true"/>
                      <span>打开原单聊</span>
                    </Link>
                    {desktopReady ? (
                      <Btn
                        disabled={!canTriggerDesktopRun || triggeringThreadId === selectedGroup.threadId}
                        onClick={() => void handleTriggerManualRun(selectedGroup.threadId)}
                      >
                        <Play size={14} aria-hidden="true"/>
                        <span>{triggeringThreadId === selectedGroup.threadId ? '整理中…' : '立即整理此单聊'}</span>
                      </Btn>
                    ) : (
                      <Btn
                        disabled={serverExtractingThreadId === selectedGroup.threadId}
                        onClick={() => void handleServerQuickExtract(selectedGroup)}
                      >
                        <Play size={14} aria-hidden="true"/>
                        <span>
                          {serverExtractingThreadId === selectedGroup.threadId ? '正在整理…' : '使用服务端快速整理'}
                        </span>
                      </Btn>
                    )}
                  </div>
                </div>
              )}

              {loading && !review ? (
                <div className="bots-loading-box" role="status">正在读取待核对建议…</div>
              ) : visibleItems.length === 0 ? (
                <div className="bots-empty-wrap">
                  <Empty title="当前没有待核对建议">
                    <p>
                      {me && me.policy.approvedAccounts.length === 0
                        ? '尚未勾选任何授权聊天账号，请先在助理设置中勾选你自己的账号。'
                        : '所有整理建议均已核对完毕；有新对话时可点击立即整理，或等待每日定时整理。'}
                    </p>
                    <div className="row-actions">
                      {me && me.policy.approvedAccounts.length === 0 ? (
                        <Btn primary onClick={openSettings}>
                          <GearSix size={14} aria-hidden="true"/>
                          <span>打开助理设置</span>
                        </Btn>
                      ) : canTriggerDesktopRun ? (
                        <Btn primary disabled={triggeringBatch} onClick={() => void handleTriggerManualRun()}>
                          <Play size={14} aria-hidden="true"/>
                          <span>{triggeringBatch ? '正在启动…' : '立即整理'}</span>
                        </Btn>
                      ) : (
                        <Link className="btn" to="/chat">前往聊天查看单聊</Link>
                      )}
                    </div>
                  </Empty>
                </div>
              ) : (
                <div className="bots-review-stream">
                  {visibleItems.map(renderReviewItemCard)}
                  {selection.kind === 'all' && review?.nextCursor && (
                    <div className="bots-load-more">
                      <Btn quiet disabled={loadingMore} onClick={() => void handleLoadMoreReview()}>
                        {loadingMore ? '正在加载…' : '加载更多待核对建议'}
                      </Btn>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {layoutMode === 'three-pane' && renderRightPane()}

      {layoutMode !== 'three-pane' && drawer !== 'none' && (
        <>
          <div
            className="bots-drawer-scrim"
            aria-hidden="true"
            onClick={() => closeDrawer(true)}
          />
          <div
            className={`bots-drawer-panel is-${drawer}`}
            role="dialog"
            aria-modal="false"
            aria-label={drawer === 'left' ? '助理与待核对会话' : '助理状态与设置'}
          >
            {drawer === 'left' ? renderLeftPane() : renderRightPane()}
          </div>
        </>
      )}
    </div>
  );
}

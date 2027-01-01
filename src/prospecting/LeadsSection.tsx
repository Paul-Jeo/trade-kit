import {useCallback, useEffect, useMemo, useRef, useState, type FormEvent} from 'react';
import {
  ArrowCounterClockwise,
  ArrowSquareOut,
  CaretDown,
  CaretUp,
  Info,
  MapPin,
  Warning,
} from '@phosphor-icons/react';
import {
  LinearMailIcon,
  LinearPhoneIcon,
  LinearPlusIcon,
  LinearWhatsAppIcon,
} from '../shared/LinearIcons';
import type {
  ProspectBatch,
  ProspectBatchSummary,
  ProspectHit,
  ProspectSource,
} from '../prospect-types';
import {DISCOVERY_SOURCES} from '../prospect-types';
import {prospectingClient} from '../shared/prospecting-client';
import {useShellChrome} from '../shared/shell-chrome';
import {useStore} from '../shared/store-context';
import {Btn, Empty, HelpTip, preventImeSubmit} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {HitDetailModal} from './HitDetailModal';
import {MapsReviewDrawer, type MapsDrawerTarget} from './MapsReviewDrawer';
import {
  SOURCE_MODE_OPTIONS,
  bucketMetaById,
  canRestoreExcludedHit,
  canUndoRestoredHit,
  cleanSingleLineSnippet,
  collapseSecondaryBucketFilter,
  computeBucketReconciliation,
  filterHitsByBucket,
  formatMapsReviewSummary,
  formatShortTimestamp,
  getVisibleBucketPills,
  parsePublicUrlsText,
  resolveMapsDrawerConcurrency,
  searchProviderLabel,
  shouldCloseGlobalBotForMapsDrawer,
  sourceModeLabel,
  type ProspectBucketFilter,
} from './prospecting-state';

export function LeadsSection({
  batches,
  embeddedInHub = false,
  activeBatchId: controlledBatchId,
  autoOpenMapsBatchId = null,
  onClearAutoOpenMaps,
  onSelectBatch,
  onOpenNewTask,
  onOpenNewMapsTask,
  loadingWorkspace,
  workspaceError,
  initialQuery,
  onClearInitialQuery,
  onReloadWorkspace,
  onBatchSummaryUpsert,
  onJumpToDossier,
}: {
  batches: ProspectBatchSummary[];
  embeddedInHub?: boolean;
  activeBatchId?: string | null;
  autoOpenMapsBatchId?: string | null;
  onClearAutoOpenMaps?: () => void;
  onSelectBatch?: (batchId: string | null) => void;
  onOpenNewTask?: () => void;
  onOpenNewMapsTask?: () => void;
  loadingWorkspace: boolean;
  workspaceError: string;
  initialQuery: string;
  onClearInitialQuery: () => void;
  onReloadWorkspace: () => void;
  onBatchSummaryUpsert: (batch: ProspectBatch) => void;
  onJumpToDossier: (leadId: string) => void;
}) {
  const {notify} = useStore();
  const {globalBotOpen, isCompactConcurrentViewport, rightPanel} = useShellChrome();

  const [sourceMode, setSourceMode] = useState<ProspectSource | 'combined'>('combined');
  const allowUrls = !['combined','google_maps','controlled_maps'].includes(sourceMode);
  const [searchSummary,setSearchSummary] = useState('');
  const [query, setQuery] = useState(initialQuery);
  const [urlsText, setUrlsText] = useState('');
  const [showUrlsInput, setShowUrlsInput] = useState(false);
  const [createError, setCreateError] = useState('');
  const [creating, setCreating] = useState(false);

  const isControlled = controlledBatchId !== undefined;
  const [internalBatchId, setInternalBatchId] = useState<string | null>(() => batches[0]?.id ?? null);
  const activeBatchId = isControlled ? (controlledBatchId ?? null) : internalBatchId;
  const setActiveBatchId = useCallback(
    (next: string | null) => {
      if (!isControlled) setInternalBatchId(next);
      onSelectBatch?.(next);
    },
    [isControlled, onSelectBatch],
  );
  const [batchCache, setBatchCache] = useState<Record<string, ProspectBatch>>({});
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchError, setBatchError] = useState('');

  const [expandBuckets, setExpandBuckets] = useState(false);
  const [bucketFilter, setBucketFilter] = useState<ProspectBucketFilter>('all');
  const [hitQuery, setHitQuery] = useState('');
  const [detailHit, setDetailHit] = useState<ProspectHit | null>(null);
  const [busyHitId, setBusyHitId] = useState<string | null>(null);
  const [mapsDrawer, setMapsDrawer] = useState<MapsDrawerTarget | null>(null);
  const [pendingMapsDrawer, setPendingMapsDrawer] = useState<MapsDrawerTarget | null>(null);
  const [yieldedNotice, setYieldedNotice] = useState(false);

  const mountedRef = useRef(true);
  const prevBatchIdRef = useRef<string | null>(activeBatchId);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (prevBatchIdRef.current !== activeBatchId) {
      prevBatchIdRef.current = activeBatchId;
      setBucketFilter('all');
      setHitQuery('');
      setDetailHit(null);
      setMapsDrawer(null);
      setPendingMapsDrawer(null);
      setBatchError('');
    }
  }, [activeBatchId]);

  useEffect(() => {
    if (!initialQuery) return;
    setQuery(initialQuery);
    onClearInitialQuery();
  }, [initialQuery, onClearInitialQuery]);

  useEffect(() => {
    if (!batches.length) {
      if (activeBatchId !== null) setActiveBatchId(null);
      return;
    }
    if (!activeBatchId || !batches.some(item => item.id === activeBatchId)) {
      setActiveBatchId(batches[0].id);
    }
  }, [batches, activeBatchId, setActiveBatchId]);

  const activeBatch = activeBatchId ? (batchCache[activeBatchId] ?? null) : null;

  useEffect(() => {
    if (!activeBatchId || batchCache[activeBatchId]) return;
    const controller = new AbortController();
    setBatchLoading(true);
    setBatchError('');
    void prospectingClient
      .batch(activeBatchId, controller.signal)
      .then(loaded => {
        if (!mountedRef.current || controller.signal.aborted) return;
        setBatchCache(prev => ({...prev, [loaded.id]: loaded}));
      })
      .catch(err => {
        if (!mountedRef.current || controller.signal.aborted) return;
        setBatchError(readableError(err instanceof Error ? err.message : '', '读取找客批次失败，请重试'));
      })
      .finally(() => {
        if (mountedRef.current && !controller.signal.aborted) setBatchLoading(false);
      });
    return () => controller.abort();
  }, [activeBatchId, batchCache]);

  // Strict <=1440px concurrent yield with global 312px Bot sidebar.
  const concurrency = resolveMapsDrawerConcurrency({
    drawerRequested: mapsDrawer !== null,
    globalBotOpen,
    isCompactConcurrentViewport,
  });

  useEffect(() => {
    if (concurrency.yieldedByBot) {
      setMapsDrawer(null);
      setYieldedNotice(true);
    }
  }, [concurrency.yieldedByBot]);

  useEffect(() => {
    if (!globalBotOpen || !isCompactConcurrentViewport) {
      setYieldedNotice(false);
      if (pendingMapsDrawer) {
        setMapsDrawer(pendingMapsDrawer);
        setPendingMapsDrawer(null);
      }
    }
  }, [globalBotOpen, isCompactConcurrentViewport, pendingMapsDrawer]);

  const openMapsDrawer = useCallback(
    (target: MapsDrawerTarget) => {
      if (
        shouldCloseGlobalBotForMapsDrawer({globalBotOpen, isCompactConcurrentViewport}) &&
        rightPanel?.source === 'global' &&
        rightPanel.open
      ) {
        setYieldedNotice(false);
        setPendingMapsDrawer(target);
        rightPanel.toggle();
        return;
      }
      setPendingMapsDrawer(null);
      setYieldedNotice(false);
      setMapsDrawer(target);
    },
    [globalBotOpen, isCompactConcurrentViewport, rightPanel],
  );

  useEffect(() => {
    if (!autoOpenMapsBatchId || !activeBatch || activeBatch.id !== autoOpenMapsBatchId) return;
    openMapsDrawer({mode: 'add'});
    onClearAutoOpenMaps?.();
  }, [autoOpenMapsBatchId, activeBatch, openMapsDrawer, onClearAutoOpenMaps]);

  function applyUpdatedBatch(next: ProspectBatch) {
    setBatchCache(prev => ({...prev, [next.id]: next}));
    onBatchSummaryUpsert(next);
  }

  async function reloadActiveBatch() {
    if (!activeBatchId) return;
    setBatchLoading(true);
    setBatchError('');
    try {
      const loaded = await prospectingClient.batch(activeBatchId);
      if (!mountedRef.current) return;
      applyUpdatedBatch(loaded);
    } catch (err) {
      if (!mountedRef.current) return;
      setBatchError(readableError(err instanceof Error ? err.message : '', '读取找客批次失败，请重试'));
    } finally {
      if (mountedRef.current) setBatchLoading(false);
    }
  }

  async function handleCreateBatch(event: FormEvent) {
    event.preventDefault();
    if (creating) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setCreateError('请填写产品关键词或找客条件');
      return;
    }
    if (trimmed.length > 200) {
      setCreateError('关键词请控制在 200 字以内');
      return;
    }

    let urls: string[] | undefined;
    if (allowUrls && (showUrlsInput || sourceMode === 'manual_import') && urlsText.trim()) {
      const parsed = parsePublicUrlsText(urlsText);
      if (!parsed.ok) {
        setCreateError(parsed.error);
        return;
      }
      if (parsed.urls.length > 0) urls = parsed.urls;
    }

    setCreateError('');
    if (sourceMode === 'manual_import' && !urls?.length) {
      setCreateError('请填写要导入的企业网页');
      return;
    }
    setSearchSummary('');
    setCreating(true);
    try {
      const sources = sourceMode === 'combined' ? DISCOVERY_SOURCES : [sourceMode];
      const results = await Promise.allSettled(sources.map(source => prospectingClient.createBatch({
        query:trimmed,sourceMode:source,urls,
      })));
      if (!mountedRef.current) return;
      const batches = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
      if (results.length === 1 && results[0].status === 'rejected') throw results[0].reason;
      const failed = sources.filter((_,i) => results[i].status === 'rejected').map(sourceModeLabel);
      if (failed.length) setCreateError(failed.join('、') + '检索失败，请单独选择来源重试');
      if (!batches.length) return;
      for (const batch of batches) applyUpdatedBatch(batch);
      if (sources.length > 1) setSearchSummary(batches.map(batch =>
        sourceModeLabel(batch.sourceMode) + ' 新增 ' + batch.counts.new_company + ' 家，读取失败 ' + batch.counts.error + ' 条',
      ).join(' · '));
      const created = batches.find(b => b.counts.new_company) ?? batches.find(b => b.rawHitCount) ?? batches[0];
      prevBatchIdRef.current = created.id;
      setMapsDrawer(null);
      setPendingMapsDrawer(null);
      setActiveBatchId(created.id);
      setBucketFilter('all');
      if (created.sourceMode === 'controlled_maps') {
        openMapsDrawer({mode: 'add'});
        notify({text: '已建立地图核对批次，请在右侧登记企业核对结果', kind: 'info'});
      } else if (sources.length > 1) {
        setExpandBuckets(batches.some(b => b.counts.error > 0));
        if (batches.every(b => b.searchDegraded)) {
          notify({text: '免费海外公开搜索受限，未导入无关网页，可配置搜索服务密钥或直接粘贴官网链接', kind: 'info'});
        }
      } else if (created.searchDegraded) {
        notify({text: created.fallbackReason || '免费海外公开搜索受限，请配置搜索服务密钥或直接粘贴官网链接', kind: 'info'});
      } else if (created.counts.error || !created.rawHitCount) {
        setExpandBuckets(created.counts.error > 0);
        notify({text:created.counts.error ? `${created.counts.error} 条来源读取失败，请核对后重试` : '没有找到匹配的企业',kind:'info'});
      } else if (created.fallbackReason) {
        notify({text: `检索完成（${created.fallbackReason}）`, kind: 'info'});
      } else {
        notify({text: `检索完成，共获取 ${created.rawHitCount} 条企业记录`, kind: 'success'});
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setCreateError(readableError(err instanceof Error ? err.message : '', '创建找客批次失败，草稿已保留，请重试'));
    } finally {
      if (mountedRef.current) setCreating(false);
    }
  }

  async function handleUndoRestore(batchId: string, hitId: string, companyName: string) {
    setBusyHitId(hitId);
    try {
      const updated = await prospectingClient.changeExclusion(batchId, hitId, 'undo');
      if (!mountedRef.current) return;
      applyUpdatedBatch(updated);
      notify({text: `已撤销，将「${companyName}」退回排除分桶`, kind: 'info'});
    } catch (err) {
      if (!mountedRef.current) return;
      notify({
        text: readableError(err instanceof Error ? err.message : '', '撤销失败，该条状态可能已变化'),
        kind: 'error',
      });
    } finally {
      if (mountedRef.current) setBusyHitId(null);
    }
  }

  async function handleRestoreHit(batch: ProspectBatch, hit: ProspectHit) {
    if (busyHitId) return;
    setBusyHitId(hit.id);
    try {
      const updated = await prospectingClient.changeExclusion(batch.id, hit.id, 'restore');
      if (!mountedRef.current) return;
      applyUpdatedBatch(updated);
      notify({
        text: `已将「${hit.companyName}」移回新增企业`,
        kind: 'success',
        actionLabel: '撤销',
        onAction: () => {
          void handleUndoRestore(batch.id, hit.id, hit.companyName);
        },
      });
    } catch (err) {
      if (!mountedRef.current) return;
      notify({
        text: readableError(err instanceof Error ? err.message : '', '无法移回新增，请检查禁联或重复状态'),
        kind: 'error',
      });
    } finally {
      if (mountedRef.current) setBusyHitId(null);
    }
  }

  const currentModeMeta = SOURCE_MODE_OPTIONS.find(item => item.id === sourceMode) ?? SOURCE_MODE_OPTIONS[0];
  const visiblePills = useMemo(
    () => (activeBatch ? getVisibleBucketPills(activeBatch.counts, activeBatch.rawHitCount, expandBuckets) : []),
    [activeBatch, expandBuckets],
  );
  const equation = useMemo(
    () => (activeBatch ? computeBucketReconciliation(activeBatch.counts, activeBatch.rawHitCount) : null),
    [activeBatch],
  );
  const filteredHits = useMemo(() => {
    if (!activeBatch) return [];
    const bucketed = filterHitsByBucket(activeBatch.hits, bucketFilter);
    const q = hitQuery.trim().toLowerCase();
    if (!q) return bucketed;
    return bucketed.filter(hit =>
      [
        hit.companyName,
        hit.domain,
        hit.country,
        hit.email,
        hit.excerpt,
        hit.exclusionReason,
        hit.reviewReason,
      ]
        .filter(Boolean)
        .some(part => part!.toLowerCase().includes(q)),
    );
  }, [activeBatch, bucketFilter, hitQuery]);

  const syncedDetailHit = useMemo(() => {
    if (!detailHit || !activeBatch) return null;
    return activeBatch.hits.find(h => h.id === detailHit.id) ?? null;
  }, [detailHit, activeBatch]);

  // Keep open review drawer synchronized with latest hit data.
  const syncedDrawerTarget: MapsDrawerTarget | null = useMemo(() => {
    if (!mapsDrawer || !activeBatch) return null;
    if (mapsDrawer.mode === 'add') return mapsDrawer;
    const latest = activeBatch.hits.find(h => h.id === mapsDrawer.hit.id);
    return latest ? {mode: 'review', hit: latest} : null;
  }, [mapsDrawer, activeBatch]);

  function toggleExpandBuckets() {
    setExpandBuckets(prev => {
      const next = !prev;
      if (!next) {
        setBucketFilter(current => collapseSecondaryBucketFilter(current));
      }
      return next;
    });
  }

  function renderHitReason(hit: ProspectHit): string {
    if (hit.bucket === 'excluded') {
      return hit.exclusionReason || (hit.hardExcluded ? '永久禁联' : '规则排除');
    }
    if (hit.bucket === 'pending_review') {
      return hit.reviewReason || '信息待人工核对';
    }
    if (hit.bucket === 'error') {
      return hit.error || '来源读取异常';
    }
    if (hit.bucket === 'duplicate') {
      return '同批次或既有潜客标识重复，已自动去重';
    }
    if (hit.bucket === 'unchanged') {
      return '与已入库潜客证据一致，无新增信息';
    }
    const latestReview = hit.mapsReviews.at(-1);
    if (latestReview) {
      return formatMapsReviewSummary(latestReview);
    }
    if (hit.restoredFromExcluded) {
      return '由排除分桶人工捞回新增';
    }
    return hit.bucket === 'known_new_evidence' ? '匹配到既有企业的新公开来源' : '新识别企业，等待核对与背调';
  }

  return (
    <div className="prospecting-leads-shell">
      {!embeddedInHub && (
        <div className="prospecting-batch-builder">
        <div className="prospecting-builder-head">
          <div className="prospecting-mode-seg" role="radiogroup" aria-label="找客来源模式">
            <button type="button" role="radio" aria-checked={sourceMode === 'combined'} disabled={creating}
              className={`prospecting-mode-btn${sourceMode === 'combined' ? ' is-active' : ''}`}
              onClick={() => { setSourceMode('combined'); setCreateError(''); setSearchSummary(''); }}>
              多源找客
            </button>
            {SOURCE_MODE_OPTIONS.map(opt => {
              const active = sourceMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={creating}
                  className={`prospecting-mode-btn${active ? ' is-active' : ''}`}
                  onClick={() => {
                    setSourceMode(opt.id);
                    setSearchSummary('');
                    setCreateError('');
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          <HelpTip
            label="来源模式说明"
            text="多源找客会分别检索互联网、海关公开资料和 Google Maps 公开摘要。每个来源保留一个批次，重复企业合并到同一客户。"
          />
        </div>

        <form className="prospecting-batch-form" onSubmit={handleCreateBatch} onKeyDown={preventImeSubmit} noValidate>
          <div className="prospecting-batch-input-row">
            <input
              type="text"
              name="leadQuery"
              autoComplete="off"
              className="prospecting-query-input"
              aria-label="找客关键词"
              value={query}
              onChange={e => {
                setQuery(e.target.value);
                setSearchSummary('');
                if (createError) setCreateError('');
              }}
              placeholder={
                sourceMode === 'controlled_maps'
                  ? '输入地区与品类（如：LED floodlight Ho Chi Minh），建立空批后人工核对'
                  : '输入产品、地区或采购商类型（如：LED floodlight distributor Vietnam）'
              }
            />
            {allowUrls && sourceMode !== 'manual_import' && (
              <Btn
                quiet
                className="prospecting-sm-btn"
                onClick={() => setShowUrlsInput(prev => !prev)}
              >
                {showUrlsInput ? '收起公开 URL' : '指定公开 URL（可选）'}
              </Btn>
            )}
            <Btn type="submit" primary disabled={creating}>
              {creating ? '正在检索并核对企业…' : sourceMode === 'combined' ? '一键找客' : currentModeMeta.submitLabel}
            </Btn>
          </div>

          {allowUrls && (showUrlsInput || sourceMode === 'manual_import') && (
            <div className="prospecting-urls-box">
              <label className="form-field">
                <span>企业网页（每行 1 条，最多 12 条）</span>
                <textarea
                  rows={2}
                  value={urlsText}
                  onChange={e => setUrlsText(e.target.value)}
                  placeholder="https://example-importer.com/contact"
                />
              </label>
            </div>
          )}

          {sourceMode === 'controlled_maps' && (
            <p className="prospecting-form-hint">
              受控 Maps 模式会先创建空批并生成官方检索链接，再由你在右侧抽屉人工登记核对结果（零自动抓取）。
            </p>
          )}

          {searchSummary && <div className="prospecting-form-hint" role="status">{searchSummary}</div>}
          {createError && (
            <p className="prospecting-inline-error" role="alert">{createError}</p>
          )}
        </form>
      </div>
      )}

      {workspaceError && (
        <div className="prospecting-banner is-danger" role="alert">
          <span>{workspaceError}</span>
          <Btn quiet onClick={onReloadWorkspace}>重试</Btn>
        </div>
      )}

      {!embeddedInHub && batches.length > 0 && (
        <div className="prospecting-batch-strip">
          <div className="prospecting-batch-select-wrap">
            <label htmlFor="prospecting-batch-select">当前批次</label>
            <select
              id="prospecting-batch-select"
              value={activeBatchId ?? ''}
              onChange={e => {
                setActiveBatchId(e.target.value);
                setBucketFilter('all');
                setMapsDrawer(null);
                setPendingMapsDrawer(null);
              }}
            >
              {batches.map(b => (
                <option key={b.id} value={b.id}>
                  {b.query} · {sourceModeLabel(b.sourceMode)}（原始命中 {b.rawHitCount} · {formatShortTimestamp(b.createdAt)}）
                </option>
              ))}
            </select>
          </div>

          {activeBatch && (
            <div className="prospecting-batch-actions">
              <span className="prospecting-chip is-muted">
                {sourceModeLabel(activeBatch.effectiveSource)}
              </span>
              {activeBatch.searchProvider && (
                <span className={`prospecting-chip ${activeBatch.searchDegraded ? 'is-warn' : 'is-info'}`}>
                  {searchProviderLabel(activeBatch.searchProvider)}
                </span>
              )}
              {activeBatch.mapsUrl && (
                <a
                  href={activeBatch.mapsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn quiet prospecting-sm-btn"
                >
                  官方 Maps
                  <ArrowSquareOut size={13} aria-hidden="true"/>
                </a>
              )}
              {activeBatch.sourceMode === 'controlled_maps' && (
                <Btn
                  className="prospecting-sm-btn"
                  onClick={() => openMapsDrawer({mode: 'add'})}
                >
                  <LinearPlusIcon size={13}/>
                  登记 Maps 人工核对
                </Btn>
              )}
            </div>
          )}
        </div>
      )}

      {activeBatch?.searchDegraded ? (
        <div className="prospecting-banner is-warn" role="status">
          <div className="prospecting-banner-lead">
            <Warning size={16} weight="fill" aria-hidden="true"/>
            <span>
              {activeBatch.fallbackReason || '免费海外公开搜索当前受限，未导入无关网页。请配置海外搜索服务密钥（Tavily / Serper / Brave / Search MCP），或直接粘贴目标企业官网链接获取联系信息。'}
            </span>
          </div>
          <Btn
            quiet
            className="prospecting-sm-btn"
            onClick={() => {
              if (embeddedInHub && onOpenNewTask) {
                onOpenNewTask();
              } else {
                setSourceMode('manual_import');
                setShowUrlsInput(true);
              }
            }}
          >
            粘贴企业官网链接
          </Btn>
        </div>
      ) : activeBatch?.fallbackReason ? (
        <div className="prospecting-banner is-warn" role="status">
          <div className="prospecting-banner-lead">
            <Info size={16} weight="fill" aria-hidden="true"/>
            <span>
              <strong>来源已透明回退：</strong>
              请求模式「{sourceModeLabel(activeBatch.sourceMode)}」，当前生效「{sourceModeLabel(activeBatch.effectiveSource)}」——{activeBatch.fallbackReason}
            </span>
          </div>
        </div>
      ) : null}

      {yieldedNotice && globalBotOpen && isCompactConcurrentViewport && (
        <div className="prospecting-banner is-info" role="status">
          <div className="prospecting-banner-lead">
            <Warning size={15} aria-hidden="true"/>
            <span>当前视口宽度 ≤ 1440px，全局 Bot 侧栏展开时 Maps 核对抽屉已自动退让以防挤压。</span>
          </div>
          {activeBatch && (
            <Btn
              quiet
              className="prospecting-sm-btn"
              onClick={() => openMapsDrawer({mode: 'add'})}
            >
              收起 Bot 并打开 Maps 抽屉
            </Btn>
          )}
        </div>
      )}

      {activeBatch && (
        <div className="prospecting-reconcile-bar pr-cand-toolbar" aria-label="七桶对账筛选">
          <div className="pr-between pr-wrap">
            <div className="prospecting-bucket-row">
              {visiblePills.map(pill => {
                const selected = bucketFilter === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    className={`prospecting-bucket-btn${pill.isTotal ? ' is-total' : ''}${selected ? ' is-active' : ''}`}
                    aria-pressed={selected}
                    data-bucket={pill.id}
                    onClick={() => setBucketFilter(pill.id)}
                  >
                    <span>{pill.label}</span>
                    <strong className="prospecting-num">{pill.count}</strong>
                  </button>
                );
              })}
              <button
                type="button"
                className="btn quiet prospecting-sm-btn prospecting-expand-btn"
                aria-expanded={expandBuckets}
                onClick={toggleExpandBuckets}
              >
                {expandBuckets ? (
                  <>
                    收起次桶
                    <CaretUp size={12} aria-hidden="true"/>
                  </>
                ) : (
                  <>
                    展开全部 7 分桶
                    <CaretDown size={12} aria-hidden="true"/>
                  </>
                )}
              </button>
            </div>

            {embeddedInHub && (
              <div className="pr-cand-tools">
                <input
                  type="search"
                  name="candidateFilter"
                  autoComplete="off"
                  className="pr-cand-search"
                  aria-label="筛选候选企业"
                  placeholder="筛选企业、国家或域名…"
                  value={hitQuery}
                  onChange={e => setHitQuery(e.target.value)}
                />
                {activeBatch.mapsUrl && (
                  <a
                    href={activeBatch.mapsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn quiet prospecting-sm-btn"
                  >
                    官方 Maps
                    <ArrowSquareOut size={13} aria-hidden="true"/>
                  </a>
                )}
                {activeBatch.sourceMode === 'controlled_maps' ? (
                  <Btn
                    className="prospecting-sm-btn"
                    onClick={() => openMapsDrawer({mode: 'add'})}
                  >
                    <LinearPlusIcon size={13}/>
                    登记 Maps 人工核对
                  </Btn>
                ) : onOpenNewMapsTask ? (
                  <Btn
                    quiet
                    className="prospecting-sm-btn"
                    onClick={onOpenNewMapsTask}
                  >
                    <MapPin size={13} aria-hidden="true"/>
                    人工 Maps 核对
                  </Btn>
                ) : null}
              </div>
            )}
          </div>

          {expandBuckets && equation && (
            <div className="prospecting-equation-line prospecting-num" role="status">
              <span>对账校验：</span>
              <strong>原始命中 {activeBatch.rawHitCount}</strong>
              <span> = </span>
              {equation.terms.map((term, idx) => (
                <span key={term.id}>
                  {idx > 0 ? ' + ' : ''}
                  {term.label} {term.count}
                </span>
              ))}
              {!equation.balanced && (
                <span className="prospecting-chip is-danger">合计不一致（{equation.sum}）</span>
              )}
            </div>
          )}
        </div>
      )}

      {loadingWorkspace && batches.length === 0 ? (
        <div className="prospecting-state-box" role="status">正在读取找客记录…</div>
      ) : batches.length === 0 ? (
        <div className="prospecting-state-box">
          <Empty title="还没有找客批次">
            <p>输入产品和目标地区，查找可能的采购商。</p>
          </Empty>
        </div>
      ) : batchError && !activeBatch ? (
        <div className="prospecting-banner is-danger" role="alert">
          <span>{batchError}</span>
          <Btn quiet onClick={() => void reloadActiveBatch()}>重试</Btn>
        </div>
      ) : batchLoading && !activeBatch ? (
        <div className="prospecting-state-box" role="status">正在加载批次明细…</div>
      ) : activeBatch ? (
        <div className={`prospecting-leads-workspace${concurrency.drawerVisible && syncedDrawerTarget ? ' has-maps-drawer' : ''}`}>
          <div className="prospecting-leads-main">
            {filteredHits.length === 0 ? (
              <div className="prospecting-state-box">
                {activeBatch.rawHitCount === 0 && activeBatch.sourceMode === 'controlled_maps' ? (
                  <Empty title="受控 Maps 核对批次尚未登记企业">
                    <p>请先打开官方 Google Maps 人工核对目标企业，再登记核对结论，自动进入 7 桶对账。</p>
                    <div className="prospecting-empty-actions">
                      <Btn onClick={() => openMapsDrawer({mode: 'add'})}>
                        <MapPin size={14} aria-hidden="true"/>
                        登记 Maps 人工核对
                      </Btn>
                    </div>
                  </Empty>
                ) : (
                  <Empty title={bucketFilter === 'all' ? '当前批次暂无命中记录' : '当前分桶暂无命中记录'}>
                    {bucketFilter !== 'all' && (
                      <div className="prospecting-empty-actions">
                        <Btn quiet onClick={() => setBucketFilter('all')}>查看全部原始命中</Btn>
                      </div>
                    )}
                  </Empty>
                )}
              </div>
            ) : (
              <div className="prospecting-table-wrap">
                <table className="prospecting-table pr-cand-table">
                  <colgroup>
                    <col className="pr-col-company"/>
                    <col className="pr-col-country"/>
                    <col className="pr-col-bucket"/>
                    <col className="pr-col-summary"/>
                    <col className="pr-col-actions"/>
                  </colgroup>
                  <thead>
                    <tr>
                      <th>潜客企业</th>
                      <th>国家</th>
                      <th>对账分桶</th>
                      <th>来源摘要</th>
                      <th className="prospecting-col-actions">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredHits.map(hit => {
                      const meta = bucketMetaById(hit.bucket);
                      const restorable = canRestoreExcludedHit(hit);
                      const undoable = canUndoRestoredHit(hit);
                      const isBusy = busyHitId === hit.id;
                      const isDrawerHit =
                        syncedDrawerTarget?.mode === 'review' && syncedDrawerTarget.hit.id === hit.id;
                      const reasonText = renderHitReason(hit);
                      const cleanExcerpt = cleanSingleLineSnippet(hit.excerpt);
                      const summaryText =
                        hit.bucket === 'excluded' || hit.bucket === 'pending_review' || hit.bucket === 'error'
                          ? cleanSingleLineSnippet(reasonText) || cleanExcerpt || '—'
                          : cleanExcerpt || cleanSingleLineSnippet(reasonText) || '—';

                      return (
                        <tr key={hit.id} data-candidate-hit={hit.id} className={isDrawerHit ? 'is-selected' : undefined}>
                          <td>
                            <div className="prospecting-cell-company">
                              <button type="button" className="pr-cell-btn" onClick={() => setDetailHit(hit)}>
                                <strong className="pr-clamp-2">{hit.companyName || '（未识别企业名）'}</strong>
                                <span className="prospecting-cell-sub pr-ellipsis">
                                  {[hit.domain, hit.contactPerson, !hit.domain ? hit.email : ''].filter(Boolean).join(' · ') || '—'}
                                </span>
                              </button>
                              {(hit.email || hit.phone || hit.whatsapp) && (
                                <div className="prospecting-cw-hit-contacts">
                                  {hit.email && <span className="prospecting-cw-hit-contact pr-ellipsis" title={hit.email}><LinearMailIcon size={12}/>{hit.email}</span>}
                                  {hit.phone && <span className="prospecting-cw-hit-contact pr-ellipsis" title={hit.phone}><LinearPhoneIcon size={12}/>{hit.phone}</span>}
                                  {hit.whatsapp && <span className="prospecting-cw-hit-contact pr-ellipsis" title={hit.whatsapp}><LinearWhatsAppIcon size={12}/>{hit.whatsapp}</span>}
                                </div>
                              )}
                            </div>
                          </td>
                          <td className="pr-col-country-cell">{hit.country || '—'}</td>
                          <td>
                            <div className="prospecting-cell-bucket">
                              <span className={`prospecting-chip is-${meta.tone}`}>{meta.label}</span>
                              {hit.restoredFromExcluded && <span className="prospecting-chip is-muted">已捞回</span>}
                              {hit.bucket === 'excluded' && hit.hardExcluded && <span className="prospecting-hard-tag">不可捞回</span>}
                            </div>
                          </td>
                          <td>
                            <button type="button" className="pr-cell-btn prospecting-cell-excerpt" title={summaryText} onClick={() => setDetailHit(hit)}>
                              <p className="pr-clamp-2">{summaryText}</p>
                            </button>
                          </td>
                          <td className="prospecting-col-actions">
                            <div className="prospecting-row-ops">
                              {restorable && (
                                <Btn quiet className="prospecting-sm-btn" disabled={isBusy} onClick={() => void handleRestoreHit(activeBatch, hit)}>
                                  {isBusy ? '处理中…' : '移回新增'}
                                </Btn>
                              )}
                              {undoable && (
                                <Btn quiet className="prospecting-sm-btn" disabled={isBusy} onClick={() => void handleUndoRestore(activeBatch.id, hit.id, hit.companyName)}>
                                  <ArrowCounterClockwise size={12} aria-hidden="true"/>撤销
                                </Btn>
                              )}
                              {hit.leadId && hit.bucket !== 'error' && (
                                <Btn quiet className="prospecting-sm-btn" onClick={() => onJumpToDossier(hit.leadId!)}>查看背调</Btn>
                              )}
                              {hit.bucket !== 'error' && (
                                <Btn quiet className="prospecting-sm-btn" onClick={() => openMapsDrawer({mode: 'review', hit})}>Maps 核对</Btn>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {concurrency.drawerVisible && syncedDrawerTarget && (
            <MapsReviewDrawer
              batch={activeBatch}
              target={syncedDrawerTarget}
              onClose={() => setMapsDrawer(null)}
              onBatchUpdated={(updated, message) => {
                applyUpdatedBatch(updated);
                notify({text: message, kind: 'success'});
              }}
            />
          )}
        </div>
      ) : null}

      {syncedDetailHit && activeBatch && (
        <HitDetailModal
          hit={syncedDetailHit}
          reason={renderHitReason(syncedDetailHit)}
          busy={busyHitId === syncedDetailHit.id}
          onClose={() => setDetailHit(null)}
          onRestore={
            canRestoreExcludedHit(syncedDetailHit)
              ? () => {
                  const target = syncedDetailHit;
                  setDetailHit(null);
                  void handleRestoreHit(activeBatch, target);
                }
              : undefined
          }
          onUndo={
            canUndoRestoredHit(syncedDetailHit)
              ? () => {
                  const target = syncedDetailHit;
                  setDetailHit(null);
                  void handleUndoRestore(activeBatch.id, target.id, target.companyName);
                }
              : undefined
          }
          onJumpToDossier={onJumpToDossier}
          onOpenMapsReview={hit => openMapsDrawer({mode: 'review', hit})}
        />
      )}
    </div>
  );
}

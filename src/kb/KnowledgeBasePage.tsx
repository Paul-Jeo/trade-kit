import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {WarningCircle} from '@phosphor-icons/react';
import {
  LinearBookIcon,
  LinearExportIcon,
  LinearFolderIcon,
} from '../shared/LinearIcons';
import {
  DEFAULT_KB_GUARD_CONFIG,
  DEFAULT_KB_PRICING_CONFIG,
  type KbAsset,
  type KbAssetPolicy,
  type KbAssetWriteInput,
  type KbCompanyConfig,
  type KbEntry,
  type KbEntryWriteInput,
  type KbExportBundle,
  type KbProductSyncResponse,
  type KbQuoteRow,
  type KbQuoteWriteInput,
  type KbWorkspaceResponse,
} from '../kb-types';
import {useSession} from '../shared/Accounts';
import {useCompany} from '../shared/current-company';
import {ModulePendingBadge} from '../shared/ModulePendingBadge';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {useStore} from '../shared/store-context';
import {useUnsavedChanges} from '../shared/UnsavedChanges';
import {Btn, HelpTip, Modal} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  createKbAsset,
  createKbAssetsBatch,
  createKbEntry,
  createKbQuote,
  deleteKbAsset,
  deleteKbEntry,
  deleteKbQuote,
  exportKbBundle,
  fetchKbWorkspace,
  patchKbCompanyConfig,
  syncKbProducts,
  updateKbAsset,
  updateKbEntry,
  updateKbQuote,
  uploadKbImageAsset,
} from './kb-client';
import {KbEntryEditor, type KbEditorTarget} from './KbEntryEditor';
import {KbExternalTab} from './KbExternalTab';
import {KbFolderImportModal} from './KbFolderImportModal';
import {KbInternalTab, type KbConfigDraft} from './KbInternalTab';
import {KbRecallTestPanel} from './KbRecallTestPanel';

type KbTab = 'external' | 'internal';

type DeleteTarget =
  | {type: 'entry'; item: KbEntry}
  | {type: 'quote'; item: KbQuoteRow}
  | {type: 'asset'; item: KbAsset};

function configToDraft(config: KbCompanyConfig): KbConfigDraft {
  const pricing = config.pricingConfig ?? DEFAULT_KB_PRICING_CONFIG;
  const guard = config.guardConfig ?? DEFAULT_KB_GUARD_CONFIG;
  const pct = Number(((pricing.defaultMarkupRate ?? 0) * 100).toFixed(4));
  return {
    fxRate: String(pricing.fxRate ?? DEFAULT_KB_PRICING_CONFIG.fxRate),
    markupPercent: String(pct),
    decimalPlaces: String(pricing.decimalPlaces ?? DEFAULT_KB_PRICING_CONFIG.decimalPlaces),
    defaultIncoterms: pricing.defaultIncoterms ?? '',
    colleagueWindowHours: String(guard.colleagueWindowHours ?? DEFAULT_KB_GUARD_CONFIG.colleagueWindowHours),
    colleagueNames: (guard.colleagueNames ?? []).join(', '),
    banTerms: (guard.banTerms ?? []).join(', '),
  };
}

function splitListText(text: string): string[] {
  return text
    .split(/[\n,，、;；]+/)
    .map(item => item.trim())
    .filter(Boolean);
}

function sameDraft(a: KbConfigDraft, b: KbConfigDraft): boolean {
  return (
    a.fxRate === b.fxRate &&
    a.markupPercent === b.markupPercent &&
    a.decimalPlaces === b.decimalPlaces &&
    a.defaultIncoterms === b.defaultIncoterms &&
    a.colleagueWindowHours === b.colleagueWindowHours &&
    a.colleagueNames === b.colleagueNames &&
    a.banTerms === b.banTerms
  );
}

function sanitizeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'company';
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function downloadExportBundle(bundle: KbExportBundle, companyName: string): Promise<void> {
  const stamp = new Date().toISOString().slice(0, 10);
  const baseName = `知识库备份-${sanitizeFilename(companyName)}-r${bundle.revision}-${stamp}`;
  const encoder = new TextEncoder();

  try {
    const {zipSync} = await import('fflate');
    const files: Record<string, Uint8Array> = {
      'kb-bundle.json': encoder.encode(JSON.stringify(bundle, null, 2)),
    };
    for (const file of bundle.files) {
      const cleanPath = file.relativePath.replaceAll('\\', '/').replace(/^\/+/, '');
      if (cleanPath) files[cleanPath] = encoder.encode(file.content);
    }
    const zipped = zipSync(files, {level: 6});
    const zipBytes = new Uint8Array(zipped.byteLength);
    zipBytes.set(zipped);
    triggerDownload(new Blob([zipBytes], {type: 'application/zip'}), `${baseName}.zip`);
  } catch {
    triggerDownload(
      new Blob([JSON.stringify(bundle, null, 2)], {type: 'application/json;charset=utf-8'}),
      `${baseName}.json`,
    );
  }
}

export function KnowledgeBasePage() {
  const {company} = useCompany();
  const canEdit = useSession().user.role === 'admin';
  const {notify} = useStore();

  const [workspace, setWorkspace] = useState<KbWorkspaceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [tab, setTab] = useState<KbTab>('external');
  const tabTouchedRef = useRef(false);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [configDraft, setConfigDraft] = useState<KbConfigDraft | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [configError, setConfigError] = useState('');

  const [editorTarget, setEditorTarget] = useState<KbEditorTarget | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [syncingProducts, setSyncingProducts] = useState(false);
  const [syncResult, setSyncResult] = useState<KbProductSyncResponse | null>(null);
  const [togglingEntryId, setTogglingEntryId] = useState<string | null>(null);
  const [togglingAssetId, setTogglingAssetId] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);

  const savedConfigDraft = useMemo(
    () => (workspace ? configToDraft(workspace.company) : null),
    [workspace],
  );
  const configDirty = Boolean(configDraft && savedConfigDraft && !sameDraft(configDraft, savedConfigDraft));
  useUnsavedChanges(configDirty);

  const loadWorkspace = useCallback(async (companyId: string) => {
    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setLoading(true);
    setLoadError('');
    try {
      const next = await fetchKbWorkspace(companyId, controller.signal);
      if (requestSeqRef.current !== seq || controller.signal.aborted) return;
      setWorkspace(next);
      setConfigDraft(configToDraft(next.company));
      setConfigError('');
      if (!tabTouchedRef.current) {
        const externalCount =
          next.entries.filter(e => e.kind === 'fact').length +
          next.assets.filter(a => a.sendPolicy === 'allow').length;
        const internalCount =
          next.entries.filter(e => e.kind === 'rule').length +
          next.quotes.length +
          next.assets.filter(a => a.sendPolicy === 'forbidden').length;
        setTab(externalCount === 0 && internalCount > 0 ? 'internal' : 'external');
      }
    } catch (err) {
      if (controller.signal.aborted || requestSeqRef.current !== seq) return;
      setLoadError(readableError(err instanceof Error ? err.message : '', '知识库暂时未能打开，请稍后重试。'));
    } finally {
      if (requestSeqRef.current === seq && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    tabTouchedRef.current = false;
    setWorkspace(null);
    setConfigDraft(null);
    setSettingsOpen(false);
    setEditorTarget(null);
    setImportOpen(false);
    setDeleteTarget(null);
    setSyncResult(null);
    void loadWorkspace(company.id);
    return () => {
      activeAbortRef.current?.abort();
    };
  }, [company.id, loadWorkspace]);

  const pricingConfig = workspace?.company.pricingConfig ?? DEFAULT_KB_PRICING_CONFIG;
  const guardConfig = workspace?.company.guardConfig ?? DEFAULT_KB_GUARD_CONFIG;

  const rules = useMemo(() => (workspace?.entries ?? []).filter(entry => entry.kind === 'rule'), [workspace]);
  const facts = useMemo(() => (workspace?.entries ?? []).filter(entry => entry.kind === 'fact'), [workspace]);
  const quotes = workspace?.quotes ?? [];
  const assets = workspace?.assets ?? [];
  const allowAssets = useMemo(() => assets.filter(asset => asset.sendPolicy === 'allow'), [assets]);
  const forbiddenAssets = useMemo(() => assets.filter(asset => asset.sendPolicy === 'forbidden'), [assets]);

  const allTopics = useMemo(() => {
    const set = new Set<string>();
    for (const entry of workspace?.entries ?? []) {
      if (entry.topic.trim()) set.add(entry.topic.trim());
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [workspace]);

  const mergeAssetIntoState = useCallback((asset: KbAsset, nextConfig: KbCompanyConfig) => {
    setWorkspace(prev => {
      if (!prev) return prev;
      const merged = new Map<string, KbAsset>([[asset.id, asset]]);
      for (const item of prev.assets) {
        if (!merged.has(item.id)) merged.set(item.id, item);
      }
      return {...prev, company: nextConfig, assets: [...merged.values()]};
    });
  }, []);

  const handleSaveConfig = async () => {
    if (!canEdit || !configDraft || !workspace || savingConfig) return;
    const fxRate = Number(configDraft.fxRate.trim());
    const markupPercent = Number(configDraft.markupPercent.trim());
    const decimalPlaces = Number(configDraft.decimalPlaces.trim());
    const colleagueWindowHours = Number(configDraft.colleagueWindowHours.trim());

    if (!Number.isFinite(fxRate) || fxRate <= 0) {
      setConfigError('汇率请填写大于 0 的数字。');
      return;
    }
    if (!Number.isFinite(markupPercent) || markupPercent < -50 || markupPercent > 500) {
      setConfigError('默认利润率请填写合理百分比（如 1.5）。');
      return;
    }
    if (!Number.isInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > 6) {
      setConfigError('报价小数位请填写 0 到 6 之间的整数。');
      return;
    }
    if (!Number.isFinite(colleagueWindowHours) || colleagueWindowHours < 0 || colleagueWindowHours > 720) {
      setConfigError('防撞单小时数请填写 0 到 720 之间的数字。');
      return;
    }

    setSavingConfig(true);
    setConfigError('');
    try {
      const {company: nextConfig} = await patchKbCompanyConfig(company.id, {
        pricingConfig: {
          fxRate,
          defaultMarkupRate: Number((markupPercent / 100).toFixed(6)),
          decimalPlaces,
          defaultIncoterms: configDraft.defaultIncoterms.trim() || DEFAULT_KB_PRICING_CONFIG.defaultIncoterms,
        },
        guardConfig: {
          colleagueWindowHours: Math.round(colleagueWindowHours),
          colleagueNames: splitListText(configDraft.colleagueNames),
          banTerms: splitListText(configDraft.banTerms),
        },
      });
      setWorkspace(prev => (prev ? {...prev, company: nextConfig} : prev));
      setConfigDraft(configToDraft(nextConfig));
      notify('报价公式与防撞单设置已保存');
    } catch (err) {
      setConfigError(readableError(err instanceof Error ? err.message : '', '保存设置未成功，修改内容已保留，请重试。'));
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSaveEntry = async (input: KbEntryWriteInput, entryId?: string) => {
    if (entryId) {
      const {entry, company: nextConfig} = await updateKbEntry(company.id, entryId, input);
      setWorkspace(prev =>
        prev
          ? {...prev, company: nextConfig, entries: prev.entries.map(item => (item.id === entry.id ? entry : item))}
          : prev,
      );
      notify(entry.kind === 'rule' ? '业务红线已更新' : '市场问答已更新');
    } else {
      const {entry, company: nextConfig} = await createKbEntry(company.id, input);
      setWorkspace(prev => (prev ? {...prev, company: nextConfig, entries: [entry, ...prev.entries]} : prev));
      notify(entry.kind === 'rule' ? '已新增一条业务红线' : '已新增一条市场问答');
    }
  };

  const handleToggleEntryStatus = async (entry: KbEntry) => {
    const nextStatus = entry.status === 'active' ? 'deprecated' : 'active';
    setTogglingEntryId(entry.id);
    try {
      const {entry: updated, company: nextConfig} = await updateKbEntry(company.id, entry.id, {status: nextStatus});
      setWorkspace(prev =>
        prev
          ? {...prev, company: nextConfig, entries: prev.entries.map(item => (item.id === updated.id ? updated : item))}
          : prev,
      );
      notify(nextStatus === 'deprecated' ? '已标记为废弃，不再作为现行口径' : '已恢复生效');
    } catch (err) {
      notify({
        text: readableError(err instanceof Error ? err.message : '', '状态切换未成功，请重试。'),
        kind: 'error',
      });
    } finally {
      setTogglingEntryId(null);
    }
  };

  const handleSaveQuote = async (input: KbQuoteWriteInput, quoteId?: string) => {
    if (quoteId) {
      const {quote, company: nextConfig} = await updateKbQuote(company.id, quoteId, input);
      setWorkspace(prev =>
        prev
          ? {...prev, company: nextConfig, quotes: prev.quotes.map(item => (item.id === quote.id ? quote : item))}
          : prev,
      );
      notify('产品报价已更新');
    } else {
      const {quote, company: nextConfig} = await createKbQuote(company.id, input);
      setWorkspace(prev => (prev ? {...prev, company: nextConfig, quotes: [quote, ...prev.quotes]} : prev));
      notify('已新增一条产品报价');
    }
  };

  const handleSaveAsset = async (input: KbAssetWriteInput, assetId?: string) => {
    if (assetId) {
      const {asset, company: nextConfig} = await updateKbAsset(company.id, assetId, input);
      setWorkspace(prev =>
        prev
          ? {...prev, company: nextConfig, assets: prev.assets.map(item => (item.id === asset.id ? asset : item))}
          : prev,
      );
      notify('素材权限已更新');
    } else {
      const {asset, company: nextConfig} = await createKbAsset(company.id, input);
      mergeAssetIntoState(asset, nextConfig);
      notify('已登记素材');
    }
  };

  const handleSaveAssetsBatch = async (inputs: KbAssetWriteInput[]) => {
    const {assets: saved, company: nextConfig} = await createKbAssetsBatch(company.id, inputs);
    setWorkspace(prev => {
      if (!prev) return prev;
      const merged = new Map<string, KbAsset>();
      for (const item of saved) merged.set(item.id, item);
      for (const item of prev.assets) {
        if (!merged.has(item.id)) merged.set(item.id, item);
      }
      return {...prev, company: nextConfig, assets: [...merged.values()]};
    });
    notify(saved.length === 1 ? '已登记素材' : `已登记 ${saved.length} 份素材`);
  };

  const handleUploadImage = async (payload: {
    filename: string;
    relativePath: string;
    dataUrl: string;
    sendPolicy: KbAssetPolicy;
    cautionNote?: string;
  }) => {
    const res = await uploadKbImageAsset(company.id, payload);
    mergeAssetIntoState(res.asset, res.company);
    return res.asset;
  };

  const handleRegisterMetadataAsset = async (payload: {
    filename: string;
    relativePath: string;
    sendPolicy: KbAssetPolicy;
    cautionNote?: string;
  }) => {
    const res = await createKbAsset(company.id, {
      ...payload,
      assetHash: null,
    });
    mergeAssetIntoState(res.asset, res.company);
    return res.asset;
  };

  const handleToggleAssetPolicy = async (asset: KbAsset) => {
    const nextPolicy: KbAssetPolicy = asset.sendPolicy === 'allow' ? 'forbidden' : 'allow';
    setTogglingAssetId(asset.id);
    try {
      const {asset: updated, company: nextConfig} = await updateKbAsset(company.id, asset.id, {sendPolicy: nextPolicy});
      setWorkspace(prev =>
        prev
          ? {...prev, company: nextConfig, assets: prev.assets.map(item => (item.id === updated.id ? updated : item))}
          : prev,
      );
      if (updated.sendPolicy !== nextPolicy) {
        notify({text: '路径含禁发关键词，系统保持禁止外发', kind: 'info'});
      } else {
        notify(nextPolicy === 'allow' ? '已设为对外可发' : '已设为内部禁发');
      }
    } catch (err) {
      notify({
        text: readableError(err instanceof Error ? err.message : '', '切换外发权限未成功，请重试。'),
        kind: 'error',
      });
    } finally {
      setTogglingAssetId(null);
    }
  };

  const handleSyncProducts = async () => {
    if (!canEdit || syncingProducts) return;
    setSyncingProducts(true);
    try {
      const res = await syncKbProducts(company.id);
      setSyncResult(res);
      if (res.revisionBumped) {
        await loadWorkspace(company.id);
        notify(`已同步产品库 SKU（新增 ${res.insertedQuotes}，更新 ${res.updatedQuotes}）`);
      } else {
        notify(
          res.skippedUnassigned > 0
            ? `无新增变化；另有 ${res.skippedUnassigned} 个未指定归属工厂的产品已跳过`
            : '产品库 SKU 已是最新，无需重复写入',
        );
      }
    } catch (err) {
      notify({
        text: readableError(err instanceof Error ? err.message : '', '产品库同步未完成，请重试。'),
        kind: 'error',
      });
    } finally {
      setSyncingProducts(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError('');
    try {
      if (deleteTarget.type === 'entry') {
        const {company: nextConfig} = await deleteKbEntry(company.id, deleteTarget.item.id);
        setWorkspace(prev =>
          prev
            ? {...prev, company: nextConfig, entries: prev.entries.filter(item => item.id !== deleteTarget.item.id)}
            : prev,
        );
        notify('已删除该条目');
      } else if (deleteTarget.type === 'quote') {
        const {company: nextConfig} = await deleteKbQuote(company.id, deleteTarget.item.id);
        setWorkspace(prev =>
          prev
            ? {...prev, company: nextConfig, quotes: prev.quotes.filter(item => item.id !== deleteTarget.item.id)}
            : prev,
        );
        notify('已删除该产品报价');
      } else {
        const {company: nextConfig} = await deleteKbAsset(company.id, deleteTarget.item.id);
        setWorkspace(prev =>
          prev
            ? {...prev, company: nextConfig, assets: prev.assets.filter(item => item.id !== deleteTarget.item.id)}
            : prev,
        );
        notify('已删除该素材记录');
      }
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError(readableError(err instanceof Error ? err.message : '', '删除未成功，请重试。'));
    } finally {
      setDeleting(false);
    }
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      const bundle = await exportKbBundle(company.id);
      await downloadExportBundle(bundle, company.name);
      notify('已导出知识库备份包');
    } catch (err) {
      notify({
        text: readableError(err instanceof Error ? err.message : '', '导出备份未成功，请稍后重试。'),
        kind: 'error',
      });
    } finally {
      setExporting(false);
    }
  };

  const estimatedChars = workspace?.skill.estimatedPrefixTokens ?? 0;
  const budgetChars = workspace?.skill.prefixBudgetTokens ?? 8000;
  const prefixModeLabel = workspace?.skill.prefixMode === 'indexed' ? '按主题召回' : '全量常驻';
  const budgetRatio = budgetChars > 0 ? estimatedChars / budgetChars : 0;

  const externalCount = facts.filter(f => f.status === 'active').length + allowAssets.length;
  const internalCount = rules.filter(r => r.status === 'active').length + quotes.length + forbiddenAssets.length;

  return (
    <div className="page kb-page">
      <header className="page-heading kb-heading">
        <div className="kb-heading-left">
          <LinearBookIcon size={16} />
          <h1>
            知识库
            <HelpTip text="按当前公司维护对外业务知识、产品素材、内部报价底线与风控红线。" />
          </h1>
          <span className="kb-company-tag" title={`当前公司：${company.name}`}>
            {company.name}
          </span>
        </div>

        <div className="kb-heading-right">
          {workspace && (
            <div className="kb-status-summary" aria-label="知识库缓存状态">
              <span className="kb-status-item">{prefixModeLabel}</span>
              <span className="kb-muted-dot" aria-hidden="true">·</span>
              <span className={`kb-status-item kb-num${budgetRatio >= 0.9 ? ' is-warn' : ''}`}>
                {estimatedChars.toLocaleString('zh-CN')} / {budgetChars.toLocaleString('zh-CN')} 字
              </span>
            </div>
          )}
          <div className="row-actions">
            <ModulePendingBadge module="kb" onNotify={notify} />
            <Btn disabled={loading || exporting || !workspace} onClick={() => void handleExport()}>
              <LinearExportIcon size={14} />
              {exporting ? '导出中…' : '导出资料'}
            </Btn>
            {!canEdit && <span className="muted">仅管理员可修改</span>}
            {canEdit && (
              <Btn primary disabled={loading || !workspace} onClick={() => setImportOpen(true)}>
                <LinearFolderIcon size={14} />
                导入本地文件夹
              </Btn>
            )}
            <ShellRightPanelToggle placement="header" />
          </div>
        </div>
      </header>

      {loadError && (
        <div className="kb-load-error" role="alert">
          <div className="kb-load-error-text">
            <WarningCircle size={18} weight="fill" aria-hidden="true" />
            <span>{loadError}</span>
          </div>
          <Btn onClick={() => void loadWorkspace(company.id)}>重新加载</Btn>
        </div>
      )}

      {loading && !workspace ? (
        <section className="kb-surface kb-loading-state" role="status">
          <p>正在读取“{company.name}”的知识库…</p>
        </section>
      ) : workspace ? (
        <div className="kb-workbench-grid">
          <section className="kb-surface">
            <div className="kb-tabbar" role="tablist" aria-label="知识库分级视图">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'external'}
                className={`kb-tab${tab === 'external' ? ' is-active' : ''}`}
                onClick={() => {
                  tabTouchedRef.current = true;
                  setTab('external');
                }}
              >
                <span className="kb-tab-dot is-ok" aria-hidden="true" />
                <span>对外业务知识与产品素材</span>
                <span className="kb-tab-count kb-num">{externalCount}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'internal'}
                className={`kb-tab${tab === 'internal' ? ' is-active' : ''}`}
                onClick={() => {
                  tabTouchedRef.current = true;
                  setTab('internal');
                }}
              >
                <span className="kb-tab-dot is-danger" aria-hidden="true" />
                <span>内部报价底线与风控红线</span>
                <span className="kb-tab-count kb-num">{internalCount}</span>
              </button>
            </div>

            {tab === 'external' && (
              <KbExternalTab
                canEdit={canEdit}
                pricingConfig={pricingConfig}
                facts={facts}
                quotes={quotes}
                allowAssets={allowAssets}
                allAssets={assets}
                syncingProducts={syncingProducts}
                syncResult={syncResult}
                togglingEntryId={togglingEntryId}
                togglingAssetId={togglingAssetId}
                onSyncProducts={handleSyncProducts}
                onOpenEditor={setEditorTarget}
                onOpenImport={() => setImportOpen(true)}
                onToggleEntryStatus={handleToggleEntryStatus}
                onToggleAssetPolicy={handleToggleAssetPolicy}
                onUploadImage={handleUploadImage}
                onRegisterMetadataAsset={handleRegisterMetadataAsset}
                onDeleteEntry={entry => {
                  setDeleteError('');
                  setDeleteTarget({type: 'entry', item: entry});
                }}
                onDeleteAsset={asset => {
                  setDeleteError('');
                  setDeleteTarget({type: 'asset', item: asset});
                }}
              />
            )}

            {tab === 'internal' && (
              <KbInternalTab
                canEdit={canEdit}
                pricingConfig={pricingConfig}
                guardConfig={guardConfig}
                configDraft={configDraft}
                savedConfigDraft={savedConfigDraft}
                configDirty={configDirty}
                settingsOpen={settingsOpen}
                savingConfig={savingConfig}
                configError={configError}
                rules={rules}
                quotes={quotes}
                forbiddenAssets={forbiddenAssets}
                syncingProducts={syncingProducts}
                togglingEntryId={togglingEntryId}
                togglingAssetId={togglingAssetId}
                onToggleSettings={() => setSettingsOpen(open => !open)}
                onChangeConfigDraft={setConfigDraft}
                onRevertConfig={() => {
                  if (savedConfigDraft) setConfigDraft(savedConfigDraft);
                  setConfigError('');
                }}
                onSaveConfig={handleSaveConfig}
                onSyncProducts={handleSyncProducts}
                onOpenEditor={setEditorTarget}
                onOpenImport={() => setImportOpen(true)}
                onToggleEntryStatus={handleToggleEntryStatus}
                onToggleAssetPolicy={handleToggleAssetPolicy}
                onDeleteEntry={entry => {
                  setDeleteError('');
                  setDeleteTarget({type: 'entry', item: entry});
                }}
                onDeleteQuote={quote => {
                  setDeleteError('');
                  setDeleteTarget({type: 'quote', item: quote});
                }}
                onDeleteAsset={asset => {
                  setDeleteError('');
                  setDeleteTarget({type: 'asset', item: asset});
                }}
              />
            )}
          </section>

          <KbRecallTestPanel companyId={company.id} canEdit={canEdit} />
        </div>
      ) : null}

      {editorTarget && (
        <KbEntryEditor
          target={editorTarget}
          pricingConfig={pricingConfig}
          existingTopics={allTopics}
          onClose={() => setEditorTarget(null)}
          onSaveEntry={handleSaveEntry}
          onSaveQuote={handleSaveQuote}
          onSaveAsset={handleSaveAsset}
          onSaveAssetsBatch={handleSaveAssetsBatch}
        />
      )}

      {importOpen && (
        <KbFolderImportModal
          companyId={company.id}
          companyName={company.name}
          onClose={() => setImportOpen(false)}
          onApplied={(nextWorkspace, summaryText) => {
            setWorkspace(nextWorkspace);
            setConfigDraft(configToDraft(nextWorkspace.company));
            notify(summaryText);
          }}
        />
      )}

      {deleteTarget && (
        <Modal
          title="确认删除"
          subtitle={
            deleteTarget.type === 'entry'
              ? `删除后将无法恢复：“${deleteTarget.item.title}”。如只需停用，建议改为“废弃”。`
              : deleteTarget.type === 'quote'
                ? `删除后将从报价表中移除：${deleteTarget.item.brand} ${deleteTarget.item.model}。`
                : `删除后将从素材清单中移除：${deleteTarget.item.filename}。`
          }
          onClose={() => {
            if (!deleting) {
              setDeleteTarget(null);
              setDeleteError('');
            }
          }}
          closeDisabled={deleting}
        >
          {deleteError && (
            <div className="kb-inline-error" role="alert">
              <WarningCircle size={16} weight="fill" aria-hidden="true" />
              <span>{deleteError}</span>
            </div>
          )}
          <div className="modal-actions">
            <Btn onClick={() => setDeleteTarget(null)} disabled={deleting}>
              取消
            </Btn>
            <Btn danger disabled={deleting} onClick={() => void handleConfirmDelete()}>
              {deleting ? '删除中…' : '确认删除'}
            </Btn>
          </div>
        </Modal>
      )}
    </div>
  );
}

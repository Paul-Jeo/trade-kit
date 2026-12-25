import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ArrowCounterClockwise,
  CaretDown,
  CaretRight,
  DownloadSimple,
  FolderOpen,
  LockSimple,
  MagnifyingGlass,
  PencilSimple,
  Plus,
  Prohibit,
  Trash,
  WarningCircle,
} from '@phosphor-icons/react';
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
  type KbFormulaMode,
  type KbQuoteRow,
  type KbQuoteWriteInput,
  type KbStockStatus,
  type KbWorkspaceResponse,
} from '../kb-types';
import {useSession} from '../shared/Accounts';
import {isBotInternalSurfaceAllowed} from '../shared/bot-orchestration-state';
import {BotQuickActionModal} from '../shared/BotQuickActionModal';
import {useCompany} from '../shared/current-company';
import {ModulePendingBadge} from '../shared/ModulePendingBadge';
import {usePresentationMode} from '../shared/presentation-mode';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {useStore} from '../shared/store-context';
import {useUnsavedChanges} from '../shared/UnsavedChanges';
import {Btn, Empty, HelpTip, IconBtn, Modal, preventImeSubmit} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  computeQuotePreviewUsd,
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
  updateKbAsset,
  updateKbEntry,
  updateKbQuote,
} from './kb-client';
import {KbEntryEditor, type KbEditorTarget} from './KbEntryEditor';
import {KbFolderImportModal} from './KbFolderImportModal';

type KbTab = 'rules' | 'quotes' | 'facts' | 'assets';

type ConfigDraft = {
  fxRate: string;
  markupPercent: string;
  decimalPlaces: string;
  defaultIncoterms: string;
  colleagueWindowHours: string;
  colleagueNames: string;
  banTerms: string;
};

type DeleteTarget =
  | {type: 'entry'; item: KbEntry}
  | {type: 'quote'; item: KbQuoteRow}
  | {type: 'asset'; item: KbAsset};

const FORMULA_LABELS: Record<KbFormulaMode, string> = {
  markup: '成本加成',
  direct_fx: '直除汇率',
  fixed_usd: '固定美元',
};

const STOCK_META: Record<KbStockStatus, {label: string; tone: 'is-ok' | 'is-warn' | 'is-danger' | 'is-muted'}> = {
  in_stock: {label: '有货', tone: 'is-ok'},
  check_required: {label: '需核实', tone: 'is-warn'},
  restricted: {label: '禁售', tone: 'is-danger'},
  out: {label: '缺货', tone: 'is-muted'},
};

const POLICY_META: Record<KbAssetPolicy, {label: string; tone: 'is-ok' | 'is-danger'}> = {
  allow: {label: '允许外发', tone: 'is-ok'},
  forbidden: {label: '禁止外发', tone: 'is-danger'},
};

function configToDraft(config: KbCompanyConfig): ConfigDraft {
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

function sameDraft(a: ConfigDraft, b: ConfigDraft): boolean {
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

function formatCostPrice(row: KbQuoteRow): string {
  if (row.costPrice === null || !Number.isFinite(row.costPrice)) return '—';
  const currency = (row.costCurrency || 'CNY').toUpperCase();
  const prefix = currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : `${currency} `;
  return `${prefix}${row.costPrice}`;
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
  const {notify} = useStore();
  const {clientMode} = usePresentationMode();
  const {openAccess, user} = useSession();
  const canBotQuickAction = user.role === 'admin' && isBotInternalSurfaceAllowed({clientMode, openAccess});
  const [quickActionEntry, setQuickActionEntry] = useState<KbEntry | null>(null);

  const [workspace, setWorkspace] = useState<KbWorkspaceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [tab, setTab] = useState<KbTab>('rules');

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [configDraft, setConfigDraft] = useState<ConfigDraft | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [configError, setConfigError] = useState('');

  const [ruleQuery, setRuleQuery] = useState('');
  const [showDeprecatedRules, setShowDeprecatedRules] = useState(false);

  const [quoteQuery, setQuoteQuery] = useState('');
  const [quoteStatusFilter, setQuoteStatusFilter] = useState<'all' | KbStockStatus>('all');

  const [factQuery, setFactQuery] = useState('');
  const [factTopicFilter, setFactTopicFilter] = useState('all');
  const [showDeprecatedFacts, setShowDeprecatedFacts] = useState(false);

  const [assetQuery, setAssetQuery] = useState('');
  const [assetPolicyFilter, setAssetPolicyFilter] = useState<'all' | KbAssetPolicy>('all');

  const [editorTarget, setEditorTarget] = useState<KbEditorTarget | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [exporting, setExporting] = useState(false);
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
    setWorkspace(null);
    setConfigDraft(null);
    setSettingsOpen(false);
    setEditorTarget(null);
    setImportOpen(false);
    setDeleteTarget(null);
    setRuleQuery('');
    setQuoteQuery('');
    setFactQuery('');
    setFactTopicFilter('all');
    setAssetQuery('');
    setAssetPolicyFilter('all');
    setQuoteStatusFilter('all');
    void loadWorkspace(company.id);
    return () => {
      activeAbortRef.current?.abort();
    };
  }, [company.id, loadWorkspace]);

  const pricingConfig = workspace?.company.pricingConfig ?? DEFAULT_KB_PRICING_CONFIG;
  const guardConfig = workspace?.company.guardConfig ?? DEFAULT_KB_GUARD_CONFIG;

  const rules = useMemo(
    () => (workspace?.entries ?? []).filter(entry => entry.kind === 'rule'),
    [workspace],
  );
  const facts = useMemo(
    () => (workspace?.entries ?? []).filter(entry => entry.kind === 'fact'),
    [workspace],
  );
  const quotes = workspace?.quotes ?? [];
  const assets = workspace?.assets ?? [];

  const allTopics = useMemo(() => {
    const set = new Set<string>();
    for (const entry of workspace?.entries ?? []) {
      if (entry.topic.trim()) set.add(entry.topic.trim());
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [workspace]);

  const factTopics = useMemo(() => {
    const set = new Set<string>();
    for (const entry of facts) {
      if (entry.topic.trim()) set.add(entry.topic.trim());
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [facts]);

  const filteredRules = useMemo(() => {
    const words = ruleQuery.trim().toLowerCase();
    return rules
      .filter(entry => {
        if (!showDeprecatedRules && entry.status === 'deprecated') return false;
        if (!words) return true;
        return [entry.title, entry.topic, entry.content, entry.searchAliases, entry.sourceRef]
          .join(' ')
          .toLowerCase()
          .includes(words);
      })
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
        if (b.priority !== a.priority) return b.priority - a.priority;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
  }, [rules, ruleQuery, showDeprecatedRules]);

  const filteredQuotes = useMemo(() => {
    const words = quoteQuery.trim().toLowerCase();
    return quotes.filter(row => {
      if (quoteStatusFilter !== 'all' && row.stockStatus !== quoteStatusFilter) return false;
      if (!words) return true;
      return [row.brand, row.model, row.spec, row.category, row.restrictions, row.searchAliases, row.sourceRef]
        .join(' ')
        .toLowerCase()
        .includes(words);
    });
  }, [quotes, quoteQuery, quoteStatusFilter]);

  const filteredFacts = useMemo(() => {
    const words = factQuery.trim().toLowerCase();
    return facts
      .filter(entry => {
        if (!showDeprecatedFacts && entry.status === 'deprecated') return false;
        if (factTopicFilter !== 'all' && entry.topic !== factTopicFilter) return false;
        if (!words) return true;
        return [entry.title, entry.topic, entry.content, entry.searchAliases, entry.sourceRef]
          .join(' ')
          .toLowerCase()
          .includes(words);
      })
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
        if (b.priority !== a.priority) return b.priority - a.priority;
        return b.updatedAt.localeCompare(a.updatedAt);
      });
  }, [facts, factQuery, factTopicFilter, showDeprecatedFacts]);

  const groupedFacts = useMemo(() => {
    const map = new Map<string, KbEntry[]>();
    for (const item of filteredFacts) {
      const key = item.topic.trim() || '未分类';
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh-CN'));
  }, [filteredFacts]);

  const filteredAssets = useMemo(() => {
    const words = assetQuery.trim().toLowerCase();
    return assets
      .filter(asset => {
        if (assetPolicyFilter !== 'all' && asset.sendPolicy !== assetPolicyFilter) return false;
        if (!words) return true;
        return [asset.filename, asset.relativePath, asset.title, asset.useCase, asset.cautionNote]
          .join(' ')
          .toLowerCase()
          .includes(words);
      })
      .sort((a, b) => {
        const order: Record<KbAssetPolicy, number> = {forbidden: 0, allow: 1};
        if (order[a.sendPolicy] !== order[b.sendPolicy]) return order[a.sendPolicy] - order[b.sendPolicy];
        return a.filename.localeCompare(b.filename, 'zh-CN');
      });
  }, [assets, assetQuery, assetPolicyFilter]);

  const handleSaveConfig = async () => {
    if (!configDraft || !workspace) return;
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
      setWorkspace(prev => {
        if (!prev) return prev;
        const merged = new Map<string, KbAsset>([[asset.id, asset]]);
        for (const item of prev.assets) {
          if (!merged.has(item.id)) merged.set(item.id, item);
        }
        return {...prev, company: nextConfig, assets: [...merged.values()]};
      });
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
        notify(nextPolicy === 'allow' ? '已设为允许外发' : '已设为禁止外发');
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

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError('');
    try {
      if (deleteTarget.type === 'entry') {
        const {company: nextConfig} = await deleteKbEntry(company.id, deleteTarget.item.id);
        setWorkspace(prev =>
          prev
            ? {
                ...prev,
                company: nextConfig,
                entries: prev.entries.filter(item => item.id !== deleteTarget.item.id),
              }
            : prev,
        );
        notify('已删除该条目');
      } else if (deleteTarget.type === 'quote') {
        const {company: nextConfig} = await deleteKbQuote(company.id, deleteTarget.item.id);
        setWorkspace(prev =>
          prev
            ? {
                ...prev,
                company: nextConfig,
                quotes: prev.quotes.filter(item => item.id !== deleteTarget.item.id),
              }
            : prev,
        );
        notify('已删除该产品报价');
      } else {
        const {company: nextConfig} = await deleteKbAsset(company.id, deleteTarget.item.id);
        setWorkspace(prev =>
          prev
            ? {
                ...prev,
                company: nextConfig,
                assets: prev.assets.filter(item => item.id !== deleteTarget.item.id),
              }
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

  return (
    <div className="page kb-page">
      <header className="page-heading kb-heading">
        <div className="kb-heading-left">
          <h1>
            知识库
            <HelpTip text="按当前公司独立维护业务红线、产品报价、市场问答与外发素材；对外展示模式会自动隐藏。" />
          </h1>
          <span className="kb-company-tag" title={`当前公司：${company.name}`}>
            {company.name}
          </span>
        </div>

        <div className="kb-heading-right">
          {workspace && (
            <div className="kb-status-summary" aria-label="知识库缓存状态">
              <span className="kb-status-item">缓存模式：{prefixModeLabel}</span>
              <span className="kb-muted-dot" aria-hidden="true">·</span>
              <span className={`kb-status-item kb-num${budgetRatio >= 0.9 ? ' is-warn' : ''}`}>
                约 {estimatedChars.toLocaleString('zh-CN')} / {budgetChars.toLocaleString('zh-CN')} 字
              </span>
            </div>
          )}
          <div className="row-actions">
            <ModulePendingBadge module="kb" onNotify={notify}/>
            <Btn disabled={loading || exporting || !workspace} onClick={() => void handleExport()}>
              <DownloadSimple size={15} aria-hidden="true" />
              {exporting ? '导出中…' : '导出资料'}
            </Btn>
            {tab !== 'assets' && (
              <Btn primary disabled={loading} onClick={() => setImportOpen(true)}>
                <FolderOpen size={15} aria-hidden="true" />
                导入本地文件夹
              </Btn>
            )}
            <ShellRightPanelToggle placement="header"/>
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
        <section className="kb-surface">
          <div className="kb-tabbar" role="tablist" aria-label="知识库分类">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'rules'}
              className={`kb-tab${tab === 'rules' ? ' is-active' : ''}`}
              onClick={() => setTab('rules')}
            >
              <span>业务红线</span>
              <span className="kb-tab-count kb-num">{rules.filter(r => r.status === 'active').length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'quotes'}
              className={`kb-tab${tab === 'quotes' ? ' is-active' : ''}`}
              onClick={() => setTab('quotes')}
            >
              <span>产品与报价表</span>
              <span className="kb-tab-count kb-num">{quotes.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'facts'}
              className={`kb-tab${tab === 'facts' ? ' is-active' : ''}`}
              onClick={() => setTab('facts')}
            >
              <span>市场与问答</span>
              <span className="kb-tab-count kb-num">{facts.filter(f => f.status === 'active').length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'assets'}
              className={`kb-tab${tab === 'assets' ? ' is-active' : ''}`}
              onClick={() => setTab('assets')}
            >
              <span>素材与防误发</span>
              <span className="kb-tab-count kb-num">{assets.length}</span>
            </button>
          </div>

          {tab === 'rules' && configDraft && (
            <div className="kb-tabpanel" role="tabpanel" aria-label="业务红线">
              <div className="kb-settings-strip">
                <button
                  type="button"
                  className="kb-settings-toggle"
                  aria-expanded={settingsOpen}
                  onClick={() => setSettingsOpen(open => !open)}
                >
                  <span className="kb-settings-toggle-left">
                    {settingsOpen ? <CaretDown size={14} aria-hidden="true" /> : <CaretRight size={14} aria-hidden="true" />}
                    <strong>报价公式与防撞单设置</strong>
                    {configDirty && <span className="kb-pill is-warn">有未保存修改</span>}
                  </span>
                  <span className="kb-settings-summary kb-num">
                    汇率 {pricingConfig.fxRate} · 加成 {(pricingConfig.defaultMarkupRate * 100).toFixed(1)}% ·{' '}
                    {pricingConfig.decimalPlaces} 位小数 · {pricingConfig.defaultIncoterms} · 防撞单{' '}
                    {guardConfig.colleagueWindowHours}h
                  </span>
                </button>

                {settingsOpen && (
                  <form
                    className="kb-settings-form"
                    onKeyDown={preventImeSubmit}
                    onSubmit={e => {
                      e.preventDefault();
                      void handleSaveConfig();
                    }}
                  >
                    {configError && (
                      <div className="kb-inline-error" role="alert">
                        <WarningCircle size={15} weight="fill" aria-hidden="true" />
                        <span>{configError}</span>
                      </div>
                    )}

                    <div className="kb-settings-grid">
                      <label className="form-field">
                        <span>参考汇率（CNY / USD）</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={configDraft.fxRate}
                          onChange={e => setConfigDraft({...configDraft, fxRate: e.target.value})}
                        />
                      </label>
                      <label className="form-field">
                        <span>默认利润率（%）</span>
                        <input
                          type="text"
                          inputMode="decimal"
                          value={configDraft.markupPercent}
                          onChange={e => setConfigDraft({...configDraft, markupPercent: e.target.value})}
                        />
                      </label>
                      <label className="form-field">
                        <span>报价小数位</span>
                        <input
                          type="number"
                          min={0}
                          max={6}
                          inputMode="numeric"
                          value={configDraft.decimalPlaces}
                          onChange={e => setConfigDraft({...configDraft, decimalPlaces: e.target.value})}
                        />
                      </label>
                      <label className="form-field">
                        <span>默认贸易条款</span>
                        <input
                          value={configDraft.defaultIncoterms}
                          onChange={e => setConfigDraft({...configDraft, defaultIncoterms: e.target.value})}
                          placeholder="FOB China"
                        />
                      </label>
                      <label className="form-field">
                        <span>同事防撞单（小时）</span>
                        <input
                          type="number"
                          min={0}
                          max={720}
                          inputMode="numeric"
                          value={configDraft.colleagueWindowHours}
                          onChange={e => setConfigDraft({...configDraft, colleagueWindowHours: e.target.value})}
                        />
                      </label>
                      <label className="form-field kb-settings-wide">
                        <span>同事姓名列表（逗号分隔）</span>
                        <input
                          value={configDraft.colleagueNames}
                          onChange={e => setConfigDraft({...configDraft, colleagueNames: e.target.value})}
                          placeholder="例如：张伟, 李敏"
                        />
                      </label>
                      <label className="form-field kb-settings-wide">
                        <span>对外禁用词（逗号分隔）</span>
                        <input
                          value={configDraft.banTerms}
                          onChange={e => setConfigDraft({...configDraft, banTerms: e.target.value})}
                          placeholder="例如：成本底价, 内部出厂价"
                        />
                      </label>
                    </div>

                    <div className="kb-settings-actions">
                      {configDirty && savedConfigDraft && (
                        <Btn
                          quiet
                          disabled={savingConfig}
                          onClick={() => {
                            setConfigDraft(savedConfigDraft);
                            setConfigError('');
                          }}
                        >
                          撤销修改
                        </Btn>
                      )}
                      <Btn type="submit" disabled={savingConfig || !configDirty}>
                        {savingConfig ? '保存中…' : '保存规则设置'}
                      </Btn>
                    </div>
                  </form>
                )}
              </div>

              <div className="kb-toolbar">
                <div className="kb-toolbar-left">
                  <label className="library-search kb-search">
                    <MagnifyingGlass size={15} aria-hidden="true" />
                    <input
                      type="search"
                      value={ruleQuery}
                      onChange={e => setRuleQuery(e.target.value)}
                      placeholder="搜红线标题、主题或正文…"
                      aria-label="搜索业务红线"
                    />
                  </label>
                  <label className="kb-check-inline">
                    <input
                      type="checkbox"
                      checked={showDeprecatedRules}
                      onChange={e => setShowDeprecatedRules(e.target.checked)}
                    />
                    <span>显示已废弃</span>
                  </label>
                </div>
                <div className="kb-toolbar-right">
                  <span className="kb-count-pill kb-num">{filteredRules.length} 条</span>
                  <Btn onClick={() => setEditorTarget({type: 'entry', kind: 'rule'})}>
                    <Plus size={15} aria-hidden="true" />
                    新增红线
                  </Btn>
                </div>
              </div>

              {!rules.length ? (
                <Empty title="还没有录入业务红线">
                  <p>把报价底线、禁发规定和同事防撞单要求记在这里，或直接导入本地资料文件夹。</p>
                  <div className="row-actions kb-empty-actions">
                    <Btn onClick={() => setEditorTarget({type: 'entry', kind: 'rule'})}>新增红线</Btn>
                    <Btn onClick={() => setImportOpen(true)}>导入本地文件夹</Btn>
                  </div>
                </Empty>
              ) : !filteredRules.length ? (
                <Empty title="没有符合条件的业务红线">
                  <Btn
                    onClick={() => {
                      setRuleQuery('');
                      setShowDeprecatedRules(true);
                    }}
                  >
                    重置筛选
                  </Btn>
                </Empty>
              ) : (
                <ul className="kb-entry-list">
                  {filteredRules.map(entry => (
                    <EntryRow
                      key={entry.id}
                      entry={entry}
                      toggling={togglingEntryId === entry.id}
                      onEdit={() => setEditorTarget({type: 'entry', kind: 'rule', existing: entry})}
                      onQuickAction={canBotQuickAction && entry.status === 'active' ? () => setQuickActionEntry(entry) : undefined}
                      onToggleStatus={() => void handleToggleEntryStatus(entry)}
                      onDelete={() => {
                        setDeleteError('');
                        setDeleteTarget({type: 'entry', item: entry});
                      }}
                    />
                  ))}
                </ul>
              )}
            </div>
          )}

          {tab === 'quotes' && (
            <div className="kb-tabpanel" role="tabpanel" aria-label="产品与报价表">
              <div className="kb-caution-strip" role="note">
                <LockSimple size={14} aria-hidden="true" />
                <span>内部成本仅用于核算报价，绝不直接向客户发送。</span>
              </div>

              <div className="kb-toolbar">
                <div className="kb-toolbar-left">
                  <label className="library-search kb-search">
                    <MagnifyingGlass size={15} aria-hidden="true" />
                    <input
                      type="search"
                      value={quoteQuery}
                      onChange={e => setQuoteQuery(e.target.value)}
                      placeholder="搜品牌、型号、规格或别名…"
                      aria-label="搜索产品与报价"
                    />
                  </label>
                  <select
                    className="kb-select-inline"
                    aria-label="按供应状态筛选"
                    value={quoteStatusFilter}
                    onChange={e => setQuoteStatusFilter(e.target.value as 'all' | KbStockStatus)}
                  >
                    <option value="all">全部状态</option>
                    <option value="in_stock">有货</option>
                    <option value="check_required">需核实</option>
                    <option value="restricted">禁售 / 限区</option>
                    <option value="out">缺货</option>
                  </select>
                </div>
                <div className="kb-toolbar-right">
                  <span className="kb-count-pill kb-num">{filteredQuotes.length} 条</span>
                  <Btn onClick={() => setEditorTarget({type: 'quote'})}>
                    <Plus size={15} aria-hidden="true" />
                    新增报价
                  </Btn>
                </div>
              </div>

              {!quotes.length ? (
                <Empty title="还没有产品报价表">
                  <p>可以直接导入本地 Excel / CSV 报价表，也可以先手动添加常推型号。</p>
                  <div className="row-actions kb-empty-actions">
                    <Btn onClick={() => setEditorTarget({type: 'quote'})}>新增报价</Btn>
                    <Btn onClick={() => setImportOpen(true)}>导入本地文件夹</Btn>
                  </div>
                </Empty>
              ) : !filteredQuotes.length ? (
                <Empty title="没有匹配的产品报价">
                  <Btn
                    onClick={() => {
                      setQuoteQuery('');
                      setQuoteStatusFilter('all');
                    }}
                  >
                    清除筛选
                  </Btn>
                </Empty>
              ) : (
                <div className="workbench-table-scroll">
                  <table className="kb-table kb-quote-table">
                    <thead>
                      <tr>
                        <th scope="col">品牌 / 型号</th>
                        <th scope="col">规格与限制</th>
                        <th scope="col">计价方式</th>
                        <th scope="col" className="kb-col-num">
                          内部成本
                        </th>
                        <th scope="col" className="kb-col-num">
                          参考美元价（{pricingConfig.defaultIncoterms || 'FOB'}）
                        </th>
                        <th scope="col">状态</th>
                        <th scope="col" className="kb-col-ops">
                          <span className="visually-hidden">操作</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredQuotes.map(row => {
                        const preview = computeQuotePreviewUsd(row, pricingConfig);
                        const stock = STOCK_META[row.stockStatus] ?? STOCK_META.check_required;
                        return (
                          <tr key={row.id}>
                            <td>
                              <div className="kb-cell-primary">
                                <strong>
                                  {row.brand} · {row.model}
                                </strong>
                                {row.category && <small>{row.category}</small>}
                              </div>
                            </td>
                            <td>
                              <div className="kb-cell-spec">
                                <span>{row.spec || '—'}</span>
                                {row.restrictions && <small className="kb-restriction-note">限制：{row.restrictions}</small>}
                                {row.sourceRef && <small className="kb-source-note">{row.sourceRef}</small>}
                              </div>
                            </td>
                            <td className="kb-cell-nowrap">{FORMULA_LABELS[row.formulaMode] ?? row.formulaMode}</td>
                            <td className="kb-col-num">
                              <div className="kb-num-stack">
                                <span>{formatCostPrice(row)}</span>
                                {row.unit && <small>/{row.unit}</small>}
                              </div>
                            </td>
                            <td className="kb-col-num">
                              <div className="kb-num-stack">
                                <strong className="kb-usd-price">{preview.formattedUsd}</strong>
                                <small>{preview.formulaLabel}</small>
                              </div>
                            </td>
                            <td>
                              <span className={`kb-pill ${stock.tone}`}>{stock.label}</span>
                            </td>
                            <td className="kb-col-ops">
                              <span className="row-actions">
                                <IconBtn
                                  label={`编辑 ${row.brand} ${row.model}`}
                                  onClick={() => setEditorTarget({type: 'quote', existing: row})}
                                >
                                  <PencilSimple size={15} aria-hidden="true" />
                                </IconBtn>
                                <IconBtn
                                  label={`删除 ${row.brand} ${row.model}`}
                                  onClick={() => {
                                    setDeleteError('');
                                    setDeleteTarget({type: 'quote', item: row});
                                  }}
                                >
                                  <Trash size={15} aria-hidden="true" />
                                </IconBtn>
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {tab === 'facts' && (
            <div className="kb-tabpanel" role="tabpanel" aria-label="市场与问答">
              <div className="kb-toolbar">
                <div className="kb-toolbar-left">
                  <select
                    className="kb-select-inline"
                    aria-label="按主题筛选"
                    value={factTopicFilter}
                    onChange={e => setFactTopicFilter(e.target.value)}
                  >
                    <option value="all">全部主题（{factTopics.length}）</option>
                    {factTopics.map(topic => (
                      <option key={topic} value={topic}>
                        {topic}
                      </option>
                    ))}
                  </select>
                  <label className="library-search kb-search">
                    <MagnifyingGlass size={15} aria-hidden="true" />
                    <input
                      type="search"
                      value={factQuery}
                      onChange={e => setFactQuery(e.target.value)}
                      placeholder="搜问答标题、正文或同义词…"
                      aria-label="搜索市场与问答"
                    />
                  </label>
                  <label className="kb-check-inline">
                    <input
                      type="checkbox"
                      checked={showDeprecatedFacts}
                      onChange={e => setShowDeprecatedFacts(e.target.checked)}
                    />
                    <span>显示已废弃</span>
                  </label>
                </div>
                <div className="kb-toolbar-right">
                  <span className="kb-count-pill kb-num">{filteredFacts.length} 条</span>
                  <Btn onClick={() => setEditorTarget({type: 'entry', kind: 'fact'})}>
                    <Plus size={15} aria-hidden="true" />
                    新增问答
                  </Btn>
                </div>
              </div>

              {!facts.length ? (
                <Empty title="还没有市场与常见问答">
                  <p>按主题整理清关要求、认证口径、付款方式和客户常见疑问，团队随时可查。</p>
                  <div className="row-actions kb-empty-actions">
                    <Btn onClick={() => setEditorTarget({type: 'entry', kind: 'fact'})}>新增问答</Btn>
                    <Btn onClick={() => setImportOpen(true)}>导入本地文件夹</Btn>
                  </div>
                </Empty>
              ) : !filteredFacts.length ? (
                <Empty title="没有符合条件的市场与问答">
                  <Btn
                    onClick={() => {
                      setFactQuery('');
                      setFactTopicFilter('all');
                      setShowDeprecatedFacts(true);
                    }}
                  >
                    重置筛选
                  </Btn>
                </Empty>
              ) : (
                <div className="kb-topic-groups">
                  {groupedFacts.map(([topic, items]) => (
                    <section key={topic} className="kb-topic-group">
                      <header className="kb-topic-head">
                        <h3>{topic}</h3>
                        <span className="kb-num">{items.length} 条</span>
                      </header>
                      <ul className="kb-entry-list">
                        {items.map(entry => (
                          <EntryRow
                            key={entry.id}
                            entry={entry}
                            hideTopic
                            toggling={togglingEntryId === entry.id}
                            onEdit={() => setEditorTarget({type: 'entry', kind: 'fact', existing: entry})}
                            onQuickAction={canBotQuickAction && entry.status === 'active' ? () => setQuickActionEntry(entry) : undefined}
                            onToggleStatus={() => void handleToggleEntryStatus(entry)}
                            onDelete={() => {
                              setDeleteError('');
                              setDeleteTarget({type: 'entry', item: entry});
                            }}
                          />
                        ))}
                      </ul>
                    </section>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'assets' && (
            <div className="kb-tabpanel" role="tabpanel" aria-label="素材与防误发">
              <div className="kb-toolbar">
                <div className="kb-toolbar-left">
                  <select
                    className="kb-select-inline"
                    aria-label="按外发权限筛选"
                    value={assetPolicyFilter}
                    onChange={e => setAssetPolicyFilter(e.target.value as 'all' | KbAssetPolicy)}
                  >
                    <option value="all">全部权限</option>
                    <option value="allow">允许外发</option>
                    <option value="forbidden">禁止外发</option>
                  </select>
                  <label className="library-search kb-search">
                    <MagnifyingGlass size={15} aria-hidden="true" />
                    <input
                      type="search"
                      value={assetQuery}
                      onChange={e => setAssetQuery(e.target.value)}
                      placeholder="搜文件名、路径、用途或备注…"
                      aria-label="搜索素材"
                    />
                  </label>
                </div>
                <div className="kb-toolbar-right">
                  <span className="kb-count-pill kb-num">{filteredAssets.length} 份</span>
                  {assets.length > 0 && (
                    <Btn primary onClick={() => setEditorTarget({type: 'asset'})}>
                      <Plus size={15} aria-hidden="true" />
                      登记素材
                    </Btn>
                  )}
                </div>
              </div>

              {!assets.length ? (
                <Empty title="还没有登记素材">
                  <p>支持拖入单个文件、整个文件夹或填写本地路径，按“允许外发 / 禁止外发”管理聊天可发素材。</p>
                  <div className="row-actions kb-empty-actions">
                    <Btn primary onClick={() => setEditorTarget({type: 'asset'})}>
                      <Plus size={15} aria-hidden="true" />
                      登记素材
                    </Btn>
                  </div>
                </Empty>
              ) : !filteredAssets.length ? (
                <Empty title="没有匹配的素材记录">
                  <Btn
                    onClick={() => {
                      setAssetQuery('');
                      setAssetPolicyFilter('all');
                    }}
                  >
                    清除筛选
                  </Btn>
                </Empty>
              ) : (
                <div className="workbench-table-scroll">
                  <table className="kb-table kb-asset-table">
                    <thead>
                      <tr>
                        <th scope="col">文件名与路径</th>
                        <th scope="col">用途说明</th>
                        <th scope="col">外发权限</th>
                        <th scope="col">备注</th>
                        <th scope="col" className="kb-col-ops">
                          <span className="visually-hidden">操作</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredAssets.map(asset => {
                        const policy = POLICY_META[asset.sendPolicy] ?? POLICY_META.forbidden;
                        return (
                          <tr key={asset.id} className={asset.sendPolicy === 'forbidden' ? 'is-forbidden-row' : ''}>
                            <td>
                              <div className="kb-cell-primary">
                                <strong>{asset.title || asset.filename}</strong>
                                <span className="kb-path-mono" title={asset.relativePath || asset.filename}>
                                  {asset.relativePath || asset.filename}
                                </span>
                              </div>
                            </td>
                            <td>{asset.useCase || <span className="muted">—</span>}</td>
                            <td>
                              <button
                                type="button"
                                disabled={togglingAssetId === asset.id}
                                className={`kb-pill kb-pill-toggle ${policy.tone}`}
                                title="点击切换允许 / 禁止外发"
                                onClick={() => void handleToggleAssetPolicy(asset)}
                              >
                                {asset.sendPolicy === 'forbidden' && <Prohibit size={12} aria-hidden="true" />}
                                {policy.label}
                              </button>
                            </td>
                            <td>
                              {asset.cautionNote ? (
                                <span className={asset.sendPolicy === 'forbidden' ? 'kb-caution-danger' : ''}>
                                  {asset.cautionNote}
                                </span>
                              ) : (
                                <span className="muted">—</span>
                              )}
                            </td>
                            <td className="kb-col-ops">
                              <span className="row-actions">
                                <IconBtn
                                  label={`编辑 ${asset.filename}`}
                                  onClick={() => setEditorTarget({type: 'asset', existing: asset})}
                                >
                                  <PencilSimple size={15} aria-hidden="true" />
                                </IconBtn>
                                <IconBtn
                                  label={`删除 ${asset.filename}`}
                                  onClick={() => {
                                    setDeleteError('');
                                    setDeleteTarget({type: 'asset', item: asset});
                                  }}
                                >
                                  <Trash size={15} aria-hidden="true" />
                                </IconBtn>
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>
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

      {quickActionEntry && canBotQuickAction && (
        <BotQuickActionModal
          targetModule="kb"
          objectId={quickActionEntry.id}
          objectLabel={quickActionEntry.title}
          companyId={company.id}
          currentValues={{
            topic: quickActionEntry.topic ?? '',
            searchAliases: quickActionEntry.searchAliases ?? '',
          }}
          onClose={() => setQuickActionEntry(null)}
          onApplied={async () => {
            await loadWorkspace(company.id);
            notify('已通过快捷动作更新知识条目');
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

function EntryRow({
  entry,
  hideTopic = false,
  toggling,
  onEdit,
  onQuickAction,
  onToggleStatus,
  onDelete,
}: {
  entry: KbEntry;
  hideTopic?: boolean;
  toggling: boolean;
  onEdit: () => void;
  onQuickAction?: () => void;
  onToggleStatus: () => void;
  onDelete: () => void;
}) {
  const isDeprecated = entry.status === 'deprecated';
  return (
    <li className={`kb-entry-row${isDeprecated ? ' is-deprecated' : ''}`}>
      <div className="kb-entry-main">
        <div className="kb-entry-head">
          <strong>{entry.title}</strong>
          {!hideTopic && entry.topic && <span className="kb-pill is-neutral">{entry.topic}</span>}
          <span className="kb-priority-tag kb-num" title="优先级，数值越高越优先">
            P{entry.priority}
          </span>
          {isDeprecated && <span className="kb-pill is-muted">已废弃</span>}
        </div>
        <p className="kb-entry-content">{entry.content}</p>
        {(entry.sourceRef || entry.searchAliases) && (
          <div className="kb-entry-meta">
            {entry.sourceRef && <span>来源：{entry.sourceRef}</span>}
            {entry.searchAliases && <span>关键词：{entry.searchAliases}</span>}
          </div>
        )}
      </div>

      <div className="kb-entry-actions">
        {onQuickAction && (
          <Btn quiet onClick={onQuickAction}>
            快捷更新
          </Btn>
        )}
        <Btn quiet onClick={onEdit}>
          编辑
        </Btn>
        <Btn quiet disabled={toggling} onClick={onToggleStatus}>
          {isDeprecated ? (
            <>
              <ArrowCounterClockwise size={14} aria-hidden="true" />
              恢复
            </>
          ) : (
            '废弃'
          )}
        </Btn>
        <IconBtn label={`删除 ${entry.title}`} onClick={onDelete}>
          <Trash size={15} aria-hidden="true" />
        </IconBtn>
      </div>
    </li>
  );
}

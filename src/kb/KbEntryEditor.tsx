import {useEffect, useId, useMemo, useRef, useState, type DragEvent} from 'react';
import {CheckCircle, FilePlus, FolderOpen, Prohibit, UploadSimple, WarningCircle, X} from '@phosphor-icons/react';
import {
  KB_FORBIDDEN_PATH_PATTERN,
  kbAssetPathKey,
  normalizeKbAssetPath,
  type KbAsset,
  type KbAssetPolicy,
  type KbAssetWriteInput,
  type KbEntry,
  type KbEntryKind,
  type KbEntryStatus,
  type KbEntryWriteInput,
  type KbFormulaMode,
  type KbMaterialScope,
  type KbPricingConfig,
  type KbQuoteRow,
  type KbQuoteWriteInput,
  type KbStockStatus,
} from '../kb-types';
import {Btn, IconBtn, Modal, preventImeSubmit} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {splitTagsInput} from './kb-classify';
import {computeQuotePreviewUsd} from './kb-client';
import {extractFilesFromDataTransfer, formatFileSize} from './kb-folder-scanner';

export type KbEditorTarget =
  | {type: 'entry'; kind: KbEntryKind; existing?: KbEntry}
  | {type: 'quote'; existing?: KbQuoteRow}
  | {type: 'asset'; existing?: KbAsset};

type KbEntryEditorProps = {
  target: KbEditorTarget;
  pricingConfig: KbPricingConfig;
  existingTopics: readonly string[];
  onClose: () => void;
  onSaveEntry: (input: KbEntryWriteInput, entryId?: string) => Promise<void>;
  onSaveQuote: (input: KbQuoteWriteInput, quoteId?: string) => Promise<void>;
  onSaveAsset: (input: KbAssetWriteInput, assetId?: string) => Promise<void>;
  onSaveAssetsBatch?: (inputs: KbAssetWriteInput[]) => Promise<void>;
};

export function KbEntryEditor({
  target,
  pricingConfig,
  existingTopics,
  onClose,
  onSaveEntry,
  onSaveQuote,
  onSaveAsset,
  onSaveAssetsBatch,
}: KbEntryEditorProps) {
  if (target.type === 'entry') {
    return (
      <EntryEditorModal
        kind={target.kind}
        existing={target.existing}
        existingTopics={existingTopics}
        onClose={onClose}
        onSave={input => onSaveEntry(input, target.existing?.id)}
      />
    );
  }
  if (target.type === 'quote') {
    return (
      <QuoteEditorModal
        existing={target.existing}
        pricingConfig={pricingConfig}
        onClose={onClose}
        onSave={input => onSaveQuote(input, target.existing?.id)}
      />
    );
  }
  return (
    <AssetEditorModal
      existing={target.existing}
      onClose={onClose}
      onSave={input => onSaveAsset(input, target.existing?.id)}
      onSaveBatch={onSaveAssetsBatch}
    />
  );
}

function EntryEditorModal({
  kind,
  existing,
  existingTopics,
  onClose,
  onSave,
}: {
  kind: KbEntryKind;
  existing?: KbEntry;
  existingTopics: readonly string[];
  onClose: () => void;
  onSave: (input: KbEntryWriteInput) => Promise<void>;
}) {
  const isRule = kind === 'rule';
  const [title, setTitle] = useState(existing?.title ?? '');
  const [topic, setTopic] = useState(existing?.topic ?? (isRule ? '报价与底线' : '市场与常见问答'));
  const [priority, setPriority] = useState(String(existing?.priority ?? (isRule ? 90 : 50)));
  const [status, setStatus] = useState<KbEntryStatus>(existing?.status ?? 'active');
  const [content, setContent] = useState(existing?.content ?? '');
  const [searchAliases, setSearchAliases] = useState(existing?.searchAliases ?? '');
  const [sourceRef, setSourceRef] = useState(existing?.sourceRef ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async () => {
    const cleanTitle = title.trim();
    const cleanTopic = topic.trim();
    const cleanContent = content.trim();
    if (!cleanTitle) {
      setError('请先填写标题。');
      return;
    }
    if (!cleanTopic) {
      setError('请先填写主题分类。');
      return;
    }
    if (!cleanContent) {
      setError('请先填写具体内容。');
      return;
    }
    const parsedPriority = Number(priority);
    const safePriority = Number.isFinite(parsedPriority) ? Math.max(1, Math.min(100, Math.round(parsedPriority))) : 50;

    setSaving(true);
    setError('');
    try {
      await onSave({
        kind,
        topic: cleanTopic,
        title: cleanTitle,
        content: cleanContent,
        searchAliases: searchAliases.trim(),
        priority: safePriority,
        status,
        sourceRef: sourceRef.trim(),
      });
      onClose();
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '保存未成功，已保留草稿，请重试。'));
    } finally {
      setSaving(false);
    }
  };

  const modalTitle = existing
    ? isRule
      ? '编辑业务红线'
      : '编辑市场与问答'
    : isRule
      ? '新增业务红线'
      : '新增市场与问答';

  return (
    <Modal title={modalTitle} onClose={onClose} closeDisabled={saving} wide>
      <form
        className="kb-editor-form"
        onKeyDown={preventImeSubmit}
        onSubmit={e => {
          e.preventDefault();
          void handleSubmit();
        }}
      >
        {error && (
          <div className="kb-inline-error" role="alert">
            <WarningCircle size={16} weight="fill" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <div className="kb-editor-grid">
          <label className="form-field kb-span-2">
            <span>
              标题 <b className="required">*</b>
            </span>
            <input
              aria-required="true"
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder={isRule ? '例如：严禁直接发人民币成本底表' : '例如：越南清关所需常见单证'}
            />
          </label>

          <label className="form-field">
            <span>
              主题分类 <b className="required">*</b>
            </span>
            <input
              aria-required="true"
              list="kb-topic-suggestions"
              value={topic}
              onChange={e => setTopic(e.target.value)}
              placeholder="输入或选择主题"
            />
            {existingTopics.length > 0 && (
              <datalist id="kb-topic-suggestions">
                {existingTopics.map(item => (
                  <option key={item} value={item} />
                ))}
              </datalist>
            )}
          </label>

          <div className="kb-editor-subgrid">
            <label className="form-field">
              <span>优先级 (1-100)</span>
              <input
                type="number"
                min={1}
                max={100}
                inputMode="numeric"
                value={priority}
                onChange={e => setPriority(e.target.value)}
              />
            </label>
            <label className="form-field">
              <span>状态</span>
              <select value={status} onChange={e => setStatus(e.target.value as KbEntryStatus)}>
                <option value="active">生效中</option>
                <option value="deprecated">已废弃</option>
              </select>
            </label>
          </div>

          <label className="form-field kb-span-2">
            <span>
              正文内容 <b className="required">*</b>
            </span>
            <textarea
              aria-required="true"
              rows={6}
              value={content}
              onChange={e => setContent(e.target.value)}
              placeholder="写清适用条件、标准口径或处理方式，一条写清一件事。"
            />
          </label>

          <label className="form-field">
            <span>同义词或关键词</span>
            <input
              value={searchAliases}
              onChange={e => setSearchAliases(e.target.value)}
              placeholder="例如：清关, CO, 原产地证"
            />
          </label>

          <label className="form-field">
            <span>来源说明</span>
            <input
              value={sourceRef}
              onChange={e => setSourceRef(e.target.value)}
              placeholder="例如：业务手册 / 2026-04 晨会确认"
            />
          </label>
        </div>

        <div className="modal-actions">
          <Btn onClick={onClose} disabled={saving}>
            取消
          </Btn>
          <Btn primary type="submit" disabled={saving}>
            {saving ? '保存中…' : existing ? '保存修改' : '确认添加'}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

function QuoteEditorModal({
  existing,
  pricingConfig,
  onClose,
  onSave,
}: {
  existing?: KbQuoteRow;
  pricingConfig: KbPricingConfig;
  onClose: () => void;
  onSave: (input: KbQuoteWriteInput) => Promise<void>;
}) {
  const [brand, setBrand] = useState(existing?.brand ?? '');
  const [model, setModel] = useState(existing?.model ?? '');
  const [spec, setSpec] = useState(existing?.spec ?? '');
  const [category, setCategory] = useState(existing?.category ?? '');
  const [unit, setUnit] = useState(existing?.unit ?? 'W');
  const [costPriceText, setCostPriceText] = useState(
    existing?.costPrice !== null && existing?.costPrice !== undefined ? String(existing.costPrice) : '',
  );
  const [costCurrency, setCostCurrency] = useState(existing?.costCurrency ?? 'CNY');
  const [formulaMode, setFormulaMode] = useState<KbFormulaMode>(existing?.formulaMode ?? 'markup');
  const [stockStatus, setStockStatus] = useState<KbStockStatus>(existing?.stockStatus ?? 'in_stock');
  const [restrictions, setRestrictions] = useState(existing?.restrictions ?? '');
  const [searchAliases, setSearchAliases] = useState(existing?.searchAliases ?? '');
  const [sourceRef, setSourceRef] = useState(existing?.sourceRef ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const trimmedCost = costPriceText.trim();
  const parsedCost = trimmedCost === '' ? null : Number(trimmedCost);
  const preview = computeQuotePreviewUsd(
    {
      costPrice: parsedCost !== null && Number.isFinite(parsedCost) ? parsedCost : null,
      costCurrency,
      formulaMode,
      category,
    },
    pricingConfig,
  );

  const handleSubmit = async () => {
    const cleanBrand = brand.trim();
    const cleanModel = model.trim();
    if (!cleanBrand) {
      setError('请先填写品牌。');
      return;
    }
    if (!cleanModel) {
      setError('请先填写型号。');
      return;
    }
    if (trimmedCost !== '' && (parsedCost === null || !Number.isFinite(parsedCost) || parsedCost < 0)) {
      setError('内部成本请填写大于等于 0 的数字，或留空。');
      return;
    }

    setSaving(true);
    setError('');
    try {
      await onSave({
        brand: cleanBrand,
        model: cleanModel,
        spec: spec.trim(),
        category: category.trim(),
        unit: unit.trim() || '件',
        costPrice: parsedCost,
        costCurrency: costCurrency.trim().toUpperCase() || 'CNY',
        formulaMode,
        stockStatus,
        restrictions: restrictions.trim(),
        searchAliases: searchAliases.trim(),
        sourceRef: sourceRef.trim(),
      });
      onClose();
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '保存未成功，已保留草稿，请重试。'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={existing ? '编辑产品报价' : '新增产品报价'} onClose={onClose} closeDisabled={saving} wide>
      <form
        className="kb-editor-form"
        onKeyDown={preventImeSubmit}
        onSubmit={e => {
          e.preventDefault();
          void handleSubmit();
        }}
      >
        {error && (
          <div className="kb-inline-error" role="alert">
            <WarningCircle size={16} weight="fill" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <div className="kb-editor-grid">
          <label className="form-field">
            <span>
              品牌 <b className="required">*</b>
            </span>
            <input aria-required="true" value={brand} onChange={e => setBrand(e.target.value)} placeholder="例如：晶科 / 隆基" />
          </label>

          <label className="form-field">
            <span>
              型号 <b className="required">*</b>
            </span>
            <input aria-required="true" value={model} onChange={e => setModel(e.target.value)} placeholder="例如：JKM580N-72HL4" />
          </label>

          <label className="form-field kb-span-2">
            <span>规格说明</span>
            <input value={spec} onChange={e => setSpec(e.target.value)} placeholder="例如：580W N型双玻，每托 36 片" />
          </label>

          <label className="form-field">
            <span>产品分类</span>
            <input value={category} onChange={e => setCategory(e.target.value)} placeholder="例如：组件 / 逆变器 / 支架" />
          </label>

          <label className="form-field">
            <span>计价单位</span>
            <input value={unit} onChange={e => setUnit(e.target.value)} placeholder="W / 片 / 台 / 件" />
          </label>

          <label className="form-field">
            <span>内部成本</span>
            <input
              type="text"
              inputMode="decimal"
              value={costPriceText}
              onChange={e => setCostPriceText(e.target.value)}
              placeholder="仅用于核算，绝不直接外发"
            />
          </label>

          <div className="kb-editor-subgrid">
            <label className="form-field">
              <span>成本币种</span>
              <select value={costCurrency} onChange={e => setCostCurrency(e.target.value)}>
                <option value="CNY">CNY 人民币</option>
                <option value="USD">USD 美元</option>
                <option value="EUR">EUR 欧元</option>
              </select>
            </label>
            <label className="form-field">
              <span>计价方式</span>
              <select value={formulaMode} onChange={e => setFormulaMode(e.target.value as KbFormulaMode)}>
                <option value="markup">成本加成</option>
                <option value="direct_fx">直除汇率</option>
                <option value="fixed_usd">固定美元价</option>
              </select>
            </label>
          </div>

          <div className="kb-quote-live-preview kb-span-2" aria-live="polite">
            <div>
              <span className="kb-quote-preview-label">实时试算参考价（{pricingConfig.defaultIncoterms || 'FOB China'}）</span>
              <small className="kb-quote-preview-formula">{preview.formulaLabel}</small>
            </div>
            <strong className="kb-num">{preview.formattedUsd}</strong>
          </div>

          <label className="form-field">
            <span>供应与限售状态</span>
            <select value={stockStatus} onChange={e => setStockStatus(e.target.value as KbStockStatus)}>
              <option value="in_stock">有货</option>
              <option value="check_required">需核实</option>
              <option value="restricted">禁售 / 限区</option>
              <option value="out">缺货</option>
            </select>
          </label>

          <label className="form-field">
            <span>来源说明</span>
            <input value={sourceRef} onChange={e => setSourceRef(e.target.value)} placeholder="例如：2026-04 报价表.xlsx" />
          </label>

          <label className="form-field kb-span-2">
            <span>限售区域或补充限制</span>
            <input value={restrictions} onChange={e => setRestrictions(e.target.value)} placeholder="例如：仅限东南亚，不含欧洲认证" />
          </label>

          <label className="form-field kb-span-2">
            <span>同义词或搜索别名</span>
            <input value={searchAliases} onChange={e => setSearchAliases(e.target.value)} placeholder="例如：580双玻, Tiger Neo" />
          </label>
        </div>

        <div className="modal-actions">
          <Btn onClick={onClose} disabled={saving}>
            取消
          </Btn>
          <Btn primary type="submit" disabled={saving}>
            {saving ? '保存中…' : existing ? '保存修改' : '确认添加'}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

const ASSET_SYSTEM_DIRS = new Set(['.git', 'node_modules', '__macosx', '.svn', '.hg', '.idea', '.vscode']);
const ASSET_SYSTEM_FILES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);
const MAX_BATCH_ASSETS = 200;

type QueuedAssetItem = {
  key: string;
  filename: string;
  relativePath: string;
  sizeBytes?: number;
  sendPolicy: KbAssetPolicy;
  lockedForbidden: boolean;
};

function parseManualAssetPath(rawPath: string): {relativePath: string; filename: string; key: string} {
  const normalized = normalizeKbAssetPath(rawPath);
  if (!normalized) return {relativePath: '', filename: '', key: ''};
  const segments = normalized.split('/').filter(Boolean);
  const filename = segments[segments.length - 1] ?? normalized;
  return {relativePath: normalized, filename, key: kbAssetPathKey(normalized)};
}

function isSystemJunkAsset(path: string, filename: string): boolean {
  const lowerName = filename.toLowerCase();
  if (ASSET_SYSTEM_FILES.has(lowerName) || filename.startsWith('~$') || filename.startsWith('.')) return true;
  const segments = path.replaceAll('\\', '/').split('/').slice(0, -1);
  return segments.some(seg => ASSET_SYSTEM_DIRS.has(seg.toLowerCase()));
}

function readDesktopLocalPath(file: unknown): string {
  try {
    if (typeof window === 'undefined' || !(file instanceof File)) return '';
    const raw = window.tradeKitDesktop?.bot?.getPathForFile?.(file);
    return typeof raw === 'string' ? raw.trim() : '';
  } catch {
    return '';
  }
}

function PolicySegmentedControl({
  value,
  disabled,
  onChange,
}: {
  value: KbAssetPolicy;
  disabled?: boolean;
  onChange: (next: KbAssetPolicy) => void;
}) {
  const groupName = useId();
  return (
    <div className="kb-policy-switch" role="radiogroup" aria-label="外发权限">
      <label className={`kb-policy-opt is-allow${value === 'allow' ? ' is-active' : ''}${disabled ? ' is-disabled' : ''}`}>
        <input
          type="radio"
          name={groupName}
          value="allow"
          checked={value === 'allow'}
          disabled={disabled}
          className="kb-policy-input"
          onChange={() => onChange('allow')}
        />
        <CheckCircle size={15} weight={value === 'allow' ? 'fill' : 'regular'} aria-hidden="true" />
        <span>允许发给客户</span>
      </label>
      <label className={`kb-policy-opt is-forbidden${value === 'forbidden' ? ' is-active' : ''}${disabled ? ' is-disabled' : ''}`}>
        <input
          type="radio"
          name={groupName}
          value="forbidden"
          checked={value === 'forbidden'}
          disabled={disabled}
          className="kb-policy-input"
          onChange={() => onChange('forbidden')}
        />
        <Prohibit size={15} weight={value === 'forbidden' ? 'fill' : 'regular'} aria-hidden="true" />
        <span>禁止发给客户</span>
      </label>
    </div>
  );
}

function AssetEditorModal({
  existing,
  onClose,
  onSave,
  onSaveBatch,
}: {
  existing?: KbAsset;
  onClose: () => void;
  onSave: (input: KbAssetWriteInput) => Promise<void>;
  onSaveBatch?: (inputs: KbAssetWriteInput[]) => Promise<void>;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const [manualPath, setManualPath] = useState(existing?.relativePath || existing?.filename || '');
  const [filename, setFilename] = useState(existing?.filename ?? '');
  const [title, setTitle] = useState(existing?.title ?? '');
  const [sendPolicy, setSendPolicy] = useState<KbAssetPolicy>(existing?.sendPolicy === 'forbidden' ? 'forbidden' : 'allow');
  const [useCase, setUseCase] = useState(existing?.useCase ?? '');
  const [cautionNote, setCautionNote] = useState(existing?.cautionNote ?? '');
  const [materialScope, setMaterialScope] = useState<KbMaterialScope>(existing?.materialScope ?? 'company');
  const [tagsText, setTagsText] = useState((existing?.tags ?? []).join(', '));
  const [queued, setQueued] = useState<QueuedAssetItem[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const input = folderInputRef.current;
    if (!input) return;
    input.setAttribute('webkitdirectory', '');
    input.setAttribute('directory', '');
  }, []);

  const appendFiles = (incoming: Array<{file: {name: string; size?: number; webkitRelativePath?: string}; relativePath?: string}>) => {
    setError('');
    const added: QueuedAssetItem[] = [];
    for (const item of incoming) {
      const desktopPath = readDesktopLocalPath(item.file);
      const rawPath = (desktopPath || item.relativePath || item.file.webkitRelativePath || item.file.name || '').trim();
      const parsed = parseManualAssetPath(rawPath);
      if (!parsed.filename || isSystemJunkAsset(parsed.relativePath, parsed.filename)) continue;
      const lockedForbidden = KB_FORBIDDEN_PATH_PATTERN.test(`${parsed.relativePath}/${parsed.filename}`);
      added.push({
        key: parsed.key,
        filename: parsed.filename,
        relativePath: parsed.relativePath,
        sizeBytes: typeof item.file.size === 'number' ? item.file.size : undefined,
        sendPolicy: lockedForbidden ? 'forbidden' : sendPolicy,
        lockedForbidden,
      });
    }
    if (!added.length) {
      setError('未识别到可登记的文件，请重新拖入文件或文件夹。');
      return;
    }
    setQueued(prev => {
      const map = new Map(prev.map(entry => [entry.key, entry]));
      for (const entry of added) {
        const existingItem = map.get(entry.key);
        if (existingItem) {
          const lockedForbidden = existingItem.lockedForbidden || entry.lockedForbidden;
          const mergedPolicy: KbAssetPolicy =
            lockedForbidden || existingItem.sendPolicy === 'forbidden' || entry.sendPolicy === 'forbidden'
              ? 'forbidden'
              : 'allow';
          map.set(entry.key, {...existingItem, ...entry, lockedForbidden, sendPolicy: mergedPolicy});
        } else {
          map.set(entry.key, entry);
        }
      }
      const merged = [...map.values()];
      if (merged.length > MAX_BATCH_ASSETS) {
        setError(`单次最多登记 ${MAX_BATCH_ASSETS} 份素材，已截取前 ${MAX_BATCH_ASSETS} 份。`);
        return merged.slice(0, MAX_BATCH_ASSETS);
      }
      return merged;
    });
  };

  const handleDrop = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    if (saving) return;
    try {
      const extracted = await extractFilesFromDataTransfer(event.dataTransfer);
      appendFiles(extracted);
    } catch {
      setError('未能读取拖入的文件或文件夹，请改点“选择文件 / 选择文件夹”。');
    }
  };

  const handleDefaultPolicyChange = (next: KbAssetPolicy) => {
    setSendPolicy(next);
    setQueued(prev => prev.map(item => (item.lockedForbidden ? item : {...item, sendPolicy: next})));
  };

  const toggleQueuedPolicy = (key: string) => {
    setQueued(prev =>
      prev.map(item => {
        if (item.key !== key || item.lockedForbidden) return item;
        return {...item, sendPolicy: item.sendPolicy === 'allow' ? 'forbidden' : 'allow'};
      }),
    );
  };

  const removeQueued = (key: string) => {
    setQueued(prev => prev.filter(item => item.key !== key));
  };

  const pendingItems = useMemo<KbAssetWriteInput[]>(() => {
    if (existing) return [];
    const trimmedTitle = title.trim();
    const trimmedUseCase = useCase.trim();
    const trimmedNote = cautionNote.trim();
    const parsedTags = splitTagsInput(tagsText);
    const byKey = new Map<string, KbAssetWriteInput>();
    for (const item of queued) {
      byKey.set(item.key, {
        filename: item.filename,
        relativePath: item.relativePath,
        sendPolicy: item.lockedForbidden ? 'forbidden' : item.sendPolicy,
        materialScope,
        ...(parsedTags.length ? {tags: parsedTags} : {}),
        ...(queued.length === 1 && trimmedTitle ? {title: trimmedTitle} : {}),
        ...(trimmedUseCase ? {useCase: trimmedUseCase} : {}),
        ...(trimmedNote ? {cautionNote: trimmedNote} : {}),
      });
    }
    const parsedManual = parseManualAssetPath(manualPath);
    if (parsedManual.filename) {
      const manualKey = parsedManual.key;
      if (!byKey.has(manualKey)) {
        const lockedForbidden = KB_FORBIDDEN_PATH_PATTERN.test(`${parsedManual.relativePath}/${parsedManual.filename}`);
        byKey.set(manualKey, {
          filename: parsedManual.filename,
          relativePath: parsedManual.relativePath,
          sendPolicy: lockedForbidden ? 'forbidden' : sendPolicy,
          materialScope,
          ...(parsedTags.length ? {tags: parsedTags} : {}),
          ...(trimmedTitle ? {title: trimmedTitle} : {}),
          ...(trimmedUseCase ? {useCase: trimmedUseCase} : {}),
          ...(trimmedNote ? {cautionNote: trimmedNote} : {}),
        });
      }
    }
    return [...byKey.values()];
  }, [existing, queued, manualPath, title, useCase, cautionNote, sendPolicy, materialScope, tagsText]);

  const handleSubmit = async () => {
    setError('');
    if (existing) {
      const parsed = parseManualAssetPath(manualPath);
      const cleanFilename = filename.trim() || parsed.filename;
      if (!cleanFilename) {
        setError('请填写文件名或本地路径。');
        return;
      }
      setSaving(true);
      try {
        await onSave({
          assetHash: existing.assetHash ?? null,
          filename: cleanFilename,
          relativePath: parsed.relativePath || cleanFilename,
          title: title.trim() || cleanFilename,
          useCase: useCase.trim(),
          sendPolicy,
          cautionNote: cautionNote.trim(),
          materialScope,
          tags: splitTagsInput(tagsText),
        });
        onClose();
      } catch (err) {
        setError(readableError(err instanceof Error ? err.message : '', '保存未成功，已保留草稿，请重试。'));
      } finally {
        setSaving(false);
      }
      return;
    }

    if (!pendingItems.length) {
      setError('请拖入文件/文件夹，或直接填写本地路径。');
      return;
    }
    if (pendingItems.length > MAX_BATCH_ASSETS) {
      setError(`单次最多登记 ${MAX_BATCH_ASSETS} 份素材，请分批登记。`);
      return;
    }

    setSaving(true);
    try {
      if (onSaveBatch) {
        await onSaveBatch(pendingItems);
      } else {
        for (const item of pendingItems) await onSave(item);
      }
      onClose();
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '登记未成功，已保留当前清单，请重试。'));
    } finally {
      setSaving(false);
    }
  };

  const totalPendingCount = pendingItems.length;

  return (
    <Modal title={existing ? '编辑素材权限' : '登记素材'} onClose={onClose} closeDisabled={saving} wide className="kb-asset-modal">
      <form
        className="kb-editor-form kb-asset-form"
        onKeyDown={preventImeSubmit}
        onSubmit={e => {
          e.preventDefault();
          void handleSubmit();
        }}
      >
        <div className="kb-asset-scroll">
          {error && (
            <div className="kb-inline-error" role="alert">
              <WarningCircle size={16} weight="fill" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <div className="form-field">
            <span>外发权限</span>
            <PolicySegmentedControl value={sendPolicy} disabled={saving} onChange={existing ? setSendPolicy : handleDefaultPolicyChange} />
          </div>

          {!existing && (
            <>
              <div
                className={`kb-dropzone kb-asset-dropzone${dragOver ? ' is-dragover' : ''}`}
                onDragOver={e => {
                  e.preventDefault();
                  if (!saving) setDragOver(true);
                }}
                onDragLeave={e => {
                  if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) {
                    setDragOver(false);
                  }
                }}
                onDrop={e => void handleDrop(e)}
              >
                <UploadSimple size={22} className="kb-dropzone-icon" aria-hidden="true" />
                <div className="kb-dropzone-text">
                  <strong>把单个文件或整个文件夹拖到这里</strong>
                  <span>支持一次登记多个文件或整个目录，聊天时仅“允许发给客户”的素材可外发</span>
                </div>
                <div className="kb-dropzone-actions">
                  <Btn disabled={saving} onClick={() => fileInputRef.current?.click()}>
                    <FilePlus size={14} aria-hidden="true" />
                    选择文件
                  </Btn>
                  <Btn disabled={saving} onClick={() => folderInputRef.current?.click()}>
                    <FolderOpen size={14} aria-hidden="true" />
                    选择文件夹
                  </Btn>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  hidden
                  onChange={e => {
                    const files = Array.from(e.target.files ?? []).map(file => ({file, relativePath: file.name}));
                    if (files.length) appendFiles(files);
                    e.target.value = '';
                  }}
                />
                <input
                  ref={folderInputRef}
                  type="file"
                  multiple
                  hidden
                  onChange={e => {
                    const files = Array.from(e.target.files ?? []).map(file => ({
                      file,
                      relativePath: file.webkitRelativePath || file.name,
                    }));
                    if (files.length) appendFiles(files);
                    e.target.value = '';
                  }}
                />
              </div>

              {queued.length > 0 && (
                <div className="kb-asset-queue">
                  <div className="kb-asset-queue-head">
                    <span className="kb-num">已加入 {queued.length} 个文件</span>
                    <div className="row-actions">
                      {queued.length >= 2 && (
                        <>
                          <Btn quiet disabled={saving} onClick={() => handleDefaultPolicyChange('allow')}>
                            全部允许
                          </Btn>
                          <Btn quiet disabled={saving} onClick={() => handleDefaultPolicyChange('forbidden')}>
                            全部禁止
                          </Btn>
                        </>
                      )}
                      <Btn quiet disabled={saving} onClick={() => setQueued([])}>
                        清空
                      </Btn>
                    </div>
                  </div>
                  <ul className="kb-asset-queue-list">
                    {queued.map(item => (
                      <li key={item.key} className="kb-asset-queue-row">
                        <div className="kb-asset-queue-info">
                          <strong title={item.filename}>{item.filename}</strong>
                          <span className="kb-path-mono" title={item.relativePath}>
                            {item.relativePath}
                            {item.sizeBytes ? ` · ${formatFileSize(item.sizeBytes)}` : ''}
                          </span>
                        </div>
                        <div className="kb-asset-queue-ops">
                          <button
                            type="button"
                            disabled={saving || item.lockedForbidden}
                            className={`kb-pill kb-pill-toggle ${item.sendPolicy === 'allow' ? 'is-ok' : 'is-danger'}`}
                            title={item.lockedForbidden ? '路径含禁发词，系统强制禁止外发' : '点击切换允许/禁止外发'}
                            onClick={() => toggleQueuedPolicy(item.key)}
                          >
                            {item.sendPolicy === 'forbidden' && <Prohibit size={12} aria-hidden="true" />}
                            {item.sendPolicy === 'allow' ? '允许外发' : '禁止外发'}
                          </button>
                          <IconBtn label={`移除 ${item.filename}`} disabled={saving} onClick={() => removeQueued(item.key)}>
                            <X size={14} aria-hidden="true" />
                          </IconBtn>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="kb-asset-divider" aria-hidden="true">
                <span>或直接填写本地路径</span>
              </div>
            </>
          )}

          <div className="kb-editor-grid">
            <label className="form-field kb-span-2">
              <span>
                本地路径或文件名 {!existing && queued.length === 0 && <b className="required">*</b>}
              </span>
              <input
                value={manualPath}
                onChange={e => setManualPath(e.target.value)}
                placeholder="例如：D:\外发素材\2026产品画册.pdf 或 外发素材/画册/产品图.jpg"
              />
            </label>

            {existing && (
              <label className="form-field">
                <span>
                  文件名 <b className="required">*</b>
                </span>
                <input aria-required="true" value={filename} onChange={e => setFilename(e.target.value)} />
              </label>
            )}

            {(existing || queued.length <= 1) && (
              <label className="form-field">
                <span>展示名称</span>
                <input value={title} onChange={e => setTitle(e.target.value)} placeholder="留空默认使用文件名" />
              </label>
            )}

            <label className={`form-field${existing || queued.length <= 1 ? '' : ' kb-span-2'}`}>
              <span>用途说明（选填）</span>
              <input value={useCase} onChange={e => setUseCase(e.target.value)} placeholder="例如：发客户看公司画册或工厂实拍" />
            </label>

            <label className="form-field">
              <span>可见范围</span>
              <select value={materialScope} onChange={e => setMaterialScope(e.target.value as KbMaterialScope)}>
                <option value="company">公司共享</option>
                <option value="role">按角色复用</option>
              </select>
            </label>
            <label className="form-field">
              <span>标签（逗号分隔）</span>
              <input value={tagsText} onChange={e => setTagsText(e.target.value)} placeholder="例如：光伏组件, 证书" />
            </label>
            <label className="form-field kb-span-2">
              <span>备注（选填）</span>
              <input
                value={cautionNote}
                onChange={e => setCautionNote(e.target.value)}
                placeholder="例如：含内部出厂底价，禁止发给客户"
              />
            </label>
          </div>
        </div>

        <div className="modal-actions">
          <Btn onClick={onClose} disabled={saving}>
            取消
          </Btn>
          <Btn primary type="submit" disabled={saving}>
            {saving
              ? '保存中…'
              : existing
                ? '保存修改'
                : totalPendingCount > 1
                  ? `确认登记 ${totalPendingCount} 份素材`
                  : '确认登记'}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

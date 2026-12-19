import {useState} from 'react';
import {WarningCircle} from '@phosphor-icons/react';
import type {
  KbAsset,
  KbAssetPolicy,
  KbAssetWriteInput,
  KbEntry,
  KbEntryKind,
  KbEntryStatus,
  KbEntryWriteInput,
  KbFormulaMode,
  KbPricingConfig,
  KbQuoteRow,
  KbQuoteWriteInput,
  KbStockStatus,
} from '../kb-types';
import {Btn, Modal, preventImeSubmit} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {computeQuotePreviewUsd} from './kb-client';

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
};

export function KbEntryEditor({
  target,
  pricingConfig,
  existingTopics,
  onClose,
  onSaveEntry,
  onSaveQuote,
  onSaveAsset,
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

function AssetEditorModal({
  existing,
  onClose,
  onSave,
}: {
  existing?: KbAsset;
  onClose: () => void;
  onSave: (input: KbAssetWriteInput) => Promise<void>;
}) {
  const [filename, setFilename] = useState(existing?.filename ?? '');
  const [relativePath, setRelativePath] = useState(existing?.relativePath ?? '');
  const [title, setTitle] = useState(existing?.title ?? '');
  const [sendPolicy, setSendPolicy] = useState<KbAssetPolicy>(existing?.sendPolicy ?? 'allow');
  const [useCase, setUseCase] = useState(existing?.useCase ?? '');
  const [cautionNote, setCautionNote] = useState(existing?.cautionNote ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async () => {
    const cleanFilename = filename.trim();
    if (!cleanFilename) {
      setError('请先填写文件名。');
      return;
    }

    setSaving(true);
    setError('');
    try {
      await onSave({
        assetHash: existing?.assetHash ?? null,
        filename: cleanFilename,
        relativePath: relativePath.trim() || cleanFilename,
        title: title.trim() || cleanFilename,
        useCase: useCase.trim(),
        sendPolicy,
        cautionNote: cautionNote.trim(),
      });
      onClose();
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '保存未成功，已保留草稿，请重试。'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={existing ? '编辑素材与外发权限' : '登记素材与外发权限'} onClose={onClose} closeDisabled={saving} wide>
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
              文件名 <b className="required">*</b>
            </span>
            <input aria-required="true" value={filename} onChange={e => setFilename(e.target.value)} placeholder="例如：2026产品画册_英文版.pdf" />
          </label>

          <label className="form-field">
            <span>外发权限</span>
            <select value={sendPolicy} onChange={e => setSendPolicy(e.target.value as KbAssetPolicy)}>
              <option value="allow">允许外发</option>
              <option value="restricted">限区谨慎</option>
              <option value="forbidden">禁用外发</option>
            </select>
          </label>

          <label className="form-field kb-span-2">
            <span>目录路径</span>
            <input value={relativePath} onChange={e => setRelativePath(e.target.value)} placeholder="例如：外发素材/画册/2026产品画册_英文版.pdf" />
          </label>

          <label className="form-field kb-span-2">
            <span>展示名称</span>
            <input value={title} onChange={e => setTitle(e.target.value)} placeholder="留空默认使用文件名" />
          </label>

          <label className="form-field kb-span-2">
            <span>适用场景与用途</span>
            <input value={useCase} onChange={e => setUseCase(e.target.value)} placeholder="例如：首次开发客户发产品总览时附带" />
          </label>

          <label className="form-field kb-span-2">
            <span>防误发注意事项</span>
            <textarea
              rows={3}
              value={cautionNote}
              onChange={e => setCautionNote(e.target.value)}
              placeholder="例如：含内部出厂底价，仅限内部留档，禁止直接发客户。"
            />
          </label>
        </div>

        <div className="modal-actions">
          <Btn onClick={onClose} disabled={saving}>
            取消
          </Btn>
          <Btn primary type="submit" disabled={saving}>
            {saving ? '保存中…' : existing ? '保存修改' : '确认登记'}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

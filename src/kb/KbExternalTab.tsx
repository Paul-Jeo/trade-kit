import {useMemo, useRef, useState, type DragEvent} from 'react';
import {
  FilePlus,
  ImageSquare,
  PencilSimple,
  Trash,
  UploadSimple,
  WarningCircle,
} from '@phosphor-icons/react';
import {
  KB_FORBIDDEN_PATH_PATTERN,
  type KbAsset,
  type KbEntry,
  type KbPricingConfig,
  type KbProductSyncResponse,
  type KbQuoteRow,
  type KbStockStatus,
} from '../kb-types';
import {LinearPlusIcon, LinearSearchIcon, LinearSyncIcon} from '../shared/LinearIcons';
import {Btn, Empty, IconBtn} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {autoClassifyDroppedFile, readFileAsDataUrl} from './kb-classify';
import {computeQuotePreviewUsd} from './kb-client';
import type {KbEditorTarget} from './KbEntryEditor';
import {KbEntryRow} from './KbEntryRow';
import {extractFilesFromDataTransfer, type FileLikeInput} from './kb-folder-scanner';

type RecentDropItem = {
  assetId: string;
  filename: string;
  sendPolicy: KbAsset['sendPolicy'];
  reason: string;
  storedBinary: boolean;
  lockedForbidden: boolean;
};

const STOCK_META: Record<KbStockStatus, {label: string; tone: 'is-ok' | 'is-warn' | 'is-danger' | 'is-muted'}> = {
  in_stock: {label: '有货', tone: 'is-ok'},
  check_required: {label: '需核实', tone: 'is-warn'},
  restricted: {label: '限售', tone: 'is-danger'},
  out: {label: '缺货', tone: 'is-muted'},
};

export function KbExternalTab({
  canEdit,
  pricingConfig,
  facts,
  quotes,
  allowAssets,
  allAssets,
  syncingProducts,
  syncResult,
  togglingEntryId,
  togglingAssetId,
  onSyncProducts,
  onOpenEditor,
  onOpenImport,
  onToggleEntryStatus,
  onToggleAssetPolicy,
  onUploadImage,
  onRegisterMetadataAsset,
  onDeleteEntry,
  onDeleteAsset,
}: {
  canEdit: boolean;
  pricingConfig: KbPricingConfig;
  facts: KbEntry[];
  quotes: KbQuoteRow[];
  allowAssets: KbAsset[];
  allAssets: KbAsset[];
  syncingProducts: boolean;
  syncResult: KbProductSyncResponse | null;
  togglingEntryId: string | null;
  togglingAssetId: string | null;
  onSyncProducts: () => Promise<void>;
  onOpenEditor: (target: KbEditorTarget) => void;
  onOpenImport: () => void;
  onToggleEntryStatus: (entry: KbEntry) => Promise<void>;
  onToggleAssetPolicy: (asset: KbAsset) => Promise<void>;
  onUploadImage: (payload: {
    filename: string;
    relativePath: string;
    dataUrl: string;
    sendPolicy: 'allow' | 'forbidden';
    cautionNote?: string;
  }) => Promise<KbAsset>;
  onRegisterMetadataAsset: (payload: {
    filename: string;
    relativePath: string;
    sendPolicy: 'allow' | 'forbidden';
    cautionNote?: string;
  }) => Promise<KbAsset>;
  onDeleteEntry: (entry: KbEntry) => void;
  onDeleteAsset: (asset: KbAsset) => void;
}) {
  const [factQuery, setFactQuery] = useState('');
  const [factTopicFilter, setFactTopicFilter] = useState('all');
  const [showDeprecatedFacts, setShowDeprecatedFacts] = useState(false);
  const [assetQuery, setAssetQuery] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dropNotice, setDropNotice] = useState('');
  const [dropError, setDropError] = useState('');
  const [recentDrops, setRecentDrops] = useState<RecentDropItem[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const factTopics = useMemo(() => {
    const set = new Set<string>();
    for (const entry of facts) {
      if (entry.topic.trim()) set.add(entry.topic.trim());
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [facts]);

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
    return allowAssets
      .filter(asset => {
        if (!words) return true;
        return [
          asset.filename,
          asset.relativePath,
          asset.title,
          asset.useCase,
          asset.cautionNote,
          ...(asset.tags ?? []),
        ]
          .join(' ')
          .toLowerCase()
          .includes(words);
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [allowAssets, assetQuery]);

  const publicSkus = useMemo(() => quotes.slice(0, 8), [quotes]);

  const processFiles = async (items: FileLikeInput[]) => {
    if (!canEdit || !items.length || uploading) return;
    setUploading(true);
    setDropError('');
    setDropNotice('');
    const warnings: string[] = [];
    const uploaded: RecentDropItem[] = [];

    for (const item of items.slice(0, 20)) {
      const info = autoClassifyDroppedFile(item.file, item.relativePath);
      if (info.exceedsImageLimit) {
        warnings.push(`${info.filename} 超过 14 MiB，未保存原图，请压缩后再传`);
        continue;
      }
      try {
        if (info.isRasterImage) {
          const dataUrl = await readFileAsDataUrl(item.file);
          const saved = await onUploadImage({
            filename: info.filename,
            relativePath: info.relativePath,
            dataUrl,
            sendPolicy: info.sendPolicy,
            cautionNote: info.sendPolicy === 'forbidden' ? info.reason : '',
          });
          uploaded.push({
            assetId: saved.id,
            filename: saved.filename,
            sendPolicy: saved.sendPolicy,
            reason: info.reason,
            storedBinary: true,
            lockedForbidden: info.lockedForbidden,
          });
        } else {
          const saved = await onRegisterMetadataAsset({
            filename: info.filename,
            relativePath: info.relativePath,
            sendPolicy: info.sendPolicy,
            cautionNote: info.sendPolicy === 'forbidden' ? info.reason : '非图片文件仅登记索引，不写入图片库',
          });
          uploaded.push({
            assetId: saved.id,
            filename: saved.filename,
            sendPolicy: saved.sendPolicy,
            reason: info.reason,
            storedBinary: false,
            lockedForbidden: info.lockedForbidden,
          });
        }
      } catch (err) {
        warnings.push(`${info.filename}：${readableError(err instanceof Error ? err.message : '', '处理失败')}`);
      }
    }

    if (uploaded.length) {
      setRecentDrops(prev => [...uploaded, ...prev].slice(0, 6));
      const externalCount = uploaded.filter(u => u.sendPolicy === 'allow').length;
      setDropNotice(
        `已完成 ${uploaded.length} 份文件自动分级（${externalCount} 份可外发，${uploaded.length - externalCount} 份归入内部禁发）`,
      );
    }
    if (warnings.length) setDropError(warnings.join('；'));
    setUploading(false);
  };

  const handleDrop = async (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    if (!canEdit || uploading) return;
    try {
      const extracted = await extractFilesFromDataTransfer(event.dataTransfer);
      await processFiles(extracted);
    } catch {
      setDropError('未能读取拖入的文件，请点击“选择图片或文件”重试。');
    }
  };

  return (
    <div className="kb-tabpanel" role="tabpanel" aria-label="对外业务知识与产品素材">
      {canEdit && (
        <div className="kb-section-block">
          <div
            className={`kb-quick-drop${dragOver ? ' is-dragover' : ''}`}
            data-testid="kb-quick-dropzone"
            onDragOver={e => {
              e.preventDefault();
              if (!uploading) setDragOver(true);
            }}
            onDragLeave={e => {
              if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) {
                setDragOver(false);
              }
            }}
            onDrop={e => void handleDrop(e)}
          >
            <div className="kb-quick-drop-main">
              <UploadSimple size={18} className="kb-dropzone-icon" aria-hidden="true" />
              <div className="kb-quick-drop-copy">
                <strong>拖入图片或业务文件，自动区分「对外可发」与「内部禁发」</strong>
                <span>PNG/JPEG/WebP/GIF（≤14 MiB）自动生成预览图；含成本、底价、水单、银行字样自动转入内部红线</span>
              </div>
            </div>
            <div className="row-actions">
              <Btn disabled={uploading} onClick={() => fileInputRef.current?.click()}>
                <FilePlus size={14} aria-hidden="true" />
                {uploading ? '分级上传中…' : '选择图片或文件'}
              </Btn>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                aria-label="选择图片或文件自动分级"
                onChange={e => {
                  const files = Array.from(e.target.files ?? []).map(file => ({file, relativePath: file.name}));
                  if (files.length) void processFiles(files);
                  e.target.value = '';
                }}
              />
            </div>
          </div>

          {dropError && (
            <div className="kb-inline-error kb-drop-feedback" role="alert">
              <WarningCircle size={15} weight="fill" aria-hidden="true" />
              <span>{dropError}</span>
            </div>
          )}

          {dropNotice && !dropError && (
            <div className="kb-sync-banner" role="status">
              <span>{dropNotice}</span>
            </div>
          )}

          {recentDrops.length > 0 && (
            <ul className="kb-recent-drop-list" aria-label="最近自动分级结果">
              {recentDrops.map(item => {
                const live = allAssets.find(a => a.id === item.assetId);
                if (!live) return null;
                const locked = item.lockedForbidden || KB_FORBIDDEN_PATH_PATTERN.test(`${live.relativePath}/${live.filename}`);
                const isAllow = live.sendPolicy === 'allow';
                return (
                  <li key={item.assetId} className="kb-recent-drop-row">
                    <div className="kb-recent-drop-info">
                      <strong>{live.filename}</strong>
                      <span className="kb-row-subnote">
                        {item.reason} · {item.storedBinary ? '已存原图与缩略图' : '仅索引'}
                      </span>
                    </div>
                    <div className="row-actions">
                      <span className={`kb-pill ${isAllow ? 'is-ok' : 'is-danger'}`}>
                        {isAllow ? '对外可发' : '内部禁发'}
                      </span>
                      <Btn
                        quiet
                        disabled={locked || togglingAssetId === live.id}
                        title={locked ? '路径含硬禁发词，无法切为对外可发' : '一键切换对外可发 / 内部禁发'}
                        onClick={() => void onToggleAssetPolicy(live)}
                      >
                        {isAllow ? '改归内部禁发' : '改归对外可发'}
                      </Btn>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      <section className="kb-section-block" aria-labelledby="kb-ext-sku-heading">
        <header className="kb-section-head">
          <div className="kb-section-title">
            <h2 id="kb-ext-sku-heading">产品库公开 SKU</h2>
            <span className="kb-count-pill kb-num">{quotes.length} 条</span>
          </div>
          <div className="row-actions">
            {canEdit && (
              <Btn disabled={syncingProducts} onClick={() => void onSyncProducts()}>
                <LinearSyncIcon size={14} />
                {syncingProducts ? '同步中…' : '从产品库同步 SKU'}
              </Btn>
            )}
          </div>
        </header>

        {syncResult && (
          <div className="kb-sync-banner" role="status" data-testid="kb-sync-result">
            <span className="kb-num">
              SKU 同步完成：新增 {syncResult.insertedQuotes} · 更新 {syncResult.updatedQuotes} · 无变化{' '}
              {syncResult.unchangedQuotes}
              {syncResult.syncedAssets > 0 ? ` · 同步主图 ${syncResult.syncedAssets} 张` : ''}
              {syncResult.skippedManual > 0 ? ` · 保留手工报价 ${syncResult.skippedManual} 条` : ''}
            </span>
            {syncResult.skippedUnassigned > 0 && (
              <span className="kb-restriction-note">
                已跳过 {syncResult.skippedUnassigned} 个未指定「归属工厂」的产品（多公司模式下不会跨厂同步）
              </span>
            )}
          </div>
        )}

        {!publicSkus.length ? (
          <div className="kb-section-empty">
            暂无已同步产品 SKU。{canEdit ? '点击右侧「从产品库同步 SKU」即可按当前公司幂等导入。' : ''}
          </div>
        ) : (
          <div className="workbench-table-scroll">
            <table className="kb-table">
              <thead>
                <tr>
                  <th scope="col">品牌 / 型号</th>
                  <th scope="col">对外规格</th>
                  <th scope="col" className="kb-col-num">
                    对外参考价（{pricingConfig.defaultIncoterms || 'FOB'}）
                  </th>
                  <th scope="col">状态</th>
                </tr>
              </thead>
              <tbody>
                {publicSkus.map(row => {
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
                        </div>
                      </td>
                      <td className="kb-col-num">
                        <strong className="kb-usd-price">{preview.formattedUsd}</strong>
                      </td>
                      <td>
                        <span className={`kb-pill ${stock.tone}`}>{stock.label}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="kb-section-block" aria-labelledby="kb-ext-assets-heading">
        <header className="kb-section-head">
          <div className="kb-section-title">
            <h2 id="kb-ext-assets-heading">可外发图片与资料素材</h2>
            <span className="kb-count-pill kb-num">{filteredAssets.length} 份</span>
          </div>
          <div className="kb-toolbar-right">
            <label className="library-search kb-search">
              <LinearSearchIcon size={14} />
              <input
                type="search"
                value={assetQuery}
                onChange={e => setAssetQuery(e.target.value)}
                placeholder="文件名、标签或用途"
                aria-label="搜索可外发素材"
              />
            </label>
            {canEdit && (
              <Btn onClick={() => onOpenEditor({type: 'asset'})}>
                <LinearPlusIcon size={14} />
                登记素材
              </Btn>
            )}
          </div>
        </header>

        {!allowAssets.length ? (
          <div className="kb-section-empty">还没有可外发素材，可直接拖入产品图或证书图片。</div>
        ) : !filteredAssets.length ? (
          <Empty title="没有匹配的可外发素材">
            <Btn onClick={() => setAssetQuery('')}>清除筛选</Btn>
          </Empty>
        ) : (
          <div className="workbench-table-scroll">
            <table className="kb-table kb-asset-table">
              <thead>
                <tr>
                  <th scope="col">素材与缩略图</th>
                  <th scope="col">用途与标签</th>
                  <th scope="col">外发策略</th>
                  {canEdit && (
                    <th scope="col" className="kb-col-ops">
                      <span className="visually-hidden">操作</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {filteredAssets.map(asset => (
                  <tr key={asset.id}>
                    <td>
                      <div className="kb-asset-cell">
                        <span className="kb-asset-thumb-box">
                          {asset.previewUrl ? (
                            <img src={asset.previewUrl} alt={asset.title || asset.filename} loading="lazy" />
                          ) : (
                            <ImageSquare size={18} aria-hidden="true" />
                          )}
                        </span>
                        <div className="kb-cell-primary">
                          <strong>{asset.title || asset.filename}</strong>
                          <span className="kb-path-mono" title={asset.relativePath || asset.filename}>
                            {asset.relativePath || asset.filename}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="kb-cell-spec">
                        <span>{asset.useCase || '—'}</span>
                        {((asset.tags && asset.tags.length > 0) || asset.materialScope === 'role') && (
                          <div className="kb-tag-row">
                            {asset.materialScope === 'role' && <span className="kb-pill is-neutral">按角色</span>}
                            {asset.tags?.map(tag => (
                              <span key={tag} className="kb-pill is-neutral">
                                {tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </td>
                    <td>
                      {canEdit ? (
                        <button
                          type="button"
                          disabled={togglingAssetId === asset.id}
                          className="kb-pill kb-pill-toggle is-ok"
                          title="点击切为内部禁发"
                          onClick={() => void onToggleAssetPolicy(asset)}
                        >
                          允许外发
                        </button>
                      ) : (
                        <span className="kb-pill is-ok">允许外发</span>
                      )}
                    </td>
                    {canEdit && (
                      <td className="kb-col-ops">
                        <span className="row-actions">
                          <IconBtn
                            label={`编辑 ${asset.filename}`}
                            onClick={() => onOpenEditor({type: 'asset', existing: asset})}
                          >
                            <PencilSimple size={15} aria-hidden="true" />
                          </IconBtn>
                          <IconBtn label={`删除 ${asset.filename}`} onClick={() => onDeleteAsset(asset)}>
                            <Trash size={15} aria-hidden="true" />
                          </IconBtn>
                        </span>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="kb-section-block" aria-labelledby="kb-ext-facts-heading">
        <header className="kb-section-head">
          <div className="kb-section-title">
            <h2 id="kb-ext-facts-heading">对外业务知识与常见问答</h2>
            <span className="kb-count-pill kb-num">{filteredFacts.length} 条</span>
          </div>
          {canEdit && (
            <Btn onClick={() => onOpenEditor({type: 'entry', kind: 'fact'})}>
              <LinearPlusIcon size={14} />
              新增问答
            </Btn>
          )}
        </header>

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
              <LinearSearchIcon size={14} />
              <input
                type="search"
                value={factQuery}
                onChange={e => setFactQuery(e.target.value)}
                placeholder="问答标题、正文或关键词"
                aria-label="搜索对外知识与问答"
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
        </div>

        {!facts.length ? (
          <Empty title="还没有对外市场与常见问答">
            {canEdit && (
              <div className="row-actions kb-empty-actions">
                <Btn onClick={() => onOpenEditor({type: 'entry', kind: 'fact'})}>新增问答</Btn>
                <Btn onClick={onOpenImport}>导入本地文件夹</Btn>
              </div>
            )}
          </Empty>
        ) : !filteredFacts.length ? (
          <Empty title="没有符合条件的对外问答">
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
                    <KbEntryRow
                      key={entry.id}
                      entry={entry}
                      hideTopic
                      toggling={togglingEntryId === entry.id}
                      onEdit={() => onOpenEditor({type: 'entry', kind: 'fact', existing: entry})}
                      onToggleStatus={() => void onToggleEntryStatus(entry)}
                      onDelete={() => onDeleteEntry(entry)}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

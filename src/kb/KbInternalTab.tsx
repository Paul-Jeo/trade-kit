import {useMemo, useState} from 'react';
import {
  CaretDown,
  CaretRight,
  LockSimple,
  PencilSimple,
  Prohibit,
  Trash,
  WarningCircle,
} from '@phosphor-icons/react';
import type {
  KbAsset,
  KbEntry,
  KbFormulaMode,
  KbGuardConfig,
  KbPricingConfig,
  KbQuoteRow,
  KbStockStatus,
} from '../kb-types';
import {LinearPlusIcon, LinearSearchIcon, LinearSyncIcon} from '../shared/LinearIcons';
import {Btn, Empty, IconBtn, preventImeSubmit} from '../shared/ui';
import {computeQuotePreviewUsd} from './kb-client';
import type {KbEditorTarget} from './KbEntryEditor';
import {KbEntryRow} from './KbEntryRow';

export type KbConfigDraft = {
  fxRate: string;
  markupPercent: string;
  decimalPlaces: string;
  defaultIncoterms: string;
  colleagueWindowHours: string;
  colleagueNames: string;
  banTerms: string;
};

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

function formatCostPrice(row: KbQuoteRow): string {
  if (row.costPrice === null || !Number.isFinite(row.costPrice)) return '—';
  const currency = (row.costCurrency || 'CNY').toUpperCase();
  const prefix = currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : `${currency} `;
  return `${prefix}${row.costPrice}`;
}

export function KbInternalTab({
  canEdit,
  pricingConfig,
  guardConfig,
  configDraft,
  savedConfigDraft,
  configDirty,
  settingsOpen,
  savingConfig,
  configError,
  rules,
  quotes,
  forbiddenAssets,
  syncingProducts,
  togglingEntryId,
  togglingAssetId,
  onToggleSettings,
  onChangeConfigDraft,
  onRevertConfig,
  onSaveConfig,
  onSyncProducts,
  onOpenEditor,
  onOpenImport,
  onToggleEntryStatus,
  onToggleAssetPolicy,
  onDeleteEntry,
  onDeleteQuote,
  onDeleteAsset,
}: {
  canEdit: boolean;
  pricingConfig: KbPricingConfig;
  guardConfig: KbGuardConfig;
  configDraft: KbConfigDraft | null;
  savedConfigDraft: KbConfigDraft | null;
  configDirty: boolean;
  settingsOpen: boolean;
  savingConfig: boolean;
  configError: string;
  rules: KbEntry[];
  quotes: KbQuoteRow[];
  forbiddenAssets: KbAsset[];
  syncingProducts: boolean;
  togglingEntryId: string | null;
  togglingAssetId: string | null;
  onToggleSettings: () => void;
  onChangeConfigDraft: (next: KbConfigDraft) => void;
  onRevertConfig: () => void;
  onSaveConfig: () => Promise<void>;
  onSyncProducts: () => Promise<void>;
  onOpenEditor: (target: KbEditorTarget) => void;
  onOpenImport: () => void;
  onToggleEntryStatus: (entry: KbEntry) => Promise<void>;
  onToggleAssetPolicy: (asset: KbAsset) => Promise<void>;
  onDeleteEntry: (entry: KbEntry) => void;
  onDeleteQuote: (quote: KbQuoteRow) => void;
  onDeleteAsset: (asset: KbAsset) => void;
}) {
  const [ruleQuery, setRuleQuery] = useState('');
  const [showDeprecatedRules, setShowDeprecatedRules] = useState(false);
  const [quoteQuery, setQuoteQuery] = useState('');
  const [quoteStatusFilter, setQuoteStatusFilter] = useState<'all' | KbStockStatus>('all');
  const [assetQuery, setAssetQuery] = useState('');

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

  const filteredForbiddenAssets = useMemo(() => {
    const words = assetQuery.trim().toLowerCase();
    return forbiddenAssets
      .filter(asset => {
        if (!words) return true;
        return [asset.filename, asset.relativePath, asset.title, asset.useCase, asset.cautionNote]
          .join(' ')
          .toLowerCase()
          .includes(words);
      })
      .sort((a, b) => a.filename.localeCompare(b.filename, 'zh-CN'));
  }, [forbiddenAssets, assetQuery]);

  return (
    <div className="kb-tabpanel" role="tabpanel" aria-label="内部报价底线与风控红线">
      <div className="kb-caution-strip" role="note">
        <LockSimple size={14} aria-hidden="true" />
        <span>内部成本、底线红线与禁发素材仅用于内部核算与风控，绝不直接向客户发送。</span>
      </div>

      {configDraft && (
        <div className="kb-settings-strip">
          <button
            type="button"
            className="kb-settings-toggle"
            aria-expanded={settingsOpen}
            onClick={onToggleSettings}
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
                void onSaveConfig();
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
                    readOnly={!canEdit || savingConfig}
                    value={configDraft.fxRate}
                    onChange={e => onChangeConfigDraft({...configDraft, fxRate: e.target.value})}
                  />
                </label>
                <label className="form-field">
                  <span>默认利润率（%）</span>
                  <input
                    type="text"
                    inputMode="decimal"
                    readOnly={!canEdit || savingConfig}
                    value={configDraft.markupPercent}
                    onChange={e => onChangeConfigDraft({...configDraft, markupPercent: e.target.value})}
                  />
                </label>
                <label className="form-field">
                  <span>报价小数位</span>
                  <input
                    type="number"
                    min={0}
                    max={6}
                    inputMode="numeric"
                    readOnly={!canEdit || savingConfig}
                    value={configDraft.decimalPlaces}
                    onChange={e => onChangeConfigDraft({...configDraft, decimalPlaces: e.target.value})}
                  />
                </label>
                <label className="form-field">
                  <span>默认贸易条款</span>
                  <input
                    readOnly={!canEdit || savingConfig}
                    value={configDraft.defaultIncoterms}
                    onChange={e => onChangeConfigDraft({...configDraft, defaultIncoterms: e.target.value})}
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
                    readOnly={!canEdit || savingConfig}
                    value={configDraft.colleagueWindowHours}
                    onChange={e => onChangeConfigDraft({...configDraft, colleagueWindowHours: e.target.value})}
                  />
                </label>
                <label className="form-field kb-settings-wide">
                  <span>同事姓名列表（逗号分隔）</span>
                  <input
                    readOnly={!canEdit || savingConfig}
                    value={configDraft.colleagueNames}
                    onChange={e => onChangeConfigDraft({...configDraft, colleagueNames: e.target.value})}
                    placeholder="例如：张伟, 李敏"
                  />
                </label>
                <label className="form-field kb-settings-wide">
                  <span>对外禁用词（逗号分隔）</span>
                  <input
                    readOnly={!canEdit || savingConfig}
                    value={configDraft.banTerms}
                    onChange={e => onChangeConfigDraft({...configDraft, banTerms: e.target.value})}
                    placeholder="例如：成本底价, 内部出厂价"
                  />
                </label>
              </div>

              {canEdit && (
                <div className="kb-settings-actions">
                  {configDirty && savedConfigDraft && (
                    <Btn quiet disabled={savingConfig} onClick={onRevertConfig}>
                      撤销修改
                    </Btn>
                  )}
                  <Btn type="submit" disabled={savingConfig || !configDirty}>
                    {savingConfig ? '保存中…' : '保存规则设置'}
                  </Btn>
                </div>
              )}
            </form>
          )}
        </div>
      )}

      <section className="kb-section-block" aria-labelledby="kb-int-rules-heading">
        <header className="kb-section-head">
          <div className="kb-section-title">
            <h2 id="kb-int-rules-heading">业务红线与禁区</h2>
            <span className="kb-count-pill kb-num">{filteredRules.length} 条</span>
          </div>
          {canEdit && (
            <Btn onClick={() => onOpenEditor({type: 'entry', kind: 'rule'})}>
              <LinearPlusIcon size={14} />
              新增红线
            </Btn>
          )}
        </header>

        <div className="kb-toolbar">
          <div className="kb-toolbar-left">
            <label className="library-search kb-search">
              <LinearSearchIcon size={14} />
              <input
                type="search"
                value={ruleQuery}
                onChange={e => setRuleQuery(e.target.value)}
                placeholder="红线标题、主题或正文"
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
        </div>

        {!rules.length ? (
          <Empty title="还没有录入业务红线">
            {canEdit && (
              <div className="row-actions kb-empty-actions">
                <Btn onClick={() => onOpenEditor({type: 'entry', kind: 'rule'})}>新增红线</Btn>
                <Btn onClick={onOpenImport}>导入本地文件夹</Btn>
              </div>
            )}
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
              <KbEntryRow
                key={entry.id}
                entry={entry}
                toggling={togglingEntryId === entry.id}
                onEdit={() => onOpenEditor({type: 'entry', kind: 'rule', existing: entry})}
                onToggleStatus={() => void onToggleEntryStatus(entry)}
                onDelete={() => onDeleteEntry(entry)}
              />
            ))}
          </ul>
        )}
      </section>

      <section className="kb-section-block" aria-labelledby="kb-int-quotes-heading">
        <header className="kb-section-head">
          <div className="kb-section-title">
            <h2 id="kb-int-quotes-heading">内部成本与报价表</h2>
            <span className="kb-count-pill kb-num">{filteredQuotes.length} 条</span>
          </div>
          {canEdit && (
            <div className="row-actions">
              <Btn disabled={syncingProducts} onClick={() => void onSyncProducts()}>
                <LinearSyncIcon size={14} />
                {syncingProducts ? '同步中…' : '从产品库同步 SKU'}
              </Btn>
              <Btn onClick={() => onOpenEditor({type: 'quote'})}>
                <LinearPlusIcon size={14} />
                新增报价
              </Btn>
            </div>
          )}
        </header>

        <div className="kb-toolbar">
          <div className="kb-toolbar-left">
            <label className="library-search kb-search">
              <LinearSearchIcon size={14} />
              <input
                type="search"
                value={quoteQuery}
                onChange={e => setQuoteQuery(e.target.value)}
                placeholder="品牌、型号或规格"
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
        </div>

        {!quotes.length ? (
          <div className="kb-section-empty">还没有内部成本与报价表。</div>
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
                  {canEdit && (
                    <th scope="col" className="kb-col-ops">
                      <span className="visually-hidden">操作</span>
                    </th>
                  )}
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
                      {canEdit && (
                        <td className="kb-col-ops">
                          <span className="row-actions">
                            <IconBtn
                              label={`编辑 ${row.brand} ${row.model}`}
                              onClick={() => onOpenEditor({type: 'quote', existing: row})}
                            >
                              <PencilSimple size={15} aria-hidden="true" />
                            </IconBtn>
                            <IconBtn label={`删除 ${row.brand} ${row.model}`} onClick={() => onDeleteQuote(row)}>
                              <Trash size={15} aria-hidden="true" />
                            </IconBtn>
                          </span>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="kb-section-block" aria-labelledby="kb-int-assets-heading">
        <header className="kb-section-head">
          <div className="kb-section-title">
            <h2 id="kb-int-assets-heading">内部禁发素材与留档</h2>
            <span className="kb-count-pill kb-num">{filteredForbiddenAssets.length} 份</span>
          </div>
          <div className="kb-toolbar-right">
            <label className="library-search kb-search">
              <LinearSearchIcon size={14} />
              <input
                type="search"
                value={assetQuery}
                onChange={e => setAssetQuery(e.target.value)}
                placeholder="文件名、路径或备注"
                aria-label="搜索内部禁发素材"
              />
            </label>
            {canEdit && (
              <Btn onClick={() => onOpenEditor({type: 'asset'})}>
                <LinearPlusIcon size={14} />
                登记禁发素材
              </Btn>
            )}
          </div>
        </header>

        {!forbiddenAssets.length ? (
          <div className="kb-section-empty">暂无内部禁发素材。</div>
        ) : !filteredForbiddenAssets.length ? (
          <Empty title="没有匹配的内部禁发素材">
            <Btn onClick={() => setAssetQuery('')}>清除筛选</Btn>
          </Empty>
        ) : (
          <div className="workbench-table-scroll">
            <table className="kb-table kb-asset-table">
              <thead>
                <tr>
                  <th scope="col">文件名与路径</th>
                  <th scope="col">外发权限</th>
                  <th scope="col">备注</th>
                  {canEdit && (
                    <th scope="col" className="kb-col-ops">
                      <span className="visually-hidden">操作</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {filteredForbiddenAssets.map(asset => (
                  <tr key={asset.id} className="is-forbidden-row">
                    <td>
                      <div className="kb-cell-primary">
                        <strong>{asset.title || asset.filename}</strong>
                        <span className="kb-path-mono" title={asset.relativePath || asset.filename}>
                          {asset.relativePath || asset.filename}
                        </span>
                      </div>
                    </td>
                    <td>
                      {canEdit ? (
                        <button
                          type="button"
                          disabled={togglingAssetId === asset.id}
                          className="kb-pill kb-pill-toggle is-danger"
                          title="点击切为允许外发"
                          onClick={() => void onToggleAssetPolicy(asset)}
                        >
                          <Prohibit size={12} aria-hidden="true" />
                          禁止外发
                        </button>
                      ) : (
                        <span className="kb-pill is-danger">
                          <Prohibit size={12} aria-hidden="true" />
                          禁止外发
                        </span>
                      )}
                    </td>
                    <td>
                      {asset.cautionNote ? (
                        <span className="kb-caution-danger">{asset.cautionNote}</span>
                      ) : (
                        <span className="muted">—</span>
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
    </div>
  );
}

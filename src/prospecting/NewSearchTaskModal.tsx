import {useEffect, useRef, useState, type FormEvent} from 'react';
import {Warning} from '@phosphor-icons/react';
import type {ProspectBatch, ProspectSource} from '../prospect-types';
import {prospectingClient} from '../shared/prospecting-client';
import {useStore} from '../shared/store-context';
import {Btn, Modal, preventImeSubmit} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {buildStructuredSearchQuery} from './autoflow-state';
import {
  BRIEF_CUSTOMER_TYPES,
  parseNaturalLanguageBrief,
} from './prospect-bi-view';
import {parsePublicUrlsText, sourceModeLabel} from './prospecting-state';

const REAL_SOURCE_OPTIONS: readonly {
  id: ProspectSource;
  label: string;
  hint: string;
}[] = [
  {id: 'public_web', label: '公开网页', hint: '读取公开企业站点或指定 URL'},
  {id: 'agent_web', label: '互联网检索', hint: '自动检索海外公开目录与采购商站点'},
  {id: 'google_maps', label: 'Google Maps 摘要', hint: '检索 Maps 公开企业摘要'},
  {id: 'customs_public', label: '海关公开资料', hint: '检索公开贸易与港口进口线索'},
  {id: 'manual_import', label: '人工导入', hint: '粘贴企业官网链接（每行 1 条，最多 12 条）'},
  {id: 'controlled_maps', label: '受控 Maps 核对', hint: '建立空批并在抽屉人工登记官方 Maps 核对结果'},
  {id: 'optional_api', label: '可选接口', hint: '调用已配置专用检索接口（未配置时透明回退）'},
];

export function NewSearchTaskModal({
  initialQuery = '',
  initialSourceMode,
  initialPreserveQuery = false,
  onClose,
  onCreated,
}: {
  initialQuery?: string;
  initialSourceMode?: ProspectSource;
  initialPreserveQuery?: boolean;
  onClose: () => void;
  onCreated: (primary: ProspectBatch, openMapsDrawer: boolean, allCreated?: ProspectBatch[]) => void;
}) {
  const {notify} = useStore();
  const [searchMode, setSearchMode] = useState<'standard' | 'super'>('standard');
  const [briefFormat, setBriefFormat] = useState<'nl' | 'form'>(
    initialQuery || initialSourceMode === 'controlled_maps' ? 'form' : 'nl',
  );

  const [goalText, setGoalText] = useState(initialQuery);
  const [parsedOnce, setParsedOnce] = useState(Boolean(initialQuery || initialSourceMode === 'controlled_maps'));
  const [projectName, setProjectName] = useState(initialQuery);
  const [market, setMarket] = useState('');
  const [product, setProduct] = useState(initialQuery);
  const [customerType, setCustomerType] = useState<string>(
    initialPreserveQuery || initialSourceMode === 'controlled_maps' ? '' : BRIEF_CUSTOMER_TYPES[0],
  );
  const [exclude, setExclude] = useState('');

  const [selectedSources, setSelectedSources] = useState<ProspectSource[]>(
    initialSourceMode ? [initialSourceMode] : ['public_web'],
  );
  const [manualUrlsText, setManualUrlsText] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const mountedRef = useRef(true);
  const productInputRef = useRef<HTMLInputElement>(null);
  const goalInputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isSuper = searchMode === 'super';
  const needsUrls = selectedSources.includes('manual_import');
  const acceptsOptionalUrls =
    selectedSources.includes('public_web') ||
    selectedSources.includes('agent_web') ||
    selectedSources.includes('optional_api') ||
    needsUrls;

  function handleParseNaturalLanguage(): boolean {
    const trimmed = goalText.trim();
    if (!trimmed) {
      setError('请先写下想找的产品和目标市场。');
      return false;
    }
    const parsed = parseNaturalLanguageBrief(trimmed);
    setProjectName(parsed.projectName);
    setMarket(parsed.market);
    setProduct(parsed.product || trimmed);
    setCustomerType(parsed.customerType);
    setExclude(parsed.exclude);
    setParsedOnce(true);
    setError('');
    return true;
  }

  function toggleSource(id: ProspectSource) {
    setError('');
    setSelectedSources(prev => {
      if (id === 'controlled_maps') {
        return prev.includes('controlled_maps') ? ['public_web'] : ['controlled_maps'];
      }
      const withoutControlled = prev.filter(s => s !== 'controlled_maps');
      if (withoutControlled.includes(id)) {
        return withoutControlled.filter(s => s !== id);
      }
      return [...withoutControlled, id];
    });
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting || isSuper) return;

    let effProduct = product.trim();
    let effMarket = market.trim();
    let effType = customerType.trim();

    if (briefFormat === 'nl' && !parsedOnce) {
      const trimmed = goalText.trim();
      if (!trimmed) {
        setError('请先写下想找的产品和目标市场。');
        goalInputRef.current?.focus();
        return;
      }
      const parsed = parseNaturalLanguageBrief(trimmed);
      effProduct = parsed.product || trimmed;
      effMarket = parsed.market;
      effType = parsed.customerType;
      setProjectName(parsed.projectName);
      setMarket(effMarket);
      setProduct(effProduct);
      setCustomerType(effType);
      setExclude(parsed.exclude);
      setParsedOnce(true);
    }

    if (!effProduct) {
      setError('请填写产品关键词或搜客条件。');
      productInputRef.current?.focus();
      return;
    }

    const finalQuery = buildStructuredSearchQuery({
      product: effProduct,
      customerType: effType,
      market: effMarket,
    });
    if (!finalQuery) {
      setError('请填写产品关键词或搜客条件。');
      productInputRef.current?.focus();
      return;
    }
    if (selectedSources.length === 0) {
      setError('请至少选择一个已接入的来源。');
      return;
    }

    let urls: string[] | undefined;
    if (acceptsOptionalUrls && manualUrlsText.trim()) {
      const parsedUrls = parsePublicUrlsText(manualUrlsText);
      if (!parsedUrls.ok) {
        setError(parsedUrls.error);
        return;
      }
      urls = parsedUrls.urls;
    }
    if (needsUrls && (!urls || urls.length === 0)) {
      setError('已勾选「人工导入」，请至少填写 1 条公开企业网址。');
      return;
    }

    setError('');
    setSubmitting(true);
    try {
      const settled = await Promise.allSettled(
        selectedSources.map(sourceMode =>
          prospectingClient.createBatch({
            query: finalQuery,
            sourceMode,
            urls: sourceMode === 'controlled_maps' || sourceMode === 'google_maps' ? undefined : urls,
          }),
        ),
      );
      const created = settled.flatMap(r => (r.status === 'fulfilled' ? [r.value] : []));
      const failed = selectedSources
        .filter((_, idx) => settled[idx].status === 'rejected')
        .map(sourceModeLabel);

      if (created.length === 0) {
        const firstErr = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected')?.reason;
        throw firstErr ?? new Error('创建搜客任务失败，请重试');
      }

      const primary =
        created.find(b => b.counts.new_company > 0) ??
        created.find(b => b.rawHitCount > 0) ??
        created[0];

      if (failed.length > 0) {
        notify({text: `${failed.join('、')} 检索失败，其余来源已保存结果`, kind: 'info'});
      } else if (primary.sourceMode === 'controlled_maps') {
        notify({text: '已建立受控 Maps 核对批次，请在抽屉人工登记核对结果', kind: 'info'});
      } else {
        notify({
          text: `搜客完成：共返回 ${primary.rawHitCount} 条记录（新增 ${primary.counts.new_company} 家）`,
          kind: 'success',
        });
      }
      onCreated(primary, primary.sourceMode === 'controlled_maps', created);
    } catch (err) {
      if (mountedRef.current) {
        setError(readableError(err instanceof Error ? err.message : '', '创建搜客任务失败，请重试'));
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  }

  return (
    <Modal
      title="新建搜客任务"
      subtitle="按自然语言或结构化条件调用真实公开来源，零虚构候选、零定时任务伪造。"
      onClose={onClose}
      closeDisabled={submitting}
      wide
      className="pr-new-task-modal"
    >
      <form className="pr-modal-form" onSubmit={handleSubmit} onKeyDown={preventImeSubmit} noValidate>
        <div className="pr-between pr-wrap">
          <div className="pr-tabset" role="group" aria-label="搜客模式">
            <button
              type="button"
              aria-pressed={searchMode === 'standard'}
              disabled={submitting}
              onClick={() => {
                setSearchMode('standard');
                setError('');
              }}
            >
              标准搜索
            </button>
            <button
              type="button"
              aria-pressed={searchMode === 'super'}
              disabled={submitting}
              onClick={() => {
                setSearchMode('super');
                setError('');
              }}
            >
              超级搜索（暂未接入）
            </button>
          </div>

          {!isSuper && (
            <div className="pr-tabset" role="group" aria-label="输入方式">
              <button
                type="button"
                aria-pressed={briefFormat === 'nl'}
                disabled={submitting}
                onClick={() => setBriefFormat('nl')}
              >
                自然语言
              </button>
              <button
                type="button"
                aria-pressed={briefFormat === 'form'}
                disabled={submitting}
                onClick={() => setBriefFormat('form')}
              >
                结构化表单
              </button>
            </div>
          )}
        </div>

        {isSuper ? (
          <div className="pr-note pr-warn" role="status">
            <div className="prospecting-banner-lead">
              <Warning size={15} weight="fill" aria-hidden="true"/>
              <span>
                <strong>暂未接入（Wave 2 后端规划）：</strong>
                超级搜索异步长任务（2–72 小时多轮深挖）、付费数据源与费用上限、多源凭据中心及定期调度尚未接入后端，当前已禁用且不可启动。请切回「标准搜索」使用已接入来源。
              </span>
            </div>
          </div>
        ) : (
          <>
            {briefFormat === 'nl' && (
              <div className="pr-nl-block">
                <label className="form-field">
                  <span>想找什么客户？</span>
                  <textarea
                    ref={goalInputRef}
                    name="goal"
                    rows={2}
                    disabled={submitting}
                    value={goalText}
                    onChange={e => {
                      setGoalText(e.target.value);
                      setParsedOnce(false);
                      if (error) setError('');
                    }}
                    placeholder="例如：找越南的包装设备经销商，排除零售门店…"
                  />
                </label>
                <div className="pr-between">
                  <span className="pr-dim">本地规则预填条件，确认或编辑后再启动真实检索</span>
                  <button
                    type="button"
                    className="pr-link"
                    disabled={submitting}
                    onClick={() => {
                      handleParseNaturalLanguage();
                    }}
                  >
                    解析并编辑条件
                  </button>
                </div>
              </div>
            )}

            {(briefFormat === 'form' || parsedOnce) && (
              <div className="pr-formgrid">
                <label className="form-field">
                  <span>产品 / 关键词<b className="required"> *</b></span>
                  <input
                    ref={productInputRef}
                    type="text"
                    name="product"
                    aria-required="true"
                    aria-invalid={Boolean(error && !product.trim())}
                    autoComplete="off"
                    disabled={submitting}
                    value={product}
                    onChange={e => {
                      setProduct(e.target.value);
                      if (error) setError('');
                    }}
                    placeholder="例如：LED floodlight、包装设备…"
                  />
                </label>
                <label className="form-field">
                  <span>国家 / 地区</span>
                  <input
                    type="text"
                    name="market"
                    autoComplete="off"
                    disabled={submitting}
                    value={market}
                    onChange={e => setMarket(e.target.value)}
                    placeholder="例如：越南、德国…"
                  />
                </label>
                <label className="form-field">
                  <span>客户类型</span>
                  <select
                    name="customerType"
                    aria-label="客户类型"
                    disabled={submitting}
                    value={customerType}
                    onChange={e => setCustomerType(e.target.value)}
                  >
                    <option value="">不追加类型</option>
                    {BRIEF_CUSTOMER_TYPES.map(t => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </label>
                <label className="form-field">
                  <span>任务备注（本地辅助，不单独落库）</span>
                  <input
                    type="text"
                    name="projectName"
                    autoComplete="off"
                    disabled={submitting}
                    value={projectName}
                    onChange={e => setProjectName(e.target.value)}
                    placeholder="仅用于本次拆解参考…"
                  />
                </label>
                <label className="form-field pr-wide">
                  <span>排除词（本地辅助，后端暂不单独保存）</span>
                  <input
                    type="text"
                    name="exclude"
                    autoComplete="off"
                    disabled={submitting}
                    value={exclude}
                    onChange={e => setExclude(e.target.value)}
                    placeholder="例如：零售门店…"
                  />
                </label>
                <div className="pr-wide pr-note" data-new-task-query-preview="true">
                  <strong>本次实际提交检索词：</strong>
                  <span>
                    {buildStructuredSearchQuery({product, customerType, market}) || '（请先填写产品 / 关键词）'}
                  </span>
                </div>
              </div>
            )}

            <div className="pr-source-group">
              <h3>已接入来源</h3>
              <div className="pr-source-checks">
                {REAL_SOURCE_OPTIONS.map(opt => {
                  const checked = selectedSources.includes(opt.id);
                  return (
                    <label key={opt.id} className="pr-check" title={opt.hint}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={submitting}
                        onChange={() => toggleSource(opt.id)}
                      />
                      <span>{opt.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            {acceptsOptionalUrls && (
              <label className="form-field">
                <span>
                  {needsUrls ? '人工导入企业网页（必填，每行 1 条，最多 12 条）' : '指定公开企业网页（选填，每行 1 条，最多 12 条）'}
                </span>
                <textarea
                  name="manualUrls"
                  rows={2}
                  spellCheck={false}
                  disabled={submitting}
                  value={manualUrlsText}
                  onChange={e => setManualUrlsText(e.target.value)}
                  placeholder="https://example-importer.com/contact…"
                />
              </label>
            )}

            <div className="pr-wave2-box" aria-label="Wave 2 规划能力">
              <span className="pr-dim">暂未接入（Wave 2 后端规划，当前已禁用）</span>
              <div className="pr-wave2-row">
                <label className="pr-check is-disabled">
                  <input type="checkbox" disabled/>
                  <span>定期计划（每天 / 每周 / 每月）</span>
                </label>
                <label className="pr-check is-disabled">
                  <input type="checkbox" disabled/>
                  <span>付费数据源与费用上限</span>
                </label>
                <label className="pr-check is-disabled">
                  <input type="checkbox" disabled/>
                  <span>多源凭据中心</span>
                </label>
              </div>
            </div>
          </>
        )}

        {error && (
          <p className="prospecting-inline-error" role="alert">
            {error}
          </p>
        )}

        <div className="modal-actions pr-modal-foot">
          <Btn quiet onClick={onClose} disabled={submitting}>
            取消
          </Btn>
          <Btn type="submit" primary disabled={submitting || isSuper}>
            {submitting
              ? '正在检索公开来源…'
              : isSuper
                ? '暂未接入（Wave 2）'
                : selectedSources.includes('controlled_maps')
                  ? '建立 Maps 核对批次'
                  : '开始搜客'}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

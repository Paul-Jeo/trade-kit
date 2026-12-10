import {useEffect, useRef, useState} from 'react';
import {ArrowLeft, ArrowSquareOut, CaretLeft, CaretRight, MagnifyingGlassPlus, WarningCircle} from '@phosphor-icons/react';
import {customTemplateFor, docTypes, factoryTemplates, presetCompanyTemplates} from './company-templates';
import {languageNames, layoutLanguages} from './companies';
import {phase2, phase5} from './features';
import {docTypeNames, type CompanyProfile, type CompanyTemplate, type DocType, type Language} from './domain';
import {ImagePicker} from './ImagePicker';
import {customTemplateLabels, labelLanguages, templateDefaultTitles, translateMissingTemplateLabels} from './template-labels';
import {
  fetchTemplatePreviewImages,
  fetchTemplatePreviewPdf,
  templateAccentApplicable,
  templateAvailableLanguages,
  templateDefaultLanguage,
  templateKindLabel,
  templateLayoutControlsApplicable,
  templatePrimaryDoc,
  type PreviewPageImage,
} from './template-thumbnails';
import {numericIdentity} from './translation-numbers';
import {readableError} from './ui-errors';
import {useUnsavedChanges} from './UnsavedChanges';
import {Badge, Btn, Input, Modal, Select, Textarea} from './ui';

const contractTexts = [
  ['place', '签订地点'],
  ['latePolicy', '逾期付款、逾期交货的处理方式'],
  ['law', '适用法律'],
  ['forum', '争议处理机构 / 法院'],
] as const;
const contractNumbers = [
  ['prepayment', '预付款比例 %'],
  ['inspectionDays', '验收工作日'],
] as const;
const tradeFields = [
  ['incoterm', '贸易术语'],
  ['payment', '付款方式'],
  ['leadTime', '交货期'],
] as const;
const layoutChoices = ['formal', 'dongming'] as const;

const accentSwatches = [
  {hex: '#194D85', label: '经典深蓝'},
  {hex: '#0F3D5E', label: '深海蓝'},
  {hex: '#1E293B', label: '石墨黑'},
  {hex: '#166534', label: '松柏绿'},
  {hex: '#991B1B', label: '印章红'},
  {hex: '#7C2D12', label: '暖棕'},
] as const;

const fontSizeLabel = {compact: '紧凑字号', standard: '标准字号', large: '较大字号'} as const;
const marginLabel = {compact: '窄边距', standard: '标准边距', wide: '宽边距'} as const;

function LiveTemplateStage({template, docType}: {template: CompanyTemplate; docType: DocType}) {
  const [picked, setPicked] = useState<Language | null>(null);
  const [result, setResult] = useState<{signature: string; pages: PreviewPageImage[]} | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfUrl, setPdfUrl] = useState<{signature: string; url: string} | null>(null);
  const pdfAbort = useRef<AbortController | null>(null);
  const pdfUrlRef = useRef<string | null>(null);

  const languages = templateAvailableLanguages(template, docType);
  const language: Language = docType === 'contract'
    ? 'vi'
    : picked && languages.includes(picked)
      ? picked
      : templateDefaultLanguage(template, docType);
  const signature = JSON.stringify({template, docType, language});

  useEffect(() => {
    setZoomed(false);
    const controller = new AbortController();
    setError('');
    setLoading(true);
    const timer = setTimeout(() => {
      fetchTemplatePreviewImages(template, docType, language, controller.signal)
        .then(pages => {
          if (controller.signal.aborted) return;
          setResult({signature, pages});
          setPageIndex(i => Math.min(i, Math.max(0, pages.length - 1)));
          setLoading(false);
        })
        .catch(err => {
          if (controller.signal.aborted) return;
          setError(readableError(err instanceof Error ? err.message : '', '示例预览没有生成，请重试。'));
          setLoading(false);
        });
    }, 450);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [signature, retry]);

  useEffect(() => {
    pdfAbort.current?.abort();
    pdfAbort.current = null;
    setPdfBusy(false);
    if (pdfUrlRef.current) {
      URL.revokeObjectURL(pdfUrlRef.current);
      pdfUrlRef.current = null;
    }
    setPdfUrl(null);
  }, [signature]);

  useEffect(() => () => {
    pdfAbort.current?.abort();
    if (pdfUrlRef.current) URL.revokeObjectURL(pdfUrlRef.current);
  }, []);

  async function openPdf() {
    if (pdfBusy) return;
    pdfAbort.current?.abort();
    const controller = new AbortController();
    pdfAbort.current = controller;
    setPdfBusy(true);
    try {
      const blob = await fetchTemplatePreviewPdf(template, docType, language, controller.signal);
      if (controller.signal.aborted) return;
      if (pdfUrlRef.current) URL.revokeObjectURL(pdfUrlRef.current);
      const url = URL.createObjectURL(blob);
      pdfUrlRef.current = url;
      setPdfUrl({signature, url});
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(readableError(err instanceof Error ? err.message : '', '示例 PDF 没有生成，请重试。'));
      }
    } finally {
      if (pdfAbort.current === controller) {
        pdfAbort.current = null;
        setPdfBusy(false);
      }
    }
  }

  const isFresh = result?.signature === signature;
  const activePages = isFresh ? result.pages : null;
  const currentPage = activePages?.[Math.min(pageIndex, Math.max(0, activePages.length - 1))];
  const readyPdfUrl = pdfUrl?.signature === signature ? pdfUrl.url : undefined;

  return (
    <aside className="tpl-editor-preview" aria-label="实时样张预览">
      <div className="tpl-preview-bar">
        <div className="tpl-preview-bar-title">
          <h3>实时样张</h3>
          <span className="tpl-preview-doc-tag">{docTypeNames[docType]}</span>
        </div>
        <div className="tpl-preview-bar-controls">
          {docType === 'contract' ? (
            <Badge>{phase5.enabled ? '中外对照' : '中越对照'}</Badge>
          ) : (
            <select
              className="tpl-compact-select"
              aria-label="预览语言"
              value={language}
              onChange={e => setPicked(e.target.value as Language)}
            >
              {languages.map(l => <option key={l} value={l}>{languageNames[l]}</option>)}
            </select>
          )}
          {currentPage && (
            <Btn quiet onClick={() => setZoomed(true)} title="放大查看当前样张">
              <MagnifyingGlassPlus size={15} aria-hidden />放大
            </Btn>
          )}
          {readyPdfUrl ? (
            <a className="btn quiet" href={readyPdfUrl} target="_blank" rel="noopener noreferrer" title="打开已生成的示例 PDF">
              <ArrowSquareOut size={15} aria-hidden />打开 PDF
            </a>
          ) : (
            <Btn quiet disabled={pdfBusy} onClick={() => void openPdf()} title="在新窗口打开真实 PDF">
              <ArrowSquareOut size={15} aria-hidden />{pdfBusy ? '生成中…' : 'PDF'}
            </Btn>
          )}
        </div>
      </div>

      <div className="tpl-preview-canvas">
        {loading && (
          <div className="tpl-stage-status" role="status">正在更新「{docTypeNames[docType]} · {languageNames[language]}」样张…</div>
        )}
        {error && !loading ? (
          <div className="tpl-stage-error" role="alert">
            <WarningCircle size={22} aria-hidden />
            <p>{error}</p>
            <Btn onClick={() => setRetry(n => n + 1)}>重试预览</Btn>
          </div>
        ) : currentPage ? (
          <button
            type="button"
            className="tpl-preview-sheet-btn"
            onClick={() => setZoomed(true)}
            aria-label={`放大查看${docTypeNames[docType]}样张`}
          >
            <img src={currentPage.src} alt={`${docTypeNames[docType]}实时预览`} />
          </button>
        ) : (
          <div className="tpl-stage-skeleton" role="status" aria-label="正在准备示例预览">
            <div className="tpl-skeleton-paper" />
          </div>
        )}

        {activePages && activePages.length > 1 && (
          <div className="tpl-page-nav" aria-label="预览翻页">
            <Btn quiet disabled={pageIndex === 0} onClick={() => setPageIndex(i => Math.max(0, i - 1))}>
              <CaretLeft size={14} aria-hidden />上一页
            </Btn>
            <span className="tpl-page-counter">{pageIndex + 1} / {activePages.length}</span>
            <Btn quiet disabled={pageIndex + 1 >= activePages.length} onClick={() => setPageIndex(i => Math.min(activePages.length - 1, i + 1))}>
              下一页<CaretRight size={14} aria-hidden />
            </Btn>
          </div>
        )}
      </div>

      {zoomed && currentPage && (
        <Modal
          wide
          title={`${template.name || '模板'} · ${docTypeNames[docType]}`}
          subtitle={`${languageNames[language]} · 实时样张`}
          onClose={() => setZoomed(false)}
          className="tpl-zoom-modal"
        >
          <div className="tpl-lightbox-stage">
            <figure className="tpl-stage-sheet">
              <img src={currentPage.src} alt={`${docTypeNames[docType]}高清预览`} />
            </figure>
          </div>
        </Modal>
      )}
    </aside>
  );
}

export function TemplateEditor({
  initial,
  company,
  locked,
  isNew,
  validate,
  onSave,
  onClose,
  onCompanyDetails,
}: {
  initial: CompanyTemplate;
  company: CompanyProfile;
  locked: boolean;
  isNew: boolean;
  validate: (t: CompanyTemplate) => string | undefined;
  onSave: (t: CompanyTemplate, message: string) => Promise<boolean>;
  onClose: () => void;
  onCompanyDetails?: () => void;
}) {
  const [draft, setDraft] = useState(() => structuredClone(initial));
  const [doc, setDoc] = useState<DocType>(() => templatePrimaryDoc(initial));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const dirty = isNew || JSON.stringify(draft) !== JSON.stringify(initial);
  useUnsavedChanges(!locked && dirty);

  const custom = draft.customTemplate;
  const customDocument = customTemplateFor(draft, doc);
  const controls = templateLayoutControlsApplicable(draft);
  const showAccent = templateAccentApplicable(draft);
  const names = customTemplateLabels(draft);
  const entry = draft.docs[doc];
  const paramSheet = phase2.enabled && doc === 'quotation' && draft.docs.quotation.layout === 'paramSheet';
  const visibleColumnCount = entry.columns.filter(c => c.visible).length;

  const edit = (change: (t: CompanyTemplate) => void) => {
    setDraft(previous => {
      const next = structuredClone(previous);
      change(next);
      return next;
    });
    setError('');
  };
  const editDoc = (change: (d: typeof entry) => void) => edit(t => change(t.docs[doc]));

  function changeLayout(layout: CompanyTemplate['layout']) {
    edit(t => {
      const presets = presetCompanyTemplates();
      const oldPacking = presets.find(p => p.layout === t.layout)!.docs.packing.columns;
      if (JSON.stringify(t.docs.packing.columns) === JSON.stringify(oldPacking)) {
        t.docs.packing.columns = presets.find(p => p.layout === layout)!.docs.packing.columns;
      }
      t.layout = layout;
      if (!t.customTemplate && !layoutLanguages(layout).includes(t.language)) t.language = 'zh';
    });
  }

  function move(index: number, offset: number) {
    editDoc(d => {
      const [column] = d.columns.splice(index, 1);
      d.columns.splice(index + offset, 0, column);
    });
  }

  async function translate(save: boolean, name?: string) {
    setError('');
    setNotice('');
    const next = {
      ...draft,
      labels: Object.fromEntries(names.filter(n => Object.hasOwn(draft.labels, n)).map(n => [n, draft.labels[n]])),
    };
    if (save) {
      const problem = validate(next);
      if (problem) {
        setError(problem);
        return;
      }
      if (
        Object.entries(next.labels).some(([source, entries]) =>
          Object.values(entries).some(l => l.manual && numericIdentity(source) !== numericIdentity(l.text)),
        )
      ) {
        setError('外文名称里的数字和中文不一样，请先改中文原文');
        return;
      }
    }
    setBusy(true);
    try {
      const {labels, message} = await translateMissingTemplateLabels(next, name ? [name] : names);
      next.labels = labels;
      setDraft(next);
      setNotice(message);
      if (save && !(await onSave(next, message))) setError('还没有保存成功，请先查看页面上方的提示。');
    } catch {
      setError('还没有保存成功，请重试。');
    } finally {
      setBusy(false);
    }
  }

  const layoutSummaryParts = [
    controls.paper ? (draft.paper === 'landscape' ? '横向 A4' : '竖向 A4') : null,
    controls.typography ? fontSizeLabel[draft.layoutOptions.fontSize ?? 'standard'] : null,
    controls.typography ? marginLabel[draft.layoutOptions.margin ?? 'standard'] : null,
    controls.fallbackLayout
      ? (custom ? `其余单据用${draft.layout === 'dongming' ? '东明经典' : '正式'}` : `${draft.layout === 'dongming' ? '东明经典' : '正式'}版式`)
      : null,
  ].filter(Boolean);

  const sourceHint = custom
    ? custom.sourceFilename
      ? `导入自 ${custom.sourceFilename}`
      : factoryTemplates[custom.builtinId as keyof typeof factoryTemplates]?.name ?? templateKindLabel(draft)
    : templateKindLabel(draft);

  const pendingLabelCount = names.filter(name => {
    const t = Object.hasOwn(draft.labels, name) ? draft.labels[name] : {};
    return labelLanguages.some(l => !t[l]?.text.trim());
  }).length;

  return (
    <section className="panel company-template-editor tpl-editor-panel">
      <header className="tpl-editor-topbar">
        <div className="tpl-editor-topbar-left">
          <Btn quiet disabled={busy} onClick={onClose}>
            <ArrowLeft size={16} aria-hidden />
            {!locked && dirty ? '放弃修改' : '返回模板管理'}
          </Btn>
          <div className="tpl-editor-title">
            <h2>{locked ? '查看模板' : isNew ? '新建模板' : '修改模板'}</h2>
            <span className="tpl-editor-source">{sourceHint}</span>
            {!locked && dirty && <Badge>未保存</Badge>}
          </div>
        </div>
        {!locked && (
          <div className="tpl-editor-topbar-actions">
            <Btn primary disabled={busy || !dirty} onClick={() => void translate(true)}>
              {busy ? '正在保存…' : '保存模板'}
            </Btn>
          </div>
        )}
      </header>

      {error && <div className="validation tpl-editor-alert" role="alert">{error}</div>}
      {notice && <p className="tpl-editor-notice" role="status">{notice}</p>}

      <div className="tpl-editor-split">
        <div className="tpl-editor-form">
          <section className="tpl-card-section">
            <div className="tpl-section-title-row">
              <h3>基础信息与品牌</h3>
            </div>
            <fieldset className="tpl-form-stack tpl-fieldset-bare tpl-fieldset-top" disabled={locked || busy}>
              <Input label="模板名称" required value={draft.name} onChange={v => edit(t => {t.name = v;})} />
              <div className="form-grid two">
                <Select label="默认语言" value={draft.language} onChange={v => edit(t => {t.language = v as Language;})}>
                  {layoutLanguages(custom ? 'formal' : draft.layout).map(l => (
                    <option key={l} value={l}>{languageNames[l]}</option>
                  ))}
                </Select>
                <Select label="默认收款账号" value={draft.bankId} onChange={v => edit(t => {t.bankId = v;})}>
                  <option value="">不带入收款账号</option>
                  {company.banks?.map(b => (
                    <option key={b.id} value={b.id} disabled={b.disabled && b.id !== draft.bankId}>
                      {b.name}{b.disabled ? '（已停用）' : ''}
                    </option>
                  ))}
                </Select>
              </div>

              {controls.bilingual && (
                <label className="tpl-toggle-row">
                  <input
                    type="checkbox"
                    checked={!!custom?.bilingualLabels}
                    onChange={e => {
                      const value = e.target.checked;
                      edit(t => {
                        if (t.customTemplate) t.customTemplate.bilingualLabels = value;
                      });
                    }}
                  />
                  <span>
                    <strong>中外文双语标签</strong>
                    <small>表头与栏目自动显示英文 / 中文对照</small>
                  </span>
                </label>
              )}

              {showAccent && (
                <div className="tpl-accent-picker">
                  <span className="tpl-field-label">单据主色</span>
                  <div className="tpl-swatch-row" role="group" aria-label="选择单据主色">
                    {accentSwatches.map(swatch => {
                      const active = draft.accent.toUpperCase() === swatch.hex.toUpperCase();
                      return (
                        <button
                          key={swatch.hex}
                          type="button"
                          className={`tpl-swatch${active ? ' is-active' : ''}`}
                          style={{backgroundColor: swatch.hex}}
                          aria-label={swatch.label}
                          aria-pressed={active}
                          title={swatch.label}
                          onClick={() => edit(t => {t.accent = swatch.hex;})}
                        />
                      );
                    })}
                    <label className="tpl-color-custom" title="自定义主色">
                      <input
                        type="color"
                        aria-label="自定义单据颜色"
                        value={draft.accent}
                        onChange={e => edit(t => {t.accent = e.target.value;})}
                      />
                      <span>{draft.accent.toUpperCase()}</span>
                    </label>
                  </div>
                </div>
              )}

              <div className="tpl-logo-block">
                <div className="tpl-logo-picker-col">
                  <span className="tpl-field-label">公司标志（Logo）</span>
                  <ImagePicker label="公司标志" value={draft.logo} onChange={v => edit(t => {t.logo = v;})} />
                </div>
                <div className="tpl-company-callout">
                  <small>当前抬头</small>
                  <strong>{company.name}</strong>
                  {!locked && onCompanyDetails && (
                    <Btn quiet onClick={onCompanyDetails}>去公司资料修改抬头</Btn>
                  )}
                </div>
              </div>
            </fieldset>
          </section>

          <section className="tpl-card-section">
            <div className="tpl-section-title-row">
              <h3>各单据默认内容</h3>
              {custom && <span className="tpl-section-sub">带蓝点为专属版式单据</span>}
            </div>
            <div className="tpl-doc-tabs" role="tablist" aria-label="编辑单据">
              {docTypes.map(type => {
                const dedicated = Boolean(custom && customTemplateFor(draft, type));
                return (
                  <button
                    key={type}
                    type="button"
                    role="tab"
                    aria-selected={type === doc}
                    className={type === doc ? 'is-active' : ''}
                    onClick={() => setDoc(type)}
                  >
                    {docTypeNames[type]}
                    {dedicated && <span className="tpl-doc-dot" aria-hidden />}
                  </button>
                );
              })}
            </div>

            {custom && !customDocument && (
              <p className="tpl-inline-hint">
                「{docTypeNames[doc]}」不在导入/工厂专属版式范围内，开单时自动沿用通用的{draft.layout === 'dongming' ? '东明经典' : '正式'}版式。
              </p>
            )}

            <fieldset className="tpl-form-stack tpl-fieldset-bare" disabled={locked || busy}>
              <Input
                label="单据标题"
                placeholder={`默认：${templateDefaultTitles[doc]}`}
                value={entry.title}
                onChange={v => editDoc(d => {d.title = v;})}
              />

              {doc === 'quotation' && (
                <div className="form-grid two">
                  {tradeFields.map(([key, label]) => (
                    <Input
                      key={key}
                      label={label}
                      value={draft.trade[key]}
                      onChange={v => edit(t => {t.trade[key] = v;})}
                    />
                  ))}
                </div>
              )}

              <Textarea
                label="默认条款和备注（每行一条）"
                value={entry.terms.join('\n')}
                onChange={v => editDoc(d => {d.terms = v.split('\n');})}
              />

              {doc === 'contract' && (
                <div className="tpl-contract-block">
                  <h4>销售合同默认值</h4>
                  {contractTexts.map(([key, label]) => (
                    <div className="form-grid two" key={key}>
                      <Input
                        label={label}
                        value={draft.contract[key].zh}
                        onChange={v => edit(t => {t.contract[key].zh = v;})}
                      />
                      <Input
                        label={label + '（越南文）'}
                        value={draft.contract[key].vi}
                        onChange={v => edit(t => {t.contract[key].vi = v;})}
                      />
                    </div>
                  ))}
                  <div className="form-grid two">
                    {contractNumbers.map(([key, label]) => (
                      <Input
                        key={key}
                        label={label}
                        value={draft.contract[key]}
                        onChange={v => edit(t => {t.contract[key] = v;})}
                      />
                    ))}
                  </div>
                </div>
              )}
            </fieldset>

            {!customDocument && (doc === 'quotation' || entry.columns.length > 0) && (
              <details className="tpl-disclosure">
                <summary>
                  <strong>表格版式与栏目</strong>
                  <span className="tpl-disclosure-summary">
                    {paramSheet ? '参数表版式' : `已显示 ${visibleColumnCount} / ${entry.columns.length} 列`}
                  </span>
                </summary>
                <fieldset className="tpl-disclosure-body tpl-fieldset-bare" disabled={locked || busy}>
                  {doc === 'quotation' && phase2.enabled && (
                    <Select
                      label="报价单版式"
                      value={paramSheet ? 'paramSheet' : ''}
                      onChange={v =>
                        edit(t => {
                          if (v === 'paramSheet') t.docs.quotation.layout = 'paramSheet';
                          else delete t.docs.quotation.layout;
                        })
                      }
                    >
                      <option value="">产品表（标准表格）</option>
                      <option value="paramSheet">参数表（每款产品独立图文块）</option>
                    </Select>
                  )}
                  {paramSheet ? (
                    <p className="tpl-inline-hint">参数表按产品分块排版，无需单独设置表格栏目。</p>
                  ) : (
                    !!entry.columns.length && (
                      <ul className="template-columns">
                        {entry.columns.map((column, i) => (
                          <li key={column.key}>
                            <label className="tpl-col-check">
                              <input
                                type="checkbox"
                                aria-label={`显示 ${column.label}`}
                                checked={column.visible}
                                onChange={e => {
                                  const value = e.target.checked;
                                  editDoc(d => {d.columns[i].visible = value;});
                                }}
                              />
                              <span>显示</span>
                            </label>
                            <Input
                              label={`栏目名称 ${i + 1}`}
                              value={column.label}
                              onChange={v => editDoc(d => {d.columns[i].label = v;})}
                            />
                            <Btn quiet disabled={i === 0} onClick={() => move(i, -1)} title={`上移 ${column.label}`}>↑</Btn>
                            <Btn quiet disabled={i + 1 === entry.columns.length} onClick={() => move(i, 1)} title={`下移 ${column.label}`}>↓</Btn>
                          </li>
                        ))}
                      </ul>
                    )
                  )}
                </fieldset>
              </details>
            )}
          </section>

          {layoutSummaryParts.length > 0 && (
            <details className="tpl-disclosure tpl-card-disclosure">
              <summary>
                <strong>版面与纸张微调</strong>
                <span className="tpl-disclosure-summary">{layoutSummaryParts.join(' · ')}</span>
              </summary>
              <fieldset className="tpl-disclosure-body tpl-fieldset-bare" disabled={locked || busy}>
                <div className="form-grid two">
                  {controls.fallbackLayout && (
                    <Select
                      label={custom ? '其余单据的通用版式' : '基础版式'}
                      value={draft.layout}
                      onChange={v => changeLayout(v as CompanyTemplate['layout'])}
                    >
                      {layoutChoices.map(l => (
                        <option key={l} value={l}>{l === 'formal' ? '正式' : '东明经典'}</option>
                      ))}
                    </Select>
                  )}
                  {controls.paper && (
                    <Select label="纸张方向" value={draft.paper} onChange={v => edit(t => {t.paper = v as CompanyTemplate['paper'];})}>
                      <option value="portrait">竖向 A4</option>
                      <option value="landscape">横向 A4</option>
                    </Select>
                  )}
                  {controls.typography && (
                    <>
                      <Select
                        label={controls.typographyFallbackOnly ? '其余单据字号' : '字号'}
                        value={draft.layoutOptions.fontSize ?? 'standard'}
                        onChange={v => edit(t => {t.layoutOptions.fontSize = v as CompanyTemplate['layoutOptions']['fontSize'];})}
                      >
                        <option value="compact">紧凑（小）</option>
                        <option value="standard">标准</option>
                        <option value="large">宽松（大）</option>
                      </Select>
                      <Select
                        label={controls.typographyFallbackOnly ? '其余单据页边距' : '页边距'}
                        value={draft.layoutOptions.margin ?? 'standard'}
                        onChange={v => edit(t => {t.layoutOptions.margin = v as CompanyTemplate['layoutOptions']['margin'];})}
                      >
                        <option value="compact">窄</option>
                        <option value="standard">标准</option>
                        <option value="wide">宽</option>
                      </Select>
                    </>
                  )}
                </div>
                {controls.fallbackAccent && (
                  <div className="tpl-accent-picker">
                    <span className="tpl-field-label">其余通用单据主色</span>
                    <div className="tpl-swatch-row" role="group" aria-label="选择其余通用单据主色">
                      {accentSwatches.map(swatch => {
                        const active = draft.accent.toUpperCase() === swatch.hex.toUpperCase();
                        return (
                          <button
                            key={swatch.hex}
                            type="button"
                            className={`tpl-swatch${active ? ' is-active' : ''}`}
                            style={{backgroundColor: swatch.hex}}
                            aria-label={swatch.label}
                            aria-pressed={active}
                            title={swatch.label}
                            onClick={() => edit(t => {t.accent = swatch.hex;})}
                          />
                        );
                      })}
                      <label className="tpl-color-custom" title="自定义主色">
                        <input
                          type="color"
                          aria-label="自定义其余通用单据颜色"
                          value={draft.accent}
                          onChange={e => edit(t => {t.accent = e.target.value;})}
                        />
                        <span>{draft.accent.toUpperCase()}</span>
                      </label>
                    </div>
                  </div>
                )}
              </fieldset>
            </details>
          )}

          {!!names.length && (
            <details className="tpl-disclosure tpl-card-disclosure">
              <summary>
                <strong>自定义标题与栏目译法</strong>
                <span className="tpl-disclosure-summary">
                  {pendingLabelCount > 0 ? `${pendingLabelCount} 项待翻译（保存时自动补齐）` : `已配置 ${names.length} 项`}
                </span>
              </summary>
              <fieldset className="tpl-disclosure-body tpl-fieldset-bare" disabled={locked || busy}>
                {names.map(name => {
                  const translations = Object.hasOwn(draft.labels, name) ? draft.labels[name] : {};
                  const missing = labelLanguages.some(l => !translations[l]?.text.trim());
                  return (
                    <section key={name} className="template-label">
                      <div className="section-heading">
                        <h4>{name}</h4>
                        {missing && !locked && (
                          <Btn quiet onClick={() => void translate(false, name)}>自动翻译</Btn>
                        )}
                      </div>
                      <div className="form-grid two">
                        {labelLanguages.map(l => (
                          <Input
                            key={l}
                            label={languageNames[l]}
                            value={translations[l]?.text ?? ''}
                            placeholder="保存时自动翻译"
                            hint={translations[l]?.manual ? '手动填写' : undefined}
                            onChange={v =>
                              edit(t => {
                                const entries = {...(Object.hasOwn(t.labels, name) ? t.labels[name] : {})};
                                if (v.trim()) entries[l] = {text: v, manual: true};
                                else delete entries[l];
                                t.labels = {...t.labels, [name]: entries};
                              })
                            }
                          />
                        ))}
                      </div>
                    </section>
                  );
                })}
              </fieldset>
            </details>
          )}

          {!locked && (
            <div className="tpl-editor-bottom-bar">
              <span className="tpl-dirty-hint">{dirty ? '已做修改，点击右侧保存生效' : '当前内容已是最新'}</span>
              <Btn primary disabled={busy || !dirty} onClick={() => void translate(true)}>
                {busy ? '正在保存…' : '保存模板'}
              </Btn>
            </div>
          )}
        </div>

        <LiveTemplateStage template={draft} docType={doc} />
      </div>
    </section>
  );
}

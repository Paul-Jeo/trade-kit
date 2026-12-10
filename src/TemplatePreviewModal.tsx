import {useEffect, useRef, useState} from 'react';
import {ArrowSquareOut, CaretLeft, CaretRight, CheckCircle, CopySimple, PencilSimple, WarningCircle} from '@phosphor-icons/react';
import {customTemplateFor, docTypes} from './company-templates';
import {languageNames} from './companies';
import {docTypeNames, type CompanyTemplate, type DocType, type Language} from './domain';
import {
  canUseStaticLightbox,
  fetchTemplatePreviewImages,
  fetchTemplatePreviewPdf,
  templateAvailableLanguages,
  templateCoverUrl,
  templateDefaultLanguage,
  templateKindLabel,
  templatePrimaryDoc,
  type PreviewPageImage,
} from './template-thumbnails';
import {readableError} from './ui-errors';
import {Badge, Btn, Modal} from './ui';

export function TemplatePreviewModal({
  template,
  isPreset,
  isDefault,
  canEdit,
  busy,
  onClose,
  onEdit,
  onCopy,
  onSetDefault,
}: {
  template: CompanyTemplate;
  isPreset: boolean;
  isDefault: boolean;
  canEdit: boolean;
  busy: boolean;
  onClose: () => void;
  onEdit?: () => void;
  onCopy?: () => void;
  onSetDefault?: () => void;
}) {
  const [docType, setDocType] = useState<DocType>(() => templatePrimaryDoc(template));
  const [pickedLang, setPickedLang] = useState<Language | null>(null);
  const [result, setResult] = useState<{signature: string; pages: PreviewPageImage[]} | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfUrl, setPdfUrl] = useState<{signature: string; url: string} | null>(null);
  const pdfAbort = useRef<AbortController | null>(null);
  const pdfUrlRef = useRef<string | null>(null);

  const availableLanguages = templateAvailableLanguages(template, docType);
  const language: Language = docType === 'contract'
    ? 'vi'
    : pickedLang && availableLanguages.includes(pickedLang)
      ? pickedLang
      : templateDefaultLanguage(template, docType);

  const staticUrl = canUseStaticLightbox(template, docType, language)
    ? templateCoverUrl(template, docType, 'large')
    : undefined;
  const customApplies = Boolean(customTemplateFor(template, docType));
  const hasCustom = Boolean(template.customTemplate);
  const signature = JSON.stringify({id: template.id, revision: template.revision, docType, language, staticUrl: staticUrl ?? ''});

  useEffect(() => {
    setPageIndex(0);
    setError('');
    if (staticUrl) {
      setResult({signature, pages: [{width: 1240, height: 1754, src: staticUrl}]});
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    fetchTemplatePreviewImages(template, docType, language, controller.signal)
      .then(pages => {
        if (controller.signal.aborted) return;
        setResult({signature, pages});
        setPageIndex(0);
        setLoading(false);
      })
      .catch(err => {
        if (controller.signal.aborted) return;
        setError(readableError(err instanceof Error ? err.message : '', '示例预览没有生成，请重试。'));
        setLoading(false);
      });
    return () => controller.abort();
  }, [signature, template, docType, language, staticUrl, retry]);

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
    setError('');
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
  const subtitle = hasCustom && !customApplies
    ? `${templateKindLabel(template)} · 「${docTypeNames[docType]}」将使用通用${template.layout === 'dongming' ? '东明经典' : '正式'}版式`
    : `${templateKindLabel(template)} · A4 样张预览`;

  return (
    <Modal wide title={template.name} subtitle={subtitle} onClose={onClose} className="tpl-lightbox">
      <div className="tpl-lightbox-toolbar">
        <div className="tpl-doc-tabs" role="tablist" aria-label="切换预览单据">
          {docTypes.map(type => {
            const dedicated = hasCustom && Boolean(customTemplateFor(template, type));
            return (
              <button
                key={type}
                type="button"
                role="tab"
                aria-selected={docType === type}
                className={docType === type ? 'is-active' : ''}
                onClick={() => setDocType(type)}
              >
                {docTypeNames[type]}
                {dedicated && <span className="tpl-doc-dot" title="使用该模板专属版式" aria-hidden />}
              </button>
            );
          })}
        </div>

        <div className="tpl-lightbox-controls">
          {docType === 'contract' ? (
            <Badge>中越对照</Badge>
          ) : (
            <label className="tpl-inline-select">
              <span>语言</span>
              <select
                aria-label="预览语言"
                value={language}
                onChange={e => setPickedLang(e.target.value as Language)}
              >
                {availableLanguages.map(l => (
                  <option key={l} value={l}>{languageNames[l]}</option>
                ))}
              </select>
            </label>
          )}
          {readyPdfUrl ? (
            <a className="btn quiet" href={readyPdfUrl} target="_blank" rel="noopener noreferrer">
              <ArrowSquareOut size={15} aria-hidden />打开 PDF
            </a>
          ) : (
            <Btn quiet disabled={pdfBusy} onClick={() => void openPdf()}>
              <ArrowSquareOut size={15} aria-hidden />
              {pdfBusy ? '生成 PDF…' : '新窗口看 PDF'}
            </Btn>
          )}
        </div>
      </div>

      <div className="tpl-lightbox-stage">
        {loading && (
          <div className="tpl-stage-status" role="status">
            正在生成「{docTypeNames[docType]} · {languageNames[language]}」样张…
          </div>
        )}

        {error && !loading ? (
          <div className="tpl-stage-error" role="alert">
            <WarningCircle size={24} aria-hidden />
            <p>{error}</p>
            <Btn onClick={() => setRetry(n => n + 1)}>重试预览</Btn>
          </div>
        ) : currentPage ? (
          <figure className="tpl-stage-sheet">
            <img
              src={currentPage.src}
              alt={`${template.name} · ${docTypeNames[docType]}样张`}
            />
          </figure>
        ) : (
          <div className="tpl-stage-skeleton" role="status" aria-label="正在加载样张">
            <div className="tpl-skeleton-paper" />
          </div>
        )}

        {activePages && activePages.length > 1 && (
          <div className="tpl-page-nav" aria-label="翻页">
            <Btn quiet disabled={pageIndex === 0} onClick={() => setPageIndex(i => Math.max(0, i - 1))} title="上一页">
              <CaretLeft size={15} aria-hidden />上一页
            </Btn>
            <span className="tpl-page-counter">{pageIndex + 1} / {activePages.length}</span>
            <Btn quiet disabled={pageIndex + 1 >= activePages.length} onClick={() => setPageIndex(i => Math.min(activePages.length - 1, i + 1))} title="下一页">
              下一页<CaretRight size={15} aria-hidden />
            </Btn>
          </div>
        )}
      </div>

      <div className="tpl-lightbox-footer">
        <div className="tpl-lightbox-meta">
          {isDefault && <Badge>当前默认模板</Badge>}
          {template.disabled && <Badge>已停用</Badge>}
          {hasCustom && <span className="tpl-meta-hint">带蓝点的单据使用专属版式</span>}
        </div>
        <div className="row-actions">
          {isPreset ? (
            canEdit && onCopy && (
              <Btn primary disabled={busy} onClick={onCopy}>
                <CopySimple size={15} aria-hidden />复制到本公司
              </Btn>
            )
          ) : (
            <>
              {canEdit && !isDefault && !template.disabled && onSetDefault && (
                <Btn disabled={busy} onClick={onSetDefault}>
                  <CheckCircle size={15} aria-hidden />设为默认
                </Btn>
              )}
              {onEdit && (
                <Btn primary disabled={busy} onClick={onEdit}>
                  <PencilSimple size={15} aria-hidden />{canEdit ? '修改模板' : '查看详情'}
                </Btn>
              )}
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}


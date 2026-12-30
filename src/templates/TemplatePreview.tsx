import {useEffect, useMemo, useRef, useState, type ReactNode} from 'react';
import {ArrowSquareOut, CaretLeft, CaretRight, MagnifyingGlassPlus, WarningCircle} from '@phosphor-icons/react';
import {languageNames} from '../companies';
import {docTypeNames, type CompanyTemplate, type DocType, type Language} from '../domain';
import {phase5} from '../features';
import {buildBrowserTemplatePreviewHtml, canRenderBrowserSandboxPreview} from '../template-browser-preview';
import {Badge, Btn, Modal} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  canUseStaticLightbox, fetchTemplatePreviewImages, fetchTemplatePreviewPdf,
  templateAvailableLanguages, templateCoverUrl, templateDefaultLanguage, type PreviewPageImage,
} from './thumbnails';

export function SandboxHtmlSheet({html, landscape, title, zoomed = false}: {
  html: string; landscape: boolean; title: string; zoomed?: boolean;
}) {
  return (
    <div className={`tpl-sandbox-sheet${landscape ? ' is-landscape' : ''}${zoomed ? ' is-zoom' : ''}`}>
      <iframe sandbox="" srcDoc={html} title={title} className="tpl-sandbox-iframe"/>
    </div>
  );
}

// The gallery can display a static cover or 0ms sandbox preview. The editor renders HTML drafts at 0ms in a sandboxed iframe.
export function useTemplatePreview(template: CompanyTemplate, docType: DocType, mode: 'editor' | 'gallery') {
  const editing = mode === 'editor';
  const [pickedLang, setPickedLang] = useState<Language | null>(null);
  const [result, setResult] = useState<{signature: string; pages: PreviewPageImage[]} | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const isSandbox = canRenderBrowserSandboxPreview(template, docType);
  const [loading, setLoading] = useState(editing && !isSandbox);
  const [imageError, setImageError] = useState('');
  const [pdfError, setPdfError] = useState('');
  const [retry, setRetry] = useState(0);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfUrl, setPdfUrl] = useState<{signature: string; url: string} | null>(null);
  const pdfAbort = useRef<AbortController | null>(null);
  const pdfUrlRef = useRef<string | null>(null);
  const templateRef = useRef(template);
  templateRef.current = template;

  const availableLanguages = templateAvailableLanguages(template, docType);
  const language: Language = docType === 'contract' ? 'vi'
    : pickedLang && availableLanguages.includes(pickedLang) ? pickedLang : templateDefaultLanguage(template, docType);
  const staticUrl = !editing && !isSandbox && canUseStaticLightbox(template, docType, language)
    ? templateCoverUrl(template, docType, 'large') : undefined;
  const signature = JSON.stringify({template, docType, language, staticUrl: staticUrl ?? ''});

  const sandbox = useMemo(() => {
    if (!isSandbox) return {html: '', error: ''};
    try {
      return {html: buildBrowserTemplatePreviewHtml(template, docType, language), error: ''};
    } catch (err) {
      return {html: '', error: readableError(err instanceof Error ? err.message : '', '示例预览没有生成，请重试。')};
    }
  }, [isSandbox, template, docType, language]);

  useEffect(() => {
    if (!editing) setPageIndex(0);
    setImageError('');
    if (isSandbox) { setLoading(false); return; }
    if (staticUrl) { setResult({signature, pages: [{width: 1240, height: 1754, src: staticUrl}]}); setLoading(false); return; }
    const controller = new AbortController();
    setLoading(true);
    async function load() {
      try {
        const pages = await fetchTemplatePreviewImages(templateRef.current, docType, language, controller.signal);
        if (controller.signal.aborted) return;
        setResult({signature, pages});
        setPageIndex(i => (editing ? Math.min(i, Math.max(0, pages.length - 1)) : 0));
      } catch (err) {
        if (!controller.signal.aborted) setImageError(readableError(err instanceof Error ? err.message : '', '示例预览没有生成，请重试。'));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    const timer = editing ? setTimeout(load, 450) : undefined;
    if (!editing) void load();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [signature, docType, language, staticUrl, retry, editing, isSandbox]);

  useEffect(() => {
    pdfAbort.current?.abort(); pdfAbort.current = null; setPdfBusy(false); setPdfError('');
    if (pdfUrlRef.current) { URL.revokeObjectURL(pdfUrlRef.current); pdfUrlRef.current = null; }
    setPdfUrl(null);
  }, [signature]);

  useEffect(() => () => {
    pdfAbort.current?.abort(); pdfAbort.current = null;
    if (pdfUrlRef.current) { URL.revokeObjectURL(pdfUrlRef.current); pdfUrlRef.current = null; }
  }, []);

  async function openPdf() {
    if (pdfBusy) return;
    pdfAbort.current?.abort();
    const controller = new AbortController();
    pdfAbort.current = controller;
    setPdfBusy(true);
    setPdfError('');
    try {
      const blob = await fetchTemplatePreviewPdf(templateRef.current, docType, language, controller.signal);
      if (controller.signal.aborted) return;
      if (pdfUrlRef.current) URL.revokeObjectURL(pdfUrlRef.current);
      const url = URL.createObjectURL(blob);
      pdfUrlRef.current = url;
      setPdfUrl({signature, url});
      setPdfError('');
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      if (!controller.signal.aborted) setPdfError(readableError(err instanceof Error ? err.message : '', '示例 PDF 没有生成，请重试。'));
    } finally {
      if (pdfAbort.current === controller) { pdfAbort.current = null; setPdfBusy(false); }
    }
  }

  const activePages = result?.signature === signature ? result.pages : null;
  const currentPage = activePages?.[Math.min(pageIndex, Math.max(0, activePages.length - 1))];
  const readyPdfUrl = pdfUrl?.signature === signature ? pdfUrl.url : undefined;
  return {
    signature, language, availableLanguages, setPickedLang, loading,
    imageError: isSandbox ? sandbox.error : imageError,
    pdfError, retry, setRetry, pdfBusy, openPdf, readyPdfUrl, currentPage, activePages, pageIndex, setPageIndex,
    isSandbox, sandboxHtml: sandbox.html,
  };
}

export function TemplatePdfButton({readyPdfUrl, pdfBusy, openPdf, idleLabel, busyLabel, readyTitle, idleTitle}: {
  readyPdfUrl?: string; pdfBusy: boolean; openPdf: () => Promise<void>;
  idleLabel: string; busyLabel: string; readyTitle?: string; idleTitle?: string;
}) {
  return readyPdfUrl
    ? <a className="btn quiet" href={readyPdfUrl} target="_blank" rel="noopener noreferrer" title={readyTitle}><ArrowSquareOut size={15} aria-hidden/>打开 PDF</a>
    : <Btn quiet disabled={pdfBusy} onClick={() => void openPdf()} title={idleTitle}><ArrowSquareOut size={15} aria-hidden/>{pdfBusy ? busyLabel : idleLabel}</Btn>;
}

export function TemplatePreviewPages({preview, statusText, skeletonLabel, navLabel, errorIconSize, navIconSize, pageNode}: {
  preview: ReturnType<typeof useTemplatePreview>; statusText: string; skeletonLabel: string; navLabel: string;
  errorIconSize: number; navIconSize: number; pageNode: (page: PreviewPageImage) => ReactNode;
}) {
  const {loading, imageError, pdfError, setRetry, pdfBusy, openPdf, currentPage, activePages, pageIndex, setPageIndex} = preview;
  return <>
    {loading && <div className="tpl-stage-status" role="status">{statusText}</div>}
    {pdfError && <div className="validation row-actions" role="alert">
      <span>{pdfError}</span>
      <Btn quiet disabled={pdfBusy} onClick={() => void openPdf()}>重试 PDF</Btn>
    </div>}
    {imageError && !loading ? <div className="tpl-stage-error" role="alert">
      <WarningCircle size={errorIconSize} aria-hidden/><p>{imageError}</p>
      <Btn onClick={() => setRetry(n => n + 1)}>重试预览</Btn>
    </div> : currentPage ? pageNode(currentPage) : (
      <div className="tpl-stage-skeleton" role="status" aria-label={skeletonLabel}><div className="tpl-skeleton-paper"/></div>
    )}
    {activePages && activePages.length > 1 && <div className="tpl-page-nav" aria-label={navLabel}>
      <Btn quiet disabled={pageIndex === 0} onClick={() => setPageIndex(i => Math.max(0, i - 1))} title="上一页"><CaretLeft size={navIconSize} aria-hidden/>上一页</Btn>
      <span className="tpl-page-counter">{pageIndex + 1} / {activePages.length}</span>
      <Btn quiet disabled={pageIndex + 1 >= activePages.length} onClick={() => setPageIndex(i => Math.min(activePages.length - 1, i + 1))} title="下一页">下一页<CaretRight size={navIconSize} aria-hidden/></Btn>
    </div>}
  </>;
}

export function LiveTemplateStage({template, docType}: {template: CompanyTemplate; docType: DocType}) {
  const [zoomed, setZoomed] = useState(false);
  const preview = useTemplatePreview(template, docType, 'editor');
  const {signature, language, availableLanguages, setPickedLang, retry, pdfBusy, openPdf, readyPdfUrl, currentPage, isSandbox, sandboxHtml} = preview;
  useEffect(() => setZoomed(false), [signature, retry]);
  const canZoom = Boolean(isSandbox ? sandboxHtml : currentPage);

  return <aside className="tpl-editor-preview" aria-label="实时样张预览">
    <div className="tpl-preview-bar">
      <div className="tpl-preview-bar-title"><h3>实时样张</h3><span className="tpl-preview-doc-tag">{docTypeNames[docType]}</span></div>
      <div className="tpl-preview-bar-controls">
        {docType === 'contract' ? <Badge>{phase5.enabled ? '中外对照' : '中越对照'}</Badge> : (
          <select className="tpl-compact-select" aria-label="预览语言" value={language} onChange={e => setPickedLang(e.target.value as Language)}>
            {availableLanguages.map(l => <option key={l} value={l}>{languageNames[l]}</option>)}
          </select>
        )}
        {canZoom && <Btn quiet onClick={() => setZoomed(true)} title="放大查看当前样张"><MagnifyingGlassPlus size={15} aria-hidden/>放大</Btn>}
        <TemplatePdfButton readyPdfUrl={readyPdfUrl} pdfBusy={pdfBusy} openPdf={openPdf} idleLabel="PDF" busyLabel="生成中…" readyTitle="打开已生成的示例 PDF" idleTitle="在新窗口打开真实 PDF"/>
      </div>
    </div>
    <div className="tpl-preview-canvas">
      {isSandbox && sandboxHtml ? (
        <SandboxHtmlSheet html={sandboxHtml} landscape={template.paper === 'landscape'} title={`${docTypeNames[docType]}实时预览`}/>
      ) : (
        <TemplatePreviewPages preview={preview} statusText={`正在更新「${docTypeNames[docType]} · ${languageNames[language]}」样张…`}
          skeletonLabel="正在准备示例预览" navLabel="预览翻页" errorIconSize={22} navIconSize={14}
          pageNode={page => <button type="button" className="tpl-preview-sheet-btn" onClick={() => setZoomed(true)} aria-label={`放大查看${docTypeNames[docType]}样张`}><img src={page.src} alt={`${docTypeNames[docType]}实时预览`}/></button>}/>
      )}
    </div>
    {zoomed && canZoom && <Modal wide title={`${template.name || '模板'} · ${docTypeNames[docType]}`} subtitle={`${languageNames[language]} · 实时样张`} onClose={() => setZoomed(false)} className="tpl-zoom-modal">
      <div className="tpl-lightbox-stage">
        {isSandbox && sandboxHtml
          ? <SandboxHtmlSheet html={sandboxHtml} landscape={template.paper === 'landscape'} title={`${docTypeNames[docType]}高清预览`} zoomed/>
          : currentPage && <figure className="tpl-stage-sheet"><img src={currentPage.src} alt={`${docTypeNames[docType]}高清预览`}/></figure>}
      </div>
    </Modal>}
  </aside>;
}

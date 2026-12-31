import {useEffect, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {PreparedOrderPreview, type ReadyPdf} from './LiveQuotePreview';
import {sealNote, useSealHash} from '../shared/SealPicker';
import {useHasUnsavedChanges} from '../shared/UnsavedChanges';
import {languageNames, layoutLanguages, orderCompany} from '../companies';
import {docTypes, documentTemplate, orderDocumentTypes, orderLayoutIn} from '../documents';
import {docTypeNames, type DocType, type Language, type Quote, type QuoteIssue} from '../domain';
import {phase3, phase6} from '../features';
import {contractLanguageName, englishIdentityProblem, needsContractTranslation, usesEnglishIdentity, type Localization, type TranslationLanguage} from '../localization';
import {downloadPdf, generatePdf, retryPdfJob, sealChangedMessage, type PdfLocalization} from '../shared/pdf-client';
import {readTranslation} from '../shared/translation-client';
import {useStore} from '../shared/store-context';
import {useOrderIssues} from './useOrderIssues';
import {Btn, Empty} from '../shared/ui';
import {buildOrderArchive, fallbackXlsxFilename, orderExportDocuments, parseContentDispositionFilename} from './export';
import {contractLanguage, previewJobs, previewLanguage} from './preview';

// Downloading always asks the server, so a page opened before the seal changed cannot hand out the old seal.
function DownloadPdfButton({q, doc, language, localization, sealHash, enabled}: {
  q: Quote; doc: DocType; language: Language; localization?: PdfLocalization; sealHash?: string; enabled: boolean;
}) {
  const [fetching, setFetching] = useState(false), [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const label = doc === 'contract' ? contractLanguageName(language) : languageNames[language];
  async function download() {
    if (!enabled || fetching || sealHash === undefined) return;
    setFetching(true); setError('');
    try {
      const pdf = await downloadPdf(q, undefined, localization, doc, sealHash);
      if (!mounted.current) return;
      const a = document.createElement('a'); a.href = pdf.downloadUrl; a.download = pdf.filename; a.click();
    } catch (e) {
      if (mounted.current) setError(e instanceof Error && e.message === sealChangedMessage ? e.message : '下载没有完成，请重试。');
    } finally {
      if (mounted.current) setFetching(false);
    }
  }
  return <>
    <Btn primary disabled={!enabled || fetching || sealHash === undefined} onClick={() => void download()}>{fetching ? '正在准备…' : `下载${label} PDF`}</Btn>
    {error && <span className="download-error" role="alert">{error}</span>}
  </>;
}

function DocTabs({doc, pick, issues}: {doc: DocType; pick: (kind: DocType) => void; issues: readonly {view: DocType}[]}) {
  return <div className="order-doc-tabs" role="tablist">
    {docTypes.map(type => {
      const missing = issues.filter(({view}) => view === type).length;
      return <button key={type} role="tab" aria-selected={doc === type} className={doc === type ? 'active' : ''} onClick={() => pick(type)}>
        {docTypeNames[type]}{missing > 0 && ` · 差 ${missing} 项`}
      </button>;
    })}
  </div>;
}

// The document's effective template chooses the starting language and available languages.
export function PreviewStep({q, doc, pick, saved, onReady, onLocate, single = false}: {
  single?: boolean; q: Quote; doc: DocType; pick: (kind: DocType) => void; saved: boolean;
  onReady: (r: ReadyPdf | null) => void; onLocate: (issue: QuoteIssue, kind: DocType) => void;
}) {
  const {data, updateQuote, flush} = useStore();
  const sealHash = useSealHash(q);
  const languages = layoutLanguages(orderLayoutIn(data, q, doc) === 'dongming' ? 'dongming' : 'formal');
  const template = documentTemplate(q, doc);
  const languageKey = `${doc}:${template?.id}:${template?.revision}`;
  const [selected, setSelected] = useState<{key: string; language: Language}>();
  const language = previewLanguage(
    languages, selected?.key === languageKey ? selected.language : undefined,
    template?.language, orderCompany(data, q)?.language, phase3.enabled ? q.doc?.language : undefined,
  );
  const setPicked = (language: Language) => setSelected({key: languageKey, language});
  // The contract pairs Chinese with one foreign language; downloads pair Chinese with the chosen translation.
  const translating: TranslationLanguage = doc === 'contract' ? contractLanguage(q, language) : language === 'zh' ? 'vi' : language;
  const exportLanguage: TranslationLanguage = usesEnglishIdentity(language) ? (language as TranslationLanguage) : 'vi';
  const [found, setLoc] = useState<Localization | null>(null);
  const loc = found && (found.language ?? 'vi') === translating ? found : null;
  const baseIssues = useOrderIssues(q);
  const chosen = doc === 'contract' ? translating : language;
  const [job] = previewJobs(q, loc, sealHash, baseIssues, {view: doc, language: chosen});
  const contractGap = doc === 'contract' && loc?.status === 'succeeded' && needsContractTranslation(q, loc.entries, translating);
  const stampable = phase6.enabled && orderDocumentTypes(q).some(t => t !== 'quotation');
  const sealState = stampable ? sealNote(q, data.companies ?? []) : 'mismatch';
  const hasUnsaved = useHasUnsavedChanges();
  const [busy, setBusy] = useState(false), [done, setDone] = useState(0), [error, setError] = useState(''), [showIssues, setShowIssues] = useState(false);
  const [xlsxBusy, setXlsxBusy] = useState(false);
  const running = useRef(false), latest = useRef(q), mounted = useRef(true);
  latest.current = q;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const exportViews = new Set(orderExportDocuments(q, exportLanguage).map(d => d.view));
  const issues = exportLanguage === 'vi' ? baseIssues : baseIssues.filter(({view}) => exportViews.has(view));

  async function downloadAll() {
    if (running.current) return;
    running.current = true;
    try {
      if (hasUnsaved) { setError('请先保存或取消正在修改的译文，再重试。'); return; }
      setError(''); setShowIssues(true);
      if (issues.length) return;
      const missing = englishIdentityProblem(q, exportLanguage);
      if (missing) { setError(missing); return; }
      setBusy(true); setDone(0);
      if (!(await flush())) { setError('请先完成订单保存，再重试下载。'); return; }
      const snapshot = structuredClone(latest.current);
      const bytes = await buildOrderArchive(snapshot, n => { if (mounted.current) setDone(n); }, {
        generatePdf, retryPdfJob, fetch: url => fetch(url, {cache: 'no-store'}),
        async ensureTranslation(order, target = 'vi', includeContract) {
          const current = await readTranslation(order, target);
          if (current?.status !== 'succeeded' || current.revision !== order.revision ||
            (includeContract && needsContractTranslation(order, current.entries, target))) {
            throw new Error(`请先在预览语言中选择${languageNames[target]}并完成翻译，再下载全部单据。`);
          }
          return current;
        },
      }, exportLanguage, sealHash ?? '');
      if (!mounted.current) return;
      if (latest.current.id !== snapshot.id || latest.current.revision !== snapshot.revision) { setError('订单内容已改变，请重试下载。'); return; }
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], {type: 'application/zip'}));
      const a = document.createElement('a'); a.href = url; a.download = `${snapshot.number}_全部单据.zip`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error && (e.message.startsWith('请先在预览语言') || e.message === sealChangedMessage) ? e.message : '单据没有全部准备好，请检查网络和翻译服务后重试。');
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function downloadXlsx() {
    if (xlsxBusy || doc === 'contract') return;
    setError('');
    setXlsxBusy(true);
    try {
      if (!(await flush())) { setError('请先完成订单保存，再导出 Excel。'); return; }
      const snapshot = latest.current;
      const res = await fetch(`/api/orders/${encodeURIComponent(snapshot.id)}/export-xlsx`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({docType: doc, expectedRevision: snapshot.revision, language: chosen}),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(typeof body?.error === 'string' && body.error.trim() ? body.error : 'Excel 导出失败，请重试。');
      }
      const blob = await res.blob();
      if (!mounted.current) return;
      const filename = parseContentDispositionFilename(res.headers.get('content-disposition'))
        ?? fallbackXlsxFilename(doc, snapshot.doc?.docs?.[doc]?.number || snapshot.number, chosen);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : 'Excel 导出失败，请重试。');
    } finally {
      if (mounted.current) setXlsxBusy(false);
    }
  }

  return <>
    <div className="order-preview-bar">
      {!single && <DocTabs doc={doc} pick={pick} issues={baseIssues}/>}
      <div className="row-actions order-download-actions">
        {stampable && sealState === '' && <label className="check-field inline order-seal">
          <input type="checkbox" checked={q.doc?.stamp !== false} onChange={e => {
            const on = e.target.checked;
            updateQuote(q.id, x => { if (on) delete x.doc!.stamp; else x.doc!.stamp = false; });
          }}/>盖章
        </label>}
        <DownloadPdfButton key={`${q.revision}:${doc}:${chosen}:${job?.localization?.id}:${job?.localization?.version}:${sealHash}`} q={q} doc={doc} language={chosen}
          localization={job?.localization} sealHash={sealHash}
          enabled={saved && !!job && !contractGap && !englishIdentityProblem(q, chosen)}/>
        {doc !== 'contract' && <Btn quiet disabled={xlsxBusy || !saved} onClick={() => void downloadXlsx()}>
          {xlsxBusy ? '正在导出 Excel…' : '导出 Excel'}
        </Btn>}
        <Btn disabled={busy} onClick={() => void downloadAll()}>
          {busy ? `正在准备 ${done}/${orderExportDocuments(q, exportLanguage).length}…`
            : orderDocumentTypes(q).length === 1
              ? (exportLanguage === 'vi' ? '下载报价单（中越两份）' : `下载报价单（中文和${languageNames[exportLanguage]}两份）`)
              : '下载全部单据'}
        </Btn>
      </div>
    </div>
    {stampable && sealState === 'none' && <p className="order-seal-note">公司资料里还没有印章，单据不盖章。<Link to="/settings">去上传</Link></p>}
    {stampable && sealState === 'mismatch' && <p className="order-seal-note">这张订单的卖方和公司资料对不上，不盖章。</p>}
    {error && <p role="alert">{error}<Btn disabled={busy} onClick={() => void downloadAll()}>重试</Btn></p>}
    {showIssues && !!issues.length && <ul className="preview-validation">
      {issues.map(({view, issue}, i) => <li key={i}><button onClick={() => onLocate(issue, view)}>{docTypeNames[view]}：{issue.message} → 去填写</button></li>)}
    </ul>}
    <div className="order-preview">
      {!orderDocumentTypes(q).includes(doc)
        ? <Empty title="这张订单只出报价单"><p>全部产品都勾选了“仅报价”。</p></Empty>
        : <PreparedOrderPreview onLocalization={setLoc} quote={q} view={doc} saved={saved} localization={job?.localization} sealHash={sealHash} onReady={onReady} onLocate={issue => onLocate(issue, doc)}
            language={language} languages={languages} onLanguage={setPicked}/>}
    </div>
  </>;
}

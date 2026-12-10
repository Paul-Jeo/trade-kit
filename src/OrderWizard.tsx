import {linkedSections, sectionOf, orderSection, sellerDefaultOpen, tradeDefaultOpen, productDefaultOpen, productMoreDefaultOpen, packingDefaultOpen, productQuantity, moreProductColumn, feeVisible, feeBlurValue, findOrderControl, revealOrderControl, type Section} from './order-disclosure';
export {linkedSections, orderProblems, type Section} from './order-disclosure';
import {orderRequirements} from './order-required';
import {RequiredFields, RequiredControl, RequiredHint, useRequirement} from './RequiredFields';
import {tradeCodes, parseTrade, switchTrade, suggestedTradeCode, tradeTerm, changeTrade, updateTradeTerm} from './order-trade';
import {englishIdentityProblem, usesEnglishIdentity, type Localization, type TranslationLanguage} from './localization';
import {contractLanguage,contractLanguageName,documentIssues,previewJobs,preparePreviews,previewLanguage} from './order-preview';
import {cachedPdf,pdfKey,downloadPdf,sealChangedMessage} from './pdf-client';
import {sealNote, useSealHash} from './SealPicker';
import {AddFieldModal} from './AddFieldModal';
import {OrderProductFields} from './OrderProductFields';
import {LibraryPickerButton, LibraryRowExtras} from './OrderLibrary';
import {phase2, phase3, phase4, phase6} from './features';
import {OrderStageBar, StageDocHint, stageIndex, stageNames} from './OrderStage';
import {orderStage, stageNewRow} from './order-stage';
import {OrderCustomerBar} from './OrderCustomer';
import {companyOrders, filterOrders, readDateFilter, saveDateFilter, type DateFilter} from './order-records';
import {languageNames, layoutLanguages, orderCompany} from './companies';
import {useCompany} from './current-company';
import {addProductColumn, removeProductColumn, type ProductColumn, type Scheme} from './domain';
import {useSession} from './Accounts';
import {companyTemplatesFor} from './company-templates';
import {availableOrderTemplates, restoreAt, undoSellerFill} from './order-interactions';
import {allDocumentIssues, buildOrderArchive, orderExportDocuments} from './order-export';
import {useHasUnsavedChanges} from './UnsavedChanges';
import {pickIntoOrder} from './customers';
import {useEffect, useRef, useState, type ReactNode} from 'react';
import {Link, Navigate, useNavigate, useParams, useSearchParams, useLocation} from 'react-router-dom';
import {ArrowLeft, Copy, ImageSquare, LinkSimple, MagnifyingGlass, Plus, Receipt, Trash} from '@phosphor-icons/react';
import {currencyNames, docNumberLabels, type Company, type Language, docTypeNames, lineAmount, money, normalizeNumericInput, totals, uid, validDecimal, type BankInfo, type DocType, type PackingInfo, type Product, type Quote, type QuoteIssue, type TradeDocument} from './domain';
import {bankDetails, copyOrder, createOrder, documentTemplate, fillOrderZalo, fillSeller, docTypes, orderDocumentTypes, documentView, emptyBank, emptyPacking, formatMeasure, orderLayoutIn, orderPath, orderProducts, orderRecordView, orderProduct, packingRow, packingSummary, refreshOrderTemplates, setOrderTemplate} from './documents';
import {AutoTextarea, Badge, Btn, Empty, IconBtn, Input, Modal, Select, Textarea} from './ui';
import {useStore} from './store-context';
import {NumberedTerms} from './NumberedTerms';
import {ImagePicker} from './ImagePicker';
import {PreparedOrderPreview, SplitWorkspace, type ReadyPdf} from './LiveQuotePreview';
import {usePresentationMode} from './presentation-mode';
import {publicShareIssues} from './share-view';

// Linked steps fill the shared order data; each document page edits what only that document prints.
export const documentSections: [Section, string][] = [['quotation', '报价单'], ['proforma', '形式发票'], ['contract', '销售合同'], ['commercial', '商业发票'], ['packing', '装箱单']];
const orderTotal = (q: Quote) => { const t = totals(orderRecordView(q).schemes[0], q.currency); return t.invalid ? '' : `${money(t.total, q.currency)} ${q.currency}`; };


const CURRENT = 'trade-kit-current-order';
export function currentOrderId(quotes: Quote[]) {
  let saved = ''; try { saved = localStorage.getItem(CURRENT) ?? ''; } catch { /* storage may be blocked */ }
  return quotes.find(q => q.id === saved && q.docType === 'order')?.id ?? quotes.find(q => q.docType === 'order')?.id ?? '';
}
const rememberOrder = (id: string) => { try { localStorage.setItem(CURRENT, id); } catch { /* storage may be blocked */ } };

// Opening the app lands on the company's order being worked on, like a desk with the file
// still open; a company without orders opens its empty records instead of a blank order.
export function CurrentOrderRoute() {
  const {data} = useStore(); const {company} = useCompany(); const id = currentOrderId(companyOrders(data.quotes, company.id));
  return <Navigate to={id ? `/orders/${id}/buyer` : '/records'} replace/>;
}

export function NewOrderRoute() {
  const {data, setData} = useStore(); const navigate = useNavigate(); const {company} = useCompany();
  const [searchParams] = useSearchParams();
  const presetCustomerId = searchParams.get('customerId') || '';
  const presetCustomer = presetCustomerId ? (data.customers ?? []).find(c => c.id === presetCustomerId && !c.disabled) : undefined;
  const started = useRef(false);
  const hasUnsaved = useHasUnsavedChanges();
  const {user} = useSession();
  const template = data.templates.find(t => t.id === 'dongming' && t.status === 'published') ?? data.templates.find(t => t.status === 'published');
  const templates = availableOrderTemplates(data, company, user.role);
  const [picked, setPicked] = useState('');
  const selected = templates.find(t => t.id === picked) ?? templates.find(t => t.id === company.defaultTemplateId) ?? templates[0];
  function start() {
    if (started.current || hasUnsaved || !template || !selected) return;
    started.current = true;
    let q = createOrder(template, data, company.id, selected.id);
    if (presetCustomer) q = pickIntoOrder(q, presetCustomer).order;
    setData(d => ({...d, quotes: [q, ...d.quotes]}));
    rememberOrder(q.id);
    navigate(`${orderPath(q)}/buyer`, {replace: true});
  }
  useEffect(() => {
    if (templates.length !== 1 || hasUnsaved) return;
    const timer = setTimeout(start, 0);
    return () => clearTimeout(timer);
  }, [templates.length, template, selected, hasUnsaved]);
  if (!template || !selected) return <div className="page"><Empty title="暂时不能新建订单"><p>单据模板还没有准备好，请联系管理员。</p></Empty></div>;
  if (templates.length === 1) return <div className="page" role="status">正在新建订单…</div>;
  return <div className="page"><section className="panel"><h1>新建订单</h1>
    <Select label="订单模板" value={selected.id} onChange={setPicked}>
      {templates.map(t => <option key={t.id} value={t.id}>{t.name}{t.id === company.defaultTemplateId ? '（默认）' : ''}</option>)}
    </Select>
    <Btn primary onClick={start}>开始填写订单</Btn>
  </section></div>;
}

export function OrderRoute() {
  const {id, section: raw} = useParams(); const {data, updateQuote} = useStore();
  const stored = data.quotes.find(x => x.id === id && x.docType === 'order');
  const q = stored;
  useEffect(() => {
    if (stored && !stored.company.zalo.trim() && data.company.zalo.trim()) updateQuote(stored.id, x => fillOrderZalo(x, data.company));
  }, [id]);
  const section = orderSection(raw);
  const location = useLocation();
  useEffect(() => {
    const issue = location.state?.orderIssue as QuoteIssue | undefined;
    if (!issue) return;
    let focusFrame = 0;
    const frame = requestAnimationFrame(() => {
      const target = findOrderControl(document.querySelector('.order-body') ?? document, issue);
      if (!target) return;
      revealOrderControl(target);
      focusFrame = requestAnimationFrame(() => { target.scrollIntoView({block: 'center'}); target.focus({preventScroll: true}); });
    });
    return () => { cancelAnimationFrame(frame); cancelAnimationFrame(focusFrame); };
  }, [location.key]);
  useEffect(() => { if (q) rememberOrder(q.id); }, [q?.id]);
  if (!q) return <div className="page"><Empty title="没有找到这张订单"><Link className="btn primary" to="/records">打开订单记录</Link></Empty></div>;
  return documentSections.some(([key]) => key === section) ? <DocumentPage key={`${q.id}:${section}`} q={q} doc={section as DocType}/> : <OrderWorkspace key={q.id} q={q} section={section} legacySeller={raw === 'seller'}/>;
}

function useOrderActions(q: Quote) {
  const {data, setData, updateQuote, notify} = useStore(); const navigate = useNavigate();
  return {
    edit: (fn: (q: Quote) => void) => updateQuote(q.id, fn),
    editDoc: (fn: (d: TradeDocument) => void) => updateQuote(q.id, x => fn(x.doc!)),
    reorder: () => { const next = copyOrder(q, data); setData(d => ({...d, quotes: [next, ...d.quotes]})); rememberOrder(next.id); notify('已再次下单，请核对客户、数量和单价'); navigate(`${orderPath(next)}/buyer`); },
    locate: (issue: QuoteIssue, kind: DocType) => {
      navigate(`${orderPath(q)}/${sectionOf(issue, kind)}`, {state: {orderIssue: issue}});
    },
  };
}

let shareClipboardChain: Promise<void> = Promise.resolve();
let latestShareOp = 0;

function OrderHeader({q, children}: {q: Quote; children?: ReactNode}) {
  const {saveState, flush, notify} = useStore(); const {reorder, editDoc, locate} = useOrderActions(q);
  const {clientMode} = usePresentationMode();
  const [sharing, setSharing] = useState(false);
  const activeOrderIdRef = useRef(q.id);
  const shareSeqRef = useRef(0);
  const shareAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    activeOrderIdRef.current = q.id;
    shareSeqRef.current++;
    shareAbortRef.current?.abort();
    shareAbortRef.current = null;
    setSharing(false);
    return () => {
      shareSeqRef.current++;
      shareAbortRef.current?.abort();
      shareAbortRef.current = null;
    };
  }, [q.id]);

  async function sharePublicLink() {
    if (sharing) return;
    const issues = publicShareIssues(q, 'quotation');
    if (issues.length > 0) {
      const preview = issues.slice(0, 2).map(i => i.message).join('；');
      notify({
        text: `还有 ${issues.length} 项必填内容未补全，补齐后才能分享给客户：${preview}`,
        kind: 'error',
        actionLabel: '去补填',
        onAction: () => locate(issues[0], 'quotation'),
      });
      return;
    }
    const orderId = q.id;
    const expectedRevision = q.revision;
    const seq = ++shareSeqRef.current;
    const opId = ++latestShareOp;
    shareAbortRef.current?.abort();
    const ac = new AbortController();
    shareAbortRef.current = ac;
    const isStale = () => ac.signal.aborted || shareSeqRef.current !== seq || activeOrderIdRef.current !== orderId || latestShareOp !== opId;

    setSharing(true);
    try {
      const saved = await flush();
      if (isStale()) return;
      if (!saved) {
        notify({text: '当前订单还未保存成功，请先保存后再生成分享链接，避免发给客户旧价格', kind: 'error'});
        return;
      }
      const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/share`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({docType: 'quotation', expectedRevision}),
        signal: ac.signal,
      });
      const body = await res.json().catch(() => ({}));
      if (isStale()) return;
      if (!res.ok || !body?.path) throw new Error(body?.error || '生成分享链接失败');
      const fullUrl = `${window.location.origin}${body.path}`;
      let copied = false;
      const writeJob = shareClipboardChain.then(async () => {
        if (isStale()) return;
        try {
          await navigator.clipboard.writeText(fullUrl);
          copied = true;
        } catch {
          copied = false;
        }
      });
      shareClipboardChain = writeJob.catch(() => {});
      await writeJob;
      if (isStale()) return;
      const warnSuffix = body.openAccessWarning
        ? '（当前为免登录模式，公网发客户前请设 QUOTE_OPEN_ACCESS=0）'
        : '（已隐藏内部备注）';
      notify({
        text: copied
          ? `已生成并复制客户只读报价链接${warnSuffix}`
          : `链接已生成，但浏览器未允许自动复制，请点右侧打开后手动复制：${fullUrl}`,
        kind: copied ? 'success' : 'info',
        actionLabel: '新窗口打开',
        onAction: () => window.open(fullUrl, '_blank', 'noopener,noreferrer'),
      });
    } catch (e) {
      if (isStale() || (e instanceof DOMException && e.name === 'AbortError')) return;
      notify({text: e instanceof Error ? e.message : '暂时无法生成分享链接', kind: 'error'});
    } finally {
      if (shareSeqRef.current === seq) setSharing(false);
    }
  }

  return <div className="order-heading"><div className="order-heading-info"><div className="workbench-title"><h1>{q.number}</h1>{q.customer && <span className="order-customer" title={q.customer}>{q.customer}</span>}<span className={saveState === '已保存' ? 'saved-label' : 'pending-label'} role="status">{saveState}</span></div>
    {!clientMode && <input className="order-label internal-only" aria-label="订单备注名" placeholder="添加备注名，只自己看" maxLength={200} value={q.doc?.label ?? ''} onChange={e => editDoc(d => { d.label = e.target.value; })}/>}</div>
    <div className="row-actions">{children}<Btn quiet disabled={sharing} onClick={() => void sharePublicLink()}><LinkSimple size={16}/>{sharing ? '生成中…' : '分享给客户'}</Btn><Btn quiet onClick={reorder}><Copy size={16}/>再次下单</Btn><Link className="btn quiet" to={`${orderPath(q)}/history`}>历史 PDF</Link></div></div>;
}

function OrderTemplatePicker({q, doc}: {q: Quote; doc?: DocType}) {
  const {data, updateQuote, notify} = useStore();
  const {user} = useSession();
  const company = orderCompany(data, q);
  const active = company ? companyTemplatesFor(data, company.id).filter(t => !t.disabled) : [];
  const saved = documentTemplate(q, doc);
  const override = doc ? q.doc?.templates?.[doc] : undefined;
  const hasOverrides = !!Object.keys(q.doc?.templates ?? {}).length;
  const [pending, setPending] = useState('');
  const latest = (t: typeof saved) => t && active.find(x => x.id === t.id && x.revision > t.revision);
  const canRefresh = doc ? !!latest(saved) : [saved, ...Object.values(q.doc?.templates ?? {})].some(latest);
  const label = doc ? '单独换这份单据的样子' : '这张订单用的模板';
  function choose(id: string) {
    if (doc && !id) {
      updateQuote(q.id, order => {delete order.doc!.templates?.[doc];});
      return;
    }
    const next = active.find(t => t.id === id);
    if (!next) return;
    if (!doc && hasOverrides && pending !== id) {setPending(id); return;}
    updateQuote(q.id, order => setOrderTemplate(order, next, doc));
    if (!doc && hasOverrides) notify('已换整套模板，单独换过的单据也一起换回整套。');
  }
  if (user.role !== 'admin') return <p className="order-note">这张订单用的模板：{saved?.name ?? '原来的样子'}</p>;
  const onlyTemplate = active[0];
  // With one template, turning off an override or switching an old snapshot needs only a button.
  const showSelector = active.length !== 1 || canRefresh;
  const canSwitch = !showSelector && saved?.id !== onlyTemplate.id;
  const canClearOverride = !showSelector && !!override;
  if (!showSelector && !canSwitch && !canClearOverride && !pending) return null;
  return <div className="order-template-picker">
    {canSwitch && <Btn quiet onClick={() => choose(onlyTemplate.id)}>使用{onlyTemplate.name}模板</Btn>}
    {canClearOverride && <Btn quiet onClick={() => choose('')}>沿用整套模板</Btn>}
    {showSelector && <Select label={label} value={(doc ? override : saved)?.id ?? ''} onChange={choose}>
      {doc ? <option value="">沿用整套{saved && !override ? `（${saved.name}）` : ''}</option> :
        !saved && <option value="" disabled>原来的样子</option>}
      {(doc ? override : saved) && !active.some(t => t.id === (doc ? override : saved)?.id) &&
        <option value={(doc ? override : saved)!.id} disabled>{(doc ? override : saved)!.name}（已停用）</option>}
      {active.map(t => <option key={t.id} value={t.id}>{(doc ? override : saved)?.id === t.id ? saved!.name : t.name}</option>)}
    </Select>}
    {canRefresh && <div className="row-actions"><Badge>模板有更新</Badge><Btn quiet onClick={() => {
      const next = latest(saved);
      updateQuote(q.id, order => {
        if (doc && next) setOrderTemplate(order, next, doc);
        else refreshOrderTemplates(order, active);
      });
      notify('已换成最新的样子。');
    }}>换成最新</Btn></div>}
    {pending && <Modal title="换整套模板" onClose={() => setPending('')}>
      <p>换整套模板时，单独换过的单据也会一起换回整套。</p>
      <div className="row-actions"><Btn onClick={() => setPending('')}>取消</Btn><Btn primary onClick={() => {choose(pending); setPending('');}}>换整套模板</Btn></div>
    </Modal>}
  </div>;
}

function OrderWorkspace({q, section, legacySeller}: {q: Quote; section: Section; legacySeller: boolean}) {
  const {setData, saveState} = useStore(); const navigate = useNavigate(); const [params, setParams] = useSearchParams();
  const {edit, editDoc, locate} = useOrderActions(q);
  const doc = docTypes.find(t => t === params.get('doc')) ?? 'quotation';
  const [ready, setReady] = useState<ReadyPdf | null>(null);
  useEffect(() => { if (ready?.revision === q.revision && q.previewRevision !== q.revision) setData(d => ({...d, quotes: d.quotes.map(x => x.id === q.id && x.revision === ready.revision ? {...x, previewRevision: x.revision} : x)})); }, [ready?.revision, q.previewRevision, q.revision]);

  const index = linkedSections.findIndex(([key]) => key === section);
  const go = (i: number) => navigate(`${orderPath(q)}/${linkedSections[i][0]}`);
  return <div className="page order-page">
    <OrderHeader q={q}/>
    {phase4.enabled && <OrderStageBar q={q}/>}
    <OrderTemplatePicker q={q}/>
    <h2 className="order-section-title"><span className="step-number">{index + 1}</span>{linkedSections[index][1]}</h2>
    <div className="order-body"><RequiredFields.Provider value={orderRequirements(q)}>{section !== 'preview' && <RequiredHint/>}
      {section === 'buyer' && <><OrderDisclosure summary={<>卖方 {q.company.name || '未填写公司名称'}<span className="disclosure-edit"/><span className="sr-only">卖方资料</span></>} defaultOpen={sellerDefaultOpen(q, legacySeller)} forceOpen={legacySeller} area="seller"><SellerStep q={q} edit={edit} editDoc={editDoc}/></OrderDisclosure><div data-order-area="buyer"><BuyerStep q={q} edit={edit} editDoc={editDoc}/></div></>}
      {section === 'products' && <ProductStep q={q} edit={edit} editDoc={editDoc}/>}
      {section === 'terms' && <TermsStep q={q} edit={edit} editDoc={editDoc}/>}
      {section === 'preview' && <PreviewStep q={q} doc={doc} pick={kind => { if(kind===doc)return; setReady(null); setParams({doc: kind}, {replace: true}); }} saved={saveState === '已保存'} ready={ready} onReady={setReady} onLocate={locate}/>}
    </RequiredFields.Provider></div>
    <div className="order-footer">{index > 0 ? <Btn onClick={() => go(index - 1)}>上一步：{linkedSections[index - 1][1]}</Btn> : <span/>}{index < linkedSections.length - 1 && <Btn primary onClick={() => go(index + 1)}>下一步：{linkedSections[index + 1][1]}</Btn>}</div>
  </div>;
}

// Downloading always asks the server, so a page opened before the seal changed cannot hand out the old seal.
function DownloadPdfButton({q, doc, current}: {q: Quote; doc: DocType; current: ReadyPdf | null}) {
  const sealHash = useSealHash(q);
  const [fetching, setFetching] = useState(false), [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  if (!current) return <button type="button" className="btn primary" disabled>正在准备预览…</button>;
  const label = doc === 'contract' ? contractLanguageName((current.language === 'zh' ? 'vi' : current.language) as TranslationLanguage) : languageNames[current.language as Language] ?? '中文';
  async function download() {
    if (!current || fetching || sealHash === undefined) return;
    setFetching(true); setError('');
    try {
      const {localizationId: id, localizationVersion: version, language} = current.pdf;
      const localization = id && version !== undefined ? {id, version, ...(language && language !== 'zh' && language !== 'vi' ? {language} : {})} : undefined;
      const pdf = await downloadPdf(q, undefined, localization, doc, sealHash);
      const a = document.createElement('a'); a.href = pdf.downloadUrl; a.download = pdf.filename; a.click();
    } catch (e) { if (mounted.current) setError(e instanceof Error && e.message === sealChangedMessage ? e.message : '下载没有完成，请重试。'); }
    finally { if (mounted.current) setFetching(false); }
  }
  return <><button type="button" className="btn primary" disabled={fetching || sealHash === undefined} onClick={() => void download()}>{fetching ? '正在准备…' : `下载${label} PDF`}</button>{error && <span className="download-error" role="alert">{error}</span>}</>;
}

// A single document: its own fields on the left, its live preview on the right.
function DocumentPage({q, doc}: {q: Quote; doc: DocType}) {
  const {setData, saveState} = useStore(); const {edit, editDoc, locate} = useOrderActions(q);
  const [ready, setReady] = useState<ReadyPdf | null>(null);
  useEffect(() => { if (ready?.revision === q.revision && q.previewRevision !== q.revision) setData(d => ({...d, quotes: d.quotes.map(x => x.id === q.id && x.revision === ready.revision ? {...x, previewRevision: x.revision} : x)})); }, [ready?.revision, q.previewRevision, q.revision]);
  const current = ready?.revision === q.revision && saveState === '已保存' ? ready : null;
  return <div className="quote-workbench order-document">
    <div className="workbench-heading"><OrderHeader q={q}><DownloadPdfButton q={q} doc={doc} current={current}/></OrderHeader></div>
    <SplitWorkspace editor={<div className="order-body">{phase4.enabled && <OrderStageBar q={q}/>}<h2 className="order-section-title">{docTypeNames[doc]}</h2>{phase4.enabled && <StageDocHint q={q} doc={doc}/>}<OrderTemplatePicker q={q} doc={doc}/><RequiredFields.Provider value={orderRequirements(q, doc)}><RequiredHint/><DocumentFields q={q} doc={doc} edit={edit} editDoc={editDoc}/></RequiredFields.Provider></div>}
      preview={<div className="order-document-preview"><PreviewStep q={q} doc={doc} pick={() => {}} saved={saveState === '已保存'} ready={ready} onReady={setReady} onLocate={locate} single/></div>}/>
  </div>;
}

export function RecordsPage() {
  const {data, setData, notify} = useStore(); const {company} = useCompany(); const navigate = useNavigate(); const [search, setSearch] = useState(''); const [removing, setRemoving] = useState<Quote | null>(null);
  const [dates, setDates] = useState(readDateFilter), [oldest, setOldest] = useState(false);
  const searching = !!search.trim();
  const orders = filterOrders(companyOrders(data.quotes, company.id), dates, search, oldest);
  const {clientMode} = usePresentationMode();
  const changeDates = (next: DateFilter) => { setDates(next); saveDateFilter(next); };
  const periods = {today: '今天', week: '本周', month: '本月', all: '全部'} as const;
  function reorder(q: Quote) { const next = copyOrder(q, data); setData(d => ({...d, quotes: [next, ...d.quotes]})); rememberOrder(next.id); notify('已再次下单，请核对客户、数量和单价'); navigate(`${orderPath(next)}/buyer`); }
  function remove(q: Quote) { setData(d => ({...d, quotes: d.quotes.filter(x => x.id !== q.id)})); setRemoving(null); notify(`已删除订单 ${q.number}`); }
  return <div className="page"><div className="page-heading"><div><h1>订单记录</h1></div></div>
    <section className="record-panel"><div className="record-date-toolbar"><div className="row-actions">{(Object.keys(periods) as (keyof typeof periods)[]).map(period => <button type="button" key={period} className={`btn ${dates.period === period ? 'primary' : 'quiet'}`} aria-pressed={dates.period === period} onClick={() => changeDates({...dates, period})}>{periods[period]}</button>)}</div>
      <div className="row-actions"><Input label="开始日期" type="date" value={dates.from} onChange={from => changeDates({...dates, period: 'range', from})}/><Input label="结束日期" type="date" value={dates.to} onChange={to => changeDates({...dates, period: 'range', to})}/></div>
      {dates.period === 'range' && dates.from && dates.to && dates.from > dates.to && <p role="alert">结束日期不能早于开始日期。</p>}</div>
      <div className="table-toolbar"><Btn quiet onClick={() => setOldest(!oldest)}>{oldest ? '旧的在前' : '新的在前'} ↕</Btn><label className="search"><MagnifyingGlass size={18}/><input aria-label="搜索订单" value={search} onChange={e => setSearch(e.target.value)} placeholder="搜索订单号、客户、产品或备注名"/></label></div>
      {searching && <p className="order-note" role="status">正在搜索全部日期</p>}<ul className="order-records">{orders.map(q => <li key={q.id}>
        <div className="order-record-content"><Link className="order-record-title" to={`${orderPath(q)}/buyer`}><span className="file-icon"><Receipt size={22}/></span><span>
          <span className="order-record-line"><strong>{q.number}</strong>{!clientMode && q.doc?.label && <span className="record-label internal-only" title={q.doc.label}>{q.doc.label}</span>}</span>
          <small className="order-record-buyer"><span title={q.customer || '未填写客户'}>{q.customer || '未填写客户'}</span><time dateTime={q.date}>· {q.date}</time></small>
          {orderProducts(q) && <small className="muted" title={orderProducts(q)}>{orderProducts(q)}</small>}</span></Link>
          {q.doc?.copiedFrom && <small className="order-source">{data.quotes.some(x => x.docType === 'order' && x.id === q.doc!.copiedFrom!.id) ? <Link to={`/orders/${q.doc.copiedFrom.id}/buyer`}>复制自 {q.doc.copiedFrom.number}</Link> : <>复制自 {q.doc.copiedFrom.number}</>}</small>}
        </div>
        <strong className="order-record-amount">{orderTotal(q)}</strong>
        <div className="row-actions"><Btn onClick={() => navigate(`${orderPath(q)}/buyer`)}>打开</Btn><Btn quiet onClick={() => reorder(q)}>再次下单</Btn><IconBtn label={`删除订单 ${q.number}`} onClick={() => setRemoving(q)}><Trash size={17}/></IconBtn></div>
      </li>)}</ul>
      {!orders.length && <Empty title={searching ? '没有找到订单' : dates.period === 'range' ? '这段时间没有订单' : dates.period === 'all' ? '还没有订单' : `${periods[dates.period]}还没有订单`}><div className="row-actions"><Btn primary onClick={() => navigate('/orders/new')}><Plus size={18}/>新建订单</Btn>{(searching || dates.period !== 'all') && <Btn onClick={() => { setSearch(''); changeDates({...dates, period: 'all'}); }}>查看全部</Btn>}</div></Empty>}
      <div className="table-footer">共 {orders.length} 张订单 · "再次下单"会复制产品和资料，生成新的编号</div></section>
    {removing && <Modal title={`删除订单 ${removing.number}？`} subtitle="删除后这张订单和它的五份单据都不能再打开。已经下载的 PDF 文件不受影响。" onClose={() => setRemoving(null)}><div className="modal-actions"><Btn onClick={() => setRemoving(null)}>取消</Btn><Btn danger onClick={() => remove(removing)}>删除</Btn></div></Modal>}
  </div>;
}

type StepProps = {q: Quote; edit: (fn: (q: Quote) => void) => void; editDoc: (fn: (d: TradeDocument) => void) => void};

function Panel({title, children, note}: {title: ReactNode; children: ReactNode; note?: ReactNode}) {
  return <section className="panel order-panel"><h2>{title}</h2>{note && <p className="order-note">{note}</p>}{children}</section>;
}

function OrderDisclosure({summary, children, defaultOpen = false, forceOpen = false, area, className = ''}: {summary: ReactNode; children: ReactNode; defaultOpen?: boolean; forceOpen?: boolean; area?: string; className?: string}) {
  const initial = useRef(defaultOpen), ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => { if (forceOpen && ref.current) ref.current.open = true; }, [forceOpen]);
  return <details ref={ref} open={initial.current} data-order-area={area} className={`order-disclosure ${className}`}><summary>{summary}</summary>{children}</details>;
}

const sellerLabels: [keyof Pick<Company, 'name' | 'address' | 'contact' | 'phone' | 'zalo' | 'email'>, string][] = [['name', '公司名称'], ['address', '地址'], ['contact', '联系人'], ['phone', '电话'], ['zalo', 'Zalo'], ['email', '电子邮箱']];
const foreignLabels: [keyof Pick<Company, 'nameEn' | 'addressEn'>, string][] = [['nameEn', '英文名称'], ['addressEn', '英文地址']];
// Fields a later stage needs: folded while the order is earlier, shown plainly once it gets there.
function StageLater({q, stage, what, open = false, children}: {q: Quote; stage: 'deal' | 'shipping'; what: string; open?: boolean; children: ReactNode}) {
  const current = phase4.enabled ? orderStage(q) : undefined;
  if (!current || stageIndex(current) >= stageIndex(stage)) return <>{children}</>;
  return <OrderDisclosure className="stage-later" defaultOpen={open} summary={<>{what}<span className="disclosure-summary-text">{stageNames[stage]}时再填</span></>}>{children}</OrderDisclosure>;
}

function SellerStep({q, edit, editDoc}: StepProps) {
  const {data, notify} = useStore(); const d = q.doc!; const profile = orderCompany(data, q);
  const fill = () => {
    if (!profile) return;
    const filled = structuredClone(q);
    fillSeller(filled, profile);
    edit(order => fillSeller(order, profile));
    notify({text: '已重新填入公司资料', actionLabel: '撤销', onAction: () => {
      let bankEdited = false;
      edit(order => {bankEdited = undoSellerFill(order, q, filled);});
      if (bankEdited) notify('已撤销重填。已保留您修改过的收款资料。');
    }});
  };
  return <>
    <Panel title="卖方" note="只改这张订单。新建订单从“设置 · 公司资料”带入卖方资料，要长期修改请到那里改。">
      {profile && <div className="row-actions seller-presets"><Btn quiet onClick={fill}>重新填入公司资料</Btn></div>}
      <div className="form-grid two">{sellerLabels.map(([k, label]) => <Input key={k} label={label} required={k === 'name'} value={q.company[k]} onChange={v => edit(x => { x.company[k] = v; })}/>)}
        {foreignLabels.map(([k, label]) => <Input key={k} label={label} value={q.company[k] ?? ''} onChange={v => edit(x => { x.company[k] = v; })}/>)}
        <Input label={d.seller === 'huawang' ? '企业注册号' : '统一社会信用代码'} value={d.sellerRegistration} onChange={v => editDoc(x => x.sellerRegistration = v)}/></div>
    </Panel>
    <StageLater q={q} stage="deal" what="收款银行" open={!!q.companyTemplate && !d.bank}><Panel title="收款银行" note="印在形式发票和商业发票上。">
      {q.companyTemplate && !d.bank && <p className="validation" role="alert">请选择一个可用的收款账号。</p>}
      {q.companyTemplate && !!profile?.banks?.some(b => !b.disabled) && <Select label="选用公司收款账号" value="" onChange={id => {
        const selected = profile.banks?.find(b => b.id === id && !b.disabled);
        if (selected) editDoc(x => { x.bank = bankDetails(selected); });
      }}><option value="">选择账号</option>{profile.banks.filter(b => !b.disabled).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}
      <div className="form-grid two">{(Object.keys(bankLabels) as (keyof BankInfo)[]).map(k => <Input key={k} label={bankLabels[k]} value={d.bank?.[k] ?? ''} onChange={v => editDoc(x => {
        if (x.bank || v.trim()) (x.bank ??= emptyBank())[k] = v;
      })}/>)}</div></Panel></StageLater>
    <RequiredFields.Provider value={{}}><Panel title="当地联系方" note="只印在报价单抬头，没填就不印。"><div className="form-grid two"><Input label="公司名称" value={q.company.partner} onChange={v => edit(x => { x.company.partner = v; })}/><Input label="地址" value={q.company.partnerAddress} onChange={v => edit(x => { x.company.partnerAddress = v; })}/></div></Panel></RequiredFields.Provider>
  </>;
}

function BuyerStep({q, edit, editDoc}: StepProps) {
  const d = q.doc!;
  // During the quote, address and tax number wait in a folded block; they stay findable for any document.
  const later = phase4.enabled && orderStage(q) === 'quote';
  const address = <Input label="地址" value={d.buyerAddress} onChange={v => editDoc(x => x.buyerAddress = v)}/>;
  const registration = <Input label="税号 / 注册号" value={d.buyerRegistration} onChange={v => editDoc(x => x.buyerRegistration = v)}/>;
  return <>
    <Panel title="买方">
      {phase3.enabled && <OrderCustomerBar q={q} edit={edit}/>}
      <div className="form-grid two">
        <Input label="买方名称" required value={q.customer} onChange={v => edit(x => x.customer = v)}/>
        {!later && address}
        <Input label="联系人" value={q.customerContact} onChange={v => edit(x => x.customerContact = v)}/>
        <Input label="电话" value={q.phone} onChange={v => edit(x => x.phone = v)}/>
        {!later && registration}
      </div>
      {later && <StageLater q={q} stage="deal" what="地址、税号" open={!!(d.buyerAddress.trim() || d.buyerRegistration.trim())}><div className="form-grid two">{address}{registration}</div></StageLater>}
    </Panel>
    <Panel title="订单"><div className="form-grid two"><Input label="订单编号" value={q.number} onChange={v => edit(x => x.number = v)}/><Input label="订单日期" type="date" value={q.date} onChange={v => edit(x => x.date = v)}/></div></Panel>
  </>;
}

function ImageCell({label, value, onChange}: {label: string; value: string; onChange: (v: string) => void}) {
  const {notify} = useStore(); const [open, setOpen] = useState(false);
  return <><button type="button" className="entry-image" aria-label={label} onClick={() => setOpen(true)}>{value ? <img src={value} alt={label}/> : <><ImageSquare size={22}/><span>添加图片</span></>}</button>
    {open && <Modal title={label} onClose={() => setOpen(false)}><ImagePicker label={label} value={value} onChange={onChange} notify={notify}/><div className="modal-actions"><Btn primary onClick={() => setOpen(false)}>完成</Btn></div></Modal>}</>;
}

const decimalInput = (value: string, set: (v: string) => void) => ({inputMode: 'decimal' as const, value, onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(e.target.value), onBlur: (e: React.FocusEvent<HTMLInputElement>) => { const v = normalizeNumericInput(e.target.value); if (v !== value) set(v); }});

function ProductStep({q, edit, editDoc}: StepProps) {
  const {notify} = useStore();
  const [adding, setAdding] = useState(false), [removing, setRemoving] = useState<ProductColumn | null>(null);
  const [added, setAdded] = useState<Set<string>>(new Set());
  const issues = allDocumentIssues(q).map(({issue}) => issue);
  // After the deal, a new row stays on the quotation until marked as bought.
  const addRow = (p: Product, index: number) => { setAdded(previous => new Set(previous).add(p.id)); edit(x => x.schemes[0].products.splice(index, 0, phase4.enabled ? stageNewRow(x, p) : p)); };
  const stage = phase4.enabled ? orderStage(q) : undefined;
  const s = q.schemes[0]; const summary = packingSummary(documentView(q, 'packing')); const priced = totals(s, q.currency);
  const other = totals(documentView(q, 'proforma').schemes[0], q.currency);
  const quantity = packingSummary(q).totals.quantity;
  const mixed = s.products.some(p => p.quoteOnly) && s.products.some(p => !p.quoteOnly);
  const amount = (t: ReturnType<typeof totals>, products = s.products) => products.some(p => lineAmount(p, q.currency) === null) && t.invalid ? '数量或单价还没填完' : t.invalid ? '费用还没填完' : `${money(t.total, q.currency)} ${q.currency}`;
  const editRow = (id: string, fn: (p: Product) => void) => edit(x => { const p = x.schemes[0].products.find(p => p.id === id); if (p) { p.packing ??= emptyPacking(); fn(p); } });
  return <>
    {stage ? <p className="order-note">每个产品一张卡片：上面填价格；装箱数据到发货时再填，系统自动算出箱数、重量和体积。{stage !== 'quote' && '没勾“客户买了”的产品只留在报价单上。'}</p>
      : <p className="order-note">每个产品一张卡片：上面填价格，下面填装箱数据，系统自动算出箱数、重量和体积。勾选"仅报价"的产品只出现在报价单里，数量和金额仍计入报价单合计。</p>}
    <label className="check-field"><input type="checkbox" checked={!!q.doc!.showImages} onChange={e => editDoc(x => x.showImages = e.target.checked)}/>单据中显示产品图片</label>
    <Btn quiet onClick={() => setAdding(true)}><Plus size={16}/>添加内容</Btn>
    {adding && <AddFieldModal onClose={() => setAdding(false)} onAdd={f => { edit(x => addProductColumn(x.schemes[0], f.label, f.type, f.options)); setAdding(false); }}/>}
    {removing && <Modal title={`删除${removing.label}？`} subtitle="删除后所有产品的这一项内容都会清空" onClose={() => setRemoving(null)}><div className="modal-actions"><Btn onClick={() => setRemoving(null)}>取消</Btn><Btn danger onClick={() => { edit(x => removeProductColumn(x.schemes[0], removing.key)); setRemoving(null); }}>删除</Btn></div></Modal>}
    {s.products.map((p, i) => <ProductCard key={p.id} q={q} p={p} index={i} issues={issues} added={added.has(p.id)} editRow={editRow} editScheme={fn => edit(x => fn(x.schemes[0]))} onRemoveField={setRemoving}
      onCopy={() => addRow({...structuredClone(p), id: uid()}, i + 1)}
      onRemove={s.products.length > 1 ? () => {
        edit(x => { x.schemes[0].products = x.schemes[0].products.filter(row => row.id !== p.id); });
        notify({text: '已移除产品', actionLabel: '撤销', onAction: () => edit(x => restoreAt(x.schemes[0].products, p, i))});
      } : undefined}/>)}
    <div className="product-add-actions"><Btn onClick={() => addRow(orderProduct(), s.products.length)}><Plus size={16}/>添加产品</Btn>{phase2.enabled && <LibraryPickerButton onInsert={rows => { setAdded(previous => new Set([...previous, ...rows.map(r => r.id)])); edit(x => { x.schemes[0].products.push(...rows.map(r => phase4.enabled ? stageNewRow(x, r) : r)); }); }}/>}</div>
    <section className="panel order-panel order-summary"><h2>报价单合计</h2>
      <dl className="order-facts"><dt>金额</dt><dd>{amount(priced)}</dd>
        <dt>数量</dt><dd>{quantity || '—'}</dd>
        {mixed && <><dt>其他单据合计</dt><dd>{amount(other, s.products.filter(p => !p.quoteOnly))} · {summary.totals.quantity || '—'}</dd></>}<dt>箱数</dt><dd>{summary.totals.cartons}</dd>
        <dt>毛重 / 净重</dt><dd>{summary.totals.grossWeight} KG / {summary.totals.netWeight} KG</dd><dt>体积</dt><dd>{summary.totals.volume} CBM</dd></dl><p className="order-note">{stage ? '报价单金额和数量包含全部产品。箱数、重量和体积只计算客户买了的产品。' : '报价单金额和数量包含全部产品。箱数、重量和体积只计算未勾选“仅报价”的产品。'}</p></section>
    <datalist id="packing-kinds"><option value="纸箱"/><option value="木箱"/><option value="托盘"/></datalist>
  </>;
}

const perCarton: [keyof PackingInfo, string][] = [['perCarton', '每箱数量'], ['netPerCarton', '每箱净重 KG'], ['grossPerCarton', '每箱毛重 KG']];
const measures: ['cartons' | 'netWeight' | 'grossWeight' | 'volume', string][] = [['cartons', '箱数'], ['netWeight', '总净重 KG'], ['grossWeight', '总毛重 KG'], ['volume', '体积 CBM']];
function Field({label, field, children, wide, requirement}: {label: string; field: string; children: ReactNode; wide?: boolean; requirement?: string}) {
  const rule = useRequirement(requirement ?? '');
  return <RequiredControl label={label} docs={rule.docs} className={wide ? 'wide' : ''} field={field}>{children}</RequiredControl>;
}
function ProductCard({q, p, index, issues, added, editRow, editScheme, onRemoveField, onCopy, onRemove}: {issues: QuoteIssue[]; added: boolean; editScheme: (fn: (s: Scheme) => void) => void; onRemoveField: (c: ProductColumn) => void; q: Quote; p: Product; index: number; editRow: (id: string, fn: (p: Product) => void) => void; onCopy: () => void; onRemove?: () => void}) {
  const k = p.packing ?? emptyPacking(); const row = packingRow(p); const n = String(index + 1).padStart(2, '0');
  const initialProduct = useRef(p);
  const moreColumn = (c: ProductColumn) => moreProductColumn(initialProduct.current, c);
  const label = (l: string) => `第 ${index + 1} 个产品${l}`;
  const resultText: Record<typeof measures[number][0], (v: string) => string> = {cartons: v => `${v} 箱`, netWeight: v => `净重 ${v} KG`, grossWeight: v => `毛重 ${v} KG`, volume: v => `体积 ${v} CBM`};
  const results = measures.map(([key]) => formatMeasure(row.value[key], key) && resultText[key](formatMeasure(row.value[key], key))).filter(Boolean);
  return <section className={`product-card${p.quoteOnly ? ' quote-only' : ''}`} data-row-id={p.id} aria-label={`产品 ${n}`}>
    <OrderDisclosure className="product-card-disclosure" defaultOpen={productDefaultOpen(p, issues, added)} summary={<>
      <span className="product-card-summary"><strong>{n}</strong>{p.image ? <img src={p.image} alt=""/> : <ImageSquare size={24}/>}<span className="product-summary-name">{[p.name, p.model].filter(Boolean).join(' ') || '未填写品名'}</span><span>{productQuantity(p.quantity)} {p.unit}</span><span>单价 {validDecimal(p.price) ? p.price : '—'} {q.currency}</span><strong>金额 {money(lineAmount(p, q.currency), q.currency)} {q.currency}</strong>{p.quoteOnly && <Badge>{phase4.enabled ? "只在报价单" : "仅报价"}</Badge>}</span>
      <span className="row-actions"><Btn quiet onClick={e => { e.stopPropagation(); e.preventDefault(); onCopy(); }}><Copy size={15}/>复制</Btn>{onRemove && <IconBtn label={`删除产品 ${n}`} onClick={e => { e.stopPropagation(); e.preventDefault(); onRemove(); }}><Trash size={15}/></IconBtn>}</span>
    </>}>
    {!phase4.enabled ? <label className="check-field inline"><input type="checkbox" checked={!!p.quoteOnly} onChange={e => editRow(p.id, x => x.quoteOnly = e.target.checked)}/>仅报价</label>
      : orderStage(q) !== 'quote' && <label className="check-field inline bought-toggle"><input type="checkbox" checked={!p.quoteOnly} onChange={e => editRow(p.id, x => x.quoteOnly = !e.target.checked)}/>客户买了{p.quoteOnly && <span className="bought-off">（只在报价单上）</span>}</label>}
    <div className="product-card-body product-card-rows">
      <OrderProductFields scheme={q.schemes[0]} product={p} edit={editScheme} editRow={fn => editRow(p.id, fn)} onRemove={onRemoveField}
        renderFields={fields => <>{fields.filter(({column}) => !moreColumn(column)).map(({node}) => node)}<OrderDisclosure summary="更多内容" defaultOpen={productMoreDefaultOpen(p, issues)}>{fields.filter(({column}) => moreColumn(column)).map(({node}) => node)}</OrderDisclosure></>}
        renderImage={(name, value, onChange) => <ImageCell label={label(name)} value={value} onChange={onChange}/>}
        renderBuiltin={c => {
          if (c.key === 'image') return <div className="field-image"><span>图片</span><ImageCell label={label('图片')} value={p.image} onChange={v => editRow(p.id, x => x.image = v)}/></div>;
          const key = (c.key === 'hs' ? 'hsCode' : c.key) as 'name' | 'model' | 'spec' | 'hsCode' | 'quantity' | 'price';
          const title = key === 'name' ? '品名' : key === 'price' ? `单价（${q.currency}）` : c.label;
          return <Field label={key === 'quantity' ? '数量 / 单位' : title} field={key} requirement={`${p.id}/${key}`}>{key === 'spec' ? <AutoTextarea aria-label={label(title)} rows={2} value={p.spec} onChange={e => editRow(p.id, x => x.spec = e.target.value)}/> : key === 'quantity' ? <div className="quantity-with-unit"><input aria-label={label('数量')} aria-invalid={!!p.quantity && !validDecimal(p.quantity, true)} {...decimalInput(p.quantity, v => editRow(p.id, x => x.quantity = v))}/><input data-field="unit" aria-label={label('单位')} placeholder="单位" value={p.unit} onChange={e => editRow(p.id, x => x.unit = e.target.value)}/></div> : key === 'price' ? <input aria-label={label('单价')} aria-invalid={!!p.price && !validDecimal(p.price)} {...decimalInput(p.price, v => editRow(p.id, x => x.price = v))}/> : <input aria-label={label(title)} value={p[key] ?? ''} onChange={e => editRow(p.id, x => x[key] = e.target.value)}/>}</Field>;
        }}/>
      <div className="product-amount"><span>金额（{q.currency}）</span><output>{money(lineAmount(p, q.currency), q.currency)}</output></div>
    </div>
    {phase2.enabled && <LibraryRowExtras p={p} scheme={q.schemes[0]} editRow={fn => editRow(p.id, fn)} editScheme={editScheme}/>}
    {(phase4.enabled || !p.quoteOnly) && <OrderDisclosure className="product-packing" summary={phase4.enabled && orderStage(q) !== 'shipping' ? '装箱数据（发货时再填）' : '装箱数据'} defaultOpen={packingDefaultOpen(p, issues)}><div className="product-grid">
      <Field label="包装" field="packing"><input aria-label={label('包装')} list="packing-kinds" value={k.packing} onChange={e => editRow(p.id, x => x.packing!.packing = e.target.value)}/></Field>
      {perCarton.map(([key, l]) => <Field key={key} label={l} field={key}><input aria-label={label(l)} {...decimalInput(k[key], v => editRow(p.id, x => x.packing![key] = v))}/></Field>)}
      <Field label="纸箱尺寸 cm（长 × 宽 × 高）" field="size" wide><div className="size-inputs">{(['length', 'width', 'height'] as const).map((key, i) => <input key={key} data-field={key} aria-label={label(['长', '宽', '高'][i])} {...decimalInput(k[key], v => editRow(p.id, x => x.packing![key] = v))}/>)}</div></Field>
    </div>
      <p className="packing-result">{results.length ? results.join(' · ') : '填写每箱数量、重量和纸箱尺寸后，自动算出箱数、重量和体积。'}</p>
      <details className="packing-override"><summary>手动调整箱数、重量或体积</summary><div className="product-grid">
        {measures.map(([key, l]) => <Field key={key} label={l} field={key}><input aria-label={label(l)} placeholder={formatMeasure(row.auto[key], key) || '自动计算'} {...decimalInput(k[key], v => editRow(p.id, x => x.packing![key] = v))}/></Field>)}
      </div><small>留空就按自动计算的结果。</small></details>
    </OrderDisclosure>}
    </OrderDisclosure>
  </section>;
}

const bankLabels: Record<keyof BankInfo, string> = {beneficiary: '收款人户名', account: '银行账号', bank: '开户银行', swift: 'SWIFT', bankAddress: '银行地址'};
function TermsStep({q, edit, editDoc}: StepProps) {
  const {notify} = useStore();
  const d = q.doc!; const s = q.schemes[0];
  const trade = parseTrade(d.incoterm ?? '');
  const suggestedTrade = suggestedTradeCode(trade.code, s.freight, s.insurance);
  const [tradeChanged, setTradeChanged] = useState(false);
  const [charges, setCharges] = useState<Set<string>>(() => new Set(['discount', 'freight', 'insurance'].filter(key => feeVisible(s[key as 'discount' | 'freight' | 'insurance']))));
  const placeField = useRef<HTMLDivElement>(null);
  const setTrade = (value: string) => { setTradeChanged(true); editDoc(x => changeTrade(x, value)); };
  const chooseTrade = (code: string) => {
    const next = switchTrade(d.incoterm ?? '', code);
    setTrade(next.value);
    if (!next.clearPlace) return;
    requestAnimationFrame(() => {
      const field = placeField.current;
      const details = field?.closest('details');
      if (details) details.open = true;
      field?.querySelector('input')?.focus();
    });
  };
  return <>
    <OrderDisclosure className="panel order-panel" area="trade" defaultOpen={tradeDefaultOpen(q)} summary={<><strong>交易条件</strong><span className="disclosure-summary-text">{[q.currency, d.incoterm, d.payment, d.leadTime].filter(Boolean).join(' · ')}</span><span className="disclosure-edit"/></>}><p className="order-note">形式发票、商业发票、合同用；报价单请在下方条款里写。</p><div className="form-grid two">
      <Select label="币种" value={q.currency} onChange={v => edit(x => x.currency = v)}>{Object.entries(currencyNames).map(([code, label]) => <option key={code} value={code}>{label}</option>)}</Select>
      <Select label="贸易术语" value={trade.code} onChange={chooseTrade}>{[...tradeCodes, '其他'].map(code => <option key={code}>{code}</option>)}</Select>
      {trade.code === '其他' ? <Input label="自填贸易术语与地点" value={trade.custom} onChange={v => setTrade(v)}/> : <div ref={placeField}><Input label="地点" placeholder={['EXW', 'FOB'].includes(trade.code) ? '起运港或交货地，如 天津' : ['CFR', 'CIF'].includes(trade.code) ? '目的港，如 海防' : '目的地，如 河内'} value={trade.place} onChange={v => setTrade(`${trade.code} ${v}`)}/></div>}
      <Input label="付款方式" placeholder="例如 T/T，30% 预付" value={d.payment ?? ''} onChange={v => editDoc(x => x.payment = v)}/>
      <Input label="交货期" placeholder="例如 收到预付款后 25 天" value={d.leadTime ?? ''} onChange={v => editDoc(x => x.leadTime = v)}/>
    </div></OrderDisclosure>
    <Panel title="折扣与另收费用"><div className="form-grid two">
      {(['discount', 'freight', 'insurance'] as const).map(key => {
        const title = {discount: '折扣', freight: '运费', insurance: '保险费'}[key];
        return feeVisible(s[key], charges.has(key)) ? <div key={key} onBlur={e => {
          const value = s[key] ?? '';
          if (!e.currentTarget.contains(e.relatedTarget) && value !== feeBlurValue(value)) {
            setCharges(previous => new Set(previous).add(key));
            edit(x => { x.schemes[0][key] = feeBlurValue(x.schemes[0][key] ?? ''); });
          }
        }}>
          <Input label={`${title}${key === 'discount' ? '金额' : ''}（${q.currency}）`} inputMode="decimal" hint={key === 'discount' ? undefined : '不填就不印'} value={s[key] ?? ''} onChange={v => {
            if (!charges.has(key)) setCharges(previous => new Set(previous).add(key));
            edit(x => x.schemes[0][key] = v);
          }}/>
          <Btn quiet onClick={() => {
            edit(x => x.schemes[0][key] = '');
            setCharges(previous => { const next = new Set(previous); next.delete(key); return next; });
          }}>清除{title}</Btn>
        </div> : null;
      })}</div>
      {suggestedTrade && <div className="row-actions"><p className="order-note">已填{[s.freight?.trim() && '运费', s.insurance?.trim() && '保险费'].filter(Boolean).join('和')}，请核对贸易术语和目的港。</p><Btn quiet onClick={() => {
        chooseTrade(suggestedTrade);
        notify({text: `贸易术语已改为 ${suggestedTrade}，请填写目的港`, kind: 'info'});
      }}>改为 {suggestedTrade}</Btn></div>}
      {s.fees.map((f, i) => <div className="fee-row" key={f.id} onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget) && (f.name !== feeBlurValue(f.name) || f.amount !== feeBlurValue(f.amount))) edit(x => {
          const fee = x.schemes[0].fees.find(fee => fee.id === f.id);
          if (fee) { fee.name = feeBlurValue(fee.name); fee.amount = feeBlurValue(fee.amount); }
        });
      }}><Input label={`费用 ${i + 1} 名称`} placeholder="例如 国内物流费" value={f.name} onChange={v => edit(x => x.schemes[0].fees[i].name = v)}/><Input label={`费用 ${i + 1} 金额`} inputMode="decimal" value={f.amount} onChange={v => edit(x => x.schemes[0].fees[i].amount = v)}/><IconBtn label={`删除费用 ${i + 1}`} onClick={() => {
        edit(x => { x.schemes[0].fees = x.schemes[0].fees.filter(fee => fee.id !== f.id); });
        notify({text: '已移除费用', actionLabel: '撤销', onAction: () => edit(x => restoreAt(x.schemes[0].fees, f, i))});
      }}><Trash/></IconBtn></div>)}
      <div className="order-fee-actions">{(['discount', 'freight', 'insurance'] as const).filter(key => !feeVisible(s[key], charges.has(key))).map(key => <Btn key={key} quiet onClick={() => setCharges(previous => new Set(previous).add(key))}>+ {{discount: '折扣', freight: '运费', insurance: '保险费'}[key]}</Btn>)}
      <Btn quiet onClick={() => edit(x => x.schemes[0].fees.push({id: uid(), name: '', amount: ''}))}>+ 其他费用</Btn></div></Panel>
    <Panel title="报价单" note="报价编号、日期和备注只印在报价单上；其他单据在左侧“其他单证”里分别填写。"><DocumentFields q={q} doc="quotation" edit={edit} editDoc={editDoc} bare tradeChanged={tradeChanged}/></Panel>
  </>;
}

function DocTabs({doc, pick, q, preparing}: {doc: DocType; pick: (kind: DocType) => void; q:Quote; preparing:Set<DocType>}) {
  return <div className="order-doc-tabs" role="tablist">{docTypes.map(t => <button key={t} role="tab" aria-selected={doc === t} className={doc === t ? 'active' : ''} onClick={() => pick(t)}>{docTypeNames[t]}{documentIssues(q,t).length>0&&` · 差 ${documentIssues(q,t).length} 项`}{preparing.has(t)&&<span className="preview-preparing" title="正在准备" aria-label="正在准备">●</span>}</button>)}</div>;
}

const contractTip = '请填写所有空白项，并由中越贸易律师核实中国出口与越南本地供货涉及的主体资格、税费、适用法律及争议解决条款。此模板为商务草案，不替代法律意见。';
function DocumentFields({q, doc, edit, editDoc, bare, tradeChanged=false}: StepProps & {doc: DocType; bare?: boolean; tradeChanged?: boolean}) {
  const {notify} = useStore();
  const d = q.doc!; const e = d.docs![doc];
  const editEntry = (fn: (e: typeof d.docs extends infer R ? R extends Record<DocType, infer E> ? E : never : never) => void) => editDoc(x => fn(x.docs![doc]));
  const text = (label: string, key: 'origin' | 'transport' | 'loadingPlace' | 'destination' | 'vehicle' | 'shipDate' | 'place' | 'inspectionDays' | 'law' | 'forum', extra: {type?: string; placeholder?: string; required?: boolean} = {}) =>
    <Input label={label} type={extra.type} placeholder={extra.placeholder} required={extra.required} value={d[key] ?? ''} onChange={v => editDoc(x => { x[key] = v; })}/>;
  const known = (key: 'place' | 'latePolicy' | 'law' | 'forum') => { const k = d.knownVi?.find(t => t.zh === (d[key] ?? '').trim()); return k ? <small className="known-vi">越南文（已确认）：{k.vi}</small> : null; };
  const prepayment = d.prepayment ?? ''; const balance = validDecimal(prepayment) && Number(prepayment) <= 100 ? `${100 - Number(prepayment)}%` : '—';
  const shipping = <Panel title="运输信息与唛头" note="商业发票和装箱单共用这部分内容，在其中一处填写即可。">
    <div className="form-grid two">{text('运输方式', 'transport', {placeholder: '例如 陆运'})}{text('起运地', 'loadingPlace')}{text('目的地', 'destination')}{text('车牌号 / 船名航次', 'vehicle')}{text('发货日期', 'shipDate', {type: 'date'})}</div>
    <Textarea label="唛头" rows={3} value={d.marks ?? ''} onChange={v => editDoc(x => x.marks = v)}/>
  </Panel>;
  const header = <RequiredFields.Provider value={orderRequirements(q, doc)}><div className="form-grid two">
      <Input label={docNumberLabels[doc]} required value={e.number} onChange={v => editEntry(x => x.number = v)}/>
      <Input label={doc === 'contract' ? '签订日期' : '单据日期'} type="date" required value={e.date} onChange={v => editEntry(x => x.date = v)}/>
      {e.validUntil !== undefined && <Input label="有效期至" type="date" value={e.validUntil} onChange={v => editEntry(x => x.validUntil = v)}/>}
      {doc === 'commercial' && text('原产地', 'origin')}
    </div></RequiredFields.Provider>;
  const currentTradeTerm = tradeTerm(d.incoterm ?? '');
  const terms = <>{doc === 'quotation' && tradeChanged && currentTradeTerm && !e.terms.some(term => term.text === currentTradeTerm) && <p className="order-note">贸易术语已改为 {parseTrade(d.incoterm ?? '').code}，要更新报价备注里的贸易条款吗？<Btn quiet onClick={() => editDoc(updateTradeTerm)}>更新</Btn></p>}<NumberedTerms items={e.terms} onChange={items => editEntry(x => x.terms = items)} onRemove={(item, index) => {
    editEntry(x => { x.terms = x.terms.filter(term => term.id !== item.id); });
    notify({text: '已移除条款', actionLabel: '撤销', onAction: () => editEntry(x => restoreAt(x.terms, item, index))});
  }}/></>;
  if (bare) return <>{header}<h3 className="document-subtitle">报价备注</h3>{terms}</>;
  return <>
    <Panel title="单据编号与日期">{header}</Panel>
    {(doc === 'commercial' || doc === 'packing') && shipping}
    {doc === 'contract' ? <Panel title="合同空白项" note="条款正文按合同模板固定，这里只填空白处。">
      <div className="form-grid two"><div>{text('签订地点', 'place', {required: true})}{known('place')}</div>
        <div><Input label="预付款比例 %" required value={prepayment} onChange={v => editDoc(x => x.prepayment = v)}/><small className="known-vi">余款比例：{balance}（自动计算）</small></div>
        {text('验收工作日', 'inspectionDays', {required: true})}</div>
      <Textarea label="逾期付款、逾期交货的处理方式" rows={2} value={d.latePolicy ?? ''} onChange={v => editDoc(x => x.latePolicy = v)}/>{known('latePolicy')}
      <div className="form-grid two"><div>{text('适用法律', 'law', {required: true})}{known('law')}</div><div>{text('争议处理机构 / 法院', 'forum', {required: true})}{known('forum')}</div></div>
      <Textarea label="补充条款（选填）" rows={3} value={d.supplement ?? ''} onChange={v => editDoc(x => x.supplement = v)}/>
      <p className="contract-note"><b>签署提示：</b>{contractTip}</p>
    </Panel> : <Panel title="备注条款" note={`只印在${docTypeNames[doc]}上。`}>{terms}</Panel>}
  </>;
}

// The document's effective template chooses the starting language and available languages.
function PreviewStep({q, doc, pick, saved, ready, onReady, onLocate, single=false}: {single?: boolean; q: Quote; doc: DocType; pick: (kind: DocType) => void; saved: boolean; ready: ReadyPdf | null; onReady: (r: ReadyPdf | null) => void; onLocate: (issue: QuoteIssue, kind: DocType) => void}) {
  const {data, updateQuote} = useStore();
  const sealHash = useSealHash(q);
  const languages = layoutLanguages(orderLayoutIn(data, q, doc) === 'dongming' ? 'dongming' : 'formal');
  const template = documentTemplate(q, doc);
  const languageKey = `${doc}:${template?.id}:${template?.revision}`;
  const [selected, setSelected] = useState<{key: string; language: Language}>();
  const language = previewLanguage(languages, selected?.key === languageKey ? selected.language : undefined, template?.language, orderCompany(data, q)?.language, phase3.enabled ? q.doc?.language : undefined);
  const setPicked = (language: Language) => setSelected({key: languageKey, language});
  // The contract pairs Chinese with one foreign language; downloads pair Chinese with the chosen translation.
  const translating: TranslationLanguage = doc === 'contract' ? contractLanguage(q, language) : language === 'zh' ? 'vi' : language;
  const exportLanguage: TranslationLanguage = usesEnglishIdentity(language) ? language as TranslationLanguage : 'vi';
  const [found,setLoc]=useState<Localization|null>(null),[version,setVersion]=useState(0),[attempt,setAttempt]=useState(0);
  const loc=found&&(found.language??'vi')===translating?found:null;
  const [failed,setFailed]=useState<Set<string>>(new Set());
  const jobs=sealHash===undefined?[]:previewJobs(q,loc,sealHash);
  const jobKeys=JSON.stringify(jobs.map(j=>j.key));
  const localization=loc?.revision===q.revision&&loc.status==='succeeded'?{id:loc.id,version:loc.version,language:translating}:undefined;
  useEffect(()=>{
    if(!saved)return;
    let active=true;
    setFailed(new Set());
    const timer=setTimeout(()=>void preparePreviews(q,jobs,()=>active,(key,error)=>{
      if(error)setFailed(previous=>new Set(previous).add(key));
      setVersion(n=>n+1);
    }),2000);
    return()=>{active=false;clearTimeout(timer);};
  },[q.id,q.revision,saved,jobKeys,attempt]);
  const stampable = phase6.enabled && orderDocumentTypes(q).some(t => t !== 'quotation');
  const sealState = stampable ? sealNote(q, data.companies ?? []) : 'mismatch';
  const preparing=new Set(jobs.filter(j=>!cachedPdf(q,j.localization,j.view,j.sealHash)&&!failed.has(j.key)).map(j=>j.view));
  const current = ready?.revision === q.revision && saved ? ready : null;
  const {flush} = useStore(); const hasUnsaved = useHasUnsavedChanges();
  const [busy, setBusy] = useState(false), [done, setDone] = useState(0), [error, setError] = useState(''), [showIssues, setShowIssues] = useState(false);
  const running = useRef(false), latest = useRef(q), mounted = useRef(true);
  latest.current = q;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const issues = allDocumentIssues(q, exportLanguage);
  async function downloadAll() {
    if (running.current) return;
    running.current = true;
    try {
      if (hasUnsaved) { setError('请先保存或取消正在修改的译文，再重试。'); return; }
      setError(''); setShowIssues(true);
      if (issues.length) return;
      const missing = englishIdentityProblem(q, exportLanguage); if (missing) { setError(missing); return; }
      setBusy(true); setDone(0);
      if (!(await flush())) { setError('请先完成订单保存，再重试下载。'); return; }
      const snapshot = structuredClone(latest.current);
      const bytes = await buildOrderArchive(snapshot, n => { if (mounted.current) setDone(n); }, undefined, exportLanguage, sealHash ?? '');
      if (!mounted.current) return;
      if (latest.current.id !== snapshot.id || latest.current.revision !== snapshot.revision) { setError('订单内容已改变，请重试下载。'); return; }
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], {type: 'application/zip'}));
      const a = document.createElement('a'); a.href = url; a.download = `${snapshot.number}_全部单据.zip`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { if (mounted.current) setError(e instanceof Error && (/翻译次数用完/.test(e.message) || e.message === sealChangedMessage) ? e.message : '单据没有全部准备好，请检查网络和翻译服务后重试。'); }
    finally { running.current = false; if (mounted.current) setBusy(false); }
  }

  return <>
    <div className="order-preview-bar">{!single && <DocTabs doc={doc} pick={pick} q={q} preparing={preparing}/>}<div className="row-actions order-download-actions">{stampable && sealState === '' && <label className="check-field inline order-seal"><input type="checkbox" checked={q.doc?.stamp !== false} onChange={e => { const on = e.target.checked; updateQuote(q.id, x => { if (on) delete x.doc!.stamp; else x.doc!.stamp = false; }); }}/>盖章</label>}<DownloadPdfButton q={q} doc={doc} current={current}/><Btn disabled={busy} onClick={() => void downloadAll()}>{busy ? `正在准备 ${done}/${orderExportDocuments(q, exportLanguage).length}…` : orderDocumentTypes(q).length === 1 ? (exportLanguage === 'vi' ? '下载报价单（中越两份）' : `下载报价单（中文和${languageNames[exportLanguage]}两份）`) : '下载全部单据'}</Btn></div></div>
    {stampable && sealState === 'none' && <p className="order-seal-note">公司资料里还没有印章，单据不盖章。<Link to="/settings">去上传</Link></p>}
    {stampable && sealState === 'mismatch' && <p className="order-seal-note">这张订单的卖方和公司资料对不上，不盖章。</p>}
    {error && <p role="alert">{error}<Btn disabled={busy} onClick={() => void downloadAll()}>重试</Btn></p>}
    {showIssues && !!issues.length && <ul className="preview-validation">{issues.map(({view, issue}, i) => <li key={i}><button onClick={() => onLocate(issue, view)}>{docTypeNames[view]}：{issue.message} → 去填写</button></li>)}</ul>}
    <div className="order-preview">{!orderDocumentTypes(q).includes(doc) ? <Empty title="这张订单只出报价单"><p>全部产品都勾选了“仅报价”。</p></Empty> : <PreparedOrderPreview onLocalization={setLoc} quote={q} view={doc} saved={saved} localization={localization} version={version} error={shown=>failed.has(pdfKey(q,shown!=='zh'?localization:undefined,doc,sealHash))} sealHash={sealHash} retry={()=>setAttempt(n=>n+1)} onReady={onReady} onLocate={issue=>onLocate(issue,doc)} language={language} languages={languages} onLanguage={setPicked}/>}</div>

  </>;
}

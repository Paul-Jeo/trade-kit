import {useEffect, useMemo, useRef, useState} from 'react';
import {Link, useLocation, useNavigate, useParams, useSearchParams} from 'react-router-dom';
import {useSession} from '../shared/Accounts';
import {useRegisterBotContext} from '../shared/shell-chrome';
import {SplitWorkspace} from './LiveQuotePreview';
import {RequiredFields, RequiredHint} from '../shared/RequiredFields';
import {useHasUnsavedChanges} from '../shared/UnsavedChanges';
import {useCompany} from '../shared/current-company';
import {pickIntoOrder} from '../customers';
import {createOrder, docTypes, fillOrderZalo, orderPath} from '../documents';
import {docTypeNames, type DocType, type Quote, type QuoteIssue} from '../domain';
import {useStore} from '../shared/store-context';
import {useOrderIssues} from './useOrderIssues';
import {Btn, Empty, Select} from '../shared/ui';
import {OrderDisclosure, useOrderActions, useOrderPreview} from './OrderForm';
import {OrderHeader, OrderTemplatePicker} from './OrderHeader';
import {BuyerStep, SellerStep} from './Parties';
import {PreviewStep} from './PreviewStep';
import {ProductStep} from './ProductStep';
import {DocumentFields, TermsStep} from './TermsStep';
import {documentSections, findOrderControl, linkedSections, orderSection, revealOrderControl, sellerDefaultOpen, type Section} from './disclosure';
import {availableOrderTemplates} from './interactions';
import {rememberOrder} from './records';
import {orderRequirements, stageOrderRequirements} from './required';
import {stageScopedIssues} from './stage';

export function NewOrderRoute() {
  const {data, setData} = useStore();
  const navigate = useNavigate();
  const {company} = useCompany();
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
    q.schemes[0].products[0].quoteOnly = false;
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
  return <div className="page"><section className="panel">
    <h1>新建订单</h1>
    <Select label="订单模板" value={selected.id} onChange={setPicked}>
      {templates.map(t => <option key={t.id} value={t.id}>{t.name}{t.id === company.defaultTemplateId ? '（默认）' : ''}</option>)}
    </Select>
    <Btn primary onClick={start}>开始填写订单</Btn>
  </section></div>;
}

export function OrderRoute() {
  const {id, section: raw} = useParams();
  const {data, updateQuote} = useStore();
  const q = data.quotes.find(x => x.id === id && x.docType === 'order');
  useEffect(() => {
    if (q && !q.company.zalo.trim() && data.company.zalo.trim()) updateQuote(q.id, x => fillOrderZalo(x, data.company));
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
  useRegisterBotContext(
    q
      ? {
          scopeKey: `order:${q.id}`,
          label: `当前订单 · ${q.number || q.id}`,
          kindLabel: '订单',
          summary: [q.customer, q.currency].filter(Boolean).join(' · ') || undefined,
        }
      : null,
  );
  if (!q) return <div className="page"><Empty title="没有找到这张订单"><Link className="btn primary" to="/records">打开订单记录</Link></Empty></div>;
  return documentSections.some(([key]) => key === section)
    ? <DocumentPage key={`${q.id}:${section}`} q={q} doc={section as DocType}/>
    : <OrderWorkspace key={q.id} q={q} section={section} legacySeller={raw?.toLowerCase() === 'seller'}/>;
}

function AiOrderNotice() {
  const {state, pathname, search} = useLocation();
  const navigate = useNavigate();
  const notice = state?.aiOrderNotice;
  if (!notice) return null;
  const updated = notice.action === 'updated';
  return <div className={`ai-order-notice${updated ? ' is-updated' : ''}`} role="status">
    <span>{updated
      ? `已更新已有草稿单 ${notice.orderNumber}：${notice.updateSummary || '请核对订单内容'}`
      : '已从聊天记录生成草稿订单（含五联单），下方已标出待补项'}</span>
    <Btn quiet onClick={() => navigate({pathname, search}, {replace: true, state: {...state, aiOrderNotice: null}})}>关闭</Btn>
  </div>;
}

function OrderWorkspace({q, section, legacySeller}: {q: Quote; section: Section; legacySeller: boolean}) {
  const {setReady, saved} = useOrderPreview(q);
  const docIssues = useOrderIssues(q);
  const activeIssues = useMemo(() => stageScopedIssues(q, docIssues), [q, docIssues]);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const {edit, editDoc, locate} = useOrderActions(q);
  const doc = docTypes.find(t => t === params.get('doc')) ?? 'quotation';
  const isPreview = section === 'preview';
  const requirements = useMemo(() => isPreview ? {} : stageOrderRequirements(q), [q, isPreview]);
  const index = linkedSections.findIndex(([key]) => key === section);
  const go = (i: number) => navigate(`${orderPath(q)}/${linkedSections[i][0]}`);
  return <div className="page order-page">
    <OrderHeader q={q}/>
    <AiOrderNotice/>
    <OrderTemplatePicker q={q}/>
    <h2 className="order-section-title"><span className="step-number">{index + 1}</span>{linkedSections[index][1]}</h2>
    <div className="order-body">
      <RequiredFields.Provider value={requirements}>
        {section !== 'preview' && <RequiredHint/>}
        {section === 'buyer' && <>
          <OrderDisclosure className="panel order-panel order-disclosure-panel" summary={<>卖方 {q.company.name || '未填写公司名称'}<span className="disclosure-edit"/><span className="sr-only">卖方资料</span></>} defaultOpen={sellerDefaultOpen(q, legacySeller, activeIssues)} forceOpen={legacySeller} area="seller">
            <SellerStep q={q} edit={edit} editDoc={editDoc}/>
          </OrderDisclosure>
          <div data-order-area="buyer"><BuyerStep q={q} edit={edit} editDoc={editDoc}/></div>
        </>}
        {section === 'products' && <ProductStep q={q} edit={edit} editDoc={editDoc}/>}
        {section === 'terms' && <TermsStep q={q} edit={edit} editDoc={editDoc}/>}
        {section === 'preview' && <PreviewStep q={q} doc={doc} pick={kind => { if (kind === doc) return; setReady(null); setParams({doc: kind}, {replace: true}); }} saved={saved} onReady={setReady} onLocate={locate}/>}
      </RequiredFields.Provider>
    </div>
    <div className="order-footer">
      {index > 0 ? <Btn onClick={() => go(index - 1)}>上一步：{linkedSections[index - 1][1]}</Btn> : <span/>}
      {index < linkedSections.length - 1 && <Btn primary onClick={() => go(index + 1)}>下一步：{linkedSections[index + 1][1]}</Btn>}
    </div>
  </div>;
}

// A single document: its own fields on the left, its live preview on the right.
function DocumentPage({q, doc}: {q: Quote; doc: DocType}) {
  const {edit, editDoc, locate} = useOrderActions(q);
  const {setReady, saved} = useOrderPreview(q);
  const requirements = useMemo(() => orderRequirements(q, doc), [q, doc]);
  return <div className="quote-workbench order-document">
    <div className="workbench-heading">
      <OrderHeader q={q}/>
    </div>
    <SplitWorkspace
      editor={<div className="order-body">
        <h2 className="order-section-title">{docTypeNames[doc]}</h2>
        <OrderTemplatePicker q={q} doc={doc}/>
        <RequiredFields.Provider value={requirements}>
          <RequiredHint/>
          <DocumentFields q={q} doc={doc} edit={edit} editDoc={editDoc}/>
        </RequiredFields.Provider>
      </div>}
      preview={<div className="order-document-preview">
        <PreviewStep q={q} doc={doc} pick={() => {}} saved={saved} onReady={setReady} onLocate={locate} single/>
      </div>}
    />
  </div>;
}

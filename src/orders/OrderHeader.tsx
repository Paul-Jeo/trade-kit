import {useEffect, useRef, useState, type ReactNode} from 'react';
import {Link} from 'react-router-dom';
import {Copy, LinkSimple} from '@phosphor-icons/react';
import {orderCompany} from '../companies';
import {companyTemplatesFor} from '../company-templates';
import {documentTemplate, orderPath, refreshOrderTemplates, setOrderTemplate} from '../documents';
import type {DocType, Quote} from '../domain';
import {useSession} from '../shared/Accounts';
import {isBotInternalSurfaceAllowed} from '../shared/bot-orchestration-state';
import {BotQuickActionModal} from '../shared/BotQuickActionModal';
import {ModulePendingBadge} from '../shared/ModulePendingBadge';
import {usePresentationMode} from '../shared/presentation-mode';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {publicShareIssues} from '../share-view';
import {useStore} from '../shared/store-context';
import {Badge, Btn, Modal, Select} from '../shared/ui';
import {useOrderActions} from './OrderForm';

let shareClipboardChain: Promise<void> = Promise.resolve();
let latestShareOp = 0;

export function OrderHeader({q, children}: {q: Quote; children?: ReactNode}) {
  const {saveState, flush, notify, syncExternalWorkspace} = useStore();
  const {openAccess} = useSession();
  const {reorder, editDoc, locate} = useOrderActions(q);
  const {clientMode} = usePresentationMode();
  const [sharing, setSharing] = useState(false);
  const [quickActionOpen, setQuickActionOpen] = useState(false);
  const canBotQuickAction = isBotInternalSurfaceAllowed({clientMode, openAccess});
  const activeOrderIdRef = useRef(q.id), shareSeqRef = useRef(0), shareAbortRef = useRef<AbortController | null>(null);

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
      notify({text: `还有 ${issues.length} 项必填内容未补全，补齐后才能分享给客户：${preview}`, kind: 'error', actionLabel: '去补填', onAction: () => locate(issues[0], 'quotation')});
      return;
    }
    const orderId = q.id, expectedRevision = q.revision;
    const seq = ++shareSeqRef.current, opId = ++latestShareOp;
    shareAbortRef.current?.abort();
    const ac = new AbortController();
    shareAbortRef.current = ac;
    const isStale = () => ac.signal.aborted || shareSeqRef.current !== seq || activeOrderIdRef.current !== orderId || latestShareOp !== opId;

    setSharing(true);
    try {
      const saved = await flush();
      if (isStale()) return;
      if (!saved) { notify({text: '当前订单还未保存成功，请先保存后再生成分享链接，避免发给客户旧价格', kind: 'error'}); return; }
      const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/share`, {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({docType: 'quotation', expectedRevision}), signal: ac.signal,
      });
      const body = await res.json().catch(() => ({}));
      if (isStale()) return;
      if (!res.ok || !body?.path) throw new Error(body?.error || '生成分享链接失败');
      const fullUrl = `${window.location.origin}${body.path}`;
      let copied = false;
      const writeJob = shareClipboardChain.then(async () => {
        if (isStale()) return;
        try { await navigator.clipboard.writeText(fullUrl); copied = true; } catch { copied = false; }
      });
      shareClipboardChain = writeJob.catch(() => {});
      await writeJob;
      if (isStale()) return;
      const warnSuffix = body.openAccessWarning ? '（当前为免登录模式，公网发客户前请设 QUOTE_OPEN_ACCESS=0）' : '（已隐藏内部备注）';
      notify({
        text: copied ? `已生成并复制客户只读报价链接${warnSuffix}` : `链接已生成，但浏览器未允许自动复制，请点右侧打开后手动复制：${fullUrl}`,
        kind: copied ? 'success' : 'info', actionLabel: '新窗口打开',
        onAction: () => window.open(fullUrl, '_blank', 'noopener,noreferrer'),
      });
    } catch (e) {
      if (isStale() || (e instanceof DOMException && e.name === 'AbortError')) return;
      notify({text: e instanceof Error ? e.message : '暂时无法生成分享链接', kind: 'error'});
    } finally {
      if (shareSeqRef.current === seq) setSharing(false);
    }
  }

  return <div className="order-heading">
    <div className="order-heading-info">
      <div className="workbench-title">
        <h1>{q.number}</h1>
        {q.customer && <span className="order-customer" title={q.customer}>{q.customer}</span>}
        <span className={saveState === '已保存' ? 'saved-label' : 'pending-label'} role="status">{saveState}</span>
      </div>
      {!clientMode && <input className="order-label internal-only" aria-label="订单备注名" placeholder="内部备注（仅自己可见）" maxLength={200} value={q.doc?.label ?? ''} onChange={e => editDoc(d => { d.label = e.target.value; })}/>}
    </div>
    <div className="row-actions">
      {children}
      {canBotQuickAction && (
        <>
          <ModulePendingBadge module="orders" objectId={q.id} compact onNotify={notify}/>
          <Btn quiet onClick={() => setQuickActionOpen(true)}>Bot 快捷更新</Btn>
        </>
      )}
      <Btn quiet disabled={sharing} onClick={() => void sharePublicLink()}><LinkSimple size={16} aria-hidden="true"/>{sharing ? '生成中…' : '分享给客户'}</Btn>
      <Btn quiet onClick={reorder}><Copy size={16} aria-hidden="true"/>再次下单</Btn>
      <Link className="btn quiet" to={`${orderPath(q)}/history`}>历史 PDF</Link>
      <ShellRightPanelToggle placement="header"/>
    </div>
    {quickActionOpen && canBotQuickAction && (
      <BotQuickActionModal
        targetModule="orders"
        objectId={q.id}
        objectLabel={q.number || q.id}
        currentValues={{
          condition: q.schemes[0]?.condition ?? '',
          terms: q.schemes[0]?.terms ?? '',
        }}
        onClose={() => setQuickActionOpen(false)}
        onApplied={async receipt => {
          await syncExternalWorkspace?.(receipt.workspaceRevision);
          notify({text: '已通过快捷动作更新订单条款', kind: 'success'});
        }}
      />
    )}
  </div>;
}

export function OrderTemplatePicker({q, doc}: {q: Quote; doc?: DocType}) {
  const {data, updateQuote, notify} = useStore();
  const company = orderCompany(data, q);
  const active = company ? companyTemplatesFor(data, company.id).filter(t => !t.disabled) : [];
  const saved = documentTemplate(q, doc);
  const override = doc ? q.doc?.templates?.[doc] : undefined;
  const shown = doc ? override : saved;
  const hasOverrides = !!Object.keys(q.doc?.templates ?? {}).length;
  const [pending, setPending] = useState('');
  const latest = (t: typeof saved) => t && active.find(x => x.id === t.id && x.revision > t.revision);
  const canRefresh = doc ? !!latest(saved) : [saved, ...Object.values(q.doc?.templates ?? {})].some(latest);
  function choose(id: string) {
    if (doc && !id) { updateQuote(q.id, order => { delete order.doc!.templates?.[doc]; }); return; }
    const next = active.find(t => t.id === id);
    if (!next) return;
    if (!doc && hasOverrides && pending !== id) { setPending(id); return; }
    updateQuote(q.id, order => setOrderTemplate(order, next, doc));
    if (!doc && hasOverrides) notify('已换整套模板，单独换过的单据也一起换回整套。');
  }
  const onlyTemplate = active.length === 1 ? active[0] : undefined;
  const hasMultiple = active.length > 1;
  const canSwitch = !hasMultiple && !!onlyTemplate && saved?.id !== onlyTemplate.id;
  const canClearOverride = !hasMultiple && !!override;
  return <div className="order-template-picker">
    {hasMultiple ? <>
      <Select label={doc ? '单独换这份单据的模板' : '订单模板'} value={shown?.id ?? ''} onChange={choose}>
        {doc ? <option value="">沿用整套{saved && !override ? `（${saved.name}）` : ''}</option> : !saved && <option value="" disabled>原来的样子</option>}
        {shown && !active.some(t => t.id === shown.id) && <option value={shown.id} disabled>{shown.name}（已停用）</option>}
        {active.map(t => <option key={t.id} value={t.id}>{shown?.id === t.id ? saved!.name : t.name}</option>)}
      </Select>
      <div className="row-actions">
        <Link className="btn quiet" to="/orders/templates">管理 / 添加更多模板</Link>
      </div>
    </> : <div className="row-actions">
      <span className="muted">
        {doc ? '当前单据模板：' : '当前订单模板：'}
        <strong>{saved?.name ?? '原来的样子'}</strong>
        {doc && !override && saved ? '（沿用整套）' : ''}
      </span>
      {canSwitch && onlyTemplate && <Btn quiet onClick={() => choose(onlyTemplate.id)}>使用{onlyTemplate.name}模板</Btn>}
      {canClearOverride && <Btn quiet onClick={() => choose('')}>沿用整套模板</Btn>}
      <Link className="btn quiet" to="/orders/templates">去模板管理添加/切换更多模板</Link>
    </div>}
    {canRefresh && <div className="row-actions">
      <Badge>模板有更新</Badge>
      <Btn quiet onClick={() => {
        const next = latest(saved);
        updateQuote(q.id, order => { if (doc && next) setOrderTemplate(order, next, doc); else refreshOrderTemplates(order, active); });
        notify('已换成最新的样子。');
      }}>换成最新</Btn>
    </div>}
    {pending && <Modal title="换整套模板" onClose={() => setPending('')}>
      <p>换整套模板时，单独换过的单据也会一起换回整套。</p>
      <div className="row-actions">
        <Btn onClick={() => setPending('')}>取消</Btn>
        <Btn primary onClick={() => { choose(pending); setPending(''); }}>换整套模板</Btn>
      </div>
    </Modal>}
  </div>;
}

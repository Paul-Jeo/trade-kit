import {useEffect, useRef, useState, type ReactNode} from 'react';
import {useNavigate} from 'react-router-dom';
import type {ReadyPdf} from './LiveQuotePreview';
import {copyOrder, orderPath} from '../documents';
import type {DocType, Quote, QuoteIssue, TradeDocument} from '../domain';
import {phase4} from '../features';
import {useStore} from '../shared/store-context';
import {HelpTip} from '../shared/ui';
import {stageIndex, stageNames} from './OrderStage';
import {sectionOf} from './disclosure';
import {markOrderPreviewed} from './preview';
import {rememberOrder} from './records';
import {orderStage} from './stage';

export type StepProps = {q: Quote; edit: (fn: (q: Quote) => void) => void; editDoc: (fn: (d: TradeDocument) => void) => void};

export function useReorder() {
  const {data, setData, notify} = useStore();
  const navigate = useNavigate();
  return (q: Quote) => {
    const next = copyOrder(q, data);
    setData(d => ({...d, quotes: [next, ...d.quotes]}));
    rememberOrder(next.id);
    notify('已再次下单，请核对客户、数量和单价');
    navigate(`${orderPath(next)}/buyer`);
  };
}

export function useOrderActions(q: Quote) {
  const {updateQuote} = useStore();
  const navigate = useNavigate();
  const reorder = useReorder();
  return {
    edit: (fn: (q: Quote) => void) => updateQuote(q.id, fn),
    editDoc: (fn: (d: TradeDocument) => void) => updateQuote(q.id, x => fn(x.doc!)),
    reorder: () => reorder(q),
    locate: (issue: QuoteIssue, kind: DocType) => navigate(`${orderPath(q)}/${sectionOf(issue, kind)}`, {state: {orderIssue: issue}}),
  };
}

export function useOrderPreview(q: Quote) {
  const {setData, saveState} = useStore();
  const [ready, setReady] = useState<ReadyPdf | null>(null);
  const saved = saveState === '已保存';
  const {id, revision, previewRevision} = q;
  useEffect(() => {
    if (ready?.revision !== revision || previewRevision === revision) return;
    setData(data => markOrderPreviewed(data, id, revision));
  }, [id, ready?.revision, previewRevision, revision]);
  return {ready, setReady, saved, current: ready?.revision === revision && saved ? ready : null};
}

export function Panel({title, children, note, tip, bare = false}: {title?: ReactNode; children: ReactNode; note?: ReactNode; tip?: string; bare?: boolean}) {
  if (bare) {
    return (
      <div className="order-band">
        {title && <h3 className="order-band-title">{title}{tip && <HelpTip text={tip}/>}</h3>}
        {note && <p className="order-note">{note}</p>}
        {children}
      </div>
    );
  }
  return <section className="panel order-panel">{title && <h2>{title}{tip && <HelpTip text={tip}/>}</h2>}{note && <p className="order-note">{note}</p>}{children}</section>;
}

export function OrderDisclosure({summary, children, defaultOpen = false, forceOpen = false, area, className = ''}: {summary: ReactNode; children: ReactNode; defaultOpen?: boolean; forceOpen?: boolean; area?: string; className?: string}) {
  const initial = useRef(defaultOpen), ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => { if (forceOpen && ref.current) ref.current.open = true; }, [forceOpen]);
  return <details ref={ref} open={initial.current} data-order-area={area} className={`order-disclosure ${className}`}><summary>{summary}</summary>{children}</details>;
}

// Fields a later stage needs: folded while the order is earlier, shown plainly once it gets there.
export function StageLater({q, stage, what, open = false, children}: {q: Quote; stage: 'deal' | 'shipping'; what: string; open?: boolean; children: ReactNode}) {
  const current = phase4.enabled ? orderStage(q) : undefined;
  if (!current || stageIndex(current) >= stageIndex(stage)) return <>{children}</>;
  return <OrderDisclosure className="stage-later" defaultOpen={open} summary={<>{what}<span className="disclosure-summary-text">{stageNames[stage]}时再填</span></>}>{children}</OrderDisclosure>;
}

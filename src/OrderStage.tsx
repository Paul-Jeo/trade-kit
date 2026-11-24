import {useState} from 'react';
import {ArrowCounterClockwise, Check, Handshake, Package, Receipt} from '@phosphor-icons/react';
import {docTypeNames, lineAmount, money, type DocType, type Quote} from './domain';
import {advanceToDeal, advanceToShipping, backTo, orderStage, setBought, stageDocs, type Stage} from './order-stage';
import {useStore} from './store-context';
import {Btn, Modal} from './ui';

export const stageNames: Record<Stage, string> = {quote: '报价', deal: '成交', shipping: '发货'};
const stageOrder: Stage[] = ['quote', 'deal', 'shipping'];
const stageIcons = {quote: Receipt, deal: Handshake, shipping: Package};
export const stageOfDoc = (doc: DocType): Stage => stageOrder.find(s => stageDocs[s].includes(doc))!;
export const stageIndex = (s: Stage) => stageOrder.indexOf(s);

// Where the order stands, and the one action that moves it on or back.
export function OrderStageBar({q}: {q: Quote}) {
  const {updateQuote, notify} = useStore();
  const stage = orderStage(q);
  const [choosing, setChoosing] = useState(false), [returning, setReturning] = useState<Stage | null>(null);
  if (!stage) return null;
  const at = stageIndex(stage);
  const replace = (fn: (x: Quote) => Quote) => updateQuote(q.id, x => { const next = fn(x); x.doc = next.doc; x.schemes = next.schemes; });
  return <div className="order-stage-bar" aria-label="订单阶段">
    <ol className="order-stages">{stageOrder.map((s, i) => {
      const Icon = stageIcons[s];
      return <li key={s} className={i < at ? 'is-done' : i === at ? 'is-current' : ''} aria-current={i === at ? 'step' : undefined}>
        <span className="order-stage-mark">{i < at ? <Check size={13} weight="bold"/> : <Icon size={14}/>}</span>
        <span className="order-stage-name">{stageNames[s]}</span>
        <small>{stageDocs[s].map(d => docTypeNames[d]).join('、')}</small>
      </li>;
    })}</ol>
    <div className="row-actions order-stage-actions">
      {stage !== 'quote' && <Btn quiet onClick={() => setReturning(stageOrder[at - 1])}><ArrowCounterClockwise size={15}/>退回{stageNames[stageOrder[at - 1]]}</Btn>}
      {stage === 'deal' && <Btn quiet onClick={() => setChoosing(true)}>调整买了哪几款</Btn>}
      {stage === 'quote' && <Btn primary onClick={() => setChoosing(true)}>客户下单了</Btn>}
      {stage === 'deal' && <Btn primary onClick={() => { replace(advanceToShipping); notify('已进入发货：装箱数据和运输信息现在要填了'); }}>准备发货</Btn>}
    </div>
    {choosing && <BoughtDialog q={q} entering={stage === 'quote'} onClose={() => setChoosing(false)} onConfirm={ids => {
      replace(x => stage === 'quote' ? advanceToDeal(x, ids) : setBought(x, ids));
      setChoosing(false);
      notify(stage === 'quote' ? '已进入成交：形式发票和合同只算客户买了的产品' : '已更新客户买了哪几款');
    }}/>}
    {returning && <Modal title={`退回${stageNames[returning]}？`} subtitle="已经填的内容都会保留，以后可以再推进。" onClose={() => setReturning(null)}>
      <div className="modal-actions"><Btn onClick={() => setReturning(null)}>取消</Btn><Btn primary onClick={() => { const to = returning; replace(x => backTo(x, to)); setReturning(null); notify(`已退回${stageNames[to]}`); }}>退回{stageNames[returning]}</Btn></div>
    </Modal>}
  </div>;
}

function BoughtDialog({q, entering, onClose, onConfirm}: {q: Quote; entering: boolean; onClose: () => void; onConfirm: (ids: string[]) => void}) {
  const products = q.schemes[0].products;
  // Coming back after a return keeps the last choice; a first visit starts with everything.
  const previous = products.filter(p => !p.quoteOnly).map(p => p.id);
  const [chosen, setChosen] = useState<string[]>(previous.length ? previous : products.map(p => p.id));
  const toggle = (id: string) => setChosen(c => c.includes(id) ? c.filter(x => x !== id) : [...c, id]);
  const total = products.filter(p => chosen.includes(p.id)).reduce((sum, p) => sum + Number(lineAmount(p, q.currency) ?? 0), 0);
  return <Modal title={entering ? '客户买了哪几款？' : '调整客户买了哪几款'} subtitle="勾选的产品进入形式发票、合同、商业发票和装箱单；没勾的只留在报价单上。" onClose={onClose} wide>
    <ul className="picker-list bought-list">{products.map((p, i) => <li key={p.id}><label className={chosen.includes(p.id) ? 'is-chosen' : ''}>
      <input type="checkbox" checked={chosen.includes(p.id)} onChange={() => toggle(p.id)}/>
      <span className="library-item-text"><strong>{String(i + 1).padStart(2, '0')} · {[p.name, p.model].filter(Boolean).join(' ') || '未填写品名'}</strong>
        <small>{[p.quantity && `${p.quantity} ${p.unit}`, p.price && `单价 ${p.price}`].filter(Boolean).join(' · ') || '—'}</small></span>
      <span className="bought-amount">{money(lineAmount(p, q.currency), q.currency)} {q.currency}</span>
    </label></li>)}</ul>
    <p className="table-note">已选 {chosen.length} / {products.length} 款，货款合计 {money(String(total), q.currency)} {q.currency}</p>
    <div className="modal-actions"><Btn onClick={onClose}>取消</Btn><Btn primary disabled={!chosen.length} onClick={() => onConfirm(chosen)}>{entering ? '进入成交' : '保存'}</Btn></div>
  </Modal>;
}

// Shown on a document page that belongs to a later stage: it still works, nothing is locked.
export function StageDocHint({q, doc}: {q: Quote; doc: DocType}) {
  const stage = orderStage(q);
  if (!stage || stageIndex(stageOfDoc(doc)) <= stageIndex(stage)) return null;
  return <p className="order-note stage-doc-hint">{docTypeNames[doc]}属于{stageNames[stageOfDoc(doc)]}阶段，这张订单还在{stageNames[stage]}。也可以直接出单，缺的内容在下面标出。</p>;
}

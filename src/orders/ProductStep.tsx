import {useRef, useState, type ReactNode} from 'react';
import {Copy, ImageSquare, Plus, Trash} from '@phosphor-icons/react';
import {AddFieldModal} from './AddFieldModal';
import {ImagePicker} from '../shared/ImagePicker';
import {RequiredControl, useRequirement} from '../shared/RequiredFields';
import {boughtProducts, emptyPacking, formatMeasure, orderProduct, packingRow, packingSummary} from '../documents';
import {addProductColumn, lineAmount, money, normalizeNumericInput, removeProductColumn, totals, uid, validDecimal, type PackingInfo, type Product, type ProductColumn, type Quote, type QuoteIssue, type Scheme} from '../domain';
import {phase2, phase4} from '../features';
import {useStore} from '../shared/store-context';
import {useOrderIssues} from './useOrderIssues';
import {AutoTextarea, Badge, Btn, IconBtn, Modal} from '../shared/ui';
import {OrderDisclosure, type StepProps} from './OrderForm';
import {LibraryPickerButton, LibraryRowExtras} from './OrderLibrary';
import {OrderProductFields} from './OrderProductFields';
import {moreProductColumn, packingDefaultOpen, productDefaultOpen, productMoreDefaultOpen, productQuantity} from './disclosure';
import {restoreAt} from './interactions';
import {orderStage, stageNewRow} from './stage';

function ImageCell({label, value, onChange}: {label: string; value: string; onChange: (v: string) => void}) {
  const {notify} = useStore();
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="entry-image" aria-label={label} onClick={() => setOpen(true)}>
      {value ? <img src={value} alt={label}/> : <><ImageSquare size={22}/><span>添加图片</span></>}
    </button>
    {open && <Modal title={label} onClose={() => setOpen(false)}>
      <ImagePicker label={label} value={value} onChange={onChange} notify={notify}/>
      <div className="modal-actions"><Btn primary onClick={() => setOpen(false)}>完成</Btn></div>
    </Modal>}
  </>;
}

const decimalInput = (value: string, set: (v: string) => void) => ({
  inputMode: 'decimal' as const, value,
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => set(e.target.value),
  onBlur: (e: React.FocusEvent<HTMLInputElement>) => { const v = normalizeNumericInput(e.target.value); if (v !== value) set(v); },
});

export function ProductStep({q, edit, editDoc}: StepProps) {
  const {notify} = useStore();
  const [adding, setAdding] = useState(false), [removing, setRemoving] = useState<ProductColumn | null>(null);
  const [added, setAdded] = useState<Set<string>>(new Set());
  const issues = useOrderIssues(q).map(({issue}) => issue);
  // After the deal, a new row stays on the quotation until marked as bought.
  const addRow = (p: Product, index: number) => {
    setAdded(previous => new Set(previous).add(p.id));
    edit(x => x.schemes[0].products.splice(index, 0, phase4.enabled ? stageNewRow(x, p) : p));
  };
  const stage = phase4.enabled ? orderStage(q) : undefined;
  const s = q.schemes[0];
  const bought = boughtProducts(s.products);
  const boughtScheme = {...s, products: bought};
  const summary = packingSummary({...q, schemes: [boughtScheme]});
  const priced = totals(s, q.currency);
  const mixed = bought.length < s.products.length && bought.length > 0;
  const other = mixed ? totals(boughtScheme, q.currency) : priced;
  const quantity = packingSummary(q).totals.quantity;
  const amount = (t: ReturnType<typeof totals>, products = s.products) =>
    products.some(p => lineAmount(p, q.currency) === null) && t.invalid ? '数量或单价还没填完'
      : t.invalid ? '费用还没填完' : `${money(t.total, q.currency)} ${q.currency}`;
  const editRow = (id: string, fn: (p: Product) => void) => edit(x => {
    const p = x.schemes[0].products.find(p => p.id === id);
    if (p) { p.packing ??= emptyPacking(); fn(p); }
  });
  return <>
    {stage
      ? <p className="order-note">每个产品一张卡片：上面填价格；装箱数据到发货时再填，系统自动算出箱数、重量和体积。{stage !== 'quote' && '没勾“客户买了”的产品只留在报价单上。'}</p>
      : <p className="order-note">每个产品一张卡片：上面填价格，下面填装箱数据，系统自动算出箱数、重量和体积。勾选"仅报价"的产品只出现在报价单里，数量和金额仍计入报价单合计。</p>}
    <label className="check-field"><input type="checkbox" checked={!!q.doc!.showImages} onChange={e => editDoc(x => (x.showImages = e.target.checked))}/>单据中显示产品图片</label>
    <Btn quiet onClick={() => setAdding(true)}><Plus size={16}/>添加内容</Btn>
    {adding && <AddFieldModal onClose={() => setAdding(false)} onAdd={f => { edit(x => addProductColumn(x.schemes[0], f.label, f.type, f.options)); setAdding(false); }}/>}
    {removing && <Modal title={`删除${removing.label}？`} subtitle="删除后所有产品的这一项内容都会清空" onClose={() => setRemoving(null)}>
      <div className="modal-actions">
        <Btn onClick={() => setRemoving(null)}>取消</Btn>
        <Btn danger onClick={() => { edit(x => removeProductColumn(x.schemes[0], removing.key)); setRemoving(null); }}>删除</Btn>
      </div>
    </Modal>}
    {s.products.map((p, i) => (
      <ProductCard key={p.id} q={q} p={p} index={i} issues={issues} added={added.has(p.id)} editRow={editRow}
        editScheme={fn => edit(x => fn(x.schemes[0]))} onRemoveField={setRemoving}
        onCopy={() => addRow({...structuredClone(p), id: uid()}, i + 1)}
        onRemove={s.products.length > 1 ? () => {
          edit(x => { x.schemes[0].products = x.schemes[0].products.filter(row => row.id !== p.id); });
          notify({text: '已移除产品', actionLabel: '撤销', onAction: () => edit(x => restoreAt(x.schemes[0].products, p, i))});
        } : undefined}/>
    ))}
    <div className="product-add-actions">
      <Btn onClick={() => addRow(orderProduct(), s.products.length)}><Plus size={16}/>添加产品</Btn>
      {phase2.enabled && <LibraryPickerButton onInsert={rows => {
        setAdded(previous => new Set([...previous, ...rows.map(r => r.id)]));
        edit(x => { x.schemes[0].products.push(...rows.map(r => (phase4.enabled ? stageNewRow(x, r) : r))); });
      }}/>}
    </div>
    <section className="panel order-panel order-summary">
      <h2>报价单合计</h2>
      <dl className="order-facts">
        <dt>金额</dt><dd>{amount(priced)}</dd>
        <dt>数量</dt><dd>{quantity || '—'}</dd>
        {mixed && <><dt>其他单据合计</dt><dd>{amount(other, bought)} · {summary.totals.quantity || '—'}</dd></>}
        <dt>箱数</dt><dd>{summary.totals.cartons}</dd>
        <dt>毛重 / 净重</dt><dd>{summary.totals.grossWeight} KG / {summary.totals.netWeight} KG</dd>
        <dt>体积</dt><dd>{summary.totals.volume} CBM</dd>
      </dl>
      <p className="order-note">{stage ? '报价单金额和数量包含全部产品。箱数、重量和体积只计算客户买了的产品。' : '报价单金额和数量包含全部产品。箱数、重量和体积只计算未勾选“仅报价”的产品。'}</p>
    </section>
    <datalist id="packing-kinds"><option value="纸箱"/><option value="木箱"/><option value="托盘"/></datalist>
  </>;
}

const perCarton: [keyof PackingInfo, string][] = [['perCarton', '每箱数量'], ['netPerCarton', '每箱净重 KG'], ['grossPerCarton', '每箱毛重 KG']];
const measures: ['cartons' | 'netWeight' | 'grossWeight' | 'volume', string][] = [['cartons', '箱数'], ['netWeight', '总净重 KG'], ['grossWeight', '总毛重 KG'], ['volume', '体积 CBM']];
const resultText: Record<(typeof measures)[number][0], (v: string) => string> = {
  cartons: v => `${v} 箱`, netWeight: v => `净重 ${v} KG`, grossWeight: v => `毛重 ${v} KG`, volume: v => `体积 ${v} CBM`,
};

function Field({label, field, children, wide, requirement}: {label: string; field: string; children: ReactNode; wide?: boolean; requirement?: string}) {
  return <RequiredControl label={label} docs={useRequirement(requirement ?? '').docs} className={wide ? 'wide' : ''} field={field}>{children}</RequiredControl>;
}

function ProductCard({q, p, index, issues, added, editRow, editScheme, onRemoveField, onCopy, onRemove}: {
  q: Quote; p: Product; index: number; issues: QuoteIssue[]; added: boolean;
  editRow: (id: string, fn: (p: Product) => void) => void; editScheme: (fn: (s: Scheme) => void) => void;
  onRemoveField: (c: ProductColumn) => void; onCopy: () => void; onRemove?: () => void;
}) {
  const k = p.packing ?? emptyPacking(), row = packingRow(p), n = String(index + 1).padStart(2, '0');
  const initialProduct = useRef(p);
  const moreColumn = (c: ProductColumn) => moreProductColumn(initialProduct.current, c);
  const label = (l: string) => `第 ${index + 1} 个产品${l}`;
  const results = measures.map(([key]) => formatMeasure(row.value[key], key) && resultText[key](formatMeasure(row.value[key], key))).filter(Boolean);
  return <section className={`product-card${p.quoteOnly ? ' quote-only' : ''}`} data-row-id={p.id} aria-label={`产品 ${n}`}>
    <OrderDisclosure className="product-card-disclosure" defaultOpen={productDefaultOpen(p, issues, added)} summary={<>
      <span className="product-card-summary">
        <strong>{n}</strong>
        {p.image ? <img src={p.image} alt=""/> : <ImageSquare size={24}/>}
        <span className="product-summary-name">{[p.name, p.model].filter(Boolean).join(' ') || '未填写品名'}</span>
        <span>{productQuantity(p.quantity)} {p.unit}</span>
        <span>单价 {validDecimal(p.price) ? p.price : '—'} {q.currency}</span>
        <strong>金额 {money(lineAmount(p, q.currency), q.currency)} {q.currency}</strong>
        {p.quoteOnly && <Badge>{phase4.enabled ? '只在报价单' : '仅报价'}</Badge>}
      </span>
      <span className="row-actions">
        <Btn quiet onClick={e => { e.stopPropagation(); e.preventDefault(); onCopy(); }}><Copy size={15}/>复制</Btn>
        {onRemove && <IconBtn label={`删除产品 ${n}`} onClick={e => { e.stopPropagation(); e.preventDefault(); onRemove(); }}><Trash size={15}/></IconBtn>}
      </span>
    </>}>
      {!phase4.enabled
        ? <label className="check-field inline"><input type="checkbox" checked={!!p.quoteOnly} onChange={e => editRow(p.id, x => (x.quoteOnly = e.target.checked))}/>仅报价</label>
        : orderStage(q) !== 'quote' && <label className="check-field inline bought-toggle">
            <input type="checkbox" checked={!p.quoteOnly} onChange={e => editRow(p.id, x => (x.quoteOnly = !e.target.checked))}/>
            客户买了{p.quoteOnly && <span className="bought-off">（只在报价单上）</span>}
          </label>}
      <div className="product-card-body product-card-rows">
        <OrderProductFields scheme={q.schemes[0]} product={p} edit={editScheme} editRow={fn => editRow(p.id, fn)} onRemove={onRemoveField}
          renderFields={fields => <>
            {fields.filter(({column}) => !moreColumn(column)).map(({node}) => node)}
            <OrderDisclosure summary="更多内容" defaultOpen={productMoreDefaultOpen(p, issues)}>
              {fields.filter(({column}) => moreColumn(column)).map(({node}) => node)}
            </OrderDisclosure>
          </>}
          renderImage={(name, value, onChange) => <ImageCell label={label(name)} value={value} onChange={onChange}/>}
          renderBuiltin={c => {
            if (c.key === 'image') return <div className="field-image"><span>图片</span><ImageCell label={label('图片')} value={p.image} onChange={v => editRow(p.id, x => (x.image = v))}/></div>;
            const key = (c.key === 'hs' ? 'hsCode' : c.key) as 'name' | 'model' | 'spec' | 'hsCode' | 'quantity' | 'price';
            const title = key === 'name' ? '品名' : key === 'price' ? `单价（${q.currency}）` : c.label;
            return <Field label={key === 'quantity' ? '数量 / 单位' : title} field={key} requirement={`${p.id}/${key}`}>
              {key === 'spec' ? <AutoTextarea aria-label={label(title)} rows={2} value={p.spec} onChange={e => editRow(p.id, x => (x.spec = e.target.value))}/>
                : key === 'quantity' ? <div className="quantity-with-unit">
                    <input aria-label={label('数量')} aria-invalid={!!p.quantity && !validDecimal(p.quantity, true)} {...decimalInput(p.quantity, v => editRow(p.id, x => (x.quantity = v)))}/>
                    <input data-field="unit" aria-label={label('单位')} placeholder="单位" value={p.unit} onChange={e => editRow(p.id, x => (x.unit = e.target.value))}/>
                  </div>
                : key === 'price' ? <input aria-label={label('单价')} aria-invalid={!!p.price && !validDecimal(p.price)} {...decimalInput(p.price, v => editRow(p.id, x => (x.price = v)))}/>
                : <input aria-label={label(title)} value={p[key] ?? ''} onChange={e => editRow(p.id, x => (x[key] = e.target.value))}/>}
            </Field>;
          }}/>
        <div className="product-amount"><span>金额（{q.currency}）</span><output>{money(lineAmount(p, q.currency), q.currency)}</output></div>
      </div>
      {phase2.enabled && <LibraryRowExtras p={p} scheme={q.schemes[0]} editRow={fn => editRow(p.id, fn)} editScheme={editScheme}/>}
      {(phase4.enabled || !p.quoteOnly) && <OrderDisclosure className="product-packing" summary={phase4.enabled && orderStage(q) !== 'shipping' ? '装箱数据（发货时再填）' : '装箱数据'} defaultOpen={packingDefaultOpen(p, issues)}>
        <div className="product-grid">
          <Field label="包装" field="packing"><input aria-label={label('包装')} list="packing-kinds" value={k.packing} onChange={e => editRow(p.id, x => (x.packing!.packing = e.target.value))}/></Field>
          {perCarton.map(([key, l]) => <Field key={key} label={l} field={key}><input aria-label={label(l)} {...decimalInput(k[key], v => editRow(p.id, x => (x.packing![key] = v)))}/></Field>)}
          <Field label="纸箱尺寸 cm（长 × 宽 × 高）" field="size" wide>
            <div className="size-inputs">{(['length', 'width', 'height'] as const).map((key, i) => (
              <input key={key} data-field={key} aria-label={label(['长', '宽', '高'][i])} {...decimalInput(k[key], v => editRow(p.id, x => (x.packing![key] = v)))}/>
            ))}</div>
          </Field>
        </div>
        <p className="packing-result">{results.length ? results.join(' · ') : '填写每箱数量、重量和纸箱尺寸后，自动算出箱数、重量和体积。'}</p>
        <details className="packing-override">
          <summary>手动调整箱数、重量或体积</summary>
          <div className="product-grid">{measures.map(([key, l]) => (
            <Field key={key} label={l} field={key}><input aria-label={label(l)} placeholder={formatMeasure(row.auto[key], key) || '自动计算'} {...decimalInput(k[key], v => editRow(p.id, x => (x.packing![key] = v)))}/></Field>
          ))}</div>
          <small>留空就按自动计算的结果。</small>
        </details>
      </OrderDisclosure>}
    </OrderDisclosure>
  </section>;
}

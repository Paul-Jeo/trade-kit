import {useRef, useState, type ReactNode} from 'react';
import {DotsSixVertical, Trash} from '@phosphor-icons/react';
import {columnsFor, reorderColumn, setProductField, type Product, type ProductColumn, type Scheme} from '../domain';
import {IconBtn, Input} from '../shared/ui';
import {OptionSelect} from './OptionEditor';

export function OrderProductFields({scheme, product, edit, editRow, renderBuiltin, renderImage, onRemove, renderFields}: {
  scheme: Scheme; product: Product; edit: (fn: (s: Scheme) => void) => void; editRow: (fn: (p: Product) => void) => void;
  renderFields?: (fields: {column: ProductColumn; node: ReactNode}[]) => ReactNode;
  renderBuiltin: (c: ProductColumn) => ReactNode; renderImage: (label: string, value: string, change: (v: string) => void) => ReactNode; onRemove: (c: ProductColumn) => void;
}) {
  const host = useRef<HTMLDivElement>(null), drag = useRef({source: '', target: ''});
  const [over, setOver] = useState(''), [source, setSource] = useState(''), [announcement, setAnnouncement] = useState('');
  const columns = columnsFor(scheme).filter(c => !['index', 'amount'].includes(c.key));
  const reset = () => { drag.current = {source: '', target: ''}; setSource(''); setOver(''); };
  const move = (from: string, to: string) => { edit(s => reorderColumn(s, from, to)); setAnnouncement('顺序已调整，所有产品和单据都会按此顺序显示。'); };
  const fields = columns.map((c, i) => {
    const value = product.extras.find(f => f.columnKey === c.key)?.value ?? '';
    const change = (v: string) => editRow(p => setProductField(p, c, v));
    const after = columns.findIndex(x => x.key === source) < i;
    return {column: c, node: <div key={c.key} data-entry-column={c.key} data-field={c.key === 'hs' ? 'hsCode' : c.key} className={`order-product-field${over === c.key && over !== source ? after ? ' drop-after' : ' drop-before' : ''}${source === c.key ? ' dragging' : ''}`}>
      <button type="button" className="field-drag" aria-label={`拖动排序 ${c.label}`} title="上下拖动，或用上下方向键调整顺序"
        onPointerDown={e => { if (e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); drag.current = {source: c.key, target: c.key}; setSource(c.key); setOver(c.key); }}
        onPointerMove={e => { if (!drag.current.source) return; const target = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-entry-column]'); if (target && host.current?.contains(target)) { drag.current.target = target.dataset.entryColumn!; setOver(drag.current.target); } if (e.clientY > window.innerHeight - 60) window.scrollBy(0, 16); else if (e.clientY < 60) window.scrollBy(0, -16); }}
        onPointerUp={e => { const {source, target} = drag.current; if (source && target && source !== target) move(source, target); reset(); if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); }}
        onPointerCancel={reset} onLostPointerCapture={reset}
        onKeyDown={e => { if (e.key === 'Escape') reset(); if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const target = columns[i + (e.key === 'ArrowUp' ? -1 : 1)]; if (target) move(c.key, target.key); } }}><DotsSixVertical size={20}/></button>
      <div className="order-field-control">{!c.type ? renderBuiltin(c) : c.type === 'image' ? <div className="field-image"><span>{c.label}</span>{renderImage(c.label, value, change)}</div> : c.type === 'select' ? <OptionSelect label={c.label} value={value} options={c.options ?? []} onChange={change}/> : <Input label={c.label} type={c.type} step={c.type === 'number' ? 'any' : undefined} value={value} onChange={change}/>}</div>
      {c.type && <IconBtn label={`删除${c.label}`} onClick={() => onRemove(c)}><Trash size={16}/></IconBtn>}
    </div>};
  });
  return <div className="order-product-fields" ref={host}><span className="sr-only" role="status">{announcement}</span>{renderFields ? renderFields(fields) : fields.map(({node}) => node)}</div>;
}

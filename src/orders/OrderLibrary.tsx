import {useMemo, useState} from 'react';
import {ArrowsInLineVertical, ArrowsOutLineVertical, BookmarkSimple, Books, MagnifyingGlass, Plus, Trash, Warning} from '@phosphor-icons/react';
import {uid, type LibraryProduct, type ParamRow, type Product, type Scheme} from '../domain';
import {applyWriteBack, choosePrintImages, diffForWriteBack, mergeBlock, pickIntoOrder, splitBlock} from '../product-library';
import {useStore} from '../shared/store-context';
import {readableError} from '../shared/ui-errors';
import {AssetThumb, assetDataUrl} from '../shared/library-images';
import {Badge, Btn, IconBtn, Modal} from '../shared/ui';
import {restoreAt} from './interactions';

// "从产品库选": insert copies of library products (one row per size) at the end of the order.
export function LibraryPickerButton({onInsert}: {onInsert: (rows: Product[]) => void}) {
  const {data} = useStore(); const [open, setOpen] = useState(false);
  const available = (data.productLibrary ?? []).filter(p => !p.disabled);
  return <>
    <Btn onClick={() => setOpen(true)}><Books size={16}/>从产品库选</Btn>
    {open && <LibraryPicker products={available} onClose={() => setOpen(false)} onInsert={rows => { onInsert(rows); setOpen(false); }}/>}
  </>;
}

function LibraryPicker({products, onClose, onInsert}: {products: LibraryProduct[]; onClose: () => void; onInsert: (rows: Product[]) => void}) {
  const {notify} = useStore();
  const [query, setQuery] = useState(''), [chosen, setChosen] = useState<string[]>([]), [busy, setBusy] = useState(false);
  const list = useMemo(() => { const w = query.trim().toLowerCase(); return products.filter(p => !w || `${p.name} ${p.model}`.toLowerCase().includes(w)); }, [products, query]);
  const toggle = (id: string) => setChosen(c => c.includes(id) ? c.filter(x => x !== id) : [...c, id]);
  async function insert() {
    setBusy(true);
    const rows = chosen.flatMap(id => pickIntoOrder(products.find(p => p.id === id)!));
    // The classic and formal layouts still print a row's single embedded picture.
    await Promise.all(rows.map(async row => { const first = row.printImages?.[0]; if (first) row.image = await assetDataUrl(first).catch(() => ''); }));
    if (rows.some(r => r.printImages?.length && !r.image)) notify({text: '有图片暂时读不到，参数表报价单仍会按产品库的图片出', kind: 'error'});
    onInsert(rows); setBusy(false);
  }
  return <Modal title="从产品库选" subtitle="选中的产品会复制进这张订单；在订单里改不会影响产品库。" onClose={onClose} wide>
    {!products.length ? <p className="library-empty">产品库里还没有产品。可以先到左侧“产品库”建好再来选。</p> : <>
      <label className="library-search"><MagnifyingGlass size={16} aria-hidden/><input type="search" placeholder="搜品名、型号" value={query} onChange={e => setQuery(e.target.value)} aria-label="搜索产品库"/></label>
      <ul className="picker-list">{list.map(p => <li key={p.id}><label className={chosen.includes(p.id) ? 'is-chosen' : ''}>
        <input type="checkbox" checked={chosen.includes(p.id)} onChange={() => toggle(p.id)}/>
        <AssetThumb id={p.images[0]} alt="" size={48}/>
        <span className="library-item-text"><strong>{p.name}</strong><small>{[p.model, p.variants?.length ? `${p.variants.length} 个规格：${p.variants.map(v => v.label).join('、')}` : p.price && `单价 ${p.price}`, p.params.length ? `${p.params.length} 项参数` : '无参数'].filter(Boolean).join(' · ')}</small></span>
      </label></li>)}</ul>
    </>}
    <div className="modal-actions"><Btn onClick={onClose}>取消</Btn><Btn primary disabled={!chosen.length || busy} onClick={() => void insert()}>{busy ? '正在加入…' : chosen.length ? `加入 ${chosen.length} 个产品` : '加入订单'}</Btn></div>
  </Modal>;
}

// Parameters, printed pictures, grouping and write-back for one order row.
export function LibraryRowExtras({p, scheme, editRow, editScheme}: {p: Product; scheme: Scheme; editRow: (fn: (p: Product) => void) => void; editScheme: (fn: (s: Scheme) => void) => void}) {
  const {data, setData, notify} = useStore();
  const [writing, setWriting] = useState(false);
  const rows = scheme.products, index = rows.findIndex(r => r.id === p.id), previous = rows[index - 1];
  const params = p.params ?? [], images = p.images ?? [], printed = p.printImages ?? [];
  const library = p.picked ? (data.productLibrary ?? []).find(x => x.id === p.picked!.libraryId) : undefined;
  const inBlock = !!p.block && rows.filter(r => r.block?.id === p.block!.id).length > 1;
  const firstInBlock = inBlock && rows.find(r => r.block?.id === p.block!.id)?.id === p.id;
  const setParam = (i: number, patch: Partial<ParamRow>) => editRow(x => { x.params = (x.params ?? []).map((r, j) => j === i ? {...r, ...patch} : r); });
  const togglePrint = (id: string) => editRow(x => {
    const current = x.printImages ?? [];
    x.printImages = current.includes(id) ? current.filter(i => i !== id) : choosePrintImages(x.images ?? [], [...current, id]);
  });
  const joinPrevious = () => {
    try { const ids = previous.block ? rows.filter(r => r.block?.id === previous.block!.id).map(r => r.id).concat(p.id) : [previous.id, p.id];
      editScheme(s => { s.products = mergeBlock(s.products, ids); }); notify('已和上一个产品合成一块，共用第一块的图片'); }
    catch (e) { notify({text: readableError(e instanceof Error ? e.message : '', '没能合成一块'), kind: 'error'}); }
  };
  const fromLibrary = (r?: Product) => !!r && !!(r.picked || r.params?.length || r.images?.length);
  // Ordinary hand-typed rows keep the card exactly as before.
  if (!fromLibrary(p)) return null;
  return <div className="library-extras">
    {(params.length > 0 || p.picked) && <details className="order-params" open={params.length > 0 && params.length <= 20}>
      <summary>规格参数 <span className="disclosure-summary-text">{params.length ? `${params.length} 项，只印在“参数表”报价单上` : '没有参数'}</span></summary>
      <table className="entry-table param-table"><thead><tr><th scope="col">参数名</th><th scope="col">数值</th><th scope="col"><span className="visually-hidden">操作</span></th></tr></thead>
        <tbody>{params.map((r, i) => <tr key={r.id}>
          <td><input aria-label={`参数 ${i + 1} 名称`} value={r.name} onChange={e => setParam(i, {name: e.target.value})}/></td>
          <td><input aria-label={`参数 ${i + 1} 数值`} value={r.value} onChange={e => setParam(i, {value: e.target.value})}/></td>
          <td><IconBtn label={`删除参数 ${i + 1}`} onClick={() => {
            editRow(x => { x.params = (x.params ?? []).filter((_, j) => j !== i); });
            notify({text: '已移除参数', actionLabel: '撤销', onAction: () => editRow(x => { x.params ??= []; restoreAt(x.params, r, i); })});
          }}><Trash size={14}/></IconBtn></td>
        </tr>)}</tbody></table>
      <button type="button" className="text-add" onClick={() => editRow(x => { x.params = [...(x.params ?? []), {id: uid(), name: '', value: ''}]; })}><Plus size={14}/>加一行参数</button>
    </details>}
    {images.length > 0 && <fieldset className="print-images" disabled={inBlock && !firstInBlock}>
      <legend>印在报价单上的图片 <span className="disclosure-summary-text">{inBlock && !firstInBlock ? '这一块用第一个产品的图片' : `已选 ${printed.length} / 3`}</span></legend>
      <div className="asset-strip compact">{images.map((id, i) => {
        const on = printed.includes(id), full = !on && printed.length >= 3;
        return <label key={id} className={`print-choice${on ? ' is-on' : ''}`} title={full ? '最多印 3 张，先取消一张' : undefined}>
          <input type="checkbox" checked={on} disabled={full} onChange={() => togglePrint(id)}/><AssetThumb id={id} alt={`图片 ${i + 1}`} size={64}/>
        </label>;
      })}</div>
    </fieldset>}
    <div className="library-row-actions">
      {inBlock ? <Btn quiet onClick={() => editScheme(s => { s.products = splitBlock(s.products, p.block!.id); })}><ArrowsOutLineVertical size={15}/>拆开这一块</Btn>
        : fromLibrary(previous) && <Btn quiet onClick={joinPrevious} title="在“参数表”报价单上和上一个产品放进同一块、共用图片"><ArrowsInLineVertical size={15}/>和上一个合成一块</Btn>}
      {p.picked && (library ? <Btn quiet onClick={() => setWriting(true)}><BookmarkSimple size={15}/>存回产品库</Btn> : <small className="table-note">来自产品库，原产品已不在库里</small>)}
    </div>
    {writing && library && <WriteBack row={p} library={library} onClose={() => setWriting(false)} onSave={(fields, overwrite) => {
      const result = applyWriteBack(p, library, fields as Field[], overwrite as Field[]);
      setData(d => ({...d, productLibrary: (d.productLibrary ?? []).map(x => x.id === result.library.id ? result.library : x)}));
      editRow(x => { x.picked = result.product.picked; });
      setWriting(false); notify('已存回产品库，以后出单会用新的内容');
    }}/>}
  </div>;
}

type Field = Parameters<typeof applyWriteBack>[2][number];
const fieldNames: Record<string, string> = {name: '品名', model: '型号', unit: '单位', price: '单价', images: '图片', params: '规格参数', hsCode: 'HS 编码', label: '规格名'};
const show = (field: string, value: unknown) => field === 'images' ? `${(value as string[]).length} 张` : field === 'params' ? `${(value as ParamRow[]).length} 项` : String(value ?? '') || '（空）';

function WriteBack({row, library, onClose, onSave}: {row: Product; library: LibraryProduct; onClose: () => void; onSave: (fields: string[], overwrite: string[]) => void}) {
  const changes = useMemo(() => { try { return diffForWriteBack(row, library); } catch { return []; } }, [row, library]);
  const [picked, setPicked] = useState<string[]>(() => changes.filter(c => !c.conflict).map(c => c.field));
  const toggle = (f: string) => setPicked(x => x.includes(f) ? x.filter(y => y !== f) : [...x, f]);
  return <Modal title="存回产品库" subtitle={`把这张订单里改过的内容写回“${library.name}”。没勾的保持产品库原样。`} onClose={onClose} wide>
    {!changes.length ? <p className="library-empty">这一行和产品库里的一样，没有要存的改动。</p> :
      <table className="records writeback-table"><thead><tr><th scope="col"><span className="visually-hidden">选择</span></th><th scope="col">内容</th><th scope="col">订单里</th><th scope="col">产品库里</th></tr></thead>
        <tbody>{changes.map(c => <tr key={c.field} className={c.conflict ? 'is-conflict' : ''}>
          <td><input type="checkbox" aria-label={`存回${fieldNames[c.field]}`} checked={picked.includes(c.field)} onChange={() => toggle(c.field)}/></td>
          <th scope="row">{fieldNames[c.field]}{c.conflict && <Badge><Warning size={12}/>产品库也改过</Badge>}</th>
          <td>{show(c.field, c.order)}</td><td>{show(c.field, c.library)}</td>
        </tr>)}</tbody></table>}
    {changes.some(c => c.conflict) && <p className="table-note"><Warning size={14}/> 标了“产品库也改过”的，是你选入这个产品后别人在产品库里改过的。默认不勾，保留产品库里的；确认要用订单里的才勾上。</p>}
    <div className="modal-actions"><Btn onClick={onClose}>取消</Btn><Btn primary disabled={!picked.length} onClick={() => onSave(picked, picked.filter(f => changes.find(c => c.field === f)?.conflict))}>存回 {picked.length} 项</Btn></div>
  </Modal>;
}

import {useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction} from 'react';
import {ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ClipboardText, Copy, MagnifyingGlass, Plus, Trash} from '@phosphor-icons/react';
import {uid, type LibraryProduct, type ParamRow, type Variant} from '../domain';
import {create, disable, duplicate, restore, update} from '../product-library';
import {restoreAt} from '../orders/interactions';
import {useStore} from '../shared/store-context';
import {useConfirmDiscard, useUnsavedChanges} from '../shared/UnsavedChanges';
import {AssetThumb, UploadImages} from '../shared/library-images';
import {Badge, Btn, Empty, IconBtn, Modal, preventImeSubmit} from '../shared/ui';
import {calculatePvPricing, DEFAULT_PV_FX_RATE} from './pv-pricing';
import {usePresentationMode} from '../shared/presentation-mode';

type Draft = Omit<LibraryProduct, 'id' | 'version' | 'updated' | 'disabled'>;
const emptyDraft = (): Draft => ({name: '', model: '', unit: '台', price: '', images: [], params: [], variants: []});
const toDraft = ({id: _i, version: _v, updated: _u, disabled: _d, ...rest}: LibraryProduct): Draft => structuredClone({variants: [], ...rest});
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const move = <T,>(list: T[], from: number, to: number) => { const next = [...list]; const [item] = next.splice(from, 1); next.splice(to, 0, item); return next; };

// "钻孔深度：200m" or "钻孔深度<Tab>200m", one per line, as copied from Excel or a chat.
export function parseParams(text: string): ParamRow[] {
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const match = line.match(/^(.+?)\s*(?:\t|：|:)\s*(.*)$/);
    return {id: uid(), name: (match ? match[1] : line).trim(), value: (match ? match[2] : '').trim()};
  });
}

export function ProductLibraryPage() {
  const {data, setData, notify} = useStore();
  const {clientMode} = usePresentationMode();
  const library = data.productLibrary ?? [];
  const [calcRmb, setCalcRmb] = useState('0.52');
  const [calcMargin, setCalcMargin] = useState('5');
  const [calcFx, setCalcFx] = useState(DEFAULT_PV_FX_RATE);
  const [calcWatts, setCalcWatts] = useState('715');
  const pvCalc = useMemo(
    () => calculatePvPricing({rmbPerW: calcRmb, marginPct: calcMargin, fxRate: calcFx, watts: calcWatts}),
    [calcRmb, calcMargin, calcFx, calcWatts],
  );
  const [query, setQuery] = useState(''), [showDisabled, setShowDisabled] = useState(false);
  const [selected, setSelected] = useState<string | 'new' | null>(library.find(p => !p.disabled)?.id ?? null);
  const [draft, setDraft] = useState<Draft | null>(() => { const first = library.find(p => !p.disabled); return first ? toDraft(first) : null; });
  const current = selected && selected !== 'new' ? library.find(p => p.id === selected) : undefined;
  const dirty = !!draft && (selected === 'new' ? !same(draft, emptyDraft()) : (!current || !same(draft, toDraft(current))));
  useUnsavedChanges(dirty);
  const confirmDiscard = useConfirmDiscard();
  const list = useMemo(() => {
    const words = query.trim().toLowerCase();
    return library.filter(p => (showDisabled || !p.disabled) && (!words || [p.name, p.model, ...p.params.map(r => r.value)].join(' ').toLowerCase().includes(words)));
  }, [library, query, showDisabled]);

  const open = async (id: string) => {
    if (id === selected || (dirty && !(await confirmDiscard()))) return;
    setSelected(id);
    setDraft(id === 'new' ? emptyDraft() : toDraft(library.find(p => p.id === id)!));
  };
  const writeLibrary = (fn: (items: LibraryProduct[]) => LibraryProduct[]) => setData(d => ({...d, productLibrary: fn(d.productLibrary ?? [])}));
  const save = () => {
    if (!draft) return;
    if (!draft.name.trim()) { notify({text: '请先填写品名', kind: 'error'}); return; }
    const clean: Draft = {...draft, params: draft.params.filter(r => r.name.trim() || r.value.trim()), variants: draft.variants?.filter(v => v.label.trim() || v.price.trim())};
    if (!clean.variants?.length) delete clean.variants;
    if (selected === 'new') {
      const made = create(clean);
      writeLibrary(items => [made, ...items]); setSelected(made.id); setDraft(toDraft(made));
    } else if (current) {
      const saved = update(current, clean);
      writeLibrary(items => items.map(p => p.id === saved.id ? saved : p)); setDraft(toDraft(saved));
    } else { notify({text: '这个产品已不在产品库，请新建产品后保存。', kind: 'error'}); return; }
    notify('产品已保存到产品库');
  };
  const replace = (next: LibraryProduct) => writeLibrary(items => items.map(p => p.id === next.id ? next : p));

  return <div className="page library-page">
    <div className="page-heading library-heading">
      <div><h1>产品库</h1><p>常卖的产品存一次：图片、参数、单价。出单时在“产品明细”里直接选，所有公司共用。</p></div>
      <Btn primary onClick={() => open('new')}><Plus size={16}/>新建产品</Btn>
    </div>
    {!clientMode && (
      <section className="pv-calc-strip internal-only" aria-label="光伏底价与红线速算">
        <div className="pv-calc-title">
          <h2>光伏 FOB 底价与 $0.090/W 红线速算</h2>
          <span>含税 ¥/W × (1 + 利润率) ÷ 汇率</span>
        </div>
        <div className="pv-calc-inputs">
          <label><span>含税成本 ¥/W</span><input inputMode="decimal" value={calcRmb} onChange={e => setCalcRmb(e.target.value)} /></label>
          <label><span>利润率 %</span><input inputMode="decimal" value={calcMargin} onChange={e => setCalcMargin(e.target.value)} /></label>
          <label><span>汇率</span><input inputMode="decimal" value={calcFx} onChange={e => setCalcFx(e.target.value)} /></label>
          <label><span>单板瓦数 W</span><input inputMode="numeric" value={calcWatts} onChange={e => setCalcWatts(e.target.value)} /></label>
        </div>
        <div className="pv-calc-result">
          <div>
            <small>FOB 对客价</small>
            <strong className={pvCalc.overRedline ? 'is-danger' : 'is-ok'}>
              {pvCalc.valid ? `$${pvCalc.usdPerW}/W` : '—'}
            </strong>
          </div>
          <div>
            <small>单块美金价</small>
            <strong>{pvCalc.valid ? `$${pvCalc.usdPerPanel}` : '—'}</strong>
          </div>
          <div>
            <small>守住 $0.090 最高利润</small>
            <strong>{pvCalc.maxSafeMarginPct}</strong>
          </div>
          {pvCalc.panelValid && (
            <Btn quiet onClick={async () => {
              const txt = `USD ${pvCalc.usdPerPanel}`;
              try {
                await navigator.clipboard.writeText(txt);
                notify(`已复制美元参考价 ${txt}（填入订单前请核对订单币种为 USD）`);
              } catch {
                notify({text: `美元参考价为 ${txt}，请手动记录（浏览器未允许自动复制）`, kind: 'info'});
              }
            }}>
              复制 USD 参考价
            </Btn>
          )}
        </div>
      </section>
    )}
    <div className="library-layout">
      <aside className="library-list" aria-label="产品列表">
        <label className="library-search"><MagnifyingGlass size={16} aria-hidden/><input type="search" placeholder="搜品名、型号、参数" value={query} onChange={e => setQuery(e.target.value)} aria-label="搜索产品"/></label>
        <label className="check-field library-toggle"><input type="checkbox" checked={showDisabled} onChange={e => setShowDisabled(e.target.checked)}/>显示已停用</label>
        {!list.length ? <div className="library-empty"><p>{library.length ? '没有符合条件的产品' : '还没有产品'}</p>{library.length > 0 && query.trim()
          ? <Btn onClick={() => setQuery('')}>清除搜索</Btn>
          : <Btn primary onClick={() => void open('new')}>新建产品</Btn>}</div> :
          <ul>{list.map(p => <li key={p.id}><button type="button" aria-current={selected === p.id ? 'true' : undefined} className={p.disabled ? 'is-disabled' : ''} onClick={() => open(p.id)}>
            <AssetThumb id={p.images[0]} alt="" size={40}/>
            <span className="library-item-text"><strong>{p.name || '未命名产品'}</strong><small>{[p.model, p.params.length ? `${p.params.length} 项参数` : '', p.variants?.length ? `${p.variants.length} 个规格` : ''].filter(Boolean).join(' · ') || '—'}</small></span>
            {p.disabled && <Badge>已停用</Badge>}
          </button></li>)}</ul>}
      </aside>
      <section className="library-editor">
        {!draft ? <Empty title="选一个产品，或新建一个"/> : <ProductEditor key={selected ?? ''} draft={draft} setDraft={setDraft} isNew={selected === 'new'} product={current} dirty={dirty}
          onSave={save} onRevert={() => setDraft(current ? toDraft(current) : emptyDraft())}
          onDuplicate={current ? async () => { if (dirty && !(await confirmDiscard())) return; const copy = duplicate(current, `${current.name}（副本）`); writeLibrary(items => [copy, ...items]); setSelected(copy.id); setDraft(toDraft(copy)); notify('已复制一份，可以接着改'); } : undefined}
          onToggle={current ? () => { replace(current.disabled ? restore(current) : disable(current)); notify(current.disabled ? '已恢复，可以在出单时选择' : '已停用：出单时不再出现，已有订单不受影响'); } : undefined}/>}
      </section>
    </div>
  </div>;
}

function ProductEditor({draft, setDraft, isNew, product, dirty, onSave, onRevert, onDuplicate, onToggle}: {
  draft: Draft; setDraft: Dispatch<SetStateAction<Draft | null>>; isNew: boolean; product?: LibraryProduct; dirty: boolean;
  onSave: () => void; onRevert: () => void; onDuplicate?: () => void; onToggle?: () => void;
}) {
  const {notify} = useStore();
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const set = (patch: Partial<Draft>) => setDraft(prev => prev ? {...prev, ...patch} : prev);
  const [pasting, setPasting] = useState(false), [pasted, setPasted] = useState('');
  const setParam = (i: number, patch: Partial<ParamRow>) => set({params: draft.params.map((r, j) => j === i ? {...r, ...patch} : r)});
  const variants = draft.variants ?? [];
  const setVariant = (i: number, fn: (v: Variant) => Variant) => set({variants: variants.map((v, j) => j === i ? fn(v) : v)});
  return <form className="library-form" onKeyDown={preventImeSubmit} onSubmit={e => { e.preventDefault(); onSave(); }}>
    <header className="library-form-head">
      <div><h2>{isNew ? '新建产品' : draft.name || '未命名产品'}</h2>{product && <small>{product.disabled ? '已停用 · ' : ''}最后保存 {new Date(product.updated).toLocaleString('zh-CN', {hour12: false})}</small>}</div>
      <div className="row-actions">
        {onDuplicate && <Btn quiet onClick={onDuplicate}><Copy size={15}/>复制一份</Btn>}
        {onToggle && <Btn quiet onClick={onToggle}>{product?.disabled ? '恢复使用' : '停用'}</Btn>}
        {dirty && !isNew && <Btn onClick={onRevert}>撤销修改</Btn>}
        <Btn primary type="submit" disabled={!dirty}>保存</Btn>
      </div>
    </header>

    <div className="library-basics">
      <label className="form-field wide"><span>品名 <b className="required">*</b></span><input value={draft.name} onChange={e => set({name: e.target.value})} placeholder="如：水井钻机"/></label>
      <label className="form-field"><span>型号</span><input value={draft.model} onChange={e => set({model: e.target.value})}/></label>
      <label className="form-field"><span>单位</span><input value={draft.unit} onChange={e => set({unit: e.target.value})}/></label>
      <label className="form-field"><span>默认单价</span><input inputMode="decimal" value={draft.price} onChange={e => set({price: e.target.value})} disabled={variants.length > 0} placeholder={variants.length ? '按规格分别定价' : ''}/></label>
      <label className="form-field"><span>HS 编码</span><input value={draft.hsCode ?? ''} onChange={e => set({hsCode: e.target.value || undefined})}/></label>
    </div>

    <section className="library-block" aria-labelledby="lib-images">
      <div className="library-block-head"><h3 id="lib-images">图片</h3><p>可以存很多张；出单时每个产品最多挑 3 张印在报价单上，默认印第一张。</p></div>
      <div className="asset-strip">
        {draft.images.map((id, i) => <figure key={id} className="asset-tile">
          <AssetThumb id={id} alt={`图片 ${i + 1}`} size={112}/>
          <span className="asset-index">{i === 0 ? '默认' : i + 1}</span>
          <figcaption>
            <span className="row-actions">
              <IconBtn label={`图片 ${i + 1} 往前`} onClick={() => set({images: move(draft.images, i, i - 1)})} disabled={i === 0}><ArrowLeft size={14}/></IconBtn>
              <IconBtn label={`图片 ${i + 1} 往后`} onClick={() => set({images: move(draft.images, i, i + 1)})} disabled={i === draft.images.length - 1}><ArrowRight size={14}/></IconBtn>
              <IconBtn label={`删除图片 ${i + 1}`} onClick={() => set({images: draft.images.filter(x => x !== id)})}><Trash size={14}/></IconBtn>
            </span>
          </figcaption>
        </figure>)}
        <UploadImages onAdd={ids => set({images: [...draft.images, ...ids.filter(id => !draft.images.includes(id))]})}/>
      </div>
    </section>

    <section className="library-block" aria-labelledby="lib-params">
      <div className="library-block-head"><h3 id="lib-params">规格参数</h3><p>每行一项，按这个顺序印在“参数表”报价单上。外文翻一次就记住。</p>
        <Btn quiet onClick={() => setPasting(true)}><ClipboardText size={15}/>粘贴多行</Btn></div>
      <div className="workbench-table-scroll"><table className="entry-table param-table">
        <thead><tr><th scope="col" className="param-index">#</th><th scope="col">参数名</th><th scope="col">数值</th><th scope="col"><span className="visually-hidden">操作</span></th></tr></thead>
        <tbody>{draft.params.map((r, i) => <tr key={r.id}>
          <td className="param-index">{i + 1}</td>
          <td><input aria-label={`第 ${i + 1} 项参数名`} value={r.name} onChange={e => setParam(i, {name: e.target.value})}/></td>
          <td><input aria-label={`第 ${i + 1} 项数值`} value={r.value} onChange={e => setParam(i, {value: e.target.value})}/></td>
          <td><span className="row-actions">
            <IconBtn label={`第 ${i + 1} 项上移`} onClick={() => set({params: move(draft.params, i, i - 1)})} disabled={i === 0}><ArrowUp size={14}/></IconBtn>
            <IconBtn label={`第 ${i + 1} 项下移`} onClick={() => set({params: move(draft.params, i, i + 1)})} disabled={i === draft.params.length - 1}><ArrowDown size={14}/></IconBtn>
            <IconBtn label={`删除第 ${i + 1} 项`} onClick={() => {
              set({params: draft.params.filter((_, j) => j !== i)});
              notify({text: '已移除参数', actionLabel: '撤销', onAction: () => {
                if (!mounted.current) return;
                setDraft(prev => { if (!prev) return prev; const params = [...prev.params]; restoreAt(params, r, i); return {...prev, params}; });
              }});
            }}><Trash size={14}/></IconBtn>
          </span></td>
        </tr>)}</tbody>
      </table></div>
      <button type="button" className="text-add" onClick={() => set({params: [...draft.params, {id: uid(), name: '', value: ''}]})}><Plus size={14}/>加一行参数</button>
    </section>

    <section className="library-block" aria-labelledby="lib-variants">
      <div className="library-block-head"><h3 id="lib-variants">规格（可选）</h3><p>同一产品有几种尺寸、各自定价时用，比如 6″ 和 7″。出单时每个规格各占一行，在报价单上并排。</p></div>
      {variants.length > 0 && <div className="workbench-table-scroll"><table className="entry-table variant-table">
        <thead><tr><th scope="col">参数</th>{variants.map((v, i) => <th key={v.id} scope="col">
          <span className="variant-head"><input aria-label={`规格 ${i + 1} 名称`} placeholder={`规格 ${i + 1}`} value={v.label} onChange={e => setVariant(i, x => ({...x, label: e.target.value}))}/>
            <IconBtn label={`删除规格 ${i + 1}`} onClick={() => {
              set({variants: variants.filter((_, j) => j !== i)});
              notify({text: '已移除规格', actionLabel: '撤销', onAction: () => {
                if (!mounted.current) return;
                setDraft(prev => { if (!prev) return prev; const next = [...(prev.variants ?? [])]; restoreAt(next, v, i); return {...prev, variants: next}; });
              }});
            }}><Trash size={14}/></IconBtn></span></th>)}</tr></thead>
        <tbody>
          <tr className="variant-price"><th scope="row">单价</th>{variants.map((v, i) => <td key={v.id}><input inputMode="decimal" aria-label={`规格 ${i + 1} 单价`} value={v.price} onChange={e => setVariant(i, x => ({...x, price: e.target.value}))}/></td>)}</tr>
          {draft.params.filter(r => r.name.trim()).map(r => <tr key={r.id}><th scope="row">{r.name}</th>{variants.map((v, i) => {
            const own = v.params?.find(x => x.id === r.id);
            return <td key={v.id}><input aria-label={`规格 ${i + 1} 的${r.name}`} placeholder={r.value || '同上'} value={own?.value ?? ''} onChange={e => setVariant(i, x => {
              const rest = (x.params ?? []).filter(p => p.id !== r.id);
              return {...x, params: e.target.value ? [...rest, {id: r.id, name: r.name, value: e.target.value}] : rest};
            })}/></td>;
          })}</tr>)}
        </tbody>
      </table><p className="table-note">格子空着就用上面“规格参数”里的数值。</p></div>}
      <button type="button" className="text-add" onClick={() => set({variants: [...variants, {id: uid(), label: '', price: ''}]})}><Plus size={14}/>加一个规格</button>
    </section>

    {pasting && <Modal title="粘贴多行参数" subtitle="每行一项，参数名和数值用冒号或 Tab 隔开。会加在现有参数后面。" onClose={() => setPasting(false)}>
      <textarea className="paste-area" rows={10} value={pasted} onChange={e => setPasted(e.target.value)} placeholder={'钻孔深度：200m\n电机功率：Diesel, 60KW'} aria-label="要粘贴的参数"/>
      <p className="table-note">{parseParams(pasted).length ? `识别到 ${parseParams(pasted).length} 项` : '还没有内容'}</p>
      <div className="modal-actions"><Btn onClick={() => setPasting(false)}>取消</Btn><Btn primary disabled={!parseParams(pasted).length} onClick={() => { set({params: [...draft.params, ...parseParams(pasted)]}); setPasted(''); setPasting(false); }}>加进参数表</Btn></div>
    </Modal>}
  </form>;
}

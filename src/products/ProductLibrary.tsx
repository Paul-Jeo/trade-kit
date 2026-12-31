import {useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction} from 'react';
import {ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ClipboardText, Trash} from '@phosphor-icons/react';
import {LinearBookIcon, LinearCopyIcon, LinearPlusIcon, LinearSearchIcon} from '../shared/LinearIcons';
import {uid, type LibraryProduct, type ParamRow, type Variant} from '../domain';
import {create, disable, duplicate, restore, update} from '../product-library';
import {restoreAt} from '../orders/interactions';
import {useStore} from '../shared/store-context';
import {useConfirmDiscard, useUnsavedChanges} from '../shared/UnsavedChanges';
import {AssetThumb, UploadImages} from '../shared/library-images';
import {Badge, Btn, Empty, HelpTip, IconBtn, Modal, preventImeSubmit} from '../shared/ui';
import {PriceEstimator} from './PriceEstimator';
import {useRegisterBotContext} from '../shared/shell-chrome';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';

type Draft = Omit<LibraryProduct, 'id' | 'version' | 'updated' | 'disabled'>;
const emptyDraft = (): Draft => ({name: '', model: '', unit: '件', price: '', images: [], params: [], variants: []});
const toDraft = ({id: _i, version: _v, updated: _u, disabled: _d, ...rest}: LibraryProduct): Draft => structuredClone({variants: [], ...rest});
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const move = <T,>(list: T[], from: number, to: number) => { const next = [...list]; const [item] = next.splice(from, 1); next.splice(to, 0, item); return next; };

// "净重：2 kg" or "净重<Tab>2 kg", one per line, as copied from Excel or a chat.
export function parseParams(text: string): ParamRow[] {
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const match = line.match(/^(.+?)\s*(?:\t|：|:)\s*(.*)$/);
    return {id: uid(), name: (match ? match[1] : line).trim(), value: (match ? match[2] : '').trim()};
  });
}

export function ProductLibraryPage() {
  const {data, setData, notify} = useStore();
  const library = data.productLibrary ?? [];
  const [query, setQuery] = useState(''), [showDisabled, setShowDisabled] = useState(false);
  const first = library.find(product => !product.disabled);
  const [selected, setSelected] = useState<string | null>(first?.id ?? (library.length ? null : 'new'));
  const [draft, setDraft] = useState<Draft | null>(() => first ? toDraft(first) : library.length ? null : emptyDraft());
  const current = selected && selected !== 'new' ? library.find(p => p.id === selected) : undefined;
  useRegisterBotContext(
    current
      ? {
          scopeKey: `product:${current.id}`,
          label: `当前产品 · ${current.name || '未命名产品'}`,
          kindLabel: '产品',
          summary: [current.model, current.price ? `参考价 ${current.price}` : ''].filter(Boolean).join(' · ') || undefined,
        }
      : null,
  );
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
      <div className="library-heading-title"><LinearBookIcon size={16}/><h1>产品库</h1></div>
      <div className="row-actions">
        <PriceEstimator/>
        {selected !== 'new' && <Btn primary onClick={() => open('new')}><LinearPlusIcon size={14}/>新建产品</Btn>}
        <ShellRightPanelToggle placement="header"/>
      </div>
    </div>
    <div className="library-layout">
      {library.length > 0 && <aside className="library-list" aria-label="产品列表">
        <label className="library-search"><LinearSearchIcon size={14}/><input type="search" placeholder="品名、型号、参数" value={query} onChange={e => setQuery(e.target.value)} aria-label="搜索产品"/></label>
        <label className="check-field library-toggle"><input type="checkbox" checked={showDisabled} onChange={e => setShowDisabled(e.target.checked)}/>显示已停用</label>
        {!list.length ? <div className="library-empty"><p>{query.trim() ? '没有匹配的产品' : '暂无启用的产品'}</p>{query.trim()
          ? <Btn onClick={() => setQuery('')}>清除搜索</Btn>
          : <Btn onClick={() => setShowDisabled(true)}>查看已停用产品</Btn>}</div> :
          <ul>{list.map(p => <li key={p.id}><button type="button" aria-current={selected === p.id ? 'true' : undefined} className={p.disabled ? 'is-disabled' : ''} onClick={() => open(p.id)}>
            <AssetThumb id={p.images[0]} alt="" size={40}/>
            <span className="library-item-text"><strong>{p.name || '未命名产品'}</strong><small>{[p.model, p.params.length ? `${p.params.length} 项参数` : '', p.variants?.length ? `${p.variants.length} 个规格` : ''].filter(Boolean).join(' · ') || '—'}</small></span>
            {p.disabled && <Badge>已停用</Badge>}
          </button></li>)}</ul>}
      </aside>}
      <section className="library-editor">
        {!draft ? <Empty title="请选择或新建产品"/> : <ProductEditor key={selected ?? ''} draft={draft} setDraft={setDraft} isNew={selected === 'new'} product={current} dirty={dirty}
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
  const {data, notify} = useStore();
  const activeCompanies = useMemo(() => (data.companies ?? []).filter(c => !c.disabled), [data.companies]);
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
        {onDuplicate && <Btn quiet onClick={onDuplicate}><LinearCopyIcon size={14}/>复制一份</Btn>}
        {onToggle && <Btn quiet onClick={onToggle}>{product?.disabled ? '恢复使用' : '停用'}</Btn>}
        {dirty && !isNew && <Btn onClick={onRevert}>撤销修改</Btn>}
        <Btn primary type="submit" disabled={!dirty}>保存</Btn>
      </div>
    </header>

    <div className="library-basics">
      <label className="form-field wide"><span>品名 <b className="required">*</b></span><input value={draft.name} onChange={e => set({name: e.target.value})} placeholder="输入产品名称"/></label>
      <label className="form-field"><span>型号</span><input value={draft.model} onChange={e => set({model: e.target.value})}/></label>
      <label className="form-field"><span>单位</span><input placeholder="件、箱、kg 等" value={draft.unit} onChange={e => set({unit: e.target.value})}/></label>
      <div className="form-field"><span><label htmlFor="library-price">默认单价</label><HelpTip text="选入订单时沿用此数值，不自动换汇。请核对订单币种。"/></span><input id="library-price" inputMode="decimal" value={draft.price} onChange={e => set({price: e.target.value})} disabled={variants.length > 0} placeholder={variants.length ? '按规格分别定价' : ''}/></div>
      <label className="form-field"><span>HS 编码</span><input value={draft.hsCode ?? ''} onChange={e => set({hsCode: e.target.value || undefined})}/></label>
      {activeCompanies.length >= 2 && (
        <label className="form-field">
          <span>归属工厂</span>
          <select
            aria-label="归属工厂"
            value={draft.companyId ?? ''}
            onChange={e => set({companyId: e.target.value || undefined})}
          >
            <option value="">未指定（多公司不同步）</option>
            {activeCompanies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      )}
    </div>

    <section className="library-block" aria-labelledby="lib-images">
      <div className="library-block-head"><h3 id="lib-images">图片</h3></div>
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
      <div className="library-block-head"><h3 id="lib-params">规格参数</h3>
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
      <button type="button" className="text-add" onClick={() => set({params: [...draft.params, {id: uid(), name: '', value: ''}]})}><LinearPlusIcon size={13}/>加一行参数</button>
    </section>

    <section className="library-block" aria-labelledby="lib-variants">
      <div className="library-block-head"><h3 id="lib-variants">规格（可选）</h3></div>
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
      </table></div>}
      <button type="button" className="text-add" onClick={() => set({variants: [...variants, {id: uid(), label: '', price: ''}]})}><LinearPlusIcon size={13}/>加一个规格</button>
    </section>

    {pasting && <Modal title="粘贴多行参数" subtitle="每行一项，参数名和数值用冒号或 Tab 隔开。会加在现有参数后面。" onClose={() => setPasting(false)}>
      <textarea className="paste-area" rows={10} value={pasted} onChange={e => setPasted(e.target.value)} placeholder={'材质：不锈钢\n净重：2 kg'} aria-label="要粘贴的参数"/>
      <p className="table-note">{parseParams(pasted).length ? `识别到 ${parseParams(pasted).length} 项` : '还没有内容'}</p>
      <div className="modal-actions"><Btn onClick={() => setPasting(false)}>取消</Btn><Btn primary disabled={!parseParams(pasted).length} onClick={() => { set({params: [...draft.params, ...parseParams(pasted)]}); setPasted(''); setPasting(false); }}>加进参数表</Btn></div>
    </Modal>}
  </form>;
}

import {useMemo, useState} from 'react';
import {ClockCounterClockwise} from '@phosphor-icons/react';
import {LinearPlusIcon, LinearSearchIcon, LinearTranslateIcon} from '../shared/LinearIcons';
import type {Language} from '../domain';
import {edit, historyPage, restore, upsert, type GlossaryEntry} from '../glossary';
import {languageNames} from '../companies';
import {useStore} from '../shared/store-context';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {phase3} from '../features';
import {readableError} from '../shared/ui-errors';
import {Btn, Empty, HelpTip, Modal, coarsePointer, isImeComposing, preventImeSubmit} from '../shared/ui';

const languages = ['en', 'es', 'de', 'fr', 'vi'] as const satisfies readonly Language[];
const originNames: Record<GlossaryEntry['origin'], string> = {openai: '自动翻译', gemini: '自动翻译', deepseek: '自动翻译', manual: '人工修改'};
const time = (at: string) => new Date(at).toLocaleString('zh-CN', {hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'});
const PAGE = 50;

export function GlossaryPage() {
  const {data, setData, notify} = useStore();
  const entries = (data.glossary ?? []).filter(e => phase3.enabled || e.scope !== 'customer');
  const customers = new Map((data.customers ?? []).map(c => [c.id, c.name || '未命名客户']));
  const products = new Map((data.productLibrary ?? []).map(p => [p.id, p.name || '未命名产品']));
  const [language, setLanguage] = useState<string>('all'), [scope, setScope] = useState<string>('all'), [query, setQuery] = useState('');
  const [page, setPage] = useState(1), [editing, setEditing] = useState<{id: string; text: string} | null>(null);
  const [history, setHistory] = useState<string | null>(null), [adding, setAdding] = useState(false);
  const filtered = useMemo(() => {
    const words = query.trim().toLowerCase();
    return entries.filter(e => (language === 'all' || e.language === language)
      && (scope === 'all' || (scope === 'term' ? e.scope === 'term' : scope === 'customer' ? e.scope === 'customer' : e.productId === scope))
      && (!words || `${e.source} ${e.text}`.toLowerCase().includes(words)))
      .sort((a, b) => b.updated.localeCompare(a.updated));
  }, [entries, language, scope, query]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE)), shown = filtered.slice((Math.min(page, pages) - 1) * PAGE, Math.min(page, pages) * PAGE);
  const saveEdit = () => {
    if (!editing) return;
    const text = editing.text.trim();
    if (!text) { notify({text: '译文不能为空', kind: 'error'}); return; }
    // Validate on the current data first: a customer address must keep its numbers.
    try { edit(data, editing.id, text); } catch (e) { notify({text: readableError(e instanceof Error ? e.message : '', '没能保存这个译法'), kind: 'error'}); return; }
    setData(d => edit(d, editing.id, text)); setEditing(null); notify('已改好：以后出单都用这个译法，已下载的 PDF 不变');
  };
  const usedProducts = [...new Set(entries.flatMap(e => e.productId ? [e.productId] : []))];

  return <div className="page glossary-page">
    <div className="page-heading library-heading">
      <div className="library-heading-title"><LinearTranslateIcon size={16}/><h1>术语和译法<HelpTip text="修改后用于后续新出单，已下载 PDF 不变；每次修改均留有历史记录可恢复。"/></h1></div>
      <div className="row-actions">
        <Btn primary onClick={() => setAdding(true)}><LinearPlusIcon size={14}/>新增术语</Btn>
        <ShellRightPanelToggle placement="header"/>
      </div>
    </div>
    <section className="glossary-panel">
      <div className="glossary-filters">
        <div className="glossary-filters-left">
          <label className="form-field inline"><span>语言</span><select value={language} onChange={e => { setLanguage(e.target.value); setPage(1); }}><option value="all">全部语言</option>{languages.map(l => <option key={l} value={l}>{languageNames[l]}</option>)}</select></label>
          <label className="form-field inline"><span>范围</span><select value={scope} onChange={e => { setScope(e.target.value); setPage(1); }}><option value="all">全部</option><option value="term">通用术语</option>{phase3.enabled && entries.some(e => e.scope === 'customer') && <option value="customer">客户地址</option>}{usedProducts.map(id => <option key={id} value={id}>产品：{products.get(id) ?? '已不在产品库'}</option>)}</select></label>
        </div>
        <div className="glossary-filters-right">
          <label className="library-search"><LinearSearchIcon size={14}/><input type="search" placeholder="中文或外文" value={query} onChange={e => { setQuery(e.target.value); setPage(1); }} aria-label="搜索术语"/></label>
          <span className="glossary-count">{filtered.length} 条</span>
        </div>
      </div>
      {!entries.length ? <Empty title="还没有记住的译法"><Btn primary onClick={() => setAdding(true)}>新增术语</Btn></Empty>
        : !filtered.length ? <Empty title="没有符合条件的译法"><Btn onClick={() => { setQuery(''); setLanguage('all'); setScope('all'); setPage(1); }}>重置筛选</Btn></Empty>
        : <div className="workbench-table-scroll glossary-table-wrap"><table className="records glossary-table">
          <thead><tr><th scope="col">中文</th><th scope="col">语言</th><th scope="col">译法</th><th scope="col">范围</th><th scope="col">来源</th><th scope="col">更新</th><th scope="col"><span className="visually-hidden">操作</span></th></tr></thead>
          <tbody>{shown.map(e => <tr key={e.id}>
            <td className="glossary-source">{e.source}</td>
            <td>{languageNames[e.language]}</td>
            <td className="glossary-text">{editing?.id === e.id
              ? <form className="glossary-edit" onKeyDown={preventImeSubmit} onSubmit={ev => { ev.preventDefault(); saveEdit(); }}>
                  <textarea aria-label={`“${e.source}”的${languageNames[e.language]}译法`} value={editing.text} rows={2} autoFocus={!coarsePointer()} onChange={ev => setEditing({id: e.id, text: ev.target.value})} onKeyDown={ev => { if (ev.key === 'Escape' && !isImeComposing(ev)) setEditing(null); }}/>
                  <span className="row-actions"><Btn onClick={() => setEditing(null)}>取消</Btn><Btn primary type="submit">保存</Btn></span>
                </form>
              : <button type="button" className="glossary-text-button" onClick={() => setEditing({id: e.id, text: e.text})} title="修改译法">{e.text}</button>}</td>
            <td>{e.scope === 'term' ? '通用' : e.scope === 'customer' ? `客户：${customers.get(e.customerId!) ?? '已不在客户资料'}` : products.get(e.productId!) ?? '已不在产品库'}</td>
            <td><span className="glossary-origin-dot"><span className={`glossary-dot${e.origin === 'manual' ? ' green' : ''}`} aria-hidden="true"/>{originNames[e.origin]}</span></td>
            <td className="glossary-time">{time(e.updated)}</td>
            <td>{e.history.length ? <Btn quiet onClick={() => setHistory(e.id)}><ClockCounterClockwise size={15} aria-hidden="true"/>记录 {e.history.length}</Btn> : '—'}</td>
          </tr>)}</tbody>
        </table></div>}
    </section>
    {pages > 1 && <nav className="pager" aria-label="翻页"><Btn disabled={page <= 1} onClick={() => setPage(p => p - 1)}>上一页</Btn><span>第 {Math.min(page, pages)} / {pages} 页</span><Btn disabled={page >= pages} onClick={() => setPage(p => p + 1)}>下一页</Btn></nav>}
    {history && <HistoryModal entry={entries.find(e => e.id === history)!} onClose={() => setHistory(null)} onRestore={index => { try { restore(data, history, index); } catch (e) { notify({text: readableError(e instanceof Error ? e.message : '', '没能恢复'), kind: 'error'}); return; } setData(d => restore(d, history, index)); notify('已恢复这个译法'); setHistory(null); }}/>}
    {adding && <AddTerm onClose={() => setAdding(false)} onAdd={(source, lang, text) => {
      if (entries.some(e => e.scope === 'term' && e.language === lang && e.source === source)) { notify({text: '这个术语已经有了，请在列表里修改', kind: 'error'}); return; }
      setData(d => upsert(d, {source, language: lang, text, scope: 'term', origin: 'manual'})); setAdding(false); notify('术语已加上');
    }}/>}
  </div>;
}

function HistoryModal({entry, onClose, onRestore}: {entry: GlossaryEntry; onClose: () => void; onRestore: (index: number) => void}) {
  const [page, setPage] = useState(1);
  const {items, total} = historyPage(entry, page, 10);
  const pages = Math.max(1, Math.ceil(total / 10));
  return <Modal title={`“${entry.source}”的修改记录`} subtitle={`${languageNames[entry.language]} · 现在用：${entry.text}`} onClose={onClose} wide>
    <ol className="history-timeline">{items.map(h => <li key={h.index}>
      <div><p>{h.text}</p><small>{originNames[h.origin]} · {time(h.at)}</small></div>
      {h.text !== entry.text && <Btn onClick={() => onRestore(h.index)}>恢复成这个</Btn>}
    </li>)}</ol>
    {pages > 1 && <nav className="pager" aria-label="记录翻页"><Btn disabled={page <= 1} onClick={() => setPage(p => p - 1)}>较新</Btn><span>第 {page} / {pages} 页</span><Btn disabled={page >= pages} onClick={() => setPage(p => p + 1)}>较早</Btn></nav>}
  </Modal>;
}

function AddTerm({onClose, onAdd}: {onClose: () => void; onAdd: (source: string, language: Language, text: string) => void}) {
  const [source, setSource] = useState(''), [language, setLanguage] = useState<Language>('en'), [text, setText] = useState('');
  return <Modal title="新增术语" subtitle="通用术语对所有产品生效；某个产品自己的译法会优先使用。" onClose={onClose}>
    <form className="add-term" onKeyDown={preventImeSubmit} onSubmit={e => { e.preventDefault(); if (source.trim() && text.trim()) onAdd(source.trim(), language, text.trim()); }}>
      <label className="form-field"><span>中文</span><input value={source} onChange={e => setSource(e.target.value)} placeholder="输入原文术语"/></label>
      <label className="form-field"><span>语言</span><select value={language} onChange={e => setLanguage(e.target.value as Language)}>{languages.map(l => <option key={l} value={l}>{languageNames[l]}</option>)}</select></label>
      <label className="form-field"><span>译法</span><input value={text} onChange={e => setText(e.target.value)} placeholder={`输入${languageNames[language]}译文`}/></label>
      <div className="modal-actions"><Btn onClick={onClose}>取消</Btn><Btn primary type="submit" disabled={!source.trim() || !text.trim()}>加上</Btn></div>
    </form>
  </Modal>;
}

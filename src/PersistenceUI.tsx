import {readableError} from './ui-errors';
import {useEffect, useRef, useState} from 'react';
import {BACKUP_KEY, LEGACY_KEY, Persistence, mergeDrafts, parseData, parseImportBackup, phaseLabel} from './persistence';
import {seed,initialWorkspace} from './domain';
import type {Data} from './domain';
export function downloadBackup(value: unknown, name = '报价草稿备份.json') {
  const url = URL.createObjectURL(new Blob([typeof value === 'string' ? value : JSON.stringify(value, null, 2)], {type: 'application/json'}));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function usePersistence() {
  const [, render] = useState(0);
  const [store] = useState(() => new Persistence(sessionStorage, () => render(x => x + 1), fetch, localStorage));
  useEffect(() => { void store.load(); }, [store]);
  useEffect(() => {
    if (store.phase !== 'pending') return;
    const timer = setTimeout(() => { void store.flush(); }, 350); return () => clearTimeout(timer);
  }, [store, store.phase, store.state.data]);
  useEffect(() => {
    const leave = (e: BeforeUnloadEvent) => { if (store.dirty || store.recoveryInMemory) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', leave); return () => window.removeEventListener('beforeunload', leave);
  }, [store]);
  return {store, data: store.state.data, saveState: phaseLabel[store.phase], setData: (fn: (data: Data) => Data) => { if (store.state.data) store.edit(fn(store.state.data)); }, flush: () => store.flush()};
}
export function PersistenceUI({store, canImport=true}: {store: Persistence; canImport?: boolean}) {
  const [importOpen, setImportOpen] = useState(false); const [message, setMessage] = useState('');
  const fileInput=useRef<HTMLInputElement>(null);const fileToken=useRef(0);const [importSource,setImportSource]=useState('本浏览器草稿');const [fileName,setFileName]=useState('');const [reading,setReading]=useState(false);
  const [candidate, setCandidate] = useState<Data | null>(null);
  const [legacy] = useState(() => { try { return localStorage.getItem(LEGACY_KEY); } catch { return null; } });
  function readLegacy() {
    try { if (!legacy) return; setImportSource('本浏览器草稿');setFileName('');setCandidate(parseData(legacy)); setImportOpen(true); setMessage(''); }
    catch(e) { setMessage(e instanceof Error ? e.message : '无法读取浏览器草稿'); }
  }
  async function readBackup(file?:File) {
    if(!file || !canImport)return;const token=++fileToken.current;setReading(true);setMessage('');
    try {if(file.size>80*1024*1024)throw new Error('备份文件不能超过 80 MB');const raw=await file.text();if(token!==fileToken.current)return;const data=parseImportBackup(raw);setCandidate(data);setImportSource('备份文件');setFileName(file.name);setImportOpen(true);}
    catch(e){if(token===fileToken.current)setMessage(e instanceof Error?e.message:'无法读取备份文件。原文件没有改写。');}
    finally{if(token===fileToken.current)setReading(false);}
  }
  async function applyImport() {
    if (!candidate || !canImport || ['loading','load-failed','conflict'].includes(store.phase)) return;
    store.edit(store.state.data ? mergeDrafts(store.state.data, candidate) : candidate);
    setImportOpen(false); setCandidate(null);
    if (await store.flush()) setMessage('草稿已导入并保存。重复导入相同内容不会新增报价。');
  }
  const blocked = ['loading', 'load-failed', 'conflict'].includes(store.phase);
  return <>
    {canImport&&<input className="sr-only" ref={fileInput} type="file" accept="application/json,.json" aria-label="选择报价备份文件" onChange={e=>{void readBackup(e.target.files?.[0]);e.target.value='';}}/>}
    {reading&&<div className="draft-import-bar" role="status">正在读取所选备份…</div>}
    {store.phase === 'loading' && <div className="persistence-panel" role="status"><h2>正在读取报价</h2><p>读取完成后，即可继续填写。</p></div>}
    {store.phase === 'load-failed' && <div className="persistence-panel" role="alert"><h2>暂时无法读取报价</h2><p>{readableError(store.error)}</p><p>本浏览器的原草稿和待保存副本仍保留。</p><button className="btn primary" onClick={() => void store.load()}>重新读取</button><button className="btn" onClick={() => { const raw = sessionStorage.getItem(BACKUP_KEY) || localStorage.getItem(BACKUP_KEY) || legacy; if (raw) downloadBackup(raw); }}>下载本地备份</button></div>}
    {store.phase === 'empty' && !canImport && <div className="persistence-panel"><h2>工作台等待管理员初始化</h2><p>请联系管理员导入资料或准备已发布模板。</p></div>}{store.phase === 'empty' && canImport && <div className="persistence-panel"><h2>开始使用报价工作台</h2><p>选择默认模板即可填写自己的第一份报价。也可以找回已有草稿。</p><div className="row-actions"><button className="btn primary" onClick={()=>{store.edit(initialWorkspace());void store.flush();}}>使用默认模板开始</button>{legacy&&<button className="btn" onClick={readLegacy}>导入本浏览器草稿</button>}</div><details className="backup-tools"><summary>其他开始方式</summary><div className="row-actions"><button className="btn" onClick={()=>fileInput.current?.click()}>导入备份文件</button><button className="btn quiet" onClick={()=>{store.edit(seed());void store.flush();}}>使用示例开始</button></div></details></div>}
    {store.phase === 'conflict' && <div className="persistence-panel conflict" role="alert"><h2>有更新，保存已暂停</h2><p>{readableError(store.error)}</p><p>“保留为独立副本”会保留两边不同的报价和模板。公司默认资料使用已保存的内容；本单公司资料随副本保留。</p><div className="row-actions"><button className="btn" onClick={() => downloadBackup(store.state)}>下载全部报价备份</button><button className="btn primary" onClick={() => void store.resolveConflict(true)}>保留为独立副本并继续</button><button className="btn" onClick={() => void store.resolveConflict(false)}>使用已保存内容</button></div><small>恢复时会保留本页副本；若浏览器容量不足，请下载恢复备份后再关闭页面。</small></div>}
    {(store.phase === 'failed' || store.backupError) && <div className="persistence-panel conflict" role="alert"><strong>{store.phase === 'failed' ? '保存失败，本页内容尚未保存' : '无法保留浏览器副本'}</strong>{store.phase === 'failed' && store.error && <p>{readableError(store.error)}</p>}<p>{store.backupError || '待保存副本已保留在本浏览器。关闭或刷新前，可下载备份。'}</p><div className="row-actions"><button className="btn primary" onClick={() => void store.flush()}>重试保存</button><button className="btn" onClick={() => downloadBackup(store.state)}>下载全部报价备份</button>{store.phase === "failed" && <button className="btn" onClick={() => void store.resolveConflict(false)}>使用已保存内容</button>}</div></div>}
    {store.state.data && !blocked && canImport && <details className="draft-import-bar backup-disclosure"><summary>导入报价备份</summary><span>{legacy?'本浏览器还有旧草稿，原草稿会保留。':'可以恢复已有的报价备份。'}</span><div className="row-actions">{legacy&&<button className="btn quiet" onClick={readLegacy}>查看并导入</button>}<button className="btn quiet" onClick={()=>fileInput.current?.click()}>导入备份文件</button></div></details>}
    {store.recoveryBackup && <div className="draft-import-bar" role="status"><span>{store.recoveryInMemory?'已恢复上次保存的内容。旧副本仅在当前页面保留，请下载后再关闭页面。':'已恢复内容，旧副本可下载。'}</span><button className="btn" onClick={()=>{downloadBackup(store.recoveryBackup,'恢复前报价备份.json');setMessage('恢复备份已交给浏览器下载，请确认文件已保存。');}}>下载恢复备份</button></div>}
    {message && <div className="draft-import-bar" role="status">{readableError(message,'无法读取备份，请选择本系统导出的备份文件。')}{legacy && <button className="btn quiet" onClick={() => downloadBackup(legacy, '原浏览器草稿.json')}>下载原草稿</button>}</div>}
    {importOpen && candidate && <div className="modal-scrim"><div className="modal" role="dialog" aria-modal="true" aria-label={importSource==='备份文件'?'导入备份文件':'导入浏览器草稿'}><h2>{importSource==='备份文件'?'导入备份文件':'导入浏览器草稿'}</h2>{fileName&&<p>文件：{fileName}</p>}<p>包含 {candidate.quotes.length} 份报价和 {candidate.templates.length} 个模板{candidate.commonTerms?.length?`、${candidate.commonTerms.length} 条常用条款`:""}。图片和未完成内容会一起保留。</p><p>{store.state.data ? '相同内容会跳过；不同内容会新增。已有报价不会被覆盖。公司默认资料使用已有内容。' : '公司默认资料、模板和报价将一起导入。'}原浏览器草稿和所选文件不会删除或改写。</p><div className="modal-actions"><button className="btn" onClick={() => {setImportOpen(false);setCandidate(null);}}>取消</button><button className="btn primary" onClick={() => void applyImport()}>导入并保存</button></div></div></div>}
  </>;
}

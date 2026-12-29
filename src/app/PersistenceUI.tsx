import {useEffect, useState} from 'react';
import {Persistence, phaseLabel} from '../persistence';
import {initialWorkspace} from '../domain';
import type {Data} from '../domain';
export function usePersistence(ownerKey: string) {
  const [, render] = useState(0);
  const [store] = useState(() => new Persistence(sessionStorage, () => render(x => x + 1), fetch, localStorage, ownerKey));
  useEffect(() => {
    const end = () => store.endSession();
    window.addEventListener('trade-kit-session-changed', end);
    window.addEventListener('trade-kit-session-expired', end);
    void store.load();
    return () => {
      window.removeEventListener('trade-kit-session-changed', end);
      window.removeEventListener('trade-kit-session-expired', end);
    };
  }, [store]);
  useEffect(() => store.scheduleFlush(), [store, store.phase, store.state.data]);
  useEffect(() => {
    const leave = (e: BeforeUnloadEvent) => {
      if (store.dirty) { store.backupForUnload(); e.preventDefault(); e.returnValue = ''; }
    };
    const hide = () => { store.backupForUnload(); };
    window.addEventListener('beforeunload', leave);
    window.addEventListener('pagehide', hide);
    return () => { window.removeEventListener('beforeunload', leave); window.removeEventListener('pagehide', hide); };
  }, [store]);
  return {
    store,
    data: store.state.data,
    saveState: phaseLabel[store.phase],
    setData: (fn: (data: Data) => Data) => { if (store.state.data) store.edit(fn(store.state.data)); },
    flush: () => store.flush(),
    syncExternalCustomer: () => store.syncExternalCustomer(),
    syncAppliedOrder: (orderId: string) => store.syncAppliedOrder(orderId),
    syncExternalWorkspace: (expectedRevision?: number) => store.syncExternalWorkspace(expectedRevision),
  };
}
export function PersistenceUI({store, canInitialize=true}: {store: Persistence; canInitialize?: boolean}) {
  const [busy, setBusy] = useState(false), [refreshFailed, setRefreshFailed] = useState(false);
  async function refresh() {
    setBusy(true);
    try { setRefreshFailed(!(await store.resolveConflict(false))); } finally { setBusy(false); }
  }
  return <>
    {store.phase === 'loading' && <div className="persistence-panel" role="status">正在读取数据…</div>}
    {store.phase === 'load-failed' && <div className="persistence-panel" role="alert">暂时读取不到数据，请检查网络后点重试。<button className="btn" onClick={() => void store.load()}>重试</button></div>}
    {store.phase === 'empty' && <div className="persistence-panel">{canInitialize ? <><p>建立工作空间后，就可以新建订单。</p><button className="btn primary" onClick={() => {store.edit(initialWorkspace());void store.flush();}}>开始使用</button></> : <p>请联系管理员完成初始设置。</p>}</div>}
    {store.phase === 'conflict' && <div className="persistence-panel" role="alert">{refreshFailed ? '暂时读不到最新内容，请检查网络后再点刷新。' : '内容已被别人改过，请点刷新查看最新内容后再改。'}<button className="btn" disabled={busy} onClick={() => void refresh()}>刷新</button></div>}
    {store.phase === 'failed' && <div className="persistence-panel" role="alert">没有保存上，请检查网络后点重试。<button className="btn" onClick={() => void store.flush()}>重试</button></div>}
    {store.dirty && store.externalUpdateNotice && store.phase !== 'conflict' && (
      <div className="persistence-panel is-warn" role="status">
        <span>{store.externalUpdateNotice}</span>
        <button type="button" className="btn" disabled={busy} onClick={() => void store.flush()}>保存并合并</button>
        <button type="button" className="btn quiet" disabled={busy} onClick={() => void refresh()}>刷新最新</button>
      </div>
    )}
    {store.dirty && store.backupError && <div className="persistence-panel is-warn" role="status">{store.backupError}</div>}
  </>;
}

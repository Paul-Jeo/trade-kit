import {createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode} from 'react';
import {useBlocker} from 'react-router-dom';
import {Modal} from './ui';
import {shouldBlockUnsavedNavigation} from './ui-interactions';

type Guard = {hasUnsaved:boolean; mark: (id:string, dirty:boolean)=>void; confirmDiscard:()=>Promise<boolean>};
const Context=createContext<Guard>({hasUnsaved:false,mark:()=>{},confirmDiscard:async()=>true});

/** One router blocker for all explicitly saved forms, including hidden settings tabs. */
export function UnsavedChangesProvider({children}:{children:ReactNode}) {
  const [dirty,setDirty]=useState(new Set<string>());
  const [asking,setAsking]=useState(false);
  const resolver=useRef<((discard:boolean)=>void)|null>(null);
  const blocker=useBlocker(({currentLocation,nextLocation})=>shouldBlockUnsavedNavigation(dirty.size>0,currentLocation.pathname,nextLocation.pathname));
  const mark=useCallback((id:string,value:boolean)=>setDirty(previous=>{
    if(previous.has(id)===value)return previous;
    const next=new Set(previous);if(value)next.add(id);else next.delete(id);return next;
  }),[]);
  const confirmDiscard=useCallback(async()=>{
    if (resolver.current || blocker.state === 'blocked') return false;
    if (!dirty.size) return true;
    return new Promise<boolean>(resolve=>{resolver.current=resolve;setAsking(true);});
  },[dirty.size, blocker.state]);
  const open=asking||blocker.state==='blocked';
  function decide(discard:boolean){
    const leavingRoute=blocker.state==='blocked';
    if(leavingRoute){if(discard)blocker.proceed();else blocker.reset();}
    resolver.current?.(discard&&!leavingRoute);resolver.current=null;setAsking(false);
  }
  useEffect(()=>{
    if(!dirty.size)return;
    const unload=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};
    window.addEventListener('beforeunload',unload);return()=>window.removeEventListener('beforeunload',unload);
  },[dirty.size]);
  return <Context.Provider value={{hasUnsaved:dirty.size>0,mark,confirmDiscard}}>{children}{open&&
    <Modal title="还有未保存的修改" subtitle="离开后，这些修改会丢失。可以留在当前页，先完成保存。" className="unsaved-dialog" onClose={()=>decide(false)}>
      <div className="modal-actions"><button type="button" className="btn primary" data-dialog-focus onClick={()=>decide(false)}>继续编辑</button><button type="button" className="btn danger" onClick={()=>decide(true)}>放弃修改并离开</button></div>
    </Modal>}</Context.Provider>;
}

export function useUnsavedChanges(dirty:boolean){
  const id=useId();const {mark}=useContext(Context);
  useEffect(()=>{mark(id,dirty);return()=>mark(id,false);},[id,dirty,mark]);
}
export const useConfirmDiscard=()=>useContext(Context).confirmDiscard;

export const useHasUnsavedChanges=()=>useContext(Context).hasUnsaved;

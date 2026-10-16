import {createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode} from 'react';
import {useBlocker} from 'react-router-dom';

type Guard = {hasUnsaved:boolean; mark: (id:string, dirty:boolean)=>void; confirmDiscard:()=>Promise<boolean>};
const Context=createContext<Guard>({hasUnsaved:false,mark:()=>{},confirmDiscard:async()=>true});

/** One router blocker for all explicitly saved forms, including hidden settings tabs. */
export function UnsavedChangesProvider({children}:{children:ReactNode}) {
  const [dirty,setDirty]=useState(new Set<string>());
  const [asking,setAsking]=useState(false);
  const resolver=useRef<((discard:boolean)=>void)|null>(null);
  const dialog=useRef<HTMLDivElement>(null);
  const blocker=useBlocker(dirty.size>0);
  const mark=useCallback((id:string,value:boolean)=>setDirty(previous=>{
    if(previous.has(id)===value)return previous;
    const next=new Set(previous);if(value)next.add(id);else next.delete(id);return next;
  }),[]);
  const confirmDiscard=useCallback(()=>dirty.size?new Promise<boolean>(resolve=>{resolver.current=resolve;setAsking(true);}):Promise.resolve(true),[dirty.size]);
  const open=asking||blocker.state==='blocked';
  function decide(discard:boolean){
    if(discard)setDirty(new Set());
    if(blocker.state==='blocked'){if(discard)blocker.proceed();else blocker.reset();}
    resolver.current?.(discard);resolver.current=null;setAsking(false);
  }
  useEffect(()=>{
    if(!dirty.size)return;
    const unload=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};
    window.addEventListener('beforeunload',unload);return()=>window.removeEventListener('beforeunload',unload);
  },[dirty.size]);
  useEffect(()=>{
    if(!open)return;
    const previous=document.activeElement as HTMLElement|null;
    dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return()=>previous?.focus();
  },[open]);
  return <Context.Provider value={{hasUnsaved:dirty.size>0,mark,confirmDiscard}}>{children}{open&&<div className="modal-scrim"><div className="modal unsaved-dialog" ref={dialog} role="dialog" aria-modal="true" aria-labelledby="unsaved-heading" aria-describedby="unsaved-message" onKeyDown={e=>{
    if(e.key==='Escape'){e.preventDefault();decide(false);}
    if(e.key==='Tab'){const buttons=dialog.current?.querySelectorAll('button');if(!buttons?.length)return;if(e.shiftKey&&document.activeElement===buttons[0]){e.preventDefault();buttons[buttons.length-1].focus();}else if(!e.shiftKey&&document.activeElement===buttons[buttons.length-1]){e.preventDefault();buttons[0].focus();}}
  }}><h2 id="unsaved-heading">还有未保存的修改</h2><p id="unsaved-message">离开后，这些修改会丢失。可以留在当前页，先完成保存。</p><div className="modal-actions"><button className="btn primary" onClick={()=>decide(false)}>留在当前页</button><button className="btn" onClick={()=>decide(true)}>放弃修改并离开</button></div></div></div>}</Context.Provider>;
}

export function useUnsavedChanges(dirty:boolean){
  const id=useId();const {mark}=useContext(Context);
  useEffect(()=>{mark(id,dirty);return()=>mark(id,false);},[id,dirty,mark]);
}
export const useConfirmDiscard=()=>useContext(Context).confirmDiscard;

export const useHasUnsavedChanges=()=>useContext(Context).hasUnsaved;

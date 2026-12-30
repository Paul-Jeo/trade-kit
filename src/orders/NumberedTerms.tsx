import {Plus, Warning, X} from '@phosphor-icons/react';
import {AutoTextarea, isImeComposing} from '../shared/ui';
import {useRef, type KeyboardEvent} from 'react';
import {uid, type TermItem} from '../domain';
import {isImportantTerm, splitNumberedPaste, toggleImportantTerm} from './terms-input';

/** Each point has a stable identity; numbering is presentation, never stored text. */
export function NumberedTerms({items,onChange,onRemove}:{items:TermItem[];onChange:(items:TermItem[])=>void;onRemove?:(item:TermItem,index:number)=>void}) {
  const host=useRef<HTMLDivElement>(null);
  const focus=(id:string,position=0)=>requestAnimationFrame(()=>{const input=host.current?.querySelector<HTMLTextAreaElement>(`[data-term-id="${id}"]`);input?.focus();input?.setSelectionRange(position,position);});
  const add=()=>{const next={id:uid(),text:''};onChange([...items,next]);focus(next.id);};
  const remove=(index:number)=>{
    if(onRemove)onRemove(items[index],index);
    else onChange(items.filter((_,i)=>i!==index));
  };
  function key(e:KeyboardEvent<HTMLTextAreaElement>,i:number){
    if(isImeComposing(e))return;
    const field=e.currentTarget,start=field.selectionStart,end=field.selectionEnd;
    if(e.key==='Enter'&&!e.shiftKey){
      e.preventDefault();const next={id:uid(),text:items[i].text.slice(end)};
      onChange([...items.slice(0,i),{...items[i],text:items[i].text.slice(0,start)},next,...items.slice(i+1)]);focus(next.id);
    }
    if(e.key==='Backspace'&&!field.value&&items.length>1){e.preventDefault();remove(i);const target=items[i?i-1:1];focus(target.id,target.text.length);}
  }
  return <div className="numbered-terms" ref={host}>
    <ol>{items.map((item,i)=>{
      const important=isImportantTerm(item.text);
      return <li key={item.id} className={important?'is-important':undefined}><AutoTextarea data-term-id={item.id} aria-label={`第 ${i+1} 条条款`} rows={2} value={item.text} placeholder="填写条款内容" onKeyDown={e=>key(e,i)} onChange={e=>onChange(items.map(t=>t.id===item.id?{...t,text:e.target.value}:t))} onPaste={e=>{
      const lines=splitNumberedPaste(e.clipboardData.getData('text'));
      if(!lines)return;
      e.preventDefault();const field=e.currentTarget;
      const next=lines.map((text,n)=>({id:n===0?item.id:uid(),text}));
      next[0].text=item.text.slice(0,field.selectionStart)+next[0].text;
      next[next.length-1].text+=item.text.slice(field.selectionEnd);
      onChange([...items.slice(0,i),...next,...items.slice(i+1)]);focus(next.at(-1)!.id,next.at(-1)!.text.length);
    }}/><button type="button" className={important?'icon-btn term-important-btn is-active':'icon-btn term-important-btn'} aria-pressed={important} aria-label={important?`取消第 ${i+1} 条标红警示`:`第 ${i+1} 条标红警示`} title={important?'已标红警示（点击取消）':'标红警示'} onClick={()=>onChange(items.map(t=>t.id===item.id?{...t,text:toggleImportantTerm(t.text)}:t))}><Warning size={14} aria-hidden/></button><button type="button" className="icon-btn" aria-label={`删除第 ${i+1} 条条款`} onClick={()=>{remove(i);const next=items[i+1]||items[i-1];if(next)focus(next.id);}}><X size={14} aria-hidden/></button></li>;
    })}</ol>
    <div className="numbered-terms-foot">
      <button type="button" className="text-add numbered-terms-add" onClick={add}><Plus size={15} aria-hidden/>添加条款</button>
      <p className="region-help">Enter 新增一条 · Shift+Enter 换行</p>
    </div>
  </div>;
}

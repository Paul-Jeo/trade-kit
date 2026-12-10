import {RequiredControl, useRequirement} from './RequiredFields';
import { useEffect, useId, useRef, useLayoutEffect, type TextareaHTMLAttributes, type ReactNode, type MouseEventHandler, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { FileText, X } from '@phosphor-icons/react';
import {isImeComposing} from './ui-interactions';
export {isImeComposing} from './ui-interactions';

export const coarsePointer = () => !!window.matchMedia?.('(pointer: coarse)').matches;
export const preventImeSubmit = (e: ReactKeyboardEvent) => { if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault(); };

export function Btn({ children, onClick, primary = false, quiet = false, danger = false, disabled = false, className = '', type = 'button', title }: { children: ReactNode; onClick?: MouseEventHandler<HTMLButtonElement>; primary?: boolean; quiet?: boolean; danger?: boolean; disabled?: boolean; className?: string; type?: 'button' | 'submit'; title?: string }) {
  return <button type={type} title={title} disabled={disabled} onClick={onClick} className={`btn ${primary ? 'primary' : quiet ? 'quiet' : ''} ${danger ? 'danger' : ''} ${className}`}>{children}</button>;
}
export function IconBtn({ label, children, onClick, disabled }: { label: string; children: ReactNode; onClick: MouseEventHandler<HTMLButtonElement>; disabled?: boolean }) { return <button type="button" className="icon-btn" aria-label={label} title={label} onClick={onClick} disabled={disabled}>{children}</button>; }
export function Input({ label, value, onChange, type = 'text', placeholder = '', required, hint, className = '', step, inputMode }: { label: string; value: string; onChange: (v: string) => void; type?: string; placeholder?: string; required?: boolean; hint?: string; className?: string; step?: string; inputMode?: 'decimal' | 'numeric' | 'text' }) {
  const rule = useRequirement(label);
  if (rule.active) return <RequiredControl label={label} docs={rule.docs} className={className}><input type={type} inputMode={inputMode} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} step={step}/>{hint && <small>{hint}</small>}</RequiredControl>;
  return <label className={`form-field ${className}`}><span>{label}{required && <b className="required"> *</b>}</span><input type={type} inputMode={inputMode} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} step={step} />{hint && <small>{hint}</small>}</label>;
}
export function Select({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string) => void; children: ReactNode }) { return <label className="form-field"><span>{label}</span><select aria-label={label} value={value} onChange={e => onChange(e.target.value)}>{children}</select></label>; }
export function AutoTextarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const resize = () => { el.style.height = '0px'; el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`; };
    resize(); const observer = new ResizeObserver(() => { if (el.clientWidth !== width) { width = el.clientWidth; resize(); } });
    let width = el.clientWidth; observer.observe(el); return () => observer.disconnect();
  }, [props.value]);
  return <textarea {...props} ref={ref} rows={1} className={`auto-textarea ${props.className ?? ''}`}/>;
}
export function Textarea({label, value, onChange, placeholder}: {label: string; value: string; onChange: (v: string) => void; placeholder?: string; rows?: number}) {
  const rule = useRequirement(label);
  return <RequiredControl label={label} docs={rule.docs}><AutoTextarea value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}/></RequiredControl>;
}
let openModals = 0;
let previousOverflow = '';

export function Modal({ title, subtitle, children, onClose, closeDisabled = false, wide = false, className = '' }: { title: string; subtitle?: string; children: ReactNode; onClose: () => void; closeDisabled?: boolean; wide?: boolean; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const description = useId();
  const close = useRef(onClose); close.current = () => { if (!closeDisabled) onClose(); };
  useEffect(() => {
    const dialog = ref.current!;
    const previous = document.activeElement as HTMLElement;
    if (openModals++ === 0) { previousOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden'; }
    const focusable = () => [...dialog.querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled, textarea:enabled, a[href], [tabindex="0"]')]
      .filter(item => item.tabIndex >= 0 && item.getClientRects().length);
    const items = focusable();
    const initial = items.find(item => item.hasAttribute('data-dialog-focus')) ??
      items.find(item => item.matches('input:not([readonly]), select, textarea:not([readonly])')) ?? items[0];
    (coarsePointer() ? dialog : initial ?? dialog).focus();
    const key = (e: KeyboardEvent) => {
      const dialogs = document.querySelectorAll('[aria-modal="true"]');
      if (dialogs[dialogs.length - 1] !== dialog) return;
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault(); close.current();
      }
      if (e.key === 'Tab') {
        const items = focusable();
        const first = items[0], last = items.at(-1);
        if (!first || !last) { e.preventDefault(); return; }
        const active = document.activeElement;
        if (active === dialog || !dialog.contains(active) || (e.shiftKey ? active === first : active === last)) {
          e.preventDefault(); (e.shiftKey ? last : first).focus();
        }
      }
    };
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('keydown', key);
      if (--openModals === 0) document.body.style.overflow = previousOverflow;
      previous?.focus({preventScroll: true});
    };
  }, []);
  return <div className="modal-scrim" onMouseDown={e => { if (e.target === e.currentTarget) close.current(); }}><div ref={ref} className={`modal ${wide ? 'wide' : ''} ${className}`} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} aria-describedby={subtitle ? description : undefined}><div className="modal-heading"><div><h2>{title}</h2>{subtitle && <p id={description}>{subtitle}</p>}</div><IconBtn label="关闭弹窗" onClick={onClose} disabled={closeDisabled}><X /></IconBtn></div>{children}</div></div>;
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) { return <div className="empty"><FileText size={32} /><h3>{title}</h3>{children}</div>; }
export function Badge({ children, color = '' }: { children: ReactNode; color?: string }) { return <span className={`badge ${color}`}>{children}</span>; }

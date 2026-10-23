import {RequiredControl, useRequirement} from './RequiredFields';
import { useEffect, useRef, useLayoutEffect, type TextareaHTMLAttributes, type ReactNode } from 'react';
import { FileText, X } from '@phosphor-icons/react';

export function Btn({ children, onClick, primary = false, quiet = false, danger = false, disabled = false, className = '', type = 'button', title }: { children: ReactNode; onClick?: () => void; primary?: boolean; quiet?: boolean; danger?: boolean; disabled?: boolean; className?: string; type?: 'button' | 'submit'; title?: string }) {
  return <button type={type} title={title} disabled={disabled} onClick={onClick} className={`btn ${primary ? 'primary' : quiet ? 'quiet' : ''} ${danger ? 'danger' : ''} ${className}`}>{children}</button>;
}
export function IconBtn({ label, children, onClick, disabled }: { label: string; children: ReactNode; onClick: () => void; disabled?: boolean }) { return <button type="button" className="icon-btn" aria-label={label} title={label} onClick={onClick} disabled={disabled}>{children}</button>; }
export function Input({ label, value, onChange, type = 'text', placeholder = '', required, hint, className = '', step }: { label: string; value: string; onChange: (v: string) => void; type?: string; placeholder?: string; required?: boolean; hint?: string; className?: string; step?: string }) {
  const rule = useRequirement(label);
  if (rule.active) return <RequiredControl label={label} docs={rule.docs} className={className}><input type={type} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} step={step}/>{hint && <small>{hint}</small>}</RequiredControl>;
  return <label className={`form-field ${className}`}><span>{label}{required && <b className="required"> *</b>}</span><input type={type} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} step={step} />{hint && <small>{hint}</small>}</label>;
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
export function Modal({ title, subtitle, children, onClose, wide = false }: { title: string; subtitle?: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement; const old = document.body.style.overflow; document.body.style.overflow = 'hidden';
    (ref.current?.querySelector<HTMLElement>('input, select, textarea')||ref.current?.querySelector<HTMLElement>('button'))?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab') {
        const items = ref.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input, select, textarea, a[href]');
        if (!items?.length) return; const first = items[0], last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener('keydown', key);
    return () => { window.removeEventListener('keydown', key); document.body.style.overflow = old; previous?.focus(); };
  }, []);
  return <div className="modal-scrim" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}><div ref={ref} className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}><div className="modal-heading"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><IconBtn label="关闭弹窗" onClick={onClose}><X /></IconBtn></div>{children}</div></div>;
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) { return <div className="empty"><FileText size={32} /><h3>{title}</h3>{children}</div>; }
export function Badge({ children, color = '' }: { children: ReactNode; color?: string }) { return <span className={`badge ${color}`}>{children}</span>; }

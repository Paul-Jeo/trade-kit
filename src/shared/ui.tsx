import {RequiredControl, useRequirement} from './RequiredFields';
import { useEffect, useId, useRef, useState, useLayoutEffect, type TextareaHTMLAttributes, type ReactNode, type MouseEventHandler, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Question } from '@phosphor-icons/react';
import { EmptyCalendarEmblem, EmptyTrayEmblem, ErrorEmblem, LinearCloseIcon } from './LinearIcons';
import {computeHelpTipPosition, isHelpTipAnchorVisible, isImeComposing, type HelpTipPlacement} from './ui-interactions';
export {isImeComposing} from './ui-interactions';

export const coarsePointer = () => !!window.matchMedia?.('(pointer: coarse)').matches;
export const preventImeSubmit = (e: ReactKeyboardEvent) => { if (e.key === 'Enter' && isImeComposing(e)) e.preventDefault(); };

export function Btn({ children, onClick, primary = false, quiet = false, danger = false, disabled = false, className = '', type = 'button', title }: { children: ReactNode; onClick?: MouseEventHandler<HTMLButtonElement>; primary?: boolean; quiet?: boolean; danger?: boolean; disabled?: boolean; className?: string; type?: 'button' | 'submit'; title?: string }) {
  return <button type={type} title={title} disabled={disabled} onClick={onClick} className={`btn ${primary ? 'primary' : quiet ? 'quiet' : ''} ${danger ? 'danger' : ''} ${className}`}>{children}</button>;
}
export function IconBtn({
  label,
  children,
  onClick,
  disabled,
  compact = false,
  active = false,
  className = '',
}: {
  label: string;
  children: ReactNode;
  onClick: MouseEventHandler<HTMLButtonElement>;
  disabled?: boolean;
  compact?: boolean;
  active?: boolean;
  className?: string;
}) {
  const classes = [
    'icon-btn',
    compact ? 'is-compact' : '',
    active ? 'is-active' : '',
    className,
  ].filter(Boolean).join(' ');
  return <button type="button" className={classes} aria-label={label} title={label} onClick={onClick} disabled={disabled}>{children}</button>;
}
export function Input({
  label,
  value,
  onChange,
  type = 'text',
  placeholder = '',
  required,
  hint,
  className = '',
  step,
  inputMode,
  maxLength,
  autoFocus,
  autoComplete,
  ariaLabel,
  onKeyDown,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  placeholder?: string;
  required?: boolean;
  hint?: string;
  className?: string;
  step?: string;
  inputMode?: 'decimal' | 'numeric' | 'text';
  maxLength?: number;
  autoFocus?: boolean;
  autoComplete?: string;
  ariaLabel?: string;
  onKeyDown?: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
}) {
  const rule = useRequirement(label);
  const inputEl = (
    <input
      type={type}
      inputMode={inputMode}
      value={value}
      onChange={e => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      placeholder={placeholder}
      step={step}
      maxLength={maxLength}
      autoFocus={autoFocus}
      autoComplete={autoComplete}
      aria-label={ariaLabel}
    />
  );
  if (rule.active) return <RequiredControl label={label} docs={rule.docs} className={className}>{inputEl}{hint && <small>{hint}</small>}</RequiredControl>;
  return <label className={`form-field ${className}`}>{label && <span>{label}{required && <b className="required"> *</b>}</span>}{inputEl}{hint && <small>{hint}</small>}</label>;
}
export function Select({ label, value, onChange, children, className = '' }: { label: string; value: string; onChange: (v: string) => void; children: ReactNode; className?: string }) { return <label className={`form-field ${className}`}><span>{label}</span><select aria-label={label} value={value} onChange={e => onChange(e.target.value)}>{children}</select></label>; }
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
  return <div className="modal-scrim" onMouseDown={e => { if (e.target === e.currentTarget) close.current(); }}><div ref={ref} className={`modal ${wide ? 'wide' : ''} ${className}`} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} aria-describedby={subtitle ? description : undefined}><div className="modal-heading"><div><h2>{title}</h2>{subtitle && <p id={description}>{subtitle}</p>}</div><IconBtn label="关闭弹窗" onClick={onClose} disabled={closeDisabled}><LinearCloseIcon size={16} /></IconBtn></div>{children}</div></div>;
}
export function Empty({
  title,
  variant = 'tray',
  children,
}: {
  title: string;
  variant?: 'tray' | 'calendar' | 'error';
  children?: ReactNode;
}) {
  const emblem = variant === 'calendar'
    ? <EmptyCalendarEmblem />
    : variant === 'error'
      ? <ErrorEmblem />
      : <EmptyTrayEmblem />;
  return <div className="empty">{emblem}<h3>{title}</h3>{children}</div>;
}
export function Badge({ children, color = '' }: { children: ReactNode; color?: string }) { return <span className={`badge ${color}`}>{children}</span>; }

export function HelpTip({text, label}: {text: string; label?: string}) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [pos, setPos] = useState<HelpTipPlacement | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLSpanElement>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const id = useId();

  const clearTimer = () => { if (hoverTimer.current) { clearTimeout(hoverTimer.current); hoverTimer.current = null; } };
  const close = () => { clearTimer(); setPinned(false); setOpen(false); };
  const enter = () => { clearTimer(); setOpen(true); };
  const leave = () => {
    clearTimer();
    if (!pinned) hoverTimer.current = setTimeout(() => setOpen(false), 120);
  };

  useEffect(() => () => clearTimer(), []);

  useLayoutEffect(() => {
    if (!open) { setPos(null); return; }
    const update = () => {
      const trigger = triggerRef.current, pop = popRef.current;
      if (!trigger || !pop) return;
      const rect = trigger.getBoundingClientRect();
      const viewport = {width: window.innerWidth, height: window.innerHeight};
      if (!isHelpTipAnchorVisible(rect, viewport)) {
        close();
        return;
      }
      setPos(computeHelpTipPosition(rect, {width: pop.offsetWidth, height: pop.offsetHeight}, viewport));
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, text]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        close();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (triggerRef.current?.contains(target) || popRef.current?.contains(target)) return;
      close();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open]);

  return <span className="help-tip" onMouseEnter={enter} onMouseLeave={leave}>
    <button
      ref={triggerRef}
      type="button"
      className="help-tip-trigger"
      aria-label={label ?? '查看说明'}
      aria-expanded={open}
      aria-describedby={open ? id : undefined}
      onFocus={enter}
      onBlur={e => {
        const next = e.relatedTarget as Node | null;
        if (popRef.current?.contains(next)) return;
        close();
      }}
      onClick={e => {
        e.stopPropagation();
        e.preventDefault();
        clearTimer();
        const next = !pinned;
        setPinned(next);
        setOpen(next);
      }}
    >
      <Question size={14} aria-hidden="true"/>
    </button>
    {open && createPortal(
      <span
        ref={popRef}
        id={id}
        role="tooltip"
        className={`help-tip-popover${pos ? ' is-ready' : ''}`}
        data-side={pos?.side ?? 'bottom'}
        style={pos ? {top: pos.top, left: pos.left} : {top: -9999, left: -9999}}
        onMouseEnter={enter}
        onMouseLeave={leave}
      >
        {text}
      </span>,
      document.body,
    )}
  </span>;
}

import {Children, cloneElement, createContext, isValidElement, useContext, useId, useState, type ReactElement, type ReactNode} from 'react';
import type {DocType} from '../domain';

export const RequiredFields = createContext<Record<string, DocType[]> | null>(null);

export function useRequirement(key: string) {
  const rules = useContext(RequiredFields);
  return {active: rules !== null, docs: rules?.[key] ?? []};
}

export function RequiredMark({docs}: {docs: DocType[]}) {
  return docs.length > 0 ? <b className="required" aria-hidden="true"> *</b> : null;
}

function readControlValue(container: HTMLElement, target: EventTarget | null): string {
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    if (target.dataset.field === 'unit') {
      const primary = container.querySelector<HTMLInputElement>('input:not([data-field="unit"])');
      return primary?.value ?? '';
    }
    return target.value;
  }
  const primary = container.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
    'input:not([data-field="unit"]), textarea, select',
  );
  return primary?.value ?? '';
}

function extractChildValue(nodes: ReactNode): string | undefined {
  let found: string | undefined;
  Children.forEach(nodes, node => {
    if (found !== undefined || !isValidElement(node)) return;
    const child = node as ReactElement<Record<string, unknown>>;
    if (child.props['data-field'] === 'unit') return;
    const isNativeControl = typeof child.type === 'string' && ['input', 'textarea', 'select'].includes(child.type);
    const isWrappedControl = typeof child.type === 'function' && 'value' in child.props;
    if (isNativeControl || isWrappedControl) {
      const value = child.props.value;
      if (typeof value === 'string' || typeof value === 'number') {
        found = String(value);
      }
      return;
    }
    if (child.props.children) {
      found = extractChildValue(child.props.children as ReactNode);
    }
  });
  return found;
}

export function RequiredControl({
  label,
  docs,
  children,
  className = '',
  field,
}: {
  label: string;
  docs: DocType[];
  children: ReactNode;
  className?: string;
  field?: string;
}) {
  const [touched, setTouched] = useState(false);
  const [uncontrolledEmpty, setUncontrolledEmpty] = useState(false);
  const errId = useId();
  const isRequired = docs.length > 0;
  const controlledValue = isRequired ? extractChildValue(children) : undefined;
  const isEmpty = controlledValue !== undefined ? !controlledValue.trim() : uncontrolledEmpty;
  const showError = isRequired && touched && isEmpty;

  const enhanceControl = (node: ReactNode): ReactNode => {
    if (!isRequired || !isValidElement(node)) return node;
    const child = node as ReactElement<Record<string, unknown>>;
    if (child.props['data-field'] === 'unit') return node;
    const isNativeControl = typeof child.type === 'string' && ['input', 'textarea', 'select'].includes(child.type);
    const isWrappedControl = typeof child.type === 'function' && 'value' in child.props;
    if (isNativeControl || isWrappedControl) {
      const existingDescribedBy = typeof child.props['aria-describedby'] === 'string'
        ? child.props['aria-describedby']
        : '';
      const describedBy = showError
        ? [existingDescribedBy, errId].filter(Boolean).join(' ')
        : existingDescribedBy || undefined;
      const existingInvalid = child.props['aria-invalid'];
      const nextInvalid = existingInvalid === true || existingInvalid === 'true' || showError;
      return cloneElement(child, {
        'aria-required': true,
        ...(nextInvalid ? {'aria-invalid': true} : {}),
        ...(describedBy ? {'aria-describedby': describedBy} : {}),
      });
    }
    if (typeof child.type === 'string' && child.props.children) {
      return cloneElement(child, undefined, Children.map(child.props.children as ReactNode, enhanceControl));
    }
    return node;
  };
  const enhancedChildren = isRequired ? Children.map(children, enhanceControl) : children;

  return (
    <label
      className={`form-field ${className}${showError ? ' is-invalid' : ''}`}
      data-field={field}
      onBlur={e => {
        if (!isRequired) return;
        const nextFocus = e.relatedTarget as Node | null;
        if (nextFocus && e.currentTarget.contains(nextFocus)) return;
        setTouched(true);
        if (controlledValue === undefined) {
          setUncontrolledEmpty(!readControlValue(e.currentTarget, e.target).trim());
        }
      }}
      onChange={e => {
        if (!isRequired || !touched || controlledValue !== undefined) return;
        setUncontrolledEmpty(!readControlValue(e.currentTarget, e.target).trim());
      }}
    >
      <span className="field-label">
        {label}
        <RequiredMark docs={docs}/>
        {showError && <small className="required-error" id={errId}>请填写</small>}
      </span>
      {enhancedChildren}
    </label>
  );
}

export function RequiredHint() {
  return null;
}

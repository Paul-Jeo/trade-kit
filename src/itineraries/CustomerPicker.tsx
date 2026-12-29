import {useMemo, useState} from 'react';
import {MagnifyingGlass, X} from '@phosphor-icons/react';
import type {Customer} from '../domain';

export function CustomerPicker({
  customers,
  value,
  onChange,
  required = false,
  disabled = false,
  label = '绑定客户',
}: {
  customers: readonly Customer[];
  value: string;
  onChange: (customerId: string) => void;
  required?: boolean;
  disabled?: boolean;
  label?: string;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);

  const activeCustomers = useMemo(
    () => customers.filter(c => !c.disabled),
    [customers],
  );
  const selected = useMemo(
    () => customers.find(c => c.id === value) ?? null,
    [customers, value],
  );
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return activeCustomers.slice(0, 30);
    return activeCustomers
      .filter(c =>
        [c.name, c.contact, c.phone, c.address, c.email]
          .some(v => (v ?? '').toLowerCase().includes(q)),
      )
      .slice(0, 30);
  }, [activeCustomers, query]);

  return (
    <div className="form-field itin-customer-picker">
      <span>
        {label}
        {required && <b className="required"> *</b>}
      </span>

      {selected && !open ? (
        <div className="itin-picker-selected">
          <div className="itin-picker-selected-main">
            <strong>{selected.name}</strong>
            {(selected.contact || selected.phone) && (
              <small>{[selected.contact, selected.phone].filter(Boolean).join(' · ')}</small>
            )}
          </div>
          {!disabled && (
            <div className="itin-picker-actions">
              <button
                type="button"
                className="btn quiet itin-btn-sm"
                onClick={() => {
                  setQuery('');
                  setOpen(true);
                }}
              >
                更换
              </button>
              {!required && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="清除绑定客户"
                  onClick={() => onChange('')}
                >
                  <X size={14} aria-hidden="true"/>
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="itin-picker-box">
          <div className="itin-picker-input-wrap">
            <MagnifyingGlass size={14} aria-hidden="true"/>
            <input
              type="text"
              disabled={disabled}
              value={query}
              onFocus={() => setOpen(true)}
              onChange={e => {
                setQuery(e.target.value);
                setOpen(true);
              }}
              placeholder="搜索客户名称、联系人或电话…"
              aria-label={label}
            />
            {selected && open && (
              <button
                type="button"
                className="icon-btn"
                aria-label="收起客户列表"
                onClick={() => setOpen(false)}
              >
                <X size={14} aria-hidden="true"/>
              </button>
            )}
          </div>

          {open && !disabled && (
            <div className="itin-picker-list" role="listbox" aria-label="客户列表">
              {filtered.length > 0 ? (
                filtered.map(customer => (
                  <button
                    key={customer.id}
                    type="button"
                    role="option"
                    aria-selected={customer.id === value}
                    className={`itin-picker-option${customer.id === value ? ' is-selected' : ''}`}
                    onClick={() => {
                      onChange(customer.id);
                      setQuery('');
                      setOpen(false);
                    }}
                  >
                    <strong>{customer.name}</strong>
                    {(customer.contact || customer.phone || customer.address) && (
                      <small>{[customer.contact, customer.phone, customer.address].filter(Boolean).join(' · ')}</small>
                    )}
                  </button>
                ))
              ) : (
                <div className="itin-picker-empty">没有匹配的客户</div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

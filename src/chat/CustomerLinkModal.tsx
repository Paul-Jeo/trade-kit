import {useMemo, useState} from 'react';
import {Check, MagnifyingGlass, X} from '@phosphor-icons/react';
import type {ChatThread} from '../chat-types';
import type {Customer} from '../domain';
import {Btn, Modal} from '../shared/ui';
import {sortCustomerOptions, threadDisplayTitle} from './chat-utils';

export function CustomerLinkModal({
  thread,
  customers,
  busy,
  error,
  onSelect,
  onClose,
}: {
  thread: ChatThread;
  customers: readonly Customer[];
  busy: boolean;
  error: string;
  onSelect: (threadId: string, customerId: string | null) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const targetThreadId = thread.id;
  const {recommended, others} = useMemo(
    () => sortCustomerOptions(customers, thread.customerCandidates, query),
    [customers, thread.customerCandidates, query],
  );
  const hasAny = recommended.length > 0 || others.length > 0;

  const renderRow = (customer: Customer, isCandidate: boolean) => {
    const selected = thread.customerId === customer.id;
    return (
      <button
        key={customer.id}
        type="button"
        className={`chat-customer-option${selected ? ' is-selected' : ''}${isCandidate ? ' is-candidate' : ''}`}
        disabled={busy}
        onClick={() => onSelect(targetThreadId, customer.id)}
      >
        <div className="chat-customer-option-main">
          <strong>{customer.name}</strong>
          {(customer.contact || customer.phone) && (
            <span>{[customer.contact, customer.phone].filter(Boolean).join(' · ')}</span>
          )}
        </div>
        <div className="chat-customer-option-meta">
          {isCandidate && <span className="chat-tag is-info">号码匹配</span>}
          {selected && <Check size={16} aria-hidden/>}
        </div>
      </button>
    );
  };

  return (
    <Modal
      title="关联客户"
      subtitle={threadDisplayTitle(thread)}
      onClose={onClose}
      closeDisabled={busy}
      className="chat-link-modal"
    >
      <div className="chat-link-search">
        <MagnifyingGlass size={15} aria-hidden/>
        <input
          type="search"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="搜索客户名称、联系人或号码"
          aria-label="搜索客户"
          autoComplete="off"
        />
        {query && (
          <button
            type="button"
            className="icon-btn"
            aria-label="清空搜索"
            onClick={() => setQuery('')}
          >
            <X size={14} aria-hidden/>
          </button>
        )}
      </div>

      {error && (
        <div className="chat-inline-error" role="alert">
          <span>{error}</span>
        </div>
      )}

      <div className="chat-customer-list" aria-label="可选客户">
        {recommended.length > 0 && (
          <div className="chat-customer-group">
            <div className="chat-customer-group-label">号码匹配</div>
            {recommended.map(customer => renderRow(customer, true))}
          </div>
        )}
        {others.length > 0 && (
          <div className="chat-customer-group">
            {recommended.length > 0 && <div className="chat-customer-group-label">全部客户</div>}
            {others.map(customer => renderRow(customer, false))}
          </div>
        )}
        {!hasAny && (
          <div className="chat-customer-empty">
            {customers.some(c => !c.disabled) ? '没有匹配的客户' : '暂无可关联的客户'}
          </div>
        )}
      </div>

      <div className="modal-actions">
        {thread.customerId && (
          <Btn quiet disabled={busy} onClick={() => onSelect(targetThreadId, null)}>
            解除关联
          </Btn>
        )}
        <Btn disabled={busy} onClick={onClose}>
          关闭
        </Btn>
      </div>
    </Modal>
  );
}

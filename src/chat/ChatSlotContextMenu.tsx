import {useEffect, useRef, useState} from 'react';
import {PencilSimple, SignOut, Trash} from '@phosphor-icons/react';
import {Btn, Modal} from '../shared/ui';
import {MAX_SLOT_ALIAS_LENGTH, type OrbitSlotItem} from './chat-orbit-rail';
import type {CompanyOption} from './ChatAccountOnboardingModal';

export interface SlotContextMenuState {
  item: OrbitSlotItem;
  x: number;
  y: number;
}

const MENU_WIDTH = 184;
const MENU_ITEM_HEIGHT = 36;
const MENU_PADDING = 12;

export function ChatSlotContextMenu({
  menu,
  busy,
  liveActionsDisabled,
  canReset,
  canRemove,
  onClose,
  onStartRename,
  onRequestReset,
  onRequestRemove,
}: {
  menu: SlotContextMenuState | null;
  busy: boolean;
  liveActionsDisabled: boolean;
  canReset: boolean;
  canRemove: boolean;
  onClose: () => void;
  onStartRename: (item: OrbitSlotItem) => void;
  onRequestReset: (item: OrbitSlotItem) => void;
  onRequestRemove: (item: OrbitSlotItem) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    const onDismiss = () => onClose();
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onDismiss);
    window.addEventListener('resize', onDismiss);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onDismiss);
      window.removeEventListener('resize', onDismiss);
    };
  }, [menu, onClose]);

  if (!menu) return null;

  const showRemove = canRemove && !menu.item.isPrimary;
  const itemCount = 1 + (canReset ? 1 : 0) + (showRemove ? 1 : 0);
  const estHeight = itemCount * MENU_ITEM_HEIGHT + MENU_PADDING * 2;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const left = Math.max(8, Math.min(menu.x, vw - MENU_WIDTH - 8));
  const top = Math.max(8, Math.min(menu.y, vh - estHeight - 8));

  return (
    <div
      ref={ref}
      className="chat-slot-context-menu"
      role="menu"
      aria-label={`${menu.item.displayName} 操作菜单`}
      style={{left: `${left}px`, top: `${top}px`}}
    >
      <button
        type="button"
        role="menuitem"
        className="chat-slot-menu-item"
        onClick={() => {
          const target = menu.item;
          onClose();
          onStartRename(target);
        }}
      >
        <PencilSimple size={14} aria-hidden/>
        <span>修改备注与归属</span>
      </button>

      {canReset && (
        <button
          type="button"
          role="menuitem"
          className="chat-slot-menu-item"
          disabled={busy}
          onClick={() => {
            const target = menu.item;
            onClose();
            onRequestReset(target);
          }}
        >
          <SignOut size={14} aria-hidden/>
          <span>退出并清空本机登录态</span>
        </button>
      )}

      {showRemove && (
        <button
          type="button"
          role="menuitem"
          className="chat-slot-menu-item is-danger"
          disabled={busy || liveActionsDisabled}
          onClick={() => {
            const target = menu.item;
            onClose();
            onRequestRemove(target);
          }}
        >
          <Trash size={14} aria-hidden/>
          <span>删除账号分区</span>
        </button>
      )}
    </div>
  );
}

export function ChatSlotRenameModal({
  target,
  companies = [],
  onSave,
  onClose,
}: {
  target: OrbitSlotItem | null;
  companies?: readonly CompanyOption[];
  onSave: (key: string, alias: string, companyId?: string | null, accountId?: string | null) => void;
  onClose: () => void;
}) {
  const showCompanyPicker = companies.length > 1;
  const [draft, setDraft] = useState(target?.alias ?? '');
  const [companyId, setCompanyId] = useState(target?.companyId ?? '');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraft(target?.alias ?? '');
    setCompanyId(target?.companyId ?? '');
    if (target) {
      queueMicrotask(() => inputRef.current?.focus());
    }
  }, [target]);

  if (!target) return null;

  const submit = () => {
    const resolvedCompany = showCompanyPicker
      ? (companyId.trim() || null)
      : target.companyId
        ? target.companyId
        : (companies[0]?.id ?? null);
    onSave(target.key, draft, resolvedCompany, target.accountId);
    onClose();
  };

  return (
    <Modal title="修改账号备注与归属" onClose={onClose}>
      <form
        className="chat-slot-rename-form"
        onSubmit={event => {
          event.preventDefault();
          submit();
        }}
      >
        {showCompanyPicker && (
          <label className="chat-slot-rename-field">
            <span>归属工厂</span>
            <select
              value={companyId}
              aria-label="归属工厂"
              onChange={event => setCompanyId(event.target.value)}
            >
              <option value="">未指定</option>
              {companies.map(item => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="chat-slot-rename-field">
          <span>备注名</span>
          <input
            ref={inputRef}
            type="text"
            maxLength={MAX_SLOT_ALIAS_LENGTH}
            value={draft}
            onChange={event => setDraft(event.target.value.slice(0, MAX_SLOT_ALIAS_LENGTH))}
            placeholder={target.defaultTitle}
            autoComplete="off"
          />
        </label>
        <div className="chat-slot-rename-actions">
          {target.alias && (
            <Btn
              quiet
              type="button"
              onClick={() => {
                onSave(target.key, '', showCompanyPicker ? (companyId.trim() || null) : undefined, target.accountId);
                onClose();
              }}
            >
              恢复默认
            </Btn>
          )}
          <div className="chat-slot-rename-spacer"/>
          <Btn quiet type="button" onClick={onClose}>
            取消
          </Btn>
          <Btn primary type="submit">
            保存
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

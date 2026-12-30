import {useEffect, useRef, useState} from 'react';
import {CHAT_PLATFORMS, type ChatPlatform} from '../chat-types';
import {Btn, Modal} from '../shared/ui';
import {MAX_SLOT_ALIAS_LENGTH} from './chat-orbit-rail';

export interface CompanyOption {
  id: string;
  name: string;
}

export function ChatAccountOnboardingModal({
  open,
  platform,
  companies,
  defaultCompanyId,
  busy = false,
  onConfirm,
  onClose,
}: {
  open: boolean;
  platform: ChatPlatform;
  companies: readonly CompanyOption[];
  defaultCompanyId: string;
  busy?: boolean;
  onConfirm: (input: {label: string; companyId: string | null}) => void;
  onClose: () => void;
}) {
  const showCompanyPicker = companies.length > 1;
  const fallbackCompanyId =
    companies.find(c => c.id === defaultCompanyId)?.id ?? companies[0]?.id ?? '';
  const [companyId, setCompanyId] = useState(fallbackCompanyId);
  const [label, setLabel] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setCompanyId(fallbackCompanyId);
    setLabel('');
    queueMicrotask(() => inputRef.current?.focus());
  }, [open, fallbackCompanyId]);

  if (!open) return null;

  const platformName = CHAT_PLATFORMS[platform];

  return (
    <Modal title={`新增 ${platformName} 账号`} onClose={onClose}>
      <form
        className="chat-slot-rename-form"
        onSubmit={event => {
          event.preventDefault();
          const resolvedCompanyId = showCompanyPicker
            ? (companyId || null)
            : (companies[0]?.id ?? null);
          onConfirm({
            label: label.trim().slice(0, MAX_SLOT_ALIAS_LENGTH),
            companyId: resolvedCompanyId,
          });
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
            value={label}
            onChange={event => setLabel(event.target.value.slice(0, MAX_SLOT_ALIAS_LENGTH))}
            placeholder={`例如：外贸一部-${platformName}`}
            autoComplete="off"
          />
        </label>

        <div className="chat-slot-rename-actions">
          <div className="chat-slot-rename-spacer"/>
          <Btn quiet type="button" disabled={busy} onClick={onClose}>
            取消
          </Btn>
          <Btn primary type="submit" disabled={busy}>
            {busy ? '正在打开…' : platform === 'meta' ? '继续登录' : '继续扫码'}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

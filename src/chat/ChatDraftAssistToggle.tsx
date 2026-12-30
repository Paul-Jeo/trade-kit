import {useState} from 'react';
import type {WaAccount} from '../chat-types';
import {LinearAiNodeIcon} from '../shared/LinearIcons';
import {readableError} from '../shared/ui-errors';
import {patchChatAccount} from './chat-client';

export function ChatDraftAssistToggle({
  account,
  scopeKey,
  onUpdated,
  onNotify,
}: {
  account: WaAccount | null | undefined;
  scopeKey: string;
  onUpdated?: (account: WaAccount) => void;
  onNotify: (msg: {text: string; kind: 'info' | 'success' | 'error'}) => void;
}) {
  const [busy, setBusy] = useState(false);

  if (!account || account.status === 'disabled') return null;

  const enabled = Boolean(account.draftAssistEnabled);

  const handleToggle = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const next = await patchChatAccount(
        account.id,
        {draftAssistEnabled: !enabled},
        scopeKey,
      );
      onUpdated?.(next);
      onNotify({
        text: next.draftAssistEnabled ? '已开启 AI 草稿辅助' : '已关闭 AI 草稿辅助',
        kind: 'success',
      });
    } catch (error) {
      onNotify({
        text: readableError(error instanceof Error ? error.message : '', '切换 AI 草稿辅助失败，请重试。'),
        kind: 'error',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className={`chat-draft-assist-btn${enabled ? ' is-active' : ''}`}
      aria-pressed={enabled}
      data-draft-assist-toggle="true"
      disabled={busy}
      title={enabled ? 'AI 草稿辅助已开启（点击关闭）' : '点击一键开启 AI 草稿辅助'}
      onClick={() => void handleToggle()}
    >
      <LinearAiNodeIcon size={14}/>
      <span>{busy ? '切换中…' : 'AI 草稿辅助'}</span>
      <span className={`chat-draft-assist-dot${enabled ? ' is-on' : ''}`} aria-hidden="true"/>
    </button>
  );
}

import {useEffect, useState} from 'react';
import {useGlobalBot} from '../shared/GlobalBotContext';
import {BOTS_INVALIDATE_EVENT, fetchBotInbox} from '../shared/bots-client';
import {subscribeWorkspaceMutations} from '../shared/mutation-events';
import {Btn} from '../shared/ui';

export function SilentDraft({threadId, disabled, onLoad}: {
  threadId: string;
  disabled: boolean;
  onLoad: (text: string, id: string) => void;
}) {
  const {enabled} = useGlobalBot();
  const [draft, setDraft] = useState<{id: string; text: string}>();
  useEffect(() => {
    if (!enabled) return;
    let controller: AbortController;
    const refresh = async () => {
      controller?.abort();
      controller = new AbortController();
      const {signal} = controller;
      const inbox = await fetchBotInbox({silentThreadId: threadId, limit: 1}, signal).catch(() => null);
      if (signal.aborted) return;
      const item = inbox?.items?.find(d => d.sourceKind === 'silent_outbox' && d.meta.threadId === threadId);
      const text = item?.meta.draftText;
      setDraft(item && typeof text === 'string' && text && !item.meta.autoSendEligible && !item.meta.autoSendStatus
        ? {id: item.sourceId, text} : undefined);
    };
    void refresh();
    const unsubscribe = subscribeWorkspaceMutations(refresh, {scopes: ['bots', 'chat']});
    window.addEventListener(BOTS_INVALIDATE_EVENT, refresh);
    return () => {
      controller.abort();
      unsubscribe();
      window.removeEventListener(BOTS_INVALIDATE_EVENT, refresh);
    };
  }, [enabled, threadId]);

  if (!enabled || !draft) return null;
  return (
    <div className="chat-rp-notice" role="status">
      <span className="chat-activation-preview" dir="auto" title={draft.text}>{draft.text}</span>
      <Btn quiet disabled={disabled} onClick={() => onLoad(draft.text, draft.id)}>载入激活草稿</Btn>
    </div>
  );
}

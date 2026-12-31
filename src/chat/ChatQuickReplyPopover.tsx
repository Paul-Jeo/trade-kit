import {useEffect, useRef, useState, type FormEvent, type RefObject} from 'react';
import {PencilSimple, Plus, Trash} from '@phosphor-icons/react';
import {Btn, isImeComposing, preventImeSubmit} from '../shared/ui';
import {
  MAX_QUICK_REPLIES,
  MAX_QUICK_REPLY_CONTENT_LENGTH,
  MAX_QUICK_REPLY_TITLE_LENGTH,
  type ChatQuickReply,
} from './chat-prefs';

export interface ChatQuickReplyPopoverProps {
  open: boolean;
  threadId: string | null;
  triggerRef: RefObject<HTMLButtonElement | null>;
  platformLabel: string;
  quickReplies: readonly ChatQuickReply[];
  quickReplyError: string;
  canShowFillAction: boolean;
  canFillQuickReplyTarget: boolean;
  activeFill: {kind: 'suggestion' | 'quickReply'; key: string} | null;
  copiedFieldKey: string;
  addingReply: boolean;
  newReplyTitle: string;
  newReplyContent: string;
  onClose: () => void;
  onSetAddingReply: (open: boolean) => void;
  onSetNewReplyTitle: (val: string) => void;
  onSetNewReplyContent: (val: string) => void;
  onClearQuickReplyError: () => void;
  onAddQuickReplySubmit: (e: FormEvent<HTMLFormElement>) => void;
  onUpdateQuickReply: (id: string, input: {title: string; content: string}) => boolean;
  onDeleteQuickReply: (id: string) => void;
  onFillReply: (reply: ChatQuickReply) => void;
  onCopyField: (fieldKey: string, text: string, label: string) => void;
}

export function ChatQuickReplyPopover({
  open,
  threadId,
  triggerRef,
  platformLabel,
  quickReplies,
  quickReplyError,
  canShowFillAction,
  canFillQuickReplyTarget,
  activeFill,
  copiedFieldKey,
  addingReply,
  newReplyTitle,
  newReplyContent,
  onClose,
  onSetAddingReply,
  onSetNewReplyTitle,
  onSetNewReplyContent,
  onClearQuickReplyError,
  onAddQuickReplySubmit,
  onUpdateQuickReply,
  onDeleteQuickReply,
  onFillReply,
  onCopyField,
}: ChatQuickReplyPopoverProps) {
  const [editReply, setEditReply] = useState<{id: string; title: string; content: string} | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const clearQuickReplyErrorRef = useRef(onClearQuickReplyError);
  clearQuickReplyErrorRef.current = onClearQuickReplyError;

  useEffect(() => {
    setEditReply(null);
  }, [threadId]);

  useEffect(() => {
    if (!open) setEditReply(null);
  }, [open]);

  useEffect(() => {
    if (editReply && !quickReplies.some(item => item.id === editReply.id)) {
      setEditReply(null);
    }
  }, [quickReplies, editReply]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      onCloseRef.current();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      if (editReply !== null) {
        event.preventDefault();
        event.stopPropagation();
        setEditReply(null);
        clearQuickReplyErrorRef.current();
        return;
      }
      if (addingReply) {
        event.preventDefault();
        event.stopPropagation();
        onSetAddingReply(false);
        clearQuickReplyErrorRef.current();
        return;
      }
      onCloseRef.current();
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, triggerRef, editReply, addingReply, onSetAddingReply]);

  if (!open) return null;

  function startEditQuickReply(reply: ChatQuickReply) {
    if (addingReply) onSetAddingReply(false);
    onClearQuickReplyError();
    setEditReply({id: reply.id, title: reply.title, content: reply.content});
  }

  function cancelEditQuickReply() {
    setEditReply(null);
    onClearQuickReplyError();
  }

  function submitEditQuickReply(reply: ChatQuickReply) {
    if (!editReply || editReply.id !== reply.id) return;
    const title = editReply.title.trim().slice(0, MAX_QUICK_REPLY_TITLE_LENGTH);
    const content = editReply.content.trim().slice(0, MAX_QUICK_REPLY_CONTENT_LENGTH);
    if (!title || !content || (title === reply.title && content === reply.content)) return;
    if (onUpdateQuickReply(reply.id, {title, content})) setEditReply(null);
  }

  return (
    <div
      ref={popoverRef}
      className="chat-qr-popover"
      role="dialog"
      aria-label="快捷话术"
    >
      <div className="chat-qr-popover-head">
        <strong>快捷话术</strong>
        <span className="chat-rp-subcount">{quickReplies.length} 条</span>
      </div>
      {quickReplyError && (
        <div className="chat-rp-alert" role="alert">
          <span>{quickReplyError}</span>
        </div>
      )}
      <div className="chat-qr-popover-list">
        {quickReplies.length === 0 ? (
          <p className="chat-rp-empty-line">暂无快捷话术</p>
        ) : (
          <ul className="chat-rp-qr-list">
            {quickReplies.map(reply => {
              const isEditing = editReply?.id === reply.id;
              const copied = copiedFieldKey === `qr:${reply.id}`;
              const filling = activeFill?.kind === 'quickReply' && activeFill.key === reply.id;
              const trimmedTitle = isEditing ? editReply.title.trim().slice(0, MAX_QUICK_REPLY_TITLE_LENGTH) : '';
              const trimmedContent = isEditing ? editReply.content.trim().slice(0, MAX_QUICK_REPLY_CONTENT_LENGTH) : '';
              const canSaveEdit = Boolean(
                isEditing && trimmedTitle && trimmedContent &&
                (trimmedTitle !== reply.title || trimmedContent !== reply.content),
              );
              return (
                <li key={reply.id} className="chat-rp-qr-item">
                  {isEditing ? (
                    <form
                      className="chat-rp-qr-form is-inline"
                      onSubmit={e => {
                        e.preventDefault();
                        submitEditQuickReply(reply);
                      }}
                    >
                      <div className="chat-rp-field">
                        <input
                          type="text"
                          required
                          maxLength={MAX_QUICK_REPLY_TITLE_LENGTH}
                          autoFocus
                          autoComplete="off"
                          aria-label="快捷话术标题"
                          placeholder="话术标题"
                          value={editReply.title}
                          onChange={e => setEditReply(prev => (prev ? {...prev, title: e.target.value} : prev))}
                          onKeyDown={preventImeSubmit}
                        />
                      </div>
                      <div className="chat-rp-field">
                        <textarea
                          rows={2}
                          required
                          maxLength={MAX_QUICK_REPLY_CONTENT_LENGTH}
                          aria-label="快捷话术正文"
                          placeholder="输入常用回复内容…"
                          value={editReply.content}
                          onChange={e => setEditReply(prev => (prev ? {...prev, content: e.target.value} : prev))}
                          onKeyDown={e => {
                            if (isImeComposing(e)) return;
                            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                              e.preventDefault();
                              submitEditQuickReply(reply);
                            }
                          }}
                        />
                      </div>
                      <div className="chat-rp-form-actions">
                        <Btn quiet onClick={cancelEditQuickReply}>取消</Btn>
                        <Btn type="submit" className="chat-rp-outline-btn" disabled={!canSaveEdit}>保存</Btn>
                      </div>
                    </form>
                  ) : (
                    <>
                      <div className="chat-rp-qr-top">
                        <strong
                          className="chat-rp-qr-title"
                          title={reply.title}
                          onDoubleClick={() => startEditQuickReply(reply)}
                        >
                          {reply.title}
                        </strong>
                        <div className="chat-rp-qr-actions">
                          {canShowFillAction && (
                            <button
                              type="button"
                              className="chat-rp-mini-btn"
                              disabled={Boolean(activeFill) || !canFillQuickReplyTarget}
                              title={!canFillQuickReplyTarget ? `请先在左侧选择 ${platformLabel} 对话` : undefined}
                              onClick={() => onFillReply(reply)}
                            >
                              {filling ? '填入中…' : '填入'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="chat-rp-mini-btn"
                            onClick={() => onCopyField(`qr:${reply.id}`, reply.content, '话术')}
                          >
                            {copied ? '已复制' : '复制'}
                          </button>
                          <button
                            type="button"
                            className="icon-btn chat-rp-qr-edit"
                            aria-label={`编辑话术 ${reply.title}`}
                            title="编辑"
                            onClick={() => startEditQuickReply(reply)}
                          >
                            <PencilSimple size={13} aria-hidden/>
                          </button>
                          <button
                            type="button"
                            className="icon-btn chat-rp-qr-del"
                            aria-label={`删除话术 ${reply.title}`}
                            title="删除"
                            onClick={() => {
                              if (editReply?.id === reply.id) cancelEditQuickReply();
                              onDeleteQuickReply(reply.id);
                            }}
                          >
                            <Trash size={13} aria-hidden/>
                          </button>
                        </div>
                      </div>
                      <p className="chat-rp-qr-preview" onDoubleClick={() => startEditQuickReply(reply)}>
                        {reply.content}
                      </p>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {addingReply ? (
          <form className="chat-rp-qr-form" onSubmit={onAddQuickReplySubmit}>
            <label className="chat-rp-field">
              <span>标题</span>
              <input
                type="text"
                required
                maxLength={MAX_QUICK_REPLY_TITLE_LENGTH}
                value={newReplyTitle}
                onChange={e => onSetNewReplyTitle(e.target.value)}
                onKeyDown={preventImeSubmit}
                placeholder="如：确认付款方式"
                autoComplete="off"
              />
            </label>
            <label className="chat-rp-field">
              <span>内容</span>
              <textarea
                rows={2}
                required
                maxLength={MAX_QUICK_REPLY_CONTENT_LENGTH}
                value={newReplyContent}
                onChange={e => onSetNewReplyContent(e.target.value)}
                placeholder="输入常用回复内容…"
              />
            </label>
            <div className="chat-rp-form-actions">
              <Btn
                quiet
                onClick={() => {
                  onSetAddingReply(false);
                  onSetNewReplyTitle('');
                  onSetNewReplyContent('');
                  onClearQuickReplyError();
                }}
              >
                取消
              </Btn>
              <Btn
                type="submit"
                className="chat-rp-outline-btn"
                disabled={!newReplyTitle.trim() || !newReplyContent.trim()}
              >
                保存话术
              </Btn>
            </div>
          </form>
        ) : (
          quickReplies.length < MAX_QUICK_REPLIES && (
            <button
              type="button"
              className="chat-rp-add-qr-btn"
              onClick={() => {
                if (editReply !== null) cancelEditQuickReply();
                onSetAddingReply(true);
              }}
            >
              <Plus size={13} aria-hidden/>
              <span>新增话术</span>
            </button>
          )
        )}
      </div>
    </div>
  );
}

import type {FormEvent, RefObject} from 'react';
import {Plus, Trash} from '@phosphor-icons/react';
import {Btn} from '../shared/ui';
import {
  MAX_QUICK_REPLIES,
  MAX_QUICK_REPLY_CONTENT_LENGTH,
  MAX_QUICK_REPLY_TITLE_LENGTH,
  type ChatQuickReply,
} from './chat-prefs';

export function ChatQuickRepliesPopover({
  popoverRef,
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
  onSetAddingReply,
  onSetNewReplyTitle,
  onSetNewReplyContent,
  onClearQuickReplyError,
  onAddQuickReplySubmit,
  onDeleteQuickReply,
  onFillReply,
  onCopyField,
}: {
  popoverRef: RefObject<HTMLDivElement | null>;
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
  onSetAddingReply: (open: boolean) => void;
  onSetNewReplyTitle: (val: string) => void;
  onSetNewReplyContent: (val: string) => void;
  onClearQuickReplyError: () => void;
  onAddQuickReplySubmit: (e: FormEvent<HTMLFormElement>) => void;
  onDeleteQuickReply: (id: string) => void;
  onFillReply: (reply: ChatQuickReply) => void;
  onCopyField: (fieldKey: string, text: string, label: string) => void;
}) {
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
              const copied = copiedFieldKey === `qr:${reply.id}`;
              const filling = activeFill?.kind === 'quickReply' && activeFill.key === reply.id;
              return (
                <li key={reply.id} className="chat-rp-qr-item">
                  <div className="chat-rp-qr-top">
                    <strong className="chat-rp-qr-title" title={reply.title}>{reply.title}</strong>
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
                        className="icon-btn chat-rp-qr-del"
                        aria-label={`删除话术 ${reply.title}`}
                        title="删除"
                        onClick={() => onDeleteQuickReply(reply.id)}
                      >
                        <Trash size={13} aria-hidden="true"/>
                      </button>
                    </div>
                  </div>
                  <p className="chat-rp-qr-preview">{reply.content}</p>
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
                name="quickReplyTitle"
                required
                maxLength={MAX_QUICK_REPLY_TITLE_LENGTH}
                value={newReplyTitle}
                onChange={e => onSetNewReplyTitle(e.target.value)}
                placeholder="如：确认付款方式…"
                autoComplete="off"
              />
            </label>
            <label className="chat-rp-field">
              <span>内容</span>
              <textarea
                name="quickReplyContent"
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
              onClick={() => onSetAddingReply(true)}
            >
              <Plus size={13} aria-hidden="true"/>
              <span>新增话术</span>
            </button>
          )
        )}
      </div>
    </div>
  );
}

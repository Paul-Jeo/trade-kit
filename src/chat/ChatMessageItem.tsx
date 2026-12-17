import {
  Clock,
  DownloadSimple,
  FileArrowDown,
  FilePdf,
  SpeakerHigh,
  VideoCamera,
  WarningCircle,
} from '@phosphor-icons/react';
import type {ChatMediaItem, ChatMessage} from '../chat-types';
import {
  canTranslateMessage,
  formatFileSize,
  formatMessageTime,
  isInlineImageMedia,
  mediaDownloadUrl,
  mediaStatusLabel,
  messageEditLabel,
} from './chat-utils';

function attachmentIcon(mime: string) {
  const lower = mime.toLowerCase();
  if (lower.includes('pdf')) return <FilePdf size={18} aria-hidden/>;
  if (lower.startsWith('audio/')) return <SpeakerHigh size={18} aria-hidden/>;
  if (lower.startsWith('video/')) return <VideoCamera size={18} aria-hidden/>;
  return <FileArrowDown size={18} aria-hidden/>;
}

export function ChatMessageItem({
  message,
  showTranslations,
  translating,
  translateError,
  onTranslate,
  onPreviewImage,
}: {
  message: ChatMessage;
  showTranslations: boolean;
  translating: boolean;
  translateError: string;
  onTranslate: (message: ChatMessage, force: boolean) => void;
  onPreviewImage: (item: ChatMediaItem) => void;
}) {
  const isOut = message.direction === 'out';
  const isDeleted = !!message.deletedAt;
  const editLabel = messageEditLabel(message);
  const hasBody = !!message.bodyText.trim();
  const hasTranslation = !!message.translatedText.trim();
  const hasMedia = message.media.length > 0;
  const translatable = canTranslateMessage(message);
  const showAction = translatable && (!hasTranslation || showTranslations);

  return (
    <li className={`chat-msg-row ${isOut ? 'is-out' : 'is-in'}`}>
      <article className={`chat-bubble ${isOut ? 'is-out' : 'is-in'}${isDeleted ? ' is-deleted' : ''}`}>
        {isDeleted && (
          <div className="chat-msg-deleted-bar">
            <span>{isOut ? '已撤回' : '对方已撤回'}</span>
            {hasBody && <span className="chat-msg-archived-note">原文已留存</span>}
          </div>
        )}

        {hasBody ? (
          <div className="chat-msg-body pre-wrap">{message.bodyText}</div>
        ) : !hasMedia && !isDeleted ? (
          <div className="chat-msg-body is-empty">无文字内容</div>
        ) : null}

        {hasTranslation && showTranslations && (
          <div className="chat-msg-translation pre-wrap">{message.translatedText}</div>
        )}

        {hasMedia && (
          <div className="chat-msg-media-list">
            {message.media.map(item => {
              if (item.status === 'uploaded' && isInlineImageMedia(item)) {
                const url = mediaDownloadUrl(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="chat-media-thumb"
                    onClick={() => onPreviewImage(item)}
                    aria-label={item.filename ? `预览图片 ${item.filename}` : '预览图片'}
                  >
                    <img src={url} alt={item.filename || '聊天图片'} loading="lazy"/>
                  </button>
                );
              }

              if (item.status === 'uploaded') {
                const url = mediaDownloadUrl(item.id);
                const mime = item.detectedMime || item.clientMime;
                return (
                  <a
                    key={item.id}
                    className="chat-media-file"
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <span className="chat-media-file-icon">{attachmentIcon(mime)}</span>
                    <span className="chat-media-file-info">
                      <strong title={item.filename || '附件'}>{item.filename || '附件'}</strong>
                      <small>{formatFileSize(item.sizeBytes)}</small>
                    </span>
                    <DownloadSimple size={15} className="chat-media-file-action" aria-hidden/>
                  </a>
                );
              }

              const statusText = mediaStatusLabel(item.status);
              return (
                <div key={item.id} className={`chat-media-unavailable is-${item.status}`}>
                  <span className="chat-media-file-icon">
                    {item.status === 'pending' ? <Clock size={16} aria-hidden/> : <WarningCircle size={16} aria-hidden/>}
                  </span>
                  <span className="chat-media-file-info">
                    <strong title={item.filename || '附件'}>{item.filename || '附件'}</strong>
                    <small>
                      {item.sizeBytes > 0 ? `${formatFileSize(item.sizeBytes)} · ${statusText}` : statusText}
                    </small>
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {translateError && (
          <div className="chat-msg-translate-error" role="alert">
            <span>{translateError}</span>
            <button
              type="button"
              className="chat-msg-action-btn is-retry"
              disabled={translating}
              onClick={() => onTranslate(message, hasTranslation)}
            >
              重试
            </button>
          </div>
        )}

        <footer className="chat-msg-meta">
          {showAction && (
            <button
              type="button"
              className="chat-msg-action-btn"
              disabled={translating}
              aria-busy={translating || undefined}
              onClick={() => onTranslate(message, hasTranslation)}
            >
              {translating ? '翻译中…' : hasTranslation ? '重译' : '译成中文'}
            </button>
          )}
          <span className="chat-msg-meta-right">
            <time dateTime={message.sentAt}>{formatMessageTime(message.sentAt)}</time>
            {message.msgType === 'automated_greeting_message' && <span>自动欢迎语</span>}
            {editLabel && <span>{editLabel}</span>}
          </span>
        </footer>
      </article>
    </li>
  );
}

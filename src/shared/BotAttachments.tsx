import {useEffect, useRef, useState, type ClipboardEvent, type DragEvent} from 'react';
import {Paperclip, X} from '@phosphor-icons/react';
import {BOT_FILE_EXTENSIONS, MAX_BOT_ATTACHMENTS, limitBotImages} from '../bot-attachments.ts';
import type {BotChatAttachmentInput} from '../bot-desktop-bridge.ts';
import type {BotChatAttachmentMeta} from '../bot-types.ts';
import {botDesktopClient, probeBotDesktopBridge} from './bot-desktop-client';
import {clipboardFiles, readBrowserFileAttachment} from './bot-attachment-files';
import {Btn, IconBtn} from './ui';

function formatFileSizeShort(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const mb = bytes >= 1024 * 1024;
  return `${Number((bytes / (mb ? 1024 ** 2 : 1024)).toFixed(1))} ${mb ? 'MB' : 'KB'}`;
}

export function BotMessageAttachments({items}: {items?: BotChatAttachmentMeta[]}) {
  if (!items?.length) return null;
  return (
    <div className="bots-msg-attachments">
      {items.map((item, index) => (
        <span key={index} className="bots-msg-att-chip">
          <Paperclip size={12} aria-hidden/>
          <span>{item.name}{item.parseNotice && <small className="bots-att-note">{item.parseNotice}</small>}</span>
        </span>
      ))}
    </div>
  );
}

export function useBotAttachments(
  scope: string,
  items: BotChatAttachmentInput[],
  onChange: (next: BotChatAttachmentInput[]) => void,
  disabled = false,
) {
  const picker = useRef<HTMLInputElement>(null);
  const depth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [reading, setReading] = useState(false);
  const [failure, setFailure] = useState<{message: string; files?: File[]} | null>(null);
  const request = useRef<symbol | null>(null);
  useEffect(() => {
    setFailure(null);
    setReading(false);
    depth.current = 0;
    setDragging(false);
    return () => { request.current = null; };
  }, [scope]);

  const native = probeBotDesktopBridge();
  const prepared = limitBotImages(items, !native);
  const add = async (files?: File[]) => {
    if (request.current || disabled || files?.length === 0) return;
    const token = Symbol();
    request.current = token;
    setReading(true);
    setFailure(null);
    try {
      const tooMany = '每条消息最多添加 6 个附件，请移除部分附件后重试。';
      if (files && files.length > MAX_BOT_ATTACHMENTS) throw new Error(tooMany);
      const merged = [...items];
      const append = (item: BotChatAttachmentInput) => {
        if (merged.some(other => item.path && other.path ? item.path === other.path :
          item.name === other.name && item.size === other.size && item.dataUrl === other.dataUrl &&
          item.textExcerpt === other.textExcerpt && item.pageImages?.[0]?.dataUrl === other.pageImages?.[0]?.dataUrl)) return;
        if (merged.length >= MAX_BOT_ATTACHMENTS) throw new Error(tooMany);
        merged.push(item);
      };
      const paths: string[] = [];
      for (const file of files ?? []) {
        if (request.current !== token) return;
        const path = native && botDesktopClient.getPathForFile(file);
        if (path) paths.push(path);
        else append(await readBrowserFileAttachment(file));
      }
      if (request.current !== token) return;
      if (!files || paths.length) {
        const result = files ? await botDesktopClient.readChatAttachments(paths) : await botDesktopClient.pickChatAttachments();
        if (!result.ok) throw new Error(result.error || '读取附件失败，请重试。');
        result.attachments.forEach(append);
      }
      if (request.current === token && merged.length > items.length) onChange(merged);
    } catch (error) {
      if (request.current === token) setFailure({files, message:
        error instanceof Error && !(error instanceof TypeError || error instanceof DOMException)
          ? error.message : '读取附件失败，请检查网络和文件后重试。'});
    } finally {
      if (request.current === token) {
        request.current = null;
        setReading(false);
      }
    }
  };

  const capture = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes('Files')) return false;
    event.preventDefault();
    event.stopPropagation();
    return !disabled && !reading;
  };
  const dropHandlers = {
    onDragEnter(event: DragEvent) {
      if (capture(event) && ++depth.current === 1) setDragging(true);
    },
    onDragOver(event: DragEvent) {
      if (capture(event)) event.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave(event: DragEvent) {
      if (!capture(event)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (!depth.current) setDragging(false);
    },
    onDrop(event: DragEvent) {
      depth.current = 0;
      setDragging(false);
      if (capture(event)) void add(Array.from(event.dataTransfer.files));
    },
  };

  return {
    prepared, reading, dragging, dropHandlers,
    onPaste(event: ClipboardEvent) {
      const files = clipboardFiles(event.clipboardData);
      if (!files.length) return;
      event.preventDefault();
      void add(files);
    },
    button: (
      <IconBtn label="添加附件" className="bots-composer-icon-btn" disabled={disabled || reading}
        onClick={() => native?.pickChatAttachments ? void add() : picker.current?.click()}>
        <Paperclip size={15} aria-hidden/>
      </IconBtn>
    ),
    tray: <>
      <input ref={picker} aria-label="选择附件" type="file" multiple hidden
        accept={[...BOT_FILE_EXTENSIONS, 'text/*'].join(',')}
        onChange={event => {
          void add(Array.from(event.target.files ?? []));
          event.target.value = '';
        }}/>
      {reading && <div className="bots-att-note" role="status">正在读取附件…</div>}
      {failure && <div className="bots-att-note" role="alert">
        {failure.message}
        <Btn quiet onClick={() => void add(failure.files)}>重试</Btn>
        <Btn quiet onClick={() => setFailure(null)}>关闭</Btn>
      </div>}
      {prepared.length > 0 && <div className="bots-composer-attachments" role="group" aria-label="待发送附件" aria-live="polite">
        {prepared.map((att, index) => (
          <span key={index} className="bots-att-chip">
            {att.dataUrl ? <img src={att.dataUrl} alt="" width={20} height={20} className="bots-att-thumb"/>
              : <Paperclip size={12} aria-hidden/>}
            <span className="bots-att-detail">
              <span className="bots-att-name" title={att.name}>{att.name}</span>
              {att.parseNotice && <small className="bots-att-note">{att.parseNotice}</small>}
            </span>
            <span className="bots-att-size bot-tabular">{formatFileSizeShort(att.size)}</span>
            <button type="button" className="bots-att-remove" disabled={reading} aria-label={`移除 ${att.name}`}
              onClick={() => onChange(items.filter((_, i) => i !== index))}>
              <X size={12} aria-hidden/>
            </button>
          </span>
        ))}
      </div>}
    </>,
  };
}

import {Paperclip, X} from '@phosphor-icons/react';
import type {BotChatAttachmentInput} from '../bot-desktop-bridge';

const MAX_TEXT_ATTACHMENT_CHARS = 16_384;

function formatFileSizeShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
}

export async function readBrowserFileAttachment(file: File): Promise<BotChatAttachmentInput> {
  if (file.size > 4 * 1024 * 1024) throw new Error('每个附件不能超过 4 MB。');
  const mimeType = file.type || 'application/octet-stream';
  const image = /^image\/(png|jpeg|webp)$/i.test(mimeType);
  if (!image && !mimeType.startsWith('text/') &&
    !/\.(txt|md|csv|json|xml|ya?ml|log|ts|tsx|js|jsx|py|sql)$/i.test(file.name)) {
    throw new Error('仅支持 PNG、JPG、WebP 和文本文档。');
  }
  const content = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reader.onabort = () => reject(new Error('附件读取失败，请重新选择。'));
    if (image) reader.readAsDataURL(file);
    else reader.readAsText(file.slice(0, MAX_TEXT_ATTACHMENT_CHARS * 4));
  });
  return {
    name: file.name || 'clipboard-image.png', mimeType, size: file.size,
    ...(image ? {dataUrl: content} : {textExcerpt: content.slice(0, MAX_TEXT_ATTACHMENT_CHARS)}),
  };
}

export function clipboardFiles(data: DataTransfer) {
  const pastedFiles: File[] = [];
  const seen = new Set<string>();
  const pushFile = (file: File | null) => {
    if (!file) return;
    const key = `${file.name}:${file.size}:${file.type}`;
    if (seen.has(key)) return;
    seen.add(key);
    pastedFiles.push(file);
  };
  for (const file of Array.from(data.files ?? [])) {
    pushFile(file);
  }
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === 'file') pushFile(item.getAsFile());
  }
  return pastedFiles;
}

export function BotAttachments({items, onChange}: {
  items: BotChatAttachmentInput[];
  onChange: (items: BotChatAttachmentInput[]) => void;
}) {
  if (!items.length) return null;
  return (
    <div className="bots-composer-attachments" aria-label="待发送附件">
      {items.map((att, idx) => (
        <span key={`${att.name}-${idx}`} className="bots-att-chip">
          {att.dataUrl ? (
            <img src={att.dataUrl} alt={att.name} width={20} height={20} className="bots-att-thumb"/>
          ) : (
            <Paperclip size={12} aria-hidden="true"/>
          )}
          <span className="bots-att-name">{att.name}</span>
          {att.size > 0 && (
            <span className="bots-att-size bot-tabular">{formatFileSizeShort(att.size)}</span>
          )}
          <button
            type="button"
            className="bots-att-remove"
            aria-label={`移除 ${att.name}`}
            onClick={() =>
              onChange(items.filter((_, i) => i !== idx))
            }
          >
            <X size={11} aria-hidden="true"/>
          </button>
        </span>
      ))}
    </div>
  );
}

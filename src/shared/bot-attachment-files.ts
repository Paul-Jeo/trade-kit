import {
  BOT_FILE_TOO_LARGE, BOT_IMAGE_TYPES, MAX_BOT_FILE_BYTES, MAX_BOT_IMAGE_BYTES,
  botFileFormat, botFileHeaders, botTextExcerpt,
} from '../bot-attachments.ts';
import type {BotChatAttachmentInput} from '../bot-desktop-bridge.ts';

export async function readBrowserFileAttachment(file: File): Promise<BotChatAttachmentInput> {
  const {ext, mimeType} = botFileFormat(file.name, file.type);
  const name = file.name || 'clipboard' + ext;
  if (file.size > MAX_BOT_FILE_BYTES) throw new Error(BOT_FILE_TOO_LARGE);
  if (BOT_IMAGE_TYPES[ext] && file.size <= MAX_BOT_IMAGE_BYTES) {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reader.onabort = () => reject(new Error('图片读取失败，请重新选择。'));
      reader.readAsDataURL(file.slice(0, file.size, mimeType));
    });
    return {name, mimeType, size: file.size, dataUrl};
  }
  if (ext === '.txt') {
    const text = await file.slice(0, 65536).text();
    return {name, mimeType, size: file.size, ...botTextExcerpt(text)};
  }
  const response = await fetch('/api/bots/attachments/parse', {
    method: 'POST', credentials: 'same-origin', redirect: 'error', headers: botFileHeaders(name, mimeType),
    body: file, signal: AbortSignal.timeout(65_000),
  });
  const parsed = await response.json();
  if (!response.ok || !parsed?.name) throw new Error(parsed?.error || '附件解析失败，请重试。');
  return parsed;
}

export function clipboardFiles(data: DataTransfer) {
  const files = Array.from(data.files ?? []);
  if (files.length) return files;
  return Array.from(data.items ?? []).flatMap(item => {
    const file = item.kind === 'file' && item.getAsFile();
    return file ? [file] : [];
  });
}

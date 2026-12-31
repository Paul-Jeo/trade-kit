import type {BotChatAttachmentInput} from './bot-desktop-bridge.ts';

export const MAX_BOT_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_BOT_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_BOT_ATTACHMENTS = 6;
export const BOT_FILE_TOO_LARGE = '每个附件不能超过 16 MB';
export const LEGACY_OFFICE_NOTICE = '暂不支持旧版 .doc/.xls，请另存为 .docx/.xlsx 后上传';
export const BOT_IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
};
const documents: Record<string, string> = {
  '.pdf': 'application/pdf', '.csv': 'text/csv', '.tsv': 'text/tab-separated-values',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.heic': 'image/heic', '.heif': 'image/heif',
};
const textTypes = ['.txt', '.md', '.json', '.xml', '.yaml', '.yml', '.log', '.ts', '.tsx', '.js', '.jsx', '.py', '.sql'];
export const BOT_FILE_EXTENSIONS = [...Object.keys(documents), ...Object.keys(BOT_IMAGE_TYPES), ...textTypes];

export function botFileFormat(name: string, type = '') {
  const ext = /\.[^.]+$/.exec(name.toLowerCase())?.[0] ?? '';
  if (ext === '.doc' || ext === '.xls') throw new Error(LEGACY_OFFICE_NOTICE);
  if (documents[ext]) return {ext, mimeType: documents[ext]};
  const image = BOT_IMAGE_TYPES[ext] ? ext : Object.keys(BOT_IMAGE_TYPES).find(key => BOT_IMAGE_TYPES[key] === type);
  if (image) return {ext: image, mimeType: BOT_IMAGE_TYPES[image]};
  if (textTypes.includes(ext) || type.startsWith('text/')) return {ext: '.txt', mimeType: 'text/plain'};
  throw new Error('请选择 PDF、XLSX、CSV、TSV、DOCX、HEIC、HEIF、PNG、JPG、WebP 或文本文档');
}

export function botFileHeaders(name: string, mimeType: string) {
  return {'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-file-type': mimeType};
}

export function botTextExcerpt(text: string) {
  return {textExcerpt: text.slice(0, 16_384), ...(text.length > 16_384 && {parseNotice: '仅读取前 16,384 字'})};
}

export function attachmentMeta({name, size, mimeType, parseNotice}: BotChatAttachmentInput) {
  return {name, size, mimeType, ...(parseNotice && {parseNotice})};
}

export const WEB_SCAN_NOTICE = '网页本机助手仅接收文字摘录，未发送扫描页图片，请在桌面端查看图片';

export function limitBotImages(items: readonly BotChatAttachmentInput[], web = false) {
  let remaining = MAX_BOT_ATTACHMENTS - items.filter(item => item.dataUrl).length;
  return items.map(item => {
    if (!item.pageImages?.length) return item;
    const pageImages = item.pageImages.slice(0, web ? 0 : Math.max(0, remaining));
    remaining -= pageImages.length;
    if (pageImages.length === item.pageImages.length) return item;
    const reason = web ? WEB_SCAN_NOTICE : `每轮最多 6 张图，本文件仅发送 ${pageImages.length} 页图片`;
    return {...item, pageImages, parseNotice: [item.parseNotice, reason].filter(Boolean).join('，')};
  });
}

export function expandBotImages(items: readonly BotChatAttachmentInput[]): BotChatAttachmentInput[] {
  return limitBotImages(items).flatMap(({pageImages = [], ...item}) => [
    item, ...pageImages.map(({name, size, mimeType, dataUrl}) => ({name, size, mimeType, dataUrl})),
  ]);
}

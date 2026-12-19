import {
  KB_FORBIDDEN_PATH_PATTERN,
  KB_MAX_BINARY_FILE_BYTES,
  KB_SAFE_IMPORT_BATCH_BYTES,
  type KbImportFilePayload,
} from '../kb-types.ts';

export const MAX_BINARY_UPLOAD_BYTES = KB_MAX_BINARY_FILE_BYTES;
export const MAX_IMPORT_BATCH_BYTES = KB_SAFE_IMPORT_BATCH_BYTES;
export const MAX_TEXT_READ_BYTES = 2 * 1024 * 1024;
export const MAX_TEXT_CHARS = 200_000;
const HASH_SAMPLE_BYTES = 256 * 1024;

export type ScannedFileKind = 'table' | 'document' | 'asset' | 'skipped';

export interface FileLike {
  name: string;
  size: number;
  type: string;
  webkitRelativePath?: string;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
  slice?(start?: number, end?: number, contentType?: string): Blob | FileLike;
}

export interface FileLikeInput {
  file: FileLike;
  relativePath?: string;
}

export interface FileClassification {
  kind: ScannedFileKind;
  skipReason?: string;
  forbidden: boolean;
  forbiddenReason?: string;
  assetOnly: boolean;
  oversized: boolean;
  truncatedWarning?: string;
}

export interface ScannedFileCandidate extends FileClassification {
  id: string;
  relativePath: string;
  filename: string;
  mime: string;
  sizeBytes: number;
  selected: boolean;
  file: FileLike;
}

const SKIPPED_DIR_SEGMENTS = new Set([
  '.git',
  'node_modules',
  '__macosx',
  '.svn',
  '.hg',
  '.idea',
  '.vscode',
  '.claude',
  '.agents',
  '.orca',
  '.specify',
]);

const SKIPPED_FILENAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

const ARCHIVE_AND_BINARY_SKIP_EXTS = new Set([
  '.zip',
  '.rar',
  '.7z',
  '.tar',
  '.gz',
  '.tgz',
  '.bz2',
  '.xz',
  '.dmg',
  '.iso',
  '.exe',
  '.msi',
  '.dll',
  '.so',
  '.dylib',
  '.pkg',
  '.apk',
]);

const TABLE_TEXT_EXTS = new Set(['.csv', '.tsv']);
const TABLE_BINARY_EXTS = new Set(['.xlsx', '.xls', '.xlsm']);
const DOC_TEXT_EXTS = new Set(['.md', '.markdown', '.txt', '.htm', '.html']);
const DOC_BINARY_EXTS = new Set(['.docx', '.doc', '.pdf', '.rtf']);

const ASSET_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.svg',
  '.bmp',
  '.tif',
  '.tiff',
  '.heic',
  '.avif',
  '.mp4',
  '.mov',
  '.avi',
  '.mkv',
  '.webm',
  '.m4v',
  '.mp3',
  '.wav',
  '.m4a',
  '.pptx',
  '.ppt',
  '.key',
  '.ai',
  '.psd',
  '.eps',
  '.cdr',
]);

const ARCHIVE_PATH_PATTERN = /(历史群聊与归档|历史群聊|归档目录|旧版归档)/i;
const ARCHIVE_SEGMENT_EXACT = new Set(['归档', 'archive', 'archives', 'archived', 'old-archive', 'chat-archive']);

const FORBIDDEN_PATH_PATTERN = KB_FORBIDDEN_PATH_PATTERN;

export function normalizeRelativePath(raw: string | undefined, fallbackName: string): string {
  const source = (raw && raw.trim() ? raw : fallbackName).replaceAll('\\', '/').trim();
  const segments = source
    .split('/')
    .map(part => part.trim())
    .filter(part => part && part !== '.' && part !== '..');
  return segments.length ? segments.join('/') : fallbackName.trim() || '未命名文件';
}

function fileExtension(filename: string): string {
  const base = filename.trim();
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot).toLowerCase();
}

export function detectForbiddenReason(relativePath: string): string | null {
  if (FORBIDDEN_PATH_PATTERN.test(relativePath)) {
    return '路径含“禁用 / 仅内部留档”标记，将标为禁用外发';
  }
  return null;
}

export function detectSkipReason(relativePath: string, sizeBytes?: number): string | null {
  const segments = relativePath.split('/').filter(Boolean);
  const filename = segments[segments.length - 1] ?? relativePath;
  const lowerFilename = filename.toLowerCase();

  for (const segment of segments.slice(0, -1)) {
    const lowerSeg = segment.toLowerCase();
    if (SKIPPED_DIR_SEGMENTS.has(lowerSeg)) {
      return `系统或开发目录（${segment}），默认跳过`;
    }
    if (ARCHIVE_PATH_PATTERN.test(segment) || ARCHIVE_SEGMENT_EXACT.has(lowerSeg)) {
      return `历史归档目录（${segment}），默认跳过`;
    }
  }

  if (ARCHIVE_PATH_PATTERN.test(filename)) {
    return '历史归档文件，默认跳过';
  }

  if (SKIPPED_FILENAMES.has(lowerFilename) || filename.startsWith('~$') || filename.startsWith('.')) {
    return '系统隐藏或临时文件，默认跳过';
  }

  const ext = fileExtension(filename);
  if (ARCHIVE_AND_BINARY_SKIP_EXTS.has(ext)) {
    return `压缩包或安装包（${ext}），默认跳过`;
  }

  if (sizeBytes !== undefined && sizeBytes <= 0) {
    return '空文件，默认跳过';
  }

  return null;
}

export function isTextReadableExtension(filename: string): boolean {
  const ext = fileExtension(filename);
  return TABLE_TEXT_EXTS.has(ext) || DOC_TEXT_EXTS.has(ext);
}

export function classifyFilePath(relativePath: string, sizeBytes: number): FileClassification {
  const normalized = normalizeRelativePath(relativePath, relativePath);
  const filename = normalized.split('/').pop() ?? normalized;
  const ext = fileExtension(filename);
  const forbiddenReason = detectForbiddenReason(normalized);
  const forbidden = forbiddenReason !== null;

  const skipReason = detectSkipReason(normalized, sizeBytes);
  if (skipReason) {
    return {
      kind: 'skipped',
      skipReason,
      forbidden,
      ...(forbiddenReason ? {forbiddenReason} : {}),
      assetOnly: false,
      oversized: false,
    };
  }

  if (TABLE_TEXT_EXTS.has(ext)) {
    const oversized = sizeBytes > MAX_TEXT_READ_BYTES;
    return {
      kind: 'table',
      forbidden,
      ...(forbiddenReason ? {forbiddenReason} : {}),
      assetOnly: false,
      oversized,
      ...(oversized ? {truncatedWarning: '表格文本较大，将截断前 20 万字用于解析'} : {}),
    };
  }

  if (TABLE_BINARY_EXTS.has(ext)) {
    const oversized = sizeBytes > MAX_BINARY_UPLOAD_BYTES;
    return {
      kind: 'table',
      forbidden,
      ...(forbiddenReason ? {forbiddenReason} : {}),
      assetOnly: forbidden || oversized,
      oversized,
      ...(oversized ? {truncatedWarning: '超过 6 MB，仅登记文件信息，不上传整表解析'} : {}),
    };
  }

  if (DOC_TEXT_EXTS.has(ext)) {
    const oversized = sizeBytes > MAX_TEXT_READ_BYTES;
    return {
      kind: 'document',
      forbidden,
      ...(forbiddenReason ? {forbiddenReason} : {}),
      assetOnly: forbidden,
      oversized,
      ...(oversized ? {truncatedWarning: '文档文本较大，将截断前 20 万字用于解析'} : {}),
    };
  }

  if (DOC_BINARY_EXTS.has(ext)) {
    const oversized = sizeBytes > MAX_BINARY_UPLOAD_BYTES;
    return {
      kind: 'document',
      forbidden,
      ...(forbiddenReason ? {forbiddenReason} : {}),
      assetOnly: forbidden || oversized,
      oversized,
      ...(oversized ? {truncatedWarning: '超过 6 MB，仅登记文件路径，不上传大文件'} : {}),
    };
  }

  if (ASSET_EXTS.has(ext)) {
    const oversized = sizeBytes > MAX_BINARY_UPLOAD_BYTES;
    return {
      kind: 'asset',
      forbidden,
      ...(forbiddenReason ? {forbiddenReason} : {}),
      assetOnly: true,
      oversized,
      ...(oversized ? {truncatedWarning: '超过 6 MB，仅登记素材路径与防误发状态，不传原文件'} : {}),
    };
  }

  return {
    kind: 'skipped',
    skipReason: ext ? `暂不支持 ${ext} 格式` : '无扩展名文件，默认跳过',
    forbidden,
    ...(forbiddenReason ? {forbiddenReason} : {}),
    assetOnly: false,
    oversized: false,
  };
}

export function scanFileList(inputs: readonly (FileLike | FileLikeInput)[]): ScannedFileCandidate[] {
  const seen = new Set<string>();
  const out: ScannedFileCandidate[] = [];

  for (const item of inputs) {
    const file = 'file' in item ? item.file : item;
    const rawRel = 'file' in item ? item.relativePath ?? file.webkitRelativePath : file.webkitRelativePath;
    const relativePath = normalizeRelativePath(rawRel, file.name);
    if (seen.has(relativePath)) continue;
    seen.add(relativePath);

    const filename = relativePath.split('/').pop() ?? file.name;
    const sizeBytes = Math.max(0, Number(file.size) || 0);
    const classification = classifyFilePath(relativePath, sizeBytes);

    out.push({
      id: relativePath,
      relativePath,
      filename,
      mime: file.type || '',
      sizeBytes,
      selected: classification.kind !== 'skipped',
      file,
      ...classification,
    });
  }

  const order: Record<ScannedFileKind, number> = {table: 0, document: 1, asset: 2, skipped: 3};
  return out.sort((a, b) => {
    if (a.forbidden !== b.forbidden && a.kind !== 'skipped' && b.kind !== 'skipped') {
      return a.forbidden ? -1 : 1;
    }
    if (order[a.kind] !== order[b.kind]) return order[a.kind] - order[b.kind];
    return a.relativePath.localeCompare(b.relativePath, 'zh-CN');
  });
}

export function truncateTextContent(
  text: string,
  maxChars = MAX_TEXT_CHARS,
): {text: string; truncated: boolean} {
  if (text.length <= maxChars) return {text, truncated: false};
  return {
    text: text.slice(0, maxChars),
    truncated: true,
  };
}

export async function computeBytesSha256(bytes: Uint8Array): Promise<string | undefined> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== 'function') return undefined;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function computeFileFingerprintSha256(candidate: ScannedFileCandidate): Promise<string | undefined> {
  const {file, sizeBytes, relativePath} = candidate;
  if (sizeBytes <= MAX_BINARY_UPLOAD_BYTES) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return computeBytesSha256(bytes);
  }

  // For >10 MiB media/files, hash head + tail + size + path so the browser stays responsive.
  if (typeof file.slice === 'function') {
    const headChunk = new Uint8Array(await file.slice(0, Math.min(HASH_SAMPLE_BYTES, sizeBytes)).arrayBuffer());
    const tailStart = Math.max(0, sizeBytes - HASH_SAMPLE_BYTES);
    const tailChunk = new Uint8Array(await file.slice(tailStart, sizeBytes).arrayBuffer());
    const meta = new TextEncoder().encode(`${relativePath}|${sizeBytes}|`);
    const combined = new Uint8Array(meta.length + headChunk.length + tailChunk.length);
    combined.set(meta, 0);
    combined.set(headChunk, meta.length);
    combined.set(tailChunk, meta.length + headChunk.length);
    return computeBytesSha256(combined);
  }

  return computeBytesSha256(new TextEncoder().encode(`${relativePath}|${sizeBytes}`));
}

export function estimateImportPayloadBytes(payload: KbImportFilePayload): number {
  return new TextEncoder().encode(JSON.stringify(payload)).byteLength + 2;
}

export async function buildImportPayloads(
  candidates: readonly ScannedFileCandidate[],
  onProgress?: (done: number, total: number) => void,
  options?: {maxBatchBytes?: number; onBatchDowngrade?: (relativePaths: string[]) => void},
): Promise<KbImportFilePayload[]> {
  const active = candidates.filter(item => item.selected && item.kind !== 'skipped');
  const payloads: KbImportFilePayload[] = [];
  const total = active.length;
  const maxBatchBytes = options?.maxBatchBytes ?? MAX_IMPORT_BATCH_BYTES;
  let usedBytes = 256;
  const downgradedPaths: string[] = [];

  const pushWithinBudget = (payload: KbImportFilePayload) => {
    const size = estimateImportPayloadBytes(payload);
    if (usedBytes + size <= maxBatchBytes) {
      payloads.push(payload);
      usedBytes += size;
      return;
    }
    const slim: KbImportFilePayload = {
      relativePath: payload.relativePath,
      filename: payload.filename,
      ...(payload.mime ? {mime: payload.mime} : {}),
      sizeBytes: payload.sizeBytes,
      ...(payload.sha256 ? {sha256: payload.sha256} : {}),
      assetOnly: true,
    };
    const slimSize = estimateImportPayloadBytes(slim);
    if (usedBytes + slimSize > maxBatchBytes) {
      throw new Error('所选文件数量过多，单次导入超过 10 MB 上限，请分批选择后重试。');
    }
    downgradedPaths.push(payload.relativePath);
    payloads.push(slim);
    usedBytes += slimSize;
  };

  for (let index = 0; index < active.length; index++) {
    const item = active[index];
    const base: KbImportFilePayload = {
      relativePath: item.relativePath,
      filename: item.filename,
      ...(item.mime ? {mime: item.mime} : {}),
      sizeBytes: item.sizeBytes,
    };

    if (item.forbidden || item.assetOnly || item.kind === 'asset') {
      const sha256 = await computeFileFingerprintSha256(item);
      if (sha256) base.sha256 = sha256;
      base.assetOnly = true;
      pushWithinBudget(base);
      onProgress?.(index + 1, total);
      continue;
    }

    if (isTextReadableExtension(item.filename)) {
      const source =
        item.sizeBytes > MAX_TEXT_READ_BYTES && typeof item.file.slice === 'function'
          ? item.file.slice(0, MAX_TEXT_READ_BYTES)
          : item.file;
      const rawText = await source.text();
      const {text} = truncateTextContent(rawText.replace(/\0/g, ''), MAX_TEXT_CHARS);
      base.textContent = text;
      const sha256 = await computeBytesSha256(new TextEncoder().encode(text));
      if (sha256) base.sha256 = sha256;
      pushWithinBudget(base);
      onProgress?.(index + 1, total);
      continue;
    }

    const bytes = new Uint8Array(await item.file.arrayBuffer());
    const sha256 = await computeBytesSha256(bytes);
    if (sha256) base.sha256 = sha256;
    if (bytes.byteLength > MAX_BINARY_UPLOAD_BYTES) {
      base.assetOnly = true;
    } else {
      base.base64Content = bytesToBase64(bytes);
    }
    pushWithinBudget(base);
    onProgress?.(index + 1, total);
  }

  if (downgradedPaths.length > 0) {
    options?.onBatchDowngrade?.(downgradedPaths);
  }
  return payloads;
}

type WebkitEntry = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath?: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (success: (entries: WebkitEntry[]) => void, error?: (err: unknown) => void) => void;
  };
};

async function readDirectoryEntries(entry: WebkitEntry): Promise<WebkitEntry[]> {
  if (!entry.createReader) return [];
  const reader = entry.createReader();
  const all: WebkitEntry[] = [];
  while (true) {
    const batch = await new Promise<WebkitEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (!batch.length) break;
    all.push(...batch);
  }
  return all;
}

async function walkEntry(entry: WebkitEntry, prefix: string, out: FileLikeInput[]): Promise<void> {
  if (entry.isFile && typeof entry.file === 'function') {
    const readFile = entry.file;
    const file = await new Promise<File>((resolve, reject) => {
      readFile.call(entry, resolve, reject);
    });
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    out.push({file, relativePath: rel});
    return;
  }
  if (entry.isDirectory) {
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    const children = await readDirectoryEntries(entry);
    for (const child of children) {
      await walkEntry(child, nextPrefix, out);
    }
  }
}

function getWebkitEntry(item: DataTransferItem): WebkitEntry | null {
  if (!('webkitGetAsEntry' in item)) return null;
  const getter = (item as DataTransferItem & {webkitGetAsEntry?: () => WebkitEntry | null}).webkitGetAsEntry;
  return typeof getter === 'function' ? getter.call(item) : null;
}

export async function extractFilesFromDataTransfer(dataTransfer: DataTransfer): Promise<FileLikeInput[]> {
  const items = Array.from(dataTransfer.items ?? []);
  const entries: WebkitEntry[] = [];
  for (const item of items) {
    const entry = getWebkitEntry(item);
    if (entry) entries.push(entry);
  }

  if (entries.length > 0) {
    const collected: FileLikeInput[] = [];
    for (const entry of entries) {
      await walkEntry(entry, '', collected);
    }
    if (collected.length > 0) return collected;
  }

  return Array.from(dataTransfer.files ?? []).map(file => ({
    file,
    relativePath: file.webkitRelativePath || file.name,
  }));
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

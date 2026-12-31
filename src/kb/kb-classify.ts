import {
  KB_FORBIDDEN_PATH_PATTERN,
  KB_INTERNAL_REDLINE_PATTERN,
  KB_MAX_ASSET_IMAGE_BYTES,
  normalizeKbAssetPath,
  type KbAssetPolicy,
} from '../kb-types.ts';

const RASTER_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const RASTER_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/i;

export type DroppedFileClassification = {
  filename: string;
  relativePath: string;
  isRasterImage: boolean;
  exceedsImageLimit: boolean;
  sendPolicy: KbAssetPolicy;
  lockedForbidden: boolean;
  reason: string;
};

export function isRasterImageFile(file: Pick<File, 'name' | 'type'>): boolean {
  const mime = (file.type || '').toLowerCase();
  if (RASTER_MIMES.has(mime)) return true;
  return !mime && RASTER_EXT_RE.test(file.name);
}

export function autoClassifyDroppedFile(
  file: Pick<File, 'name' | 'type' | 'size'>,
  rawRelativePath?: string,
): DroppedFileClassification {
  const raw = (rawRelativePath || file.name || '').trim();
  const relativePath = normalizeKbAssetPath(raw) || file.name.trim();
  const filename = relativePath.split('/').pop() || file.name.trim();
  const combined = `${relativePath}/${filename}`;
  const isRasterImage = isRasterImageFile(file);
  const exceedsImageLimit = isRasterImage && file.size > KB_MAX_ASSET_IMAGE_BYTES;

  if (KB_FORBIDDEN_PATH_PATTERN.test(combined)) {
    return {
      filename,
      relativePath,
      isRasterImage,
      exceedsImageLimit,
      sendPolicy: 'forbidden',
      lockedForbidden: true,
      reason: '路径含禁发关键词，强制内部留档',
    };
  }
  if (KB_INTERNAL_REDLINE_PATTERN.test(combined)) {
    return {
      filename,
      relativePath,
      isRasterImage,
      exceedsImageLimit,
      sendPolicy: 'forbidden',
      lockedForbidden: false,
      reason: '识别为成本/底价/财务内部资料',
    };
  }
  return {
    filename,
    relativePath,
    isRasterImage,
    exceedsImageLimit,
    sendPolicy: 'allow',
    lockedForbidden: false,
    reason: isRasterImage ? '可外发产品/证书图片' : '对外业务资料索引',
  };
}

export async function readFileAsDataUrl(file: {
  name: string;
  type?: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}): Promise<string> {
  if (typeof Blob !== 'undefined' && file instanceof Blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () =>
        typeof reader.result === 'string'
          ? resolve(reader.result)
          : reject(new Error('文件读取失败，请重试'));
      reader.onerror = () => reject(new Error('文件读取失败，请重试'));
      reader.onabort = () => reject(new Error('文件读取已取消'));
      reader.readAsDataURL(file);
    });
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  const mime = file.type || inferImageMime(file.name);
  return `data:${mime};base64,${btoa(binary)}`;
}

function inferImageMime(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'image/png';
}

export function splitTagsInput(raw: string): string[] {
  return [...new Set(
    raw
      .split(/[\n,，、;；]+/)
      .map(s => s.trim())
      .filter(Boolean),
  )].slice(0, 20);
}

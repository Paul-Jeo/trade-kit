import sharp from "sharp";
import { createHash } from "node:crypto";
import { ApiError } from "./api-error.ts";
export const IMAGE_LIMIT = 10 * 1024 * 1024;
export const PREVIEW_VERSION = `png-1600-auto-orient-v1-sharp-${sharp.versions.sharp}-vips-${sharp.versions.vips}`;
export const byteHash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
export const imageId = (dataUrl: string) =>
  createHash("sha256").update(dataUrl).digest("hex");
export function parseImage(dataUrl: unknown) {
  if (typeof dataUrl !== "string") throw new ApiError(400, "图片格式错误");
  const header = dataUrl.match(/^data:image\/(png|jpeg|webp);base64,/);
  if (!header) throw new ApiError(400, "图片格式错误");
  const payload = dataUrl.slice(header[0].length);
  const maxEncoded = Math.ceil(IMAGE_LIMIT / 3) * 4;
  if (payload.length > maxEncoded) throw new ApiError(413, "单张图片超过10MiB");
  if (
    !payload.length ||
    payload.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(payload)
  )
    throw new ApiError(400, "图片格式错误");
  const bytes = Buffer.from(payload, "base64");
  if (bytes.length > IMAGE_LIMIT) throw new ApiError(413, "单张图片超过10MiB");
  if (bytes.toString("base64") !== payload)
    throw new ApiError(400, "图片编码无效");
  const mime = "image/" + header[1];
  if (!(
    (mime === "image/png" &&
      bytes
        .subarray(0, 8)
        .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) ||
    (mime === "image/jpeg" &&
      bytes[0] === 255 &&
      bytes[1] === 216 &&
      bytes[2] === 255) ||
    (mime === "image/webp" &&
      bytes.toString("ascii", 0, 4) === "RIFF" &&
      bytes.toString("ascii", 8, 12) === "WEBP")
  ))
    throw new ApiError(400, "图片内容与类型不一致");
  return { mime, bytes };
}
let active = 0;
export async function normalizeImage(mime: string, bytes: Buffer) {
  if (active >= 2) throw new ApiError(429, "图片处理繁忙，请稍后重试");
  active++;
  try {
    const pipeline = sharp(bytes, {
      limitInputPixels: 40_000_000,
      failOn: "error",
    });
    const metadata = await pipeline.metadata();
    if ("image/" + metadata.format !== mime)
      throw new ApiError(400, "图片内容与类型不一致");
    if (
      !metadata.width ||
      !metadata.height ||
      metadata.width * metadata.height > 40_000_000
    )
      throw new ApiError(413, "图片超过4000万像素");
    if ((metadata.pages || 1) > 1)
      throw new ApiError(400, "暂不支持动画或多帧图片");
    const preview = await pipeline
      .autoOrient()
      .resize({
        width: 1600,
        height: 1600,
        fit: "inside",
        withoutEnlargement: true,
      })
      .png()
      .timeout({ seconds: 15 })
      .toBuffer({ resolveWithObject: true });
    return {
      original: {
        mime,
        size: bytes.length,
        sha256: byteHash(bytes),
        width: metadata.width,
        height: metadata.height,
      },
      preview: {
        mime: "image/png",
        width: preview.info.width,
        height: preview.info.height,
        size: preview.data.length,
        sha256: byteHash(preview.data),
        version: PREVIEW_VERSION,
      },
      bytes: preview.data,
    };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    const message = e instanceof Error ? e.message : "";
    if (/pixel limit/i.test(message))
      throw new ApiError(413, "图片超过4000万像素");
    throw new ApiError(400, "图片无法解码或已损坏");
  } finally {
    active--;
  }
}
export async function normalizeAssetPreview(mime: string, bytes: Buffer) {
  if (mime !== "image/gif") return normalizeImage(mime, bytes);
  if (active >= 2) throw new ApiError(429, "图片处理繁忙，请稍后重试");
  active++;
  try {
    const pipeline = sharp(bytes, {
      limitInputPixels: 40_000_000,
      failOn: "error",
      pages: 1,
    });
    const metadata = await pipeline.metadata();
    if (metadata.format !== "gif")
      throw new ApiError(400, "图片内容与类型不一致");
    const width = metadata.width;
    const height = metadata.pageHeight || metadata.height;
    if (!width || !height || width * height > 40_000_000)
      throw new ApiError(413, "图片超过4000万像素");
    const preview = await pipeline
      .resize({
        width: 1600,
        height: 1600,
        fit: "inside",
        withoutEnlargement: true,
      })
      .png()
      .timeout({ seconds: 15 })
      .toBuffer({ resolveWithObject: true });
    return {
      original: {
        mime,
        size: bytes.length,
        sha256: byteHash(bytes),
        width,
        height,
      },
      preview: {
        mime: "image/png",
        width: preview.info.width,
        height: preview.info.height,
        size: preview.data.length,
        sha256: byteHash(preview.data),
        version: PREVIEW_VERSION,
      },
      bytes: preview.data,
    };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    const message = e instanceof Error ? e.message : "";
    if (/pixel limit/i.test(message))
      throw new ApiError(413, "图片超过4000万像素");
    throw new ApiError(400, "图片无法解码或已损坏");
  } finally {
    active--;
  }
}
export function collectImages(data: unknown) {
  const values = new Set<string>();
  const walk = (v: any) => {
    if (!v || typeof v !== "object") return;
    if (typeof v.image === "string" && v.image) values.add(v.image);
    if (v.type === "image" && typeof v.value === "string" && v.value)
      values.add(v.value);
    Object.values(v).forEach(walk);
  };
  walk(data);
  return values;
}

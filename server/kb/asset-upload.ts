import sharp from "sharp";
import type { PoolClient } from "pg";
import {
  KB_FORBIDDEN_PATH_PATTERN,
  KB_INTERNAL_REDLINE_PATTERN,
  KB_MAX_ASSET_IMAGE_BYTES,
  normalizeKbAssetPath,
  type KbAssetImageUploadRequest,
  type KbAssetImageUploadResponse,
  type KbAssetPolicy,
} from "../../src/kb-types.ts";
import { ApiError } from "../api-error.ts";
import { persistImage, readAssetMetadata, savePreview } from "../asset-store.ts";
import { byteHash, IMAGE_LIMIT, imageId, normalizeImage, PREVIEW_VERSION } from "../images.ts";
import { store, workspaceId } from "../store.ts";
import { batchUpsertAssetsTx } from "./store.ts";

const RASTER_DATA_URL = /^data:(image\/(?:png|jpeg|webp|gif));base64,/;

export function parseKbRasterImage(dataUrl: unknown): { mime: string; bytes: Buffer } {
  if (typeof dataUrl !== "string") throw new ApiError(400, "图片格式无效");
  const match = dataUrl.match(RASTER_DATA_URL);
  if (!match) {
    throw new ApiError(400, "仅支持保存 PNG、JPEG、WebP 或 GIF 图片原件；PDF、视频与演示文稿仅登记索引，不写入图片库");
  }
  const mime = match[1];
  const payload = dataUrl.slice(match[0].length);
  const maxEncoded = Math.ceil(KB_MAX_ASSET_IMAGE_BYTES / 3) * 4;
  if (payload.length > maxEncoded) throw new ApiError(413, "单张图片不能超过 14 MiB");
  if (!payload.length || payload.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) {
    throw new ApiError(400, "图片编码无效");
  }
  const bytes = Buffer.from(payload, "base64");
  if (bytes.length === 0) throw new ApiError(400, "图片为空");
  if (bytes.length > KB_MAX_ASSET_IMAGE_BYTES) throw new ApiError(413, "单张图片不能超过 14 MiB");
  if (bytes.toString("base64") !== payload) throw new ApiError(400, "图片编码无效");

  const validMagic =
    (mime === "image/png" && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) ||
    (mime === "image/jpeg" && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) ||
    (mime === "image/webp" && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") ||
    (mime === "image/gif" && (bytes.toString("ascii", 0, 6) === "GIF87a" || bytes.toString("ascii", 0, 6) === "GIF89a"));
  if (!validMagic) throw new ApiError(400, "图片内容与类型不一致");
  return { mime, bytes };
}

async function normalizeKbImage(mime: string, bytes: Buffer) {
  if (mime !== "image/gif") return normalizeImage(mime, bytes);
  try {
    const pipeline = sharp(bytes, {
      limitInputPixels: 40_000_000,
      failOn: "error",
      pages: 1,
    });
    const metadata = await pipeline.metadata();
    if (metadata.format !== "gif") throw new ApiError(400, "图片内容与类型不一致");
    if (!metadata.width || !metadata.height || metadata.width * metadata.height > 40_000_000) {
      throw new ApiError(413, "图片超过4000万像素");
    }
    const preview = await pipeline
      .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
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
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(400, "图片无法解码或已损坏");
  }
}

async function persistKbBinaryImageTx(c: PoolClient, dataUrl: string, parsed: { mime: string; bytes: Buffer }) {
  if (parsed.mime !== "image/gif" && parsed.bytes.length <= IMAGE_LIMIT) {
    const asset = await persistImage(c, workspaceId, dataUrl);
    return asset.id;
  }
  const id = imageId(dataUrl);
  const existing = await readAssetMetadata(c, workspaceId, id);
  if (existing) return existing.id;
  const normalized = await normalizeKbImage(parsed.mime, parsed.bytes);
  await c.query(
    "INSERT INTO assets(workspace_id,hash,mime,bytes) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
    [workspaceId, id, parsed.mime, parsed.bytes],
  );
  await savePreview(c, workspaceId, id, normalized);
  return id;
}

export function classifyAssetPolicy(pathAndName: string, requested?: KbAssetPolicy): KbAssetPolicy {
  if (KB_FORBIDDEN_PATH_PATTERN.test(pathAndName)) return "forbidden";
  if (requested === "allow" || requested === "forbidden") return requested;
  return KB_INTERNAL_REDLINE_PATTERN.test(pathAndName) ? "forbidden" : "allow";
}

export async function uploadKbImageAsset(
  companyId: string,
  input: KbAssetImageUploadRequest,
): Promise<KbAssetImageUploadResponse> {
  const filename = normalizeKbAssetPath(input.filename);
  if (!filename) throw new ApiError(400, "文件名无效");
  const relativePath = normalizeKbAssetPath(input.relativePath || filename) || filename;
  const parsed = parseKbRasterImage(input.dataUrl);
  const sendPolicy = classifyAssetPolicy(`${relativePath}/${filename}`, input.sendPolicy);

  return store.transaction(async c => {
    const assetHash = await persistKbBinaryImageTx(c, input.dataUrl, parsed);
    const saved = await batchUpsertAssetsTx(c, companyId, [{
      filename,
      relativePath,
      assetHash,
      sendPolicy,
      title: input.title,
      useCase: input.useCase,
      cautionNote: input.cautionNote,
      materialScope: input.materialScope,
      tags: input.tags,
    }]);
    return {
      asset: saved.assets[0],
      storedBinary: true,
      company: saved.company,
    };
  });
}

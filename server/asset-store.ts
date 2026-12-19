import type pg from "pg";
import {
  byteHash, imageId,
  parseImage,
  normalizeImage,
  PREVIEW_VERSION,
} from "./images.ts";
import { ApiError } from "./api-error.ts";

export const templateXlsxMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const templateXlsxHash = byteHash;

async function saveAsset(c: Pick<pg.PoolClient, "query">, workspaceId: string, id: string, mime: string, bytes: Buffer) {
  await c.query(
    "INSERT INTO assets(workspace_id,hash,mime,bytes) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
    [workspaceId, id, mime, bytes],
  );
}

export async function persistTemplateXlsx(c: Pick<pg.PoolClient, "query">, workspaceId: string, bytes: Buffer) {
  const id = templateXlsxHash(bytes);
  await saveAsset(c, workspaceId, id, templateXlsxMime, bytes);
  return id;
}

export async function readTemplateXlsx(db: Pick<pg.Pool, 'query'>, workspaceId: string, id: string) {
  const {rows} = await db.query<{bytes: Buffer}>(
    "SELECT bytes FROM assets WHERE workspace_id=$1 AND hash=$2 AND mime=$3",
    [workspaceId, id, templateXlsxMime],
  );
  if (!rows.length) throw new ApiError(404, "这份 Excel 模板文件找不到，请重新导入。");
  return rows[0].bytes;
}

export async function readImageAssets(db: Pick<pg.Pool, 'query'>, workspaceId: string, ids: string[]) {
  const { rows } = await db.query<{ hash: string; mime: string; bytes: Buffer }>(
    "SELECT hash,mime,bytes FROM assets WHERE workspace_id=$1 AND hash=ANY($2::text[])",
    [workspaceId, ids],
  );
  return new Map(rows.map(({ hash, mime, bytes }) => [hash, `data:${mime};base64,${bytes.toString("base64")}`]));
}
type ImagePreview = Awaited<ReturnType<typeof normalizeImage>>;
type ImageMetadata = Omit<ImagePreview, "bytes">;
type Reader = Pick<pg.PoolClient, "query">;

export function assetMetadata(id: string, metadata: ImageMetadata) {
  return {
    id,
    ...metadata.original,
    originalUrl: `/api/assets/${id}/original`,
    preview: { ...metadata.preview, url: `/api/assets/${id}/preview` },
  };
}

export async function readAssetMetadata(db: Reader, workspaceId: string, id: string) {
  const { rows } = await db.query<{ metadata: ImageMetadata }>(
    "SELECT metadata FROM asset_previews WHERE workspace_id=$1 AND asset_hash=$2 AND version=$3",
    [workspaceId, id, PREVIEW_VERSION],
  );
  return rows.length ? assetMetadata(id, rows[0].metadata) : undefined;
}

export async function readAssetPreview(db: Reader, workspaceId: string, id: string) {
  const { rows } = await db.query<{ bytes: Buffer }>(
    "SELECT bytes FROM asset_previews WHERE workspace_id=$1 AND asset_hash=$2 AND version=$3",
    [workspaceId, id, PREVIEW_VERSION],
  );
  return rows.length ? rows[0].bytes : undefined;
}

export async function readAssetOriginal(db: Reader, workspaceId: string, id: string) {
  const { rows } = await db.query<ReturnType<typeof parseImage>>(
    "SELECT mime,bytes FROM assets WHERE workspace_id=$1 AND hash=$2", [workspaceId, id],
  );
  if (!rows.length) throw new ApiError(404, "图片不存在");
  return rows[0];
}

export async function savePreview(c: pg.PoolClient, workspaceId: string, id: string, image: ImagePreview) {
  const { bytes, ...metadata } = image;
  const inserted = await c.query(
    "INSERT INTO asset_previews(workspace_id,asset_hash,version,metadata,bytes) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
    [workspaceId, id, PREVIEW_VERSION, metadata, bytes],
  );
  if (inserted.rowCount) return { asset: assetMetadata(id, metadata), bytes };
  const { rows } = await c.query<{ metadata: ImageMetadata; bytes: Buffer }>(
    "SELECT metadata,bytes FROM asset_previews WHERE workspace_id=$1 AND asset_hash=$2 AND version=$3",
    [workspaceId, id, PREVIEW_VERSION],
  );
  return { asset: assetMetadata(id, rows[0].metadata), bytes: rows[0].bytes };
}

export async function persistSeal(c: pg.PoolClient, workspaceId: string, id: string, dataUrl: string) {
  const {mime, bytes} = parseImage(dataUrl);
  await saveAsset(c, workspaceId, id, mime, bytes);
}

export async function persistImage(c: pg.PoolClient, workspaceId: string, dataUrl: string) {
  const image = parseImage(dataUrl);
  return ensurePreview(c, workspaceId, imageId(dataUrl), image);
}

export async function ensureAsset(c: pg.PoolClient, workspaceId: string, id: string) {
  return ensurePreview(c, workspaceId, id);
}

async function ensurePreview(c: pg.PoolClient, workspaceId: string, id: string, upload?: ReturnType<typeof parseImage>) {
  const existing = await readAssetMetadata(c, workspaceId, id);
  if (existing) return existing;
  const source = upload ?? await readAssetOriginal(c, workspaceId, id);
  const image = await normalizeImage(source.mime, source.bytes);
  if (upload) await saveAsset(c, workspaceId, id, upload.mime, upload.bytes);
  return (await savePreview(c, workspaceId, id, image)).asset;
}

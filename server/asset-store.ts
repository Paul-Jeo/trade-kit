import type pg from "pg";
import { createHash } from "node:crypto";
import {
  imageId,
  parseImage,
  normalizeImage,
  PREVIEW_VERSION,
} from "./images.ts";
import { ApiError } from "./validation.ts";

export const templateXlsxMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const templateXlsxHash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export async function persistTemplateXlsx(c: Pick<pg.PoolClient, 'query'>, workspaceId: string, bytes: Buffer) {
  const id = templateXlsxHash(bytes);
  await c.query(
    "INSERT INTO assets(workspace_id,hash,mime,bytes) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
    [workspaceId, id, templateXlsxMime, bytes],
  );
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
export function assetMetadata(id: string, metadata: any) {
  return {
    id,
    ...metadata.original,
    originalUrl: `/api/assets/${id}/original`,
    preview: { ...metadata.preview, url: `/api/assets/${id}/preview` },
  };
}
export async function persistSeal(c: pg.PoolClient, workspaceId: string, id: string, dataUrl: string) {
  const {mime, bytes} = parseImage(dataUrl);
  await c.query(
    "INSERT INTO assets(workspace_id,hash,mime,bytes) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
    [workspaceId, id, mime, bytes],
  );
}

export async function persistImage(
  c: pg.PoolClient,
  workspaceId: string,
  dataUrl: string,
) {
  const { mime, bytes } = parseImage(dataUrl);
  const id = imageId(dataUrl);
  const existing = await c.query(
    "SELECT metadata FROM asset_previews WHERE workspace_id=$1 AND asset_hash=$2 AND version=$3",
    [workspaceId, id, PREVIEW_VERSION],
  );
  if (existing.rowCount) return assetMetadata(id, existing.rows[0].metadata);
  const normalized = await normalizeImage(mime, bytes);
  await c.query(
    "INSERT INTO assets(workspace_id,hash,mime,bytes) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
    [workspaceId, id, mime, bytes],
  );
  const { bytes: previewBytes, ...metadata } = normalized;
  await c.query(
    "INSERT INTO asset_previews(workspace_id,asset_hash,version,metadata,bytes) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
    [workspaceId, id, PREVIEW_VERSION, metadata, previewBytes],
  );
  const saved = await c.query(
    "SELECT metadata FROM asset_previews WHERE workspace_id=$1 AND asset_hash=$2 AND version=$3",
    [workspaceId, id, PREVIEW_VERSION],
  );
  return assetMetadata(id, saved.rows[0].metadata);
}
export async function ensureAsset(
  c: pg.PoolClient,
  workspaceId: string,
  id: string,
) {
  const existing = await c.query(
    "SELECT metadata FROM asset_previews WHERE workspace_id=$1 AND asset_hash=$2 AND version=$3",
    [workspaceId, id, PREVIEW_VERSION],
  );
  if (existing.rowCount) return assetMetadata(id, existing.rows[0].metadata);
  const original = await c.query(
    "SELECT mime,bytes FROM assets WHERE workspace_id=$1 AND hash=$2",
    [workspaceId, id],
  );
  if (!original.rowCount) throw new ApiError(404, "图片不存在");
  const normalized = await normalizeImage(
    original.rows[0].mime,
    original.rows[0].bytes,
  );
  const { bytes, ...metadata } = normalized;
  await c.query(
    "INSERT INTO asset_previews VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
    [workspaceId, id, PREVIEW_VERSION, metadata, bytes],
  );
  const saved = await c.query(
    "SELECT metadata FROM asset_previews WHERE workspace_id=$1 AND asset_hash=$2 AND version=$3",
    [workspaceId, id, PREVIEW_VERSION],
  );
  return assetMetadata(id, saved.rows[0].metadata);
}

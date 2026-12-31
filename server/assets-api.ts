import {defineApi, jsonReply, readJson} from './api-plugin.ts';
import type {Connect} from "vite";
import { requestUser, checkWrite } from "./auth.ts";
import { store, workspaceId } from "./store.ts";
import { ApiError } from "./api-error.ts";
import {
  persistImage, readAssetMetadata, readAssetOriginal, readAssetPreview, savePreview,
} from "./asset-store.ts";
import { normalizeAssetPreview, PREVIEW_VERSION } from "./images.ts";

const builds = new Map<string, ReturnType<typeof savePreview>>();

function buildPreview(id: string) {
  const key = `${workspaceId}:${id}:${PREVIEW_VERSION}`;
  const pending = builds.get(key);
  if (pending) return pending;
  const build = readAssetOriginal(store.pool, workspaceId, id)
    .then(source => normalizeAssetPreview(source.mime, source.bytes))
    .then(image => store.transaction(c => savePreview(c, workspaceId, id, image)))
    .finally(() => builds.delete(key));
  builds.set(key, build);
  return build;
}

export function assetsMiddleware(): Connect.NextHandleFunction {
  return async (req, res, next) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (
      url.pathname !== "/api/assets" &&
      !url.pathname.startsWith("/api/assets/")
    )
      return next();
    const reply = jsonReply(res);
    if (!requestUser(req)) return reply(401, { error: "请先登录" });
    try {
      await store.migrate();
      if (url.pathname === "/api/assets") {
        if (req.method !== "POST") return reply(405, { error: "不支持的请求" });
        checkWrite(req);
        const body = await readJson(req, 14 * 1024 * 1024, "图片上传超过14MiB");
        if (
          !body ||
          typeof body !== "object" ||
          Array.isArray(body) ||
          Object.keys(body).some((k) => k !== "dataUrl")
        )
          throw new ApiError(400, "上传字段无效");
        const asset = await store.transaction((c) =>
          persistImage(c, workspaceId, body.dataUrl),
        );
        return reply(200, { asset });
      }
      const match = url.pathname.match(
        /^\/api\/assets\/([a-f0-9]{64})(?:\/(original|preview))?$/,
      );
      if (!match) throw new ApiError(404, "图片不存在");
      if (req.method !== "GET") return reply(405, { error: "不支持的请求" });
      const [, id, variant] = match;
      if (!variant) {
        const asset = await readAssetMetadata(store.pool, workspaceId, id)
          ?? (await buildPreview(id)).asset;
        return reply(200, { asset });
      }
      const { mime, bytes } = variant === "original"
        ? await readAssetOriginal(store.pool, workspaceId, id)
        : {
            mime: "image/png",
            bytes: await readAssetPreview(store.pool, workspaceId, id)
              ?? (await buildPreview(id)).bytes,
          };
      if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mime))
        throw new ApiError(400, "旧图片类型不受支持");
      res.statusCode = 200;
      res.setHeader("Content-Type", mime);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, no-store");
      res.end(bytes);
    } catch (e) {
      reply(e instanceof ApiError ? e.status : 503, {
        error:
          e instanceof ApiError ? e.message : "图片服务不可用，请检查数据库",
      });
    }
  };
}

export const assetsApi = defineApi('assets-api', assetsMiddleware);

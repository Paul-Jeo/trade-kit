import type { Plugin, Connect } from "vite";
import { requestUser, checkWrite } from "./auth.ts";
import { store, workspaceId } from "./store.ts";
import { ApiError } from "./validation.ts";
import { persistImage, ensureAsset } from "./asset-store.ts";
import { PREVIEW_VERSION } from "./images.ts";
export function assetsMiddleware(): Connect.NextHandleFunction {
  return async (req, res, next) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (
      url.pathname !== "/api/assets" &&
      !url.pathname.startsWith("/api/assets/")
    )
      return next();
    const reply = (status: number, data: unknown) => {
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end(JSON.stringify(data));
    };
    if (!requestUser(req)) return reply(401, { error: "请先登录" });
    try {
      await store.migrate();
      if (url.pathname === "/api/assets") {
        if (req.method !== "POST") return reply(405, { error: "不支持的请求" });
        checkWrite(req);
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += Buffer.byteLength(chunk);
          if (size > 14 * 1024 * 1024)
            throw new ApiError(413, "图片上传超过14MiB");
          chunks.push(Buffer.from(chunk));
        }
        let body;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString());
        } catch {
          throw new ApiError(400, "JSON 格式错误");
        }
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
      if (match[2] !== "original") {
        const asset = await store.transaction((c) =>
          ensureAsset(c, workspaceId, match[1]),
        );
        if (!match[2]) return reply(200, { asset });
      }
      const result = await store.pool.query(
        match[2] === "original"
          ? "SELECT mime,bytes FROM assets WHERE workspace_id=$1 AND hash=$2"
          : "SELECT 'image/png' AS mime,bytes FROM asset_previews WHERE workspace_id=$1 AND asset_hash=$2 AND version=$3",
        match[2] === "original"
          ? [workspaceId, match[1]]
          : [workspaceId, match[1], PREVIEW_VERSION],
      );
      if (!result.rowCount) throw new ApiError(404, "图片不存在");
      if (
        !["image/png", "image/jpeg", "image/webp"].includes(result.rows[0].mime)
      )
        throw new ApiError(400, "旧图片类型不受支持");
      res.statusCode = 200;
      res.setHeader("Content-Type", result.rows[0].mime);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, no-store");
      res.end(result.rows[0].bytes);
    } catch (e) {
      reply(e instanceof ApiError ? e.status : 503, {
        error:
          e instanceof ApiError ? e.message : "图片服务不可用，请检查数据库",
      });
    }
  };
}
export function assetsApi(): Plugin {
  return {
    name: "assets-api",
    configureServer(s) {
      s.middlewares.use(assetsMiddleware());
    },
    configurePreviewServer(s) {
      s.middlewares.use(assetsMiddleware());
    },
  };
}

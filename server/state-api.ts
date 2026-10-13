import type { Plugin, Connect } from "vite";
import { requestUser } from "./auth.ts";
import { store } from "./store.ts";
import { ApiError, validateData } from "./validation.ts";
export function stateMiddleware(): Connect.NextHandleFunction {
  const middleware: Connect.NextHandleFunction = async (req, res, next) => {
    const url = new URL(req.url || "/", "http://localhost");
    const match = url.pathname.match(
      /^\/api\/quotes\/([^/]+)\/(exports|revisions)$/,
    );
    const quoteMatch = url.pathname.match(/^\/api\/quotes\/([^/]+)$/);
    if (url.pathname !== "/api/state" && !match && !quoteMatch) return next();
    const reply = (status: number, data: unknown) => {
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end(JSON.stringify(data));
    };
    if (!requestUser(req)) return reply(401, { error: "请先登录" });
    try {
      if (req.method === "GET") {
        if (quoteMatch)
          return reply(
            200,
            await store.quote(decodeURIComponent(quoteMatch[1])),
          );
        if (match)
          return reply(
            200,
            match[2] === "exports"
              ? { exports: await store.exports(decodeURIComponent(match[1])) }
              : {
                  revisions: await store.revisions(
                    decodeURIComponent(match[1]),
                  ),
                },
          );
        return reply(200, await store.state());
      }
      if ((quoteMatch ? req.method !== "PATCH" : req.method !== "PUT") || match)
        return reply(405, { error: "不支持的请求" });
      if (req.headers.origin) {
        try {
          if (new URL(req.headers.origin).host !== req.headers.host)
            return reply(403, { error: "不允许跨站保存" });
        } catch {
          return reply(403, { error: "请求来源无效" });
        }
      }
      if (!req.headers["content-type"]?.startsWith("application/json"))
        return reply(415, { error: "请使用 JSON 数据" });
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        size += Buffer.byteLength(chunk);
        if (size > 80 * 1024 * 1024) throw new ApiError(413, "工作区超过80MiB");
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
        Object.keys(body).some(
          (k) =>
            !(
              quoteMatch ? ["baseRevision", "quote"] : ["baseRevision", "data"]
            ).includes(k),
        )
      )
        throw new ApiError(400, "保存请求格式错误");
      if (!Number.isSafeInteger(body?.baseRevision) || body.baseRevision < 0)
        throw new ApiError(400, "修订无效");
      if (quoteMatch) {
        if (!body.quote || typeof body.quote !== "object")
          throw new ApiError(400, "报价格式错误");
        return reply(
          200,
          await store.patchQuote(
            decodeURIComponent(quoteMatch[1]),
            body.baseRevision,
            body.quote,
            requestUser(req)?.role || "member",
          ),
        );
      }
      const data = validateData(body.data);
      return reply(
        200,
        await store.save(
          body.baseRevision,
          data,
          requestUser(req)?.role || "member",
        ),
      );
    } catch (e) {
      reply(e instanceof ApiError ? e.status : 503, {
        error:
          e instanceof ApiError
            ? e.message
            : "数据库不可用，请检查本地数据库服务",
        ...(e instanceof ApiError && "revision" in e
          ? { revision: e.revision }
          : {}),
      });
    }
  };
  return middleware;
}
export function stateApi(): Plugin {
  return {
    name: "state-api",
    configureServer(s) {
      s.middlewares.use(stateMiddleware());
    },
    configurePreviewServer(s) {
      s.middlewares.use(stateMiddleware());
    },
  };
}

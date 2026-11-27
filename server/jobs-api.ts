import type { Plugin, Connect } from "vite";
import { requestUser, checkWrite } from "./auth.ts";
import { jobState, retryJob } from "./jobs.ts";
import { ApiError } from "./validation.ts";
const retries = new Map<string, { count: number; until: number }>();
export function jobsMiddleware(): Connect.NextHandleFunction {
  const middleware: Connect.NextHandleFunction = async (req, res, next) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (!url.pathname.startsWith("/api/jobs/")) return next();
    const reply = (status: number, data: unknown) => {
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end(JSON.stringify(data));
    };
    if (!requestUser(req)) return reply(401, { error: "请先登录" });
    const match = url.pathname.match(
      /^\/api\/jobs\/([a-f0-9-]{36})(\/retry)?$/,
    );
    if (!match) return reply(404, { error: "任务不存在" });
    try {
      if (match[2]) {
        if (req.method !== "POST") return reply(405, { error: "不支持的请求" });
        checkWrite(req);
        const user = requestUser(req)!;
        const now = Date.now();
        for (const [k, v] of retries) if (v.until < now) retries.delete(k);
        const window = retries.get(user.id) || { count: 0, until: now + 60000 };
        if (++window.count > 10)
          throw new ApiError(429, "重试过多，请一分钟后再试");
        retries.set(user.id, window);
        let size = 0;
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          size += Buffer.byteLength(chunk);
          if (size > 8192) throw new ApiError(413, "重试请求超过8KiB");
          chunks.push(Buffer.from(chunk));
        }
        let body;
        try { body = size ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}; }
        catch { throw new ApiError(400, "重试内容无法读取"); }
        if (!body || typeof body !== "object" || Array.isArray(body))
          throw new ApiError(400, "重试内容无法读取");
        const result = await retryJob(match[1], user.role, body.sealHash);
        return "result" in result
          ? reply(200, result.result)
          : reply(202, result);
      }
      if (req.method !== "GET") return reply(405, { error: "不支持的请求" });
      reply(200, await jobState(match[1]));
    } catch (e) {
      reply(e instanceof ApiError ? e.status : 503, {
        error: e instanceof ApiError ? e.message : "数据库不可用",
      });
    }
  };
  return middleware;
}
export function jobsApi(): Plugin {
  return {
    name: "jobs-api",
    configureServer(s) {
      s.middlewares.use(jobsMiddleware());
    },
    configurePreviewServer(s) {
      s.middlewares.use(jobsMiddleware());
    },
  };
}

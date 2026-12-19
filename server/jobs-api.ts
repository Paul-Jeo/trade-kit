import {defineApi, jsonReply, readJson, uuidPattern} from './api-plugin.ts';
import type {Connect} from "vite";
import { requestUser, checkWrite, perMinute } from "./auth.ts";
import { jobState, retryJob } from "./jobs.ts";
import { ApiError } from "./api-error.ts";
const limit = perMinute(10, "重试过多，请一分钟后再试");
export function jobsMiddleware(): Connect.NextHandleFunction {
  return async (req, res, next) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (!url.pathname.startsWith("/api/jobs/")) return next();
    const reply = jsonReply(res);
    const user = requestUser(req);
    if (!user) return reply(401, { error: "请先登录" });
    const match = url.pathname.match(
      /^\/api\/jobs\/([^/]+)(\/retry)?$/,
    );
    if (!match || !uuidPattern.test(match[1])) return reply(404, { error: "任务不存在" });
    try {
      if (match[2]) {
        if (req.method !== "POST") return reply(405, { error: "不支持的请求" });
        checkWrite(req);
        limit(user.id);
        const body = await readJson(req, 8192, "重试请求超过8KiB", { empty: true, invalid: "重试内容无法读取" });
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
}

export const jobsApi = defineApi('jobs-api', jobsMiddleware);

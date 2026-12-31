import { ApiError } from "../api-error.ts";
import { defineApi, jsonReply } from "../api-plugin.ts";
import { openAccess, requestUser } from "../auth.ts";
import { getOverviewPriorityQueue } from "./priority-queue.ts";

export const overviewApi = defineApi("overview-api", () => async (req, res, next) => {
  const { pathname, searchParams } = new URL(req.url || "/", "http://localhost");
  if (!/^\/api\/overview(?:\/|$)/.test(pathname)) return next();
  const reply = jsonReply(res, "private, no-store");
  if (openAccess()) return reply(403, { error: "免登录模式下未启用 AI 优先行动队列" });
  const user = requestUser(req);
  if (!user) return reply(401, { error: "请先登录" });
  try {
    if (pathname !== "/api/overview/priority-queue") return next();
    if (req.method !== "GET") return reply(405, { error: "不支持的请求" });
    const companyId = searchParams.get("companyId") ?? undefined;
    const asOf = searchParams.get("asOf") ?? undefined;
    const queue = await getOverviewPriorityQueue(user, { companyId, asOf });
    return reply(200, queue);
  } catch (error) {
    if (error instanceof ApiError) return reply(error.status, { error: error.message });
    return reply(503, { error: "今日优先行动队列暂时不可用，请稍后重试" });
  }
});

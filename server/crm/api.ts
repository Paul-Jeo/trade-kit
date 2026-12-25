import type { CrmEvent } from "../../src/crm-domain.ts";
import { ApiError } from "../api-error.ts";
import { defineApi, jsonReply, readJson } from "../api-plugin.ts";
import { checkWrite, requestUser } from "../auth.ts";
import { executeCrmActions, getCrmEvents, getCrmSnapshot, getCustomerTimeline, migrateWorkspaceToSidecar } from "./store.ts";
import { extractThread, getCustomerSuggestions } from "./extraction/store.ts";
import { runCrmFiling } from "./filing-engine.ts";
import { denied, id, invalid, object, parseFilter, uuid } from "./validation.ts";

export const crmApi = defineApi("crm-api", () => async (req, res, next) => {
  const { pathname, searchParams } = new URL(req.url || "/", "http://localhost");
  if (!/^\/api\/crm(?:\/|$)/.test(pathname)) return next();
  const reply = jsonReply(res);
  if (process.env.QUOTE_CRM_DISABLED === "1") return reply(503, { error: "CRM 已停用" });
  const user = requestUser(req);
  if (!user) return reply(401, { error: "请先登录" });
  try {
    const match = pathname.match(/^\/api\/crm\/customers\/([^/]+)\/(actions|timeline|suggestions)$/);
    const extract = pathname.match(/^\/api\/crm\/threads\/([^/]+)\/extract$/);
    if (!match && !extract && !["/api/crm/snapshot", "/api/crm/events", "/api/crm/actions", "/api/crm/migrate", "/api/crm/filing"].includes(pathname)) return next();
    const customerId = match && id(decodeURIComponent(match[1]));
    if (req.method === "GET" && customerId && match?.[2] === "suggestions") {
      const threadId = searchParams.has("threadId") ? uuid(searchParams.get("threadId")) : undefined;
      return reply(200, await getCustomerSuggestions(user, customerId, threadId));
    }
    if (req.method === "GET" && pathname === "/api/crm/snapshot")
      return reply(200, await getCrmSnapshot(user, parseFilter(searchParams)));
    if (req.method === "GET" && pathname === "/api/crm/events") {
      const limit = searchParams.has("limit") ? Number(searchParams.get("limit")) : undefined;
      const cursor = searchParams.has("cursor") ? id(searchParams.get("cursor")) : undefined;
      const kind = searchParams.has("kind") ? id(searchParams.get("kind")) as CrmEvent["kind"] : undefined;
      const customerIdParam = searchParams.has("customerId") ? id(searchParams.get("customerId")) : undefined;
      return reply(200, await getCrmEvents(user, { limit, cursor, kind, customerId: customerIdParam }));
    }
    if (req.method === "GET" && customerId && match?.[2] === "timeline") {
      const limit = searchParams.has("limit") ? Number(searchParams.get("limit")) : undefined;
      const cursor = searchParams.has("cursor") ? id(searchParams.get("cursor")) : undefined;
      return reply(200, await getCustomerTimeline(user, customerId, { limit, cursor }));
    }
    if (req.method === "POST") {
      checkWrite(req);
      if (extract) {
        const body: unknown = await readJson(req, 1024, "请求超过 1 KiB", { empty: true });
        object(body, ["force"]);
        if (body.force !== undefined && typeof body.force !== "boolean") invalid();
        return reply(200, await extractThread(user, uuid(decodeURIComponent(extract[1])), body.force === true));
      }
      if (pathname === "/api/crm/filing") {
        const body: unknown = await readJson(req, 256 * 1024, "建档请求超过 256 KiB");
        return reply(200, await runCrmFiling(user, body));
      }
      if (pathname === "/api/crm/migrate") {
        if (user.role !== "admin") denied();
        const body: unknown = await readJson(req, 1024, "迁移请求超过 1 KiB");
        object(body, ["dryRun"]);
        if (typeof body.dryRun !== "boolean") invalid();
        return reply(200, await migrateWorkspaceToSidecar(user, { dryRun: body.dryRun }));
      }
      if (pathname === "/api/crm/actions" || match?.[2] === "actions") {
        const request = await readJson(req, 256 * 1024, "CRM 请求超过 256 KiB");
        return reply(200, await executeCrmActions(user, request, customerId ?? undefined));
      }
    }
    return reply(405, { error: "不支持的请求" });
  } catch (error) {
    if (error instanceof ApiError) return reply(error.status, { error: error.message,
      ...("versions" in error ? { versions: error.versions } : {}) });
    if (error instanceof URIError) return reply(400, { error: "客户编号无效" });
    if (error && typeof error === "object" && "code" in error && error.code === "23505")
      return reply(409, { error: "记录已存在，请刷新后重试" });
    return reply(503, { error: "CRM 暂时不可用，请稍后重试" });
  }
});

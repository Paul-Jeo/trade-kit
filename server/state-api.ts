import {defineApi, jsonReply, readJson, uuidPattern} from './api-plugin.ts';
import type {Connect} from "vite";
import { requestUser, checkWrite, openAccess } from "./auth.ts";
import { store } from "./store.ts";
import { ApiError } from "./api-error.ts";
import { validateData } from "./validation.ts";
import { bodyBudget, BusyError, ConcurrencyGate } from "./http/budget.ts";
import { handleInternalChannelsRequest, isInternalChannelsPath } from "./internal-im/api.ts";

// Queue only a possible duplicate from this member. Never read two workspace bodies at once.
const saves = new ConcurrencyGate(1, 2, 10_000);
let saving: { owner: string; runId?: string | null } | undefined;

export function stateMiddleware(): Connect.NextHandleFunction {
  return async (req, res, next) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (isInternalChannelsPath(url.pathname)) {
      return handleInternalChannelsRequest(req, res, url);
    }
    const match = url.pathname.match(
      /^\/api\/quotes\/([^/]+)\/(exports|revisions)$/,
    );
    const quoteMatch = url.pathname.match(/^\/api\/quotes\/([^/]+)$/);
    if (url.pathname !== "/api/state" && !match && !quoteMatch) return next();
    const reply = jsonReply(res);
    const user = requestUser(req);
    if (!user) return reply(401, { error: "请先登录" });
    let release: (() => void) | undefined;
    try {
      if (req.method === "GET") {
        if (quoteMatch) return reply(200, await store.quote(decodeURIComponent(quoteMatch[1])));
        if (match) {
          const id = decodeURIComponent(match[1]);
          return reply(200, match[2] === "exports" ? { exports: await store.exports(id) } : { revisions: await store.revisions(id) });
        }
        return reply(200, await store.state());
      }
      if ((quoteMatch ? req.method !== "PATCH" : req.method !== "PUT") || match)
        return reply(405, { error: "不支持的请求" });
      checkWrite(req, "不允许跨站保存");
      const previous = saving;
      if (!quoteMatch) {
        if (previous && (previous.owner !== user.id || previous.runId === null)) throw new BusyError();
        release = await saves.acquire();
        if (previous && !previous.runId) throw new BusyError();
        saving = { owner: user.id };
      }
      const body = await readJson(req, 80 * 1024 * 1024, "工作区超过80MiB", {budget: bodyBudget});
      const allowed = quoteMatch ? ["baseRevision", "quote"] : ["baseRevision", "data", "prefillRunId"];
      if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(k => !allowed.includes(k)))
        throw new ApiError(400, "保存请求格式错误");
      if (!Number.isSafeInteger(body?.baseRevision) || body.baseRevision < 0)
        throw new ApiError(400, "修订无效");
      if (quoteMatch) {
        if (!body.quote || typeof body.quote !== "object")
          throw new ApiError(400, "报价格式错误");
        return reply(200, await store.patchQuote(decodeURIComponent(quoteMatch[1]), body.baseRevision, body.quote, user.role));
      }
      if (previous && body.prefillRunId !== previous.runId) throw new BusyError();
      if (saving) saving.runId = typeof body.prefillRunId === "string" ? body.prefillRunId : null;
      if (body.prefillRunId !== undefined) {
        if (openAccess()) throw new ApiError(403, "请使用个人账号登录");
        if (typeof body.prefillRunId !== "string" || !uuidPattern.test(body.prefillRunId)) throw new ApiError(400, "预填编号无效");
        return reply(200, await store.save(body.baseRevision, validateData(body.data, true, { allowLegacyTermNumbers: true }), user.role,
          { runId: body.prefillRunId, ownerMemberId: user.id }));
      }
      return reply(200, await store.save(body.baseRevision, validateData(body.data, true, { allowLegacyTermNumbers: true }), user.role));
    } catch (e) {
      if (req.aborted || res.destroyed) return;
      if (e instanceof BusyError) res.setHeader("Retry-After", "2");
      reply(e instanceof ApiError ? e.status : 503, {
        error:
          e instanceof ApiError
            ? e.message
            : "数据库不可用，请检查本地数据库服务",
        ...(e instanceof ApiError && "appliedQuoteId" in e ? { appliedQuoteId: e.appliedQuoteId } : {}),
        ...(e instanceof ApiError && "revision" in e
          ? { revision: e.revision }
          : {}),
      });
    } finally {
      if (release) {
        saving = undefined;
        release();
      }
    }
  };
}

export const stateApi = defineApi('state-api', stateMiddleware);

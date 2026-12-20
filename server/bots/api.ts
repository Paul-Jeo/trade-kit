import { BOT_ORDER_PREFILL_SCHEMA_VERSION, BOT_MAX_COMMIT_BODY_BYTES, BOT_MAX_CONTROL_BODY_BYTES, BOT_REVIEW_PAGE_LIMIT, BOT_SCHEMA_VERSION } from "../../src/bot-types.ts";
import { ApiError } from "../api-error.ts";
import { defineApi, jsonReply, readJson } from "../api-plugin.ts";
import { checkWrite, openAccess, requestUser } from "../auth.ts";
import { bodyBudget } from "../http/budget.ts";
import { requestUrl } from "../http/guards.ts";
import { actor, bad, fields, forbidden, guard, missing, number, operation, patch, prefillFields, uuid } from "./validation.ts";
import { claim, getRun, policy, prove, register, release, renew, savePolicy, transaction } from "./scheduler.ts";
import { prefillContext, prefillCommit, proposals } from "./prefill.ts";
import { silentFollowups } from "./silent.ts";
import { commit, context, createRun, me, onClaim, review, start } from "./store.ts";
import {
  appendBotChatMessage,
  createBotAutomation,
  createBotChat,
  createBotProfile,
  deleteBotAutomation,
  deleteBotChat,
  deleteBotProfile,
  ensureBotWorkspaceTables,
  getBotWorkspace,
  markAutomationRead,
  syncAutomationCards,
  listBotChatMessages,
  updateBotAutomation,
  updateBotChat,
  updateBotProfile,
} from "./workspace-bots.ts";

export const botsApi = defineApi("bots-api", () => async (req, res, next) => {
  if (!/^\/api\/bots(?:\/|$)/.test(req.url ?? "")) return next();
  const reply = jsonReply(res, "private, no-store");
  try {
    const { pathname, searchParams } = requestUrl(req);
    const path = pathname.slice("/api/bots".length);
    if (openAccess()) forbidden();
    const user = requestUser(req);
    if (!user) throw new ApiError(401, "请先登录");
    const a = actor(req, user);
    await ensureBotWorkspaceTables();
    if (req.method === "GET" && path === "/me") return reply(200, await me(a));
    guard();
    const run = /^\/runs\/([^/]+)(?:\/(renew|release|extract-context|prefill-context|prefill-commit)|\/jobs\/([^/]+)\/(start|extract-commit))?$/.exec(path);
    const profileMatch = /^\/profiles(?:\/([^/]+)(?:\/(chats|automations))?)?$/.exec(path);
    const chatMatch = /^\/chats\/([^/]+)(?:\/(messages|mark-automation-read))?$/.exec(path);
    const autoMatch = /^\/automations\/([^/]+)$/.exec(path);

    if (req.method === "GET") {
      if (path === "/workspace") return reply(200, await transaction(a, c => getBotWorkspace(c, a)));
      if (chatMatch && chatMatch[2] === "messages") {
        return reply(200, await transaction(a, c => listBotChatMessages(c, a, chatMatch[1])));
      }
      if (run && !run[2] && !run[3]) return reply(200, await transaction(a, c => getRun(c, a, uuid(run[1]))));
      if (path === "/silent-followups") return reply(200, await transaction(a, c => silentFollowups(c, a)));
      if (path === "/prefills") return reply(200, { proposals: await transaction(a, c => proposals(c, a)) });
      const prefill = /^\/prefills\/([^/]+)$/.exec(path);
      if (prefill) return reply(200, (await transaction(a, c => proposals(c, a, uuid(prefill[1]))))[0]);
      if (path !== "/review") missing();
      const limit = number(Number(searchParams.get("limit") ?? BOT_REVIEW_PAGE_LIMIT), 1, BOT_REVIEW_PAGE_LIMIT);
      return reply(200, await transaction(a, c => review(c, a, limit, searchParams.get("cursor"))));
    }
    checkWrite(req);
    if (req.headers.origin === undefined || a.device || req.headers["x-bot-device-token"] !== undefined) {
      if (!a.device) forbidden();
      await transaction(a, async c => prove(await policy(c, a, false), a));
    }
    const isLargeBody = Boolean(
      run?.[4] === "extract-commit"
      || run?.[2] === "prefill-commit"
      || profileMatch
      || chatMatch
      || autoMatch,
    );
    const body: unknown = await readJson(req, isLargeBody ? Math.max(BOT_MAX_COMMIT_BODY_BYTES, 131072) :
      BOT_MAX_CONTROL_BODY_BYTES, "提交的数据过大", { empty: true, budget: bodyBudget });

    // Orca-aligned custom Bots, Chats, Messages & Automations CRUD
    if (profileMatch) {
      const [, botId, sub] = profileMatch;
      if (!botId && req.method === "POST") return reply(200, await transaction(a, c => createBotProfile(c, a, body)));
      if (botId && !sub && req.method === "PATCH") return reply(200, await transaction(a, c => updateBotProfile(c, a, botId, body)));
      if (botId && !sub && req.method === "DELETE") return reply(200, await transaction(a, c => deleteBotProfile(c, a, botId)));
      if (botId && sub === "chats" && req.method === "POST") return reply(200, await transaction(a, c => createBotChat(c, a, botId, body)));
      if (botId && sub === "automations" && req.method === "POST") return reply(200, await transaction(a, c => createBotAutomation(c, a, botId, body)));
      missing();
    }
    if (chatMatch) {
      const [, chatId, sub] = chatMatch;
      if (!sub && req.method === "PATCH") return reply(200, await transaction(a, c => updateBotChat(c, a, chatId, body)));
      if (!sub && req.method === "DELETE") return reply(200, await transaction(a, c => deleteBotChat(c, a, chatId)));
      if (sub === "mark-automation-read" && req.method === "POST") return reply(200, await transaction(a, c => markAutomationRead(c, a, chatId, body)));
      if (sub === "messages" && req.method === "POST") return reply(200, await transaction(a, c => appendBotChatMessage(c, a, chatId, body)));
      missing();
    }
    if (autoMatch) {
      const [, autoId] = autoMatch;
      if (req.method === "PATCH") return reply(200, await transaction(a, c => updateBotAutomation(c, a, autoId, body)));
      if (req.method === "DELETE") return reply(200, await transaction(a, c => deleteBotAutomation(c, a, autoId)));
      missing();
    }
    if (req.method === "PATCH" && path === "/me/policy") {
      const update = patch(body);
      return reply(200, await transaction(a, async c => {
        const result = await savePolicy(c, a, update);
        await syncAutomationCards(c, a);
        return result;
      }));
    }
    if (req.method === "DELETE" && path.startsWith("/devices/")) {
      fields(body, []);
      const revokeDeviceId = uuid(path.slice(9));
      return reply(200, await transaction(a, async c => {
        const result = await savePolicy(c, a, { revokeDeviceId });
        await syncAutomationCards(c, a);
        return result;
      }));
    }
    if (req.method !== "POST") missing();
    if (path === "/devices") {
      fields(body, ["fingerprintShort","label"]);
      const { fingerprintShort, label = "本机" } = body;
      if (typeof fingerprintShort !== "string" || !/^[0-9a-f]{12}$/.test(fingerprintShort) ||
          typeof label !== "string" || !label.trim() || label.length > 60 || label.includes("\0")) bad();
      return reply(200, await transaction(a, c => register(c, a, fingerprintShort, label)));
    }
    if (path === "/runs") {
      fields(body, ["kind","operationId","threadId","companyId","automationId","autoSyncUnbound"]);
      if (body.kind === "order_prefill") {
        if (body.automationId !== undefined || body.autoSyncUnbound !== undefined) bad();
        const { companyId } = body;
        if (typeof companyId !== "string" || !companyId.trim() || companyId.includes("\0") || !body.threadId) bad();
        const thread = uuid(body.threadId), id = operation(body.operationId);
        return reply(200, await transaction(a, c => createRun(c, a, id, thread, companyId)));
      }
      if (body.companyId !== undefined) bad();
      if (body.kind !== "crm_daily") bad();
      const id = operation(body.operationId), thread = body.threadId === undefined ? undefined : uuid(body.threadId);
      const automationId = body.automationId === undefined ? undefined : uuid(body.automationId);
      if (body.autoSyncUnbound !== undefined && typeof body.autoSyncUnbound !== "boolean") bad();
      return reply(200, await transaction(a, c => createRun(c, a, id, thread, undefined, body.autoSyncUnbound === true, automationId)));
    }
    if (path === "/claim") {
      fields(body, ["autoSyncUnbound"]);
      if (body.autoSyncUnbound !== undefined && typeof body.autoSyncUnbound !== "boolean") bad();
      const result = await transaction(a, async c => {
        const lease = await claim(c, a);
        await onClaim(c, a, lease?.trigger === "scheduled" ? lease.runId : undefined, body.autoSyncUnbound === true);
        return lease;
      });
      return reply(result ? 200 : 204, result);
    }
    if (!run) missing();
    const id = uuid(run[1]);
    if (run[2] === "renew") {
      fields(body, ["stage"]);
      const { stage } = body;
      if (stage !== "preparing" && stage !== "running" && stage !== "committing") bad();
      return reply(200, await transaction(a, c => renew(c, a, id)));
    }
    if (run[2] === "release") {
      fields(body, ["reason"]);
      const { reason } = body;
      if (reason !== "paused" && reason !== "sleeping" && reason !== "cancelled" &&
          reason !== "device_busy" && reason !== "retry_later" && reason !== "completed") bad();
      return reply(200, await transaction(a, async c => {
        const result = await release(c, a, id, reason);
        await syncAutomationCards(c, a);
        return result;
      }));
    }
    if (run[2] === "prefill-context") {
      fields(body, ["operationId"]);
      return reply(200, await prefillContext(a, id, operation(body.operationId)));
    }
    if (run[2] === "prefill-commit") {
      prefillFields(body, ["operationId","contextDigest","schemaVersion","result"]);
      if (body.schemaVersion !== BOT_ORDER_PREFILL_SCHEMA_VERSION || typeof body.contextDigest !== "string") bad();
      return reply(200, await prefillCommit(a, id, operation(body.operationId), body.contextDigest, body.result));
    }
    if (run[2] === "extract-context") {
      fields(body, ["operationId","expectedStep"]);
      const result = await context(a, id, operation(body.operationId), number(body.expectedStep, 0));
      return reply(!result ? 204 : result.status === "preparing" ? 202 : 200, result);
    }
    const jobId = uuid(run[3]);
    if (run[4] === "start") {
      fields(body, []);
      return reply(200, await start(a, id, jobId));
    }
    fields(body, ["operationId","contextDigest","schemaVersion","result"]);
    if (body.schemaVersion !== BOT_SCHEMA_VERSION || typeof body.contextDigest !== "string") bad();
    return reply(200, await commit(a, id, jobId, operation(body.operationId), body.contextDigest, body.result));
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 503;
    if (status === 503 || status === 429) res.setHeader("Retry-After", "30");
    reply(status, { error: error instanceof ApiError ? error.message : "整理服务暂不可用，请稍后重试" });
  }
});

import { VELA_CORE_MAX_FRAME_BYTES } from "../../src/bot-tools.ts";
import { BOT_ORDER_PREFILL_SCHEMA_VERSION, BOT_MAX_COMMIT_BODY_BYTES, BOT_MAX_CONTROL_BODY_BYTES, BOT_REVIEW_PAGE_LIMIT, BOT_SCHEMA_VERSION } from "../../src/bot-types.ts";
import { ApiError } from "../api-error.ts";
import { defineApi, jsonReply, readJson } from "../api-plugin.ts";
import { checkWrite, openAccess, requestUser } from "../auth.ts";
import { bodyBudget } from "../http/budget.ts";
import { checkBinaryWrite, requestUrl } from "../http/guards.ts";
import { parseBotAttachment } from "./attachments.ts";
import { actor, bad, diagnostic, fields, deviceRequired, forbidden, guard, missing, number, operation, patch, prefillFields, uuid } from "./validation.ts";
import { core } from "./core.ts";
import { decisions, resolveDecision } from "./decisions.ts";
import { orchestration } from "./orchestration.ts";
import {
  BUILT_IN_BOT_WORKFLOWS,
  runProspectingAutopilot,
  type ProspectingAutopilotOptions,
} from "./prospecting-autopilot.ts";
import { inbox, markInbox } from "./inbox.ts";
import { claimTask, taskAction, triggerTask } from "./tasks.ts";
import { dueSends, editDraft, reportSend, reserveSend, saveTakeover, takeoverAccounts } from "../chat/takeover.ts";
import { hash } from "../store.ts";
import { cancelRun, claim, getRun, policy, prove, register, release, renew, savePolicy, transaction } from "./scheduler.ts";
import { prefillContext, prefillCommit, proposals } from "./prefill.ts";
import { silentFollowups } from "./silent.ts";
import { commit, context, contextBatch, createRun, crmUpdates, me, onClaim, review, start, undoCrmUpdate } from "./store.ts";
import {
  appendBotChatMessage,
  createBotAutomation,
  createBotChat,
  createBotProfile,
  deleteBotAutomation,
  deleteBotChat,
  deleteBotProfile,
  ensureBotWorkspaceTables,
  findBotChatByScope,
  DocumentConflict,
  documentHistory,
  patchDocument,
  saveGrants,
  getBotWorkspace,
  markAutomationRead,
  rewindBotChatMessages,
  syncAutomationCards,
  listBotChatMessages,
  updateBotAutomation,
  unbindProviderChats,
  updateBotChat,
  updateBotProfile,
} from "./workspace-bots.ts";

export function createBotsApi(options: ProspectingAutopilotOptions = {}) {
  return defineApi("bots-api", () => async (req, res, next) => {
  if (!/^\/api\/bots(?:\/|$)/.test(req.url ?? "")) return next();
  const reply = jsonReply(res, "private, no-store");
  try {
    const { pathname, searchParams } = requestUrl(req);
    const path = pathname.slice("/api/bots".length);
    if (openAccess()) forbidden();
    const user = requestUser(req);
    if (!user) throw new ApiError(401, "请先登录");
    const a = actor(req, user);
    const managed = /^\/(plans|quick-actions|decisions\/pending|workflows)(?:\/|$)/.test(path);
    if (managed || path.startsWith("/decisions") || path.startsWith("/crm-updates")) {
      if (req.headers["x-presentation-mode"] || req.headers["x-client-mode"] ||
          /\/share\//i.test(req.headers.referer ?? "") || managed && (req.headers["x-bot-view"] !== "internal" ||
          a.device || req.headers["x-bot-device-token"] !== undefined)) forbidden();
    }
    await ensureBotWorkspaceTables();
    if (req.method === "GET" && path === "/me") return reply(200, await me(a));
    guard();
    if (path === "/workflows" && req.method === "GET") {
      return reply(200, { workflows: BUILT_IN_BOT_WORKFLOWS });
    }
    if (path === "/workflows/prospecting_autopilot/run" && req.method === "POST") {
      checkWrite(req);
      if (!req.headers.origin) forbidden();
      const input = await readJson(req, BOT_MAX_COMMIT_BODY_BYTES, "提交的数据过大", { budget: bodyBudget });
      return reply(200, await runProspectingAutopilot(a, input, options));
    }
    if (managed) {
      if (req.method === "GET") return reply(200,await orchestration(a,"GET",path,searchParams));
      checkWrite(req);
      if (!req.headers.origin) forbidden();
      const input = await readJson(req,BOT_MAX_COMMIT_BODY_BYTES,"提交的数据过大",{budget:bodyBudget});
      return reply(200,await orchestration(a,req.method ?? "",path,searchParams,input));
    }
    const run = /^\/runs\/([^/]+)(?:\/(renew|release|cancel|extract-context|extract-context-batch|prefill-context|prefill-commit)|\/jobs\/([^/]+)\/(start|extract-commit))?$/.exec(path);
    const profileMatch = /^\/profiles(?:\/([^/]+)(?:\/(chats|automations|documents|documents\/history|grants))?)?$/.exec(path);
    const decision = /^\/decisions\/([^/]+)\/resolve$/.exec(path);
    const delivery = /^\/takeover\/(drafts|reserve-send|auto-send-result)\/([^/]+)$/.exec(path);
    const takeover = /^\/takeover\/([^/]+)$/.exec(path);
    const task = /^\/tasks\/([^/]+)\/(renew|commit|release)$/.exec(path);
    const corePath = /^\/core\/(open|call|close)$/.exec(path);
    const chatMatch = /^\/chats\/([^/]+)(?:\/(messages|mark-automation-read|rewind))?$/.exec(path);
    const autoMatch = /^\/automations\/([^/]+)$/.exec(path);

    if (req.method === "GET") {
      if (profileMatch?.[2] === "documents/history") return reply(200, await transaction(a,
        c => documentHistory(c,a,profileMatch[1],searchParams.get("kind"))));
      if (path === "/decisions") return reply(200, await transaction(a, c => decisions(c,a,searchParams.get("status") ?? "pending",searchParams.get("botId"))));
      if (path === "/takeover") return reply(200, await transaction(a, c => takeoverAccounts(c,a,undefined,searchParams.get("botId"))));
      if (path === "/takeover/due-sends") return reply(200, await transaction(a, c => dueSends(c,a)));
      if (path === "/crm-updates") return reply(200, await transaction(a, c => crmUpdates(c, a,
        searchParams.get("customerId"), number(Number(searchParams.get("limit") ?? 10), 1, 50))));
      if (path === "/inbox") return reply(200, await transaction(a, c => inbox(c,a,searchParams)));
      if (path === "/workspace") return reply(200, await transaction(a, c => getBotWorkspace(c, a)));
      if (path === "/chats/by-scope") {
        return reply(200, await transaction(a, c =>
          findBotChatByScope(c, a, searchParams.get("botId") ?? "", searchParams.get("contextScopeKey"))));
      }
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
    const parseAttachment = path === "/attachments/parse" && req.method === "POST";
    if (parseAttachment) checkBinaryWrite(req);
    else checkWrite(req);
    if (req.headers.origin === undefined || a.device || req.headers["x-bot-device-token"] !== undefined) {
      if (!a.device) deviceRequired();
      if (!corePath) await transaction(a, async c => prove(await policy(c, a, false), a));
    }
    if (parseAttachment) return reply(200, await parseBotAttachment(req, res));
    const isLargeBody = Boolean(
      run?.[4] === "extract-commit"
      || run?.[2] === "prefill-commit"
      || profileMatch
      || chatMatch
      || autoMatch,
    );
    const body: unknown = await readJson(req, corePath ? VELA_CORE_MAX_FRAME_BYTES : task?.[2] === "commit" ? 65536 : isLargeBody ? Math.max(BOT_MAX_COMMIT_BODY_BYTES, 131072) :
      BOT_MAX_CONTROL_BODY_BYTES, "提交的数据过大", { empty: true, budget: bodyBudget });

    if (delivery && delivery[1] === "drafts" && req.method === "PATCH")
      return reply(200, await transaction(a,c => editDraft(c,a,delivery[2],body)));
    if (delivery && delivery[1] === "reserve-send" && req.method === "POST")
      return reply(200, await transaction(a,c => reserveSend(c,a,delivery[2],body)));
    if (delivery && delivery[1] === "auto-send-result" && req.method === "POST")
      return reply(200, await transaction(a,c => reportSend(c,a,delivery[2],body)));
    if (takeover && req.method === "PATCH") return reply(200, await transaction(a, c => saveTakeover(c,a,takeover[1],body)));
    if (req.method === "POST") {
      if (path === "/chats/unbind") return reply(200, await transaction(a, c => unbindProviderChats(c, a, body)));
      if (corePath) return reply(200, await core(a,corePath[1],body));
      const undo = /^\/crm-updates\/([^/]+)\/undo$/.exec(path);
      if (undo) {
        if (!req.headers.origin || a.device) forbidden();
        return reply(200, await transaction(a, c => undoCrmUpdate(c, a, uuid(undo[1]))));
      }
      if (decision) {
        if (!req.headers.origin || a.device) forbidden();
        return reply(200, await transaction(a, c => resolveDecision(c,a,decision[1],body)));
      }
      if (path === "/inbox/mark") return reply(200, await transaction(a, c => markInbox(c,a,body)));
      if (path === "/tasks/trigger") return reply(200, await transaction(a, c => triggerTask(c,a,body)));
      if (task) return reply(200, await transaction(a, c => taskAction(c,a,task[1],task[2],body)));
    }

    // Orca-aligned custom Bots, Chats, Messages & Automations CRUD
    if (profileMatch) {
      const [, botId, sub] = profileMatch;
      if (botId && sub === "documents" && req.method === "PATCH") return reply(200, await transaction(a, c => patchDocument(c,a,botId,body)));
      if (botId && sub === "grants" && req.method === "PATCH") return reply(200, await transaction(a, c => saveGrants(c,a,botId,body)));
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
      if (sub === "rewind" && req.method === "POST") return reply(200, await transaction(a, c => rewindBotChatMessages(c, a, chatId, body)));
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
      fields(body, ["kind","operationId","threadId","threadIds","accountIds","scopeMode","companyId","automationId","autoSyncUnbound"]);
      if (body.kind === "order_prefill") {
        if (body.automationId !== undefined || body.autoSyncUnbound !== undefined ||
            body.threadIds !== undefined || body.accountIds !== undefined || body.scopeMode !== undefined) bad();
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
      const scopeOptions =
        body.scopeMode !== undefined || body.threadIds !== undefined || body.accountIds !== undefined
          ? { scopeMode: body.scopeMode, threadIds: body.threadIds, accountIds: body.accountIds }
          : undefined;
      return reply(200, await transaction(a, c => createRun(c, a, id, thread, undefined, body.autoSyncUnbound === true, automationId, scopeOptions)));
    }
    if (path === "/claim" || path === "/dispatch/claim") {
      fields(body, ["autoSyncUnbound"]);
      if (body.autoSyncUnbound !== undefined && typeof body.autoSyncUnbound !== "boolean") bad();
      const dispatch = path === "/dispatch/claim";
      const result = await transaction(a, async c => {
        const lease = await claim(c, a);
        if (lease) return { track: "legacy", lease } as const;
        const task = dispatch && await claimTask(c, a);
        return task ? { track: "task", task } as const :
          { track: "idle", nextCheckAt: new Date(Date.now()+30000).toISOString() } as const;
      });
      if (result.track === "legacy") {
        const { lease } = result;
        const holder = { ...a, generation: lease.generation, lease: hash(lease.leaseToken) };
        await transaction(holder, c => onClaim(c, holder, lease.trigger === "scheduled" ? lease.runId : undefined,
          body.autoSyncUnbound === true));
        return reply(200, dispatch ? result : lease);
      }
      return dispatch ? reply(200, result) : reply(204, undefined);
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
      fields(body, ["reason","errorDetail"]);
      const { reason } = body;
      if (reason !== "paused" && reason !== "sleeping" && reason !== "cancelled" &&
          reason !== "device_busy" && reason !== "retry_later" && reason !== "completed") bad();
      return reply(200, await transaction(a, async c => {
        const result = await release(c, a, id, reason, diagnostic(body.errorDetail));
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
    if (run[2] === "cancel") {
      fields(body, []);
      return reply(200, await transaction(a, async c => {
        const result = await cancelRun(c, a, id);
        await syncAutomationCards(c, a);
        return result;
      }));
    }
    if (run[2] === "extract-context") {
      fields(body, ["operationId","expectedStep"]);
      const result = await context(a, id, operation(body.operationId), number(body.expectedStep, 0));
      return reply(!result ? 204 : result.status === "preparing" ? 202 : 200, result);
    }
    if (run[2] === "extract-context-batch") {
      fields(body, ["operationId","expectedStep","maxItems"]);
      const maxItems = body.maxItems === undefined ? 8 : number(body.maxItems, 1, 10);
      const result = await contextBatch(a, id, operation(body.operationId), number(body.expectedStep, 0), maxItems);
      return reply(200, result ?? { status: "done" });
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
    const details = error instanceof ApiError ? error : undefined;
    const retryAfterSec = details && "retryAfterSec" in details ? details.retryAfterSec :
      status === 503 || status === 429 ? 30 : undefined;
    if (retryAfterSec) res.setHeader("Retry-After", String(retryAfterSec));
    const codes: Record<number,string> = {403:"FORBIDDEN",409:"CONFLICT",413:"TOO_LARGE",429:"RATE_LIMITED",503:"UNAVAILABLE"};
    reply(status, { error: details?.message ?? "整理服务暂不可用，请稍后重试", retryAfterSec,
      code: details && "code" in details ? details.code : codes[status],
      versions: details && "versions" in details ? details.versions : undefined,
      ...(error instanceof DocumentConflict ? { currentDocRevision: error.currentDocRevision, currentBody: error.currentBody } : {}) });
  }
  });
}

export const botsApi = createBotsApi();

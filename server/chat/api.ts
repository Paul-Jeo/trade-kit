import type { IncomingMessage } from "node:http";
import { pipeline } from "node:stream/promises";
import { CHAT_TARGET_LANGUAGES, CHAT_TRANSLATE_TONES, isChatPlatform, type ChatTranslateTone } from "../../src/chat-types.ts";
import type { ChatAccountPatchRequest, ChatSyncMedia, ChatSyncMessage, ChatSyncPayload, ChatSyncThread } from "../../src/chat-types.ts";
import { ApiError } from "../api-error.ts";
import { defineApi, jsonReply, readJson } from "../api-plugin.ts";
import { openAccess, requestUser } from "../auth.ts";
import { requestAbort } from "../http/budget.ts";
import { checkBinaryWrite, checkWrite, perMinute, requestUrl } from "../http/guards.ts";
import { mediaHash, mediaResponseHeaders, openMedia, writeMediaStream } from "./media-store.ts";
import { listReminders } from "./reminders.ts";
import * as chat from "./store.ts";
import { adoptSuggestion, commitSuggest, customerContext, prepareSuggest, quickCustomer, suggest } from "./suggest.ts";
import { translateDraft, translateMessage } from "./translate.ts";

const limitSuggestions = perMinute(30, "生成建议次数过多，请一分钟后再试");

function invalid(): never {
  throw new ApiError(400, "聊天数据格式有误，请检查后重试");
}

function platformFilter(params: URLSearchParams) {
  const values = params.getAll("platform");
  if (!values.length) return undefined;
  if (values.length !== 1 || !isChatPlatform(values[0])) invalid();
  return values[0];
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

async function json(req: IncomingMessage, limit = 8192, tooLarge = "请求超过 8KiB") {
  checkWrite(req);
  const data: unknown = await readJson(req, limit, tooLarge);
  if (!record(data)) invalid();
  return data;
}

function text(value: unknown, max = 256) {
  if (typeof value !== "string" || value.length > max || value.includes("\0")) invalid();
  return value;
}

function required(value: unknown) {
  const s = text(value).trim();
  return s || invalid();
}

function uuid(value: unknown) {
  const s = required(value);
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(s)) invalid();
  return s.toLowerCase();
}

function timestamp(value: unknown) {
  const s = required(value);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(s) || !Number.isFinite(Date.parse(s))) invalid();
  return s;
}

function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) invalid();
  return value;
}

function flag(value: unknown) {
  if (value !== undefined && typeof value !== "boolean") invalid();
  return value;
}

function quickCustomerInput(data: Record<string, unknown>) {
  if (Object.keys(data).some(k => !["name", "contact", "phone", "email", "language", "currency", "note"].includes(k))) invalid();
  const name = required(data.name);
  if ([...name].length > 120) throw new ApiError(400, "客户名称最多 120 个字");
  const optional = (value: unknown, max = 256) => value === undefined ? undefined : text(value, max).trim();
  return { name, contact: optional(data.contact), phone: optional(data.phone), email: optional(data.email),
    language: optional(data.language), currency: optional(data.currency), note: optional(data.note, 4000) };
}

function suggestionInput(data: Record<string, unknown>) {
  if (Object.keys(data).some(k => !["threadId", "userIntent", "targetLang", "companyId", "deepMode", "forceTakeover"].includes(k))) invalid();
  const { deepMode, forceTakeover } = data;
  if (deepMode !== undefined && typeof deepMode !== "boolean") invalid();
  if (forceTakeover !== undefined && typeof forceTakeover !== "boolean") invalid();
  const companyId = data.companyId === undefined ? undefined : text(data.companyId, 128).trim() || invalid();
  const userIntent = data.userIntent === undefined ? "" : text(data.userIntent, 16 * 1024);
  if ([...userIntent].length > 1000) throw new ApiError(400, "回复意图最多 1000 个字");
  return { threadId: uuid(data.threadId), userIntent, companyId, deepMode, forceTakeover,
    targetLang: data.targetLang === undefined ? undefined : text(data.targetLang) };
}

function suggestCommitInput(data: Record<string, unknown>) {
  const allowed = [
    "threadId", "waAccountId", "customerId", "targetLang", "userIntent", "companyId", "kbRevision",
    "deepMode", "forceTakeover", "triggerMessage", "provider", "model", "latencyMs", "usage",
    "prefixMode", "rulesTruncated", "shortened", "defaultCardId", "defaultCardTitle", "rawReply",
  ];
  if (Object.keys(data).some(k => !allowed.includes(k))) invalid();
  const threadId = uuid(data.threadId);
  const waAccountId = uuid(data.waAccountId);
  const customerId = data.customerId === null ? null : text(data.customerId, 128).trim() || invalid();
  const targetLang = text(data.targetLang, 16);
  const userIntent = data.userIntent === undefined ? "" : text(data.userIntent, 16 * 1024);
  if ([...userIntent].length > 1000) throw new ApiError(400, "回复意图最多 1000 个字");
  const companyId = data.companyId === undefined ? undefined : text(data.companyId, 128).trim() || invalid();
  const kbRevision = data.kbRevision === undefined ? undefined : integer(data.kbRevision, 0, 2147483647);
  const deepMode = flag(data.deepMode);
  const forceTakeover = flag(data.forceTakeover);
  let triggerMessage: { id: string; version: string; sentAt: string } | null = null;
  if (data.triggerMessage !== null && data.triggerMessage !== undefined) {
    if (!record(data.triggerMessage)) invalid();
    if (Object.keys(data.triggerMessage).some(k => !["id", "version", "sentAt"].includes(k))) invalid();
    triggerMessage = {
      id: uuid(data.triggerMessage.id),
      version: text(data.triggerMessage.version, 256),
      sentAt: timestamp(data.triggerMessage.sentAt),
    };
  }
  const provider = required(data.provider);
  const model = data.model === undefined ? undefined : text(data.model, 160).trim() || undefined;
  const latencyMs = data.latencyMs === undefined ? undefined : integer(Math.round(Number(data.latencyMs)), 0, 600_000);
  let usage: { promptTokens?: number; cachedTokens?: number } | undefined;
  if (data.usage !== undefined) {
    if (!record(data.usage)) invalid();
    usage = {};
    if (data.usage.promptTokens !== undefined) usage.promptTokens = integer(data.usage.promptTokens, 0, 10_000_000);
    if (data.usage.cachedTokens !== undefined) usage.cachedTokens = integer(data.usage.cachedTokens, 0, 10_000_000);
  }
  const prefixMode: "inline" | "indexed" | undefined = data.prefixMode === undefined ? undefined
    : data.prefixMode === "inline" || data.prefixMode === "indexed" ? data.prefixMode : invalid();
  const rulesTruncated = flag(data.rulesTruncated);
  const shortened = flag(data.shortened);
  const defaultCardId = data.defaultCardId === undefined ? undefined : text(data.defaultCardId, 128).trim() || undefined;
  const defaultCardTitle = data.defaultCardTitle === undefined ? undefined : text(data.defaultCardTitle, 256).trim() || undefined;
  if (!record(data.rawReply)) invalid();
  return {
    threadId, waAccountId, customerId, targetLang, userIntent, companyId, kbRevision,
    deepMode, forceTakeover, triggerMessage, provider, model, latencyMs, usage,
    prefixMode, rulesTruncated, shortened, defaultCardId, defaultCardTitle, rawReply: data.rawReply,
  };
}

function isTone(value: unknown): value is ChatTranslateTone {
  return typeof value === "string" && Object.hasOwn(CHAT_TRANSLATE_TONES, value);
}

function translation(data: Record<string, unknown>) {
  const { mode } = data;
  const targetLang = mode === "message" && data.targetLang === undefined ? "zh" : data.targetLang;
  if (typeof targetLang !== "string" || !Object.hasOwn(CHAT_TARGET_LANGUAGES, targetLang)) {
    throw new ApiError(400, "请选择支持的目标语言");
  }
  const { trigger, priority } = data;
  if (trigger !== undefined && trigger !== "manual" && trigger !== "auto") invalid();
  if (priority !== undefined && priority !== "live" && priority !== "history") invalid();
  if (mode === "message") {
    if (Object.keys(data).some(key => !["mode", "messageId", "targetLang", "force", "trigger", "priority"].includes(key))) invalid();
    return { mode, trigger, priority, messageId: uuid(data.messageId), targetLang, force: flag(data.force) } as const;
  }
  if (mode !== "draft" || Object.keys(data).some(key =>
    !["mode", "text", "targetLang", "threadId", "includeBackTranslation", "tone", "trigger"].includes(key))) invalid();
  if (data.tone !== undefined && !isTone(data.tone)) invalid();
  if (targetLang === "zh") throw new ApiError(400, "请选择要翻译成的外语");
  return { mode, text: text(data.text, 48 * 1024), targetLang, tone: data.tone,
    threadId: data.threadId === undefined ? undefined : uuid(data.threadId),
    includeBackTranslation: flag(data.includeBackTranslation) } as const;
}

function batch<T>(value: unknown, parse: (item: Record<string, unknown>) => T): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) invalid();
  return value.map(item => record(item) ? parse(item) : invalid());
}

function attachment(item: Record<string, unknown>): ChatSyncMedia {
  const { status } = item;
  if (status !== undefined && status !== "pending" && status !== "too_large") invalid();
  return { filename: text(item.filename ?? ""), clientMime: text(item.clientMime ?? ""),
    sizeBytes: integer(item.sizeBytes ?? 0), status };
}

function syncSource(value: unknown) {
  if (value !== undefined && value !== "realtime" && value !== "history" && value !== "reconcile") invalid();
  return value;
}

function message(item: Record<string, unknown>): ChatSyncMessage {
  const { dir, rawMeta } = item;
  if (dir !== "in" && dir !== "out") invalid();
  if (rawMeta !== undefined && !record(rawMeta)) invalid();
  if (rawMeta && Buffer.byteLength(JSON.stringify(rawMeta)) > 65536) throw new ApiError(413, "单条消息元数据超过 64KiB，请精简后重试");
  const bodyText = item.bodyText === undefined ? undefined : text(item.bodyText, 2 * 1024 * 1024);
  if (bodyText && Buffer.byteLength(bodyText) > 1024 * 1024) throw new ApiError(413, "单条消息正文超过 1MiB，请拆分后重试");
  const sentAt = timestamp(item.sentAt);
  const fields = {
    peerJid: required(item.peerJid), dir, sentAt, fromHistory: flag(item.fromHistory), syncSource: syncSource(item.syncSource),
    msgType: required(item.msgType ?? "chat"), bodyText,
    ack: item.ack == null ? null : integer(item.ack, -2147483648, 2147483647),
    editedAt: item.editedAt == null ? null : timestamp(item.editedAt),
    deletedAt: item.deletedAt == null ? null : timestamp(item.deletedAt),
    media: batch(item.media, attachment), rawMeta,
  } satisfies Partial<ChatSyncMessage>;
  if (item.externalMsgId != null) {
    if (item.canonicalKey != null) invalid();
    return { ...fields, externalMsgId: required(item.externalMsgId) };
  }
  const canonicalKey = required(item.canonicalKey);
  if (!canonicalKey.startsWith(sentAt + ":") || !canonicalKey.slice(sentAt.length + 1).trim()) invalid();
  return { ...fields, canonicalKey };
}

function payload(data: Record<string, unknown>): ChatSyncPayload {
  if ((data.waAccountId === undefined) === (data.waJid === undefined)) invalid();
  const count = (value: unknown) => Array.isArray(value) ? value.length : 0;
  let items = count(data.threads) + count(data.messages);
  if (Array.isArray(data.messages)) {
    for (const item of data.messages) if (record(item)) items += count(item.media);
  }
  if (items > 1500) throw new ApiError(413, "会话、消息和附件每批共限 1500 项，请分批同步");
  const account = data.waAccountId === undefined ? { waJid: required(data.waJid) } : { waAccountId: uuid(data.waAccountId) };
  const threads = batch<ChatSyncThread>(data.threads, item => ({
    peerJid: required(item.peerJid), isGroup: flag(item.isGroup),
    peerPhone: item.peerPhone === undefined ? undefined : text(item.peerPhone),
    peerName: item.peerName === undefined ? undefined : text(item.peerName),
    detectedLang: item.detectedLang === undefined ? undefined : text(item.detectedLang),
  }));
  return { ...account, cursor: integer(data.cursor ?? 0), fromHistory: flag(data.fromHistory), syncSource: syncSource(data.syncSource),
    threads, messages: batch(data.messages, message) };
}

function page(params: URLSearchParams) {
  return { limit: integer(Number(params.get("limit") ?? 50), 1, 200), offset: integer(Number(params.get("offset") ?? 0)) };
}

function accountPatchInput(data: Record<string, unknown>): ChatAccountPatchRequest {
  const keys = Object.keys(data);
  if (!keys.length || keys.some(k => !["label", "companyId", "draftAssistEnabled"].includes(k))) invalid();
  const patch: ChatAccountPatchRequest = {};
  if (Object.hasOwn(data, "label")) {
    patch.label = text(data.label, 60).trim();
  }
  if (Object.hasOwn(data, "companyId")) {
    if (data.companyId === null) {
      patch.companyId = null;
    } else {
      const clean = text(data.companyId, 128).trim();
      if (!clean || /[\x00-\x1f]/.test(clean)) invalid();
      patch.companyId = clean;
    }
  }
  if (Object.hasOwn(data, "draftAssistEnabled")) {
    if (typeof data.draftAssistEnabled !== "boolean") invalid();
    patch.draftAssistEnabled = data.draftAssistEnabled;
  }
  return patch;
}

export const chatApi = defineApi("chat-api", () => async (req, res, next) => {
  const reply = jsonReply(res);
  try {
    const { pathname, searchParams } = requestUrl(req);
    if (pathname !== "/api/chat" && !pathname.startsWith("/api/chat/")) return next();
    if (openAccess()) throw new ApiError(403, "聊天功能需先开启团队账号登录后才能使用。");
    const user = requestUser(req);
    if (!user) throw new ApiError(401, "请先登录");
    const path = pathname.slice("/api/chat".length);
    const { method } = req;
    if (method === "GET" && path === "/accounts") return reply(200, { accounts: await chat.accounts(user, platformFilter(searchParams)) });
    if (method === "POST" && path === "/accounts/register") {
      const data = await json(req);
      const companyId = data.companyId === undefined || data.companyId === null
        ? null
        : text(data.companyId, 128).trim() || invalid();
      const account = await chat.registerAccount(user, required(data.waJid), text(data.displayPhone ?? ""), text(data.label ?? ""), companyId);
      return reply(200, { account });
    }
    const accountPatch = path.match(/^\/accounts\/([^/]+)$/);
    if (method === "PATCH" && accountPatch) {
      const data = await json(req);
      return reply(200, { account: await chat.patchAccount(user, uuid(accountPatch[1]), accountPatchInput(data)) });
    }
    const status = path.match(/^\/accounts\/([^/]+)\/status$/);
    if (method === "POST" && status) {
      const data = await json(req);
      if (data.status !== "active" && data.status !== "disabled") invalid();
      const memberId = data.memberId === undefined ? undefined : uuid(data.memberId);
      return reply(200, { account: await chat.changeStatus(user, uuid(status[1]), data.status, memberId) });
    }
    const policy = path.match(/^\/accounts\/([^/]+)\/reminder-policy$/);
    if (method === "POST" && policy) {
      const data = await json(req);
      if (typeof data.enabled !== "boolean" || Object.keys(data).some(k => !["enabled", "delaySeconds"].includes(k))) invalid();
      const delay = data.delaySeconds === undefined ? 600 : integer(data.delaySeconds, 60, 7200);
      return reply(200, { account: await chat.reminderPolicy(user, uuid(policy[1]), data.enabled, delay) });
    }
    if (method === "GET" && path === "/reminders") {
      return reply(200, { reminders: await listReminders(chat.accountOwner(user), searchParams.get("includePending") === "1") });
    }
    const activity = path.match(/^\/threads\/([^/]+)\/activity$/);
    if (method === "POST" && activity) {
      const { kind } = await json(req);
      if (kind !== "opened" && kind !== "typing" && kind !== "focused" && kind !== "manual_send") invalid();
      return reply(200, await chat.humanActivity(user, uuid(activity[1]), kind));
    }
    const handover = path.match(/^\/reminders\/([^/]+)\/handover$/);
    if (method === "POST" && handover) {
      checkWrite(req);
      const input = await readJson(req, 1024, "请求过大", { empty: true });
      if (!record(input) || Object.keys(input).some(k => k !== "expectedDraftVersion" && k !== "expectedActivityEpoch")) invalid();
      const expectedVersion = integer(input.expectedDraftVersion, 1, 2147483647);
      const expectedEpoch = input.expectedActivityEpoch === undefined ? undefined : integer(input.expectedActivityEpoch, 0, 2147483647);
      return reply(200, { reminder: await chat.handoverReminderDraft(user, uuid(handover[1]), expectedVersion, expectedEpoch) });
    }
    const reminder = path.match(/^\/reminders\/([^/]+)\/(draft|dismiss)$/);
    if (method === "POST" && reminder) {
      checkWrite(req);
      const input = await readJson(req, 1024, "请求过大", { empty: true });
      if (!record(input) || Object.keys(input).some(k => k !== "expectedDraftVersion")) invalid();
      const expected = input.expectedDraftVersion === undefined ? undefined : integer(input.expectedDraftVersion, 0, 2147483647);
      return reply(200, { reminder: await chat.reminderAction(user, uuid(reminder[1]), reminder[2] === "draft", expected) });
    }
    if (method === "POST" && path === "/sync") {
      return reply(200, await chat.sync(user, payload(await json(req, 2 * 1024 * 1024, "同步内容超过 2MiB"))));
    }
    if (method === "POST" && path === "/suggest") {
      const input = suggestionInput(await json(req, 16 * 1024, "回复意图最多 1000 个字"));
      limitSuggestions(user.id);
      const abort = requestAbort(req, res);
      try {
        return reply(200, { suggestion: await suggest(user, input, abort.signal) });
      } finally {
        abort.dispose();
      }
    }
    if (method === "POST" && path === "/suggest/prepare") {
      const input = suggestionInput(await json(req, 16 * 1024, "回复意图最多 1000 个字"));
      limitSuggestions(user.id);
      const abort = requestAbort(req, res);
      try {
        return reply(200, await prepareSuggest(user, input, abort.signal));
      } finally {
        abort.dispose();
      }
    }
    if (method === "POST" && path === "/suggest/commit") {
      const input = suggestCommitInput(await json(req, 128 * 1024, "回复建议内容超过 128KiB"));
      const abort = requestAbort(req, res);
      try {
        return reply(200, { suggestion: await commitSuggest(user, input, abort.signal) });
      } finally {
        abort.dispose();
      }
    }
    const adopt = path.match(/^\/suggestions\/([^/]+)\/adopt$/);
    if (method === "POST" && adopt) {
      const data = await json(req);
      if (Object.keys(data).some(k => k !== "adoptedIndex")) invalid();
      return reply(200, { suggestion: await adoptSuggestion(user, uuid(adopt[1]), data.adoptedIndex) });
    }
    if (method === "POST" && path === "/translate") {
      const input = translation(await json(req, 48 * 1024, "一次最多翻译 4000 个字"));
      const abort = requestAbort(req, res);
      try {
        return reply(200, input.mode === "message" ? await translateMessage(user, input, abort.signal)
          : await translateDraft(user, input, abort.signal));
      } finally {
        abort.dispose();
      }
    }
    if (method === "POST" && path === "/media/check") {
      const data = await json(req);
      return reply(200, await chat.checkMedia(user, uuid(data.waAccountId), mediaHash(data.sha256)));
    }
    const reuse = path.match(/^\/media\/([^/]+)\/reuse$/);
    if (method === "POST" && reuse) {
      const data = await json(req);
      if (data.reuseExisting !== true) invalid();
      return reply(200, { media: await chat.saveMedia(user, uuid(reuse[1]), mediaHash(data.sha256)) });
    }
    const media = path.match(/^\/media\/([^/]+)$/);
    if (method === "PUT" && media) {
      checkBinaryWrite(req);
      const id = uuid(media[1]);
      const expectedSha256 = mediaHash(req.headers["x-media-sha256"]);
      await chat.uploadTarget(user, id, expectedSha256);
      const uploaded = await writeMediaStream(req, { expectedSha256 });
      return reply(200, { media: await chat.saveMedia(user, id, expectedSha256, uploaded) });
    }
    if (method === "GET" && media) {
      const item = await chat.findMedia(user, uuid(media[1]), false);
      if (item.status !== "uploaded" || !item.sha256) throw new ApiError(404, "附件尚未上传");
      const { file, sizeBytes, mime, inlineSafe } = await openMedia(item.sha256);
      res.writeHead(200, { ...mediaResponseHeaders(mime, inlineSafe, item.filename), "Content-Length": sizeBytes });
      await pipeline(file.createReadStream({ start: 0 }), res);
      return;
    }
    if (method === "GET" && path === "/threads/lookup") {
      return reply(200, await chat.lookupThread(user, uuid(searchParams.get("accountId")), required(searchParams.get("peerJid"))));
    }
    if (method === "GET" && path === "/threads") {
      return reply(200, await chat.listThreads(user, {
        platform: platformFilter(searchParams),
        ...page(searchParams), memberId: searchParams.has("memberId") ? uuid(searchParams.get("memberId")) : undefined,
        accountId: searchParams.has("accountId") ? uuid(searchParams.get("accountId")) : undefined,
        needsReply: searchParams.get("needsReply") === "1", q: text(searchParams.get("q") ?? "").trim(),
      }));
    }
    const messages = path.match(/^\/threads\/([^/]+)\/messages$/);
    if (method === "GET" && messages) return reply(200, await chat.listMessages(user, uuid(messages[1]), page(searchParams)));
    const context = path.match(/^\/threads\/([^/]+)\/customer-context$/);
    if (method === "GET" && context) return reply(200, await customerContext(user, uuid(context[1])));
    const quick = path.match(/^\/threads\/([^/]+)\/quick-customer$/);
    if (method === "POST" && quick) {
      const input = quickCustomerInput(await json(req, 32 * 1024, "客户资料过长"));
      return reply(200, await quickCustomer(user, uuid(quick[1]), input));
    }
    const link = path.match(/^\/threads\/([^/]+)\/link-customer$/);
    if (method === "POST" && link) {
      const { customerId } = await json(req);
      return reply(200, { thread: await chat.linkCustomer(user, uuid(link[1]), customerId === null ? null : required(customerId)) });
    }
    return next();
  } catch (error) {
    if (res.destroyed) return;
    if (res.headersSent) return res.destroy();
    if (error instanceof ApiError) {
      if (error.status === 429) {
        const retryAfterSec = "retryAfterSec" in error ? error.retryAfterSec : 60;
        res.setHeader("Retry-After", String(retryAfterSec));
        return reply(429, { error: error.message, retryAfterSec });
      }
      return reply(error.status, { error: error.message });
    }
    return reply(503, { error: "聊天服务暂不可用，请稍后重试" });
  }
});

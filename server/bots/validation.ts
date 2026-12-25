import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { BOT_MAX_APPROVED_ACCOUNTS, isValidBotLocalTime, isValidBotOperationId, type BotPolicyPatch } from "../../src/bot-types.ts";
import { ApiError } from "../api-error.ts";
import { uuidPattern } from "../api-plugin.ts";
import { openAccess, type User } from "../auth.ts";
import { hash } from "../store.ts";

export function bad(): never { throw new ApiError(400, "请求参数无效"); }
export function forbidden(reason = "当前账号无权执行此操作，请检查 Bot 和数据访问权限"): never { throw new ApiError(403, reason); }
export function deviceRequired(): never {
  throw Object.assign(new ApiError(403, "需要本人有效的桌面设备授权"), { code: "DEVICE_REQUIRED" });
}
export function missing(): never { throw new ApiError(404, "找不到该资源"); }
export function conflict(): never { throw new ApiError(409, "任务、权限或证据已变化，请刷新后重试"); }
export function expired(): never { throw new ApiError(410, "整理上下文已过期"); }
export function disabled() {
  return [process.env.QUOTE_BOTS_DISABLED, process.env.QUOTE_CRM_DISABLED, process.env.QUOTE_CRM_EXTRACTION_DISABLED].includes("1");
}
export function guard() {
  if (openAccess()) forbidden();
  if (disabled()) throw new ApiError(503, "聊天整理已暂停");
}
export function fields(value: unknown, keys: string[], reject = bad): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(k => !keys.includes(k))) reject();
}
export function invalidPrefill(): never { throw new ApiError(422, "预填内容或原文引用无效"); }
export function prefillFields(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  fields(value, keys, invalidPrefill);
}
export function operation(value: unknown) {
  if (!isValidBotOperationId(value)) bad();
  return value;
}
export function operationUuid(value: unknown) {
  const op = operation(value);
  if (uuidPattern.test(op)) return op.toLowerCase();
  const digest = hash(op);
  return [digest.slice(0,8), digest.slice(8,12), digest.slice(12,16), digest.slice(16,20), digest.slice(20,32)].join("-");
}

export function diagnostic(raw: unknown) {
  if (raw === undefined) return "";
  if (typeof raw !== "string" || raw.length > 300 || raw.includes("\0")) bad();
  return raw.replace(/(?:https?:\/\/|[a-z]:[\\/]|\/)[^\s，。]+/gi, "[地址]")
    .replace(/(?:authorization|bearer|api[_-]?key|token|cookie|secret|password|密码|密钥)\s*[:=：]?\s*(?:bearer\s+)?\S+/gi, "[已隐藏]")
    .replace(/sk-[\w-]+|\S+@\S+|\d{7,}|[\w-]{32,}/gi, "[已隐藏]")
    .replace(/\s+/g, " ").trim().slice(0,300);
}
export function uuid(value: unknown) {
  if (typeof value !== "string" || !uuidPattern.test(value)) missing();
  return value;
}
export function number(value: unknown, min = 1, max = 2147483647) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) bad();
  return value;
}
export function patch(value: unknown): BotPolicyPatch {
  fields(value, ["expectedVersion","kind","enabled","localTime","approvedAccounts","attachmentMode","dailyCap",
    "desktopConfirmed","revokeDeviceId"]);
  const { enabled, localTime, attachmentMode, desktopConfirmed, approvedAccounts } = value;
  if (value.kind !== undefined && value.kind !== "crm_daily" ||
      enabled !== undefined && typeof enabled !== "boolean" ||
      desktopConfirmed !== undefined && typeof desktopConfirmed !== "boolean" ||
      localTime !== undefined && !isValidBotLocalTime(localTime) ||
      attachmentMode !== undefined && attachmentMode !== "off" && attachmentMode !== "authorized") bad();
  if (approvedAccounts !== undefined && (!Array.isArray(approvedAccounts) || approvedAccounts.length > BOT_MAX_APPROVED_ACCOUNTS)) bad();
  const accounts = approvedAccounts?.map((account: unknown) => {
    fields(account, ["accountId", "aclEpoch"]);
    return { accountId: uuid(account.accountId), aclEpoch: number(account.aclEpoch, 1, Number.MAX_SAFE_INTEGER) };
  });
  if (accounts && new Set(accounts.map(a => a.accountId)).size !== accounts.length) bad();
  return { expectedVersion: number(value.expectedVersion), enabled, localTime, attachmentMode, desktopConfirmed,
    approvedAccounts: accounts, dailyCap: value.dailyCap === undefined ? undefined : number(value.dailyCap, 1, 200),
    revokeDeviceId: value.revokeDeviceId === undefined ? undefined : uuid(value.revokeDeviceId) };
}

export function actor(req: IncomingMessage, user: User) {
  const header = (name: string) => {
    const value = req.headers["x-bot-" + name];
    return typeof value === "string" ? value : "";
  };
  const session = req.headers.cookie?.split(";").map(v => v.trim()).find(v => v.startsWith("trade_kit_session="));
  if (!session) throw new ApiError(401, "请先登录");
  return { user, owner: user.id, session: hash(session.slice("trade_kit_session=".length)), device: header("device-id"),
    proof: hash(header("device-token")), lease: hash(header("lease-token")), generation: Number(header("generation")) };
}
export type Actor = ReturnType<typeof actor>;
export function matches(saved: string | null, digest: string) {
  return !!saved && /^[a-f0-9]{64}$/.test(saved) && timingSafeEqual(Buffer.from(saved), Buffer.from(digest));
}

type Args = Record<string,unknown>;
export function object(value: unknown): value is Args {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

// The tool catalog is shared with both hosts. Keep the wire validator strict and free of coercions.
export function validate(schema: unknown, value: unknown) {
  if (!object(schema)) bad();
  if (schema.type === "object") {
    const props = schema.properties;
    if (!object(props)) bad();
    fields(value, Object.keys(props));
    if (Array.isArray(schema.required) && schema.required.some(key => !Object.hasOwn(value, key))) bad();
    for (const [k,v] of Object.entries(value)) validate(props[k], v);
  } else if (schema.type === "array") {
    if (!Array.isArray(value) || value.length < Number(schema.minItems) || value.length > Number(schema.maxItems)) bad();
    for (const v of value) validate(schema.items, v);
  } else if (schema.type === "integer") number(value, Number(schema.minimum), Number(schema.maximum));
  else if (schema.type === "boolean") { if (typeof value !== "boolean") bad(); }
  else if (schema.type !== "string" || typeof value !== "string" || /[\u0000\uD800-\uDFFF]/u.test(value) ||
    value.length < Number(schema.minLength ?? 0) || value.length > Number(schema.maxLength ?? 4096) ||
    (Array.isArray(schema.enum) && !schema.enum.includes(value)) ||
    (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value)) ||
    (schema.maxLength === 36 && !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) ||
    (schema.maxLength === 128 && (!value.trim() || /[\x00-\x1f]/.test(value) || ["__proto__","constructor","prototype"].includes(value)))) bad();
}

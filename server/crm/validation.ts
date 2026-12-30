import {
  CRM_ACTIVE_TIERS, CRM_OPPORTUNITY_STAGES, CRM_OPPORTUNITY_STATUSES, CRM_TAG_DIMENSIONS,
  isCrmDate, isCrmInstant, type CrmActionRequest, type CrmQueryFilter,
} from "../../src/crm-domain.ts";
import { isChatPlatform } from "../../src/chat-types.ts";
import { ApiError } from "../api-error.ts";
import { openAccess, type User } from "../auth.ts";

export function invalid(message = "CRM 请求格式有误"): never {
  throw new ApiError(400, message);
}

export function denied(): never {
  throw new ApiError(403, "无权执行此操作");
}

export function object(value: unknown, keys?: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    keys && Object.keys(value).some(key => !keys.includes(key))) invalid();
}

function text(value: unknown, max = 4000): value is string {
  return typeof value === "string" && value.length <= max && !value.includes("\0");
}

export function id(value: unknown): string {
  return text(value, 512) && value.trim() ? value : invalid();
}

export function uuid(value: unknown) {
  const key = id(value);
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key)) invalid();
  return key;
}

function ids(value: unknown) {
  if (!Array.isArray(value) || value.length > 100) invalid();
  value.forEach(id);
}

function choice<const T extends string>(value: unknown, choices: readonly T[]): T {
  return choices.find(item => item === value) ?? invalid();
}

function version(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) invalid();
}

function thread(ref: Record<string, unknown>) {
  if (openAccess()) denied();
  uuid(ref.accountId);
  uuid(ref.threadId);
  if (!isChatPlatform(ref.platform)) invalid();
}

function validateCommand(user: User, command: unknown) {
  object(command);
  switch (command.kind) {
    case "update_profile": {
      object(command, ["kind", "customerId", "patch"]);
      id(command.customerId);
      const patch = command.patch;
      object(patch, ["tier","archivedAt","doNotContact","owner","nextFollowup","nextAction","cityPort",
        "cycle","cycleDays","needs","latestSummary","legacySilentActivate","stageNeedsConfirm"]);
      if (!Object.keys(patch).length) invalid();
      for (const [k, v] of Object.entries(patch)) {
        if (["legacySilentActivate","stageNeedsConfirm","doNotContact"].includes(k)) {
          if (typeof v !== "boolean") invalid();
        } else if (k === "cycleDays") {
          if (v !== null && (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 2147483647)) invalid();
        } else if (v !== null) {
          if (!text(v)) invalid();
          if (k === "tier") choice(v, CRM_ACTIVE_TIERS);
          if (k === "archivedAt" && !isCrmInstant(v) && !isCrmDate(v)) invalid();
          if (k === "nextFollowup" && !isCrmDate(v)) invalid();
        }
      }
      break;
    }
    case "save_opportunity": {
      object(command, ["kind","opportunity"]);
      const o = command.opportunity;
      object(o, ["id","customerId","title","isPrimary","stage","stageEnteredAt","status","pausedResumeDate","wonAt","wonBasis",
        "historicalWon","lostAt","lostFromStage","lossReasonTagIds","linkedOrderIds","version","nextFollowup","nextAction"]);
      id(o.id); id(o.customerId); id(o.title);
      version(o.version);
      choice(o.stage, CRM_OPPORTUNITY_STAGES);
      if (o.stageEnteredAt != null && !isCrmInstant(id(o.stageEnteredAt))) invalid();
      choice(o.status, CRM_OPPORTUNITY_STATUSES);
      if (typeof o.isPrimary !== "boolean" || typeof o.historicalWon !== "boolean") invalid();
      if (o.wonBasis !== undefined) choice(o.wonBasis, ["order","manual","legacy"]);
      if (o.lostFromStage !== undefined) choice(o.lostFromStage, CRM_OPPORTUNITY_STAGES);
      for (const d of [o.wonAt, o.lostAt]) if (d !== undefined && !isCrmInstant(id(d))) invalid();
      for (const d of [o.pausedResumeDate, o.nextFollowup]) if (d !== undefined && !isCrmDate(id(d))) invalid();
      if (o.nextAction !== undefined && !text(o.nextAction)) invalid();
      ids(o.lossReasonTagIds); ids(o.linkedOrderIds);
      break;
    }
    case "save_tag": {
      if (user.role !== "admin") denied();
      object(command, ["kind","tag"]);
      const t = command.tag;
      object(t, ["id","dimension","label","aliases","tone","system","disabled"]);
      id(t.id); id(t.label); ids(t.aliases);
      choice(t.dimension, CRM_TAG_DIMENSIONS);
      choice(t.tone, ["sky","indigo","amber","orange","rose","emerald","violet","teal","slate"]);
      if (typeof t.system !== "boolean" || typeof t.disabled !== "boolean") invalid();
      break;
    }
    case "unlink_tag":
    case "link_tag": {
      const linking = command.kind === "link_tag";
      object(command, ["kind", linking ? "link" : "target"]);
      const target = linking ? command.link : command.target;
      object(target, ["entityType","entityId","tagId", ...linking ? ["source","acceptance","evidenceVersion"] : []]);
      choice(target.entityType, ["customer","opportunity"]);
      id(target.entityId); id(target.tagId);
      if (linking) {
        choice(target.source, ["system","manual","import","ai"]);
        choice(target.acceptance, ["confirmed","suggested","rejected"]);
        if (!text(target.evidenceVersion, 512)) invalid();
      }
      break;
    }
    case "decide_suggestion":
      object(command, ["kind","id","evidenceVersion","status"]);
      id(command.id); id(command.evidenceVersion);
      choice(command.status, ["accepted","rejected"]);
      break;
    case "resolve_reply":
      thread(command);
      object(command, ["kind","platform","accountId","threadId","resolvedInboundMessageId"]);
      uuid(command.resolvedInboundMessageId);
      break;
    case "record_event": {
      object(command, ["kind","event"]);
      const e = command.event;
      object(e, ["id","customerId","opportunityId","kind","occurredAt","evidenceRefs","visibility","summary","detail","channel"]);
      id(e.id);
      if (e.customerId !== undefined) id(e.customerId);
      if (e.opportunityId !== undefined) id(e.opportunityId);
      choice(e.kind, ["followup","chat_summary","stage_change","tier_change","archive_change","order_link"]);
      choice(e.visibility, ["workspace_shared","account_scoped"]);
      if (e.occurredAt !== null && !isCrmInstant(id(e.occurredAt))) invalid();
      if (!text(e.summary) || !e.summary.trim() || (e.detail !== undefined && !text(e.detail, 16000)) ||
        (e.channel !== undefined && !text(e.channel, 256))) invalid();
      if (!Array.isArray(e.evidenceRefs) || e.evidenceRefs.length > 50) invalid();
      const accounts = new Set();
      for (const ref of e.evidenceRefs) {
        object(ref);
        if (ref.kind === "message" || ref.kind === "attachment") {
          const keys = ["kind","platform","accountId","threadId","messageId"];
          if (ref.kind === "attachment") {
            keys.push("mediaId");
            uuid(ref.mediaId);
          }
          object(ref, keys);
          thread(ref);
          if (ref.kind === "message" || ref.messageId !== undefined) uuid(ref.messageId);
          accounts.add(ref.accountId);
        } else {
          object(ref, ["kind","id"]);
          choice(ref.kind, ["event","legacy_log","order"]);
          id(ref.id);
        }
      }
      if (e.visibility === "account_scoped" ? accounts.size !== 1 : accounts.size || e.kind === "chat_summary") invalid();
      break;
    }
    default: invalid();
  }
}

export function validateRequest(user: User, value: unknown): asserts value is CrmActionRequest {
  object(value, ["opId","commands","expectedVersions"]);
  id(value.opId);
  if (!Array.isArray(value.commands) || !value.commands.length || value.commands.length > 100) invalid();
  value.commands.forEach(command => validateCommand(user, command));
  const v = value.expectedVersions;
  object(v, ["profiles","opportunities","catalog"]);
  if (v.catalog !== undefined) version(v.catalog);
  for (const map of [v.profiles, v.opportunities]) {
    if (map === undefined) continue;
    object(map);
    for (const [key, n] of Object.entries(map)) { id(key); version(n); }
  }
}

export function parseFilter(params: URLSearchParams) {
  const query: CrmQueryFilter = {};
  for (const [k, v] of params) {
    if (k !== "tagIds" && Object.hasOwn(query, k)) invalid();
    switch (k) {
      case "view": query.view = choice(v, ["list","kanban","logs","archived"]); break;
      case "filter": query.filter = choice(v, ["all","must_reply","due_followup","tier_a","silent_activate"]); break;
      case "tier": query.tier = choice(v, CRM_ACTIVE_TIERS); break;
      case "stage": query.stage = choice(v, CRM_OPPORTUNITY_STAGES); break;
      case "status": query.status = choice(v, CRM_OPPORTUNITY_STATUSES); break;
      case "owner": query.owner = id(v); break;
      case "tagIds": (query.tagIds ??= []).push(id(v)); break;
      case "noMatch":
      case "legacySilentActivate":
      case "stageNeedsConfirm": query[k] = choice(v, ["true","false"]) === "true"; break;
      default: invalid();
    }
  }
  return query;
}

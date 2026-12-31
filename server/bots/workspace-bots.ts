import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type {
  BotAutomation,
  BotAutomationResultNote,
  BotChatAttachmentMeta,
  BotAvatarKey,
  BotChatMessage,
  BotChatThread,
  BotMessageTrace,
  BotMessageTraceStep,
  BotProfile,
  BotRoleTemplate,
  BotWorkspaceResponse,
} from "../../src/bot-types.ts";
import {
  buildRoleTemplateCoreGrants,
  buildRoleTemplateRecord,
  getBotRoleTemplate,
  isBotRolePresetId,
  isReadOnlyBossDistiller,
  type BotRolePresetId,
} from "../../src/bot-role-templates.ts";
import { isBotProviderId, normalizeBotEffortLevel, normalizeBotPermissionMode } from "../../src/bot-desktop-bridge.ts";
import { ApiError } from "../api-error.ts";
import { armTask, cancelTasks, owned, ownerKey, policy, prove, savePolicy } from "./scheduler.ts";
import { normalizeBotContextScopeKey, normalizeBotCoreGrants, validateBotCoreGrants, botCoreGrantsExpand, NEW_BOT_CORE_GRANTS, DEFAULT_BOT_NOTIFICATIONS, DEFAULT_BOT_PERMISSION_MODE, DEFAULT_BOT_SKILL_IDS } from "../../src/bot-types.ts";
import { hash, store, workspaceId } from "../store.ts";
import { bad, conflict, forbidden, fields, missing, number, operation, operationUuid, uuid, type Actor } from "./validation.ts";

const AVATARS = new Set<BotAvatarKey>(["robot", "sparkle", "briefcase", "chat", "file", "globe"]);
const EFFORTS = new Set(["low", "medium", "high"]);

function cleanText(raw: unknown, max: number, required = false): string {
  if (typeof raw !== "string" || raw.includes("\0")) {
    if (required) bad();
    return "";
  }
  const trimmed = raw.trim();
  if (required && !trimmed) bad();
  if (trimmed.length > max) bad();
  return trimmed;
}

function cleanLongText(raw: unknown, max: number): string {
  if (typeof raw !== "string" || raw.includes("\0") || raw.length > max) bad();
  return raw;
}

function cleanLocalTime(raw: unknown): string {
  if (typeof raw !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw.trim())) bad();
  return raw.trim();
}

export async function ensureBotWorkspaceTables() {
  await store.migrate();
}

export async function ownedBot(c: PoolClient, a: Actor, id: string, lock = true) {
  const row = (await c.query(`SELECT * FROM bot_profiles WHERE ${owned} AND id=$3 ${lock ? "FOR UPDATE" : ""}`,
    [...ownerKey(a), uuid(id)])).rows[0];
  if (!row) forbidden();
  return mapBot(row);
}

async function automationBot(c: PoolClient, a: Actor, id: string) {
  const row = (await c.query(`SELECT bot_id FROM bot_automations WHERE ${owned} AND id=$3`, [...ownerKey(a), id])).rows[0];
  if (!row) missing();
  return ownedBot(c, a, row.bot_id);
}

export class DocumentConflict extends ApiError {
  currentDocRevision: number;
  currentBody: string;
  constructor(bot: BotProfile, kind: "memory" | "soul") {
    super(409, "文档已更新，请核对后再保存");
    this.currentDocRevision = bot.docRevision!;
    this.currentBody = bot[kind];
  }
}

export async function patchDocument(c: PoolClient, a: Actor, botId: string, input: unknown) {
  fields(input, ["expectedDocRevision","kind","opId","body","reason"]);
  const { kind } = input;
  if (kind !== "memory" && kind !== "soul") bad();
  const revision = number(input.expectedDocRevision);
  const op = operationUuid(input.opId);
  const body = cleanLongText(input.body, 12000);
  const reason = input.reason === undefined ? "" : cleanLongText(input.reason, 400);
  const digest = hash({ kind, revision, body, reason });
  const bot = await ownedBot(c, a, botId);
  const key = [...ownerKey(a), botId, kind];
  const old = (await c.query(`SELECT request_hash,result_revision FROM bot_doc_history
    WHERE ${owned} AND bot_id=$3 AND kind=$4 AND op_id=$5`, [...key, op])).rows[0];
  if (old) {
    if (old.request_hash !== digest) conflict();
    return { bot, docRevision: Number(old.result_revision), deduplicated: true };
  }
  if (bot.docRevision !== revision) throw new DocumentConflict(bot, kind);
  if (bot[kind] === body) return { bot, docRevision: revision };
  await c.query(`INSERT INTO bot_doc_history(workspace_id,owner_member_id,bot_id,kind,revision,body,reason,op_id,request_hash,result_revision)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [...key, revision, bot[kind], reason, op, digest, revision + 1]);
  const updated = await c.query(`UPDATE bot_profiles SET ${kind}=$4,doc_revision=doc_revision+1,profile_version=profile_version+1,
    updated_at=now() WHERE ${owned} AND id=$3 AND doc_revision=$5 RETURNING *`, [...ownerKey(a), botId, body, revision]);
  if (!updated.rowCount) conflict();
  await c.query(`DELETE FROM bot_doc_history WHERE ${owned} AND bot_id=$3 AND kind=$4 AND
    (changed_at<now()-interval '90 days' OR revision IN (SELECT revision FROM bot_doc_history
    WHERE ${owned} AND bot_id=$3 AND kind=$4 ORDER BY revision DESC OFFSET 20))`, key);
  return { bot: mapBot(updated.rows[0]), docRevision: revision + 1 };
}

export async function documentHistory(c: PoolClient, a: Actor, botId: string, kind: string | null) {
  if (kind !== "memory" && kind !== "soul") bad();
  await ownedBot(c, a, botId, false);
  return { entries: (await c.query(`SELECT revision::float8,kind,body,reason,changed_at AS "changedAt",op_id AS "opId"
    FROM bot_doc_history WHERE ${owned} AND bot_id=$3 AND kind=$4 AND changed_at>=now()-interval '90 days'
    ORDER BY revision DESC LIMIT 20`, [...ownerKey(a), botId, kind])).rows };
}

export async function saveGrants(c: PoolClient, a: Actor, id: string, input: unknown) {
  fields(input, ["expectedScopeVersion","coreGrants"]);
  const checked = validateBotCoreGrants(input.coreGrants);
  if (!checked.ok) throw new ApiError(400, checked.error);
  const grants = checked.value;
  // Persist explicit edits as V2 so the legacy-default upgrade cannot broaden a scoped write.
  if (!checked.isV2) grants.modules.glossary = grants.modules.products;
  const accounts = (await c.query(`SELECT id FROM wa_accounts WHERE workspace_id=$1 AND member_id=$2
    AND id=ANY($3) AND status='active' ORDER BY id FOR SHARE`, [...ownerKey(a), grants.accountIds])).rows;
  const p = await policy(c, a);
  const bot = await ownedBot(c, a, id);
  if (isReadOnlyBossDistiller(bot)) {
    if (a.user.role !== "admin") forbidden("仅管理员可管理经营参谋与销冠蒸馏官");
    if (grants.writeMode !== "propose" || grants.allowProposals !== false) {
      throw new ApiError(400, "经营参谋与销冠蒸馏官锁定为严格只读模式，不可开启写入或提案权限");
    }
  }
  if (number(input.expectedScopeVersion) !== bot.scopeVersion) conflict();
  if (accounts.length !== grants.accountIds.length) forbidden();
  if (a.device || (botCoreGrantsExpand(bot.coreGrants, grants) && (await c.query(
    `SELECT 1 FROM wa_accounts WHERE workspace_id=$1 AND member_id=$2 AND takeover_bot_id=$3 AND takeover_mode<>'off' LIMIT 1`,
    [...ownerKey(a), id])).rowCount)) prove(p, a);
  const result = await c.query(`UPDATE bot_profiles SET core_grants=$4,scope_version=scope_version+1,
    profile_version=profile_version+1,updated_at=now() WHERE ${owned} AND id=$3 RETURNING *`, [...ownerKey(a), id, grants]);
  await cancelTasks(c, a, id);
  return { bot: mapBot(result.rows[0]), scopeVersion: Number(result.rows[0].scope_version) };
}

function flag(value: unknown) {
  return typeof value === "boolean" ? value : bad();
}

function parseRoleTemplateInput(
  raw: unknown,
  userRole: Actor["user"]["role"],
): { presetId: BotRolePresetId; record: BotRoleTemplate; accountIds: string[]; companyId: string | null } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) bad();
  const obj = raw as Record<string, unknown>;
  const candidate = obj.presetId ?? obj.id;
  if (!isBotRolePresetId(candidate)) bad();
  if (candidate === "boss_distiller" && userRole !== "admin") {
    forbidden("仅管理员可启用「经营参谋与销冠蒸馏官」");
  }
  const accountIds: string[] = [];
  if (obj.accountIds !== undefined) {
    if (!Array.isArray(obj.accountIds) || obj.accountIds.length > 16) bad();
    for (const item of obj.accountIds) {
      const id = uuid(item);
      if (!accountIds.includes(id)) accountIds.push(id);
    }
  }
  let companyId: string | null = null;
  if (obj.companyId !== undefined && obj.companyId !== null) {
    const clean = cleanText(obj.companyId, 128, true);
    if (/[\x00-\x1f]/.test(clean)) bad();
    companyId = clean;
  }
  const materialTags: string[] = [];
  if (obj.materialTags !== undefined) {
    if (!Array.isArray(obj.materialTags) || obj.materialTags.length > 16) bad();
    for (const item of obj.materialTags) {
      const tag = cleanText(item, 40, true);
      if (!materialTags.includes(tag)) materialTags.push(tag);
    }
  }
  const record = buildRoleTemplateRecord(candidate, { accountIds, companyId, materialTags });
  return { presetId: candidate, record, accountIds, companyId };
}

function parseTraceMeta(raw: unknown): BotMessageTrace {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) bad();
  const obj = raw as Record<string, unknown>;
  const runId = cleanText(obj.runId, 128, true);
  if (!Array.isArray(obj.steps) || obj.steps.length > 40) bad();
  const steps: BotMessageTraceStep[] = obj.steps.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item)) bad();
    const s = item as Record<string, unknown>;
    const status = s.status === "running" || s.status === "done" || s.status === "error" ? s.status : bad();
    const startedAt = cleanText(s.startedAt, 64, true);
    const finishedAt = s.finishedAt === undefined || s.finishedAt === null ? null : cleanText(s.finishedAt, 64, true);
    return {
      name: cleanText(s.name, 128, true),
      label: cleanText(s.label, 128, true),
      status,
      startedAt,
      ...(finishedAt ? { finishedAt } : {}),
    };
  });
  let usage: BotMessageTrace["usage"];
  if (obj.usage !== undefined && obj.usage !== null) {
    if (typeof obj.usage !== "object" || Array.isArray(obj.usage)) bad();
    const u = obj.usage as Record<string, unknown>;
    usage = {
      inputTokens: number(u.inputTokens, 0, 100_000_000),
      outputTokens: number(u.outputTokens, 0, 100_000_000),
      ...(u.cachedInputTokens !== undefined ? { cachedInputTokens: number(u.cachedInputTokens, 0, 100_000_000) } : {}),
      ...(u.contextWindow !== undefined ? { contextWindow: number(u.contextWindow, 0, 100_000_000) } : {}),
    };
  }
  return { runId, steps, ...(usage ? { usage } : {}) };
}

function profileSettings(data: Record<string, unknown>, a?: Actor) {
  const result: Partial<BotProfile> = {};
  if (data.roleTemplate !== undefined) {
    const parsed = parseRoleTemplateInput(data.roleTemplate, a?.user.role ?? "member");
    result.roleTemplate = parsed.record;
  }
  if (data.permissionMode !== undefined) result.permissionMode = normalizeBotPermissionMode(data.permissionMode) ?? bad();
  if (data.effort !== undefined) result.effort = data.effort === null ? null : normalizeBotEffortLevel(data.effort) ?? bad();
  if (data.thinkingEnabled !== undefined) result.thinkingEnabled = flag(data.thinkingEnabled);
  if (data.autoSyncUnbound !== undefined) result.autoSyncUnbound = flag(data.autoSyncUnbound);
  if (data.enabledSkillIds !== undefined) {
    if (!Array.isArray(data.enabledSkillIds) || data.enabledSkillIds.length > 64) bad();
    result.enabledSkillIds = data.enabledSkillIds.map(id => cleanText(id, 128, true));
  }
  if (data.workspacePath !== undefined) result.workspacePath = data.workspacePath === null ? null : cleanLongText(data.workspacePath, 512);
  const { lookAround, tidyUp, notifications } = data;
  if (lookAround !== undefined) {
    fields(lookAround, ["on", "every", "weekdaysOnly", "focus", "activeFrom", "activeTo", "timeZone"]);
    const { every } = lookAround;
    if (every !== "10m" && every !== "15m" && every !== "30m" && every !== "2h" && every !== "4h" && every !== "daily") bad();
    result.lookAround = { on: flag(lookAround.on), every, weekdaysOnly: flag(lookAround.weekdaysOnly),
      focus: cleanText(lookAround.focus, 4000) };
    if (lookAround.activeFrom !== undefined) result.lookAround.activeFrom = cleanLocalTime(lookAround.activeFrom);
    if (lookAround.activeTo !== undefined) result.lookAround.activeTo = cleanLocalTime(lookAround.activeTo);
    if (lookAround.timeZone !== undefined) {
      const timeZone = cleanText(lookAround.timeZone, 80, true);
      try { new Intl.DateTimeFormat("en", { timeZone }); } catch { bad(); }
      result.lookAround.timeZone = timeZone;
    }
  }
  if (tidyUp !== undefined) {
    fields(tidyUp, ["on", "every", "at", "autoApplyLowRisk"]);
    const { every } = tidyUp;
    if (every !== "night" && every !== "weekly") bad();
    result.tidyUp = { on: flag(tidyUp.on), every, at: cleanLocalTime(tidyUp.at) };
    if (tidyUp.autoApplyLowRisk !== undefined) result.tidyUp.autoApplyLowRisk = flag(tidyUp.autoApplyLowRisk);
  }
  if (notifications !== undefined) {
    fields(notifications, ["muted", "onFinish", "onNeedYou"]);
    result.notifications = { muted: flag(notifications.muted), onFinish: flag(notifications.onFinish),
      onNeedYou: flag(notifications.onNeedYou) };
  }
  return result;
}

function attachmentMeta(raw: unknown): BotChatAttachmentMeta[] {
  if (!Array.isArray(raw) || raw.length > 6) bad();
  return raw.map(entry => {
    if (!entry || typeof entry !== "object") bad();
    return { name: cleanText(entry.name, 255, true), mimeType: cleanText(entry.mimeType, 128, true),
      ...(entry.parseNotice ? {parseNotice: cleanText(entry.parseNotice, 512, true)} : {}),
      size: number(entry.size, 0, Number.MAX_SAFE_INTEGER) };
  });
}

export function mapBot(row: any): BotProfile {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    avatar: AVATARS.has(row.avatar) ? row.avatar : "robot",
    presetKind: row.preset_kind === "crm" ? "crm" : "custom",
    ...row.settings_json,
    permissionMode: normalizeBotPermissionMode(row.settings_json?.permissionMode) ?? DEFAULT_BOT_PERMISSION_MODE,
    enabledSkillIds: Array.isArray(row.settings_json?.enabledSkillIds)
      ? row.settings_json.enabledSkillIds
      : [...DEFAULT_BOT_SKILL_IDS],
    notifications: { ...DEFAULT_BOT_NOTIFICATIONS, ...row.settings_json?.notifications },
    docRevision: Number(row.doc_revision),
    profileVersion: Number(row.profile_version),
    scopeVersion: Number(row.scope_version),
    coreGrants: normalizeBotCoreGrants(row.core_grants),
    agent: isBotProviderId(row.agent) ? row.agent : "codex",
    model: row.model ?? "",
    reasoningEffort: EFFORTS.has(row.reasoning_effort) ? row.reasoning_effort : "medium",
    paused: Boolean(row.paused),
    soul: row.soul ?? "",
    memory: row.memory ?? "",
    enabledMcpIds: Array.isArray(row.enabled_mcps) ? row.enabled_mcps.filter((v: unknown) => typeof v === "string") : [],
    capabilities: {
      crmSync: Boolean(row.capabilities?.crmSync),
      orderPrefill: Boolean(row.capabilities?.orderPrefill),
      browserAutomation: row.capabilities?.browserAutomation === undefined || Boolean(row.capabilities.browserAutomation),
    },
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function mapChat(row: any): BotChatThread {
  return {
    id: row.id,
    botId: row.bot_id,
    title: row.title,
    isHome: Boolean(row.is_home),
    contextScopeKey: typeof row.context_scope_key === "string" ? row.context_scope_key : null,
    codexThreadId: row.codex_thread_id ?? null,
    lastMessagePreview: row.last_message_preview ?? "",
    lastMessageAt: row.last_message_at ? new Date(row.last_message_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function mapMessage(row: any): BotChatMessage {
  return {
    id: row.id,
    botId: row.bot_id,
    chatId: row.chat_id,
    role: row.role,
    content: row.content,
    status: row.status,
    ...row.meta_json,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function mapAutomation(row: any, nextDueAt: string | null = row.next_due_at?.toISOString() ?? null): BotAutomation {
  return {
    id: row.id,
    botId: row.bot_id,
    name: row.name,
    prompt: row.prompt ?? "",
    kind: row.kind === "crm_daily" ? "crm_daily" : "custom_prompt",
    scheduleKind: row.schedule_kind,
    intervalMinutes: row.interval_minutes,
    configVersion: Number(row.config_version),
    runIfChanged: row.run_if_changed,
    localTime: row.local_time || "12:00",
    enabled: Boolean(row.enabled),
    ...(row.kind === "crm_daily" ? { nextDueAt } : {}),
    running: !!row.active_run_id,
    activeRunId: row.active_run_id ?? null,
    lastRunAt: row.last_run_at ? new Date(row.last_run_at).toISOString() : null,
    lastStatus: row.last_status ?? "",
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

async function ensureSeeded(c: PoolClient, a: Actor): Promise<void> {
  // Ensure bot_policies row exists so we can track workspace_seeded atomically per member
  await c.query(
    `INSERT INTO bot_policies(workspace_id,owner_member_id,kind,attachment_mode) VALUES($1,$2,'crm_daily','authorized') ON CONFLICT DO NOTHING`,
    [workspaceId, a.owner],
  );
  const pol = await c.query<{ workspace_seeded: boolean; enabled: boolean; local_time: string }>(
    `SELECT workspace_seeded,enabled,local_time FROM bot_policies WHERE workspace_id=$1 AND owner_member_id=$2 AND kind='crm_daily' FOR UPDATE`,
    [workspaceId, a.owner],
  );
  if (pol.rows[0]?.workspace_seeded) return;

  const existing = await c.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM bot_profiles WHERE workspace_id=$1 AND owner_member_id=$2`,
    [workspaceId, a.owner],
  );
  if ((existing.rows[0]?.n ?? 0) === 0) {
    const botId = randomUUID();
    const chatId = randomUUID();
    const autoId = randomUUID();
    const crmEnabled = Boolean(pol.rows[0]?.enabled);
    const crmTime = pol.rows[0]?.local_time || "12:00";

    await c.query(
      `INSERT INTO bot_profiles(id,workspace_id,owner_member_id,name,description,avatar,preset_kind,soul,capabilities,core_grants)
       VALUES($1,$2,$3,$4,$5,'robot','crm',$6,$7,$8)`,
      [
        botId,
        workspaceId,
        a.owner,
        "CRM 助手",
        "示例 Bot：整理客户需求、跟进记录与报价预填，也可以直接在这里聊天交办任务。",
        "你是外贸业务员的 CRM 与单证助手。帮助整理客户沟通要点、跟进待办、报价草稿和客户复盘。所有建议简洁清晰、用白话表达，关键信息注明依据。",
        JSON.stringify({ crmSync: true, orderPrefill: true, browserAutomation: true }), NEW_BOT_CORE_GRANTS,
      ],
    );
    await c.query(
      `INSERT INTO bot_chats(id,workspace_id,owner_member_id,bot_id,title,is_home)
       VALUES($1,$2,$3,$4,'主聊天',true)`,
      [chatId, workspaceId, a.owner, botId],
    );
    await c.query(
      `INSERT INTO bot_automations(id,workspace_id,owner_member_id,bot_id,name,prompt,kind,schedule_kind,local_time,enabled)
       VALUES($1,$2,$3,$4,$5,$6,'crm_daily','daily',$7,$8)`,
      [
        autoId,
        workspaceId,
        a.owner,
        botId,
        "每日整理 CRM",
        "检查本人已连接账号的新增单聊记录，将客户标签、画像和跟进建议整理到客户档案。",
        crmTime,
        crmEnabled,
      ],
    );
  }
  await c.query(
    `UPDATE bot_policies SET workspace_seeded=true WHERE workspace_id=$1 AND owner_member_id=$2 AND kind='crm_daily'`,
    [workspaceId, a.owner],
  );
}

export async function getBotWorkspace(c: PoolClient, a: Actor): Promise<BotWorkspaceResponse> {
  await ensureSeeded(c, a);
  await syncAutomationCards(c, a);
  const botsRes = await c.query(
    `SELECT * FROM bot_profiles WHERE workspace_id=$1 AND owner_member_id=$2 ORDER BY created_at ASC, id ASC`,
    [workspaceId, a.owner],
  );
  const chatsRes = await c.query(
    `SELECT * FROM bot_chats WHERE workspace_id=$1 AND owner_member_id=$2 ORDER BY is_home DESC, created_at ASC, id ASC`,
    [workspaceId, a.owner],
  );
  const autosRes = await c.query(
    `SELECT b.*, p.next_due_at, CASE WHEN b.kind='custom_prompt' THEN
       (SELECT id FROM bot_task_runs r WHERE r.workspace_id=b.workspace_id AND r.owner_member_id=b.owner_member_id
        AND r.bot_id=b.bot_id AND r.kind='custom_prompt' AND r.source_id=b.id AND r.state IN ('waiting_device','leased','retry_wait')
        ORDER BY (r.state='leased') DESC,scheduled_at LIMIT 1)
       ELSE (SELECT id FROM bot_runs r WHERE r.workspace_id=b.workspace_id AND r.owner_member_id=b.owner_member_id
       AND r.kind='crm_daily' AND r.state IN ('waiting_device','leased','retry_wait') AND r.automation_id=b.id
       ORDER BY (r.state='leased') DESC, scheduled_at LIMIT 1) END active_run_id
     FROM bot_automations b LEFT JOIN bot_policies p ON p.workspace_id=b.workspace_id
       AND p.owner_member_id=b.owner_member_id AND p.kind=b.kind
     WHERE b.workspace_id=$1 AND b.owner_member_id=$2 ORDER BY b.created_at ASC, b.id ASC`,
    [workspaceId, a.owner],
  );
  return {
    bots: botsRes.rows.map(mapBot),
    chats: chatsRes.rows.map(mapChat),
    automations: autosRes.rows.map(row => mapAutomation(row)),
  };
}

export async function createBotProfile(c: PoolClient, a: Actor, body: unknown): Promise<{ bot: BotProfile; homeChat: BotChatThread }> {
  if (!body || typeof body !== "object" || Array.isArray(body)) bad();
  const data = body as Record<string, unknown>;
  const rawRoleInput = data.roleTemplate !== undefined
    ? data.roleTemplate
    : data.rolePresetId !== undefined
      ? {
          presetId: data.rolePresetId,
          ...(data.accountIds !== undefined ? { accountIds: data.accountIds } : {}),
          ...(data.companyId !== undefined ? { companyId: data.companyId } : {}),
          ...(data.materialTags !== undefined ? { materialTags: data.materialTags } : {}),
        }
      : undefined;
  const parsedRole = rawRoleInput !== undefined ? parseRoleTemplateInput(rawRoleInput, a.user.role) : null;
  const roleDef = parsedRole ? getBotRoleTemplate(parsedRole.presetId) : null;

  if (parsedRole && parsedRole.accountIds.length > 0) {
    const ownedAccounts = (await c.query<{ id: string }>(
      `SELECT id FROM wa_accounts WHERE workspace_id=$1 AND member_id=$2 AND id=ANY($3) AND status='active'`,
      [...ownerKey(a), parsedRole.accountIds],
    )).rows;
    if (ownedAccounts.length !== parsedRole.accountIds.length) forbidden();
  }

  const name = data.name !== undefined && typeof data.name === "string" && data.name.trim()
    ? cleanText(data.name, 60, true)
    : roleDef
      ? roleDef.name
      : bad();
  const description = data.description !== undefined
    ? cleanText(data.description, 240)
    : (roleDef?.description ?? "");
  const avatar: BotAvatarKey = typeof data.avatar === "string" && AVATARS.has(data.avatar as BotAvatarKey)
    ? (data.avatar as BotAvatarKey)
    : (roleDef?.avatar ?? "robot");
  await policy(c, a);
  const soul = data.soul !== undefined
    ? cleanLongText(data.soul, 12000)
    : (roleDef?.defaultSoul ?? "");
  const memory = data.memory === undefined ? "" : cleanLongText(data.memory, 12000);
  const presetKind = roleDef
    ? roleDef.presetKind
    : data.presetKind === "crm"
      ? "crm"
      : "custom";
  const capabilities = roleDef?.readOnly
    ? { crmSync: false, orderPrefill: false, browserAutomation: false }
    : presetKind === "crm"
      ? { crmSync: true, orderPrefill: true, browserAutomation: true }
      : { crmSync: false, orderPrefill: false, browserAutomation: true };
  const initialGrants = parsedRole
    ? buildRoleTemplateCoreGrants(parsedRole.presetId, {
        accountIds: parsedRole.accountIds,
        companyId: parsedRole.companyId,
      })
    : NEW_BOT_CORE_GRANTS;

  const count = await c.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM bot_profiles WHERE workspace_id=$1 AND owner_member_id=$2`,
    [workspaceId, a.owner],
  );
  if ((count.rows[0]?.n ?? 0) >= 30) bad();

  const botId = randomUUID();
  const chatId = randomUUID();
  const initialSettings: Record<string, unknown> = parsedRole && roleDef
    ? {
        roleTemplate: parsedRole.record,
        enabledSkillIds: [...roleDef.defaultEnabledSkillIds],
      }
    : {};
  const botRes = await c.query(
    `INSERT INTO bot_profiles(id,workspace_id,owner_member_id,name,description,avatar,preset_kind,soul,capabilities,memory,core_grants,settings_json)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [botId, workspaceId, a.owner, name, description, avatar, presetKind, soul, JSON.stringify(capabilities), memory, initialGrants, JSON.stringify(initialSettings)],
  );
  const chatRes = await c.query(
    `INSERT INTO bot_chats(id,workspace_id,owner_member_id,bot_id,title,is_home)
     VALUES($1,$2,$3,$4,'主聊天',true) RETURNING *`,
    [chatId, workspaceId, a.owner, botId],
  );
  await c.query(
    `INSERT INTO bot_policies(workspace_id,owner_member_id,kind,workspace_seeded,attachment_mode) VALUES($1,$2,'crm_daily',true,'authorized')
     ON CONFLICT (workspace_id,owner_member_id,kind) DO UPDATE SET workspace_seeded=true`,
    [workspaceId, a.owner],
  );
  const updatePayload = parsedRole && roleDef
    ? {
        ...data,
        name,
        description,
        avatar,
        soul,
        roleTemplate: parsedRole.record,
        ...(data.enabledSkillIds === undefined ? { enabledSkillIds: [...roleDef.defaultEnabledSkillIds] } : {}),
      }
    : data;
  const bot = await updateBotProfile(c, a, botRes.rows[0].id, updatePayload);
  return { bot, homeChat: mapChat(chatRes.rows[0]) };
}

export async function unbindProviderChats(c: PoolClient, a: Actor, body: unknown) {
  fields(body, ["provider"]);
  if (!isBotProviderId(body.provider)) bad();
  await c.query(`UPDATE bot_chats h SET codex_thread_id=NULL FROM bot_profiles p
    WHERE h.workspace_id=$1 AND h.owner_member_id=$2 AND h.bot_id=p.id AND p.agent=$3
      AND h.codex_thread_id IS NOT NULL`, [...ownerKey(a), body.provider]);
  return {ok: true};
}

export async function updateBotProfile(c: PoolClient, a: Actor, botIdRaw: string, body: unknown): Promise<BotProfile> {
  const botId = uuid(botIdRaw);
  if (!body || typeof body !== "object" || Array.isArray(body)) bad();
  const data = body as Record<string, unknown>;
  await policy(c, a);
  const cur = await c.query(
    `SELECT * FROM bot_profiles WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 FOR UPDATE`,
    [workspaceId, a.owner, botId],
  );
  if (!cur.rowCount) missing();
  const prev = cur.rows[0];
  const prevBot = mapBot(prev);
  const prevIsBoss = isReadOnlyBossDistiller(prevBot);
  const nextSettings = profileSettings(data, a);
  const nextRolePresetId = nextSettings.roleTemplate?.presetId;
  const nextIsBoss = nextRolePresetId !== undefined ? nextRolePresetId === "boss_distiller" : prevIsBoss;

  if (prevIsBoss || nextIsBoss) {
    if (a.user.role !== "admin") forbidden("仅管理员可管理「经营参谋与销冠蒸馏官」");
  }
  if (prevIsBoss && data.roleTemplate !== undefined && nextRolePresetId !== "boss_distiller") {
    throw new ApiError(400, "经营参谋与销冠蒸馏官不可更改岗位类型或解除只读锁");
  }
  if (nextSettings.roleTemplate?.accountIds?.length) {
    const ownedAccounts = (await c.query<{ id: string }>(
      `SELECT id FROM wa_accounts WHERE workspace_id=$1 AND member_id=$2 AND id=ANY($3) AND status='active'`,
      [...ownerKey(a), nextSettings.roleTemplate.accountIds],
    )).rows;
    if (ownedAccounts.length !== nextSettings.roleTemplate.accountIds.length) forbidden();
  }

  const name = data.name !== undefined ? cleanText(data.name, 60, true) : prev.name;
  const description = data.description !== undefined ? cleanText(data.description, 240) : prev.description;
  const avatar = data.avatar !== undefined
    ? (typeof data.avatar === "string" && AVATARS.has(data.avatar as BotAvatarKey) ? data.avatar : bad())
    : prev.avatar;
  const agent = data.agent === undefined ? prev.agent : isBotProviderId(data.agent) ? data.agent : bad();
  const model = data.model !== undefined ? cleanText(data.model, 100) : prev.model;
  const reasoningEffort = data.reasoningEffort !== undefined
    ? (typeof data.reasoningEffort === "string" && EFFORTS.has(data.reasoningEffort) ? data.reasoningEffort : bad())
    : prev.reasoning_effort;
  const paused = data.paused !== undefined
    ? (typeof data.paused === "boolean" ? data.paused : bad())
    : prev.paused;
  const soul = data.soul !== undefined ? cleanLongText(data.soul, 12000) : prev.soul;
  const memory = data.memory !== undefined ? cleanLongText(data.memory, 12000) : prev.memory;
  if (soul !== prev.soul || memory !== prev.memory) throw new ApiError(428, "请通过文档版本入口保存职责和记忆");
  if (data.expectedProfileVersion !== undefined && number(data.expectedProfileVersion) !== Number(prev.profile_version)) conflict();
  const enabledMcps = data.enabledMcpIds !== undefined
    ? (Array.isArray(data.enabledMcpIds) && data.enabledMcpIds.length <= 64 && data.enabledMcpIds.every(v => typeof v === "string" && v.length <= 128)
      ? data.enabledMcpIds
      : bad())
    : prev.enabled_mcps;
  let capabilities = { ...prev.capabilities };
  if (data.capabilities !== undefined) {
    fields(data.capabilities, ["crmSync", "orderPrefill", "browserAutomation"]);
    for (const [key, value] of Object.entries(data.capabilities)) {
      if (typeof value !== "boolean") bad();
      capabilities[key] = value;
    }
  }

  let forcedGrants: ReturnType<typeof normalizeBotCoreGrants> | null = null;
  if (nextIsBoss) {
    if (
      data.capabilities !== undefined &&
      (capabilities.crmSync || capabilities.orderPrefill || capabilities.browserAutomation)
    ) {
      throw new ApiError(400, "经营参谋与销冠蒸馏官锁定为严格只读模式，不可开启写入或浏览器自动化能力");
    }
    if (data.autoSyncUnbound === true) {
      throw new ApiError(400, "经营参谋与销冠蒸馏官锁定为严格只读模式，不可开启自动建档");
    }
    capabilities = { crmSync: false, orderPrefill: false, browserAutomation: false };
    nextSettings.autoSyncUnbound = false;
    const prevGrants = prevBot.coreGrants ? normalizeBotCoreGrants(prevBot.coreGrants) : null;
    if (!prevIsBoss || !prevGrants || prevGrants.writeMode !== "propose" || prevGrants.allowProposals !== false) {
      forcedGrants = !prevIsBoss
        ? buildRoleTemplateCoreGrants("boss_distiller", {
            accountIds: nextSettings.roleTemplate?.accountIds,
            companyId: nextSettings.roleTemplate?.companyId,
          })
        : { ...(prevGrants ?? buildRoleTemplateCoreGrants("boss_distiller")), writeMode: "propose", allowProposals: false };
    }
  }

  const updated = forcedGrants
    ? await c.query(
        `UPDATE bot_profiles
         SET name=$4,description=$5,avatar=$6,model=$7,reasoning_effort=$8,paused=$9,soul=$10,memory=$11,
             enabled_mcps=$12,capabilities=$13,agent=$14,settings_json=settings_json || $15::jsonb,
             core_grants=$16,scope_version=scope_version+1,profile_version=profile_version+1,updated_at=now()
         WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 RETURNING *`,
        [
          workspaceId, a.owner, botId,
          name, description, avatar, model, reasoningEffort, paused, soul, memory,
          JSON.stringify(enabledMcps), JSON.stringify(capabilities), agent, JSON.stringify(nextSettings),
          forcedGrants,
        ],
      )
    : await c.query(
        `UPDATE bot_profiles
         SET name=$4,description=$5,avatar=$6,model=$7,reasoning_effort=$8,paused=$9,soul=$10,memory=$11,
             enabled_mcps=$12,capabilities=$13,agent=$14,settings_json=settings_json || $15::jsonb,profile_version=profile_version+1,updated_at=now()
         WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 RETURNING *`,
        [
          workspaceId, a.owner, botId,
          name, description, avatar, model, reasoningEffort, paused, soul, memory,
          JSON.stringify(enabledMcps), JSON.stringify(capabilities), agent, JSON.stringify(nextSettings),
        ],
      );
  const bot = mapBot(updated.rows[0]);
  if (prev.agent !== agent || prev.model !== model) {
    await c.query(`UPDATE bot_chats SET codex_thread_id=NULL WHERE ${owned} AND bot_id=$3`,
      [...ownerKey(a), botId]);
  }
  if (paused || prev.agent !== agent || prev.model !== model) await cancelTasks(c, a, botId);
  for (const [key, kind] of [["lookAround","look_around"],["tidyUp","tidy_up"]] as const) {
    if (data[key] !== undefined || paused !== prev.paused) {
      await armTask(c, a, bot, kind, botId, bot.profileVersion!, !paused && !!bot[key]?.on);
    }
  }
  return bot;
}

export async function deleteBotProfile(c: PoolClient, a: Actor, botIdRaw: string): Promise<{ ok: true }> {
  const botId = uuid(botIdRaw);
  const target = await ownedBot(c, a, botId, false);
  if (target.presetKind === "crm") throw new ApiError(409, "内置 Bot 可改名或暂停，不能删除");
  if (isReadOnlyBossDistiller(target) && a.user.role !== "admin") forbidden("仅管理员可管理「经营参谋与销冠蒸馏官」");
  await c.query(`UPDATE wa_accounts SET takeover_bot_id=NULL,takeover_mode='off',takeover_version=takeover_version+1,
    takeover_policy='{}' WHERE workspace_id=$1 AND member_id=$2 AND takeover_bot_id=$3`, [...ownerKey(a), botId]);
  await policy(c, a);
  const res = await c.query(
    `DELETE FROM bot_profiles WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3`,
    [workspaceId, a.owner, botId],
  );
  if (!res.rowCount) missing();
  await disableOrphanedCrmSchedule(c, a);
  return { ok: true };
}

export async function createBotChat(c: PoolClient, a: Actor, botIdRaw: string, body: unknown): Promise<BotChatThread> {
  const botId = uuid(botIdRaw);
  const exists = await c.query(
    `SELECT 1 FROM bot_profiles WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3`,
    [workspaceId, a.owner, botId],
  );
  if (!exists.rowCount) missing();
  const data = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const title = data.title !== undefined && typeof data.title === "string" && data.title.trim()
    ? cleanText(data.title, 80, true)
    : "新会话";
  const hasScope = data.contextScopeKey !== undefined && data.contextScopeKey !== null;
  const contextScopeKey = hasScope ? (normalizeBotContextScopeKey(data.contextScopeKey) ?? bad()) : null;
  const chatId = randomUUID();
  if (contextScopeKey) {
    const res = await c.query(
      `INSERT INTO bot_chats(id,workspace_id,owner_member_id,bot_id,title,is_home,context_scope_key)
       VALUES($1,$2,$3,$4,$5,false,$6)
       ON CONFLICT (workspace_id, owner_member_id, bot_id, context_scope_key)
       WHERE context_scope_key IS NOT NULL
       DO UPDATE SET updated_at = bot_chats.updated_at
       RETURNING *`,
      [chatId, workspaceId, a.owner, botId, title, contextScopeKey],
    );
    return mapChat(res.rows[0]);
  }
  const res = await c.query(
    `INSERT INTO bot_chats(id,workspace_id,owner_member_id,bot_id,title,is_home)
     VALUES($1,$2,$3,$4,$5,false) RETURNING *`,
    [chatId, workspaceId, a.owner, botId, title],
  );
  return mapChat(res.rows[0]);
}

export async function findBotChatByScope(
  c: PoolClient,
  a: Actor,
  botIdRaw: string,
  scopeRaw: string | null,
): Promise<{ chat: BotChatThread | null; messages: BotChatMessage[] }> {
  const botId = uuid(botIdRaw);
  const contextScopeKey = normalizeBotContextScopeKey(scopeRaw) ?? bad();
  await ownedBot(c, a, botId, false);
  const chatRes = await c.query(
    `SELECT * FROM bot_chats
     WHERE workspace_id=$1 AND owner_member_id=$2 AND bot_id=$3 AND context_scope_key=$4`,
    [workspaceId, a.owner, botId, contextScopeKey],
  );
  if (!chatRes.rowCount) {
    return { chat: null, messages: [] };
  }
  const chat = mapChat(chatRes.rows[0]);
  const msgRes = await c.query(
    `SELECT * FROM bot_chat_messages WHERE workspace_id=$1 AND owner_member_id=$2 AND chat_id=$3
     ORDER BY created_at DESC, id DESC LIMIT 200`,
    [workspaceId, a.owner, chat.id],
  );
  return { chat, messages: msgRes.rows.reverse().map(mapMessage) };
}

export async function updateBotChat(c: PoolClient, a: Actor, chatIdRaw: string, body: unknown): Promise<BotChatThread> {
  const chatId = uuid(chatIdRaw);
  if (!body || typeof body !== "object" || Array.isArray(body)) bad();
  const data = body as Record<string, unknown>;
  const cur = await c.query(
    `SELECT * FROM bot_chats WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 FOR UPDATE`,
    [workspaceId, a.owner, chatId],
  );
  if (!cur.rowCount) missing();
  const prev = cur.rows[0];
  const title = data.title !== undefined ? cleanText(data.title, 80, true) : prev.title;
  const codexThreadId = data.codexThreadId !== undefined
    ? (data.codexThreadId === null ? null : cleanText(data.codexThreadId, 128))
    : prev.codex_thread_id;
  const updated = await c.query(
    `UPDATE bot_chats SET title=$4,codex_thread_id=$5,updated_at=now()
     WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 RETURNING *`,
    [workspaceId, a.owner, chatId, title, codexThreadId],
  );
  return mapChat(updated.rows[0]);
}

export async function deleteBotChat(c: PoolClient, a: Actor, chatIdRaw: string): Promise<{ ok: true }> {
  const chatId = uuid(chatIdRaw);
  const cur = await c.query<{ is_home: boolean }>(
    `SELECT is_home FROM bot_chats WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 FOR UPDATE`,
    [workspaceId, a.owner, chatId],
  );
  if (!cur.rowCount) missing();
  if (cur.rows[0].is_home) {
    // Clearing home chat removes its messages & resets codex_thread_id while keeping the home chat
    await c.query(
      `DELETE FROM bot_chat_messages WHERE workspace_id=$1 AND owner_member_id=$2 AND chat_id=$3`,
      [workspaceId, a.owner, chatId],
    );
    await c.query(
      `UPDATE bot_chats SET codex_thread_id=NULL,last_message_preview='',last_message_at=NULL,updated_at=now()
       WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3`,
      [workspaceId, a.owner, chatId],
    );
    return { ok: true };
  }
  await c.query(
    `DELETE FROM bot_chats WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3`,
    [workspaceId, a.owner, chatId],
  );
  return { ok: true };
}

export async function listBotChatMessages(c: PoolClient, a: Actor, chatIdRaw: string): Promise<{ messages: BotChatMessage[] }> {
  const chatId = uuid(chatIdRaw);
  const exists = await c.query(
    `SELECT 1 FROM bot_chats WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3`,
    [workspaceId, a.owner, chatId],
  );
  if (!exists.rowCount) missing();
  const res = await c.query(
    `SELECT * FROM bot_chat_messages WHERE workspace_id=$1 AND owner_member_id=$2 AND chat_id=$3
     ORDER BY created_at DESC, id DESC LIMIT 200`,
    [workspaceId, a.owner, chatId],
  );
  return { messages: res.rows.reverse().map(mapMessage) };
}

export async function appendBotChatMessage(
  c: PoolClient,
  a: Actor,
  chatIdRaw: string,
  body: unknown,
): Promise<{ message: BotChatMessage; chat: BotChatThread }> {
  const chatId = uuid(chatIdRaw);
  if (!body || typeof body !== "object" || Array.isArray(body)) bad();
  const data = body as Record<string, unknown>;
  const role = data.role === "user" || data.role === "assistant" || data.role === "system" || data.role === "automation_result" ? data.role : bad();
  const content = cleanLongText(data.content, 60000);
  if (!content.trim()) bad();
  let status = data.status === "error" || data.status === "cancelled" ? data.status : "done";
  const codexThreadId = data.codexThreadId !== undefined
    ? (data.codexThreadId === null ? null : cleanText(data.codexThreadId, 128))
    : undefined;

  const cur = await c.query(
    `SELECT * FROM bot_chats WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 FOR UPDATE`,
    [workspaceId, a.owner, chatId],
  );
  if (!cur.rowCount) missing();
  const botId = cur.rows[0].bot_id;
  let msgId: string = randomUUID();
  const meta: Pick<BotChatMessage, "attachments" | "automationResult" | "trace"> = {};
  if (data.attachments !== undefined) meta.attachments = attachmentMeta(data.attachments);
  if (role === "assistant" && data.trace !== undefined && data.trace !== null) {
    meta.trace = parseTraceMeta(data.trace);
  }
  if (role === "automation_result") {
    const note = data.automationResult;
    if (!cur.rows[0].is_home || codexThreadId !== undefined) bad();
    fields(note, ["automationId", "automationName", "botName", "runId", "trigger", "outcome", "result", "at", "readWith"]);
    const automationId = uuid(note.automationId), runId = operation(note.runId);
    const outcome = note.outcome;
    if (note.trigger !== "manual" || (outcome !== "finished" && outcome !== "failed" && outcome !== "running")) bad();
    // Only custom prompts originate in the renderer. CRM run receipts are written by the server.
    const auto = (await c.query(`SELECT b.name, p.name bot_name FROM bot_automations b JOIN bot_profiles p ON p.id=b.bot_id
      WHERE b.workspace_id=$1 AND b.owner_member_id=$2 AND b.bot_id=$3 AND b.id=$4 AND b.kind='custom_prompt'`,
      [workspaceId, a.owner, botId, automationId])).rows[0];
    if (!auto) missing();
    const prior = (await c.query(`SELECT * FROM bot_chat_messages WHERE workspace_id=$1 AND owner_member_id=$2
      AND chat_id=$3 AND role='automation_result' AND meta_json#>>'{automationResult,automationId}'=$4
      AND meta_json#>>'{automationResult,runId}'=$5`, [workspaceId, a.owner, chatId, automationId, runId])).rows[0];
    if (prior && prior.status !== "running") return { message: mapMessage(prior), chat: mapChat(cur.rows[0]) };
    if (prior) msgId = prior.id;
    status = outcome === "failed" ? "error" : outcome === "running" ? "running" : "done";
    meta.automationResult = { automationId, automationName: auto.name, botName: auto.bot_name, runId, outcome,
      trigger: "manual", result: content, at: new Date().toISOString() };
  }
  const msgRes = await c.query(
    `INSERT INTO bot_chat_messages(id,workspace_id,owner_member_id,bot_id,chat_id,role,content,status,meta_json)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT(id) DO UPDATE SET content=excluded.content,status=excluded.status,meta_json=excluded.meta_json
     WHERE bot_chat_messages.workspace_id=$2 AND bot_chat_messages.owner_member_id=$3 AND bot_chat_messages.chat_id=$5
       AND bot_chat_messages.role='automation_result' AND bot_chat_messages.status='running' RETURNING *`,
    [msgId, workspaceId, a.owner, botId, chatId, role, content, status, meta],
  );
  const preview = content.replace(/\s+/g, " ").trim().slice(0, 120);
  let nextThreadId = codexThreadId !== undefined ? codexThreadId : cur.rows[0].codex_thread_id;
  if (codexThreadId && data.expectedProfileVersion !== undefined) {
    const current = await ownedBot(c, a, botId, false);
    if (number(data.expectedProfileVersion) !== current.profileVersion) nextThreadId = null;
  }
  const chatRes = await c.query(
    `UPDATE bot_chats SET codex_thread_id=$4,last_message_preview=$5,last_message_at=now(),updated_at=now()
     WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 RETURNING *`,
    [workspaceId, a.owner, chatId, nextThreadId, preview],
  );
  return { message: mapMessage(msgRes.rows[0]), chat: mapChat(chatRes.rows[0]) };
}

export async function rewindBotChatMessages(
  c: PoolClient,
  a: Actor,
  chatIdRaw: string,
  body: unknown,
): Promise<{ chat: BotChatThread; messages: BotChatMessage[]; deletedCount: number }> {
  const chatId = uuid(chatIdRaw);
  fields(body, ["messageId", "inclusive"]);
  const messageId = uuid(body.messageId);
  const inclusive = body.inclusive === undefined ? true : flag(body.inclusive);
  const cur = await c.query(
    `SELECT * FROM bot_chats WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 FOR UPDATE`,
    [workspaceId, a.owner, chatId],
  );
  if (!cur.rowCount) missing();
  const target = (await c.query<{ created_at: Date; id: string }>(
    `SELECT created_at, id FROM bot_chat_messages WHERE workspace_id=$1 AND owner_member_id=$2 AND chat_id=$3 AND id=$4`,
    [workspaceId, a.owner, chatId, messageId],
  )).rows[0];
  if (!target) missing();
  const op = inclusive ? ">=" : ">";
  const deleted = await c.query(
    `DELETE FROM bot_chat_messages WHERE workspace_id=$1 AND owner_member_id=$2 AND chat_id=$3
     AND (created_at, id) ${op} ($4, $5)`,
    [workspaceId, a.owner, chatId, target.created_at, target.id],
  );
  const remaining = await c.query(
    `SELECT * FROM bot_chat_messages WHERE workspace_id=$1 AND owner_member_id=$2 AND chat_id=$3
     ORDER BY created_at DESC, id DESC LIMIT 200`,
    [workspaceId, a.owner, chatId],
  );
  const messages = remaining.rows.reverse().map(mapMessage);
  const last = messages.at(-1);
  const preview = last ? last.content.replace(/\s+/g, " ").trim().slice(0, 120) : "";
  const lastAt = last ? last.createdAt : null;
  const chatRes = await c.query(
    `UPDATE bot_chats SET codex_thread_id=NULL,last_message_preview=$4,last_message_at=$5,updated_at=now()
     WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 RETURNING *`,
    [workspaceId, a.owner, chatId, preview, lastAt],
  );
  return { chat: mapChat(chatRes.rows[0]), messages, deletedCount: deleted.rowCount ?? 0 };
}

async function disableOrphanedCrmSchedule(c: PoolClient, a: Actor) {
  const active = await c.query(
    `SELECT 1 FROM bot_automations WHERE workspace_id=$1 AND owner_member_id=$2 AND kind='crm_daily' AND schedule_kind='daily' AND enabled=true LIMIT 1`,
    [workspaceId, a.owner],
  );
  if (active.rowCount) return;
  const cur = await policy(c, a);
  if (cur.enabled || cur.nextDueAt) {
    await savePolicy(c, a, { enabled: false });
  }
}

async function automationSchedule(c: PoolClient, a: Actor, data: Record<string, unknown>,
  current: Awaited<ReturnType<typeof policy>> | undefined, previous?: { schedule_kind: string; local_time: string; enabled: boolean; interval_minutes: number; run_if_changed: boolean }) {
  const scheduleKind = data.scheduleKind ?? previous?.schedule_kind ?? (current ? "daily" : "manual");
  if (scheduleKind !== "daily" && scheduleKind !== "manual" && (current || scheduleKind !== "interval")) bad();
  if (scheduleKind !== "interval" && data.intervalMinutes != null) bad();
  const intervalMinutes = scheduleKind === "interval"
    ? number(data.intervalMinutes === undefined ? previous?.interval_minutes : data.intervalMinutes, 10, 1440) : null;
  const runIfChanged = data.runIfChanged === undefined ? previous?.run_if_changed ?? true : flag(data.runIfChanged);
  const time = data.localTime === undefined ? data.dailyTime : data.localTime;
  const localTime = time === undefined ? current?.localTime ?? previous?.local_time ?? "12:00" : cleanLocalTime(time);
  const rawEnabled = data.enabled === undefined ? (previous?.enabled ?? current?.enabled ?? false) : flag(data.enabled);
  const enabled = current && scheduleKind !== "daily" ? false : rawEnabled;
  let nextDueAt = current?.nextDueAt?.toISOString() ?? null;
  if (current && (enabled !== current.enabled || localTime !== current.localTime || enabled !== !!nextDueAt)) {
    const saved = await savePolicy(c, a, { enabled, localTime });
    nextDueAt = saved.nextDueAt;
  }
  return { scheduleKind, localTime, enabled, nextDueAt, intervalMinutes, runIfChanged };
}

export async function createBotAutomation(c: PoolClient, a: Actor, botIdRaw: string, body: unknown): Promise<BotAutomation> {
  const botId = uuid(botIdRaw);
  await policy(c, a);
  const bot = await ownedBot(c, a, botId);
  if (!body || typeof body !== "object" || Array.isArray(body)) bad();
  const data = body as Record<string, unknown>;
  const name = cleanText(data.name, 80, true);
  const prompt = data.prompt !== undefined ? cleanLongText(data.prompt, 4000) : "";
  const kind = (data.kind ?? data.actionKind) === "crm_daily" ? "crm_daily" : "custom_prompt";
  const current = kind === "crm_daily" ? await policy(c, a) : undefined;
  const { scheduleKind, localTime, enabled, nextDueAt, intervalMinutes, runIfChanged } = await automationSchedule(c, a, data, current);

  const autoId = randomUUID();
  const res = await c.query(
    `INSERT INTO bot_automations(id,workspace_id,owner_member_id,bot_id,name,prompt,kind,schedule_kind,local_time,enabled,interval_minutes,run_if_changed)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [autoId, workspaceId, a.owner, botId, name, prompt, kind, scheduleKind, localTime, enabled, intervalMinutes, runIfChanged],
  );
  const automation = mapAutomation(res.rows[0], nextDueAt);
  if (!current) await armTask(c, a, bot, "custom_prompt", autoId, 1, enabled && scheduleKind !== "manual", automation);
  return automation;
}

export async function updateBotAutomation(c: PoolClient, a: Actor, autoIdRaw: string, body: unknown): Promise<BotAutomation> {
  const autoId = uuid(autoIdRaw);
  if (!body || typeof body !== "object" || Array.isArray(body)) bad();
  const data = body as Record<string, unknown>;
  const current = await policy(c, a);
  const bot = await automationBot(c, a, autoId);
  const cur = await c.query(
    `SELECT * FROM bot_automations WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 FOR UPDATE`,
    [workspaceId, a.owner, autoId],
  );
  if (!cur.rowCount) missing();
  const prev = cur.rows[0];
  const name = data.name !== undefined ? cleanText(data.name, 80, true) : prev.name;
  const prompt = data.prompt !== undefined ? cleanLongText(data.prompt, 4000) : prev.prompt;
  const { scheduleKind, localTime, enabled, nextDueAt, intervalMinutes, runIfChanged } = await automationSchedule(
    c, a, data, prev.kind === "crm_daily" ? current : undefined, prev);
  const lastStatus = prev.kind === "custom_prompt" && data.lastStatus !== undefined
    ? cleanText(data.lastStatus, 120) : prev.last_status;
  const touchLastRun = prev.kind === "custom_prompt" && data.markRun === true;

  if (data.expectedConfigVersion !== undefined && number(data.expectedConfigVersion) !== Number(prev.config_version)) conflict();
  const changed = name !== prev.name || prompt !== prev.prompt || scheduleKind !== prev.schedule_kind ||
    localTime !== prev.local_time || enabled !== prev.enabled || intervalMinutes !== prev.interval_minutes || runIfChanged !== prev.run_if_changed;
  const updated = await c.query(
    `UPDATE bot_automations
     SET name=$4,prompt=$5,schedule_kind=$6,local_time=$7,enabled=$8,interval_minutes=$11,run_if_changed=$12,config_version=config_version+$13,
         last_status=CASE WHEN kind='custom_prompt' THEN $9 ELSE last_status END,
         last_run_at=CASE WHEN $10 THEN now() ELSE last_run_at END,updated_at=now()
     WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 RETURNING *`,
    [workspaceId, a.owner, autoId, name, prompt, scheduleKind, localTime, enabled, lastStatus, touchLastRun, intervalMinutes, runIfChanged, Number(changed)],
  );
  const automation = mapAutomation(updated.rows[0], nextDueAt);
  if (changed && prev.kind === "custom_prompt") await armTask(c, a, bot, "custom_prompt", autoId,
    automation.configVersion!, enabled && scheduleKind !== "manual", automation);
  return automation;
}

export async function deleteBotAutomation(c: PoolClient, a: Actor, autoIdRaw: string): Promise<{ ok: true }> {
  const autoId = uuid(autoIdRaw);
  await policy(c, a);
  const bot = await automationBot(c, a, autoId);
  const res = await c.query<{ kind: string }>(
    `DELETE FROM bot_automations WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 RETURNING kind`,
    [workspaceId, a.owner, autoId],
  );
  if (!res.rowCount) missing();
  await c.query(`DELETE FROM bot_task_state WHERE ${owned} AND bot_id=$3 AND kind='custom_prompt' AND source_id=$4`,
    [...ownerKey(a), bot.id, autoId]);
  await cancelTasks(c, a, bot.id, "custom_prompt", autoId);
  if (res.rows[0]?.kind === "crm_daily") {
    await disableOrphanedCrmSchedule(c, a);
  }
  return { ok: true };
}

export async function markAutomationRead(c: PoolClient, a: Actor, chatIdRaw: string, body: unknown) {
  fields(body, ["messageIds", "readWith"]);
  const chatId = uuid(chatIdRaw);
  const readWith = cleanText(body.readWith, 128, true);
  if (!Array.isArray(body.messageIds) || body.messageIds.length > 200) bad();
  const ids = body.messageIds.map(uuid);
  const key = [workspaceId, a.owner, chatId];
  const chat = await c.query("SELECT 1 FROM bot_chats WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3", key);
  if (!chat.rowCount) missing();
  await c.query(`UPDATE bot_chat_messages SET meta_json=jsonb_set(meta_json,'{automationResult,readWith}',to_jsonb($5::text))
    WHERE workspace_id=$1 AND owner_member_id=$2 AND chat_id=$3 AND id=ANY($4::uuid[])
    AND role='automation_result' AND status<>'running' AND meta_json#>>'{automationResult,readWith}' IS NULL`,
    [...key, ids, readWith]);
  return { ok: true };
}

export async function findCrmAutomation(c: PoolClient, a: Actor, id?: string) {
  const result = await c.query<{ id: string; paused: boolean; core_grants: unknown; auto_sync: boolean }>(`
    SELECT b.id,p.paused,p.core_grants,p.settings_json->'autoSyncUnbound' IS DISTINCT FROM 'false'::jsonb AS auto_sync
    FROM bot_automations b JOIN bot_profiles p ON p.id=b.bot_id AND p.workspace_id=b.workspace_id AND p.owner_member_id=b.owner_member_id
    WHERE b.workspace_id=$1 AND b.owner_member_id=$2 AND b.kind='crm_daily' AND ($3::uuid IS NULL OR b.id=$3)
    ORDER BY b.enabled DESC,(b.schedule_kind='daily') DESC,b.created_at,b.id LIMIT 1`, [...ownerKey(a), id]);
  return result.rows[0];
}

export async function crmAutomation(c: PoolClient, a: Actor, id?: string) {
  const automation = await findCrmAutomation(c, a, id);
  if (automation) return automation;
  if (id) missing();
  await ensureSeeded(c, a);
  return findCrmAutomation(c, a);
}

// Runs and their cards change within the same transaction. A run id is also its stable message id.
export async function syncAutomationCards(c: PoolClient, a: Actor) {
  const key = [workspaceId, a.owner];
  await c.query(`UPDATE bot_automations b
    SET schedule_kind=CASE WHEN p.enabled THEN 'daily' ELSE b.schedule_kind END,
        enabled=p.enabled,local_time=p.local_time,updated_at=now()
    FROM bot_policies p WHERE b.workspace_id=$1 AND b.owner_member_id=$2 AND b.kind='crm_daily'
    AND p.workspace_id=b.workspace_id AND p.owner_member_id=b.owner_member_id AND p.kind=b.kind
    AND (b.schedule_kind,b.enabled,b.local_time) IS DISTINCT FROM (
      CASE WHEN p.enabled THEN 'daily' ELSE b.schedule_kind END,p.enabled,p.local_time)`, key);
  const pending = await c.query(`SELECT r.*,b.name automation_name,p.name bot_name,p.id bot_id,h.id chat_id
    FROM bot_runs r JOIN bot_automations b ON b.id=r.automation_id AND b.workspace_id=r.workspace_id
      AND b.owner_member_id=r.owner_member_id
    JOIN bot_profiles p ON p.id=b.bot_id AND p.workspace_id=r.workspace_id AND p.owner_member_id=r.owner_member_id
    JOIN bot_chats h ON h.bot_id=b.bot_id AND h.workspace_id=r.workspace_id AND h.owner_member_id=r.owner_member_id AND h.is_home
    WHERE r.workspace_id=$1 AND r.owner_member_id=$2 AND r.kind='crm_daily'
      AND r.reported_state IS DISTINCT FROM r.state AND r.state<>'waiting_device'
    ORDER BY r.updated_at FOR UPDATE OF r,h`, key);
  for (const r of pending.rows) {
    const stats = r.intake_stats && { ...r.intake_stats, extractedThreads: r.completed_count };
    const scanned = stats ? `本次检查了已连接账号下的 ${stats.totalThreads} 条单聊，` : "已检查已连接的聊天账号，";
    const running = r.state === "leased" || r.state === "retry_wait";
    const skipped = r.state === "skipped_no_change";
    const finished = r.state === "completed";
    let result: string;
    if (r.state === "leased") result = "正在整理客户对话…";
    else if (r.state === "retry_wait") result = "整理暂时中断，等待设备自动重试…";
    else if (skipped) result = stats?.totalThreads === 0
      ? "没有找到单聊消息，请检查聊天账号连接状态和同步进度。"
      : scanned + (r.skipped_count ? "没有可提炼的新消息，请检查消息内容和附件同步进度。" : "全部已是最新状态，暂无新增待整理消息。");
    else if (finished) result = (stats
      ? `本次共扫描 ${stats.totalThreads} 条单聊（自动新建 ${stats.createdCustomers} 位客户档案、匹配关联 ${stats.matchedCustomers} 位已有客户），`
      : "") + `完成 ${r.completed_count} 条对话提炼` + (r.remaining_count > 0
      ? `，剩余 ${r.remaining_count} 条将自动继续整理。`
      : "，可在客户档案查看更新。");
    else if (r.state === "needs_review") result = scanned + `完成 ${r.completed_count} 条提炼，部分任务未能完成，请核对额度与运行记录。`;
    else if (r.state === "cancelled") result = "本次整理已取消。";
    else result = "本次整理未能完成，请检查设备和聊天账号的连接状态后重试。";
    if (r.terminal_reason && !/^[a-z_]+$/.test(r.terminal_reason) && !finished && !skipped) {
      result = (running ? "等待设备重试。" : "本次整理未能完成。") + r.terminal_reason;
    }
    const note: BotAutomationResultNote = {
      automationId: r.automation_id, automationName: r.automation_name, botName: r.bot_name, runId: r.id,
      trigger: r.trigger === "scheduled" ? "schedule" : "manual",
      outcome: running ? "running" : finished ? "finished" : skipped ? "skipped" : "failed",
      result, at: r.updated_at.toISOString(), stats,
    };
    const status = running ? "running" : note.outcome === "failed" ? "error" : "done";
    await c.query(`INSERT INTO bot_chat_messages(workspace_id,owner_member_id,id,bot_id,chat_id,role,content,status,meta_json)
      VALUES($1,$2,$3,$4,$5,'automation_result',$6,$7,$8)
      ON CONFLICT(id) DO UPDATE SET content=excluded.content,status=excluded.status,meta_json=excluded.meta_json,
        created_at=clock_timestamp() WHERE bot_chat_messages.workspace_id=$1 AND bot_chat_messages.owner_member_id=$2
        AND bot_chat_messages.chat_id=$5 AND bot_chat_messages.role='automation_result'`,
      [...key, r.id, r.bot_id, r.chat_id, result, status, { automationResult: note }]);
    await c.query(`UPDATE bot_chats SET last_message_preview=$4,last_message_at=now(),updated_at=now()
      WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3`, [...key, r.chat_id, result.slice(0, 120)]);
    await c.query(`UPDATE bot_automations SET last_status=$4,last_run_at=now(),updated_at=now()
      WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3`, [...key, r.automation_id, result]);
    await c.query("UPDATE bot_runs SET reported_state=state WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3", [...key, r.id]);
  }
}

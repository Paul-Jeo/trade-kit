import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type {
  BotAutomation,
  BotAutomationResultNote,
  BotChatAttachmentMeta,
  BotAvatarKey,
  BotChatMessage,
  BotChatThread,
  BotProfile,
  BotWorkspaceResponse,
} from "../../src/bot-types.ts";
import { isBotProviderId, normalizeBotEffortLevel, normalizeBotPermissionMode } from "../../src/bot-desktop-bridge.ts";
import { ApiError } from "../api-error.ts";
import { policy, savePolicy } from "./scheduler.ts";
import { store, workspaceId } from "../store.ts";
import { bad, fields, missing, number, operation, uuid, type Actor } from "./validation.ts";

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

function flag(value: unknown) {
  return typeof value === "boolean" ? value : bad();
}

function profileSettings(data: Record<string, unknown>) {
  const result: Partial<BotProfile> = {};
  if (data.permissionMode !== undefined) result.permissionMode = normalizeBotPermissionMode(data.permissionMode) ?? bad();
  if (data.effort !== undefined) result.effort = data.effort === null ? null : normalizeBotEffortLevel(data.effort) ?? bad();
  if (data.thinkingEnabled !== undefined) result.thinkingEnabled = flag(data.thinkingEnabled);
  if (data.autoSyncUnbound !== undefined) result.autoSyncUnbound = flag(data.autoSyncUnbound);
  const { lookAround, tidyUp, notifications } = data;
  if (lookAround !== undefined) {
    fields(lookAround, ["on", "every", "weekdaysOnly", "focus"]);
    const { every } = lookAround;
    if (every !== "2h" && every !== "4h" && every !== "daily") bad();
    result.lookAround = { on: flag(lookAround.on), every, weekdaysOnly: flag(lookAround.weekdaysOnly),
      focus: cleanText(lookAround.focus, 4000) };
  }
  if (tidyUp !== undefined) {
    fields(tidyUp, ["on", "every", "at"]);
    const { every } = tidyUp;
    if (every !== "night" && every !== "weekly") bad();
    result.tidyUp = { on: flag(tidyUp.on), every, at: cleanLocalTime(tidyUp.at) };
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
      size: number(entry.size, 0, Number.MAX_SAFE_INTEGER) };
  });
}

function mapBot(row: any): BotProfile {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    avatar: AVATARS.has(row.avatar) ? row.avatar : "robot",
    presetKind: row.preset_kind === "crm" ? "crm" : "custom",
    ...row.settings_json,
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
    scheduleKind: row.schedule_kind === "manual" ? "manual" : "daily",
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
    `INSERT INTO bot_policies(workspace_id,owner_member_id,kind) VALUES($1,$2,'crm_daily') ON CONFLICT DO NOTHING`,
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
      `INSERT INTO bot_profiles(id,workspace_id,owner_member_id,name,description,avatar,preset_kind,soul,capabilities)
       VALUES($1,$2,$3,$4,$5,'robot','crm',$6,$7)`,
      [
        botId,
        workspaceId,
        a.owner,
        "CRM 助手",
        "示例 Bot：整理客户需求、跟进记录与报价预填，也可以直接在这里聊天交办任务。",
        "你是外贸业务员的 CRM 与单证助手。帮助整理客户沟通要点、跟进待办、报价草稿和客户复盘。所有建议简洁清晰、用白话表达，关键信息注明依据。",
        JSON.stringify({ crmSync: true, orderPrefill: true }),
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
        "检查本人已授权单聊的新增沟通记录，提炼客户标签、画像与跟进草稿，放入待核对事项。",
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
    `SELECT b.*, p.next_due_at, (SELECT id FROM bot_runs r WHERE r.workspace_id=b.workspace_id AND r.owner_member_id=b.owner_member_id
       AND r.kind='crm_daily' AND r.state IN ('waiting_device','leased','retry_wait') AND r.automation_id=b.id
       ORDER BY (r.state='leased') DESC, scheduled_at LIMIT 1) active_run_id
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
  const name = cleanText(data.name, 60, true);
  const description = data.description !== undefined ? cleanText(data.description, 240) : "";
  const avatar: BotAvatarKey = typeof data.avatar === "string" && AVATARS.has(data.avatar as BotAvatarKey)
    ? (data.avatar as BotAvatarKey)
    : "robot";
  const soul = data.soul !== undefined ? cleanLongText(data.soul, 8000) : "";
  const presetKind = data.presetKind === "crm" ? "crm" : "custom";
  const capabilities = presetKind === "crm"
    ? { crmSync: true, orderPrefill: true }
    : { crmSync: false, orderPrefill: false };

  const count = await c.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM bot_profiles WHERE workspace_id=$1 AND owner_member_id=$2`,
    [workspaceId, a.owner],
  );
  if ((count.rows[0]?.n ?? 0) >= 30) bad();

  const botId = randomUUID();
  const chatId = randomUUID();
  const botRes = await c.query(
    `INSERT INTO bot_profiles(id,workspace_id,owner_member_id,name,description,avatar,preset_kind,soul,capabilities)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [botId, workspaceId, a.owner, name, description, avatar, presetKind, soul, JSON.stringify(capabilities)],
  );
  const chatRes = await c.query(
    `INSERT INTO bot_chats(id,workspace_id,owner_member_id,bot_id,title,is_home)
     VALUES($1,$2,$3,$4,'主聊天',true) RETURNING *`,
    [chatId, workspaceId, a.owner, botId],
  );
  await c.query(
    `INSERT INTO bot_policies(workspace_id,owner_member_id,kind,workspace_seeded) VALUES($1,$2,'crm_daily',true)
     ON CONFLICT (workspace_id,owner_member_id,kind) DO UPDATE SET workspace_seeded=true`,
    [workspaceId, a.owner],
  );
  const bot = await updateBotProfile(c, a, botRes.rows[0].id, data);
  return { bot, homeChat: mapChat(chatRes.rows[0]) };
}

export async function updateBotProfile(c: PoolClient, a: Actor, botIdRaw: string, body: unknown): Promise<BotProfile> {
  const botId = uuid(botIdRaw);
  if (!body || typeof body !== "object" || Array.isArray(body)) bad();
  const data = body as Record<string, unknown>;
  const cur = await c.query(
    `SELECT * FROM bot_profiles WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 FOR UPDATE`,
    [workspaceId, a.owner, botId],
  );
  if (!cur.rowCount) missing();
  const prev = cur.rows[0];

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
  const enabledMcps = data.enabledMcpIds !== undefined
    ? (Array.isArray(data.enabledMcpIds) && data.enabledMcpIds.length <= 64 && data.enabledMcpIds.every(v => typeof v === "string" && v.length <= 128)
      ? data.enabledMcpIds
      : bad())
    : prev.enabled_mcps;
  const capabilities = data.capabilities !== undefined
    ? (data.capabilities && typeof data.capabilities === "object" && !Array.isArray(data.capabilities)
      ? {
          crmSync: Boolean((data.capabilities as Record<string, unknown>).crmSync),
          orderPrefill: Boolean((data.capabilities as Record<string, unknown>).orderPrefill),
        }
      : bad())
    : prev.capabilities;

  const updated = await c.query(
    `UPDATE bot_profiles
     SET name=$4,description=$5,avatar=$6,model=$7,reasoning_effort=$8,paused=$9,soul=$10,memory=$11,
         enabled_mcps=$12,capabilities=$13,agent=$14,settings_json=settings_json || $15::jsonb,updated_at=now()
     WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 RETURNING *`,
    [
      workspaceId, a.owner, botId,
      name, description, avatar, model, reasoningEffort, paused, soul, memory,
      JSON.stringify(enabledMcps), JSON.stringify(capabilities), agent, JSON.stringify(profileSettings(data)),
    ],
  );
  return mapBot(updated.rows[0]);
}

export async function deleteBotProfile(c: PoolClient, a: Actor, botIdRaw: string): Promise<{ ok: true }> {
  const botId = uuid(botIdRaw);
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
  const chatId = randomUUID();
  const res = await c.query(
    `INSERT INTO bot_chats(id,workspace_id,owner_member_id,bot_id,title,is_home)
     VALUES($1,$2,$3,$4,$5,false) RETURNING *`,
    [chatId, workspaceId, a.owner, botId, title],
  );
  return mapChat(res.rows[0]);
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
  const meta: Pick<BotChatMessage, "attachments" | "automationResult"> = {};
  if (data.attachments !== undefined) meta.attachments = attachmentMeta(data.attachments);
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
  const nextThreadId = codexThreadId !== undefined ? codexThreadId : cur.rows[0].codex_thread_id;
  const chatRes = await c.query(
    `UPDATE bot_chats SET codex_thread_id=$4,last_message_preview=$5,last_message_at=now(),updated_at=now()
     WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 RETURNING *`,
    [workspaceId, a.owner, chatId, nextThreadId, preview],
  );
  return { message: mapMessage(msgRes.rows[0]), chat: mapChat(chatRes.rows[0]) };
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
  current: Awaited<ReturnType<typeof policy>> | undefined, previous?: { schedule_kind: string; local_time: string; enabled: boolean }) {
  const scheduleKind = data.scheduleKind ?? (current ? previous?.schedule_kind ?? "daily" : "manual");
  if (scheduleKind !== "daily" && scheduleKind !== "manual") bad();
  if (!current && scheduleKind === "daily")
    throw new ApiError(400, "自定义指令暂不支持每日定时，请使用手动触发");
  const time = data.localTime === undefined ? data.dailyTime : data.localTime;
  const localTime = time === undefined ? current?.localTime ?? previous?.local_time ?? "12:00" : cleanLocalTime(time);
  const rawEnabled = data.enabled === undefined ? (previous?.enabled ?? current?.enabled ?? false) : flag(data.enabled);
  const enabled = current && scheduleKind !== "daily" ? false : rawEnabled;
  let nextDueAt = current?.nextDueAt?.toISOString() ?? null;
  if (current && (enabled !== current.enabled || localTime !== current.localTime || enabled !== !!nextDueAt)) {
    const saved = await savePolicy(c, a, { enabled, localTime, desktopConfirmed: data.desktopConfirmed === true });
    nextDueAt = saved.nextDueAt;
  }
  return { scheduleKind, localTime, enabled, nextDueAt };
}

export async function createBotAutomation(c: PoolClient, a: Actor, botIdRaw: string, body: unknown): Promise<BotAutomation> {
  const botId = uuid(botIdRaw);
  const exists = await c.query(
    `SELECT 1 FROM bot_profiles WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3`,
    [workspaceId, a.owner, botId],
  );
  if (!exists.rowCount) missing();
  if (!body || typeof body !== "object" || Array.isArray(body)) bad();
  const data = body as Record<string, unknown>;
  const name = cleanText(data.name, 80, true);
  const prompt = data.prompt !== undefined ? cleanLongText(data.prompt, 4000) : "";
  const kind = (data.kind ?? data.actionKind) === "crm_daily" ? "crm_daily" : "custom_prompt";
  const current = kind === "crm_daily" ? await policy(c, a) : undefined;
  const { scheduleKind, localTime, enabled, nextDueAt } = await automationSchedule(c, a, data, current);

  const autoId = randomUUID();
  const res = await c.query(
    `INSERT INTO bot_automations(id,workspace_id,owner_member_id,bot_id,name,prompt,kind,schedule_kind,local_time,enabled)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [autoId, workspaceId, a.owner, botId, name, prompt, kind, scheduleKind, localTime, enabled],
  );
  return mapAutomation(res.rows[0], nextDueAt);
}

export async function updateBotAutomation(c: PoolClient, a: Actor, autoIdRaw: string, body: unknown): Promise<BotAutomation> {
  const autoId = uuid(autoIdRaw);
  if (!body || typeof body !== "object" || Array.isArray(body)) bad();
  const data = body as Record<string, unknown>;
  const current = await policy(c, a);
  const cur = await c.query(
    `SELECT * FROM bot_automations WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 FOR UPDATE`,
    [workspaceId, a.owner, autoId],
  );
  if (!cur.rowCount) missing();
  const prev = cur.rows[0];
  const name = data.name !== undefined ? cleanText(data.name, 80, true) : prev.name;
  const prompt = data.prompt !== undefined ? cleanLongText(data.prompt, 4000) : prev.prompt;
  const { scheduleKind, localTime, enabled, nextDueAt } = await automationSchedule(
    c, a, data, prev.kind === "crm_daily" ? current : undefined, prev);
  const lastStatus = prev.kind === "custom_prompt" && data.lastStatus !== undefined
    ? cleanText(data.lastStatus, 120) : prev.last_status;
  const touchLastRun = prev.kind === "custom_prompt" && data.markRun === true;

  const updated = await c.query(
    `UPDATE bot_automations
     SET name=$4,prompt=$5,schedule_kind=$6,local_time=$7,enabled=$8,
         last_status=CASE WHEN kind='custom_prompt' THEN $9 ELSE last_status END,
         last_run_at=CASE WHEN $10 THEN now() ELSE last_run_at END,updated_at=now()
     WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 RETURNING *`,
    [workspaceId, a.owner, autoId, name, prompt, scheduleKind, localTime, enabled, lastStatus, touchLastRun],
  );
  return mapAutomation(updated.rows[0], nextDueAt);
}

export async function deleteBotAutomation(c: PoolClient, a: Actor, autoIdRaw: string): Promise<{ ok: true }> {
  const autoId = uuid(autoIdRaw);
  const res = await c.query<{ kind: string }>(
    `DELETE FROM bot_automations WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 RETURNING kind`,
    [workspaceId, a.owner, autoId],
  );
  if (!res.rowCount) missing();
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

export async function crmAutomation(c: PoolClient, a: Actor, id?: string) {
  await ensureSeeded(c, a);
  const result = await c.query<{ id: string }>(`SELECT b.id FROM bot_automations b
    WHERE b.workspace_id=$1 AND b.owner_member_id=$2 AND b.kind='crm_daily' AND ($3::uuid IS NULL OR b.id=$3)
    ORDER BY b.enabled DESC,(b.schedule_kind='daily') DESC,b.created_at,b.id LIMIT 1`, [workspaceId, a.owner, id]);
  if (id && !result.rowCount) missing();
  return result.rows[0];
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
    const scanned = stats ? `本次检查了授权账号下的 ${stats.totalThreads} 条单聊，` : "已检查授权聊天账号，";
    const running = r.state === "leased" || r.state === "retry_wait";
    const skipped = r.state === "skipped_no_change";
    const finished = r.state === "completed";
    let result: string;
    if (r.state === "leased") result = "正在整理授权聊天账号的客户对话…";
    else if (r.state === "retry_wait") result = "整理暂时中断，等待设备自动重试…";
    else if (skipped) result = stats?.totalThreads === 0
      ? "授权账号下有消息的单聊为 0 条，请检查账号授权和聊天同步进度。"
      : scanned + (r.skipped_count ? "没有可提炼的新消息，请检查消息内容或附件授权。" : "暂无新增待整理内容。");
    else if (finished) result = (stats
      ? `本次共扫描 ${stats.totalThreads} 条单聊（自动新建 ${stats.createdCustomers} 位客户档案、匹配关联 ${stats.matchedCustomers} 位已有客户），`
      : "") + `完成 ${r.completed_count} 条对话提炼，请查看右侧「事项」核对标签与商机建议。`;
    else if (r.state === "needs_review") result = scanned + `完成 ${r.completed_count} 条提炼，部分任务未能完成，请核对额度与运行记录。`;
    else if (r.state === "cancelled") result = "本次整理已取消。";
    else result = "本次整理未能完成，请检查设备和账号授权后重试。";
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

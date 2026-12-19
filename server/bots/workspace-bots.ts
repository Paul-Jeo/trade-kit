import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type {
  BotAutomation,
  BotAvatarKey,
  BotChatMessage,
  BotChatThread,
  BotProfile,
  BotWorkspaceResponse,
} from "../../src/bot-types.ts";
import { workspaceId } from "../store.ts";
import { bad, missing, uuid, type Actor } from "./validation.ts";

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

function mapBot(row: any): BotProfile {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    avatar: AVATARS.has(row.avatar) ? row.avatar : "robot",
    presetKind: row.preset_kind === "crm" ? "crm" : "custom",
    agent: "codex",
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
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function mapAutomation(row: any): BotAutomation {
  return {
    id: row.id,
    botId: row.bot_id,
    name: row.name,
    prompt: row.prompt ?? "",
    kind: row.kind === "crm_daily" ? "crm_daily" : "custom_prompt",
    scheduleKind: row.schedule_kind === "manual" ? "manual" : "daily",
    localTime: row.local_time || "12:00",
    enabled: Boolean(row.enabled),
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
  const [botsRes, chatsRes, autosRes] = await Promise.all([
    c.query(
      `SELECT * FROM bot_profiles WHERE workspace_id=$1 AND owner_member_id=$2 ORDER BY created_at ASC, id ASC`,
      [workspaceId, a.owner],
    ),
    c.query(
      `SELECT * FROM bot_chats WHERE workspace_id=$1 AND owner_member_id=$2 ORDER BY is_home DESC, created_at ASC, id ASC`,
      [workspaceId, a.owner],
    ),
    c.query(
      `SELECT * FROM bot_automations WHERE workspace_id=$1 AND owner_member_id=$2 ORDER BY created_at ASC, id ASC`,
      [workspaceId, a.owner],
    ),
  ]);
  return {
    bots: botsRes.rows.map(mapBot),
    chats: chatsRes.rows.map(mapChat),
    automations: autosRes.rows.map(mapAutomation),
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
  return { bot: mapBot(botRes.rows[0]), homeChat: mapChat(chatRes.rows[0]) };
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
         enabled_mcps=$12,capabilities=$13,updated_at=now()
     WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 RETURNING *`,
    [
      workspaceId, a.owner, botId,
      name, description, avatar, model, reasoningEffort, paused, soul, memory,
      JSON.stringify(enabledMcps), JSON.stringify(capabilities),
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
     ORDER BY created_at ASC, id ASC LIMIT 200`,
    [workspaceId, a.owner, chatId],
  );
  return { messages: res.rows.map(mapMessage) };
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
  const role = data.role === "user" || data.role === "assistant" || data.role === "system" ? data.role : bad();
  const content = cleanLongText(data.content, 60000);
  if (!content.trim()) bad();
  const status = data.status === "error" || data.status === "cancelled" ? data.status : "done";
  const codexThreadId = data.codexThreadId !== undefined
    ? (data.codexThreadId === null ? null : cleanText(data.codexThreadId, 128))
    : undefined;

  const cur = await c.query<{ bot_id: string; codex_thread_id: string | null }>(
    `SELECT bot_id,codex_thread_id FROM bot_chats WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 FOR UPDATE`,
    [workspaceId, a.owner, chatId],
  );
  if (!cur.rowCount) missing();
  const botId = cur.rows[0].bot_id;
  const msgId = randomUUID();
  const msgRes = await c.query(
    `INSERT INTO bot_chat_messages(id,workspace_id,owner_member_id,bot_id,chat_id,role,content,status)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [msgId, workspaceId, a.owner, botId, chatId, role, content, status],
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
  const kind = data.kind === "crm_daily" ? "crm_daily" : "custom_prompt";
  const scheduleKind = data.scheduleKind === "manual" ? "manual" : "daily";
  const localTime = data.localTime !== undefined ? cleanLocalTime(data.localTime) : "12:00";
  const enabled = data.enabled === true;

  const autoId = randomUUID();
  const res = await c.query(
    `INSERT INTO bot_automations(id,workspace_id,owner_member_id,bot_id,name,prompt,kind,schedule_kind,local_time,enabled)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [autoId, workspaceId, a.owner, botId, name, prompt, kind, scheduleKind, localTime, enabled],
  );
  return mapAutomation(res.rows[0]);
}

export async function updateBotAutomation(c: PoolClient, a: Actor, autoIdRaw: string, body: unknown): Promise<BotAutomation> {
  const autoId = uuid(autoIdRaw);
  if (!body || typeof body !== "object" || Array.isArray(body)) bad();
  const data = body as Record<string, unknown>;
  const cur = await c.query(
    `SELECT * FROM bot_automations WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 FOR UPDATE`,
    [workspaceId, a.owner, autoId],
  );
  if (!cur.rowCount) missing();
  const prev = cur.rows[0];
  const name = data.name !== undefined ? cleanText(data.name, 80, true) : prev.name;
  const prompt = data.prompt !== undefined ? cleanLongText(data.prompt, 4000) : prev.prompt;
  const scheduleKind = data.scheduleKind !== undefined
    ? (data.scheduleKind === "manual" ? "manual" : "daily")
    : prev.schedule_kind;
  const localTime = data.localTime !== undefined ? cleanLocalTime(data.localTime) : prev.local_time;
  const enabled = data.enabled !== undefined
    ? (typeof data.enabled === "boolean" ? data.enabled : bad())
    : prev.enabled;
  const lastStatus = data.lastStatus !== undefined ? cleanText(data.lastStatus, 120) : prev.last_status;
  const touchLastRun = data.markRun === true;

  const updated = await c.query(
    `UPDATE bot_automations
     SET name=$4,prompt=$5,schedule_kind=$6,local_time=$7,enabled=$8,last_status=$9,
         last_run_at=CASE WHEN $10 THEN now() ELSE last_run_at END,updated_at=now()
     WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3 RETURNING *`,
    [workspaceId, a.owner, autoId, name, prompt, scheduleKind, localTime, enabled, lastStatus, touchLastRun],
  );
  return mapAutomation(updated.rows[0]);
}

export async function deleteBotAutomation(c: PoolClient, a: Actor, autoIdRaw: string): Promise<{ ok: true }> {
  const autoId = uuid(autoIdRaw);
  const res = await c.query(
    `DELETE FROM bot_automations WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3`,
    [workspaceId, a.owner, autoId],
  );
  if (!res.rowCount) missing();
  return { ok: true };
}

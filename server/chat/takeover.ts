import type { PoolClient } from "pg";
import { isValidBotLocalTime, type BotAccountTakeoverConfig, type BotProfile, type BotTakeoverDraftMeta,
  type ChatTakeoverPolicy } from "../../src/bot-types.ts";
import { ownerKey, policy, prove } from "../bots/scheduler.ts";
import { bad, conflict, fields, forbidden, number, uuid, type Actor } from "../bots/validation.ts";
import { ownedBot } from "../bots/workspace-bots.ts";
import { refreshReminders, valid } from "./reminders.ts";

export const platformSql = `CASE WHEN a.wa_jid LIKE 'meta:%' THEN 'meta'
  WHEN a.wa_jid LIKE 'zalo:%' THEN 'zalo' ELSE 'whatsapp' END`;
export const direct = "NOT t.is_group AND t.peer_jid NOT LIKE '%@broadcast' AND t.peer_jid NOT LIKE '%@g.us'";
const defaults: ChatTakeoverPolicy = { delaySeconds: 600, cooldownHours: 24, maxPerHour: 5, maxPerDay: 20,
  weekdaysOnly: false, activeFrom: "00:00", activeTo: "00:00", timeZone: "Asia/Shanghai", fallbackGreetingOnly: true };

export async function takeoverAccounts(c: PoolClient, a: Actor, id?: string) {
  const { rows } = await c.query<BotAccountTakeoverConfig>(`SELECT a.id AS "accountId",${platformSql} AS platform,label,
    display_phone AS "displayPhone",takeover_mode AS "takeoverMode",takeover_bot_id AS "takeoverBotId",
    takeover_version::float8 AS "takeoverVersion",$4::jsonb || takeover_policy AS "takeoverPolicy",false AS "officialChannelReady"
    FROM wa_accounts a WHERE workspace_id=$1 AND member_id=$2 AND status='active' AND ($3::uuid IS NULL OR id=$3)
    ORDER BY label,id`, [...ownerKey(a), id, defaults]);
  return { accounts: rows };
}

export async function saveTakeover(c: PoolClient, a: Actor, id: string, body: unknown) {
  fields(body, ["expectedVersion","takeoverMode","takeoverBotId","takeoverPolicy"]);
  const mode = body.takeoverMode;
  if (mode !== "off" && mode !== "draft_only" && mode !== "auto_guarded") bad();
  const key = [...ownerKey(a), uuid(id)];
  const account = (await c.query(`SELECT takeover_version,takeover_mode,takeover_bot_id,takeover_policy,acl_epoch FROM wa_accounts
    WHERE workspace_id=$1 AND member_id=$2 AND id=$3 AND status='active' FOR UPDATE`, key)).rows[0];
  if (!account) forbidden();
  if (number(body.expectedVersion) !== Number(account.takeover_version)) conflict();
  const patch = body.takeoverPolicy ?? {};
  fields(patch, Object.keys(defaults));
  const old: ChatTakeoverPolicy = { ...defaults, ...account.takeover_policy };
  const cfg: ChatTakeoverPolicy = { ...old, ...patch };
  number(cfg.delaySeconds, mode === "auto_guarded" ? 600 : 60, 7200);
  number(cfg.cooldownHours, mode === "auto_guarded" ? 24 : 1, 720);
  number(cfg.maxPerHour, 1, 5);
  number(cfg.maxPerDay, cfg.maxPerHour, 20);
  if (cfg.fallbackGreetingOnly !== true || typeof cfg.weekdaysOnly !== "boolean" ||
    !isValidBotLocalTime(cfg.activeFrom) || !isValidBotLocalTime(cfg.activeTo) || typeof cfg.timeZone !== "string" ||
    cfg.timeZone.length > 80) bad();
  try { new Intl.DateTimeFormat("en", { timeZone: cfg.timeZone }); } catch { bad(); }
  const p = await policy(c, a);
  const botId = mode === "off" ? null : uuid(body.takeoverBotId ?? account.takeover_bot_id);
  if (botId) {
    if (botId !== account.takeover_bot_id || account.takeover_mode === "off" ||
      mode === "auto_guarded" && account.takeover_mode !== mode || cfg.delaySeconds < old.delaySeconds ||
      cfg.cooldownHours < old.cooldownHours || cfg.maxPerHour > old.maxPerHour || cfg.maxPerDay > old.maxPerDay ||
      old.weekdaysOnly && !cfg.weekdaysOnly || cfg.activeFrom !== old.activeFrom || cfg.activeTo !== old.activeTo ||
      cfg.timeZone !== old.timeZone) prove(p, a);
    const bot = await ownedBot(c, a, botId);
    const g = bot.coreGrants;
    if (bot.paused || !g?.enabled || !g.modules.chat || !g.allowAllAccounts && (!g.accountIds.includes(id) ||
      !p.approvedAccounts.some(v => v.accountId === id && String(v.aclEpoch) === account.acl_epoch))) forbidden();
  }
  await c.query(`UPDATE wa_accounts SET takeover_mode=$4,takeover_bot_id=$5,takeover_version=takeover_version+1,
    takeover_policy=$6,updated_at=now(),reminder_enabled_at=CASE WHEN $4='off' THEN reminder_enabled_at ELSE coalesce(reminder_enabled_at,now()) END,
    reminder_delay_seconds=CASE WHEN $4='off' THEN reminder_delay_seconds ELSE $7 END WHERE workspace_id=$1 AND member_id=$2 AND id=$3`,
    [...key, mode, botId, cfg, cfg.delaySeconds]);
  await c.query(`UPDATE bot_task_runs SET state='cancelled',lease_hash=NULL,lease_until=NULL,finished_at=now()
    WHERE workspace_id=$1 AND owner_member_id=$2 AND kind='reply_draft' AND state IN ('leased','waiting_device','retry_wait')
    AND source_id IN (SELECT id FROM chat_reply_reminders WHERE workspace_id=$1 AND wa_account_id=$3)`, key);
  return { account: (await takeoverAccounts(c, a, id)).accounts[0] };
}

export async function draftContext(c: PoolClient, a: Actor, id: string, lock = false) {
  const key = [...ownerKey(a), uuid(id)];
  const source = (await c.query(`SELECT t.id,t.customer_id FROM wa_accounts a JOIN chat_threads t
    ON t.workspace_id=a.workspace_id AND t.wa_account_id=a.id JOIN chat_reply_reminders r
    ON r.workspace_id=a.workspace_id AND r.wa_account_id=a.id AND r.thread_id=t.id
    WHERE a.workspace_id=$1 AND a.member_id=$2 AND r.id=$3 AND a.status='active' AND ${direct}
    ${lock ? "FOR SHARE OF a FOR UPDATE OF t" : ""}`, key)).rows[0];
  if (!source) forbidden();
  if (lock) {
    if (source.customer_id) {
      await c.query("SELECT 1 FROM workspace_state WHERE workspace_id=$1 FOR SHARE", [key[0]]);
      await c.query("SELECT 1 FROM crm_profiles WHERE workspace_id=$1 AND customer_id=$2 FOR SHARE", [key[0], source.customer_id]);
    }
    await refreshReminders(c, a.owner, [source.id]);
  }
  return (await c.query(`SELECT r.id AS "reminderId",r.draft_version AS "draftVersion",r.activity_epoch AS "activityEpoch",
    a.takeover_version AS "policyVersion",a.takeover_bot_id AS "botId",a.takeover_mode AS mode,a.takeover_policy AS policy,
    a.id AS "accountId",${platformSql} AS platform,t.id AS "threadId",t.source_rev AS "sourceRev",a.acl_epoch AS "aclEpoch",
    t.binding_epoch AS "bindingEpoch",t.detected_lang AS language,r.trigger_message_id AS "messageId",left(m.body_text,1024) AS text
    FROM chat_reply_reminders r JOIN wa_accounts a ON a.id=r.wa_account_id AND a.workspace_id=r.workspace_id
    JOIN chat_threads t ON t.id=r.thread_id AND t.wa_account_id=a.id AND t.workspace_id=a.workspace_id
    JOIN chat_messages m ON m.id=r.trigger_message_id AND m.thread_id=t.id AND m.wa_account_id=a.id
    LEFT JOIN crm_profiles p ON p.workspace_id=t.workspace_id AND p.customer_id=t.customer_id
    WHERE r.workspace_id=$1 AND a.member_id=$2 AND r.id=$3 AND r.status IN ('due','pending') AND r.due_at<=now()
    AND a.status='active' AND a.reminder_enabled_at IS NOT NULL AND ${direct} AND ${valid} AND m.direction='in'
    AND m.edited_at IS NULL AND r.activity_epoch=t.activity_epoch AND p.do_not_contact IS NOT TRUE AND p.archived_at IS NULL
    AND NOT EXISTS(SELECT 1 FROM crm_reply_resolutions resolution WHERE resolution.workspace_id=r.workspace_id
      AND resolution.thread_id=t.id AND resolution.resolved_inbound_message_id=m.id)
    AND (t.customer_id IS NULL OR EXISTS(SELECT 1 FROM workspace_state ws WHERE ws.workspace_id=t.workspace_id
      AND ws.data->'customers' @> jsonb_build_array(jsonb_build_object('id',t.customer_id,'disabled',false))))
    AND NOT EXISTS(SELECT 1 FROM chat_threads other JOIN wa_accounts colleague
      ON colleague.workspace_id=other.workspace_id AND colleague.id=other.wa_account_id
      WHERE other.workspace_id=t.workspace_id AND other.customer_id=t.customer_id AND colleague.member_id<>a.member_id
        AND other.last_direction='out' AND other.last_message_at>=r.first_inbound_at AND NOT other.is_group)
    AND NOT EXISTS(SELECT 1 FROM chat_messages newer WHERE newer.workspace_id=t.workspace_id AND newer.thread_id=t.id
      AND newer.deleted_at IS NULL AND (newer.sent_at,newer.created_at,newer.id)>(m.sent_at,m.created_at,m.id))
    ${lock ? "FOR UPDATE OF r" : ""}`, key)).rows[0];
}

export async function writeDraft(c: PoolClient, a: Actor, bot: BotProfile, ctx: Awaited<ReturnType<typeof draftContext>>, input: unknown) {
  fields(input, ["text","language","zhReference","confidence","riskFlags","evidence","reminderId","evidenceRefs"]);
  const { text, language, zhReference = "", confidence = "low", riskFlags = [] } = input;
  if (typeof text !== "string" || !text.trim() || text.length > 800 || typeof language !== "string" ||
    !/^[a-zA-Z][a-zA-Z_-]{1,11}$/.test(language) || typeof zhReference !== "string" || zhReference.length > 800 ||
    (confidence !== "high" && confidence !== "medium" && confidence !== "low") || !Array.isArray(riskFlags) ||
    riskFlags.length > 8 || riskFlags.some(f => typeof f !== "string" || f.length > 40) || (text + zhReference).includes("\0")) bad();
  const { accountId, threadId, messageId, platform } = ctx;
  const meta: BotTakeoverDraftMeta = { zhReference, confidence, riskFlags, generatedByBotId: bot.id,
    generatedAt: new Date().toISOString(), policyVersion: Number(ctx.policyVersion),
    evidenceRefs: [{ kind: "message", platform, accountId, threadId, messageId }] };
  if (Buffer.byteLength(JSON.stringify(meta)) > 3900) bad();
  const result = await c.query(`UPDATE chat_reply_reminders r SET draft_source='bot',draft_version=draft_version+1,
    draft_text=$4,draft_lang=$5,draft_meta=$6,status='draft_ready',updated_at=now()
    FROM wa_accounts a JOIN chat_threads t ON t.workspace_id=a.workspace_id AND t.wa_account_id=a.id
    WHERE r.workspace_id=$1 AND a.member_id=$2 AND r.id=$3 AND r.status='due' AND r.draft_version=$7
    AND a.workspace_id=r.workspace_id AND a.id=r.wa_account_id AND a.status='active' AND t.id=r.thread_id
    AND t.activity_epoch=r.activity_epoch AND t.activity_epoch=$8 AND a.acl_epoch=$9 AND t.source_rev=$10
    AND r.trigger_message_id=$11 AND a.takeover_version=$12 RETURNING r.id AS "reminderId",r.draft_version::float8 AS "draftVersion"`,
    [...ownerKey(a), ctx.reminderId, text, language, meta, ctx.draftVersion, ctx.activityEpoch, ctx.aclEpoch, ctx.sourceRev,
      ctx.messageId, ctx.policyVersion]);
  if (!result.rowCount) conflict();
  return result.rows[0];
}

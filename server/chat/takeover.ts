import type { PoolClient } from "pg";
import { isValidBotLocalTime, type BotAccountTakeoverConfig, type BotProfile, type BotTakeoverDraftMeta,
  type BotBrowserAutoSendCandidate, type ChatTakeoverPolicy } from "../../src/bot-types.ts";
import { inWindow, ownerKey, policy, prove } from "../bots/scheduler.ts";
import { bad, conflict, fields, forbidden, number, uuid, type Actor } from "../bots/validation.ts";
import { ownedBot } from "../bots/workspace-bots.ts";
import { refreshReminders, valid } from "./reminders.ts";

export const platformSql = `CASE WHEN a.wa_jid LIKE 'meta:%' THEN 'meta'
  WHEN a.wa_jid LIKE 'zalo:%' THEN 'zalo' ELSE 'whatsapp' END`;
export const direct = "NOT t.is_group AND t.peer_jid NOT LIKE '%@broadcast' AND t.peer_jid NOT LIKE '%@g.us'";
export const earlyDraft = "coalesce((a.takeover_policy->>'batchPreGenerate')::boolean,a.takeover_mode='auto_guarded')";
export const approvedChat = `b.core_grants @> '{"enabled":true,"modules":{"chat":true}}' AND
  (b.core_grants @> '{"schemaVersion":2,"allowAllAccounts":true}' OR (b.core_grants->'accountIds' ? a.id::text AND
   p.approved_accounts @> jsonb_build_array(jsonb_build_object('accountId',a.id,'aclEpoch',a.acl_epoch))))`;
const defaults: Required<ChatTakeoverPolicy> = { delaySeconds: 600, cooldownHours: 24, maxPerHour: 5, maxPerDay: 20,
  weekdaysOnly: false, activeFrom: "00:00", activeTo: "00:00", timeZone: "Asia/Shanghai", fallbackGreetingOnly: true,
  deliveryChannel: "draft_only", batchPreGenerate: false, idleThresholdSeconds: 60, jitterMinSeconds: 45, jitterMaxSeconds: 120,
  guardCommercialRisk: true, allowAutoSwitchChat: true,
  silentActivation: { enabled: false, silentDays: 7, dailyTime: "10:00", autoSendAfterMinutes: 10 } };

export async function takeoverAccounts(c: PoolClient, a: Actor, id?: string, botId?: string | null) {
  const bot = botId ? await ownedBot(c,a,botId,false) : null;
  const { rows } = await c.query<BotAccountTakeoverConfig>(`SELECT a.id AS "accountId",${platformSql} AS platform,label,
    display_phone AS "displayPhone",takeover_mode AS "takeoverMode",takeover_bot_id AS "takeoverBotId",
    takeover_version::float8 AS "takeoverVersion",$4::jsonb || (takeover_policy - 'draftAssistEnabled') AS "takeoverPolicy",false AS "officialChannelReady",
    (${platformSql}='whatsapp') AS "browserAutoReady"
    FROM wa_accounts a WHERE workspace_id=$1 AND member_id=$2 AND status='active' AND ($3::uuid IS NULL OR id=$3)
    AND ($5::uuid IS NULL OR EXISTS (SELECT FROM bot_profiles b JOIN bot_policies p ON p.workspace_id=b.workspace_id
      AND p.owner_member_id=b.owner_member_id AND p.kind='crm_daily'
      WHERE b.workspace_id=a.workspace_id AND b.owner_member_id=a.member_id AND b.id=$5 AND ${approvedChat}))
    ORDER BY label,id`, [...ownerKey(a), id, defaults, bot?.id]);
  return { accounts: rows, browserAutomation: bot ? !bot.paused && bot.capabilities.browserAutomation : undefined };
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
  const rawOld = { ...account.takeover_policy };
  delete rawOld.draftAssistEnabled;
  const old: Required<ChatTakeoverPolicy> = { ...defaults, ...rawOld };
  const silent = patch.silentActivation === undefined ? {} : patch.silentActivation;
  fields(silent, Object.keys(defaults.silentActivation));
  const cfg = { ...old, ...patch, silentActivation: { ...old.silentActivation, ...silent } };
  if (mode === "auto_guarded") {
    if (patch.deliveryChannel === undefined) cfg.deliveryChannel = "browser_native";
    if (patch.batchPreGenerate === undefined) cfg.batchPreGenerate = true;
  }
  if (!["draft_only","browser_native","official_api"].includes(cfg.deliveryChannel) ||
    [cfg.fallbackGreetingOnly,cfg.batchPreGenerate,cfg.guardCommercialRisk,cfg.allowAutoSwitchChat,
      cfg.silentActivation.enabled].some(v => typeof v !== "boolean") || !isValidBotLocalTime(cfg.silentActivation.dailyTime)) bad();
  number(cfg.idleThresholdSeconds,0,600);
  number(cfg.jitterMinSeconds,5,300);
  number(cfg.jitterMaxSeconds,cfg.jitterMinSeconds,600);
  number(cfg.silentActivation.silentDays,1,90);
  number(cfg.silentActivation.autoSendAfterMinutes,1,120);
  number(cfg.delaySeconds, 60, 7200);
  number(cfg.cooldownHours, 1, 720);
  number(cfg.maxPerHour, 1, 5);
  number(cfg.maxPerDay, cfg.maxPerHour, 20);
  if (typeof cfg.weekdaysOnly !== "boolean" ||
    !isValidBotLocalTime(cfg.activeFrom) || !isValidBotLocalTime(cfg.activeTo) || typeof cfg.timeZone !== "string" ||
    cfg.timeZone.length > 80) bad();
  try { new Intl.DateTimeFormat("en", { timeZone: cfg.timeZone }); } catch { bad(); }
  const p = await policy(c, a);
  const botId = mode === "off" ? null : uuid(body.takeoverBotId ?? account.takeover_bot_id);
  if (cfg.deliveryChannel === "browser_native" && old.deliveryChannel !== cfg.deliveryChannel ||
    cfg.delaySeconds < old.delaySeconds || cfg.cooldownHours < old.cooldownHours ||
    cfg.maxPerHour > old.maxPerHour || cfg.maxPerDay > old.maxPerDay ||
    cfg.idleThresholdSeconds < old.idleThresholdSeconds || cfg.jitterMinSeconds < old.jitterMinSeconds ||
    cfg.jitterMaxSeconds < old.jitterMaxSeconds || !old.allowAutoSwitchChat && cfg.allowAutoSwitchChat ||
    !cfg.guardCommercialRisk && old.guardCommercialRisk || !cfg.fallbackGreetingOnly && old.fallbackGreetingOnly ||
    cfg.silentActivation.enabled && (!old.silentActivation.enabled ||
      cfg.silentActivation.silentDays < old.silentActivation.silentDays ||
      cfg.silentActivation.dailyTime !== old.silentActivation.dailyTime ||
      cfg.silentActivation.autoSendAfterMinutes < old.silentActivation.autoSendAfterMinutes)) prove(p,a);
  if (botId) {
    if (botId !== account.takeover_bot_id || account.takeover_mode === "off" ||
      mode === "auto_guarded" && account.takeover_mode !== mode ||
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
  return (await c.query(`SELECT r.id AS "reminderId",r.due_at AS "dueAt",r.draft_version AS "draftVersion",r.activity_epoch AS "activityEpoch",
    ${earlyDraft} AS "preGenerate",a.takeover_version AS "policyVersion",a.takeover_bot_id AS "botId",a.takeover_mode AS mode,a.takeover_policy AS policy,
    a.id AS "accountId",${platformSql} AS platform,t.id AS "threadId",t.source_rev AS "sourceRev",a.acl_epoch AS "aclEpoch",
    t.binding_epoch AS "bindingEpoch",t.detected_lang AS language,r.trigger_message_id AS "messageId",left(m.body_text,1024) AS text
    FROM chat_reply_reminders r JOIN wa_accounts a ON a.id=r.wa_account_id AND a.workspace_id=r.workspace_id
    JOIN chat_threads t ON t.id=r.thread_id AND t.wa_account_id=a.id AND t.workspace_id=a.workspace_id
    JOIN chat_messages m ON m.id=r.trigger_message_id AND m.thread_id=t.id AND m.wa_account_id=a.id
    LEFT JOIN crm_profiles p ON p.workspace_id=t.workspace_id AND p.customer_id=t.customer_id
    WHERE r.workspace_id=$1 AND a.member_id=$2 AND r.id=$3 AND r.status IN ('due','pending') AND (r.due_at<=now() OR ${earlyDraft})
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

const commercial = /(?:(?:\$|USD|RMB|CNY|EUR|VND|€|¥)\s*\d|\b\d+(?:[.,]\d+)?\s*(?:usd|rmb|cny|eur|vnd|%|off|discount)|报价|单价|底价|折扣|银行账号|收款账号|iban|swift|beneficiary|contract|签约|赔付|索赔)/i;

export function deliveryMeta(mode: string, policy: ChatTakeoverPolicy, platform: string, text: string, flags: string[]) {
  const riskFlags = [...flags];
  if (commercial.test(text) && !riskFlags.includes("high_risk_commercial")) riskFlags.push("high_risk_commercial");
  const blocked = riskFlags.some(f => f !== "high_risk_commercial" || policy.guardCommercialRisk !== false);
  const deliveryChannel = policy.deliveryChannel ?? "draft_only";
  const automatic = mode === "auto_guarded" && deliveryChannel === "browser_native" && platform === "whatsapp";
  const autoSendStatus = automatic ? (blocked ? "blocked_risk" : "scheduled") : undefined;
  return {riskFlags, deliveryChannel, autoSendEligible: automatic && !blocked, autoSendStatus,
    autoSendReason: automatic && blocked ? "草稿存在风险，需人工核对" : ""} satisfies Partial<BotTakeoverDraftMeta>;
}

export function validateDraft(input: unknown) {
  fields(input, ["text","language","zhReference","confidence","riskFlags","evidence","reminderId","evidenceRefs"]);
  const { text, language, zhReference = "", confidence = "low", riskFlags = [] } = input;
  if (typeof text !== "string" || !text.trim() || text.length > 800 || typeof language !== "string" ||
    !/^[a-zA-Z][a-zA-Z_-]{1,11}$/.test(language) || typeof zhReference !== "string" || zhReference.length > 800 ||
    (confidence !== "high" && confidence !== "medium" && confidence !== "low") || !Array.isArray(riskFlags) ||
    riskFlags.length > 8 || riskFlags.some(f => typeof f !== "string" || f.length > 40) || (text + zhReference).includes("\0")) bad();
  return { text, language, zhReference, confidence, riskFlags } satisfies Pick<BotTakeoverDraftMeta,"zhReference"|"confidence"|"riskFlags"> & {text:string;language:string};
}

export async function writeDraft(c: PoolClient, a: Actor, bot: BotProfile, ctx: Awaited<ReturnType<typeof draftContext>>, input: unknown) {
  const { text, language, zhReference, confidence, riskFlags } = validateDraft(input);
  const { accountId, threadId, messageId, platform } = ctx;
  const meta: BotTakeoverDraftMeta = { zhReference, confidence, generatedByBotId: bot.id,
    ...deliveryMeta(ctx.mode,ctx.policy,platform,text,riskFlags), scheduledSendAt: ctx.dueAt,
    generatedAt: new Date().toISOString(), policyVersion: Number(ctx.policyVersion),
    evidenceRefs: [{ kind: "message", platform, accountId, threadId, messageId }] };
  if (Buffer.byteLength(JSON.stringify(meta)) > 3900) bad();
  const result = await c.query(`UPDATE chat_reply_reminders r SET draft_source='bot',draft_version=draft_version+1,
    draft_text=$4,draft_lang=$5,draft_meta=$6,status='draft_ready',updated_at=now(),
    audit_meta=jsonb_build_object('aclEpoch',a.acl_epoch,'bindingEpoch',t.binding_epoch)
    FROM wa_accounts a JOIN chat_threads t ON t.workspace_id=a.workspace_id AND t.wa_account_id=a.id
    WHERE r.workspace_id=$1 AND a.member_id=$2 AND r.id=$3 AND r.status IN ('pending','due') AND r.draft_version=$7
    AND a.workspace_id=r.workspace_id AND a.id=r.wa_account_id AND a.status='active' AND t.id=r.thread_id
    AND t.activity_epoch=r.activity_epoch AND t.activity_epoch=$8 AND a.acl_epoch=$9 AND t.source_rev=$10
    AND r.trigger_message_id=$11 AND a.takeover_version=$12 RETURNING r.id AS "reminderId",r.draft_version::float8 AS "draftVersion"`,
    [...ownerKey(a), ctx.reminderId, text, language, meta, ctx.draftVersion, ctx.activityEpoch, ctx.aclEpoch, ctx.sourceRev,
      ctx.messageId, ctx.policyVersion]);
  if (!result.rowCount) conflict();
  return result.rows[0];
}

type Draft = BotBrowserAutoSendCandidate & {
  mode: string; meta: Partial<BotTakeoverDraftMeta>; dispatchDevice?: string; policyVersion: number;
};

const draftSql = `WITH drafts AS (
  SELECT 'reply_reminder' AS source,r.id,r.workspace_id,r.wa_account_id,r.thread_id,r.activity_epoch,r.draft_version,
    r.due_at,r.draft_text,r.draft_lang,r.draft_meta AS meta,r.audit_meta
    FROM chat_reply_reminders r WHERE r.workspace_id=$1 AND r.status='draft_ready' AND r.draft_source='bot'
    AND r.audit_meta->>'handoverVersion' IS DISTINCT FROM r.draft_version::text
  UNION ALL
  SELECT 'silent_outbox',o.id,o.workspace_id,o.account_id,o.thread_id,o.activity_epoch,o.version,o.scheduled_send_at,
    o.draft_text,o.language,o.audit_meta || jsonb_build_object('zhReference',o.zh_reference,'riskFlags',o.risk_flags,
      'generatedByBotId',o.bot_id),o.audit_meta
    FROM bot_silent_outbox o WHERE o.workspace_id=$1 AND o.owner_member_id=$2 AND o.status='draft_ready'
) SELECT d.source AS "sourceKind",d.id,a.takeover_bot_id AS "botId",a.id AS "accountId",${platformSql} AS platform,
  a.wa_jid AS "waJid",t.id AS "threadId",t.peer_jid AS "peerJid",t.peer_name AS "peerName",t.customer_id AS "customerId",
  d.draft_text AS "draftText",coalesce(d.meta->>'zhReference','') AS "zhReference",d.draft_lang AS language,
  d.draft_version::float8 AS "draftVersion",d.activity_epoch::float8 AS "activityEpoch",d.due_at AS "dueAt",
  coalesce(d.meta->'riskFlags','[]') AS "riskFlags",$3::jsonb || a.takeover_policy AS "takeoverPolicy",
  a.takeover_mode AS mode,d.meta,d.audit_meta->>'dispatchDevice' AS "dispatchDevice",a.takeover_version::float8 AS "policyVersion"
  FROM drafts d JOIN wa_accounts a ON a.workspace_id=d.workspace_id AND a.id=d.wa_account_id
  JOIN chat_threads t ON t.workspace_id=d.workspace_id AND t.id=d.thread_id AND t.wa_account_id=a.id
  JOIN bot_profiles b ON b.workspace_id=a.workspace_id AND b.owner_member_id=a.member_id AND b.id=a.takeover_bot_id
  JOIN bot_policies p ON p.workspace_id=a.workspace_id AND p.owner_member_id=a.member_id AND p.kind='crm_daily'
  LEFT JOIN crm_profiles crm ON crm.workspace_id=t.workspace_id AND crm.customer_id=t.customer_id
  WHERE a.member_id=$2 AND a.status='active' AND d.activity_epoch=t.activity_epoch AND ${direct} AND ${approvedChat}
    AND (d.audit_meta->>'aclEpoch' IS NULL OR d.audit_meta->>'aclEpoch'=a.acl_epoch::text)
    AND (d.audit_meta->>'bindingEpoch' IS NULL OR d.audit_meta->>'bindingEpoch'=t.binding_epoch::text)
    AND d.meta->>'generatedByBotId'=b.id::text AND crm.do_not_contact IS NOT TRUE AND crm.archived_at IS NULL
    AND (t.customer_id IS NULL OR EXISTS (SELECT FROM workspace_state ws WHERE ws.workspace_id=t.workspace_id
      AND ws.data->'customers' @> jsonb_build_array(jsonb_build_object('id',t.customer_id,'disabled',false))))
    AND (d.source='reply_reminder' OR a.takeover_policy#>>'{silentActivation,enabled}'='true')`;

const browserEnabled = ` AND NOT b.paused AND b.capabilities->>'browserAutomation' IS DISTINCT FROM 'false'
  AND coalesce(b.settings_json->>'permissionMode','full-access')='full-access' AND ${platformSql}='whatsapp'`;

function eligible(d: Draft) {
  return d.meta.autoSendEligible && d.meta.autoSendStatus === "scheduled" && d.meta.policyVersion === d.policyVersion &&
    inWindow(new Date(),d.takeoverPolicy) && deliveryMeta(d.mode,d.takeoverPolicy,d.platform,d.draftText,d.riskFlags).autoSendEligible;
}

export async function dueSends(c: PoolClient, a: Actor) {
  prove(await policy(c,a),a);
  await refreshReminders(c,a.owner,null);
  const { rows } = await c.query<Draft>(draftSql + browserEnabled + `
    AND a.takeover_mode='auto_guarded' AND a.takeover_policy->>'deliveryChannel'='browser_native'
    AND d.due_at<=now() AND d.meta->>'autoSendStatus'='scheduled'
    ORDER BY d.due_at,d.id`, [...ownerKey(a),defaults]);
  return rows.filter(eligible).slice(0,20).map(({mode:_mode,meta:_meta,dispatchDevice:_device,policyVersion:_version,...item}) => item);
}

async function lockedDraft(c: PoolClient, a: Actor, id: string, source: unknown, version: unknown, sending = false) {
  if (source !== "silent_outbox" && source !== "reply_reminder") bad();
  const key = [...ownerKey(a),uuid(id)];
  const table = source === "reply_reminder" ? "chat_reply_reminders" : "bot_silent_outbox";
  const thread = (await c.query(`SELECT t.id FROM ${table} d JOIN chat_threads t
    ON t.workspace_id=d.workspace_id AND t.id=d.thread_id JOIN wa_accounts a
    ON a.workspace_id=t.workspace_id AND a.id=t.wa_account_id
    WHERE d.workspace_id=$1 AND a.member_id=$2 AND d.id=$3 AND d.status='draft_ready'
    FOR UPDATE OF t,d`,key)).rows[0];
  if (!thread) conflict();
  await refreshReminders(c,a.owner,[thread.id]);
  const draft = (await c.query<Draft>(draftSql + (sending ? browserEnabled : "") + " AND d.id=$4 AND d.source=$5",
    [...ownerKey(a),defaults,id,source])).rows[0];
  if (!draft || draft.draftVersion !== number(version)) conflict();
  return draft;
}

export async function editDraft(c: PoolClient, a: Actor, id: string, body: unknown) {
  fields(body,["sourceKind","expectedVersion","draftText","zhReference"]);
  const d = await lockedDraft(c,a,id,body.sourceKind,body.expectedVersion);
  if (d.dispatchDevice || ["unknown","dispatched_unconfirmed"].includes(d.meta.autoSendStatus ?? "")) conflict();
  const {text,zhReference} = validateDraft({text:body.draftText,zhReference:body.zhReference ?? "",language:d.language});
  const meta = deliveryMeta(d.mode,d.takeoverPolicy,d.platform,text,d.riskFlags.filter(f => f !== "high_risk_commercial"));
  const patch = {...meta,zhReference,policyVersion:d.policyVersion};
  if (d.sourceKind === "reply_reminder" && Buffer.byteLength(JSON.stringify({...d.meta,...patch}))>3900) bad();
  if (d.sourceKind === "reply_reminder") {
    await c.query(`UPDATE chat_reply_reminders SET draft_text=$2,draft_meta=draft_meta || $3::jsonb,
      draft_version=draft_version+1,updated_at=now() WHERE id=$1`,[id,text,patch]);
  } else {
    await c.query(`UPDATE bot_silent_outbox SET draft_text=$2,zh_reference=$3,risk_flags=$4::jsonb->'riskFlags',
      audit_meta=audit_meta || $4::jsonb,version=version+1,updated_at=now() WHERE id=$1`,[id,text,zhReference,patch]);
  }
  return {ok:true,id,version:d.draftVersion+1,draftText:text,zhReference};
}

async function writeDelivery(c: PoolClient, d: Draft, status: string, meta: object, audit: object) {
  if (d.sourceKind === "silent_outbox") {
    await c.query(`UPDATE bot_silent_outbox SET status=$2,audit_meta=audit_meta || $3::jsonb,updated_at=now()
      WHERE id=$1`,[d.id,status,{...meta,...audit}]);
  } else {
    await c.query(`UPDATE chat_reply_reminders SET status=$2,draft_meta=draft_meta || $3::jsonb,
      audit_meta=audit_meta || $4::jsonb,updated_at=now() WHERE id=$1`,[d.id,status,meta,audit]);
  }
}

// Persist uncertainty before Return so a crash or another bound device cannot replay the draft.
export async function reserveSend(c: PoolClient, a: Actor, id: string, body: unknown) {
  fields(body,["sourceKind","expectedDraftVersion","expectedActivityEpoch","manual","verifyOnly"]);
  prove(await policy(c,a),a);
  const d = await lockedDraft(c,a,id,body.sourceKind,body.expectedDraftVersion,true);
  if (d.activityEpoch !== number(body.expectedActivityEpoch,0)) conflict();
  if (body.verifyOnly === true) {
    if (d.dispatchDevice !== a.device || d.meta.autoSendStatus !== "unknown") conflict();
    if (body.manual !== true && (d.meta.policyVersion !== d.policyVersion || !inWindow(new Date(),d.takeoverPolicy) ||
      !deliveryMeta(d.mode,d.takeoverPolicy,d.platform,d.draftText,d.riskFlags).autoSendEligible)) conflict();
    return {ok:true};
  }
  if (d.dispatchDevice || ["unknown","dispatched_unconfirmed"].includes(d.meta.autoSendStatus ?? "")) conflict();
  if (body.manual !== true && (!eligible(d) || +new Date(d.dueAt)>Date.now())) conflict();
  const cfg = d.takeoverPolicy;
  const usage = await c.query(`WITH sent AS (
      SELECT thread_id,updated_at FROM chat_reply_reminders WHERE workspace_id=$1 AND wa_account_id=$2
        AND (status='auto_sent' OR draft_meta->>'autoSendStatus' IN ('unknown','dispatched_unconfirmed'))
      UNION ALL SELECT thread_id,updated_at FROM bot_silent_outbox WHERE workspace_id=$1 AND account_id=$2
        AND (status='auto_sent' OR audit_meta->>'autoSendStatus' IN ('unknown','dispatched_unconfirmed'))
    ) SELECT 1 FROM sent HAVING count(*) FILTER(WHERE updated_at>now()-interval '1 hour') >= $3
      OR count(*) FILTER(WHERE updated_at>now()-interval '24 hours') >= $4
      OR bool_or(thread_id=$5 AND updated_at>now()-make_interval(hours=>$6))`,
    [ownerKey(a)[0],d.accountId,cfg.maxPerHour,cfg.maxPerDay,d.threadId,cfg.cooldownHours]);
  if (usage.rowCount) conflict();
  await writeDelivery(c,d,"draft_ready",{autoSendStatus:"unknown",autoSendEligible:false,
    autoSendReason:"等待桌面发送回执，请勿重复发送"},{dispatchDevice:a.device,dispatchAt:new Date().toISOString()});
  return {candidate:d};
}

export async function reportSend(c: PoolClient, a: Actor, id: string, body: unknown) {
  fields(body,["sourceKind","expectedDraftVersion","expectedActivityEpoch","outcome","code","reason","sentAt"]);
  prove(await policy(c,a),a);
  const {outcome,reason="",code=""} = body;
  if (typeof outcome !== "string" || !["sent","dispatched_unconfirmed","unknown","blocked_risk","failed"].includes(outcome)
    || typeof reason !== "string" || typeof code !== "string" || (reason+code).includes("\0")) bad();
  const d = await lockedDraft(c,a,id,body.sourceKind,body.expectedDraftVersion);
  if (d.activityEpoch !== number(body.expectedActivityEpoch,0) || (d.dispatchDevice ? d.dispatchDevice !== a.device :
    ["unknown","dispatched_unconfirmed"].includes(d.meta.autoSendStatus ?? ""))) conflict();
  const sent = outcome === "sent";
  const retry = outcome === "failed";
  const meta = retry ? deliveryMeta(d.mode,d.takeoverPolicy,d.platform,d.draftText,d.riskFlags)
    : {autoSendStatus:outcome,autoSendEligible:false};
  if (body.sentAt !== undefined && (typeof body.sentAt !== "string" || !Number.isFinite(Date.parse(body.sentAt)))) bad();
  const sentAt = sent ? new Date(body.sentAt ?? Date.now()).toISOString() : undefined;
  const status = sent ? "auto_sent" : !retry && d.sourceKind === "silent_outbox" ? "needs_review" : "draft_ready";
  await writeDelivery(c,d,status,{...meta,autoSendReason:reason.slice(0,160),sentAt},
    {dispatchDevice:null,deviceId:a.device,outcome,code:code.slice(0,64),sentAt,version:d.draftVersion,epoch:d.activityEpoch});
  if (sent) await c.query("UPDATE chat_threads SET needs_reply=false WHERE id=$1 AND activity_epoch=$2",[d.threadId,d.activityEpoch]);
  return {ok:true,id,status};
}

import { randomBytes, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { BotAutomation, BotProfile, BotTaskKind, ChatTakeoverPolicy } from "../../src/bot-types.ts";
import { BOT_TIME_ZONE, BOT_LEASE_SECONDS, BOT_MAX_ALLOWED_DEVICES, BOT_MAX_BATCH_HOLD_MS, type BotAllowedDevice,
  type BotPolicy, type BotPolicyPatch, type BotRunSummary, type BotReleaseReason } from "../../src/bot-types.ts";
import { standaloneMode } from "../auth.ts";
import { ApiError } from "../api-error.ts";
import { hash, store, workspaceId } from "../store.ts";
import { conflict, deviceRequired, forbidden, guard, matches, missing, type Actor } from "./validation.ts";

type Device = BotAllowedDevice & { tokenHash: string };
type Policy = Omit<BotPolicy, "allowedDevices" | "nextDueAt"> & { allowedDevices: Device[]; nextDueAt: Date | null };
export const ownerKey = (a: Actor) => [workspaceId, a.owner];
export const runFields = `id,kind,trigger,slot_key AS "slotKey",policy_version AS "policyVersion",scheduled_at AS "scheduledAt",
  cutoff_at AS "cutoffAt",state,next_attempt_at AS "nextAttemptAt",lease_generation AS "leaseGeneration",
  holder_device AS "holderDevice",lease_until AS "leaseUntil",attempts,step_seq AS "stepSeq",completed_count AS "completedCount",
  skipped_count AS "skippedCount",failed_count AS "failedCount",remaining_count AS "remainingCount",terminal_reason AS "terminalReason",
  last_heartbeat_at AS "lastHeartbeatAt",created_at AS "createdAt",updated_at AS "updatedAt",completed_at AS "completedAt",
  target_thread_id AS "targetThreadId"`;
export const owned = "workspace_id=$1 AND owner_member_id=$2";
const policyFields = `kind,enabled,local_time AS "localTime",time_zone AS "timeZone",next_due_at AS "nextDueAt",version,
  approved_accounts AS "approvedAccounts",attachment_mode AS "attachmentMode",allowed_devices AS "allowedDevices",
  daily_cap AS "dailyCap",updated_at AS "updatedAt"`;
const interval = `interval '${BOT_LEASE_SECONDS} seconds'`;
const deadline = `cutoff_at + interval '${BOT_MAX_BATCH_HOLD_MS} milliseconds'`;
const secret = () => randomBytes(32).toString("hex");

export function transaction<T>(a: Actor, work: (c: PoolClient) => Promise<T>, read = false) {
  return store.transaction(async c => {
    if (!read) guard();
    if (!(await c.query("SELECT 1 FROM members WHERE workspace_id=$1 AND id=$2 AND NOT disabled AND role=$3 FOR SHARE",
      [...ownerKey(a), a.user.role])).rowCount) forbidden();
    const session = await c.query(`SELECT 1 FROM sessions WHERE member_id=$1 AND token_hash=$2
      AND expires_at>clock_timestamp() FOR SHARE`, [a.owner, a.session]);
    if (!session.rowCount) throw new ApiError(401, "请重新登录");
    return work(c);
  }, { lockMs: 2500, statementMs: 8000 });
}

export async function policy(c: PoolClient, a: Actor, lock = true) {
  if (lock) await c.query(`INSERT INTO bot_policies(workspace_id,owner_member_id,kind)
    VALUES($1,$2,'crm_daily') ON CONFLICT DO NOTHING`, ownerKey(a));
  const p = (await c.query<Policy>(`SELECT ${policyFields} FROM bot_policies WHERE ${owned} AND kind='crm_daily'
    ${lock ? "FOR UPDATE" : ""}`, ownerKey(a))).rows[0];
  if (!p) forbidden();
  return p;
}
export function publicPolicy(p: Policy): BotPolicy {
  return { ...p, nextDueAt: p.nextDueAt?.toISOString() ?? null,
    allowedDevices: p.allowedDevices.map(({ tokenHash: _, ...d }) => d) };
}
export function prove(p: Policy, a: Actor) {
  const device = p.allowedDevices.find(d => d.deviceId === a.device);
  if (!device || Date.parse(device.expiresAt) <= Date.now() || !matches(device.tokenHash, a.proof)) deviceRequired();
  return device;
}
export async function register(c: PoolClient, a: Actor, fingerprintShort: string, label: string) {
  const p = await policy(c, a);
  const current = p.allowedDevices.filter(d => Date.parse(d.expiresAt) > Date.now());
  if (current.length >= BOT_MAX_ALLOWED_DEVICES) throw new ApiError(409, "请先解除一台设备");
  const deviceToken = secret();
  const device = { deviceId: randomUUID(), fingerprintShort, label, boundAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 90 * 86400000).toISOString(), lastSeenAt: null };
  current.push({ ...device, tokenHash: hash(deviceToken) });
  await c.query(`UPDATE bot_policies SET allowed_devices=$3,updated_at=now() WHERE ${owned} AND kind='crm_daily'`,
    [...ownerKey(a), JSON.stringify(current)]);
  return { deviceToken, device, policyVersion: p.version };
}

const calendars = new Map<string, Intl.DateTimeFormat>();
function calendar(timeZone: string) {
  const cached = calendars.get(timeZone);
  if (cached) return cached;
  try {
    const format = new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    calendars.set(timeZone, format);
    return format;
  } catch (error) {
    if (!(error instanceof RangeError) || timeZone === BOT_TIME_ZONE) throw error;
    return calendar(BOT_TIME_ZONE);
  }
}

export function scheduleTimeZone(timeZone: string) {
  return calendar(timeZone).resolvedOptions().timeZone;
}

function localStamp(now: Date, timeZone: string) {
  const parts = Object.fromEntries(calendar(timeZone).formatToParts(now).map(p => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

export function dayKey(now: Date, timeZone: string = BOT_TIME_ZONE) {
  return localStamp(now, timeZone).slice(0, 10);
}
export function shiftDay(key: string, days: number) {
  const day = new Date(key + "T00:00:00Z");
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

export function localSlot(day: string, localTime: string, timeZone: string) {
  const target = Date.parse(day + "T" + localTime + ":00Z");
  const candidate = (sample: number) => {
    const offset = Date.parse(localStamp(new Date(sample), timeZone) + "Z") - sample;
    return new Date(target - offset);
  };
  // Use the first occurrence on a fall-back day. A missing spring hour shifts forward by the gap.
  const early = candidate(target - 86400000);
  const stamp = day + "T" + localTime + ":00";
  if (localStamp(early, timeZone) === stamp) return early;
  const late = candidate(target + 86400000);
  return localStamp(late, timeZone) === stamp ? late : early;
}

export function nextDue(now: Date, localTime: string, timeZone: string = BOT_TIME_ZONE) {
  const today = dayKey(now, timeZone);
  const slot = localSlot(today, localTime, timeZone);
  return +slot > +now ? slot : localSlot(shiftDay(today, 1), localTime, timeZone);
}
async function cancelObsolete(c: PoolClient, a: Actor) {
  await c.query(`UPDATE bot_task_runs SET state='cancelled',finished_at=clock_timestamp(),lease_hash=NULL,lease_until=NULL
    WHERE ${owned} AND state IN ('leased','waiting_device','retry_wait')`, ownerKey(a));
  await c.query(`UPDATE bot_runs SET state='cancelled',terminal_reason='policy_changed',completed_at=clock_timestamp(),
    lease_hash=NULL,lease_until=NULL,session_binding=NULL,updated_at=now()
    WHERE ${owned} AND state IN ('leased','waiting_device','retry_wait')`, ownerKey(a));
  await failInactive(c, a);
}
export async function savePolicy(c: PoolClient, a: Actor, patch: Partial<BotPolicyPatch>) {
  const requested = patch.approvedAccounts;
  const accounts = requested && (await c.query(`SELECT id,acl_epoch FROM wa_accounts WHERE workspace_id=$1
    AND member_id=$2 AND id=ANY($3) AND status='active' ORDER BY id FOR SHARE`,
    [...ownerKey(a), requested.map(v => v.accountId)])).rows;
  const p = await policy(c, a);
  if (patch.expectedVersion !== undefined && p.version !== patch.expectedVersion) conflict();
  if (a.device) prove(p, a);
  let approved = p.approvedAccounts;
  if (requested && accounts) {
    const kept: typeof p.approvedAccounts = [];
    for (const item of requested) {
      const account = accounts.find(row => row.id === item.accountId);
      const previous = p.approvedAccounts.find(old => old.accountId === item.accountId);
      if (!account) {
        if (previous) continue;
        missing();
      }
      if (Number(account.acl_epoch) !== item.aclEpoch) {
        if (previous && previous.aclEpoch === item.aclEpoch && !patch.desktopConfirmed) {
          kept.push(item);
          continue;
        }
        conflict();
      }
      kept.push(item);
    }
    approved = kept;
  }
  const enableSchedule = patch.enabled && !p.enabled && !standaloneMode();
  const expands = enableSchedule || patch.attachmentMode === "authorized" && p.attachmentMode === "off" ||
    Boolean(requested && approved.some(v => !p.approvedAccounts.some(old => v.accountId === old.accountId && old.aclEpoch === v.aclEpoch))) ||
    patch.dailyCap !== undefined && patch.dailyCap > p.dailyCap;
  if (expands && (!a.device || !patch.desktopConfirmed)) forbidden();
  if (!standaloneMode() && !a.device && patch.localTime !== undefined && patch.localTime !== p.localTime) forbidden();
  const enabled = patch.enabled ?? p.enabled, localTime = patch.localTime ?? p.localTime;
  const devices = p.allowedDevices.filter(d => d.deviceId !== patch.revokeDeviceId);
  if (patch.revokeDeviceId && devices.length === p.allowedDevices.length) missing();
  const now = (await c.query("SELECT clock_timestamp() AS t")).rows[0].t;
  const due = !enabled ? null : !p.enabled || !p.nextDueAt || p.localTime !== localTime
    ? nextDue(now, localTime, p.timeZone) : p.nextDueAt;
  const result = await c.query<Policy>(`UPDATE bot_policies SET enabled=$3,local_time=$4,next_due_at=$5,approved_accounts=$6,
    attachment_mode=$7,allowed_devices=$8,daily_cap=$9,version=version+1,updated_at=now()
    WHERE ${owned} AND kind='crm_daily' AND version=$10 RETURNING ${policyFields}`, [...ownerKey(a), enabled, localTime, due,
    JSON.stringify(approved), patch.attachmentMode ?? p.attachmentMode,
    JSON.stringify(devices), patch.dailyCap ?? p.dailyCap, p.version]);
  if (!result.rowCount) conflict();
  await cancelObsolete(c, a);
  return publicPolicy(result.rows[0]);
}

async function failInactive(c: PoolClient, a: Actor) {
  await c.query(`UPDATE crm_extraction_jobs j SET status='failed',completed_at=clock_timestamp(),
    reason=CASE WHEN j.status='running' THEN 'unknown_execution' ELSE 'lease_lost' END
    FROM bot_runs r WHERE r.workspace_id=$1 AND r.owner_member_id=$2 AND j.workspace_id=r.workspace_id
    AND j.owner_member_id=r.owner_member_id AND j.run_id=r.id AND j.status IN ('reserved','prepared','running')
    AND (r.state<>'leased' OR j.run_generation<>r.lease_generation)`, ownerKey(a));
}

export async function expirePrefills(c: PoolClient, a: Actor) {
  await c.query(`UPDATE bot_runs SET prefill_payload=NULL,state='expired',updated_at=clock_timestamp()
    WHERE ${owned} AND kind='order_prefill' AND prefill_applied_quote_id IS NULL
      AND state='completed' AND prefill_expires_at<=clock_timestamp()`, ownerKey(a));
}

export async function catchUp(c: PoolClient, a: Actor, p: Policy, now: Date = new Date()) {
  await expirePrefills(c, a);
  const today = dayKey(now, p.timeZone);
  await c.query(`UPDATE bot_runs SET state='expired',terminal_reason='missed_slot',completed_at=$3,updated_at=$3,
    lease_hash=NULL,lease_until=NULL,session_binding=NULL WHERE ${owned} AND trigger='scheduled'
    AND slot_key<$4 AND state IN ('waiting_device','retry_wait','leased')`, [...ownerKey(a), now, "daily/" + today]);
  await c.query(`UPDATE bot_runs r SET state=CASE WHEN started OR attempts>=4 OR ${deadline}<=clock_timestamp()
      THEN 'needs_review' ELSE 'waiting_device' END,terminal_reason=CASE WHEN started THEN 'unknown_execution' ELSE 'lease_expired' END,
      completed_at=CASE WHEN started OR attempts>=4 OR ${deadline}<=clock_timestamp() THEN clock_timestamp() END,
      failed_count=failed_count+started::int,lease_hash=NULL,lease_until=NULL,session_binding=NULL,updated_at=clock_timestamp()
    FROM (SELECT b.id AS rid,EXISTS(SELECT 1 FROM crm_extraction_jobs j WHERE j.workspace_id=$1 AND j.owner_member_id=$2
      AND j.run_id=b.id AND j.run_generation=b.lease_generation AND (j.status='running' OR j.reason='unknown_execution')) AS started
      FROM bot_runs b WHERE ${owned} AND state='leased') x
    WHERE ${owned} AND r.id=x.rid AND r.state='leased' AND r.lease_until<=clock_timestamp()`, ownerKey(a));
  await c.query(`UPDATE bot_runs SET state='needs_review',terminal_reason='batch_timeout',completed_at=clock_timestamp(),
    updated_at=clock_timestamp() WHERE ${owned} AND state IN ('retry_wait','waiting_device') AND ${deadline}<=clock_timestamp()`, ownerKey(a));
  await failInactive(c, a);
  if (!p.enabled || !p.nextDueAt || +p.nextDueAt > +now) return;
  const due = p.nextDueAt;
  const yesterday = shiftDay(today, -1);
  const dueDay = dayKey(due, p.timeZone);
  const slots = [dueDay < yesterday ? localSlot(yesterday, p.localTime, p.timeZone) : due];
  const current = localSlot(today, p.localTime, p.timeZone);
  if (dueDay !== today && +current <= +now) slots.push(current);
  for (const slot of slots) {
    const key = dayKey(slot, p.timeZone);
    const missed = key !== today;
    await c.query(`INSERT INTO bot_runs(workspace_id,owner_member_id,id,kind,trigger,slot_key,policy_version,
      scheduled_at,state,terminal_reason,completed_at) VALUES($1,$2,$3,'crm_daily','scheduled',$4,$5,$6,$7,$8,$9)
      ON CONFLICT(workspace_id,owner_member_id,kind,slot_key) DO NOTHING`, [...ownerKey(a), randomUUID(),
      "daily/" + key, p.version, slot, missed ? "expired" : "waiting_device", missed ? "missed_slot" : "", missed ? now : null]);
  }
  p.nextDueAt = nextDue(now, p.localTime, p.timeZone);
  await c.query(`UPDATE bot_policies SET next_due_at=$3 WHERE ${owned} AND kind='crm_daily'`, [...ownerKey(a), p.nextDueAt]);
}

export async function claim(c: PoolClient, a: Actor) {
  const p = await policy(c, a);
  const device = prove(p, a);
  await catchUp(c, a, p, (await c.query("SELECT clock_timestamp() AS t")).rows[0].t);
  await c.query(`UPDATE bot_task_runs SET state='needs_review',finished_at=clock_timestamp(),lease_hash=NULL,lease_until=NULL
    WHERE ${owned} AND state='leased' AND lease_until<=clock_timestamp()`, ownerKey(a));
  if ((await c.query(`SELECT 1 FROM bot_runs WHERE ${owned} AND state='leased'
    UNION ALL SELECT 1 FROM bot_task_runs WHERE ${owned} AND state='leased'`, ownerKey(a))).rowCount) return;
  const token = secret();
  const result = await c.query(`UPDATE bot_runs SET state='leased',lease_generation=lease_generation+1,
    lease_hash=$3,holder_device=$4,session_binding=$5,attempts=attempts+1,cutoff_at=COALESCE(cutoff_at,clock_timestamp()),
    lease_until=least(clock_timestamp()+${interval},${deadline}),last_heartbeat_at=clock_timestamp(),updated_at=now(),
    next_attempt_at=NULL,terminal_reason='',last_step_receipt=NULL
    WHERE ${owned} AND id=(SELECT id FROM bot_runs WHERE ${owned} AND policy_version=$6
      AND state IN ('waiting_device','retry_wait') AND (next_attempt_at IS NULL OR next_attempt_at<=clock_timestamp())
      AND (cutoff_at IS NULL OR ${deadline}>clock_timestamp()) ORDER BY trigger,scheduled_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING id AS "runId",kind,trigger,slot_key AS "slotKey",lease_generation AS generation,lease_until AS "leaseUntil",
      policy_version AS "policyVersion",step_seq AS "stepSeq",clock_timestamp() AS "serverNow"`,
    [...ownerKey(a), hash(token), a.device, a.session, p.version]);
  if (!result.rowCount) return;
  device.lastSeenAt = new Date().toISOString();
  await c.query(`UPDATE bot_policies SET allowed_devices=$3 WHERE ${owned} AND kind='crm_daily'`, [...ownerKey(a), JSON.stringify(p.allowedDevices)]);
  return { ...result.rows[0], leaseToken: token };
}

export async function getRun(c: PoolClient, a: Actor, id: string) {
  const row = (await c.query<BotRunSummary>(`SELECT ${runFields} FROM bot_runs WHERE ${owned} AND id=$3`,
    [...ownerKey(a), id])).rows[0];
  if (!row) missing();
  return row;
}

export async function leased(c: PoolClient, a: Actor, id: string, replayDone = false) {
  guard();
  const p = await policy(c, a);
  const run = (await c.query(`SELECT *,prefill_expires_at>clock_timestamp() AS prefill_valid,lease_until>clock_timestamp() AND ${deadline}>clock_timestamp()
    AS valid,clock_timestamp() AS checked_at
    FROM bot_runs WHERE ${owned} AND id=$3 FOR UPDATE`, [...ownerKey(a), id])).rows[0];
  if (!run) missing();
  prove(p, a);
  if (run.trigger === "scheduled" && run.slot_key !== "daily/" + dayKey(run.checked_at, p.timeZone)) conflict();
  const done = replayDone && run.last_step_receipt?.done && ["completed","skipped_no_change","needs_review"].includes(run.state);
  if ((!done && run.state !== "leased") || !run.valid || run.policy_version !== p.version || run.lease_generation !== a.generation ||
      run.holder_device !== a.device || run.session_binding !== a.session || !matches(run.lease_hash, a.lease)) conflict();
  return { p, run };
}

export async function renew(c: PoolClient, a: Actor, id: string) {
  await leased(c, a, id);
  const result = await c.query(`UPDATE bot_runs SET lease_until=least(clock_timestamp()+${interval},${deadline}),
    last_heartbeat_at=clock_timestamp(),updated_at=now() WHERE ${owned} AND id=$3 AND lease_until>clock_timestamp()
    RETURNING lease_until AS "leaseUntil",lease_generation AS generation,policy_version AS "policyVersion",
      clock_timestamp() AS "serverNow"`, [...ownerKey(a), id]);
  if (!result.rowCount) conflict();
  return result.rows[0];
}

export async function release(c: PoolClient, a: Actor, id: string, reason: BotReleaseReason, errorDetail = "") {
  const { run } = await leased(c, a, id);
  const started = (await c.query(`SELECT 1 FROM crm_extraction_jobs WHERE ${owned} AND run_id=$3
    AND run_generation=$4 AND status='running'`, [...ownerKey(a), id, a.generation])).rowCount;
  const retry = ["retry_later","device_busy","sleeping"].includes(reason);
  const state = started || retry && run.attempts >= 4 || run.terminal_reason === "quota_exhausted"
    ? "needs_review" : retry ? "retry_wait" : "cancelled";
  const delay = [30, 120, 600][run.attempts - 1] ?? 600;
  await c.query(`UPDATE bot_runs SET state=$4,terminal_reason=$5,lease_hash=NULL,lease_until=NULL,session_binding=NULL,
    failed_count=failed_count+$6,completed_at=CASE WHEN $4<>'retry_wait' THEN clock_timestamp() END,
    next_attempt_at=CASE WHEN $4='retry_wait' THEN clock_timestamp()+make_interval(secs=>$7) END,updated_at=now()
    WHERE ${owned} AND id=$3`, [...ownerKey(a), id, state, errorDetail || (started ? "unknown_execution" : run.terminal_reason || reason),
      started ? 1 : 0, delay + Math.random() * 5]);
  await failInactive(c, a);
  return getRun(c, a, id);
}

export async function cancelRun(c: PoolClient, a: Actor, id: string) {
  const row = (await c.query(`SELECT id, state FROM bot_runs WHERE ${owned} AND id=$3 FOR UPDATE`, [...ownerKey(a), id])).rows[0];
  if (!row) missing();
  if (["waiting_device", "retry_wait", "leased"].includes(row.state)) {
    await c.query(`UPDATE bot_runs SET state='cancelled',terminal_reason='cancelled',lease_hash=NULL,lease_until=NULL,
      session_binding=NULL,completed_at=clock_timestamp(),updated_at=now() WHERE ${owned} AND id=$3`, [...ownerKey(a), id]);
    await c.query(`UPDATE crm_extraction_jobs SET status='failed',reason='cancelled',completed_at=clock_timestamp()
      WHERE ${owned} AND run_id=$3 AND status IN ('reserved','prepared','running')`, [...ownerKey(a), id]);
  }
  return getRun(c, a, id);
}

type Kind = Exclude<BotTaskKind, "reply_draft">;
type Automation = Pick<BotAutomation,"scheduleKind"|"intervalMinutes"|"localTime"|"prompt"|"name"|"runIfChanged">;
const active = "state IN ('waiting_device','retry_wait','leased')";

export function inWindow(now: Date, cfg: Partial<ChatTakeoverPolicy>) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en", { timeZone: cfg.timeZone ?? "Asia/Shanghai",
    weekday: "short", hourCycle: "h23", hour: "2-digit", minute: "2-digit" }).formatToParts(now).map(p => [p.type, p.value]));
  const time = parts.hour + ":" + parts.minute;
  const from = cfg.activeFrom ?? "00:00", to = cfg.activeTo ?? "00:00";
  const overnight = from > to && time < to;
  if (cfg.weekdaysOnly && (overnight ? ["Sun","Mon"] : ["Sat","Sun"]).includes(parts.weekday)) return false;
  return from === to || overnight || time >= from && (from > to || time < to);
}

export async function cancelTasks(c: PoolClient, a: Actor, botId: string, kind?: Kind, sourceId?: string) {
  await c.query(`UPDATE bot_task_runs SET state='cancelled',lease_until=NULL,lease_hash=NULL,finished_at=now()
    WHERE ${owned} AND bot_id=$3 AND ($4::text IS NULL OR kind=$4) AND ($5::uuid IS NULL OR source_id=$5)
    AND ${active}`, [...ownerKey(a), botId, kind, sourceId]);
}

export function schedule(now: Date, bot: BotProfile, kind: Kind, auto?: Automation) {
  const look = bot.lookAround;
  const zone = look?.timeZone ?? "Asia/Shanghai";
  const minutes = kind === "look_around" && look && look.every !== "daily"
    ? { "10m": 10, "15m": 15, "30m": 30, "2h": 120, "4h": 240 }[look.every] : auto?.intervalMinutes;
  const inside = kind !== "look_around" || !look || inWindow(now, look);
  if (minutes) {
    const interval = minutes * 60000, bucket = Math.floor(+now / interval);
    return { slot: "interval/" + bucket, due: new Date((bucket + 1) * interval), inside };
  }
  const time = kind === "tidy_up" ? bot.tidyUp?.at : auto?.localTime ?? look?.activeFrom;
  const day = dayKey(now, zone), at = time ?? "09:00";
  const today = localSlot(day, at, zone);
  if (kind === "tidy_up" && bot.tidyUp?.every === "weekly") {
    const monday = shiftDay(day, -((new Date(day).getUTCDay() + 6) % 7));
    const start = localSlot(monday, at, zone);
    return { slot: "weekly/" + monday, due: start > now ? start : localSlot(shiftDay(monday, 7), at, zone), inside: now >= start };
  }
  return { slot: "daily/" + day, due: nextDue(now, at, zone), inside: inside && now >= today };
}

export async function armTask(c: PoolClient, a: Actor, bot: BotProfile, kind: Kind, source: string,
  version: number, enabled: boolean, auto?: Automation) {
  const now: Date = (await c.query("SELECT clock_timestamp() AS t")).rows[0].t;
  const due = enabled ? schedule(now, bot, kind, auto).due : null;
  await c.query(`INSERT INTO bot_task_state(workspace_id,owner_member_id,bot_id,kind,source_id,config_version,armed_version,next_due_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(workspace_id,owner_member_id,bot_id,kind,source_id) DO UPDATE SET
    config_version=excluded.config_version,armed_version=excluded.armed_version,next_due_at=excluded.next_due_at,updated_at=now()`,
    [...ownerKey(a), bot.id, kind, source, version, enabled ? version : null, due]);
  await cancelTasks(c, a, bot.id, kind, source);
}

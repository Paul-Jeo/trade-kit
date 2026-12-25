import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { BotDecisionKind, BotDecisionRecord, BotProfile } from "../../src/bot-types.ts";
import { executeCrmActionsTx } from "../crm/store.ts";
import { direct } from "../chat/takeover.ts";
import { hash } from "../store.ts";
import { owned, ownerKey, policy } from "./scheduler.ts";
import { createRun } from "./store.ts";
import { bad, conflict, expired, fields, forbidden, missing, number, operationUuid, uuid, type Actor } from "./validation.ts";
import { ownedBot, patchDocument } from "./workspace-bots.ts";

export const columns = `id,bot_id AS "botId",kind,state,version::float8 AS version,reason,payload,
  source_versions AS "sourceVersions",created_at AS "createdAt",expires_at AS "expiresAt",
  decided_at AS "decidedAt",receipt_ref AS "receiptRef"`;

export type Source = { accountId: string; aclEpoch: string; threadId: string; sourceRev: string; bindingEpoch: string };
type Versions = { scopeVersion: number; policyVersion: number; deviceId: string; threads?: Source[] };
type Proposal = { opId: string; runRef: string; kind: BotDecisionKind; reason: string; payload: Record<string, unknown>;
  versions: Versions; semantic?: unknown };

export async function propose(c: PoolClient, a: Actor, botId: string, item: Proposal) {
  const { opId, runRef, kind, reason, payload, versions } = item;
  const semantic = hash({ kind, reason, data: item.semantic ?? payload, versions });
  const digest = hash({ semantic, botId });
  const maxPayloadBytes = kind === "memory_tidy" ? 39500 : 15500;
  if (Buffer.byteLength(JSON.stringify(payload)) > maxPayloadBytes || Buffer.byteLength(JSON.stringify(versions)) > 3900) bad();
  const key = [...ownerKey(a), botId, opId, runRef, semantic];
  const created = (await c.query(`INSERT INTO bot_decisions(workspace_id,owner_member_id,bot_id,op_id,run_ref,semantic_key,
    id,request_hash,kind,reason,payload,source_versions,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now()+interval '24 hours')
    ON CONFLICT DO NOTHING RETURNING id,state`, [...key, randomUUID(), digest, kind, reason, payload, versions])).rows[0];
  if (created) return { decisionId: created.id, state: created.state };
  const old = (await c.query(`SELECT id,state,request_hash FROM bot_decisions WHERE ${owned}
    AND (op_id=$4 OR (bot_id=$3 AND run_ref=$5 AND semantic_key=$6)) ORDER BY (op_id=$4) DESC LIMIT 1`, key)).rows[0];
  if (old?.request_hash !== digest) conflict();
  return { decisionId: old.id, state: old.state, deduplicated: true };
}

export const visibleDecision = `EXISTS(SELECT 1 FROM bot_profiles b JOIN bot_policies p ON p.workspace_id=b.workspace_id
  AND p.owner_member_id=b.owner_member_id AND p.kind='crm_daily' WHERE b.workspace_id=d.workspace_id
  AND b.owner_member_id=d.owner_member_id AND b.id=d.bot_id AND NOT b.paused
  AND b.scope_version::text=d.source_versions->>'scopeVersion' AND p.version::text=d.source_versions->>'policyVersion')
  AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(d.source_versions->'threads') s
    WHERE NOT EXISTS(SELECT 1 FROM wa_accounts a JOIN chat_threads t ON t.workspace_id=a.workspace_id AND t.wa_account_id=a.id
      WHERE a.workspace_id=d.workspace_id AND a.member_id=d.owner_member_id AND a.status='active' AND ${direct}
      AND a.id::text=s->>'accountId' AND a.acl_epoch::text=s->>'aclEpoch' AND t.id::text=s->>'threadId'
      AND t.binding_epoch::text=s->>'bindingEpoch'))`;

export async function decisions(c: PoolClient, a: Actor, status = "pending", botId?: string | null) {
  if (!["pending","applied","rejected","superseded","expired","cancelled","all"].includes(status)) bad();
  const targetBot = botId ? uuid(botId) : null;
  const result = await c.query<BotDecisionRecord>(`SELECT ${columns} FROM bot_decisions d WHERE ${owned}
    AND (state=$3 OR $3='all') AND (state<>'pending' OR expires_at>now()) AND ${visibleDecision}
    AND ($4::uuid IS NULL OR d.bot_id=$4)
    ORDER BY created_at DESC,id LIMIT 50`, [...ownerKey(a), status, targetBot]);
  return { decisions: result.rows };
}

export async function applyMemoryTidyTx(c: PoolClient, a: Actor, bot: BotProfile, opId: string, payload: Record<string, unknown>) {
  return patchDocument(c, a, bot.id, { opId, kind: "memory", body: payload.memory, expectedDocRevision: payload.baseRevision,
    reason: "整理记忆" });
}

export async function lockSources(c: PoolClient, a: Actor, sources: Source[]) {
  if (!sources.length) return;
  const accounts = (await c.query(`SELECT id,acl_epoch FROM wa_accounts WHERE workspace_id=$1 AND member_id=$2
    AND id=ANY($3) AND status='active' ORDER BY id FOR SHARE`, [...ownerKey(a), sources.map(s => s.accountId)])).rows;
  const threads = (await c.query(`SELECT id,wa_account_id,source_rev,binding_epoch FROM chat_threads t
    WHERE t.workspace_id=$1 AND t.wa_account_id=ANY($2) AND t.id=ANY($3) AND ${direct} ORDER BY t.id FOR UPDATE`,
    [ownerKey(a)[0], accounts.map(x => x.id), sources.map(s => s.threadId)])).rows;
  for (const s of sources) {
    if (!accounts.some(row => row.id === s.accountId && row.acl_epoch === s.aclEpoch)) forbidden();
    if (!threads.some(row => row.id === s.threadId && row.wa_account_id === s.accountId &&
      row.source_rev === s.sourceRev && row.binding_epoch === s.bindingEpoch)) conflict();
  }
}

export async function resolveDecision(c: PoolClient, a: Actor, id: string, input: unknown, planId?: string) {
  fields(input, ["action","opId","expectedVersion"]);
  const { action } = input;
  if (action !== "approve" && action !== "reject") bad();
  const op = operationUuid(input.opId);
  const expected = number(input.expectedVersion);
  const key = [...ownerKey(a), uuid(id)];
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [JSON.stringify(["decision", ...key])]);
  const row = (await c.query(`SELECT ${columns},resolution_op_id,expires_at<=clock_timestamp() AS expired
    FROM bot_decisions d WHERE ${owned} AND id=$3 AND ${visibleDecision}`, key)).rows[0];
  if (!row) missing();
  // Web-only plans use the owner session and the locked plan, never a desktop device grant.
  if (row.payload.planId !== planId || planId && row.kind !== "decision_propose") forbidden();
  const state = action === "approve" ? "applied" : "rejected";
  if (row.state !== "pending") {
    if (row.state !== state || row.resolution_op_id !== op || row.version !== expected + 1) conflict();
    const { resolution_op_id: _, expired: _expired, ...decision } = row;
    return { decision, receiptRef: row.receiptRef, deduplicated: true };
  }
  if (row.version !== expected) conflict();
  if (row.expired) expired();
  const versions: Versions = row.sourceVersions;
  let receipt = action === "approve" ? op : null;
  if (receipt) {
    if (row.kind === "crm_propose") {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [JSON.stringify([...ownerKey(a), op])]);
    }
    await lockSources(c, a, versions.threads ?? []);
    if (row.kind === "crm_propose") {
      const request = { ...row.payload.request, opId: op };
      await executeCrmActionsTx(c, a.user, request, { customerIds: Object.keys(request.expectedVersions.profiles) });
    } else if (row.kind === "orders_prefill_request") {
      const { run } = await createRun(c, a, op, uuid(row.payload.threadId), row.payload.companyId);
      receipt = run.id;
    }
  }
  const p = await policy(c, a);
  const bot = await ownedBot(c, a, row.botId);
  if (receipt) {
    if (bot.paused || bot.scopeVersion !== versions.scopeVersion || p.version !== versions.policyVersion ||
      !planId && !p.allowedDevices.some(device => device.deviceId === versions.deviceId && Date.parse(device.expiresAt) > Date.now())) conflict();
    if (row.kind === "memory_tidy") await applyMemoryTidyTx(c, a, bot, op, row.payload);
  }
  if ((await c.query(`SELECT 1 FROM bot_decisions WHERE ${owned} AND resolution_op_id=$3`, [...ownerKey(a), op])).rowCount) conflict();
  const result = await c.query<BotDecisionRecord>(`UPDATE bot_decisions SET state=$4,version=version+1,decided_at=clock_timestamp(),
    decided_by=$2,receipt_ref=$5,resolution_op_id=$6 WHERE ${owned} AND id=$3 AND state='pending' AND version=$7
    AND expires_at>clock_timestamp() RETURNING ${columns}`, [...key, state, receipt, op, expected]);
  if (!result.rowCount) conflict();
  return { decision: result.rows[0], receiptRef: receipt };
}

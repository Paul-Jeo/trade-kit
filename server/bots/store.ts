import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { BOT_LOCAL_EXTRACTOR_VERSION, BOT_MAX_BATCH_CANDIDATES, BOT_MAX_CONTEXT_ENVELOPE_UTF8_BYTES, BOT_SCHEMA_VERSION,
  formatBotOriginLabel, type BotExtractContextResponse, type BotMeResponse, type BotReviewItem,
  type BotReviewResponse, type BotReviewThreadGroup, type BotRunSummary } from "../../src/bot-types.ts";
import { ApiError } from "../api-error.ts";
import { ConcurrencyGate } from "../http/budget.ts";
import { hash, workspaceId } from "../store.ts";
import { canReserve, catalog, localSnapshot, persist, quota, type LocalSnapshot } from "../crm/extraction/store.ts";
import { parseLocalDocuments, parserVersion } from "../crm/extraction/documents.ts";
import { buildContextDigest, modelInput, normalizeResult } from "../crm/extraction/extractor.ts";
import { catchUp, expirePrefills, dayKey, getRun, leased, owned, ownerKey, policy, prove, publicPolicy, runFields, transaction } from "./scheduler.ts";
import { bad, conflict, disabled, expired, forbidden, guard, missing, type Actor } from "./validation.ts";

export const preparation = new ConcurrencyGate(1, 24, 60_000);
export const submissions = new ConcurrencyGate(2, 24, 8000);
const platform = `CASE WHEN a.wa_jid LIKE 'zalo:%' THEN 'zalo' WHEN a.wa_jid LIKE 'meta:%' THEN 'meta' ELSE 'whatsapp' END`;
type Policy = Awaited<ReturnType<typeof policy>>;
export function authorized(p: Policy, s: LocalSnapshot) {
  return p.approvedAccounts.some(v => v.accountId === s.accountId && v.aclEpoch === s.aclEpoch);
}

export async function me(a: Actor): Promise<BotMeResponse> {
  return transaction(a, async c => {
    const p = await policy(c, a);
    const now: Date = (await c.query("SELECT clock_timestamp() AS t")).rows[0].t;
    if (!disabled()) await catchUp(c, a, p, now);
    const accounts = (await c.query(`SELECT a.id,${platform} AS platform,label,display_phone AS "displayPhone",status,
      acl_epoch::float8 AS "aclEpoch" FROM wa_accounts a WHERE workspace_id=$1 AND member_id=$2 ORDER BY label,id`, ownerKey(a))).rows;
    const recentRuns = (await c.query<BotRunSummary>(`SELECT ${runFields} FROM bot_runs WHERE ${owned}
      ORDER BY (state='leased') DESC,created_at DESC LIMIT 12`, ownerKey(a))).rows;
    const missed = (await c.query(`SELECT slot_key AS "slotKey",scheduled_at AS "scheduledAt" FROM bot_runs
      WHERE ${owned} AND state='expired' AND slot_key=$3`,
      [...ownerKey(a), "daily/" + dayKey(new Date(+now - 86400000))])).rows[0];
    return { policy: publicPolicy(p), ownAccounts: accounts.map(row => {
      const approval = p.approvedAccounts.find(item => item.accountId === row.id);
      const approved = approval?.aclEpoch === row.aclEpoch && row.status === "active";
      return { ...row, approved, approvalStale: !!approval && !approved };
    }), recentRuns, activeRun: recentRuns.find(r => ["leased","waiting_device","retry_wait"].includes(r.state)) ?? null,
      pendingReviewCount: disabled() ? 0 : (await review(c, a, 0, null)).pendingCount,
      quota: await quota(c, a.owner, p.dailyCap), killSwitch: { disabled: disabled(), reason: disabled() ? "聊天整理已暂停" : "" },
      missedSlotNotice: missed ? { slotKey: missed.slotKey, scheduledAt: missed.scheduledAt,
        message: "昨天未运行，今天 " + p.localTime + " 整理" } : null, serverNow: now.toISOString(), schemaVersion: BOT_SCHEMA_VERSION };
  }, true);
}

export async function prefillCurrency(c: PoolClient, companyId: string, customerId: string) {
  const company = (await c.query<{currency: string}>(`SELECT coalesce(nullif(v->'defaults'->>'currency',''),
      nullif(v->>'currency',''),'USD') AS currency
    FROM (SELECT data FROM workspace_state WHERE workspace_id=$1 FOR SHARE) w,jsonb_array_elements(w.data->'companies') v
    WHERE v->>'id'=$2 AND v->>'disabled' IS DISTINCT FROM 'true'
      AND EXISTS(SELECT 1 FROM jsonb_array_elements(w.data->'customers') cust
        WHERE cust->>'id'=$3 AND cust->>'disabled' IS DISTINCT FROM 'true')`,
    [workspaceId, companyId, customerId])).rows[0];
  if (!company) conflict();
  return company.currency;
}

export async function createRun(c: PoolClient, a: Actor, operationId: string, threadId?: string, companyId?: string) {
  const kind = companyId ? "order_prefill" : "crm_daily";
  const source = threadId && await localSnapshot(c, a.owner, threadId);
  if (companyId && source) await prefillCurrency(c, companyId, source.customerId);
  const p = await policy(c, a);
  await expirePrefills(c, a);
  if ((source && !authorized(p, source)) || !p.approvedAccounts.length) forbidden();
  if (a.device) prove(p, a);
  const slot = "manual/" + operationId;
  const requestHash = hash({ threadId, kind, companyId });
  const old = (await c.query(`SELECT id,request_hash FROM bot_runs WHERE ${owned} AND slot_key=$3`, [...ownerKey(a), slot])).rows[0];
  if (old) {
    if (old.request_hash !== requestHash) conflict();
    return { run: await getRun(c, a, old.id), deduplicated: true };
  }
  const id = randomUUID();
  if (companyId) await c.query(`INSERT INTO bot_policies(workspace_id,owner_member_id,kind)
    VALUES($1,$2,'order_prefill') ON CONFLICT DO NOTHING`, ownerKey(a));
  await c.query(`INSERT INTO bot_runs(workspace_id,owner_member_id,id,kind,trigger,slot_key,policy_version,
    scheduled_at,state,target_thread_id,operation_id,request_hash,prefill_company_id,prefill_customer_id,prefill_reserved_quote_id)
    VALUES($1,$2,$3,$9,'manual',$4,$5,clock_timestamp(),'waiting_device',$6,$7,$8,$10,$11,$12)`,
    [...ownerKey(a), id, slot, p.version, threadId, operationId, requestHash, kind, companyId,
      companyId && source ? source.customerId : null, companyId ? randomUUID() : null]);
  return { run: await getRun(c, a, id), deduplicated: false };
}

async function business(c: PoolClient, a: Actor, threadId: string, allowUnavailable = false) {
  const s = await localSnapshot(c, a.owner, threadId);
  const customer = await c.query(`SELECT 1 FROM (SELECT data FROM workspace_state WHERE workspace_id=$1 FOR SHARE) w,
    jsonb_array_elements(w.data->'customers') item WHERE item->>'id'=$2 AND item->>'disabled' IS DISTINCT FROM 'true'`,
    [workspaceId, s.customerId]);
  if (!customer.rowCount) {
    if (allowUnavailable) return { s, tags: [] as Awaited<ReturnType<typeof catalog>>, customerActive: false };
    conflict();
  }
  const tags = await catalog(c, s.customerId, true);
  return { s, tags, customerActive: true };
}

const active = "status IN ('reserved','prepared','running')";
const jobScope = `${owned} AND run_id=$3 AND id=$4 AND actor_id=$2::uuid::text AND extractor_version='crm-local-v2'`;
async function jobState(c: PoolClient, a: Actor, id: string, jobId: string) {
  const key = [...ownerKey(a), id, jobId];
  const locator = (await c.query(`SELECT thread_id FROM crm_extraction_jobs WHERE ${jobScope}`, key)).rows[0];
  if (!locator) missing();
  const { s, tags } = await business(c, a, locator.thread_id);
  const { p, run } = await leased(c, a, id);
  const job = (await c.query(`SELECT *,expires_at>clock_timestamp() AS valid FROM crm_extraction_jobs
    WHERE ${jobScope} FOR UPDATE`, key)).rows[0];
  if (run.kind !== "crm_daily" || !job || job.run_generation !== a.generation || !authorized(p, s) ||
      job.account_id !== s.accountId || job.customer_id !== s.customerId || job.input_digest !== s.contentDigest ||
      Number(job.source_rev) !== s.sourceRev || Number(job.acl_epoch) !== s.aclEpoch || Number(job.binding_epoch) !== s.bindingEpoch) conflict();
  if (!job.valid) expired();
  return { key, job, s, tags, p, run };
}

type Manifest = { attachments: boolean; notes: string[]; cached: number[]; catalogDigest: string; payloadHash: string; evidenceVersion: string };
type State = Awaited<ReturnType<typeof jobState>>;
async function restore(c: PoolClient, { job, s, tags, p, run }: State) {
  const manifest: Manifest = job.manifest;
  if (!manifest || manifest.catalogDigest !== hash(tags)) conflict();
  const excerpts: string[] = [];
  for (const index of manifest.cached) {
    const media = s.media[index];
    if (!media || p.attachmentMode !== "authorized") conflict();
    const cache = await c.query(`SELECT excerpt FROM crm_document_parse_cache WHERE workspace_id=$1
      AND account_id=$2 AND sha256=$3 AND parser_version=$4 AND status<>'failed' FOR SHARE`,
      [workspaceId, s.accountId, media.sha256, parserVersion]);
    if (!cache.rowCount) conflict();
    excerpts[index] = cache.rows[0].excerpt;
  }
  s.uncoveredScope.push(...manifest.notes);
  const payload = modelInput(s, excerpts, tags);
  const contextDigest = buildContextDigest(s.contentDigest, payload, s.uncoveredScope, p.version, manifest.catalogDigest);
  if (manifest.payloadHash !== hash(payload) || job.context_digest !== contextDigest) conflict();
  const response = { status: "ready" as const, stepSeq: run.step_seq, jobId: job.id, threadId: s.threadId,
    customerId: s.customerId, accountId: s.accountId, expiresAt: job.expires_at.toISOString(), contextDigest,
    schemaVersion: BOT_SCHEMA_VERSION, payload, uncoveredScope: s.uncoveredScope };
  if (Buffer.byteLength(JSON.stringify(response)) > BOT_MAX_CONTEXT_ENVELOPE_UTF8_BYTES) throw new ApiError(413, "上下文过长");
  return response;
}

async function prepare(a: Actor, id: string, jobId: string, s: LocalSnapshot, attachments: boolean) {
  const { excerpts, notes, cached } = attachments ? await parseLocalDocuments(a.user, s.customerId, s.media) :
    { excerpts: [], notes: s.media.length ? ["附件解析未开启"] : [], cached: [] };
  return transaction(a, async c => {
    const state = await jobState(c, a, id, jobId);
    const { job, tags, p, key } = state;
    if (job.status !== "reserved" || job.input_digest !== s.contentDigest) conflict();
    s.uncoveredScope.push(...notes);
    const payload = modelInput(s, excerpts, tags);
    const manifest: Manifest = { attachments, notes, cached, catalogDigest: hash(tags), payloadHash: hash(payload), evidenceVersion: s.evidenceVersion };
    const digest = buildContextDigest(s.contentDigest, payload, s.uncoveredScope, p.version, manifest.catalogDigest);
    const result = await c.query(`UPDATE crm_extraction_jobs SET manifest=$5,context_digest=$6,status='prepared'
      WHERE ${jobScope} AND status='reserved' AND expires_at>clock_timestamp() RETURNING *`, [...key, manifest, digest]);
    if (!result.rowCount) expired();
    return restore(c, { ...state, job: result.rows[0] });
  });
}

async function clearDirty(c: PoolClient, s: LocalSnapshot) {
  await c.query(`UPDATE chat_threads SET dirty_since=NULL,retry_at=NULL WHERE workspace_id=$1
    AND id=$2 AND wa_account_id=$3 AND source_rev=$4`, [workspaceId, s.threadId, s.accountId, s.sourceRev]);
}
async function candidates(c: PoolClient, a: Actor, id: string) {
  const result = await c.query<{id:string}>(`SELECT t.id FROM bot_runs r JOIN bot_policies p USING(workspace_id,owner_member_id,kind)
    JOIN wa_accounts w ON w.workspace_id=r.workspace_id AND w.member_id=r.owner_member_id AND w.status='active'
    JOIN chat_threads t ON t.workspace_id=r.workspace_id AND t.wa_account_id=w.id
    WHERE r.workspace_id=$1 AND r.owner_member_id=$2 AND r.id=$3 AND NOT t.is_group AND t.customer_id IS NOT NULL
    AND t.peer_jid NOT LIKE '%@broadcast' AND p.approved_accounts @> jsonb_build_array(jsonb_build_object('accountId',w.id,'aclEpoch',w.acl_epoch))
    AND EXISTS (
      SELECT 1 FROM workspace_state ws,
      LATERAL jsonb_array_elements(ws.data->'customers') cust
      WHERE ws.workspace_id=r.workspace_id AND cust->>'id'=t.customer_id AND cust->>'disabled' IS DISTINCT FROM 'true'
    )
    AND (r.target_thread_id=t.id OR (r.target_thread_id IS NULL AND t.dirty_since IS NOT NULL AND t.dirty_since<=r.cutoff_at
      AND (t.retry_at IS NULL OR t.retry_at<=clock_timestamp())
      AND NOT EXISTS (SELECT 1 FROM crm_extraction_jobs j WHERE j.workspace_id=$1 AND j.owner_member_id=$2
        AND j.thread_id=t.id AND j.status='failed' AND j.reason='unknown_execution' AND j.source_rev=t.source_rev
        AND r.trigger='scheduled')))
    ORDER BY t.dirty_since,t.id LIMIT $4`, [...ownerKey(a), id, BOT_MAX_BATCH_CANDIDATES + 1]);
  return result.rows;
}

async function reserveStep(c: PoolClient, a: Actor, id: string, operationId: string, expectedStep: number) {
  const key = [...ownerKey(a), id];
  const before = (await c.query(`SELECT kind,step_seq,last_step_receipt,target_thread_id,completed_count,skipped_count,terminal_reason FROM bot_runs WHERE ${owned} AND id=$3`, key)).rows[0];
  if (!before || before.kind !== "crm_daily") missing();
  const requestHash = hash({ id, expectedStep, generation: a.generation });
  if (before.step_seq !== expectedStep) {
    const last = before.last_step_receipt;
    if (last?.operationId !== operationId || last.requestHash !== requestHash) conflict();
    if (!last.jobId) {
      const { run } = await leased(c, a, id, last.done === true);
      if (run.last_step_receipt?.requestHash !== requestHash) conflict();
      return { response: last.response };
    }
    const state = await jobState(c, a, id, last.jobId);
    if (state.job.status === "failed") throw new ApiError(503, "准备失败，请稍后重试");
    if (state.job.status === "reserved") return { response: { status: "preparing", operationId, retryAfterMs: 1000 } };
    if (state.job.status !== "prepared" || state.run.last_step_receipt?.requestHash !== requestHash) conflict();
    return { response: await restore(c, state) };
  }
  const available = await candidates(c, a, id);
  const thread = available[0]?.id;
  const handled = before.completed_count + before.skipped_count;
  const source = thread && before.terminal_reason !== "quota_exhausted" && handled < BOT_MAX_BATCH_CANDIDATES &&
    (!before.target_thread_id || !handled)
    ? await business(c, a, thread, !before.target_thread_id) : undefined;
  const { run, p } = await leased(c, a, id);
  if (run.step_seq !== expectedStep || run.last_step_receipt?.operationId === operationId) conflict();
  if ((await c.query(`SELECT 1 FROM crm_extraction_jobs WHERE workspace_id=$1 AND actor_id=$2::uuid::text
    AND (operation_id=$4 OR (run_id=$3 AND ${active}))`, [...key, operationId])).rowCount) conflict();
  const stepSeq = expectedStep + 1;
  if (!source) {
    if (run.target_thread_id && !expectedStep) conflict();
    const remaining = run.target_thread_id && run.completed_count ? 0 : available.length;
    const state = run.terminal_reason === "quota_exhausted" || run.terminal_reason === "busy" ? "needs_review" :
      run.completed_count ? "completed" : "skipped_no_change";
    await c.query(`UPDATE bot_runs SET state=$4,completed_at=clock_timestamp(),remaining_count=$5,
      step_seq=$6,last_step_receipt=$7,updated_at=now() WHERE ${owned} AND id=$3`,
      [...key, state, remaining, stepSeq, { operationId, requestHash, done: true }]);
    return {};
  }
  const { s, customerActive } = source;
  if (!customerActive) {
    const response = { status: "skipped" as const, reason: "scope_changed" as const, stepSeq, threadId: s.threadId };
    await c.query("UPDATE chat_threads SET retry_at=clock_timestamp()+interval '10 minutes' WHERE workspace_id=$1 AND id=$2",
      [workspaceId, s.threadId]);
    await c.query(`UPDATE bot_runs SET step_seq=$4,last_step_receipt=$5,skipped_count=skipped_count+1,
      terminal_reason=$6,remaining_count=$7,updated_at=now() WHERE ${owned} AND id=$3`,
      [...key, stepSeq, { operationId, requestHash, response }, "scope_changed", Math.max(0, available.length - 1)]);
    return { response };
  }
  if (!authorized(p, s)) conflict();
  const watermark = await c.query(`SELECT 1 FROM crm_extraction_watermarks w JOIN crm_extraction_jobs j
    ON j.workspace_id=w.workspace_id AND j.id=w.last_job_id AND j.status='completed' AND j.owner_member_id=$2
    WHERE w.workspace_id=$1 AND w.wa_account_id=$3 AND w.thread_id=$4 AND w.extractor_version=$5
    AND w.content_digest=$6 AND w.binding_generation=$7 AND j.binding_epoch=$8 AND j.acl_epoch=$9
    AND (j.manifest->>'attachments'='true' OR NOT $10)`, [...ownerKey(a), s.accountId, s.threadId,
    BOT_LOCAL_EXTRACTOR_VERSION, s.contentDigest, s.bindingGeneration, s.bindingEpoch, s.aclEpoch,
    p.attachmentMode === "authorized" && s.media.length > 0]);
  const reason = watermark.rowCount ? "up_to_date" : !s.messages.some(m => m.body.trim()) && !(p.attachmentMode === "authorized" && s.media.length)
    ? "no_valid_messages" : await canReserve(c, a.user, s, run.trigger === "scheduled" ? p.dailyCap : undefined);
  if (reason) {
    const response = { status: "skipped", reason, stepSeq, threadId: s.threadId };
    if (reason === "no_valid_messages" || reason === "up_to_date") await clearDirty(c, s);
    else if (reason === "busy") await c.query("UPDATE chat_threads SET retry_at=clock_timestamp()+interval '30 seconds' WHERE workspace_id=$1 AND id=$2", [workspaceId, s.threadId]);
    await c.query(`UPDATE bot_runs SET step_seq=$4,last_step_receipt=$5,skipped_count=skipped_count+1,
      terminal_reason=$6,remaining_count=$7,updated_at=now() WHERE ${owned} AND id=$3`,
      [...key, stepSeq, { operationId, requestHash, response }, reason, available.length - 1]);
    return { response };
  }
  const jobId = randomUUID();
  await c.query(`INSERT INTO crm_extraction_jobs(workspace_id,owner_member_id,run_id,id,actor_id,run_generation,
    account_id,thread_id,customer_id,acl_epoch,binding_epoch,source_rev,binding_generation,extractor_version,
    input_digest,operation_id,request_hash,origin,status,expires_at)
    VALUES($1,$2,$3,$4,$2::uuid::text,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'reserved',clock_timestamp()+interval '5 minutes')`,
    [...key, jobId, a.generation, s.accountId, s.threadId, s.customerId, s.aclEpoch, s.bindingEpoch, s.sourceRev,
      s.bindingGeneration, BOT_LOCAL_EXTRACTOR_VERSION, s.contentDigest, operationId, requestHash,
      run.trigger === "scheduled" ? "desktop_scheduled" : "desktop_manual"]);
  await c.query(`UPDATE bot_runs SET step_seq=$4,last_step_receipt=$5,remaining_count=$6,terminal_reason='',updated_at=now()
    WHERE ${owned} AND id=$3`, [...key, stepSeq, { operationId, requestHash, jobId }, available.length]);
  return { jobId, s, attachments: p.attachmentMode === "authorized" };
}

export async function context(a: Actor, id: string, op: string, step: number): Promise<BotExtractContextResponse | undefined> {
  const result = preparation.run(async () => {
    const next = await transaction(a, c => reserveStep(c, a, id, op, step));
    if (!next.jobId) return next.response;
    try {
      return await prepare(a, id, next.jobId, next.s, next.attachments);
    } catch (error) {
      await transaction(a, async c => {
        // Canonical lock order: wa_accounts FOR SHARE -> chat_threads FOR UPDATE -> crm_extraction_jobs.
        await c.query(`SELECT 1 FROM wa_accounts WHERE workspace_id=$1 AND id=$2 AND member_id=$3 FOR SHARE`,
          [workspaceId, next.s.accountId, a.owner]);
        await c.query(`UPDATE chat_threads SET retry_at=clock_timestamp()+interval '2 minutes'
          WHERE workspace_id=$1 AND wa_account_id=$2 AND id=$3`,
          [workspaceId, next.s.accountId, next.s.threadId]);
        await c.query(`UPDATE crm_extraction_jobs SET status='failed',reason='preparation_failed',completed_at=clock_timestamp()
          WHERE ${jobScope} AND run_generation=$5 AND status='reserved'`, [...ownerKey(a), id, next.jobId, a.generation]);
      });
      throw error;
    }
  });
  let timer: NodeJS.Timeout | undefined;
  const waiting = new Promise<BotExtractContextResponse>(resolve => {
    timer = setTimeout(() => resolve({ status: "preparing", operationId: op, retryAfterMs: 1000 }), 2500);
  });
  try { return await Promise.race([result, waiting]); }
  finally { clearTimeout(timer); }
}

export async function start(a: Actor, id: string, jobId: string) {
  return transaction(a, async c => {
    const state = await jobState(c, a, id, jobId);
    if (state.job.status !== "prepared") conflict();
    await restore(c, state);
    const result = await c.query(`UPDATE crm_extraction_jobs SET status='running' WHERE ${jobScope}
      AND status='prepared' AND expires_at>clock_timestamp() AND EXISTS(SELECT 1 FROM bot_runs
        WHERE ${owned} AND id=$3 AND state='leased' AND lease_until>clock_timestamp()) RETURNING id AS "jobId",status,clock_timestamp() AS "startedAt",
      expires_at AS "expiresAt"`, state.key);
    if (!result.rowCount) conflict();
    return result.rows[0];
  });
}

export async function commit(a: Actor, id: string, jobId: string, op: string, digest: string, raw: unknown) {
  return submissions.run(() => transaction(a, async c => {
    const state = await jobState(c, a, id, jobId);
    const { s, job, key, tags } = state;
    if (job.operation_id !== op || job.context_digest !== digest) conflict();
    if (!raw || typeof raw !== "object") throw new ApiError(422, "提炼内容无效");
    const stack = [{ value: raw, depth: 1 }];
    while (stack.length) {
      const { value, depth } = stack.pop()!;
      if (depth > 6) throw new ApiError(422, "提炼内容层级过多");
      for (const item of Object.values(value)) if (item && typeof item === "object") stack.push({ value: item, depth: depth + 1 });
    }
    const resultHash = hash(raw);
    if (job.status === "completed" && job.result_hash === resultHash) return job.receipt;
    if (job.status !== "running") conflict();
    const { payload } = await restore(c, state);
    const normalized = normalizeResult(s, payload, raw, "strict");
    const count = await persist(c, s, jobId, payload, { ...normalized, modelName: BOT_LOCAL_EXTRACTOR_VERSION },
      { snapshot: s, owner: a.owner, tags });
    const actionableCount = count + Number(!!normalized.stageHint) + Number(!!normalized.followupDraft) +
      Number(Object.keys(normalized.profileHints).length > 0);
    const receipt = { jobId, resultVersion: s.evidenceVersion, actionableCount, committedAt: new Date().toISOString() };
    const written = await c.query(`UPDATE crm_extraction_jobs j SET result_hash=$5,receipt=$6,
      manifest=manifest || jsonb_build_object('evidence',$7::jsonb)
      WHERE ${jobScope} AND status='completed' AND result_hash IS NULL AND run_generation=$8 AND context_digest=$9
      AND account_id=$10 AND thread_id=$11 AND expires_at>clock_timestamp() AND EXISTS (
        SELECT 1 FROM bot_runs r WHERE r.workspace_id=$1 AND r.owner_member_id=$2 AND r.id=$3 AND r.state='leased'
        AND r.lease_generation=$8 AND r.lease_hash=$12 AND r.lease_until>clock_timestamp())`,
      [...key, resultHash, receipt, JSON.stringify(normalized.evidence), a.generation, digest, s.accountId, s.threadId, a.lease]);
    if (!written.rowCount) conflict();
    await clearDirty(c, s);
    guard();
    const updated = await c.query(`UPDATE bot_runs SET completed_count=completed_count+1,remaining_count=greatest(remaining_count-1,0),
      updated_at=clock_timestamp() WHERE ${owned} AND id=$3 AND state='leased' AND lease_generation=$4 AND lease_hash=$5
      AND session_binding=$6 AND lease_until>clock_timestamp()`, [...ownerKey(a), id, a.generation, a.lease, a.session]);
    if (!updated.rowCount) conflict();
    return receipt;
  }));
}

const reviewQuery = `WITH eligible AS (
  SELECT t.id AS tid,t.customer_id AS cid,t.wa_account_id AS aid,t.binding_epoch,t.source_rev,a.acl_epoch,
    left(t.peer_name,150) AS peer,${platform} AS platform,left(customer->>'name',150) AS customer
  FROM chat_threads t JOIN wa_accounts a ON a.id=t.wa_account_id AND a.workspace_id=t.workspace_id
  JOIN workspace_state w ON w.workspace_id=t.workspace_id
  JOIN LATERAL jsonb_array_elements(w.data->'customers') customer ON customer->>'id'=t.customer_id
  WHERE t.workspace_id=$1 AND a.member_id=$2 AND a.status='active' AND NOT t.is_group
    AND t.peer_jid NOT LIKE '%@broadcast' AND customer->>'disabled' IS DISTINCT FROM 'true'
), current_jobs AS (
  SELECT j.id,j.origin,j.thread_id,j.completed_at,j.manifest,j.profile_hints,j.stage_hint,j.summary_draft,
    j.uncovered_scope,coalesce(j.manifest->>'evidenceVersion',left(j.input_digest,16)) AS evidence_version
  FROM crm_extraction_jobs j JOIN eligible e ON e.tid=j.thread_id AND e.aid=j.account_id AND e.cid=j.customer_id
  JOIN crm_extraction_watermarks m ON m.workspace_id=j.workspace_id AND m.last_job_id=j.id AND m.thread_id=j.thread_id
  WHERE j.workspace_id=$1 AND j.status='completed' AND (j.origin='legacy' OR
    ((j.origin='server_manual' OR j.owner_member_id=$2) AND j.binding_epoch=e.binding_epoch
      AND j.source_rev=e.source_rev AND j.acl_epoch=e.acl_epoch))
), items AS (
  SELECT s.id,'tag_suggestion' AS kind,s.created_at,s.source_job_id AS job_id,s.evidence_version,e.tid,
    coalesce(j.origin,'server_manual') AS origin FROM crm_ai_suggestions s
    JOIN eligible e ON e.aid=s.account_id AND e.cid=s.entity_id AND e.tid::text=s.evidence_refs->0->>'threadId'
    LEFT JOIN current_jobs j ON j.id=s.source_job_id
    WHERE s.workspace_id=$1 AND s.entity_type='customer' AND s.status='pending'
      AND (s.source_job_id IS NULL OR j.id IS NOT NULL)
      AND NOT EXISTS(SELECT 1 FROM crm_tag_catalog WHERE workspace_id=$1 AND id=s.tag_id AND disabled)
      AND NOT EXISTS(SELECT 1 FROM crm_tag_links WHERE workspace_id=$1 AND entity_id=e.cid AND entity_type='customer'
        AND tag_id=s.tag_id AND acceptance='confirmed')
      AND EXISTS(SELECT 1 FROM chat_messages m WHERE m.workspace_id=$1 AND m.thread_id=e.tid AND m.deleted_at IS NULL
        AND m.id=(s.evidence_refs->0->>'messageId')::uuid AND m.msg_type NOT IN ('automated_greeting_message','broadcast')
        AND (m.direction='in' OR m.ack IS NULL OR m.ack>0) AND COALESCE(m.raw_meta->>'broadcast','false')<>'true'
        AND (s.evidence_refs->0->>'kind'='message' OR EXISTS(SELECT 1 FROM chat_media f WHERE f.workspace_id=$1
          AND f.wa_account_id=e.aid AND f.message_id=m.id AND f.id=(s.evidence_refs->0->>'mediaId')::uuid AND f.status='uploaded')))
  UNION ALL
  SELECT j.id||'/'||x.kind,x.kind,j.completed_at,j.id,j.evidence_version,j.thread_id,j.origin FROM current_jobs j
    CROSS JOIN LATERAL (VALUES ('profile_hints',j.profile_hints<>'{}'),('stage_hint',j.stage_hint<>'null'),
      ('followup_draft',j.summary_draft IS NOT NULL)) x(kind,present) WHERE x.present
)`;

export async function review(c: PoolClient, a: Actor, limit: number, cursor: string | null): Promise<BotReviewResponse> {
  let after: string | null = null, afterId: string | null = null;
  if (cursor !== null) {
    if (!/^[a-zA-Z0-9_-]{1,512}$/.test(cursor)) bad();
    const [micros, id] = Buffer.from(cursor, "base64url").toString().split("|");
    if (!/^[0-9]{1,18}$/.test(micros) || !id || id.includes("\0")) bad();
    after = micros;
    afterId = id;
  }
  const pendingCount = (await c.query(reviewQuery + " SELECT count(*)::int AS total FROM items", ownerKey(a))).rows[0].total;
  const page: BotReviewResponse = { items: [], groups: [], nextCursor: null, pendingCount };
  if (!limit || !pendingCount) return page;
  const result = await c.query(`${reviewQuery}
    SELECT i.*,e.*,j.profile_hints,j.stage_hint,j.summary_draft,j.uncovered_scope,j.manifest->'evidence' AS refs,
      s.tag_id,s.dedupe_key,s.payload,s.evidence_refs
    FROM (SELECT *, (extract(epoch FROM created_at)*1000000)::bigint AS micros FROM (
      SELECT *,count(*) OVER (PARTITION BY tid)::int AS group_count,max(created_at) OVER (PARTITION BY tid) AS latest
      FROM items) ranked WHERE $4::bigint IS NULL OR extract(epoch FROM created_at)*1000000 < $4::bigint
        OR (extract(epoch FROM created_at)*1000000=$4 AND id>$5)
      ORDER BY created_at DESC,id LIMIT $3) i JOIN eligible e ON e.tid=i.tid
    LEFT JOIN current_jobs j ON j.id=i.job_id
    LEFT JOIN crm_ai_suggestions s ON s.workspace_id=$1 AND s.id=i.id AND i.kind='tag_suggestion'
    ORDER BY i.created_at DESC,i.id`, [...ownerKey(a), limit + 1, after, afterId]);
  const groups = new Map<string, BotReviewThreadGroup>();
  for (const row of result.rows.slice(0, limit)) {
    const common = { accountId: row.aid, threadId: row.tid, customerId: row.cid, customerName: row.customer,
      platform: row.platform, peerName: row.peer, bindingEpoch: Number(row.binding_epoch) };
    const item: BotReviewItem = { ...common, id: row.id, kind: row.kind, sourceOrigin: row.origin,
      sourceLabel: formatBotOriginLabel(row.origin), jobId: row.job_id, createdAt: row.created_at.toISOString(),
      evidenceVersion: row.evidence_version, uncoveredScope: row.uncovered_scope ?? [] };
    if (item.kind === "tag_suggestion") item.tagSuggestion = { id: row.id, accountId: row.aid, entityId: row.cid,
      entityType: "customer", evidenceRefs: row.evidence_refs, evidenceVersion: row.evidence_version, status: "pending",
      tagId: row.tag_id, dedupeKey: row.dedupe_key, payload: row.payload };
    if (item.kind === "profile_hints") { item.profileHints = row.profile_hints; item.evidenceRefs = row.refs?.profile; }
    if (item.kind === "stage_hint") { item.stageHint = row.stage_hint; item.evidenceRefs = row.refs?.stage; }
    if (item.kind === "followup_draft") { item.followupDraft = row.summary_draft; item.evidenceRefs = row.summary_draft.evidenceRefs; }
    const groupKey = [row.aid,row.tid,row.cid,row.binding_epoch].join("/");
    const group: BotReviewThreadGroup = groups.get(groupKey) ?? { ...common, groupKey, latestAt: row.latest.toISOString(), pendingCount: row.group_count, items: [] };
    group.items.push(item);
    groups.set(groupKey, group);
    page.items.push(item);
    page.groups = [...groups.values()];
    if (Buffer.byteLength(JSON.stringify(page)) > 65000) {
      page.items.pop();
      group.items.pop();
      if (!group.items.length) page.groups.pop();
      if (!page.items.length) throw new ApiError(413, "单条核对内容过长，请前往客户页查看");
      break;
    }
  }
  if (page.items.length < result.rows.length) {
    const last = result.rows[page.items.length - 1];
    page.nextCursor = Buffer.from(last.micros + "|" + last.id).toString("base64url");
  }
  return page;
}

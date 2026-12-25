import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { BOT_LOCAL_EXTRACTOR_VERSION } from "../../../src/bot-types.ts";
import type { CrmAiSuggestion } from "../../../src/crm-domain.ts";
import type {
  CrmCustomerSuggestions, CrmExtractionJob, CrmExtractionResult, CrmExtractionSuggestion, CrmFollowupDraft,
} from "../../../src/shared/crm-client.ts";
import { ApiError } from "../../api-error.ts";
import { openAccess, type User } from "../../auth.ts";
import { store, workspaceId } from "../../store.ts";
import { catalogState } from "../sidecar.ts";
import { denied, invalid } from "../validation.ts";
import { accessible, documents, parseDocument, scope } from "./documents.ts";
import { buildLocalSourceDigest, extractorVersion, modelInput, runModel, snapshot, suggestions,
  type Binding, type Message, type Snapshot } from "./extractor.ts";

function enabled() {
  if (openAccess()) denied();
  if (process.env.QUOTE_CRM_EXTRACTION_DISABLED === "1") throw new ApiError(503, "聊天整理已停用");
}

const invalidEvidence = `EXISTS (
  SELECT 1 FROM jsonb_array_elements(s.evidence_refs) r
  LEFT JOIN chat_threads b ON b.workspace_id=a.workspace_id AND b.wa_account_id=a.id AND b.id=(r->>'threadId')::uuid
  LEFT JOIN chat_media d ON d.workspace_id=a.workspace_id AND d.wa_account_id=a.id
    AND d.id=(r->>'mediaId')::uuid AND d.status='uploaded'
  LEFT JOIN chat_messages m ON m.workspace_id=a.workspace_id AND m.wa_account_id=a.id AND m.thread_id=b.id
    AND m.id=CASE WHEN r->>'kind'='attachment' THEN d.message_id ELSE (r->>'messageId')::uuid END
  WHERE r->>'kind' IN ('message','attachment') AND (b.customer_id IS DISTINCT FROM s.entity_id OR b.is_group
    OR r->>'accountId' IS DISTINCT FROM a.id::text OR m.id IS NULL OR m.deleted_at IS NOT NULL
    OR (r ? 'messageId' AND r->>'messageId' IS DISTINCT FROM m.id::text)))`;

async function invalidate(user: User, customerId?: string, threadId?: string) {
  enabled();
  await store.pool.query(`UPDATE crm_ai_suggestions s SET status='invalidated',decided_at=now()
    FROM wa_accounts a WHERE s.workspace_id=$1 AND s.entity_type='customer' AND s.status='pending'
      AND a.workspace_id=s.workspace_id AND a.id=s.account_id AND ($2::uuid IS NULL OR a.member_id=$2)
      AND (s.entity_id=$3 OR s.evidence_refs @> jsonb_build_array(jsonb_build_object('threadId',$4::text)))
      AND (a.status<>'active' OR ${invalidEvidence})`,
    [workspaceId, user.role === "admin" ? null : user.id, customerId, threadId]);
}

async function binding(c: PoolClient, user: User, threadId: string, lock = false) {
  enabled();
  if (lock) await c.query(`SELECT id FROM wa_accounts WHERE workspace_id=$1 AND id=(
    SELECT wa_account_id FROM chat_threads WHERE workspace_id=$1 AND id=$2) FOR SHARE`, [workspaceId, threadId]);
  const { rows } = await c.query<Binding & { group: boolean; peerJid: string }>(`SELECT t.id AS "threadId",t.customer_id AS "customerId",
    a.id AS "accountId",t.is_group AS "group",t.peer_jid AS "peerJid",CASE WHEN a.wa_jid LIKE 'zalo:%' THEN 'zalo'
    WHEN a.wa_jid LIKE 'meta:%' THEN 'meta' ELSE 'whatsapp' END AS platform
    FROM wa_accounts a JOIN chat_threads t ON t.workspace_id=a.workspace_id AND t.wa_account_id=a.id
    WHERE a.workspace_id=$1 AND t.id=$2 AND a.status='active' AND ($3::uuid IS NULL OR a.member_id=$3)
    ${lock ? "FOR UPDATE OF t" : ""}`, [workspaceId, threadId, user.role === "admin" ? null : user.id]);
  const row = rows[0];
  if (!row) denied();
  if (row.group) invalid("群聊不支持自动建档，请仅选择单聊会话");
  if (row.peerJid.endsWith("@broadcast")) invalid("广播会话不支持自动建档");
  if (!row.customerId) invalid("请先选择已关联客户的单聊");
  return row;
}

async function sourceMessages(c: PoolClient, b: Binding, lock: boolean, local: boolean) {
  const messages = await c.query<Message>(`SELECT id,left(body_text,1024) AS body,octet_length(body_text) AS bytes,
      encode(sha256(convert_to(body_text,'UTF8')),'hex') AS "bodyHash",edited_at::text AS "editedAt",direction
    FROM chat_messages WHERE workspace_id=$1 AND wa_account_id=$2 AND thread_id=$3 AND deleted_at IS NULL
      AND msg_type<>'automated_greeting_message' AND COALESCE(raw_meta->>'broadcast','false')<>'true'
      ${local ? "AND msg_type<>'broadcast'" : ""} AND (direction='in' OR ack IS NULL OR ack>0)
    ORDER BY created_at DESC,id DESC LIMIT 81 ${lock ? "FOR SHARE" : ""}`, [workspaceId, b.accountId, b.threadId]);
  return messages.rows;
}

async function current(c: PoolClient, user: User, threadId: string, lock = false) {
  const b = await binding(c, user, threadId, lock);
  return snapshot(b, await sourceMessages(c, b, lock, false), await documents(c, scope(user, b.customerId, threadId), 7, lock));
}

export async function localSnapshot(c: PoolClient, owner: string, threadId: string, lock = true) {
  const account = (await c.query(`SELECT id,acl_epoch FROM wa_accounts WHERE workspace_id=$1 AND member_id=$2
    AND status='active' AND id=(SELECT wa_account_id FROM chat_threads WHERE workspace_id=$1 AND id=$3)
    ${lock ? "FOR SHARE" : ""}`, [workspaceId, owner, threadId])).rows[0];
  if (!account) throw new ApiError(404, "找不到会话");
  const row = (await c.query<Binding & {bindingEpoch:number; sourceRev:number}>(`SELECT t.id AS "threadId",
    t.customer_id AS "customerId",a.id AS "accountId",t.binding_epoch::float8 AS "bindingEpoch",
    t.source_rev::float8 AS "sourceRev",CASE WHEN a.wa_jid LIKE 'zalo:%' THEN 'zalo'
    WHEN a.wa_jid LIKE 'meta:%' THEN 'meta' ELSE 'whatsapp' END AS platform
    FROM chat_threads t JOIN wa_accounts a ON a.id=t.wa_account_id AND a.workspace_id=t.workspace_id
    WHERE t.workspace_id=$1 AND t.id=$2 AND t.wa_account_id=$3 AND NOT t.is_group
      AND t.peer_jid NOT LIKE '%@broadcast' AND t.customer_id IS NOT NULL ${lock ? "FOR UPDATE OF t" : ""}`,
    [workspaceId, threadId, account.id])).rows[0];
  if (!row) throw new ApiError(409, "会话已变化");
  const messages = await sourceMessages(c, row, lock, true);
  const files = await documents(c, [workspaceId, owner, row.customerId, threadId], 7, lock, true);
  const s = snapshot(row, messages, files);
  const aclEpoch = Number(account.acl_epoch);
  const contentDigest = buildLocalSourceDigest(workspaceId, s, aclEpoch, row.bindingEpoch);
  return { ...s, ...row, contentDigest, aclEpoch };
}
export type LocalSnapshot = Awaited<ReturnType<typeof localSnapshot>>;

export async function verifyLocalJob(c: PoolClient, user: User, sourceId: string, lock: boolean) {
  if (openAccess()) denied();
  const job = (await c.query(`SELECT thread_id,input_digest,account_id,customer_id,binding_epoch,acl_epoch,source_rev
    FROM crm_extraction_jobs WHERE workspace_id=$1 AND id=$2 AND owner_member_id=$3 AND actor_id=$3::uuid::text
    AND status='completed' AND extractor_version=$4`, [workspaceId, sourceId, user.id, BOT_LOCAL_EXTRACTOR_VERSION])).rows[0];
  if (!job) denied();
  const s = await localSnapshot(c, user.id, job.thread_id, lock);
  if (job.input_digest !== s.contentDigest || job.account_id !== s.accountId || job.customer_id !== s.customerId ||
      Number(job.binding_epoch) !== s.bindingEpoch || Number(job.acl_epoch) !== s.aclEpoch ||
      Number(job.source_rev) !== s.sourceRev) throw new ApiError(409, "证据已变化，请重新整理");
}

async function checkSnapshot(c: PoolClient, user: User, s: Snapshot, lock = false) {
  const now = await current(c, user, s.threadId, lock);
  if (now.customerId !== s.customerId || now.accountId !== s.accountId || now.contentDigest !== s.contentDigest)
    throw new ApiError(409, "聊天或客户关联已变化，请重新整理");
}

export async function catalog(c: PoolClient, customerId: string, lock = false) {
  const { catalog } = await catalogState(c, lock ? " FOR SHARE" : "");
  if (lock) await c.query("SELECT customer_id FROM crm_profiles WHERE workspace_id=$1 AND customer_id=$2 FOR SHARE",
    [workspaceId, customerId]);
  const confirmed = await c.query<{ tag_id: string }>(`SELECT tag_id FROM crm_tag_links
    WHERE workspace_id=$1 AND entity_type='customer' AND entity_id=$2 AND acceptance='confirmed'`, [workspaceId, customerId]);
  const ids = new Set(confirmed.rows.map(r => r.tag_id));
  return catalog.filter(tag => !tag.disabled && !ids.has(tag.id));
}

const suggestionFields = `s.id,s.entity_type AS "entityType",s.entity_id AS "entityId",s.tag_id AS "tagId",
  s.dedupe_key AS "dedupeKey",s.evidence_version AS "evidenceVersion",s.status,s.evidence_refs AS "evidenceRefs"`;

function verifiedDraft(s: Snapshot, draft: CrmFollowupDraft | null): CrmFollowupDraft | null {
  if (!draft) return null;
  const verified: CrmFollowupDraft = { summary: draft.summary, detail: draft.detail, evidenceRefs: [], evidenceExcerpts: [] };
  for (const [index, ref] of (draft.evidenceRefs ?? []).entries()) {
    if (ref.accountId !== s.accountId || ref.threadId !== s.threadId || ref.platform !== s.platform) continue;
    const valid = ref.kind === "message" ? s.messages.some(m => m.id === ref.messageId) :
      ref.kind === "attachment" && s.media.some(d => d.mediaId === ref.mediaId && d.messageId === ref.messageId &&
        d.status === "parsed");
    const excerpt = draft.evidenceExcerpts?.[index];
    if (valid && excerpt) {
      verified.evidenceRefs.push(ref);
      verified.evidenceExcerpts.push(excerpt);
    }
  }
  return verified;
}

async function readSuggestions(c: PoolClient, user: User, customerId: string, threadId?: string): Promise<CrmCustomerSuggestions> {
  const args = scope(user, customerId, threadId);
  const pending = await c.query<CrmExtractionSuggestion>(`SELECT ${suggestionFields},s.payload,s.account_id AS "accountId"
    FROM crm_ai_suggestions s JOIN wa_accounts a ON a.workspace_id=s.workspace_id AND a.id=s.account_id
    JOIN chat_threads t ON t.workspace_id=a.workspace_id AND t.wa_account_id=a.id AND t.id=(s.evidence_refs->0->>'threadId')::uuid
    WHERE ${accessible} AND s.entity_type='customer' AND s.entity_id=t.customer_id AND s.status='pending'
      AND (s.source_job_id IS NULL OR EXISTS (SELECT 1 FROM crm_extraction_jobs local
        WHERE local.workspace_id=s.workspace_id AND local.id=s.source_job_id AND local.owner_member_id=$5
        AND local.status='completed' AND local.acl_epoch=a.acl_epoch AND local.source_rev=t.source_rev
        AND local.binding_epoch=t.binding_epoch))
      AND NOT ${invalidEvidence}
    ORDER BY s.created_at DESC,s.id`, [...args, user.id]);
  const valid = new Set((await catalog(c, customerId)).map(t => t.id));
  const jobs = await c.query<CrmExtractionJob & { digest: string }>(`SELECT j.id AS "jobId",j.thread_id AS "threadId",
    j.account_id AS "accountId",
    j.customer_id AS "customerId",j.binding_generation AS "bindingGeneration",left(j.input_digest,16) AS "evidenceVersion",
    j.input_digest AS digest,j.profile_hints AS "profileHints",j.stage_hint AS "stageHint",j.summary_draft AS "followupDraft",
    j.uncovered_scope AS "uncoveredScope" FROM crm_extraction_jobs j
    JOIN wa_accounts a ON a.workspace_id=j.workspace_id AND a.id=j.account_id
    JOIN chat_threads t ON t.workspace_id=a.workspace_id AND t.wa_account_id=a.id AND t.id=j.thread_id
    WHERE ${accessible} AND j.customer_id=t.customer_id AND j.status='completed' AND j.extractor_version=$5
    ORDER BY j.completed_at DESC LIMIT 1`, [...args, extractorVersion]);
  let latestJob: CrmExtractionJob | null = null;
  if (jobs.rows.length) {
    const { digest, ...job } = jobs.rows[0];
    const s = await current(c, user, job.threadId);
    if (s.contentDigest === digest && s.accountId === job.accountId && s.customerId === job.customerId)
      latestJob = { ...job, followupDraft: verifiedDraft(s, job.followupDraft) };
  }
  const files = await documents(c, args);
  return { customerId, suggestions: pending.rows.filter(row => valid.has(row.tagId)), latestJob,
    documents: files.map(({ sha256: _sha, ...doc }) => doc) };
}

export async function getCustomerSuggestions(user: User, customerId: string, threadId?: string) {
  await invalidate(user, customerId, threadId);
  return store.transaction(async c => {
    await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    if (threadId && (await binding(c, user, threadId)).customerId !== customerId) denied();
    return readSuggestions(c, user, customerId, threadId);
  });
}

export async function quota(c: PoolClient, owner: string, cap: number) {
  const limit = Number(process.env.QUOTE_CRM_EXTRACTION_DAILY_LIMIT?.trim() || 200);
  const { rows } = await c.query(`SELECT count(*)::int AS used,
    count(*) FILTER(WHERE owner_member_id=$2 AND origin='desktop_scheduled')::int AS personal,
    to_char(clock_timestamp() AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS day
    FROM crm_extraction_jobs WHERE workspace_id=$1 AND created_at>=date_trunc('day',clock_timestamp(),'Asia/Shanghai')
    AND status<>'skipped_up_to_date'`, [workspaceId, owner]);
  return { workspaceUsed: rows[0].used, workspaceLimit: Number.isSafeInteger(limit) && limit >= 0 ? limit : 200,
    personalAutoUsed: rows[0].personal, personalAutoLimit: cap, dayKey: rows[0].day };
}

export async function canReserve(c: PoolClient, user: User, s: Snapshot, cap?: number) {
  const key = [workspaceId, s.accountId, s.threadId];
  await c.query(`UPDATE crm_extraction_jobs SET status='failed',completed_at=clock_timestamp(),
    reason=CASE WHEN status='running' THEN 'unknown_execution' ELSE 'expired' END
    WHERE workspace_id=$1 AND account_id=$2 AND thread_id=$3 AND status IN ('reserved','prepared','running')
    AND expires_at<=clock_timestamp()`, key);
  const busy = await c.query(`SELECT 1 FROM crm_extraction_jobs WHERE workspace_id=$1 AND account_id=$2
    AND thread_id=$3 AND status IN ('reserved','prepared','running')`, key);
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["crm-extraction:" + workspaceId]);
  const usage = await quota(c, user.id, cap ?? 0);
  if (usage.workspaceUsed >= usage.workspaceLimit || cap !== undefined && usage.personalAutoUsed >= cap)
    return "quota_exhausted";
  return busy.rowCount ? "busy" : null;
}

async function reserve(c: PoolClient, user: User, s: Snapshot, force: boolean) {
  const jobId = randomUUID();
  const key = [workspaceId, s.accountId, s.threadId, s.bindingGeneration, extractorVersion];
  const hit = !force && (await c.query(`SELECT 1 FROM crm_extraction_watermarks WHERE workspace_id=$1
    AND wa_account_id=$2 AND thread_id=$3 AND binding_generation=$4 AND extractor_version=$5 AND content_digest=$6`,
    [...key, s.contentDigest])).rowCount;
  if (!hit) {
    const reason = await canReserve(c, user, s);
    if (reason === "quota_exhausted") throw new ApiError(429, "今天的聊天整理次数已用完，请手工记录");
    if (reason) throw new ApiError(409, "该会话正在整理");
  }
  await c.query(`INSERT INTO crm_extraction_jobs(workspace_id,account_id,thread_id,binding_generation,extractor_version,
    id,customer_id,input_digest,actor_id,status,origin,expires_at,completed_at,source_rev,binding_epoch,acl_epoch)
    SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'server_manual',clock_timestamp()+interval '10 minutes',
    CASE WHEN $10='skipped_up_to_date' THEN now() END,t.source_rev,t.binding_epoch,a.acl_epoch
    FROM chat_threads t JOIN wa_accounts a ON a.id=t.wa_account_id WHERE t.workspace_id=$1 AND t.id=$3 AND a.id=$2`,
    [...key, jobId, s.customerId, s.contentDigest, user.id, hit ? "skipped_up_to_date" : "reserved"]);
  return { jobId, hit };
}

export async function persist(c: PoolClient, s: Snapshot, jobId: string,
  input: ReturnType<typeof modelInput>, result: Awaited<ReturnType<typeof runModel>>,
  local?: { snapshot: LocalSnapshot; owner: string; tags: Awaited<ReturnType<typeof catalog>> }) {
  const { customerId, accountId, threadId, contentDigest, bindingGeneration, evidenceVersion } = s;
  const tags = local?.tags ?? await catalog(c, customerId, true);
  const history = await c.query<CrmAiSuggestion>(`SELECT ${suggestionFields} FROM crm_ai_suggestions s
    WHERE workspace_id=$1 AND entity_type='customer' AND entity_id=$2 AND evidence_version=$3
      AND account_id=$4 AND evidence_refs->0->>'threadId'=$5 AND status IN ('accepted','rejected')`,
    [workspaceId, customerId, evidenceVersion, accountId, threadId]);
  const items = suggestions(s, input, result.candidates, tags, history.rows, !!local);
  await c.query(`UPDATE crm_ai_suggestions SET status='invalidated',decided_at=now()
    WHERE workspace_id=$1 AND entity_type='customer' AND entity_id=$2 AND account_id=$3 AND status='pending'
      AND evidence_refs->0->>'threadId'=$4 AND (source_job_id IS NOT NULL)=$5
      AND (NOT $5 OR source_job_id IN (SELECT id FROM crm_extraction_jobs WHERE workspace_id=$1 AND owner_member_id=$6
        AND binding_epoch=$7 AND account_id=$3 AND thread_id=$4::text::uuid))`,
      [workspaceId, customerId, accountId, threadId, !!local, local?.owner, local?.snapshot.bindingEpoch]);
  for (const item of items) {
    await c.query(`INSERT INTO crm_ai_suggestions(workspace_id,id,entity_type,entity_id,account_id,tag_id,
      dedupe_key,evidence_version,payload,evidence_refs,source_job_id) VALUES ($1,$2,'customer',$3,$4,$5,$6,$7,$8,$9,$10)`,
      [workspaceId, item.id, customerId, accountId, item.tagId, item.dedupeKey, evidenceVersion,
        item.payload, JSON.stringify(item.evidenceRefs), local ? jobId : null]);
  }
  const finished = await c.query(`UPDATE crm_extraction_jobs SET status='completed',model_name=$3,summary_draft=$4,profile_hints=$5,
    stage_hint=$6,uncovered_scope=$7,completed_at=clock_timestamp() WHERE workspace_id=$1 AND id=$2
    AND status='running' AND expires_at>clock_timestamp()`,
    [workspaceId, jobId, result.modelName, result.followupDraft, result.profileHints,
      JSON.stringify(result.stageHint), JSON.stringify(s.uncoveredScope)]);
  if (!finished.rowCount) throw new ApiError(410, "整理已过期");
  await c.query(`INSERT INTO crm_extraction_watermarks(workspace_id,wa_account_id,thread_id,binding_generation,
    extractor_version,customer_id,content_digest,message_ids,media_ids,last_job_id,checked_rev,acl_epoch)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
    ON CONFLICT(workspace_id,wa_account_id,thread_id,binding_generation,extractor_version)
    DO UPDATE SET content_digest=excluded.content_digest,message_ids=excluded.message_ids,media_ids=excluded.media_ids,
      last_job_id=excluded.last_job_id,checked_rev=excluded.checked_rev,acl_epoch=excluded.acl_epoch,updated_at=now()`,
    [workspaceId, accountId, threadId, bindingGeneration, local ? BOT_LOCAL_EXTRACTOR_VERSION : extractorVersion, customerId, contentDigest,
      JSON.stringify(s.messages.map(m => m.id)), JSON.stringify(s.media.map(d => d.mediaId)), jobId,
      local?.snapshot.sourceRev ?? 0, local?.snapshot.aclEpoch ?? 1]);
  return items.length;
}

async function response(c: PoolClient, user: User, s: Snapshot, jobId: string, upToDate: boolean): Promise<CrmExtractionResult> {
  const { latestJob, suggestions, documents } = await readSuggestions(c, user, s.customerId, s.threadId);
  if (!latestJob || latestJob.evidenceVersion !== s.evidenceVersion) throw new ApiError(409, "聊天已变化，请重新整理");
  return { ...latestJob, jobId, upToDate, suggestions, documents };
}

export async function extractThread(user: User, threadId: string, force: boolean) {
  await invalidate(user, undefined, threadId);
  const start = await store.transaction(async c => {
    const s = await current(c, user, threadId, true);
    const tags = await catalog(c, s.customerId);
    const { jobId, hit } = await reserve(c, user, s, force);
    if (hit) return { cached: await response(c, user, s, jobId, true) };
    return { s, jobId, tags };
  });
  if (start.cached) return start.cached;
  const { s, jobId, tags } = start;
  try {
    const excerpts: string[] = [];
    for (const media of s.media) {
      const parsed = await parseDocument(user, s.customerId, media);
      if (parsed.uncoveredReason) s.uncoveredScope.push((media.filename.slice(0, 180) || "附件") + "：" + parsed.uncoveredReason);
      excerpts.push(parsed.excerpt);
    }
    const input = modelInput(s, excerpts, tags);
    await store.transaction(async c => {
      await checkSnapshot(c, user, s, true);
      const running = await c.query(`UPDATE crm_extraction_jobs SET status='running' WHERE workspace_id=$1 AND id=$2
        AND status='reserved' AND origin='server_manual' AND expires_at>clock_timestamp()`, [workspaceId, jobId]);
      if (!running.rowCount) throw new ApiError(410, "整理已过期");
    });
    const result = await runModel(s, input);
    return await store.transaction(async c => {
      await checkSnapshot(c, user, s, true);
      await persist(c, s, jobId, input, result);
      return response(c, user, s, jobId, false);
    });
  } catch (error) {
    await store.pool.query(`UPDATE crm_extraction_jobs SET status='failed',completed_at=now(),error_message='整理未完成'
      WHERE workspace_id=$1 AND id=$2 AND status IN ('reserved','running')`, [workspaceId, jobId]);
    throw error;
  }
}

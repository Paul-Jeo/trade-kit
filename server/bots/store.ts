import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { BOT_LOCAL_EXTRACTOR_VERSION, BOT_MAX_BATCH_CANDIDATES, BOT_MAX_CONTEXT_ENVELOPE_UTF8_BYTES, BOT_SCHEMA_VERSION,
  formatBotOriginLabel, normalizeBotCoreGrants, type BotCrmIntakeStats, type BotExtractContextResponse, type BotMeResponse, type BotReviewItem,
  type BotReviewResponse, type BotReviewThreadGroup, type BotRunSummary } from "../../src/bot-types.ts";
import { migrateLegacyCrm } from "../../src/crm-migration.ts";
import { update as updateCustomer } from "../../src/customers.ts";
import { CRM_TAG_CARDINALITY, type CrmFilingRequest, type CrmFilingResponse, type CrmProfile, type CrmOpportunity, type CrmTagDimension } from "../../src/crm-domain.ts";
import { catalogState, initialize, readEntities, saveOpportunity, saveProfile } from "../crm/sidecar.ts";
import type { Customer, Data } from "../../src/domain.ts";
import { accountScope } from "./core.ts";
import { crmAutomation, findCrmAutomation, syncAutomationCards } from "./workspace-bots.ts";
import { ApiError } from "../api-error.ts";
import { ConcurrencyGate } from "../http/budget.ts";
import { hash, workspaceId } from "../store.ts";
import { validateData } from "../validation.ts";
import { canReserve, catalog, localSnapshot, persist, quota, type LocalSnapshot } from "../crm/extraction/store.ts";
import { parseLocalDocuments, parserVersion } from "../crm/extraction/documents.ts";
import { buildContextDigest, modelInput, normalizeResult } from "../crm/extraction/extractor.ts";
import { CRM_AUTO_FILING_NOTE, parseCrmFilingRequest, planEmptyFieldFill, runCrmFilingTx, validateCrmFilingScopeTx } from "../crm/filing-engine.ts";
import { catchUp, expirePrefills, dayKey, shiftDay, getRun, leased, owned, ownerKey, policy, prove, publicPolicy, runFields, transaction } from "./scheduler.ts";
import { bad, conflict, disabled, expired, forbidden, guard, missing, type Actor } from "./validation.ts";

export const preparation = new ConcurrencyGate(1, 24, 60_000);
export const submissions = new ConcurrencyGate(2, 24, 8000);
const platform = `CASE WHEN a.wa_jid LIKE 'zalo:%' THEN 'zalo' WHEN a.wa_jid LIKE 'meta:%' THEN 'meta' ELSE 'whatsapp' END`;

export async function me(a: Actor): Promise<BotMeResponse> {
  return transaction(a, async c => {
    const p = await policy(c, a);
    const now: Date = (await c.query("SELECT clock_timestamp() AS t")).rows[0].t;
    if (!disabled()) {
      await catchUp(c, a, p, now);
      await linkScheduledRuns(c, a);
      await syncAutomationCards(c, a);
    }
    const accounts = (await c.query(`SELECT a.id,${platform} AS platform,label,display_phone AS "displayPhone",status,
      acl_epoch::float8 AS "aclEpoch" FROM wa_accounts a WHERE workspace_id=$1 AND member_id=$2 ORDER BY label,id`, ownerKey(a))).rows;
    const recentRuns = (await c.query<BotRunSummary>(`SELECT ${runFields} FROM bot_runs WHERE ${owned}
      ORDER BY (state='leased') DESC,created_at DESC LIMIT 12`, ownerKey(a))).rows;
    const missed = (await c.query(`SELECT slot_key AS "slotKey",scheduled_at AS "scheduledAt" FROM bot_runs
      WHERE ${owned} AND state='expired' AND slot_key=$3`,
      [...ownerKey(a), "daily/" + shiftDay(dayKey(now, p.timeZone), -1)])).rows[0];
    const ownAccounts = accounts.map(row => ({ ...row, approved: row.status === "active", approvalStale: false }));
    return { policy: publicPolicy(p, accounts), ownAccounts, recentRuns,
      activeRun: recentRuns.find(r => ["leased","waiting_device","retry_wait"].includes(r.state)) ?? null,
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

const intakeScope = `FROM wa_accounts w JOIN chat_threads t ON t.wa_account_id=w.id AND t.workspace_id=w.workspace_id
  WHERE w.workspace_id=$1 AND w.member_id=$2 AND w.status='active'
    AND NOT t.is_group AND t.peer_jid NOT LIKE '%@broadcast' AND t.message_count>0`;

const autoNote = CRM_AUTO_FILING_NOTE;

// Customer edits never need order revisions, images, template versions or the full product library.
async function customerData(c: PoolClient, lock: boolean) {
  const row = (await c.query<{ data: Data }>(`SELECT jsonb_build_object('version',1,'company',data->'company',
    'templates','[]'::jsonb,'quotes','[]'::jsonb,'customers',coalesce(data->'customers','[]')) AS data
    FROM workspace_state WHERE workspace_id=$1 AND data IS NOT NULL ${lock ? "FOR UPDATE" : ""}`, [workspaceId])).rows[0];
  return row?.data ?? conflict();
}

async function ensureCards(c: PoolClient, a: Actor, customers: Customer[]) {
  if (!customers.length) return;
  const owner = (await c.query("SELECT name FROM members WHERE workspace_id=$1 AND id=$2", ownerKey(a))).rows[0].name;
  const cards = JSON.stringify(customers.map(({ id, name }) => ({ id, name })));
  await c.query(`INSERT INTO crm_profiles(workspace_id,customer_id,owner)
    SELECT $1,id,$3 FROM jsonb_to_recordset($2) AS b(id text) ORDER BY id
    ON CONFLICT (workspace_id,customer_id) DO NOTHING`, [workspaceId, cards, owner]);
  await c.query(`INSERT INTO crm_opportunities(workspace_id,id,customer_id,title,is_primary,stage,status,version)
    SELECT $1,'opp:'||id,id,name,true,'S1','open',1 FROM jsonb_to_recordset($2) AS b(id text,name text)
    ORDER BY id ON CONFLICT DO NOTHING`, [workspaceId, cards]);
}

function statsFromFiling(filing: CrmFilingResponse): BotCrmIntakeStats {
  return {
    totalThreads: filing.summary.totalThreads,
    matchedCustomers: filing.results.filter(r => !r.deduplicated && r.status === "linked").length,
    createdCustomers: filing.results.filter(r => !r.deduplicated && r.status === "created").length,
  };
}

export async function syncUnboundDirectThreadsToCrm(
  c: PoolClient,
  a: Actor,
  filingScope?: Partial<CrmFilingRequest>,
): Promise<BotCrmIntakeStats & { filing: CrmFilingResponse }> {
  const memberName = (await c.query<{ name: string }>("SELECT name FROM members WHERE workspace_id=$1 AND id=$2", ownerKey(a))).rows[0]?.name ?? a.user.name;
  const request: CrmFilingRequest = filingScope?.scopeMode
    ? parseCrmFilingRequest(filingScope)
    : filingScope?.threadIds !== undefined
      ? parseCrmFilingRequest({ scopeMode: "selected_threads", threadIds: filingScope.threadIds })
      : filingScope?.threadId !== undefined
        ? parseCrmFilingRequest({ scopeMode: "single_thread", threadId: filingScope.threadId })
        : parseCrmFilingRequest({ scopeMode: "authorized_accounts", ...(filingScope?.accountIds !== undefined ? { accountIds: filingScope.accountIds } : {}) });
  const filing = await runCrmFilingTx(
    c,
    {
      memberId: a.owner,
      memberName,
      role: a.user.role,
      allowAdminAllAccounts: false,
    },
    request,
  );
  return { ...statsFromFiling(filing), filing };
}

async function crmAccountIds(c: PoolClient, a: Actor, automation: Awaited<ReturnType<typeof findCrmAutomation>> | undefined) {
  if (!automation) return;
  const grants = normalizeBotCoreGrants(automation.core_grants);
  if (automation.paused || !grants.enabled || !grants.modules.crm) return [];
  if (!grants.allowAllAccounts) return accountScope(c, a, grants);
}

async function scan(
  c: PoolClient,
  a: Actor,
  sync: boolean,
  filingScope?: Partial<CrmFilingRequest>,
  validateExplicitScope = false,
): Promise<BotCrmIntakeStats & { filing?: CrmFilingResponse; scopeMeta?: Pick<CrmFilingResponse, "authorizedAccounts" | "coverageScope"> }> {
  if (sync) return syncUnboundDirectThreadsToCrm(c, a, filingScope);
  if (validateExplicitScope && filingScope?.scopeMode) {
    const memberName = (await c.query<{ name: string }>("SELECT name FROM members WHERE workspace_id=$1 AND id=$2", ownerKey(a))).rows[0]?.name ?? a.user.name;
    const scopeMeta = await validateCrmFilingScopeTx(
      c,
      {
        memberId: a.owner,
        memberName,
        role: a.user.role,
        allowAdminAllAccounts: false,
      },
      filingScope,
    );
    return { totalThreads: scopeMeta.coverageScope.threadCount, createdCustomers: 0, matchedCustomers: 0, scopeMeta };
  }
  const threadId = filingScope?.threadId;
  const threadIds = filingScope?.threadIds;
  const count = await c.query(`SELECT count(*)::int n ${intakeScope}
    AND ($3::uuid IS NULL OR t.id=$3)
    AND ($4::uuid[] IS NULL OR t.id=ANY($4::uuid[]))
    AND ($5::uuid[] IS NULL OR w.id=ANY($5::uuid[]))`,
    [...ownerKey(a), threadId ?? null, threadIds ?? null, filingScope?.accountIds ?? null]);
  return { totalThreads: count.rows[0].n, createdCustomers: 0, matchedCustomers: 0 };
}

async function linkScheduledRuns(c: PoolClient, a: Actor) {
  const filter = `${owned} AND trigger='scheduled' AND kind='crm_daily' AND state IN ('waiting_device','leased','retry_wait')
    AND automation_id IS NULL`;
  if (!(await c.query(`SELECT 1 FROM bot_runs WHERE ${filter} LIMIT 1`, ownerKey(a))).rowCount) return;
  const automation = await crmAutomation(c, a);
  if (automation) await c.query(`UPDATE bot_runs SET automation_id=$3 WHERE ${filter}`, [...ownerKey(a), automation.id]);
}

export async function onClaim(c: PoolClient, a: Actor, scheduledId: string | undefined, autoSync: boolean) {
  if (scheduledId) {
    const key = [...ownerKey(a), scheduledId];
    const row = (await c.query(`SELECT automation_id FROM bot_runs WHERE ${owned} AND id=$3 AND intake_stats IS NULL`, key)).rows[0];
    if (row) {
      const automation = await findCrmAutomation(c, a, row.automation_id);
      const accountIds = row.automation_id && !automation ? [] : await crmAccountIds(c, a, automation);
      const autoSyncUnbound = autoSync && !!automation?.auto_sync;
      const scanned = accountIds?.length === 0
        ? { totalThreads: 0, matchedCustomers: 0, createdCustomers: 0 }
        : await scan(c, a, autoSyncUnbound, { scopeMode: "authorized_accounts", accountIds });
      const stats: BotCrmIntakeStats = {
        totalThreads: scanned.totalThreads,
        matchedCustomers: scanned.matchedCustomers,
        createdCustomers: scanned.createdCustomers,
      };
      await leased(c, a, scheduledId);
      if (!(await c.query(`UPDATE bot_runs SET intake_stats=$4,automation_id=coalesce(automation_id,$5),target_account_ids=$6
        WHERE ${owned} AND id=$3 AND intake_stats IS NULL`,
        [...key, { ...stats, autoSyncUnbound }, automation?.id, accountIds && JSON.stringify(accountIds)])).rowCount) conflict();
    }
  }
  await policy(c, a);
  await linkScheduledRuns(c, a);
  await syncAutomationCards(c, a);
}

export async function createRun(c: PoolClient, a: Actor, operationId: string, threadId?: string, companyId?: string,
  autoSyncUnbound = false, automationId?: string,
  scopeOptions?: { scopeMode?: unknown; threadIds?: unknown; accountIds?: unknown }) {
  const kind = companyId ? "order_prefill" : "crm_daily";
  const hasExplicitScope = Boolean(scopeOptions);
  const parsedScope = !companyId && hasExplicitScope
    ? parseCrmFilingRequest({
        scopeMode: scopeOptions?.scopeMode ?? (scopeOptions?.threadIds !== undefined ? "selected_threads" : threadId !== undefined ? "single_thread" : "authorized_accounts"),
        ...(threadId !== undefined ? { threadId } : {}),
        ...(scopeOptions?.threadIds !== undefined ? { threadIds: scopeOptions.threadIds } : {}),
        ...(scopeOptions?.accountIds !== undefined ? { accountIds: scopeOptions.accountIds } : {}),
      })
    : !companyId
      ? parseCrmFilingRequest(
          threadId !== undefined
            ? { scopeMode: "single_thread", threadId }
            : { scopeMode: "authorized_accounts" },
        )
      : undefined;
  const effectiveThreadId = parsedScope?.threadId ?? threadId;
  const effectiveThreadIds = parsedScope?.threadIds;
  const automation = !companyId ? await crmAutomation(c, a, automationId) : undefined;
  const allowed = await crmAccountIds(c, a, automation);
  if (allowed && parsedScope) {
    if (!allowed.length || parsedScope.accountIds?.some(id => !allowed.includes(id))) forbidden();
    if (parsedScope.scopeMode !== "authorized_accounts" && (await c.query(`SELECT 1 FROM chat_threads
      WHERE workspace_id=$1 AND id=ANY($2::uuid[])
      AND NOT (wa_account_id=ANY($3::uuid[])) LIMIT 1`, [workspaceId, effectiveThreadIds ?? [effectiveThreadId], allowed])).rowCount) forbidden();
  }
  const effectiveAccountIds = parsedScope?.accountIds ?? (parsedScope?.scopeMode === "authorized_accounts" ? allowed : undefined);
  const prechecked = effectiveThreadId && !autoSyncUnbound && !hasExplicitScope ? await localSnapshot(c, a.owner, effectiveThreadId) : undefined;
  if (companyId && prechecked) await prefillCurrency(c, companyId, prechecked.customerId);
  const p = await policy(c, a, !autoSyncUnbound && !hasExplicitScope);
  if (autoSyncUnbound || hasExplicitScope) await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
    [JSON.stringify(["bot", ...ownerKey(a), operationId])]);
  if (parsedScope?.scopeMode === "authorized_accounts" && !effectiveAccountIds &&
      !(await c.query("SELECT 1 FROM wa_accounts WHERE workspace_id=$1 AND member_id=$2 AND status='active' LIMIT 1", ownerKey(a))).rowCount) {
    forbidden("当前没有可用的已连接聊天账号，请先在「聊天」页连接账号");
  }
  if (a.device) prove(p, a);
  const slot = "manual/" + operationId;
  const requestHash = hash({
    threadId: effectiveThreadId,
    kind,
    companyId,
    ...(autoSyncUnbound ? { autoSyncUnbound } : {}),
    ...(automationId ? { automationId } : {}),
    ...(hasExplicitScope && parsedScope ? { scopeMode: parsedScope.scopeMode, threadIds: parsedScope.threadIds, accountIds: parsedScope.accountIds } : {}),
  });
  const old = (await c.query(`SELECT id,request_hash,intake_stats-'autoSyncUnbound' AS intake_stats FROM bot_runs WHERE ${owned} AND slot_key=$3`, [...ownerKey(a), slot])).rows[0];
  if (old && old.request_hash !== requestHash) conflict();
  const scanned = !old && !companyId
    ? await scan(c, a, autoSyncUnbound, { ...parsedScope, accountIds: effectiveAccountIds }, hasExplicitScope)
    : undefined;
  const stats: BotCrmIntakeStats | undefined = scanned
    ? { totalThreads: scanned.totalThreads, matchedCustomers: scanned.matchedCustomers, createdCustomers: scanned.createdCustomers }
    : old?.intake_stats;
  const filing = scanned?.filing;
  const resolvedScopeMeta = filing
    ? { authorizedAccounts: filing.authorizedAccounts, coverageScope: filing.coverageScope, filingResults: filing.results }
    : scanned?.scopeMeta;
  if (effectiveThreadId && autoSyncUnbound && !hasExplicitScope) await localSnapshot(c, a.owner, effectiveThreadId);
  if ((autoSyncUnbound || hasExplicitScope) && (await policy(c, a)).version !== p.version) conflict();
  await expirePrefills(c, a);
  const intake = autoSyncUnbound ? { intakeStats: stats } : {};
  const scopeMeta = hasExplicitScope && resolvedScopeMeta ? resolvedScopeMeta : {};
  if (old) return { run: await getRun(c, a, old.id), deduplicated: true, ...intake };
  const id = randomUUID();
  if (companyId) await c.query(`INSERT INTO bot_policies(workspace_id,owner_member_id,kind,attachment_mode)
    VALUES($1,$2,'order_prefill','authorized') ON CONFLICT DO NOTHING`, ownerKey(a));
  await c.query(`INSERT INTO bot_runs(workspace_id,owner_member_id,id,kind,trigger,slot_key,policy_version,
    scheduled_at,state,target_thread_id,operation_id,request_hash,prefill_company_id,prefill_customer_id,prefill_reserved_quote_id,
    automation_id,intake_stats,scope_mode,target_thread_ids,target_account_ids)
    VALUES($1,$2,$3,$9,'manual',$4,$5,clock_timestamp(),'waiting_device',$6,$7,$8,$10,$11,$12,$13,$14,$15,$16,$17)`,
    [...ownerKey(a), id, slot, p.version, effectiveThreadId ?? null, operationId, requestHash, kind, companyId,
      companyId && prechecked ? prechecked.customerId : null, companyId ? randomUUID() : null, automation?.id,
      stats && { ...stats, autoSyncUnbound }, parsedScope?.scopeMode ?? null,
      effectiveThreadIds ? JSON.stringify(effectiveThreadIds) : null,
      effectiveAccountIds ? JSON.stringify(effectiveAccountIds) : null]);
  return { run: await getRun(c, a, id), deduplicated: false, ...intake, ...scopeMeta };
}

async function business(c: PoolClient, a: Actor, threadId: string, allowUnavailable = false, committing = false) {
  const s = await localSnapshot(c, a.owner, threadId);
  const customer = await c.query<{ item: Customer }>(`SELECT item FROM
    (SELECT data FROM workspace_state WHERE workspace_id=$1 ${committing ? "FOR UPDATE" : "FOR SHARE"}) w,
    jsonb_array_elements(w.data->'customers') item WHERE item->>'id'=$2 AND item->>'disabled' IS DISTINCT FROM 'true'`,
    [workspaceId, s.customerId]);
  if (!customer.rowCount) {
    if (allowUnavailable) return { s, tags: [] as Awaited<ReturnType<typeof catalog>>, customerActive: false };
    conflict();
  }
  const tags = await catalog(c, s.customerId, true);
  return { s, tags, customerActive: true, customer: customer.rows[0].item };
}

const active = "status IN ('reserved','prepared','running')";
const jobScope = `${owned} AND run_id=$3 AND id=$4 AND actor_id=$2::uuid::text AND extractor_version='crm-local-v2'`;
async function jobState(c: PoolClient, a: Actor, id: string, jobId: string, committing = false) {
  const key = [...ownerKey(a), id, jobId];
  const locator = (await c.query(`SELECT thread_id FROM crm_extraction_jobs WHERE ${jobScope}`, key)).rows[0];
  if (!locator) missing();
  const { s, tags, customer } = await business(c, a, locator.thread_id, false, committing);
  const { p, run } = await leased(c, a, id);
  const job = (await c.query(`SELECT *,expires_at>clock_timestamp() AS valid FROM crm_extraction_jobs
    WHERE ${jobScope} FOR UPDATE`, key)).rows[0];
  if (run.kind !== "crm_daily" || !job || job.run_generation !== a.generation ||
      job.account_id !== s.accountId || job.customer_id !== s.customerId || job.input_digest !== s.contentDigest ||
      Number(job.source_rev) !== s.sourceRev || Number(job.acl_epoch) !== s.aclEpoch || Number(job.binding_epoch) !== s.bindingEpoch) conflict();
  if (!job.valid) expired();
  return { key, job, s, tags, p, run, customer };
}

type Manifest = { attachments: boolean; notes: string[]; cached: number[]; catalogDigest: string; payloadHash: string; evidenceVersion: string };
type State = Awaited<ReturnType<typeof jobState>>;
async function restore(c: PoolClient, { job, s, tags, p, run }: State) {
  const manifest: Manifest = job.manifest;
  if (!manifest || manifest.catalogDigest !== hash(tags)) conflict();
  const excerpts: string[] = [];
  for (const index of manifest.cached) {
    const media = s.media[index];
    if (!media) conflict();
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

async function prepare(a: Actor, id: string, jobId: string, s: LocalSnapshot) {
  const { excerpts, notes, cached } = await parseLocalDocuments(a.user, s.customerId, s.media);
  return transaction(a, async c => {
    const state = await jobState(c, a, id, jobId);
    const { job, tags, p, key } = state;
    if (job.status !== "reserved" || job.input_digest !== s.contentDigest) conflict();
    s.uncoveredScope.push(...notes);
    const payload = modelInput(s, excerpts, tags);
    const manifest: Manifest = { attachments: true, notes, cached, catalogDigest: hash(tags), payloadHash: hash(payload), evidenceVersion: s.evidenceVersion };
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
async function candidates(c: PoolClient, a: Actor, id: string, automationId: string | null) {
  const automation = await findCrmAutomation(c, a, automationId ?? undefined);
  if (automationId && !automation) return [];
  const allowed = await crmAccountIds(c, a, automation);
  if (allowed?.length === 0) return [];
  const result = await c.query<{id:string}>(`SELECT t.id FROM bot_runs r
    JOIN wa_accounts w ON w.workspace_id=r.workspace_id AND w.member_id=r.owner_member_id AND w.status='active'
    JOIN chat_threads t ON t.workspace_id=r.workspace_id AND t.wa_account_id=w.id
    WHERE r.workspace_id=$1 AND r.owner_member_id=$2 AND r.id=$3 AND NOT t.is_group AND t.customer_id IS NOT NULL
    AND t.peer_jid NOT LIKE '%@broadcast'
    AND ($5::uuid[] IS NULL OR w.id=ANY($5::uuid[]))
    AND (r.target_account_ids IS NULL OR w.id=ANY(ARRAY(SELECT jsonb_array_elements_text(r.target_account_ids)::uuid)))
    AND EXISTS (
      SELECT 1 FROM workspace_state ws,
      LATERAL jsonb_array_elements(ws.data->'customers') cust
      WHERE ws.workspace_id=r.workspace_id AND cust->>'id'=t.customer_id AND cust->>'disabled' IS DISTINCT FROM 'true'
    )
    AND (r.target_thread_id=t.id
      OR (r.target_thread_ids IS NOT NULL AND t.id=ANY(ARRAY(SELECT jsonb_array_elements_text(r.target_thread_ids)::uuid))
        AND NOT (coalesce(r.skipped_thread_ids,'[]'::jsonb) ? t.id::text)
        AND (t.retry_at IS NULL OR t.retry_at<=clock_timestamp())
        AND NOT EXISTS (SELECT 1 FROM crm_extraction_jobs j WHERE j.workspace_id=$1 AND j.owner_member_id=$2
          AND j.run_id=r.id AND j.thread_id=t.id AND j.status IN ('completed','skipped_up_to_date','failed')))
      OR (r.target_thread_id IS NULL AND r.target_thread_ids IS NULL AND t.dirty_since IS NOT NULL AND t.dirty_since<=r.cutoff_at
      AND (t.retry_at IS NULL OR t.retry_at<=clock_timestamp())
      AND NOT EXISTS (SELECT 1 FROM crm_extraction_jobs j WHERE j.workspace_id=$1 AND j.owner_member_id=$2
        AND j.thread_id=t.id AND j.status='failed' AND j.reason='unknown_execution' AND j.source_rev=t.source_rev
        AND r.trigger='scheduled')))
    ORDER BY t.dirty_since,t.id LIMIT $4`, [...ownerKey(a), id, BOT_MAX_BATCH_CANDIDATES + 1, allowed ?? null]);
  return result.rows;
}

async function reserveStep(c: PoolClient, a: Actor, id: string, operationId: string, expectedStep: number) {
  const key = [...ownerKey(a), id];
  const before = (await c.query(`SELECT kind,automation_id,step_seq,last_step_receipt,target_thread_id,completed_count,skipped_count,terminal_reason FROM bot_runs WHERE ${owned} AND id=$3`, key)).rows[0];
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
  const available = await candidates(c, a, id, before.automation_id);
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
    await syncAutomationCards(c, a);
    return {};
  }
  const { s, customerActive } = source;
  if (!customerActive) {
    const response = { status: "skipped" as const, reason: "scope_changed" as const, stepSeq, threadId: s.threadId };
    await c.query("UPDATE chat_threads SET retry_at=clock_timestamp()+interval '10 minutes' WHERE workspace_id=$1 AND id=$2",
      [workspaceId, s.threadId]);
    await c.query(`UPDATE bot_runs SET step_seq=$4,last_step_receipt=$5,skipped_count=skipped_count+1,
      skipped_thread_ids=CASE WHEN target_thread_ids IS NOT NULL AND NOT (coalesce(skipped_thread_ids,'[]'::jsonb) ? $8)
        THEN coalesce(skipped_thread_ids,'[]'::jsonb) || to_jsonb($8::text) ELSE skipped_thread_ids END,
      terminal_reason=$6,remaining_count=$7,updated_at=now() WHERE ${owned} AND id=$3`,
      [...key, stepSeq, { operationId, requestHash, response }, "scope_changed", Math.max(0, available.length - 1), s.threadId]);
    return { response };
  }
  const watermark = await c.query(`SELECT 1 FROM crm_extraction_watermarks w JOIN crm_extraction_jobs j
    ON j.workspace_id=w.workspace_id AND j.id=w.last_job_id AND j.status='completed' AND j.owner_member_id=$2
    WHERE w.workspace_id=$1 AND w.wa_account_id=$3 AND w.thread_id=$4 AND w.extractor_version=$5
    AND w.content_digest=$6 AND w.binding_generation=$7 AND j.binding_epoch=$8 AND j.acl_epoch=$9
    AND (NOT $11 OR j.manifest->>'autoApplied'='true')
    AND (j.manifest->>'attachments'='true' OR NOT $10)`, [...ownerKey(a), s.accountId, s.threadId,
    BOT_LOCAL_EXTRACTOR_VERSION, s.contentDigest, s.bindingGeneration, s.bindingEpoch, s.aclEpoch,
    s.media.length > 0, source.customer?.note === autoNote]);
  const reason = watermark.rowCount ? "up_to_date" : !s.messages.some(m => m.body.trim()) && !s.media.length
    ? "no_valid_messages" : await canReserve(c, a.user, s, run.trigger === "scheduled" ? p.dailyCap : undefined);
  if (reason) {
    const response = { status: "skipped", reason, stepSeq, threadId: s.threadId };
    if (reason === "no_valid_messages" || reason === "up_to_date") await clearDirty(c, s);
    else if (reason === "busy") await c.query("UPDATE chat_threads SET retry_at=clock_timestamp()+interval '30 seconds' WHERE workspace_id=$1 AND id=$2", [workspaceId, s.threadId]);
    await c.query(`UPDATE bot_runs SET step_seq=$4,last_step_receipt=$5,skipped_count=skipped_count+1,
      skipped_thread_ids=CASE WHEN target_thread_ids IS NOT NULL AND NOT (coalesce(skipped_thread_ids,'[]'::jsonb) ? $8)
        THEN coalesce(skipped_thread_ids,'[]'::jsonb) || to_jsonb($8::text) ELSE skipped_thread_ids END,
      terminal_reason=$6,remaining_count=$7,updated_at=now() WHERE ${owned} AND id=$3`,
      [...key, stepSeq, { operationId, requestHash, response }, reason, available.length - 1, s.threadId]);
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
  return { jobId, s };
}

export async function context(a: Actor, id: string, op: string, step: number): Promise<BotExtractContextResponse | undefined> {
  const result = preparation.run(async () => {
    const next = await transaction(a, c => reserveStep(c, a, id, op, step));
    if (!next.jobId) return next.response;
    try {
      return await prepare(a, id, next.jobId, next.s);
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

const BATCH_MAX_BYTES = 64000;

async function reserveBatch(c: PoolClient, a: Actor, id: string, operationId: string, expectedStep: number, maxItems: number) {
  const key = [...ownerKey(a), id];
  const before = (await c.query(`SELECT kind,automation_id,step_seq,last_step_receipt,target_thread_id,completed_count,skipped_count,terminal_reason FROM bot_runs WHERE ${owned} AND id=$3`, key)).rows[0];
  if (!before || before.kind !== "crm_daily") missing();
  const requestHash = hash({ id, expectedStep, generation: a.generation, batch: true, maxItems });
  if (before.step_seq !== expectedStep) {
    const last = before.last_step_receipt;
    if (last?.operationId !== operationId || last.requestHash !== requestHash) conflict();
    if (last.done) {
      await leased(c, a, id, true);
      return { done: true as const };
    }
    conflict();
  }
  const available = await candidates(c, a, id, before.automation_id);
  const { run, p } = await leased(c, a, id);
  if (run.step_seq !== expectedStep || run.last_step_receipt?.operationId === operationId) conflict();
  if ((await c.query(`SELECT 1 FROM crm_extraction_jobs WHERE workspace_id=$1 AND actor_id=$2::uuid::text
    AND (operation_id=$4 OR (run_id=$3 AND ${active}))`, [...key, operationId])).rowCount) conflict();
  const stepSeq = expectedStep + 1;
  let handled = Number(before.completed_count) + Number(before.skipped_count);
  let skippedInCall = 0;
  const skippedIdsInCall: string[] = [];
  let terminalReason = before.terminal_reason || "";
  let totalBytes = 0;
  const reserved: Array<{ jobId: string; operationId: string; s: LocalSnapshot }> = [];
  const cap = Math.max(1, Math.min(maxItems, 10));

  for (const row of available) {
    if (reserved.length >= cap) break;
    if (terminalReason === "quota_exhausted" || handled >= BOT_MAX_BATCH_CANDIDATES) break;
    if (before.target_thread_id && handled > 0) break;
    const source = await business(c, a, row.id, !before.target_thread_id);
    const { s, customerActive } = source;
    if (!customerActive) {
      await c.query("UPDATE chat_threads SET retry_at=clock_timestamp()+interval '10 minutes' WHERE workspace_id=$1 AND id=$2",
        [workspaceId, s.threadId]);
      skippedInCall++;
      skippedIdsInCall.push(s.threadId);
      handled++;
      terminalReason = "scope_changed";
      continue;
    }
    const watermark = await c.query(`SELECT 1 FROM crm_extraction_watermarks w JOIN crm_extraction_jobs j
      ON j.workspace_id=w.workspace_id AND j.id=w.last_job_id AND j.status='completed' AND j.owner_member_id=$2
      WHERE w.workspace_id=$1 AND w.wa_account_id=$3 AND w.thread_id=$4 AND w.extractor_version=$5
      AND w.content_digest=$6 AND w.binding_generation=$7 AND j.binding_epoch=$8 AND j.acl_epoch=$9
      AND (NOT $11 OR j.manifest->>'autoApplied'='true')
      AND (j.manifest->>'attachments'='true' OR NOT $10)`, [...ownerKey(a), s.accountId, s.threadId,
      BOT_LOCAL_EXTRACTOR_VERSION, s.contentDigest, s.bindingGeneration, s.bindingEpoch, s.aclEpoch,
      s.media.length > 0, source.customer?.note === autoNote]);
    const reason = watermark.rowCount ? "up_to_date" : !s.messages.some(m => m.body.trim()) && !s.media.length
      ? "no_valid_messages" : await canReserve(c, a.user, s, run.trigger === "scheduled" ? p.dailyCap : undefined);
    if (reason) {
      if (reason === "no_valid_messages" || reason === "up_to_date") await clearDirty(c, s);
      else if (reason === "busy") await c.query("UPDATE chat_threads SET retry_at=clock_timestamp()+interval '30 seconds' WHERE workspace_id=$1 AND id=$2", [workspaceId, s.threadId]);
      skippedInCall++;
      skippedIdsInCall.push(s.threadId);
      handled++;
      terminalReason = reason;
      if (reason === "quota_exhausted") break;
      continue;
    }
    const estBytes = s.messages.reduce((sum, m) => sum + Buffer.byteLength(m.body) + 80, 200);
    if (reserved.length > 0 && totalBytes + estBytes > BATCH_MAX_BYTES) break;
    totalBytes += estBytes;
    const jobId = randomUUID();
    const itemOp = `${operationId}:${reserved.length}`;
    await c.query(`INSERT INTO crm_extraction_jobs(workspace_id,owner_member_id,run_id,id,actor_id,run_generation,
      account_id,thread_id,customer_id,acl_epoch,binding_epoch,source_rev,binding_generation,extractor_version,
      input_digest,operation_id,request_hash,origin,status,expires_at)
      VALUES($1,$2,$3,$4,$2::uuid::text,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,'reserved',clock_timestamp()+interval '8 minutes')`,
      [...key, jobId, a.generation, s.accountId, s.threadId, s.customerId, s.aclEpoch, s.bindingEpoch, s.sourceRev,
        s.bindingGeneration, BOT_LOCAL_EXTRACTOR_VERSION, s.contentDigest, itemOp, requestHash,
        run.trigger === "scheduled" ? "desktop_scheduled" : "desktop_manual"]);
    reserved.push({ jobId, operationId: itemOp, s });
    handled++;
  }

  const remainingAfterSkip = Math.max(0, available.length - skippedInCall);
  const skippedJson = JSON.stringify(skippedIdsInCall);
  const mergeSkippedSql = (param: number) =>
    `skipped_thread_ids=CASE WHEN target_thread_ids IS NOT NULL AND jsonb_array_length($${param}::jsonb)>0
      THEN coalesce(skipped_thread_ids,'[]'::jsonb) || $${param}::jsonb ELSE skipped_thread_ids END`;
  if (!reserved.length) {
    if (skippedInCall > 0 && available.length > skippedInCall && terminalReason !== "quota_exhausted" && handled < BOT_MAX_BATCH_CANDIDATES) {
      await c.query(`UPDATE bot_runs SET step_seq=$4,last_step_receipt=$5,skipped_count=skipped_count+$6,
        ${mergeSkippedSql(9)},terminal_reason=$7,remaining_count=$8,updated_at=now() WHERE ${owned} AND id=$3`,
        [...key, stepSeq, { operationId, requestHash, skipped: skippedInCall }, skippedInCall, terminalReason, remainingAfterSkip, skippedJson]);
      return { skipped: true as const, stepSeq, remainingCount: remainingAfterSkip, completedCount: Number(before.completed_count) };
    }
    if (run.target_thread_id && !expectedStep && !skippedInCall) conflict();
    const remaining = run.target_thread_id && run.completed_count ? 0 : remainingAfterSkip;
    const state = terminalReason === "quota_exhausted" || terminalReason === "busy" ? "needs_review" :
      run.completed_count ? "completed" : "skipped_no_change";
    await c.query(`UPDATE bot_runs SET state=$4,completed_at=clock_timestamp(),skipped_count=skipped_count+$5,
      ${mergeSkippedSql(10)},terminal_reason=$6,remaining_count=$7,step_seq=$8,last_step_receipt=$9,updated_at=now() WHERE ${owned} AND id=$3`,
      [...key, state, skippedInCall, terminalReason, remaining, stepSeq, { operationId, requestHash, done: true }, skippedJson]);
    await syncAutomationCards(c, a);
    return { done: true as const };
  }

  await c.query(`UPDATE bot_runs SET step_seq=$4,last_step_receipt=$5,skipped_count=skipped_count+$6,
    ${mergeSkippedSql(8)},remaining_count=$7,terminal_reason='',updated_at=now() WHERE ${owned} AND id=$3`,
    [...key, stepSeq, { operationId, requestHash, batchSize: reserved.length }, skippedInCall, remainingAfterSkip, skippedJson]);
  return {
    stepSeq,
    remainingCount: remainingAfterSkip,
    completedCount: Number(before.completed_count),
    reserved,
  };
}

export async function contextBatch(a: Actor, id: string, op: string, step: number, maxItems = 8) {
  return preparation.run(async () => {
    const batch = await transaction(a, c => reserveBatch(c, a, id, op, step, maxItems));
    if ("done" in batch && batch.done) return undefined;
    if ("skipped" in batch && batch.skipped) {
      return { status: "skipped" as const, stepSeq: batch.stepSeq, completedCount: batch.completedCount, remainingCount: batch.remainingCount };
    }
    const items: Array<{
      jobId: string;
      operationId: string;
      threadId: string;
      customerId: string;
      accountId: string;
      expiresAt: string;
      contextDigest: string;
      payload: ReturnType<typeof modelInput>;
      uncoveredScope: string[];
    }> = [];
    for (const entry of batch.reserved) {
      try {
        const prepared = await prepare(a, id, entry.jobId, entry.s);
        await start(a, id, entry.jobId);
        items.push({
          jobId: prepared.jobId,
          operationId: entry.operationId,
          threadId: prepared.threadId,
          customerId: prepared.customerId,
          accountId: prepared.accountId,
          expiresAt: prepared.expiresAt,
          contextDigest: prepared.contextDigest,
          payload: prepared.payload,
          uncoveredScope: prepared.uncoveredScope,
        });
      } catch {
        await transaction(a, async c => {
          await c.query(`SELECT 1 FROM wa_accounts WHERE workspace_id=$1 AND id=$2 AND member_id=$3 FOR SHARE`,
            [workspaceId, entry.s.accountId, a.owner]);
          await c.query(`UPDATE chat_threads SET retry_at=clock_timestamp()+interval '2 minutes'
            WHERE workspace_id=$1 AND wa_account_id=$2 AND id=$3`,
            [workspaceId, entry.s.accountId, entry.s.threadId]);
          await c.query(`UPDATE crm_extraction_jobs SET status='failed',reason='preparation_failed',completed_at=clock_timestamp()
            WHERE ${jobScope} AND run_generation=$5 AND status IN ('reserved','prepared')`, [...ownerKey(a), id, entry.jobId, a.generation]);
        }).catch(() => {});
      }
    }
    if (!items.length) {
      return { status: "skipped" as const, stepSeq: batch.stepSeq, completedCount: batch.completedCount, remainingCount: batch.remainingCount };
    }
    return {
      status: "ready" as const,
      stepSeq: batch.stepSeq,
      completedCount: batch.completedCount,
      remainingCount: batch.remainingCount,
      totalCount: batch.completedCount + batch.remainingCount,
      schemaVersion: BOT_SCHEMA_VERSION,
      items,
    };
  });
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

async function acceptCrmTags(c: PoolClient, a: Actor, jobId: string, s: LocalSnapshot) {
  const pending = await c.query<{ id: string; tag_id: string; dimension: CrmTagDimension }>(`SELECT x.id,x.tag_id,t.dimension
    FROM crm_ai_suggestions x JOIN crm_tag_catalog t ON t.workspace_id=x.workspace_id AND t.id=x.tag_id
    WHERE x.workspace_id=$1 AND x.entity_type='customer' AND x.entity_id=$2 AND x.source_job_id=$3
      AND x.status='pending' AND NOT t.disabled ORDER BY x.tag_id FOR UPDATE OF x`, [workspaceId, s.customerId, jobId]);
  const accepted: string[] = [];
  const addedTagIds: string[] = [];
  for (const tag of pending.rows) {
    const link = await c.query(`INSERT INTO crm_tag_links(workspace_id,entity_type,entity_id,tag_id,source,acceptance,evidence_version)
      SELECT $1,'customer',$2,$3,'ai','confirmed',$4 WHERE $5::boolean OR NOT EXISTS (
        SELECT 1 FROM crm_tag_links l JOIN crm_tag_catalog t ON t.workspace_id=l.workspace_id AND t.id=l.tag_id
        WHERE l.workspace_id=$1 AND l.entity_type='customer' AND l.entity_id=$2 AND l.acceptance='confirmed' AND t.dimension=$6)
      ON CONFLICT (workspace_id,entity_type,entity_id,tag_id) DO UPDATE
        SET acceptance='confirmed',evidence_version=excluded.evidence_version
        WHERE crm_tag_links.source='ai' AND crm_tag_links.acceptance='suggested'`,
      [workspaceId, s.customerId, tag.tag_id, s.evidenceVersion, CRM_TAG_CARDINALITY[tag.dimension] === "multi", tag.dimension]);
    if (link.rowCount) {
      accepted.push(tag.id);
      addedTagIds.push(tag.tag_id);
    }
  }
  if (accepted.length) await c.query(`UPDATE crm_ai_suggestions SET status='accepted',decided_at=now(),decided_by=$3,
    payload=payload || '{"autoApplied":true}'::jsonb
    WHERE workspace_id=$1 AND id=ANY($2) AND status='pending'`, [workspaceId, accepted, a.owner]);
  return addedTagIds;
}

async function renameCustomer(c: PoolClient, data: Data, customerId: string, name: string) {
  const validated = validateData({ ...data, customers: data.customers?.map(item => item.id === customerId ?
    updateCustomer(item, { name }) : item) });
  await c.query("UPDATE workspace_state SET revision=revision+1,data=data||$2::jsonb WHERE workspace_id=$1",
    [workspaceId, { customers: validated.customers }]);
}

const profileKeys = ["cityPort","needs","cycle","nextAction","nextFollowup","tier","latestSummary"] as const;
type ProfileKey = typeof profileKeys[number];
type AiUndo = {
  beforeProfilePatch: Partial<Record<ProfileKey, string | null>>;
  profilePatch: Partial<CrmProfile>;
  opportunityId?: string;
  opportunityVersion?: number;
  profileVersion: number;
  beforeStage: CrmOpportunity["stage"] | null;
  nextStage: CrmOpportunity["stage"] | null;
  beforeOpportunityTitle: string | null;
  beforeCustomerName: string | null;
  nextCustomerName: string | null;
  addedTagIds: string[];
  summaryEventId: string | null;
  appliedFields: string[];
  appliedAt: string;
  undoneAt: string | null;
};

async function applyCrm(c: PoolClient, a: Actor, customer: Customer, jobId: string, s: LocalSnapshot,
  result: ReturnType<typeof normalizeResult>) {
  const { customerId, evidenceVersion } = s;
  const { profileHints, tierHint, customerNameHint, stageHint, followupDraft } = result;
  const data = await customerData(c, false);
  const { catalog: tagCatalog } = await catalogState(c, " FOR SHARE");
  if (customer.crm && !(await c.query("SELECT 1 FROM crm_profiles WHERE workspace_id=$1 AND customer_id=$2",
    [workspaceId, customerId])).rowCount) {
    await initialize(c, migrateLegacyCrm(data, { catalog: tagCatalog }), new Set([customerId]));
  } else {
    await ensureCards(c, a, [customer]);
  }
  const { profiles: [profile], opportunities } = await readEntities(c, new Set([customerId]));
  const primary = opportunities.find(o => o.isPrimary);
  const edited = Boolean(customer.crm?.localCrmEdited) || Boolean((await c.query(`SELECT 1 FROM crm_events
    WHERE workspace_id=$1 AND customer_id=$2 AND actor IS NOT NULL AND kind IN ('followup','stage_change','tier_change')
    LIMIT 1`, [workspaceId, customerId])).rowCount);
  const addedTagIds = await acceptCrmTags(c, a, jobId, s);
  const plan = planEmptyFieldFill({
    customer,
    profile,
    primaryOpp: primary,
    confirmedTagLinks: [],
    catalog: tagCatalog,
    humanEdited: edited,
    hints: { profileHints, tierHint, customerNameHint, stageHint, followupDraft },
    allCustomers: data.customers ?? [],
  });

  // Only replace a nonempty value when it is still the last value written by AI.
  const prior = await c.query<{ key: ProfileKey; value: string }>(`SELECT DISTINCT ON (p.key) p.key,p.value
    FROM crm_extraction_jobs j, LATERAL jsonb_each_text(j.manifest#>'{aiUndo,profilePatch}') p
    WHERE j.workspace_id=$1 AND j.customer_id=$2 AND j.manifest#>>'{aiUndo,undoneAt}' IS NULL
    ORDER BY p.key,j.completed_at DESC`, [workspaceId, customerId]);
  const hints = { ...profileHints, tier: tierHint, latestSummary: followupDraft?.summary };
  for (const { key, value } of prior.rows) {
    if (profile[key] === value && hints[key] && hints[key] !== value) {
      Object.assign(plan.profilePatch, { [key]: hints[key] });
    }
  }
  if (!edited && !plan.nextStage && primary?.status === "open" && stageHint && stageHint > primary.stage) {
    const previous = (await c.query<{ undo: AiUndo }>(`SELECT manifest->'aiUndo' AS undo FROM crm_extraction_jobs
      WHERE workspace_id=$1 AND customer_id=$2 AND manifest#>>'{aiUndo,undoneAt}' IS NULL
        AND manifest#>>'{aiUndo,nextStage}' IS NOT NULL ORDER BY completed_at DESC LIMIT 1`,
      [workspaceId, customerId])).rows[0]?.undo;
    if (previous?.opportunityId === primary.id && previous.opportunityVersion === primary.version &&
        previous.profileVersion === profile.version && previous.nextStage === primary.stage) plan.nextStage = stageHint;
  }
  const changed = profileKeys.filter(key => plan.profilePatch[key] !== undefined);
  const undo: AiUndo = {
    beforeProfilePatch: Object.fromEntries(changed.map(key => [key, profile[key] ?? null])),
    profilePatch: plan.profilePatch, profileVersion: profile.version + Number(addedTagIds.length + changed.length > 0),
    opportunityId: primary?.id, opportunityVersion: primary && primary.version + 1,
    beforeStage: plan.nextStage && primary ? primary.stage : null, nextStage: plan.nextStage,
    beforeOpportunityTitle: plan.nextOpportunityTitle && primary ? primary.title : null,
    beforeCustomerName: plan.nextCustomerName ? customer.name : null, nextCustomerName: plan.nextCustomerName,
    addedTagIds, summaryEventId: null, appliedFields: [], appliedAt: new Date().toISOString(), undoneAt: null,
  };
  if (addedTagIds.length) undo.appliedFields.push("意向标签");
  if (changed.some(key => ["cityPort","cycle","needs"].includes(key))) undo.appliedFields.push("客户画像");
  if (plan.profilePatch.nextAction || plan.profilePatch.nextFollowup) undo.appliedFields.push("跟进计划");
  if (plan.profilePatch.tier) undo.appliedFields.push("客户档位");
  if (plan.nextStage) undo.appliedFields.push("商机阶段");
  if (undo.profileVersion !== profile.version) {
    await saveProfile(c, { ...profile, ...plan.profilePatch, version: undo.profileVersion });
  }

  if (plan.nextCustomerName) {
    await renameCustomer(c, data, customerId, plan.nextCustomerName);
    undo.appliedFields.push("客户名称");
  }
  if (primary && (plan.nextStage || plan.nextOpportunityTitle)) {
    await saveOpportunity(c, {
      ...primary,
      stage: plan.nextStage ?? primary.stage,
      title: plan.nextOpportunityTitle ?? primary.title,
      version: primary.version + 1,
    });
  }
  // The shared timeline contains the summary only. Source references stay in the account-scoped job.
  if (plan.summaryEvent) {
    const event = await c.query(`INSERT INTO crm_events(workspace_id,id,customer_id,kind,actor,occurred_at,
    op_id,visibility,summary,detail) VALUES ($1,$2,$3,'chat_summary','CRM 助手',now(),$4,'workspace_shared',$5,$6)
    ON CONFLICT DO NOTHING RETURNING id`, [workspaceId, "bot-summary:" + customerId + ":" + evidenceVersion, customerId, jobId,
      plan.summaryEvent.summary, plan.summaryEvent.detail]);
    undo.summaryEventId = event.rows[0]?.id ?? null;
  }
  if (undo.summaryEventId || plan.profilePatch.latestSummary) undo.appliedFields.push("聊天摘要");
  return undo;
}

export async function commit(a: Actor, id: string, jobId: string, op: string, digest: string, raw: unknown) {
  return submissions.run(() => transaction(a, async c => {
    const state = await jobState(c, a, id, jobId, true);
    const { s, job, key, tags, customer } = state;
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
    if (!customer || customer.disabled) conflict();
    const undo = await applyCrm(c, a, customer, jobId, s, normalized);
    const actionableCount = count - undo.addedTagIds.length;
    const receipt = { jobId, resultVersion: s.evidenceVersion, actionableCount, committedAt: new Date().toISOString() };
    const written = await c.query(`UPDATE crm_extraction_jobs j SET result_hash=$5,receipt=$6,
      manifest=manifest || jsonb_build_object('evidence',$7::jsonb,'autoApplied',true) || $13::jsonb
      WHERE ${jobScope} AND status='completed' AND result_hash IS NULL AND run_generation=$8 AND context_digest=$9
      AND account_id=$10 AND thread_id=$11 AND expires_at>clock_timestamp() AND EXISTS (
        SELECT 1 FROM bot_runs r WHERE r.workspace_id=$1 AND r.owner_member_id=$2 AND r.id=$3 AND r.state='leased'
        AND r.lease_generation=$8 AND r.lease_hash=$12 AND r.lease_until>clock_timestamp())`,
      [...key, resultHash, receipt, JSON.stringify(normalized.evidence), a.generation, digest, s.accountId, s.threadId, a.lease,
        undo.appliedFields.length ? { aiUndo: undo } : {}]);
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

const visibleUpdates = `FROM crm_extraction_jobs j
  JOIN wa_accounts a ON a.workspace_id=j.workspace_id AND a.id=j.account_id AND a.member_id=$2
  JOIN chat_threads t ON t.workspace_id=j.workspace_id AND t.wa_account_id=a.id AND t.id=j.thread_id
  JOIN workspace_state w ON w.workspace_id=j.workspace_id
  JOIN LATERAL jsonb_array_elements(w.data->'customers') customer ON customer->>'id'=j.customer_id
  WHERE j.workspace_id=$1 AND j.owner_member_id=$2 AND j.status='completed' AND j.manifest ? 'aiUndo'
    AND a.status='active' AND j.acl_epoch=a.acl_epoch AND j.binding_epoch=t.binding_epoch
    AND t.customer_id=j.customer_id AND NOT t.is_group AND customer->>'disabled' IS DISTINCT FROM 'true'`;

// Undo overlapping writes newest first so undoing a later job cannot resurrect an earlier undo.
const canUndo = `j.manifest#>>'{aiUndo,undoneAt}' IS NULL AND NOT EXISTS (
  SELECT 1 FROM crm_extraction_jobs newer WHERE newer.workspace_id=j.workspace_id
    AND newer.customer_id=j.customer_id AND newer.completed_at>j.completed_at
    AND newer.manifest ? 'aiUndo' AND newer.manifest#>>'{aiUndo,undoneAt}' IS NULL AND (
      newer.manifest#>'{aiUndo,profilePatch}' ?| ARRAY(SELECT jsonb_object_keys(j.manifest#>'{aiUndo,profilePatch}'))
      OR (j.manifest#>>'{aiUndo,nextStage}' IS NOT NULL AND newer.manifest#>>'{aiUndo,nextStage}' IS NOT NULL)
    ))`;

export async function crmUpdates(c: PoolClient, a: Actor, customerId: string | null, limit: number) {
  const { rows } = await c.query(`SELECT j.id AS "jobId",j.customer_id AS "customerId",customer->>'name' AS "customerName",
    j.manifest#>'{aiUndo,appliedFields}' AS "appliedFields",coalesce(j.summary_draft->>'summary','') AS summary,
    j.manifest#>>'{aiUndo,appliedAt}' AS "appliedAt",j.manifest#>>'{aiUndo,undoneAt}' AS "undoneAt",
    ${canUndo} AS "canUndo"
    ${visibleUpdates} AND ($3::text IS NULL OR j.customer_id=$3)
    ORDER BY j.completed_at DESC,j.id LIMIT $4`, [...ownerKey(a), customerId, limit]);
  return { items: rows };
}

export async function undoCrmUpdate(c: PoolClient, a: Actor, jobId: string) {
  const args = [...ownerKey(a), jobId];
  if (!(await c.query(`SELECT 1 ${visibleUpdates} AND j.id=$3 FOR SHARE OF a,t`, args)).rowCount) forbidden();
  const data = await customerData(c, true);
  const row = (await c.query<{ customer_id: string; undo: AiUndo; evidence: string; allowed: boolean }>(`SELECT j.customer_id,
    ${canUndo} AS allowed,
    j.manifest->'aiUndo' AS undo,j.manifest->>'evidenceVersion' AS evidence
    ${visibleUpdates} AND j.id=$3 FOR UPDATE OF j`, args)).rows[0];
  if (!row) forbidden();
  const { customer_id: customerId, undo } = row;
  const { profiles: [profile], opportunities } = await readEntities(c, new Set([customerId]));
  if (!profile) conflict();
  if (!undo.undoneAt) {
    if (!row.allowed) conflict();
    // Preserve edits made after this job, even when only one field changed.
    for (const key of profileKeys) {
      if (key in undo.beforeProfilePatch && profile[key] === undo.profilePatch[key]) {
        Object.assign(profile, { [key]: undo.beforeProfilePatch[key] ?? undefined });
      }
    }
    const primary = opportunities.find(o => o.id === undo.opportunityId && o.isPrimary);
    if (primary) {
      const stage = primary.status === "open" && primary.stage === undo.nextStage ? undo.beforeStage : null;
      const title = primary.title === undo.nextCustomerName ? undo.beforeOpportunityTitle : null;
      if (stage || title) await saveOpportunity(c, { ...primary, stage: stage ?? primary.stage,
        title: title ?? primary.title, version: primary.version + 1 });
    }
    const customer = data.customers?.find(item => item.id === customerId);
    if (undo.beforeCustomerName && customer?.name === undo.nextCustomerName) {
      await renameCustomer(c, data, customerId, undo.beforeCustomerName);
    }
    await c.query(`DELETE FROM crm_tag_links WHERE workspace_id=$1 AND entity_type='customer' AND entity_id=$2
      AND tag_id=ANY($3) AND source='ai' AND evidence_version=$4`, [workspaceId, customerId, undo.addedTagIds, row.evidence]);
    if (undo.summaryEventId) await c.query(`DELETE FROM crm_events WHERE workspace_id=$1 AND customer_id=$2
      AND id=$3 AND op_id=$4 AND kind='chat_summary'`, [workspaceId, customerId, undo.summaryEventId, jobId]);
    profile.version++;
    await saveProfile(c, profile);
    undo.undoneAt = new Date().toISOString();
    await c.query(`UPDATE crm_extraction_jobs SET manifest=jsonb_set(manifest,'{aiUndo,undoneAt}',to_jsonb($4::text))
      WHERE workspace_id=$1 AND owner_member_id=$2 AND id=$3`, [...args, undo.undoneAt]);
  }
  return { jobId, customerId, version: profile.version, summary: "已撤销 AI 更新，保留了后续修改", undoneAt: undo.undoneAt };
}

export const reviewQuery = `WITH eligible AS (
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
      AND j.manifest->>'autoApplied' IS DISTINCT FROM 'true'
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

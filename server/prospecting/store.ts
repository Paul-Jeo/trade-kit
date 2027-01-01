import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { changeExclusion, classify, computeFollowupSchedule, type followupStop, identityKeys, mapsSearch, reconcile, switchHs } from '../../src/prospect-rules.ts';
import type { MapsReview, MarketResearchReport, ProspectBatch, ProspectBatchSummary, ProspectCandidate,
  ProspectContactLog, ProspectHit, ProspectWorkspace, RestoreAction } from '../../src/prospect-types.ts';
import { ApiError } from '../api-error.ts';
import { store, workspaceId } from '../store.ts';

// A Bot write and its idempotency receipt must commit or roll back together.
export function prospectTransaction<T>(client: PoolClient | undefined, work: (c: PoolClient) => Promise<T>) {
  return client ? work(client) : store.transaction(work);
}

export const scope = 'workspace_id=$1 AND member_id=$2';

export const logColumns = `id,lead_id AS "leadId",draft_id AS "draftId",event_kind AS "eventKind",op_id AS "opId",
  provider_message_id AS "providerMessageId",provider_thread_id AS "providerThreadId",mail_channel AS "mailChannel",
  contact_email AS "contactEmail",note,occurred_at AS "occurredAt",created_at AS "createdAt"`;

export async function priorContact(c: PoolClient, member: string, opId: string, digest: string) {
  const {rows:[prior]} = await c.query<ProspectContactLog & {digest:string}>(`SELECT ${logColumns},request_hash AS digest
    FROM prospect_contact_logs WHERE ${scope} AND op_id=$3`,[workspaceId,member,opId]);
  if (!prior) return null;
  const {digest:previous,...receipt} = prior;
  if (previous !== digest) throw new ApiError(409,'操作编号已用于其他请求');
  return receipt;
}

export async function writeContact(c: PoolClient, member: string, digest: string,
  input: Omit<ProspectContactLog,'id' | 'createdAt'>, stop: ReturnType<typeof followupStop> = null) {
  const {leadId,draftId,eventKind,occurredAt} = input;
  const {rows:[log]} = await c.query<ProspectContactLog>(`INSERT INTO prospect_contact_logs(workspace_id,member_id,op_id,
    request_hash,id,lead_id,draft_id,event_kind,contact_email,note,occurred_at,provider_message_id,provider_thread_id,mail_channel)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING ${logColumns}`,
    [workspaceId,member,input.opId,digest,randomUUID(),leadId,draftId,eventKind,input.contactEmail,input.note ?? '',
      occurredAt,input.providerMessageId,input.providerThreadId,input.mailChannel ?? '']);
  if (eventKind === 'manual_first_touch' || eventKind === 'auto_sent') {
    for (const step of computeFollowupSchedule(occurredAt)) await c.query(`INSERT INTO prospect_followups(
      workspace_id,member_id,id,lead_id,draft_id,contact_log_id,step_kind,due_at,status,cancel_reason,resolved_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,CASE WHEN $9<>'scheduled' THEN now() END)`,
      [workspaceId,member,randomUUID(),leadId,draftId,log.id,step.stepKind,step.dueAt,stop?.status ?? 'scheduled',stop?.cancelReason]);
  }
  return log;
}

export async function lockMember(c: PoolClient, member: string, crossMemberWrite = false) {
  // DNC and hard bounces affect other members. Lock the workspace before any member or lead.
  const lock = crossMemberWrite ? 'pg_advisory_xact_lock' : 'pg_advisory_xact_lock_shared';
  await c.query(`SELECT ${lock}(hashtextextended($1,0))`,['prospect-dnc:'+workspaceId]);
  await c.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[workspaceId,member]);
}

const reportColumns = `id,product_name AS "productName",region,customer_profile AS "customerProfile",keywords,
  hs_candidates_json AS "hsCandidates",selected_hs_code AS "selectedHsCode",hs_version AS "hsVersion",
  hs_history AS "hsHistory",stale,stale_reason AS "staleReason",sources_json AS sources,summary,status,region_metrics_json AS "regionMetrics",
  created_at AS "createdAt",updated_at AS "updatedAt"`;
const batchColumns = `id,query,source_mode AS "sourceMode",effective_source AS "effectiveSource",
  fallback_reason AS "fallbackReason",search_provider AS "searchProvider",search_degraded AS "searchDegraded",raw_hit_count AS "rawHitCount",counts,maps_url AS "mapsUrl",created_at AS "createdAt"`;

export async function listWorkspace(member: string): Promise<ProspectWorkspace> {
  const params = [workspaceId, member];
  const reports = await store.pool.query<MarketResearchReport>(
    `SELECT ${reportColumns} FROM prospect_research_reports WHERE ${scope} ORDER BY created_at DESC`, params);
  return {permissions: {canResearch: true, canProspect: true}, reports: reports.rows, batches: await listBatches(member)};
}

export async function listBatches(member: string, limit?: number, batchId?: string, client?: PoolClient) {
  const batches = await (client ?? store.pool).query<ProspectBatchSummary>(
    `SELECT ${batchColumns} FROM prospect_batches WHERE ${scope} AND ($3::uuid IS NULL OR id=$3)
      ORDER BY created_at DESC LIMIT $4`, [workspaceId,member,batchId,limit]);
  return batches.rows;
}

// Match only the seller's named product. No price, customer data or whole catalogue enters the model.
export async function productHeadings(productName: string) {
  const {rows} = await store.pool.query<{code:string}>(`SELECT DISTINCT regexp_replace(p."hsCode",'[. ]','','g') AS code
    FROM workspace_state w,
      jsonb_to_recordset(CASE WHEN jsonb_typeof(w.data->'productLibrary')='array' THEN w.data->'productLibrary' ELSE '[]'::jsonb END)
        p(name text, "hsCode" text, disabled boolean)
    WHERE w.workspace_id=$1 AND p.disabled IS NOT TRUE AND lower(trim(p.name))=lower($2)
      AND regexp_replace(p."hsCode",'[. ]','','g') ~ '^[0-9]{4,10}$' ORDER BY code LIMIT 8`,[workspaceId,productName]);
  return rows.map(({code}) => ({code,label:productName+'（产品库已登记）'}));
}

export async function saveResearch(member: string, r: MarketResearchReport, client?: PoolClient) {
  await (client ?? store.pool).query(`INSERT INTO prospect_research_reports(workspace_id,member_id,id,product_name,region,customer_profile,
    keywords,hs_candidates_json,selected_hs_code,hs_version,hs_history,sources_json,summary,status,created_at,updated_at,region_metrics_json)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15,$16)`,
    [workspaceId,member,r.id,r.productName,r.region,r.customerProfile,JSON.stringify(r.keywords),JSON.stringify(r.hsCandidates),
      r.selectedHsCode,r.hsVersion,JSON.stringify(r.hsHistory),JSON.stringify(r.sources),r.summary,r.status,r.createdAt,
      JSON.stringify(r.regionMetrics ?? [])]);
  return r;
}

export function selectHs(member: string, id: string, code: string, version: number) {
  return store.transaction(async c => {
    const params = [workspaceId,member,id];
    const { rows: [current] } = await c.query<MarketResearchReport>(
      `SELECT ${reportColumns} FROM prospect_research_reports WHERE ${scope} AND id=$3 FOR UPDATE`, params);
    if (!current) throw new ApiError(404, '未找到报告');
    if (current.hsVersion !== version) throw new ApiError(409, '报告已更新，请刷新后再选');
    if (!current.hsCandidates.some(h => h.code === code)) throw new ApiError(400, '请选择报告中的 HS 编码');
    const next = switchHs(current, code, new Date().toISOString());
    if (next !== current) await c.query(`UPDATE prospect_research_reports SET selected_hs_code=$4,hs_version=$5,
      hs_history=$6,stale=$7,stale_reason=$8,updated_at=$9 WHERE ${scope} AND id=$3`,
      [...params,code,next.hsVersion,JSON.stringify(next.hsHistory),next.stale,next.staleReason,next.updatedAt]);
    return next;
  });
}

async function readBatch(c: PoolClient, member: string, id: string): Promise<ProspectBatch> {
  const params = [workspaceId,member,id];
  const {rows:[batch]} = await c.query<ProspectBatchSummary>(
    `SELECT ${batchColumns} FROM prospect_batches WHERE ${scope} AND id=$3`, params);
  if (!batch) throw new ApiError(404, '未找到批次');
  const {rows} = await c.query<ProspectHit & {candidate: ProspectCandidate}>(
    `SELECT id,bucket,candidate,raw_source_url AS url,exclusion_reason AS "exclusionReason",hard_excluded AS "hardExcluded",
      lead_id AS "leadId",crm_customer_id AS "crmCustomerId",duplicate_of AS "duplicateOf",
      restored_from_excluded AS "restoredFromExcluded",audit,maps_url AS "mapsUrl",maps_reviews AS "mapsReviews"
      FROM prospect_batch_hits WHERE ${scope} AND batch_id=$3 ORDER BY ordinal`, params);
  const hits = rows.map(({candidate,...hit}) => ({...candidate,...hit,exclusionReason:hit.exclusionReason ?? undefined}));
  return {...batch, hits, counts: reconcile(batch.rawHitCount, hits)};
}

// Keep rejected URLs for audit only. Never hand an unsafe link to the browser.
function visibleBatch(batch: ProspectBatch) {
  return {...batch, hits:batch.hits.map(hit => hit.error ? {...hit,url:''} : hit)};
}

export function getBatch(member: string, id: string) {
  return store.transaction(async c => {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    return visibleBatch(await readBatch(c,member,id));
  });
}

// CRM customers are workspace-visible. Account-scoped events and chat data never enter matching.
export async function directory(c: PoolClient) {
  const crm = await c.query<{id: string; name: string; email: string; blocked: boolean; domain: string}>(`
    SELECT customer.id,customer.name,coalesce(customer.email,'') AS email,p.do_not_contact AS blocked,
      substring(customer.note from '^官网 ([^[:space:]]+)') AS domain
    FROM workspace_state w CROSS JOIN LATERAL
      jsonb_to_recordset(CASE WHEN jsonb_typeof(w.data->'customers')='array' THEN w.data->'customers' ELSE '[]'::jsonb END)
        customer(id text,name text,email text,note text)
    LEFT JOIN crm_profiles p ON p.workspace_id=w.workspace_id AND p.customer_id=customer.id
    WHERE w.workspace_id=$1`, [workspaceId]);
  const dnc = await c.query<{identity_key: string}>('SELECT identity_key FROM prospect_dnc_registry WHERE workspace_id=$1',[workspaceId]);
  const registered = new Set(dnc.rows.map(row => row.identity_key));
  const blocked = new Set(registered);
  const blockedIds = new Set<string>();
  const customers = new Map<string,string[]>();
  for (const row of crm.rows) {
    const keys = identityKeys({companyName:row.name,email:row.email,domain:row.domain});
    if (row.blocked || keys.some(k => registered.has(k))) blockedIds.add(row.id);
    for (const key of keys) {
      if (row.blocked) blocked.add(key);
      customers.set(key, [...customers.get(key) ?? [], row.id]);
    }
  }
  const byId = new Map(crm.rows.map(({id,name,email}) => [id,{id,name,email}]));
  return {blocked,blockedIds,customers,byId};
}

export type Directory = Awaited<ReturnType<typeof directory>>;

async function matchCandidate(c: PoolClient, member: string, item: ProspectCandidate, batch: ProspectBatch,
  index: Directory) {
  const keys = identityKeys(item);
  const ids = new Set(keys.flatMap(key => index.customers.get(key) ?? []));
  const {rows} = await c.query<{id: string; crm_customer_id: string | null; identity_keys: string[]; same: boolean}>(`
    SELECT l.id,l.crm_customer_id,l.identity_keys,EXISTS(SELECT FROM prospect_evidences e
      WHERE e.workspace_id=$1 AND e.member_id=$2 AND e.lead_id=l.id AND e.status='active' AND e.url=$5
      AND e.excerpt=$6 AND e.line_ref=$7) AS same FROM prospect_leads l
    WHERE ${scope} AND status='active' AND (identity_keys && $3::text[] OR crm_customer_id=ANY($4::text[]))`,
    [workspaceId,member,keys,[...ids],item.url,item.excerpt,item.lineRef]);
  const lead = rows[0];
  for (const row of rows) if (row.crm_customer_id) ids.add(row.crm_customer_id);
  const duplicate = batch.hits.find(h => h.leadId && (h.leadId === lead?.id || identityKeys(h).some(k => keys.includes(k))));
  const allKeys = [...keys,...rows.flatMap(row => row.identity_keys)];
  return {blocked: allKeys.some(k => index.blocked.has(k)) || [...ids].some(id => index.blockedIds.has(id)),
    conflict: ids.size > 1 || rows.length > 1,
    known: !!lead || ids.size > 0, sameEvidence: !!lead?.same && keys.every(k => lead.identity_keys.includes(k)),
    duplicateOf: duplicate?.id ?? null,
    leadId: lead?.id ?? null, crmCustomerId: [...ids][0] ?? null, keys: [...new Set(allKeys)]};
}

async function attachLead(c: PoolClient, member: string, batch: ProspectBatch, hit: ProspectHit, keys: string[]) {
  const socialJson = JSON.stringify(hit.socialLinks ?? {});
  const enrichment = hit.enrichmentStatus ?? ((hit.email || hit.phone || hit.whatsapp) ? 'enriched' : 'pending');
  const sourceUrl = hit.sourceUrl || hit.url || '';
  const summary = (hit.summary || hit.excerpt || '').slice(0, 600);
  const details = [hit.contactTitle ?? '',JSON.stringify(hit.addresses ?? []),JSON.stringify(hit.contacts ?? [])];
  if (hit.leadId) {
    await c.query(`UPDATE prospect_leads SET identity_keys=$4,crm_customer_id=$5,
      email=coalesce(nullif(email,''),$6),country=coalesce(nullif(country,''),$7),domain=coalesce(nullif(domain,''),$8),
      phone=coalesce(nullif(phone,''),coalesce($9,'')),whatsapp=coalesce(nullif(whatsapp,''),coalesce($10,'')),
      contact_person=coalesce(nullif(contact_person,''),coalesce($11,'')),
      social_links_json=CASE WHEN social_links_json='{}'::jsonb THEN $12::jsonb ELSE social_links_json || $12::jsonb END,
      source_url=coalesce(nullif(source_url,''),$13),
      enrichment_status=CASE WHEN enrichment_status='enriched' THEN 'enriched' ELSE $14 END,
      summary=coalesce(nullif(summary,''),$15),contact_title=coalesce(nullif(contact_title,''),$16),
      addresses_json=CASE WHEN addresses_json='[]' THEN $17::jsonb ELSE addresses_json END,
      contacts_json=CASE WHEN contacts_json='[]' THEN $18::jsonb ELSE contacts_json END
      WHERE ${scope} AND id=$3`,
      [workspaceId,member,hit.leadId,keys,hit.crmCustomerId,hit.email ?? '',hit.country ?? '',hit.domain ?? '',
        hit.phone ?? '',hit.whatsapp ?? '',hit.contactPerson ?? '',socialJson,sourceUrl,enrichment,summary,...details]);
  } else {
    hit.leadId = randomUUID();
    await c.query(`INSERT INTO prospect_leads(workspace_id,member_id,id,source_batch_id,company_name,domain,email,country,
      identity_keys,crm_customer_id,phone,whatsapp,contact_person,social_links_json,source_url,enrichment_status,summary,
      contact_title,addresses_json,contacts_json)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16,$17,$18,$19::jsonb,$20::jsonb)`,
      [workspaceId,member,hit.leadId,batch.id,hit.companyName,hit.domain ?? '',hit.email ?? '',hit.country ?? '',
        keys,hit.crmCustomerId,hit.phone ?? '',hit.whatsapp ?? '',hit.contactPerson ?? '',socialJson,sourceUrl,enrichment,summary,...details]);
  }
}

async function persistHit(c: PoolClient, member: string, batch: ProspectBatch, hit: ProspectHit, ordinal: number) {
  const {id,bucket,url,exclusionReason,hardExcluded,leadId,crmCustomerId,duplicateOf,restoredFromExcluded,
    audit,mapsUrl,mapsReviews,...candidate} = hit;
  await c.query(`INSERT INTO prospect_batch_hits(workspace_id,member_id,id,batch_id,ordinal,bucket,candidate,raw_source_url,
    exclusion_reason,hard_excluded,lead_id,crm_customer_id,duplicate_of,restored_from_excluded,audit,maps_url,maps_reviews)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
    ON CONFLICT(workspace_id,member_id,id) DO UPDATE SET bucket=excluded.bucket,lead_id=excluded.lead_id,
      restored_from_excluded=excluded.restored_from_excluded,audit=excluded.audit,maps_reviews=excluded.maps_reviews`,
    [workspaceId,member,id,batch.id,ordinal,bucket,candidate,url,exclusionReason,!!hardExcluded,leadId,crmCustomerId,duplicateOf,
      restoredFromExcluded,JSON.stringify(audit),mapsUrl,JSON.stringify(mapsReviews)]);
  batch.hits[ordinal] = hit;
}

async function evidence(c: PoolClient, member: string, batch: ProspectBatch, hit: ProspectHit) {
  const source = batch.effectiveSource;
  const kind = source === 'controlled_maps' || source === 'google_maps' ? 'maps' :
    source === 'customs_public' ? 'trade_record' : source === 'optional_api' ? 'optional_api' : 'public_web';
  await c.query(`INSERT INTO prospect_evidences(workspace_id,member_id,id,lead_id,hit_id,url,excerpt,line_ref,source_type,source_kind)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [workspaceId,member,randomUUID(),hit.leadId,hit.id,hit.url,hit.excerpt,hit.lineRef,batch.effectiveSource,
      kind]);
}

type Mutation = {kind: 'add'; items: ProspectCandidate[]; review?: MapsReview}
  | {kind: 'maps'; hitId: string; review: MapsReview} | {kind: RestoreAction; hitId: string};

export function writeBatch(member: string, target: ProspectBatchSummary | string, op: Mutation, client?: PoolClient) {
  return prospectTransaction(client,async c => {
    // Serialize duplicate detection across concurrent batches and restore/undo for this member.
    await lockMember(c,member);
    if (typeof target !== 'string') {
      await c.query(`INSERT INTO prospect_batches(workspace_id,member_id,id,query,source_mode,effective_source,fallback_reason,
        search_provider,search_degraded,maps_url,counts) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [workspaceId,member,target.id,target.query,target.sourceMode,target.effectiveSource,target.fallbackReason,
          target.searchProvider ?? null,Boolean(target.searchDegraded),target.mapsUrl,target.counts]);
    }
    const batch = await readBatch(c,member,typeof target === 'string' ? target : target.id);
    if (op.kind === 'add') {
      if (op.review && batch.sourceMode !== 'controlled_maps') throw new ApiError(400,'请先建立地图核对批次');
      const index = await directory(c);
      for (const item of op.items) {
        const match = await matchCandidate(c,member,item,batch,index);
        const decision = classify(item, match);
        const hit: ProspectHit = {...item,...decision,id: randomUUID(),audit: [],restoredFromExcluded: false,
          leadId: match.conflict ? null : match.leadId,crmCustomerId: match.conflict ? null : match.crmCustomerId,
          duplicateOf: match.duplicateOf,mapsReviews: op.review ? [op.review] : [],
          mapsUrl: op.review?.url ?? (item.companyName ? mapsSearch(item.companyName) : null)};
        const add = hit.bucket === 'new_company' || hit.bucket === 'known_new_evidence';
        if (add) await attachLead(c,member,batch,hit,match.keys);
        await persistHit(c,member,batch,hit,batch.hits.length);
        if (add) await evidence(c,member,batch,hit);
      }
      batch.rawHitCount += op.items.length;
    } else {
      const ordinal = batch.hits.findIndex(h => h.id === op.hitId);
      const hit = batch.hits[ordinal];
      if (!hit) throw new ApiError(404,'未找到该条记录');
      if (op.kind === 'maps') {
        hit.mapsReviews.push(op.review);
        await persistHit(c,member,batch,hit,ordinal);
      } else {
        const match = await matchCandidate(c,member,hit,batch,await directory(c));
        const reused = op.kind === 'undo' && (await c.query(
          `SELECT FROM prospect_batch_hits WHERE ${scope} AND lead_id=$3 AND id<>$4
           UNION ALL SELECT FROM prospect_leads WHERE ${scope} AND id=$3
             AND (dossier_updated_at IS NOT NULL OR linked_crm_customer_id IS NOT NULL)
           UNION ALL SELECT FROM prospect_outreach_drafts WHERE ${scope} AND lead_id=$3
           UNION ALL SELECT FROM prospect_contact_logs WHERE ${scope} AND lead_id=$3 LIMIT 1`,
          [workspaceId,member,hit.leadId,hit.id])).rowCount;
        let next: ProspectHit;
        try {
          next = changeExclusion(hit,op.kind,member,new Date().toISOString(),match.blocked,
            op.kind === 'restore' ? match.known : !!reused);
        } catch {
          throw new ApiError(409,'该条已禁联、重复或状态已变化，无法调整');
        }
        if (op.kind === 'restore') {
          await attachLead(c,member,batch,next,match.keys);
          await evidence(c,member,batch,next);
        } else {
          await c.query(`UPDATE prospect_evidences SET status='revoked' WHERE ${scope} AND hit_id=$3`,[workspaceId,member,hit.id]);
          await c.query(`UPDATE prospect_leads SET status='withdrawn' WHERE ${scope} AND id=$3`,[workspaceId,member,hit.leadId]);
          next.leadId = null;
        }
        await persistHit(c,member,batch,next,ordinal);
      }
    }
    batch.counts = reconcile(batch.rawHitCount,batch.hits);
    await c.query(`UPDATE prospect_batches SET raw_hit_count=$4,counts=$5 WHERE ${scope} AND id=$3`,
      [workspaceId,member,batch.id,batch.rawHitCount,batch.counts]);
    return visibleBatch(batch);
  });
}

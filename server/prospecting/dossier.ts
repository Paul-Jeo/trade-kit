import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { cleanPublicText, contactEmails, evidenceInput, identityKeys, isValidOutreachEmail, outreachEligibility, publicWebUrl, recomputeLeadDossier } from '../../src/prospect-rules.ts';
import type { DossierRunInput, EvidenceInput, LeadDossier, LeadSummary, LeadUpdateInput, ProspectEvidence } from '../../src/prospect-types.ts';
import { ApiError } from '../api-error.ts';
import { store, workspaceId } from '../store.ts';
import { enrichLeadWebsite, publicSearch } from './public-web.ts';
import { validate, type Providers } from './service.ts';
import { directory, lockMember, scope, type Directory } from './store.ts';

export type LeadRow = Omit<LeadSummary,'linkedCrm' | 'outreachEligibility' | 'dnc'> & {keys: string[]};
export const leadColumns = `id,company_name AS "companyName",coalesce(domain,'') AS domain,coalesce(email,'') AS email,
  coalesce(country,'') AS country,coalesce(phone,'') AS phone,coalesce(whatsapp,'') AS whatsapp,
  coalesce(contact_person,'') AS "contactPerson",coalesce(social_links_json,'{}'::jsonb) AS "socialLinks",
  coalesce(source_url,'') AS "sourceUrl",enrichment_status AS "enrichmentStatus",
  coalesce(summary,'') AS summary,ignored,coalesce(notes,'') AS notes,identity_keys AS keys,
  source_batch_id AS "sourceBatchId",crm_customer_id AS "crmCustomerId",status,dimensions_json AS dimensions,
  linked_crm_customer_id AS "linkedCrmCustomerId",converted_at AS "convertedAt",dossier_updated_at AS "dossierUpdatedAt"`;

export async function readLead(c: PoolClient, member: string, id: string, lock = false) {
  const {rows:[lead]} = await c.query<LeadRow>(`SELECT ${leadColumns} FROM prospect_leads
    WHERE ${scope} AND id=$3 AND status='active'${lock ? ' FOR UPDATE' : ''}`,[workspaceId,member,id]);
  if (!lead) throw new ApiError(404,'未找到潜客');
  return lead;
}

export function isBlocked(lead: LeadRow, index: Directory, targetId?: string) {
  return lead.keys.some(k => index.blocked.has(k)) ||
    [targetId,lead.linkedCrmCustomerId,lead.crmCustomerId].some(id => id && index.blockedIds.has(id));
}

export function summary(row: LeadRow, index: Directory): LeadSummary {
  const {keys:_,...lead} = row;
  const dnc = isBlocked(row,index);
  return {...lead,dnc,linkedCrm:index.byId.get(lead.linkedCrmCustomerId ?? '') ?? null,
    outreachEligibility:outreachEligibility(lead.dimensions,dnc)};
}

export function listLeads(member: string) {
  return store.transaction(async c => {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const {rows} = await c.query<LeadRow>(`SELECT ${leadColumns},
      ARRAY(SELECT DISTINCT e.source_type FROM prospect_evidences e WHERE ${scope}
        AND e.lead_id=l.id AND e.hit_id IS NOT NULL AND e.status='active' ORDER BY e.source_type) AS "sourceTypes",
      (SELECT d.status FROM prospect_outreach_drafts d WHERE ${scope} AND d.lead_id=l.id) AS "outreachStatus",
      EXISTS(SELECT 1 FROM prospect_contact_logs cl WHERE ${scope} AND cl.lead_id=l.id AND cl.event_kind='replied') AS "hasReplied",
      EXISTS(SELECT 1 FROM prospect_contact_logs cl WHERE ${scope} AND cl.lead_id=l.id AND cl.event_kind IN ('manual_first_touch','auto_sent')) AS "hasContacted"
      FROM prospect_leads l WHERE ${scope} AND status='active' ORDER BY created_at DESC,id`,[workspaceId,member]);
    const index = await directory(c);
    return rows.map(row => summary(row,index));
  });
}

type Mutation = {add: EvidenceInput[]} | {action:'revoke' | 'restore'; evidenceId:string; reason?:string};

async function mutate(c: PoolClient, member: string, id: string, op: Mutation) {
  const params = [workspaceId,member,id];
  if ('add' in op) {
    for (const e of op.add) {
      const sourceType = e.sourceKind === 'maps' ? 'controlled_maps' : e.sourceKind === 'optional_api' ? 'optional_api' : 'public_web';
      // A repeat run must never resurrect a revoked claim.
      await c.query(`INSERT INTO prospect_evidences(workspace_id,member_id,lead_id,id,url,excerpt,line_ref,
        dimension_key,source_kind,verdict,source_type) SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11
        WHERE NOT EXISTS (SELECT FROM prospect_evidences WHERE ${scope} AND lead_id=$3 AND url=$5
          AND excerpt=$6 AND dimension_key=$8 AND source_kind=$9 AND verdict=$10)`,
        [...params,randomUUID(),e.url,e.excerpt,e.lineRef,e.dimensionKey,e.sourceKind,e.verdict,sourceType]);
    }
    return;
  }
  const at = new Date().toISOString();
  const {action,reason,evidenceId} = op;
  const revoke = action === 'revoke';
  const result = await c.query(`UPDATE prospect_evidences SET status=$5,history=history || $6::jsonb,
    ${revoke ? 'revoked_at=$7,revoked_reason=$8' : 'restored_at=$7'}
    WHERE ${scope} AND lead_id=$3 AND id=$4 AND status<>$5`,
    [...params,evidenceId,revoke ? 'revoked' : 'active',JSON.stringify([{action,memberId:member,at,reason}]),at,
      ...(revoke ? [reason] : [])]);
  if (!result.rowCount) {
    const found = await c.query(`SELECT FROM prospect_evidences WHERE ${scope} AND lead_id=$3 AND id=$4`,[...params,evidenceId]);
    if (!found.rowCount) throw new ApiError(404,'未找到证据');
    throw new ApiError(409,'证据状态已变化，请刷新后重试');
  }
}

export async function readEvidence(c: PoolClient, member: string, ids: string[]) {
  const {rows} = await c.query<ProspectEvidence>(`SELECT id,lead_id AS "leadId",url,excerpt,line_ref AS "lineRef",
      source_type AS "sourceType",dimension_key AS "dimensionKey",source_kind AS "sourceKind",verdict,status,
      created_at AS "createdAt",revoked_at AS "revokedAt",revoked_reason AS "revokedReason",restored_at AS "restoredAt",history
      FROM prospect_evidences WHERE ${scope} AND lead_id=ANY($3) ORDER BY created_at,id`,[workspaceId,member,ids]);
  return rows;
}

export function dossier(member: string, id: string, op?: Mutation): Promise<LeadDossier> {
  return store.transaction(async c => {
    if (op) await lockMember(c,member);
    else await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const lead = await readLead(c,member,id,!!op);
    if (op) await mutate(c,member,id,op);
    const evidences = await readEvidence(c,member,[id]);
    const result = summary(lead,await directory(c));
    const assessment = recomputeLeadDossier(evidences,result.dnc);
    if (op) {
      result.dossierUpdatedAt = new Date().toISOString();
      const {dimensions,outreachEligibility:{eligible,reason}} = assessment;
      await c.query(`UPDATE prospect_leads SET dimensions_json=$4,outreach_eligible=$5,outreach_ineligible_reason=$6,
        dossier_updated_at=$7 WHERE ${scope} AND id=$3`,[workspaceId,member,id,dimensions,eligible,reason,result.dossierUpdatedAt]);
      if (!eligible) await c.query(`UPDATE prospect_outreach_drafts SET status='invalidated',invalidated_reason=$4,
        updated_at=now(),version=version+1 WHERE ${scope} AND lead_id=$3 AND status='ready_for_manual_send'`,
        [workspaceId,member,id,'action' in op && op.action === 'revoke' ? '关键证据已撤销，' + reason : reason]);
    }
    return {...result,...assessment,evidences};
  });
}

export async function runDossier(member: string, id: string, input: DossierRunInput, providers: Providers) {
  const urls = input.urls ?? [];
  if (!Array.isArray(urls) || urls.length > 12 || urls.some(url => typeof url !== 'string'))
    throw new ApiError(400,'请填写有效的公开网页，最多 12 个');
  const add: EvidenceInput[] = [];
  if (!urls.length) return dossier(member,id,{add});
  const lead = await store.transaction(c => readLead(c,member,id));
  const safe = validate(() => urls.map(url => publicWebUrl(url).href));
  const pages = await (providers.publicWeb ?? publicSearch)({query:lead.companyName,sourceMode:'public_web',urls:safe});
  if (!pages.length || pages.some(p => p.error)) throw new ApiError(422,'网页读取失败，请检查来源后重试');
  for (const {url,excerpt,lineRef} of pages) {
    const item = validate(() => evidenceInput({url,excerpt,lineRef,dimensionKey:'company_identity',
      sourceKind:'public_web',verdict:'pending'}));
    const ownSite = identityKeys({companyName:'',domain:item.url}).some(k => lead.keys.includes(k));
    if (ownSite && lead.companyName && item.excerpt.toLowerCase().includes(lead.companyName.toLowerCase()))
      item.verdict = 'supports';
    add.push(item);
    if (ownSite && lead.email && contactEmails(item.excerpt.toLowerCase()).includes(lead.email.toLowerCase()))
      add.push({...item,dimensionKey:'contact_channel',verdict:'supports'});
  }
  return dossier(member,id,{add});
}

export async function updateLead(member: string, id: string, input: LeadUpdateInput): Promise<LeadDossier> {
  await store.transaction(async c => {
    await lockMember(c,member);
    const lead = await readLead(c,member,id,true);
    const nextEmail = input.email !== undefined ? input.email.trim().toLowerCase() : (lead.email ?? '');
    if (input.email !== undefined && nextEmail && !isValidOutreachEmail(nextEmail)) {
      throw new ApiError(400,'请输入有效的邮箱地址');
    }
    const nextPhone = input.phone !== undefined ? cleanPublicText(input.phone).slice(0,64) : (lead.phone ?? '');
    const nextWhatsapp = input.whatsapp !== undefined ? cleanPublicText(input.whatsapp).slice(0,64) : (lead.whatsapp ?? '');
    const nextContact = input.contactPerson !== undefined ? cleanPublicText(input.contactPerson).slice(0,120) : (lead.contactPerson ?? '');
    const nextCountry = input.country !== undefined ? cleanPublicText(input.country).slice(0,160) : (lead.country ?? '');
    const nextNotes = input.notes !== undefined ? input.notes.trim().slice(0,4000) : (lead.notes ?? '');
    const nextIgnored = input.ignored !== undefined ? Boolean(input.ignored) : Boolean(lead.ignored);
    const nextKeys = [...new Set([...lead.keys,...identityKeys({companyName:lead.companyName,domain:lead.domain,email:nextEmail})])];
    await c.query(`UPDATE prospect_leads SET email=$4,phone=$5,whatsapp=$6,contact_person=$7,country=$8,
      notes=$9,ignored=$10,identity_keys=$11 WHERE ${scope} AND id=$3`,
      [workspaceId,member,id,nextEmail,nextPhone,nextWhatsapp,nextContact,nextCountry,nextNotes,nextIgnored,nextKeys]);
  });
  return dossier(member,id);
}

export async function enrichLead(member: string, id: string, providers: Providers = {}): Promise<LeadDossier> {
  const lead = await store.transaction(c => readLead(c,member,id));
  const rawTarget = lead.sourceUrl?.trim() || (lead.domain?.trim() ? (lead.domain.includes('://') ? lead.domain : 'https://' + lead.domain) : '');
  if (!rawTarget) throw new ApiError(400,'该线索缺少官网链接，无法自动补全联系方式');
  const safeUrl = validate(() => publicWebUrl(rawTarget).href);
  let enriched;
  try {
    if (providers.publicWeb) {
      const pages = await providers.publicWeb({query:lead.companyName,sourceMode:'public_web',urls:[safeUrl]});
      enriched = pages[0];
    } else {
      enriched = await enrichLeadWebsite(safeUrl);
    }
  } catch (error) {
    await store.pool.query(`UPDATE prospect_leads SET enrichment_status='failed' WHERE ${scope} AND id=$3`,[workspaceId,member,id]);
    throw new ApiError(422,error instanceof Error && /^(禁止|仅支持|网页|域名)/.test(error.message) ? error.message : '读取企业官网失败，请稍后重试');
  }
  if (!enriched || enriched.error) {
    await store.pool.query(`UPDATE prospect_leads SET enrichment_status='failed' WHERE ${scope} AND id=$3`,[workspaceId,member,id]);
    throw new ApiError(422,enriched?.error || '读取企业官网失败，请稍后重试');
  }
  const add: EvidenceInput[] = [];
  await store.transaction(async c => {
    await lockMember(c,member);
    const fresh = await readLead(c,member,id,true);
    const nextEmail = fresh.email || enriched.email || '';
    const nextPhone = fresh.phone || enriched.phone || '';
    const nextWhatsapp = fresh.whatsapp || enriched.whatsapp || '';
    const nextContact = fresh.contactPerson || enriched.contactPerson || '';
    const nextCountry = fresh.country || enriched.country || '';
    const nextSummary = fresh.summary || (enriched.excerpt || '').slice(0,600);
    const nextSocial = {...(fresh.socialLinks ?? {}),...(enriched.socialLinks ?? {})};
    const nextStatus = (nextEmail || nextPhone || nextWhatsapp) ? 'enriched' : 'partial';
    const nextKeys = [...new Set([...fresh.keys,...identityKeys({companyName:fresh.companyName,domain:fresh.domain || enriched.domain,email:nextEmail})])];
    await c.query(`UPDATE prospect_leads SET email=$4,phone=$5,whatsapp=$6,contact_person=$7,country=$8,
      social_links_json=$9::jsonb,source_url=coalesce(nullif(source_url,''),$10),enrichment_status=$11,
      summary=$12,identity_keys=$13 WHERE ${scope} AND id=$3`,
      [workspaceId,member,id,nextEmail,nextPhone,nextWhatsapp,nextContact,nextCountry,JSON.stringify(nextSocial),
        enriched.sourceUrl || safeUrl,nextStatus,nextSummary,nextKeys]);
  });
  if (enriched.excerpt && (enriched.email || enriched.phone || enriched.whatsapp)) {
    try {
      add.push(evidenceInput({
        url: enriched.url || safeUrl,
        excerpt: enriched.excerpt,
        lineRef: enriched.lineRef || '官网与联系页',
        dimensionKey: 'contact_channel',
        sourceKind: 'public_web',
        verdict: enriched.email ? 'supports' : 'pending',
      }));
    } catch { /* skip if excerpt fails strict check */ }
  }
  return add.length ? dossier(member,id,{add}) : dossier(member,id);
}

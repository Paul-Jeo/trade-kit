import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { BotCoreGrants } from '../../src/bot-types.ts';
import { cleanPublicText, evidenceInput, isProspectSource, leadUpdateInput, mapsSearch, publicWebUrl,
  reconcile, researchInput } from '../../src/prospect-rules.ts';
import type { EvidenceInput, HsCandidate, LeadSummary, ProspectCandidate, SourceExcerpt } from '../../src/prospect-types.ts';
import { ApiError } from '../api-error.ts';
import { safeCandidate } from '../prospecting/agent.ts';
import { dossier, leadColumns, listLeads, summary, updateLead, type LeadRow } from '../prospecting/dossier.ts';
import { prospectMetrics } from '../prospecting/followups.ts';
import { mailProviders } from '../prospecting/mail-providers.ts';
import { saveOutreachDraft } from '../prospecting/outreach.ts';
import { validate } from '../prospecting/service.ts';
import { directory, listBatches, lockMember, saveResearch, scope, writeBatch } from '../prospecting/store.ts';
import { workspaceId } from '../store.ts';
import type { WriteResult } from './core.ts';
import { bad, forbidden, missing, object, uuid } from './validation.ts';

type Args = Record<string,unknown>;

function brief(lead: LeadSummary) {
  const {id,companyName,sourceBatchId,domain,country,contactPerson,contactTitle,email,phone,whatsapp,
    dimensions,outreachEligibility,dnc,verificationHold,ignored,outreachStatus} = lead;
  return {id,companyName,sourceBatchId,domain,country,contactPerson,contactTitle,email,phone,whatsapp,
    dimensions,outreachEligibility,dnc,verificationHold,ignored,outreachStatus};
}

export async function prospectSummary(c: PoolClient, member: string, grants: BotCoreGrants, args: Args, limit: number) {
  const batchId = args.batchId === undefined ? undefined : uuid(args.batchId);
  const batches = await listBatches(member,limit,batchId,c);
  if (batchId && !batches.length) missing();
  const ids = batchId && new Set((await c.query<{lead_id:string}>(`SELECT lead_id FROM prospect_batch_hits
    WHERE ${scope} AND batch_id=$3 AND lead_id IS NOT NULL`,[workspaceId,member,batchId])).rows.map(r => r.lead_id));
  const leads = await listLeads(member,c);
  const metrics = await prospectMetrics(c,member);
  const {rows:[counts]} = await c.query(`SELECT
    (SELECT count(*)::int FROM prospect_batches WHERE ${scope}) AS "batchCount",
    (SELECT count(*)::int FROM prospect_followups WHERE ${scope} AND status='scheduled') AS "pendingFollowupCount"`,
    [workspaceId,member]);
  const box = await mailProviders(member,{}).then(p => p.mailbox).catch(() => null);
  const mailbox = box && grants.companyIds.includes(box.companyId)
    ? {senderEmail:box.senderEmail,mailChannel:box.mailChannel,companyId:box.companyId} : null;
  return {analytics:{...metrics,...counts,dncCount:leads.filter(l => l.dnc).length,
    verifiedCount:leads.filter(l => l.outreachEligibility.eligible).length},
    batches,leads:leads.filter(l => !ids || ids.has(l.id)).slice(0,limit).map(brief),mailbox};
}

function publicText(value: string) {
  return cleanPublicText(value) || bad();
}

function reportInput(args: Args) {
  const input = researchInput({...args,productName:String(args.productName)});
  const hsCandidates = Array.isArray(args.hsCandidates) ? args.hsCandidates.map(({code,label}: HsCandidate) =>
    ({code,label:publicText(label)})) : [];
  const selectedHsCode = typeof args.selectedHsCode === 'string' ? args.selectedHsCode : hsCandidates[0]?.code ?? null;
  if (selectedHsCode && !hsCandidates.some(h => h.code === selectedHsCode)) bad();
  const sources = Array.isArray(args.sources) ? args.sources.map(({url,excerpt,lineRef}: SourceExcerpt) =>
    ({url:publicWebUrl(url).href,excerpt:publicText(excerpt),lineRef:publicText(lineRef)})) : [];
  const now = new Date().toISOString();
  return {...input,id:randomUUID(),summary:cleanPublicText(String(args.summary ?? '')),hsCandidates,selectedHsCode,
    hsVersion:1,hsHistory:selectedHsCode ? [{code:selectedHsCode,version:1,changedAt:now}] : [],
    sources,status:'needs_review' as const,stale:false,staleReason:null,createdAt:now,updatedAt:now};
}

async function ingest(c: PoolClient, member: string, args: Args) {
  const sourceMode = args.sourceMode ?? 'agent_web';
  if (!isProspectSource(sourceMode) || !Array.isArray(args.candidates)) bad();
  if (args.reportId && !(await c.query(`SELECT 1 FROM prospect_research_reports WHERE ${scope} AND id=$3`,
    [workspaceId,member,uuid(args.reportId)])).rowCount) missing();
  const query = validate(() => publicText(String(args.query)));
  const maps = sourceMode === 'google_maps' || sourceMode === 'controlled_maps';
  const items = args.candidates.map((raw: ProspectCandidate) => {
    const safe = safeCandidate(raw,maps);
    if (safe.error) return safe;
    if (!safe.lineRef || !safe.companyName) bad();
    return validate(() => ({...safe,...leadUpdateInput(raw),
      sourceUrl:raw.sourceUrl && raw.sourceUrl !== safe.url ? publicWebUrl(raw.sourceUrl).href : safe.url,
      summary:cleanPublicText(raw.summary ?? '')}));
  });
  const batch = await writeBatch(member,{id:randomUUID(),query,sourceMode,effectiveSource:sourceMode,
    fallbackReason:null,mapsUrl:maps ? mapsSearch(query) : null,rawHitCount:0,counts:reconcile(0,[]),
    createdAt:new Date().toISOString()},{kind:'add',items},c);
  const ids = batch.hits.flatMap(h => h.leadId && !h.hardExcluded ? [h.leadId] : []);
  const {rows} = await c.query<LeadRow>(`SELECT ${leadColumns} FROM prospect_leads WHERE ${scope} AND id=ANY($3)
    ORDER BY array_position($3,id)`,[workspaceId,member,ids]);
  const index = await directory(c);
  return {batch,counts:batch.counts,leads:rows.map(row => brief(summary(row,index)))};
}

export async function prospectWriteTx(c: PoolClient, member: string, grants: BotCoreGrants, tool: string,
  args: Args): Promise<WriteResult> {
  const done = (data: unknown): WriteResult => ({data,mutatedScopes:['prospecting']});
  switch (tool) {
    case 'vela_prospect_save_research':
      return done({report:await saveResearch(member,validate(() => reportInput(args)),c)});
    case 'vela_prospect_ingest_candidates':
      return done(await ingest(c,member,args));
    case 'vela_prospect_add_evidence': {
      const id = uuid(args.leadId);
      if (!Array.isArray(args.evidences)) bad();
      const add = args.evidences.map((item:EvidenceInput) => validate(() => {
        const proof = evidenceInput(item);
        if (!proof.lineRef) bad();
        return proof;
      }));
      return done({dossier:object(args.leadPatch) ? await updateLead(member,id,args.leadPatch,add,c)
        : await dossier(member,id,{add},c)});
    }
    case 'vela_prospect_save_draft': {
      const id = uuid(args.leadId);
      for (const company of [args.senderCompanyId,args.currentCompanyId])
        if (typeof company === 'string' && !grants.companyIds.includes(company)) forbidden();
      const createOnly = args.createOnly !== false;
      let version: number | undefined;
      if (!createOnly) {
        await lockMember(c,member);
        const {rows:[old]} = await c.query(`SELECT version,status FROM prospect_outreach_drafts
          WHERE ${scope} AND lead_id=$3 FOR UPDATE`,[workspaceId,member,id]);
        if (old && old.status !== 'internal_draft') throw new ApiError(409,'只能修改内部草稿');
        version = old?.version;
      }
      const draft = await saveOutreachDraft(member,id,{...args,createOnly,version},c);
      if (draft.lead.dnc) throw new ApiError(409,'该企业已禁联');
      if (draft.senderCompanyId && !grants.companyIds.includes(draft.senderCompanyId)) forbidden();
      return done({draft,gates:draft.gates});
    }
    default: bad();
  }
}

import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { contactEmails, evaluateOutreachGates, identityKeys, recomputeLeadDossier } from '../../src/prospect-rules.ts';
import type { ContactEvent, OutreachGate, OutreachReviewInput, ProspectEvidence, ProspectOutreachDraft, SaveOutreachDraftInput } from '../../src/prospect-types.ts';
import { ApiError } from '../api-error.ts';
import { catalogState } from '../crm/sidecar.ts';
import { lockWorkspaceTx, store, workspaceId } from '../store.ts';
import { leadColumns, readEvidence, readLead, summary, type LeadRow } from './dossier.ts';
import { directory, lockMember, scope } from './store.ts';

type Draft = Omit<ProspectOutreachDraft,'lead' | 'gates'>;
const columns = `id,lead_id AS "leadId",model_subject AS "modelSubject",model_body AS "modelBody",
  edited_subject AS "editedSubject",edited_body AS "editedBody",sender_company_id AS "senderCompanyId",
  recipient_name AS "recipientName",recipient_email AS "recipientEmail",status,invalidated_reason AS "invalidatedReason",
  version,created_at AS "createdAt",updated_at AS "updatedAt"`;

export class GateError extends ApiError {
  gates: OutreachGate[];
  constructor(gates: OutreachGate[]) {
    super(422,gates.filter(g => g.status === 'blocked').map(g => g.reason).join('。'));
    this.gates = gates;
  }
}

export async function lockContactDirectory(c: PoolClient) {
  await lockWorkspaceTx(c);
  await catalogState(c,' FOR UPDATE');
}

export function recipientKeys(email: string) {
  return identityKeys({companyName:'',email});
}

export function contactAddresses(proofs: ProspectEvidence[]) {
  return proofs.filter(e => e.status === 'active' && e.dimensionKey === 'contact_channel' && e.verdict === 'supports')
    .flatMap(e => contactEmails(e.excerpt.toLowerCase()));
}

async function review(c: PoolClient, member: string, drafts: Draft[], leads: LeadRow[], currentCompanyId?: string) {
  if (!drafts.length) return [];
  const ids = drafts.map(d => d.leadId);
  const index = await directory(c);
  const byLead = new Map<string,ProspectEvidence[]>();
  for (const proof of await readEvidence(c,member,ids)) {
    const group = byLead.get(proof.leadId) ?? [];
    group.push(proof);
    byLead.set(proof.leadId,group);
  }
  const companies = await c.query<{id:string}>(`SELECT company.id FROM workspace_state w,
    jsonb_to_recordset(w.data->'companies') company(id text, disabled boolean)
    WHERE w.workspace_id=$1 AND company.disabled IS NOT TRUE`,[workspaceId]);
  const activeCompanyIds = companies.rows.map(row => row.id);
  const history = await c.query<{lead_id:string; contact_email:string; event_kind:ContactEvent}>(`
    SELECT lead_id,contact_email,event_kind FROM prospect_contact_logs WHERE workspace_id=$1 AND event_kind<>'manual_first_touch'
      AND ((member_id=$2 AND lead_id=ANY($3)) OR (contact_email<>'' AND contact_email=ANY($4)
        AND event_kind IN ('bounced','unsubscribed','refused')))`,[workspaceId,member,ids,drafts.map(d => d.recipientEmail)]);
  const byId = new Map(leads.map(l => [l.id,l]));
  return drafts.map((draft): ProspectOutreachDraft => {
    const lead = summary(byId.get(draft.leadId)!,index);
    const proofs = byLead.get(lead.id) ?? [];
    const dnc = lead.dnc || recipientKeys(draft.recipientEmail).some(k => index.blocked.has(k));
    const dossier = recomputeLeadDossier(proofs,dnc);
    const evidenceRevoked = proofs.some(e => e.status === 'revoked' && e.verdict === 'supports' &&
      dossier.dimensions[e.dimensionKey] !== 'verified');
    const verifiedEmails = contactAddresses(proofs);
    const events = history.rows.filter(h => h.lead_id === lead.id || (draft.recipientEmail && h.contact_email === draft.recipientEmail &&
      h.event_kind !== 'replied' && h.event_kind !== 'out_of_office')).map(h => h.event_kind);
    const gates = evaluateOutreachGates(draft,{dnc,history:events,activeCompanyIds,currentCompanyId,dossier,evidenceRevoked,verifiedEmails});
    return {...draft,lead:{...lead,...dossier,dnc},gates};
  });
}

export function listOutreachDrafts(member: string, leadId?: string) {
  return store.transaction(async c => {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const lead = leadId && await readLead(c,member,leadId);
    const {rows} = await c.query<Draft>(`SELECT ${columns} FROM prospect_outreach_drafts
      WHERE ${scope} AND ($3::uuid IS NULL OR lead_id=$3) ORDER BY updated_at DESC,id`,[workspaceId,member,leadId]);
    const leads = lead ? [lead] : (await c.query<LeadRow>(`SELECT ${leadColumns} FROM prospect_leads
      WHERE ${scope} AND id=ANY($3)`,[workspaceId,member,rows.map(d => d.leadId)])).rows;
    return review(c,member,rows,leads);
  });
}

function checkVersion(draft: Draft | undefined, version?: number) {
  if (version !== undefined && draft?.version !== version) throw new ApiError(409,'开发信已更新，请刷新后再核对');
  if (draft?.status === 'manually_sent') throw new ApiError(409,'已登记手工联系，不能重复操作');
}

export function saveOutreachDraft(member: string, id: string, input: SaveOutreachDraftInput) {
  return store.transaction(async c => {
    await lockMember(c,member);
    const lead = await readLead(c,member,id,true);
    const args = [workspaceId,member,id];
    const {rows:[old]} = await c.query<Draft>(`SELECT ${columns} FROM prospect_outreach_drafts
      WHERE ${scope} AND lead_id=$3 FOR UPDATE`,args);
    if (old && input.createOnly) throw new ApiError(409,'该企业已存在开发信草稿，请刷新查看最新版本');
    if (old && input.version === undefined) throw new ApiError(409,'缺少开发信版本，请刷新后再保存');
    checkVersion(old,input.version);
    const modelSubject = old?.modelSubject ?? 'Purchasing enquiries for ' + lead.companyName;
    const modelBody = old?.modelBody ?? `Hello,\n\nCould you let me know who handles supplier enquiries at ${lead.companyName}? I would be happy to share product details if useful.\n\nBest regards`;
    const now = new Date().toISOString();
    const draft: Draft = {id:old?.id ?? randomUUID(),leadId:id,modelSubject,modelBody,
      senderCompanyId:input.senderCompanyId ?? old?.senderCompanyId ?? '',
      recipientName:input.recipientName ?? old?.recipientName ?? '',
      recipientEmail:(input.recipientEmail ?? old?.recipientEmail ?? lead.email ?? '').trim().toLowerCase(),
      editedSubject:input.editedSubject ?? old?.editedSubject ?? modelSubject,
      editedBody:input.editedBody ?? old?.editedBody ?? modelBody,
      status:'internal_draft',invalidatedReason:null,version:(old?.version ?? 0)+1,createdAt:old?.createdAt ?? now,updatedAt:now};
    const [result] = await review(c,member,[draft],[lead],input.currentCompanyId);
    if (result.lead.dnc) {
      result.status = 'invalidated';
      result.invalidatedReason = '永久禁联';
    }
    await c.query(`INSERT INTO prospect_outreach_drafts(workspace_id,member_id,lead_id,id,model_subject,model_body,
        sender_company_id,recipient_name,recipient_email,edited_subject,edited_body,status,invalidated_reason,gates_snapshot_json,updated_at,recipient_keys)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
      ON CONFLICT(workspace_id,member_id,lead_id) DO UPDATE SET
        sender_company_id=$7,recipient_name=$8,recipient_email=$9,edited_subject=$10,edited_body=$11,status=$12,
        invalidated_reason=$13,gates_snapshot_json=$14,updated_at=$15,recipient_keys=$16,version=prospect_outreach_drafts.version+1`,
      [...args,draft.id,modelSubject,modelBody,draft.senderCompanyId,draft.recipientName,draft.recipientEmail,
        draft.editedSubject,draft.editedBody,result.status,result.invalidatedReason,JSON.stringify(result.gates),now,recipientKeys(draft.recipientEmail)]);
    return result;
  });
}

export async function advanceDraft(c: PoolClient, member: string, id: string, input: OutreachReviewInput,
  status: 'ready_for_manual_send' | 'manually_sent') {
  const args = [workspaceId,member,id];
  const {rows:[draft]} = await c.query<Draft>(`SELECT ${columns} FROM prospect_outreach_drafts
    WHERE ${scope} AND id=$3 FOR UPDATE`,args);
  if (!draft) throw new ApiError(404,'未找到开发信');
  checkVersion(draft,input.version);
  const lead = await readLead(c,member,draft.leadId,true);
  await lockContactDirectory(c);
  const [result] = await review(c,member,[draft],[lead],input.currentCompanyId);
  if (result.gates.some(g => g.status === 'blocked')) throw new GateError(result.gates);
  if (status === 'manually_sent' && draft.status !== 'ready_for_manual_send') throw new ApiError(409,'请先核对并定稿');
  const {rows:[updated]} = await c.query<Draft>(`UPDATE prospect_outreach_drafts SET status=$4,invalidated_reason=NULL,
    gates_snapshot_json=$5,version=version+1,updated_at=now() WHERE ${scope} AND id=$3 RETURNING ${columns}`,
    [...args,status,JSON.stringify(result.gates)]);
  return {...result,...updated};
}

export function finalizeOutreachDraft(member: string, id: string, input: OutreachReviewInput) {
  return store.transaction(async c => {
    await lockMember(c,member);
    return advanceDraft(c,member,id,input,'ready_for_manual_send');
  });
}

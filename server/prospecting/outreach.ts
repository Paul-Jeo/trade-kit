import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { canReleaseUnconfirmedSend, canSendOutreach, contactEmails, evaluateOutreachGates, followupStop, identityKeys, recomputeLeadDossier, sendReleaseWaitMinutes } from '../../src/prospect-rules.ts';
import type { BatchGenerateOutreachInput, BatchGenerateOutreachResult, BatchSendOutreachInput, BatchSendOutreachResult,
  ContactEvent, OutreachGate, OutreachReviewInput, ProspectEvidence, ProspectOutreachDraft, SaveOutreachDraftInput,
  SendOutreachInput, SendOutreachResult } from '../../src/prospect-types.ts';
import { ApiError } from '../api-error.ts';
import { uuidPattern } from '../api-plugin.ts';
import { catalogState } from '../crm/sidecar.ts';
import { hash, lockWorkspaceTx, store, workspaceId } from '../store.ts';
import { draftText, resolveConfiguredModel, writeDraft, type DraftContext, type DraftText } from './agent.ts';
import { leadColumns, readEvidence, readLead, summary, type LeadRow } from './dossier.ts';
import { ProspectMailRejected, type Providers, type ProspectMailReceipt } from './service.ts';
import { directory, lockMember, priorContact, prospectTransaction, scope, writeContact } from './store.ts';

type Draft = Omit<ProspectOutreachDraft,'lead' | 'gates'>;
const columns = `id,lead_id AS "leadId",model_subject AS "modelSubject",model_body AS "modelBody",
  edited_subject AS "editedSubject",edited_body AS "editedBody",sender_company_id AS "senderCompanyId",
  recipient_name AS "recipientName",recipient_email AS "recipientEmail",status,invalidated_reason AS "invalidatedReason",
  sender_email AS "senderEmail",mail_channel AS "mailChannel",provider_message_id AS "providerMessageId",
  CASE WHEN status <> 'sent' AND NOT send_rejected THEN send_op_id END AS "pendingSendOpId",
  CASE WHEN status <> 'sent' AND NOT send_rejected THEN send_claimed_at END AS "sendClaimedAt",
  provider_thread_id AS "providerThreadId",sent_at AS "sentAt",send_error AS "sendError",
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
    jsonb_to_recordset(CASE WHEN jsonb_typeof(w.data->'companies')='array' THEN w.data->'companies' ELSE '[]'::jsonb END)
      company(id text, disabled boolean)
    WHERE w.workspace_id=$1 AND company.disabled IS NOT TRUE`,[workspaceId]);
  const activeCompanyIds = companies.rows.map(row => row.id);
  const history = await c.query<{lead_id:string; contact_email:string; event_kind:ContactEvent}>(`
    SELECT lead_id,contact_email,event_kind FROM prospect_contact_logs WHERE workspace_id=$1 AND event_kind NOT IN ('manual_first_touch','auto_sent')
      AND ((member_id=$2 AND lead_id=ANY($3)) OR (contact_email<>'' AND contact_email=ANY($4)
        AND event_kind IN ('bounced','unsubscribed','refused')))`,[workspaceId,member,ids,drafts.map(d => d.recipientEmail)]);
  const byId = new Map(leads.map(l => [l.id,l]));
  return drafts.map((draft): ProspectOutreachDraft => {
    const lead = summary(byId.get(draft.leadId)!,index);
    const proofs = byLead.get(lead.id) ?? [];
    const dnc = lead.dnc || recipientKeys(draft.recipientEmail).some(k => index.blocked.has(k));
    const dossier = recomputeLeadDossier(proofs,dnc,lead);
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
  if (draft?.status === 'sending' || draft?.status === 'sent') throw new ApiError(409,'开发信正在发送或已发送，不能重复操作');
}

export function saveOutreachDraft(member: string, id: string, input: SaveOutreachDraftInput, client?: PoolClient) {
  return saveDraft(member,id,input,undefined,client).then(({draft}) => draft);
}

function saveDraft(member: string, id: string, input: SaveOutreachDraftInput, generated?: DraftText | null, client?: PoolClient) {
  return prospectTransaction(client,async c => {
    await lockMember(c,member);
    const lead = await readLead(c,member,id,true);
    const args = [workspaceId,member,id];
    const {rows:[old]} = await c.query<Draft>(`SELECT ${columns} FROM prospect_outreach_drafts
      WHERE ${scope} AND lead_id=$3 FOR UPDATE`,args);
    if (generated !== undefined && old) {
      // A concurrent editor may have saved while the model was running. Always keep their version.
      checkVersion(old);
      return {draft:(await review(c,member,[old],[lead],input.currentCompanyId))[0],existing:true};
    }
    if (generated === null) throw new ApiError(409,'草稿已变化，请刷新后重试');
    if (old && input.createOnly) throw new ApiError(409,'该企业已存在开发信草稿，请刷新查看最新版本');
    if (old && input.version === undefined) throw new ApiError(409,'缺少开发信版本，请刷新后再保存');
    checkVersion(old,input.version);
    const modelSubject = old?.modelSubject ?? generated?.subject ?? 'Purchasing enquiries for ' + lead.companyName;
    const modelBody = old?.modelBody ?? generated?.body ?? `Hello,\n\nCould you let me know who handles supplier enquiries at ${lead.companyName}? I would be happy to share product details if useful.\n\nBest regards`;
    const now = new Date().toISOString();
    const draft: Draft = {id:old?.id ?? randomUUID(),leadId:id,modelSubject,modelBody,
      senderCompanyId:input.senderCompanyId ?? old?.senderCompanyId ?? '',
      recipientName:input.recipientName ?? old?.recipientName ?? (generated ? lead.companyName : ''),
      recipientEmail:(input.recipientEmail ?? old?.recipientEmail ?? lead.email ?? '').trim().toLowerCase(),
      editedSubject:input.editedSubject ?? old?.editedSubject ?? modelSubject,
      editedBody:input.editedBody ?? old?.editedBody ?? modelBody,
      senderEmail:'',mailChannel:'',providerMessageId:null,providerThreadId:null,sentAt:null,sendError:null,
      status:'internal_draft',invalidatedReason:null,version:(old?.version ?? 0)+1,createdAt:old?.createdAt ?? now,updatedAt:now};
    const [result] = await review(c,member,[draft],[lead],input.currentCompanyId);
    if (generated && result.lead.dnc) throw new ApiError(409,'该企业已禁联');
    if (result.lead.dnc) {
      result.status = 'invalidated';
      result.invalidatedReason = '永久禁联';
    }
    await c.query(`INSERT INTO prospect_outreach_drafts(workspace_id,member_id,lead_id,id,model_subject,model_body,
        sender_company_id,recipient_name,recipient_email,edited_subject,edited_body,status,invalidated_reason,gates_snapshot_json,updated_at,recipient_keys)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
      ON CONFLICT(workspace_id,member_id,lead_id) DO UPDATE SET
        sender_company_id=$7,recipient_name=$8,recipient_email=$9,edited_subject=$10,edited_body=$11,status=$12,send_error=NULL,
        invalidated_reason=$13,gates_snapshot_json=$14,updated_at=$15,recipient_keys=$16,version=prospect_outreach_drafts.version+1`,
      [...args,draft.id,modelSubject,modelBody,draft.senderCompanyId,draft.recipientName,draft.recipientEmail,
        draft.editedSubject,draft.editedBody,result.status,result.invalidatedReason,JSON.stringify(result.gates),now,recipientKeys(draft.recipientEmail)]);
    return {draft:result,existing:false};
  });
}

async function lockDraft(c: PoolClient, member: string, id: string) {
  const {rows:[row]} = await c.query<Draft & {send_op_id:string | null; send_payload_hash:string | null; send_rejected:boolean;
    send_claimed_at:Date | string | null}>(
    `SELECT ${columns},send_op_id,send_payload_hash,send_rejected,send_claimed_at FROM prospect_outreach_drafts
      WHERE ${scope} AND id=$3 FOR UPDATE`,[workspaceId,member,id]);
  if (!row) throw new ApiError(404,'未找到开发信');
  const {send_op_id:opId,send_payload_hash:payloadHash,send_rejected:rejected,send_claimed_at:claimed,...draft} = row;
  // Rows locked before claim times were recorded fall back to their last update.
  const claimedMs = (claimed ?? draft.updatedAt) ? new Date(claimed ?? draft.updatedAt).getTime() : NaN;
  const claimedAt = Number.isFinite(claimedMs) ? new Date(claimedMs).toISOString() : null;
  return {draft,opId,payloadHash,rejected,claimedAt};
}

export async function advanceDraft(c: PoolClient, member: string, id: string, input: OutreachReviewInput,
  status: 'ready_for_manual_send' | 'manually_sent') {
  const {draft,opId,rejected} = await lockDraft(c,member,id);
  if (status === 'manually_sent' && opId && !rejected) throw new ApiError(409,'请先核实原邮件的发送结果');
  return advanceLocked(c,member,draft,input,status);
}

async function advanceLocked(c: PoolClient, member: string, draft: Draft, input: OutreachReviewInput,
  status: 'ready_for_manual_send' | 'ready_to_send' | 'manually_sent' | 'sending') {
  checkVersion(draft,input.version);
  const lead = await readLead(c,member,draft.leadId,true);
  await lockContactDirectory(c);
  const [result] = await review(c,member,[draft],[lead],input.currentCompanyId);
  if (result.gates.some(g => g.status === 'blocked')) throw new GateError(result.gates);
  if (status === 'sending' && !canSendOutreach(draft.status)) throw new ApiError(409,'请先核对并定稿');
  if (status === 'manually_sent' && draft.status !== 'ready_for_manual_send') throw new ApiError(409,'请先核对并定稿');
  const {rows:[updated]} = await c.query<Draft>(`UPDATE prospect_outreach_drafts SET status=$4,invalidated_reason=NULL,send_error=NULL,
    gates_snapshot_json=$5,version=version+1,updated_at=now() WHERE ${scope} AND id=$3 RETURNING ${columns}`,
    [workspaceId,member,draft.id,status,JSON.stringify(result.gates)]);
  return {...result,...updated};
}

export function finalizeOutreachDraft(member: string, id: string, input: OutreachReviewInput) {
  return store.transaction(async c => {
    await lockMember(c,member);
    return advanceDraft(c,member,id,input,'ready_for_manual_send');
  });
}

async function prepareDraft(member: string, leadId: string, companyId?: string): Promise<DraftContext | null> {
  return store.transaction(async c => {
    const lead = await readLead(c,member,leadId);
    if (summary(lead,await directory(c)).dnc) throw new ApiError(409,'该企业已禁联');
    const existing = await c.query(`SELECT 1 FROM prospect_outreach_drafts WHERE ${scope} AND lead_id=$3`,
      [workspaceId,member,leadId]);
    if (existing.rowCount) return null;
    const {rows:[row]} = await c.query<{query:string; sender:string}>(`SELECT b.query,coalesce((
      SELECT coalesce(nullif(s."nameEn",''),s.name) FROM workspace_state w,
        jsonb_to_recordset(CASE WHEN jsonb_typeof(w.data->'companies')='array' THEN w.data->'companies' ELSE '[]'::jsonb END)
          s(id text,name text,"nameEn" text,disabled boolean)
      WHERE w.workspace_id=$1 AND s.id=$4 AND s.disabled IS NOT TRUE LIMIT 1),'') AS sender
      FROM prospect_batches b WHERE ${scope} AND b.id=$3`,[workspaceId,member,lead.sourceBatchId,companyId]);
    const evidence = (await readEvidence(c,member,[leadId])).filter(e => e.status === 'active' && e.verdict !== 'contradicts')
      .slice(-4).map(e => e.excerpt.slice(0,500));
    return {companyName:lead.companyName,country:lead.country ?? '',query:row?.query ?? '',sender:row?.sender ?? '',evidence};
  });
}

export async function batchGenerateOutreachDrafts(member: string, input: BatchGenerateOutreachInput,
  providers: Providers = {}): Promise<BatchGenerateOutreachResult> {
  if (!Array.isArray(input.leadIds) || !input.leadIds.length || input.leadIds.length > 100)
    throw new ApiError(400,'每次请选择 1 至 100 家企业');
  const items: BatchGenerateOutreachResult['items'] = [];
  const company = input.senderCompanyId ?? input.currentCompanyId;
  const attempted = new Set<string>();
  const model = providers.complete ?? (await resolveConfiguredModel());
  const generate = providers.draft ?? (context => writeDraft(context,model));
  async function processLead(leadId: string, index: number) {
    try {
      if (typeof leadId !== 'string' || !uuidPattern.test(leadId)) throw new ApiError(400,'潜客编号无效');
      const id = leadId.toLowerCase();
      if (attempted.has(id)) throw new ApiError(409,'该企业已在本批次中处理');
      attempted.add(id);
      const context = await prepareDraft(member,id,company);
      // No database connection or member lock is held during model execution.
      const generated = context ? draftText(await generate(context,member)) : null;
      const {draft,existing} = await saveDraft(member,id,{senderCompanyId:company,currentCompanyId:input.currentCompanyId},generated);
      items[index] = {leadId,ok:true,draft,generation:existing ? 'existing' : providers.draft || model ? 'model' : 'template'};
    } catch (error) {
      items[index] = {leadId,ok:false,error:error instanceof ApiError ? error.message : '生成失败，请重试'};
    }
  }
  for (let i=0; i<input.leadIds.length; i+=3)
    await Promise.all(input.leadIds.slice(i,i+3).map((id,j) => processLead(id,i+j)));
  return {items};
}

function mailSender(providers: Providers) {
  if (!providers.mailSender) throw new ApiError(503,'MAIL_CHANNEL_NOT_CONFIGURED');
  return providers.mailSender;
}

export async function sendOutreachDraft(member: string, id: string, input: SendOutreachInput,
  providers: Providers): Promise<SendOutreachResult> {
  const sender = mailSender(providers);
  const box = providers.mailbox;
  if (box) {
    if ((input.senderEmail && input.senderEmail !== box.senderEmail) ||
        (input.mailChannel && input.mailChannel !== box.mailChannel) ||
        (input.currentCompanyId && input.currentCompanyId !== box.companyId))
      throw new ApiError(403,'发件邮箱与当前绑定不一致');
    input = {...input,senderEmail:box.senderEmail,mailChannel:box.mailChannel,currentCompanyId:box.companyId};
  }
  const opId = 'mail:'+hash([id,input.opId]);
  const idempotencyKey = hash([workspaceId,member,opId]);
  const digest = hash([id,input.opId,input.currentCompanyId,input.senderEmail,input.mailChannel]);
  const claim = await store.transaction(async c => {
    await lockMember(c,member);
    const log = await priorContact(c,member,opId,digest);
    if (log) return {log};
    const attempt = await lockDraft(c,member,id);
    const {draft} = attempt;
    const message = {to:draft.recipientEmail,recipientName:draft.recipientName,subject:draft.editedSubject,
      body:draft.editedBody,senderEmail:input.senderEmail,mailChannel:input.mailChannel,idempotencyKey};
    const payloadHash = hash([draft.senderCompanyId,message]);
    if (attempt.opId === input.opId && attempt.payloadHash !== payloadHash)
      throw new ApiError(409,'邮件内容或发件账号已变更，不能沿用原发送编号');
    if (attempt.opId && !attempt.rejected) {
      if (attempt.opId !== input.opId) throw new ApiError(409,'原发送结果尚未确认，请使用原操作编号查询回执');
      return {draft,message,payloadHash,recover:true,claimedAt:attempt.claimedAt};
    }
    if (input.lookupOnly) throw new ApiError(409,'没有待核实的发件记录');
    let ready = draft;
    if (input.finalizeAndSend && draft.status === 'internal_draft') {
      if (!input.version) throw new ApiError(409,'请刷新后核对开发信版本');
      ready = await advanceLocked(c,member,draft,input,'ready_to_send');
    }
    const sending = await advanceLocked(c,member,ready,ready === draft ? input : {...input,version:ready.version},'sending');
    await c.query(`UPDATE prospect_outreach_drafts SET send_op_id=$4,send_payload_hash=$5,send_claimed_at=$6,send_rejected=false,
      sender_email=coalesce($7,''),mail_channel=coalesce($8,'')
      WHERE ${scope} AND id=$3`,[workspaceId,member,id,input.opId,payloadHash,new Date().toISOString(),input.senderEmail,input.mailChannel]);
    return {draft:sending,message,payloadHash,recover:false,claimedAt:null};
  });
  if (claim.log) return {log:claim.log,draft:(await listOutreachDrafts(member,claim.log.leadId))[0]};
  const {draft} = claim;
  const args = [workspaceId,member,id,draft.version];
  let receipt: ProspectMailReceipt | null | undefined;
  if (claim.recover) {
    receipt = await sender.lookup?.(idempotencyKey,member);
    if (!receipt) {
      // The mailbox reports nothing for this send. Only an explicit request may unlock the draft,
      // and only once the mailbox has had time to index a mail it really accepted.
      if (!input.releaseIfMissing) throw new ApiError(409,'尚未查到原发送回执，请稍后再次核实');
      if (!canReleaseUnconfirmedSend(claim.claimedAt)) {
        throw new ApiError(409,`刚发送不久，邮箱可能还没记录这封邮件，请 ${sendReleaseWaitMinutes(claim.claimedAt)} 分钟后再核实`);
      }
      return releaseUnconfirmedSend(member,id,input.opId);
    }
  } else {
    try {
      receipt = await sender.send(claim.message,member);
    } catch (error) {
      const rejected = error instanceof ProspectMailRejected;
      const message = rejected ? '邮件服务拒绝发送，请检查后重试' : '发送结果未确认，请使用原操作编号查询回执';
      await store.pool.query(`UPDATE prospect_outreach_drafts SET status='send_failed',send_error=$5,send_rejected=$6,
        version=version+1,updated_at=now() WHERE ${scope} AND id=$3 AND version=$4 AND status='sending'`,[...args,message,rejected]);
      throw new ApiError(502,message);
    }
  }
  const {providerMessageId,providerThreadId,senderEmail,mailChannel,sentAt} = receipt;
  return store.transaction(async c => {
    await lockMember(c,member);
    const prior = await priorContact(c,member,opId,digest);
    if (prior) {
      const {draft:sent} = await lockDraft(c,member,id);
      const [updated] = await review(c,member,[sent],[await readLead(c,member,sent.leadId)]);
      return {draft:updated,log:prior};
    }
    const {rows:[sent]} = await c.query<Draft>(`UPDATE prospect_outreach_drafts SET status='sent',provider_message_id=$5,
      provider_thread_id=$6,sender_email=$7,mail_channel=$8,sent_at=coalesce($9,send_claimed_at),send_error=NULL,invalidated_reason=NULL,
      version=version+1,updated_at=now() WHERE ${scope} AND id=$3 AND version=$4 AND send_op_id=$10
      AND send_payload_hash=$11 AND NOT send_rejected RETURNING ${columns}`,
      [...args,providerMessageId,providerThreadId,senderEmail,mailChannel,sentAt,input.opId,claim.payloadHash]);
    if (!sent) throw new ApiError(409,'发送状态已变化，请核对发件箱');
    if (!sent.sentAt) throw new ApiError(409,'缺少原发送时间，请核对发件箱');
    const [updated] = await review(c,member,[sent],[await readLead(c,member,sent.leadId)]);
    // A stop may have arrived while the provider was sending.
    const {rows:[last]} = await c.query<{event_kind:ContactEvent}>(`SELECT event_kind FROM prospect_contact_logs
      WHERE ${scope} AND lead_id=$3 AND event_kind NOT IN ('manual_first_touch','auto_sent')
      ORDER BY created_at DESC,id LIMIT 1`,[workspaceId,member,sent.leadId]);
    const blocked = updated.gates.find(g => g.status === 'blocked');
    const stop = followupStop(updated.lead.dnc,last?.event_kind) ??
      (blocked ? {status:'cancelled' as const,cancelReason:blocked.reason} : null);
    const log = await writeContact(c,member,digest,{opId,leadId:draft.leadId,draftId:id,eventKind:'auto_sent',
      contactEmail:draft.recipientEmail,occurredAt:new Date(sent.sentAt).toISOString(),providerMessageId,providerThreadId,mailChannel},stop);
    return {draft:updated,log};
  });
}

// The user confirmed that the mail never arrived anywhere, after the mailbox had time to index it.
// Unlock the draft the way a rejected send is unlocked. A new send uses a new operation id, so the
// original one can never be delivered twice.
function releaseUnconfirmedSend(member: string, id: string, opId: string): Promise<SendOutreachResult> {
  return store.transaction(async c => {
    await lockMember(c,member);
    const attempt = await lockDraft(c,member,id);
    if (attempt.opId !== opId || attempt.rejected) throw new ApiError(409,'发送状态已变化，请刷新后核对');
    const {rows:[updated]} = await c.query<Draft>(`UPDATE prospect_outreach_drafts SET send_rejected=true,send_error=$5,
        version=version+1,updated_at=now() WHERE ${scope} AND id=$3 AND send_op_id=$4 AND NOT send_rejected
      RETURNING ${columns}`,[workspaceId,member,id,opId,'已核实原邮件没有发出，可以重新编辑发送']);
    if (!updated) throw new ApiError(409,'发送状态已变化，请刷新后核对');
    const [draft] = await review(c,member,[updated],[await readLead(c,member,updated.leadId)]);
    return {draft,released:true as const};
  });
}

export async function batchSendOutreachDrafts(member: string, input: BatchSendOutreachInput,
  providers: Providers): Promise<BatchSendOutreachResult> {
  mailSender(providers);
  const {draftIds,versions,...options} = input;
  const items: BatchSendOutreachResult['items'] = [];
  const attempted = new Set<string>();
  for (const draftId of draftIds) {
    try {
      if (!uuidPattern.test(draftId)) throw new ApiError(400,'开发信编号无效');
      if (attempted.has(draftId)) throw new ApiError(409,'该开发信已在本批次中处理');
      attempted.add(draftId);
      const version = versions?.[draftId];
      if (versions && !version) throw new ApiError(409,'缺少开发信版本，请刷新');
      const sent = await sendOutreachDraft(member,draftId,{...options,draftId,version},providers);
      items.push({draftId,ok:true,...sent});
    } catch (error) {
      items.push({draftId,ok:false,error:error instanceof ApiError ? error.message : '请核对发送状态',
        gates:error instanceof GateError ? error.gates : undefined});
    }
  }
  return {items};
}

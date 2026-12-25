import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { computeFollowupSchedule, followupStop, permanentStop } from '../../src/prospect-rules.ts';
import type { ContactEvent, ContactEventInput, FollowupAction, FollowupQueue, MarkSentInput,
  ProspectContactLog, ProspectFollowup } from '../../src/prospect-types.ts';
import { ApiError } from '../api-error.ts';
import { upsertCustomersBatchTx } from '../crm/import.ts';
import { hash, store, workspaceId } from '../store.ts';
import { leadColumns, readEvidence, readLead, summary, type LeadRow } from './dossier.ts';
import { advanceDraft, contactAddresses, lockContactDirectory, recipientKeys } from './outreach.ts';
import { directory, lockMember, scope } from './store.ts';

const logColumns = `id,lead_id AS "leadId",draft_id AS "draftId",event_kind AS "eventKind",op_id AS "opId",
  contact_email AS "contactEmail",note,occurred_at AS "occurredAt",created_at AS "createdAt"`;
const followupColumns = `id,lead_id AS "leadId",draft_id AS "draftId",contact_log_id AS "contactLogId",
  step_kind AS "stepKind",due_at AS "dueAt",status,cancel_reason AS "cancelReason",resolved_at AS "resolvedAt",
  created_at AS "createdAt",updated_at AS "updatedAt"`;

async function blockPermanently(c: PoolClient, lead: LeadRow, email: string, input: ContactEventInput) {
  const index = await directory(c);
  const keys = [...new Set([...lead.keys,...recipientKeys(email)])];
  const ids = new Set(keys.flatMap(k => index.customers.get(k) ?? []));
  if (lead.crmCustomerId) ids.add(lead.crmCustomerId);
  if (lead.linkedCrmCustomerId) ids.add(lead.linkedCrmCustomerId);
  const links = await c.query<{customer_id:string}>(`SELECT DISTINCT unnest(ARRAY[crm_customer_id,linked_crm_customer_id]) AS customer_id
    FROM prospect_leads WHERE workspace_id=$1 AND identity_keys && $2`,[workspaceId,keys]);
  for (const row of links.rows) if (row.customer_id) ids.add(row.customer_id);
  for (const [key,customers] of index.customers) {
    if (customers.some(id => ids.has(id)) && !keys.includes(key)) keys.push(key);
  }
  const reason = followupStop(true,input.eventKind)!.cancelReason;
  await c.query(`INSERT INTO prospect_dnc_registry(workspace_id,identity_key,reason)
    SELECT $1,unnest($2::text[]),$3 ON CONFLICT DO NOTHING`,[workspaceId,keys,reason]);
  const customers = [...ids];
  const existing = await c.query<{customer_id:string}>(`SELECT customer_id FROM crm_profiles
    WHERE workspace_id=$1 AND customer_id=ANY($2)`,[workspaceId,customers]);
  const missing = customers.filter(id => index.byId.has(id) && !existing.rows.some(p => p.customer_id === id));
  for (const customerId of missing) {
    await upsertCustomersBatchTx(c,{items:[{customerId,doNotContact:true}]},input.opId);
  }
  await c.query(`UPDATE crm_profiles SET do_not_contact=true,dnc_reason=$3,dnc_at=now(),version=version+1,updated_at=now()
    WHERE workspace_id=$1 AND customer_id=ANY($2) AND dnc_at IS NULL`,[workspaceId,customers,reason]);
  const args = [workspaceId,keys,customers,reason];
  await c.query(`WITH affected AS (
      SELECT l.member_id,l.id FROM prospect_leads l LEFT JOIN prospect_outreach_drafts d
        ON (d.workspace_id,d.member_id,d.lead_id)=(l.workspace_id,l.member_id,l.id)
      WHERE l.workspace_id=$1 AND (l.identity_keys && $2 OR d.recipient_keys && $2 OR l.crm_customer_id=ANY($3)
        OR l.linked_crm_customer_id=ANY($3))
    ), invalidated AS (
      UPDATE prospect_outreach_drafts SET status='invalidated',invalidated_reason=$4,version=version+1,updated_at=now()
      WHERE workspace_id=$1 AND (member_id,lead_id) IN (SELECT * FROM affected) AND status<>'manually_sent'
    ) UPDATE prospect_followups SET status='blocked_dnc',cancel_reason=$4,resolved_at=now(),updated_at=now()
      WHERE workspace_id=$1 AND (member_id,lead_id) IN (SELECT * FROM affected) AND status='scheduled'`,args);
}

export function contact(member: string, id: string, input: ContactEventInput | MarkSentInput): Promise<ProspectContactLog> {
  return store.transaction(async c => {
    const event = 'eventKind' in input ? input.eventKind : null;
    const permanent = !!event && permanentStop(event);
    await lockMember(c,member,permanent || event === 'bounced');
    const digest = hash({id,input});
    const key = [workspaceId,member,input.opId];
    const {rows:[prior]} = await c.query<ProspectContactLog & {digest:string}>(`SELECT ${logColumns},request_hash AS digest
      FROM prospect_contact_logs WHERE ${scope} AND op_id=$3`,key);
    if (prior) {
      const {digest:previous,...receipt} = prior;
      if (previous !== digest) throw new ApiError(409,'操作编号已用于其他请求');
      return receipt;
    }
    let leadId: string, draftId: string | null, email: string;
    if ('eventKind' in input) {
      const lead = await readLead(c,member,id,true);
      leadId = lead.id;
      const {rows:[draft]} = await c.query(`SELECT id,recipient_email,status FROM prospect_outreach_drafts
        WHERE ${scope} AND lead_id=$3`,[workspaceId,member,id]);
      draftId = draft?.id ?? null;
      const verified = draft && (draft.status === 'manually_sent' ||
        contactAddresses(await readEvidence(c,member,[id])).includes(draft.recipient_email));
      email = verified ? draft.recipient_email : lead.email?.trim().toLowerCase() ?? '';
      if (permanent) {
        await lockContactDirectory(c);
        await blockPermanently(c,lead,email,input);
      } else {
        const stop = followupStop(false,input.eventKind)!;
        await c.query(`UPDATE prospect_followups SET status=$4,cancel_reason=$5,resolved_at=now(),updated_at=now()
          WHERE workspace_id=$1 AND status='scheduled' AND ((member_id=$2 AND lead_id=$3)
            OR ($6 AND $7<>'' AND (member_id,draft_id) IN (SELECT member_id,id FROM prospect_outreach_drafts
              WHERE workspace_id=$1 AND recipient_email=$7)))`,
          [workspaceId,member,id,stop.status,stop.cancelReason,input.eventKind === 'bounced',email]);
      }
    } else {
      const draft = await advanceDraft(c,member,id,input,'manually_sent');
      leadId = draft.leadId;
      draftId = draft.id;
      email = draft.recipientEmail;
    }
    const at = input.occurredAt ?? new Date().toISOString();
    const {rows:[log]} = await c.query<ProspectContactLog>(`INSERT INTO prospect_contact_logs(workspace_id,member_id,op_id,
      request_hash,id,lead_id,draft_id,event_kind,contact_email,note,occurred_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING ${logColumns}`,
      [...key,digest,randomUUID(),leadId,draftId,event ?? 'manual_first_touch',email,input.note ?? '',at]);
    if (!event) {
      for (const step of computeFollowupSchedule(at)) await c.query(`INSERT INTO prospect_followups(
        workspace_id,member_id,id,lead_id,draft_id,contact_log_id,step_kind,due_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [workspaceId,member,randomUUID(),leadId,draftId,log.id,step.stepKind,step.dueAt]);
    }
    return log;
  });
}

async function queueRows(c: PoolClient, member: string, leadId?: string) {
  const args = [workspaceId,member,leadId];
  const {rows} = await c.query<ProspectFollowup>(`SELECT ${followupColumns} FROM prospect_followups
    WHERE ${scope} AND ($3::uuid IS NULL OR lead_id=$3) ORDER BY due_at,id`,args);
  const leads = await c.query<LeadRow>(`SELECT ${leadColumns} FROM prospect_leads
    WHERE ${scope} AND id=ANY($3)`,[workspaceId,member,rows.map(f => f.leadId)]);
  const index = await directory(c);
  const byId = new Map(leads.rows.map(l => [l.id,summary(l,index)]));
  const {rows:logs} = await c.query<ProspectContactLog>(`SELECT ${logColumns} FROM prospect_contact_logs
    WHERE ${scope} AND ($3::uuid IS NULL OR lead_id=$3) ORDER BY created_at DESC,id`,args);
  const stops = new Map<string,ContactEvent>();
  for (const log of logs) {
    if (log.eventKind !== 'manual_first_touch') {
      if (!stops.has(log.leadId)) stops.set(log.leadId,log.eventKind);
    }
    else if (recipientKeys(log.contactEmail).some(k => index.blocked.has(k))) byId.get(log.leadId)!.dnc = true;
  }
  const followups = rows.map(row => {
    const lead = byId.get(row.leadId)!;
    const stop = followupStop(lead.dnc,stops.get(lead.id));
    return {...row,lead,stopped:!!stop || row.status === 'cancelled' || row.status === 'blocked_dnc',stop};
  });
  return {followups,logs};
}

export function listFollowups(member: string): Promise<FollowupQueue> {
  return store.transaction(async c => {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const {logs,followups} = await queueRows(c,member);
    return {logs,followups:followups.map(({stop:_,...row}) => row)};
  });
}

export async function resolveFollowup(member: string, id: string, action: FollowupAction) {
  const result = await store.transaction(async c => {
    await lockMember(c,member);
    const args = [workspaceId,member,id];
    const {rows:[target]} = await c.query(`SELECT lead_id FROM prospect_followups WHERE ${scope} AND id=$3`,args);
    if (!target) throw new ApiError(404,'未找到跟进记录');
    await readLead(c,member,target.lead_id,true);
    await c.query(`SELECT id FROM prospect_followups WHERE ${scope} AND id=$3 FOR UPDATE`,args);
    await lockContactDirectory(c);
    const {followups} = await queueRows(c,member,target.lead_id);
    const row = followups.find(f => f.id === id)!;
    if (row.status !== 'scheduled') return null;
    const status = row.stop?.status ?? (action === 'complete' ? 'completed' : 'cancelled');
    const reason = row.stop?.cancelReason ?? (action === 'dismiss' ? '手工忽略' : null);
    const {rows:[updated]} = await c.query<ProspectFollowup>(`UPDATE prospect_followups SET status=$4,cancel_reason=$5,
      resolved_at=now(),updated_at=now() WHERE ${scope} AND id=$3 RETURNING ${followupColumns}`,[...args,status,reason]);
    return row.stop ? null : updated;
  });
  // Commit the stop even when completion must be refused.
  if (!result) throw new ApiError(409,'已停发或已处理，请刷新跟进列表');
  return result;
}

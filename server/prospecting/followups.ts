import type { PoolClient } from 'pg';
import { isCrmInstant } from '../../src/crm-domain.ts';
import { followupStop, permanentStop } from '../../src/prospect-rules.ts';
import { CONTACT_EVENTS, type ProspectAnalyticsRepliedLead, type ProspectAnalyticsSummary,
  type SyncRepliesInput, type SyncRepliesResult } from '../../src/prospect-types.ts';
import type { ContactEvent, ContactEventInput, FollowupAction, FollowupQueue, MarkSentInput,
  ProspectContactLog, ProspectFollowup } from '../../src/prospect-types.ts';
import { ApiError } from '../api-error.ts';
import { upsertCustomersBatchTx } from '../crm/import.ts';
import { hash, store, workspaceId } from '../store.ts';
import { leadColumns, readEvidence, readLead, summary, type LeadRow } from './dossier.ts';
import { advanceDraft, contactAddresses, lockContactDirectory, recipientKeys } from './outreach.ts';
import type { Providers } from './service.ts';
import { directory, lockMember, logColumns, priorContact, scope, writeContact } from './store.ts';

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
      WHERE workspace_id=$1 AND (member_id,lead_id) IN (SELECT * FROM affected) AND status NOT IN ('manually_sent','sent','sending')
    ) UPDATE prospect_followups SET status='blocked_dnc',cancel_reason=$4,resolved_at=now(),updated_at=now()
      WHERE workspace_id=$1 AND (member_id,lead_id) IN (SELECT * FROM affected) AND status='scheduled'`,args);
}

type MailEvent = Pick<ProspectContactLog,'providerMessageId' | 'providerThreadId' | 'mailChannel'>;

export function contact(member: string, id: string, input: ContactEventInput | MarkSentInput): Promise<ProspectContactLog>;
export function contact(member: string, id: string, input: ContactEventInput, mail: MailEvent): Promise<ProspectContactLog | null>;
export function contact(member: string, id: string, input: ContactEventInput | MarkSentInput, mail?: MailEvent) {
  return store.transaction(async c => {
    const event = 'eventKind' in input ? input.eventKind : null;
    const permanent = !!event && permanentStop(event);
    await lockMember(c,member,permanent || event === 'bounced');
    if (mail?.providerMessageId) {
      // An enriched event keeps its original timestamp-based op_id.
      const known = await c.query(`SELECT FROM prospect_contact_logs WHERE ${scope} AND lead_id=$3
        AND event_kind=$4 AND provider_message_id=$5 LIMIT 1`,[workspaceId,member,id,event,mail.providerMessageId]);
      if (known.rowCount) return null;
    }
    const digest = mail ? hash(input.opId) : hash({id,input});
    const prior = await priorContact(c,member,input.opId,digest);
    if (prior) return mail ? null : prior;
    let leadId: string, draftId: string | null, email: string;
    if ('eventKind' in input) {
      const lead = await readLead(c,member,id,true);
      leadId = lead.id;
      const {rows:[draft]} = await c.query(`SELECT id,recipient_email,status FROM prospect_outreach_drafts
        WHERE ${scope} AND lead_id=$3`,[workspaceId,member,id]);
      draftId = draft?.id ?? null;
      const verified = draft && (draft.status === 'manually_sent' || draft.status === 'sent' ||
        contactAddresses(await readEvidence(c,member,[id])).includes(draft.recipient_email));
      email = verified ? draft.recipient_email : lead.email?.trim().toLowerCase() ?? '';
      if (mail) {
        // Providers may enrich a previously timestamp-only event on the next sync.
        const existing = await c.query(`SELECT id FROM prospect_contact_logs WHERE ${scope} AND lead_id=$3
          AND event_kind=$4 AND provider_message_id IS NULL AND occurred_at=$5 AND (contact_email=$6 OR provider_thread_id=$7)
          ORDER BY created_at,id LIMIT 1 FOR UPDATE`,
          [workspaceId,member,id,event,input.occurredAt,email,mail.providerThreadId]);
        if (existing.rowCount) {
          await c.query(`UPDATE prospect_contact_logs SET provider_message_id=coalesce(provider_message_id,$4),
            provider_thread_id=coalesce(provider_thread_id,$5),mail_channel=coalesce(nullif(mail_channel,''),$6,'')
            WHERE ${scope} AND id=$3`,
            [workspaceId,member,existing.rows[0].id,mail.providerMessageId,mail.providerThreadId,mail.mailChannel]);
          return null;
        }
      }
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
    return writeContact(c,member,digest,{...mail,opId:input.opId,leadId,draftId,eventKind:event ?? 'manual_first_touch',
      contactEmail:email,note:input.note,occurredAt:input.occurredAt ?? new Date().toISOString()});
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
    if (log.eventKind !== 'manual_first_touch' && log.eventKind !== 'auto_sent') {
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

export async function prospectMetrics(c: PoolClient, member: string) {
  const args = [workspaceId,member];
  const {rows:[counts]} = await c.query(`WITH contacts AS (
    SELECT lead_id,bool_or(event_kind IN ('auto_sent','manual_first_touch')) AS sent,
      bool_or(event_kind='replied') AS replied,bool_or(event_kind='bounced') AS bounced,
      bool_or(event_kind='unsubscribed') AS unsubscribed
    FROM prospect_contact_logs WHERE ${scope} GROUP BY lead_id)
    SELECT (SELECT count(*)::int FROM prospect_leads WHERE ${scope} AND status='active') AS "totalLeads",
      (SELECT count(*)::int FROM prospect_outreach_drafts WHERE ${scope}) AS "draftCount",
      count(*) FILTER (WHERE sent)::int AS "sentCount",count(*) FILTER (WHERE sent AND replied)::int AS "repliedCount",
      count(*) FILTER (WHERE sent AND NOT bounced)::int AS "unbouncedCount",
      count(*) FILTER (WHERE sent AND bounced)::int AS "bouncedCount",count(*) FILTER (WHERE unsubscribed)::int AS "unsubscribedCount" FROM contacts`,args);
  return {...counts,replyRate:counts.sentCount ? counts.repliedCount/counts.sentCount : 0};
}

export function getProspectAnalytics(member: string): Promise<ProspectAnalyticsSummary> {
  return store.transaction(async c => {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const args = [workspaceId,member];
    const metrics = await prospectMetrics(c,member);
    const {rows:responses} = await c.query<ProspectAnalyticsRepliedLead & {kind:string}>(`SELECT * FROM (
      SELECT DISTINCT ON (lead_id,event_kind) lead_id AS "leadId",company_name AS "companyName",contact_email AS "contactEmail",
        occurred_at AS "repliedAt",event_kind AS kind FROM prospect_contact_logs l JOIN prospect_leads p USING(workspace_id,member_id)
      WHERE ${scope} AND p.id=l.lead_id AND event_kind IN ('replied','bounced')
        AND EXISTS (SELECT FROM prospect_contact_logs s WHERE s.workspace_id=$1 AND s.member_id=$2 AND s.lead_id=l.lead_id
          AND s.event_kind IN ('auto_sent','manual_first_touch'))
      ORDER BY lead_id,event_kind,occurred_at DESC,l.id
    ) replies ORDER BY "repliedAt" DESC,"leadId"`,args);
    const repliedLeads = responses.flatMap(({kind,...row}) => kind === 'replied' ? [row] : []);
    const bouncedLeads = responses.flatMap(({kind,repliedAt,...row}) => kind === 'bounced' ? [{...row,bouncedAt:repliedAt}] : []);
    const {rows:recentLogs} = await c.query<ProspectContactLog>(`SELECT ${logColumns} FROM prospect_contact_logs
      WHERE ${scope} ORDER BY occurred_at DESC,id LIMIT 50`,args);
    return {...metrics,repliedLeads,bouncedLeads,recentLogs};
  });
}

export async function syncProspectReplies(member: string, input: SyncRepliesInput, providers: Providers): Promise<SyncRepliesResult> {
  if (!providers.mailSync) throw new ApiError(503,'MAIL_CHANNEL_NOT_CONFIGURED');
  const box = providers.mailbox;
  if (box && input.mailChannel && box.mailChannel !== input.mailChannel) throw new ApiError(403,'邮箱与当前绑定不一致');
  const mailChannel = box?.mailChannel ?? input.mailChannel;
  const {rows} = await store.pool.query<ProspectContactLog>(`SELECT ${logColumns} FROM prospect_contact_logs
    WHERE ${scope} AND event_kind IN ('auto_sent','manual_first_touch') AND ($3::text IS NULL OR mail_channel=$3)
      AND ($4::text IS NULL OR draft_id IN (SELECT id FROM prospect_outreach_drafts WHERE ${scope}
        AND sender_email=$4 AND sender_company_id=$5))`,
    [workspaceId,member,mailChannel,box?.senderEmail,box?.companyId]);
  const since = input.since ?? (rows.length ? new Date(rows.reduce((time,row) =>
    Math.min(time,new Date(row.occurredAt).getTime()),Infinity)).toISOString() : undefined);
  const trackedEmails = [...new Set(rows.map(r => r.contactEmail))];
  const trackedThreads = [...new Set(rows.flatMap(r => r.providerThreadId ? [r.providerThreadId] : []))];
  const events = rows.length ? await providers.mailSync.fetchEvents({trackedThreads,trackedEmails,since,mailChannel},member) : [];
  const logs: ProspectContactLog[] = [];
  const lowerBound = since ? Date.parse(since) : -Infinity;
  for (const event of events) {
    if (!CONTACT_EVENTS.includes(event.eventKind) || !isCrmInstant(event.occurredAt)) continue;
    const occurred = Date.parse(event.occurredAt);
    if (occurred < lowerBound) continue;
    const email = event.contactEmail.trim().toLowerCase();
    const matches = rows.filter(row => row.contactEmail === email && (!event.leadId || row.leadId === event.leadId) &&
      (!event.draftId || row.draftId === event.draftId) &&
      (!event.providerThreadId || !row.providerThreadId || event.providerThreadId === row.providerThreadId));
    if (matches.length !== 1) continue;
    const [target] = matches;
    if (occurred < new Date(target.occurredAt).getTime()) continue;
    const {eventKind,occurredAt,note} = event;
    const providerMessageId = event.providerMessageId?.trim() || null;
    const providerThreadId = event.providerThreadId ?? target.providerThreadId;
    const opId = 'sync:'+hash([target.id,eventKind,providerMessageId || new Date(occurredAt).toISOString()]);
    const log = await contact(member,target.leadId,{eventKind,opId,occurredAt,note},
      {providerMessageId,providerThreadId,mailChannel:target.mailChannel});
    if (log) logs.push(log);
  }
  return {syncedCount:logs.length,repliedCount:logs.filter(l => l.eventKind === 'replied').length,
    bouncedCount:logs.filter(l => l.eventKind === 'bounced').length,skippedCount:events.length-logs.length,logs};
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

import type { PoolClient } from 'pg';
import { crmFieldDiff, resolveCrmDiff } from '../../src/prospect-rules.ts';
import type { ConvertCrmInput, CrmDiffInput, ProspectConversion, ProspectCrmDiff } from '../../src/prospect-types.ts';
import { ApiError } from '../api-error.ts';
import { upsertCustomersBatchTx } from '../crm/import.ts';
import { catalogState } from '../crm/sidecar.ts';
import { hash, lockWorkspaceTx, store, workspaceId } from '../store.ts';
import { isBlocked, readLead } from './dossier.ts';
import { validate } from './service.ts';
import { directory, lockMember, scope } from './store.ts';

async function preview(c: PoolClient, member: string, id: string, input: CrmDiffInput, lock: boolean): Promise<ProspectCrmDiff> {
  const lead = await readLead(c,member,id,lock);
  if (lead.linkedCrmCustomerId) throw new ApiError(409,'该潜客已转入 CRM，请刷新');
  if (lock) {
    await lockWorkspaceTx(c);
    // Follow the CRM import lock order, including the race to initialize a legacy profile.
    await catalogState(c,' FOR UPDATE');
  }
  const index = await directory(c);
  const ids = new Set(lead.keys.flatMap(key => index.customers.get(key) ?? []));
  const customers = [...index.byId.values()];
  const candidates = customers.filter(customer => ids.has(customer.id));
  const requiresTargetSelection = !input.targetCustomerId && candidates.length > 1;
  const targetCustomerId = input.targetCustomerId ?? candidates[0]?.id ?? null;
  const target = targetCustomerId ? index.byId.get(targetCustomerId) : undefined;
  if (targetCustomerId && !target) throw new ApiError(lock ? 409 : 404,'未找到客户，请重新预览');
  let snapshot: {master: {note?: string}; profile: unknown} | undefined;
  if (target) {
    const args = [workspaceId,target.id];
    const {rows:[master]} = await c.query(`SELECT item FROM workspace_state w,
      jsonb_array_elements(w.data->'customers') item WHERE workspace_id=$1 AND item->>'id'=$2`,args);
    const {rows:[profile]} = await c.query(`SELECT to_jsonb(p) AS data FROM crm_profiles p
      WHERE workspace_id=$1 AND customer_id=$2${lock ? ' FOR UPDATE' : ''}`,args);
    snapshot = {master:master.item,profile:profile?.data};
  }
  const dnc = isBlocked(lead,index,target?.id);
  const email = lead.email?.trim().toLowerCase();
  const emailOwnedByOtherCustomer = !!email && customers.some(customer =>
    customer.id !== targetCustomerId && customer.email.trim().toLowerCase() === email);
  const diff = crmFieldDiff(lead,target && {...target,note:snapshot?.master.note ?? ''},emailOwnedByOtherCustomer);
  const crmVersionToken = hash({workspaceId,member,lead,snapshot,dnc,requiresTargetSelection,emailOwnedByOtherCustomer});
  return {...diff,targetCustomerId,candidates,requiresTargetSelection,dnc,crmVersionToken};
}

export function previewCrmDiff(member: string, id: string, input: CrmDiffInput) {
  return store.transaction(async c => {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return preview(c,member,id,input,false);
  });
}

export function convertToCrm(member: string, id: string, input: ConvertCrmInput): Promise<ProspectConversion> {
  return store.transaction(async c => {
    await lockMember(c,member);
    const key = [workspaceId,member,input.opId];
    const digest = hash({id,input});
    const {rows:[prior]} = await c.query<ProspectConversion & {digest:string}>(`SELECT request_hash AS digest,
      op_id AS "opId",lead_id AS "leadId",crm_customer_id AS "crmCustomerId",mode,applied_fields_json AS "appliedFields",
      created_at AS "convertedAt",workspace_revision::float8 AS "workspaceRevision",dnc
      FROM prospect_crm_conversions WHERE ${scope} AND op_id=$3`,key);
    if (prior) {
      const {digest:previous,...receipt} = prior;
      if (previous !== digest) throw new ApiError(409,'操作编号已用于其他请求');
      return receipt;
    }
    const diff = await preview(c,member,id,input,true);
    if (diff.requiresTargetSelection || input.crmVersionToken !== diff.crmVersionToken)
      throw new ApiError(409,'客户资料已变化，请重新预览并确认');
    const appliedFields = validate(() => resolveCrmDiff(diff.fields,input.decisions));
    const {mode,dnc,targetCustomerId} = diff;
    const result = await upsertCustomersBatchTx(c,{items:[{...appliedFields,customerId:targetCustomerId,
      ...(dnc ? {doNotContact:true} : {})}]},input.opId);
    const crmCustomerId = result.rows[0].customerId;
    if (!crmCustomerId || (targetCustomerId ? crmCustomerId !== targetCustomerId : !result.created))
      throw new ApiError(409,'客户匹配已变化，请重新预览');
    if (dnc) await c.query(`UPDATE crm_profiles SET dnc_at=now(),dnc_reason='永久禁联'
      WHERE workspace_id=$1 AND customer_id=$2 AND dnc_at IS NULL`,[workspaceId,crmCustomerId]);
    const convertedAt = new Date().toISOString();
    await c.query(`INSERT INTO prospect_crm_conversions(workspace_id,member_id,op_id,request_hash,lead_id,
      crm_customer_id,mode,decisions_json,applied_fields_json,created_at,workspace_revision,dnc)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [...key,digest,id,crmCustomerId,mode,input.decisions,appliedFields,convertedAt,result.workspaceRevision,dnc]);
    await c.query(`UPDATE prospect_leads SET linked_crm_customer_id=$4,crm_customer_id=$4,converted_at=$5,
      outreach_eligible=outreach_eligible AND NOT $6,
      outreach_ineligible_reason=CASE WHEN $6 THEN '永久禁联' ELSE outreach_ineligible_reason END
      WHERE ${scope} AND id=$3`,[workspaceId,member,id,crmCustomerId,convertedAt,dnc]);
    return {opId:input.opId,leadId:id,crmCustomerId,mode,appliedFields,convertedAt,workspaceRevision:result.workspaceRevision,dnc};
  });
}

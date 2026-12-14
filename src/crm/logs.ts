import {uid, type CrmFollowupLog, type Customer} from '../domain.ts';
import type {FeishuLogRecord} from './feishu-types.ts';
import {normCustomerKey} from './records.ts';

export function createCrmLog(
  input: Omit<CrmFollowupLog, 'id' | 'time'> & {id?: string; time?: string},
): CrmFollowupLog {
  const now = input.time || new Date().toLocaleString('zh-CN', {hour12: false});
  return {...input, id: input.id || uid(), time: now};
}

// A retry keeps its local id. A concurrent pull may have inserted the remote id already.
export function upsertFollowup(logs: CrmFollowupLog[], entry: CrmFollowupLog, previousId = entry.id): CrmFollowupLog[] {
  const hasId = logs.some(log => log.id === entry.id);
  if (!hasId && previousId === entry.id) return [entry, ...logs];
  const rows = hasId && previousId !== entry.id ? logs.filter(log => log.id !== previousId) : logs;
  return rows.map(log => log.id === entry.id || log.id === previousId ? entry : log);
}

/**
 * Filter follow-up logs belonging to a specific customer without leaking logs
 * across distinct customers that share the same name.
 */
export function logsForCustomer(
  logs: readonly CrmFollowupLog[],
  customer: Customer,
  allCustomers: readonly Customer[],
): CrmFollowupLog[] {
  const targetKey = normCustomerKey(customer.name);
  const sameNameCount = allCustomers.filter((c) => normCustomerKey(c.name) === targetKey).length;
  return logs.filter((l) => {
    if (l.customerId) return l.customerId === customer.id;
    return sameNameCount === 1 && normCustomerKey(l.customerName) === targetKey;
  });
}

/**
 * Losslessly merge follow-up logs pulled from Feishu Base into workspace `crmLogs`.
 * Deduplicates by stable `feishu-log-${record_id}` ID so re-polling never creates duplicates.
 */
export function mergeFeishuLogs(
  existing: readonly CrmFollowupLog[],
  incoming: readonly FeishuLogRecord[],
  customers: readonly Customer[],
): {logs: CrmFollowupLog[]; added: number} {
  if (!incoming.length) return {logs: [...existing], added: 0};
  const existingIds = new Set(existing.map((l) => l.id));
  const customerIdByRecordId = new Map<string, {id: string; name: string}>();
  for (const c of customers) {
    if (c.crm?.recordId) customerIdByRecordId.set(c.crm.recordId, {id: c.id, name: c.name});
  }
  const toPrepend: CrmFollowupLog[] = [];
  for (const raw of incoming) {
    const rid = String(raw.record_id || '').trim();
    const summary = String(raw.summary || '').trim();
    const detail = String(raw.detail || '').trim();
    if (!rid || (!summary && !detail)) continue;
    const id = `feishu-log-${rid}`;
    if (existingIds.has(id)) continue;
    const linkedRecId = Array.isArray(raw.customer_record_ids) ? raw.customer_record_ids[0] : undefined;
    const matched = linkedRecId ? customerIdByRecordId.get(linkedRecId) : undefined;
    // Defer an explicitly linked log until its customer arrives. Never fall back to a namesake.
    if (linkedRecId && !matched) continue;
    existingIds.add(id);
    toPrepend.push({
      id,
      time: String(raw.time || '').trim() || new Date().toLocaleString('zh-CN', {hour12: false}),
      ...(matched ? {customerId: matched.id} : {}),
      customerName: matched?.name || String(raw.customer || '').trim() || '未关联客户',
      channel: String(raw.channel || '').trim() || '飞书记录',
      actionType: String(raw.action_type || '').trim() || '跟进记录',
      summary: summary || detail.slice(0, 80),
      detail,
      owner: String(raw.owner || '').trim() || '飞书',
    });
  }
  if (!toPrepend.length) return {logs: [...existing], added: 0};
  return {logs: [...toPrepend, ...existing], added: toPrepend.length};
}

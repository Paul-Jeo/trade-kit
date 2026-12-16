import {uid, type CrmFollowupLog, type Customer} from '../domain.ts';

const normCustomerKey = (name: string) =>
  name
    .trim()
    .replace(/[ \u3000]+/g, ' ')
    .toLowerCase();

export function createCrmLog(
  input: Omit<CrmFollowupLog, 'id' | 'time'> & {id?: string; time?: string},
): CrmFollowupLog {
  const now = input.time || new Date().toLocaleString('zh-CN', {hour12: false});
  return {...input, id: input.id || uid(), time: now};
}

// Retrying a failed save updates the existing local log in place instead of creating duplicates.
export function upsertFollowup(logs: CrmFollowupLog[], entry: CrmFollowupLog): CrmFollowupLog[] {
  return logs.some(log => log.id === entry.id)
    ? logs.map(log => log.id === entry.id ? entry : log)
    : [entry, ...logs];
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

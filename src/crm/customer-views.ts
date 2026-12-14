import {money, type Customer, type Data} from '../domain.ts';
import {orderCompanyId} from '../companies.ts';
import {orderStage, type Stage} from '../orders/stage.ts';
import {addAmount, currencyBuckets, formatCurrencyBuckets, orderStageAmount, type CurrencyTotals} from '../overview-metrics.ts';

export type CustomerViewMode = 'active' | 'all' | 'prospect';

export type CustomerOrderItem = {
  id: string;
  number: string;
  date: string;
  updated: string;
  stage: Stage;
  currency: string;
  amountText: string;
  companyName: string;
};

export type CustomerSummary = {
  customer: Customer;
  orderCount: number;
  latestDate: string;
  latestStage?: Stage;
  totalSummary: string;
  orders: CustomerOrderItem[];
};

export function summarizeCustomers(data: Data, companyId?: string): CustomerSummary[] {
  const customers = data.customers ?? [];
  const companyMap = new Map((data.companies ?? []).map(c => [c.id, c.name]));

  // Index once for the whole library, including orders from other companies when no company is selected.
  const byCustomer = new Map<string, Data['quotes']>();
  for (const q of data.quotes) {
    const id = q.doc?.customerPick?.customerId;
    if (!id || q.docType !== 'order' || (companyId && orderCompanyId(q) !== companyId)) continue;
    const orders = byCustomer.get(id) ?? [];
    orders.push(q);
    byCustomer.set(id, orders);
  }

  return customers.map(customer => {
    const rawOrders = (byCustomer.get(customer.id) ?? []).sort(
      (a, b) => (b.date || '').localeCompare(a.date || '') || (b.updated || '').localeCompare(a.updated || ''),
    );
    const currencySums: CurrencyTotals = new Map();
    const orders: CustomerOrderItem[] = rawOrders.map(q => {
      const cur = q.currency || 'USD';
      const stage = orderStage(q) ?? 'quote';
      const amt = orderStageAmount(q, stage);
      addAmount(currencySums, cur, amt);
      return {
        id: q.id,
        number: q.number || '未编号',
        date: q.date || '',
        updated: q.updated || '',
        stage,
        currency: cur,
        amountText: amt !== null ? `${cur} ${money(amt, cur)}` : '待填金额',
        companyName: (q.companyId && companyMap.get(q.companyId)) || q.company?.name || '',
      };
    });

    const totalSummary = currencySums.size ? formatCurrencyBuckets(currencyBuckets(currencySums)) : '—';

    return {
      customer,
      orderCount: orders.length,
      latestDate: orders[0]?.date || '',
      latestStage: orders[0]?.stage,
      totalSummary,
      orders,
    };
  });
}

export function filterCustomerSummaries(
  summaries: readonly CustomerSummary[],
  {view, query, showDisabled}: {view: CustomerViewMode; query: string; showDisabled: boolean},
): CustomerSummary[] {
  const words = query.trim().toLowerCase();
  const filtered = summaries.filter(({customer, orderCount}) => {
    if (!showDisabled && customer.disabled) return false;
    if (view === 'active' && orderCount === 0) return false;
    if (view === 'prospect' && orderCount > 0) return false;
    if (!words) return true;
    return [customer.name, customer.contact, customer.phone, customer.email, customer.address]
      .join(' ')
      .toLowerCase()
      .includes(words);
  });

  return filtered.slice().sort((a, b) => {
    if (view === 'active') {
      return b.latestDate.localeCompare(a.latestDate) || b.orderCount - a.orderCount;
    }
    return (b.customer.updated || '').localeCompare(a.customer.updated || '');
  });
}

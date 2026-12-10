import Decimal from 'decimal.js';
import {money, type Customer, type Data} from './domain.ts';
import {orderCompanyId} from './companies.ts';
import {ordersOf} from './customers.ts';
import {orderStage, type Stage} from './order-stage.ts';
import {orderStageAmount} from './overview-metrics.ts';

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

  return customers.map(customer => {
    const rawOrders = ordersOf(data, customer.id)
      .filter(q => !companyId || orderCompanyId(q) === companyId)
      .sort(
        (a, b) => (b.date || '').localeCompare(a.date || '') || (b.updated || '').localeCompare(a.updated || ''),
      );
    const currencySums = new Map<string, Decimal>();
    const orders: CustomerOrderItem[] = rawOrders.map(q => {
      const cur = q.currency || 'USD';
      const amt = orderStageAmount(q);
      if (amt !== null) currencySums.set(cur, (currencySums.get(cur) ?? new Decimal(0)).plus(amt));
      return {
        id: q.id,
        number: q.number || '未编号',
        date: q.date || '',
        updated: q.updated || '',
        stage: orderStage(q) ?? 'quote',
        currency: cur,
        amountText: amt !== null ? `${cur} ${money(amt, cur)}` : '待填金额',
        companyName: (q.companyId && companyMap.get(q.companyId)) || q.company?.name || '',
      };
    });

    const totalSummary = [...currencySums.entries()]
      .sort((a, b) => b[1].comparedTo(a[1]) || a[0].localeCompare(b[0]))
      .map(([cur, raw]) => `${cur} ${money(raw, cur)}`)
      .join(' · ');

    return {
      customer,
      orderCount: orders.length,
      latestDate: orders[0]?.date || '',
      latestStage: orders[0]?.stage,
      totalSummary: totalSummary || '—',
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

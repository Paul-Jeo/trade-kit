import type {DocType, Product, Quote, TradeDocument} from './domain.ts';
import {isOrder} from './documents.ts';
import {orderProblems, type Section} from './order-disclosure.ts';
import type {allDocumentIssues} from './order-export.ts';

export type Stage = NonNullable<TradeDocument['stage']>;
export const stageDocs: Record<Stage, DocType[]> = {
  quote: ['quotation'],
  deal: ['proforma', 'contract'],
  shipping: ['commercial', 'packing'],
};
export const stageOrder = Object.keys(stageDocs) as Stage[];

const shippingFields = ['transport', 'loadingPlace', 'destination', 'vehicle', 'shipDate', 'marks'] as const;
// The tax number is left out: picking a saved customer fills it before any deal.
const dealFields = ['place', 'prepayment', 'balance', 'inspectionDays', 'latePolicy', 'law', 'forum', 'supplement'] as const;

export function inferStage(q: Quote): Stage {
  const products = q.schemes[0].products;
  const d = q.doc;
  const hasPacking = products.some(p => Object.entries(p.packing ?? {}).some(([key, value]) => key !== 'packing' && value.trim()));
  if (hasPacking || shippingFields.some(key => d?.[key]?.trim())) return 'shipping';
  if (products.length && products.every(p => p.quoteOnly)) return 'quote';
  if (products.some(p => p.quoteOnly) || dealFields.some(key => d?.[key]?.trim())) return 'deal';
  return 'quote';
}

export function orderStage(q: Quote): Stage | undefined {
  return isOrder(q) ? q.doc?.stage ?? inferStage(q) : undefined;
}

export function setBought(q: Quote, ids: readonly string[]): Quote {
  const bought = new Set(ids);
  const [scheme, ...rest] = q.schemes;
  const products = scheme.products.map(p => ({...p, quoteOnly: !bought.has(p.id)}));
  return {...q, schemes: [{...scheme, products}, ...rest]};
}

export function advanceToDeal(q: Quote, boughtIds: readonly string[]): Quote {
  if (!boughtIds.length) throw new Error('请至少选一款');
  return backTo(setBought(q, boughtIds), 'deal');
}

export const advanceToShipping = (q: Quote): Quote => backTo(q, 'shipping');

export function backTo(q: Quote, stage: Stage): Quote {
  return {...q, doc: {...q.doc!, stage}};
}

export function stageNewRow(q: Quote, row: Product): Product {
  const stage = orderStage(q);
  return stage === 'deal' || stage === 'shipping' ? {...row, quoteOnly: true} : row;
}

export function stageProblems(q: Quote, issues?: ReturnType<typeof allDocumentIssues>): Map<Section, number> {
  const stage = orderStage(q);
  return stage ? orderProblems(q, stageDocs[stage], issues) : new Map();
}

import {quoteIssues, type Quote, type DocType} from '../domain.ts';
import {orderDocumentTypes, documentView} from '../documents.ts';
import {reachedStageDocs} from './stage.ts';
// Ask the same document checks with empty values. Optional fields stay optional.
export function orderRequirements(order: Quote, only?: DocType) {
  const result: Record<string, DocType[]> = {};
  for (const type of orderDocumentTypes(order).filter(type => !only || type === only)) {
    const view = documentView(order, type);
    view.number = ''; view.date = ''; view.customer = ''; view.company.name = '';
    if (view.doc) for (const [key, value] of Object.entries(view.doc)) if (typeof value === 'string') (view.doc as Record<string, unknown>)[key] = '';
    for (const scheme of view.schemes) for (const product of scheme.products) {
      product.name = ''; product.unit = ''; product.quantity = ''; product.price = '';
      for (const extra of product.extras) extra.value = '';
    }
    for (const issue of quoteIssues(view)) {
      const key = issue.rowId ? `${issue.rowId}/${issue.field}` : issue.quoteField === '乙方名称' ? '买方名称' : issue.quoteField ?? (!issue.field && !issue.groupId ? '公司名称' : '');
      if (key) result[key] = [...new Set([...(result[key] ?? []), type])];
    }
  }
  return result;
}

export function filterOrderRequirements(requirements: Record<string, DocType[]>, doc: DocType): Record<string, DocType[]> {
  return Object.fromEntries(Object.entries(requirements).filter(([, docs]) => docs.includes(doc)).map(([key]) => [key, [doc]]));
}

export function stageOrderRequirements(order: Quote, only?: DocType): Record<string, DocType[]> {
  if (only) return orderRequirements(order, only);
  const allowed = new Set(reachedStageDocs(order));
  return Object.fromEntries(
    Object.entries(orderRequirements(order))
      .map(([key, docs]) => [key, docs.filter(doc => allowed.has(doc))] as const)
      .filter(([, docs]) => docs.length > 0),
  );
}

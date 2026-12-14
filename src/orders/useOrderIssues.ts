import type {Quote} from '../domain.ts';
import {useStore} from '../shared/store-context.ts';
import {allDocumentIssues} from './export.ts';

export function useOrderIssues(q: Quote) {
  const {orderView} = useStore();
  return orderView?.quote === q ? orderView.issues : allDocumentIssues(q);
}

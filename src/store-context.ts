import {createContext, useContext} from 'react';
import type {Customer, Data, Quote} from './domain.ts';
import {allDocumentIssues} from './orders/export.ts';
import type {Notify} from './ui-interactions.ts';

export type Context = {
  data: Data;
  getCustomers: () => Customer[];
  setData: (fn: (d: Data) => Data) => void;
  updateQuote: (id: string, fn: (q: Quote) => void) => void;
  orderView?: {quote?: Quote; issues: ReturnType<typeof allDocumentIssues>};
  saveState: string;
  flush: () => Promise<boolean>;
  notify: Notify;
};

export const Store = createContext<Context>(null!);
export const useStore = () => useContext(Store);
export function useOrderIssues(q: Quote) {
  const {orderView} = useStore();
  return orderView?.quote === q ? orderView.issues : allDocumentIssues(q);
}

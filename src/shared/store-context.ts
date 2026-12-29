import {createContext, useContext} from 'react';
import type {Customer, Data, DocType, Quote, QuoteIssue} from '../domain.ts';
import type {Persistence} from '../persistence.ts';
import type {Notify} from './ui-interactions.ts';

export type OrderDocumentIssue = {view: DocType; issue: QuoteIssue};

export type Context = {
  data: Data;
  getCustomers: () => Customer[];
  setData: (fn: (d: Data) => Data) => void;
  updateQuote: (id: string, fn: (q: Quote) => void) => void;
  orderView?: {quote?: Quote; issues: OrderDocumentIssue[]};
  saveState: string;
  flush: () => Promise<boolean>;
  syncExternalCustomer?: () => Promise<boolean>;
  syncExternalWorkspace: Persistence['syncExternalWorkspace'];
  syncAppliedOrder: Persistence['syncAppliedOrder'];
  notify: Notify;
};

export const Store = createContext<Context>(null!);
export const useStore = () => useContext(Store);

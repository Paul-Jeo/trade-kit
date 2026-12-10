import { createContext, useContext } from 'react';
import type { Data, Quote } from './domain';
import type {Notify} from './ui-interactions';

export type Context = { data: Data; setData: (fn: (d: Data) => Data) => void; updateQuote: (id: string, fn: (q: Quote) => void) => void; saveState: string; flush: () => Promise<boolean>; notify: Notify };
export const Store = createContext<Context>(null!);
export const useStore = () => useContext(Store);

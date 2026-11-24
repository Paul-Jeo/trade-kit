import {uid, type Data, type Language} from './domain.ts';

type Origin = 'gemini' | 'deepseek' | 'manual';
type HistoryEntry = {text: string; origin: Origin; at: string};
export type GlossaryEntry = {
  id: string; source: string; language: Language; text: string; scope: 'term' | 'product';
  productId?: string; origin: Origin; updated: string; revision: number; history: HistoryEntry[];
};
type GlossaryInput = Omit<GlossaryEntry, 'id' | 'updated' | 'revision' | 'history'>;
export type GlossaryData = Pick<Data, 'glossary' | 'glossaryRevision'>;

export function lookup(data: GlossaryData, source: string, language: Language, productId?: string): GlossaryEntry | undefined {
  const entries = data.glossary ?? [];
  const matches = (entry: GlossaryEntry) => entry.source === source && entry.language === language;
  return (productId === undefined ? undefined : entries.find(entry =>
    entry.scope === 'product' && entry.productId === productId && matches(entry)))
    ?? entries.find(entry => entry.scope === 'term' && matches(entry));
}

function save<T extends GlossaryData>(data: T, value: GlossaryInput, at: string, previous?: GlossaryEntry): T {
  const entries = data.glossary ?? [];
  const entry: GlossaryEntry = {...value, id: previous?.id ?? uid(), updated: at,
    revision: (previous?.revision ?? 0) + 1,
    history: previous ? [...previous.history, {text: previous.text, origin: previous.origin, at: previous.updated}] : [],
  };
  return {...data, glossaryRevision: (data.glossaryRevision ?? 0) + 1,
    glossary: previous ? entries.map(item => item.id === previous.id ? entry : item) : [...entries, entry]};
}

export function upsert<T extends GlossaryData>(data: T, value: GlossaryInput, at = new Date().toISOString()): T {
  const productId = value.scope === 'product' ? value.productId : undefined;
  if (value.scope === 'product' && !productId?.trim()) throw new Error('请选择库产品');
  const previous = data.glossary?.find(entry => entry.scope === value.scope &&
    entry.productId === productId && entry.source === value.source && entry.language === value.language);
  if (previous?.text === value.text && previous.origin === value.origin) return data;
  return save(data, {...value, productId}, at, previous);
}

function findEntry(data: Data, id: string): GlossaryEntry {
  const entry = data.glossary?.find(item => item.id === id);
  if (!entry) throw new Error('找不到这条术语');
  return entry;
}

export function edit(data: Data, id: string, text: string, at = new Date().toISOString()): Data {
  const entry = findEntry(data, id);
  if (entry.text === text && entry.origin === 'manual') return data;
  return save(data, {...entry, text, origin: 'manual'}, at, entry);
}

export function historyPage(entry: GlossaryEntry, page = 1, pageSize = 20) {
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1)
    throw new Error('请检查页码和每页条数');
  const total = entry.history.length;
  const end = Math.max(0, total - (page - 1) * pageSize);
  const start = Math.max(0, end - pageSize);
  const items = entry.history.slice(start, end).map((item, i) => ({...item, index: start + i})).reverse();
  return {items, total};
}

export function restore(data: Data, id: string, index: number, at = new Date().toISOString()): Data {
  const entry = findEntry(data, id);
  const previous = entry.history[index];
  if (!Number.isSafeInteger(index) || !previous) throw new Error('找不到这条历史记录');
  return save(data, {...entry, text: previous.text, origin: previous.origin}, at, entry);
}

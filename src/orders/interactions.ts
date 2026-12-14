import {companyTemplatesFor} from '../company-templates.ts';
import {emptyBank} from '../documents.ts';
import type {BankInfo, CompanyProfile, Data, Quote} from '../domain.ts';

export function availableOrderTemplates(data: Data, company: CompanyProfile, role: 'admin' | 'member') {
  return companyTemplatesFor(data, company.id).filter(t => !t.disabled && (role === 'admin' || t.id === company.defaultTemplateId));
}

export function restoreAt<T extends {id: string}>(items: T[], item: T, index: number) {
  if (!items.some(existing => existing.id === item.id)) items.splice(index, 0, item);
}

export function undoSellerFill(order: Quote, before: Quote, filled: Quote) {
  for (const key of Object.keys(filled.company) as (keyof Quote['company'])[]) {
    if (order.company[key] === filled.company[key]) {
      if (Object.hasOwn(before.company, key)) order.company[key] = before.company[key]!;
      else delete order.company[key];
    }
  }
  const doc = order.doc!;
  const oldDoc = before.doc!;
  const filledDoc = filled.doc!;
  if (doc.seller === filledDoc.seller) doc.seller = oldDoc.seller;
  if (doc.sellerRegistration === filledDoc.sellerRegistration) doc.sellerRegistration = oldDoc.sellerRegistration;
  const fields = Object.keys(emptyBank()) as (keyof BankInfo)[];
  const bankEdited = !!doc.bank !== !!filledDoc.bank || fields.some(key => doc.bank?.[key] !== filledDoc.bank?.[key]);
  if (!bankEdited && !before.companyTemplate) {
    if (oldDoc.bank) doc.bank = structuredClone(oldDoc.bank);
    else delete doc.bank;
  }
  return bankEdited;
}

// Only the order being edited needs an isolated snapshot. Keep other orders and libraries shared.
export function editQuote(data: Data, id: string, edit: (quote: Quote) => void): Data {
  const index = data.quotes.findIndex(quote => quote.id === id);
  if (index < 0) return data;
  const quote = structuredClone(data.quotes[index]);
  edit(quote);
  quote.revision++;
  quote.updated = new Date().toISOString();
  const quotes = [...data.quotes];
  quotes[index] = quote;
  return {...data, quotes};
}

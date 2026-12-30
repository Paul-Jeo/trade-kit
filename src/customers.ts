import {uid, type Customer, type CustomerFields, type Data, type Quote} from './domain.ts';

export type CustomerInput = Omit<Customer, 'id' | 'version' | 'updated' | 'disabled'>;
export type CustomerField = keyof CustomerFields;
const buyerFields: CustomerField[] = ['name', 'address', 'contact', 'phone', 'registration', 'email'];

export const create = (value: CustomerInput, updated = new Date().toISOString()): Customer =>
  ({...value, id: uid(), version: 1, disabled: false, updated});

export const update = (previous: Customer, changes: Partial<CustomerInput & {disabled: boolean}>, updated = new Date().toISOString()): Customer =>
  ({...previous, ...changes, id: previous.id, version: previous.version + 1, updated});

export const disable = (customer: Customer, updated?: string) => update(customer, {disabled: true}, updated);
export const restore = (customer: Customer, updated?: string) => update(customer, {disabled: false}, updated);

const comparableName = (name: string) => name.trim().replace(/[ \u3000]/g, '').toLowerCase();
export function findSameName(customers: readonly Customer[], name: string): Customer | undefined {
  const comparable = comparableName(name);
  return comparable ? customers.find(customer => comparableName(customer.name) === comparable) : undefined;
}

function orderFields(q: Quote): CustomerFields {
  return {name: q.customer, address: q.doc?.buyerAddress ?? '', contact: q.customerContact,
    phone: q.phone, registration: q.doc?.buyerRegistration ?? '',
    ...(q.doc?.buyerEmail !== undefined ? {email: q.doc.buyerEmail} : {})};
}

export function pickIntoOrder(q: Quote, customer: Customer, {keepCurrency = false}: {keepCurrency?: boolean} = {}) {
  if (q.docType !== 'order' || !q.doc) throw new Error('请先打开一张订单');
  if (customer.disabled) throw new Error('这个客户已停用');
  const {name, address, contact, phone, registration, email} = customer;
  const fields: CustomerFields = {name, address, contact, phone, registration, ...(email.trim() ? {email} : {})};
  const hasAmount = q.schemes.some(s => s.products.some(p => p.price.trim())
    || s.fees.some(f => f.amount.trim()) || [s.discount, s.freight, s.insurance].some(amount => amount?.trim()));
  const currencyKept = !!customer.currency && (keepCurrency || hasAmount);
  const doc = {...q.doc, buyerAddress: address, buyerRegistration: registration,
    customerPick: {customerId: customer.id, version: customer.version, fields}};
  if (email.trim()) doc.buyerEmail = email;
  else delete doc.buyerEmail;
  if (customer.language === undefined) delete doc.language;
  else doc.language = customer.language;
  const order = {...q, customer: name, customerContact: contact, phone, doc,
    currency: currencyKept ? q.currency : customer.currency ?? q.currency};
  return {order, currencyKept};
}

export function unlink(q: Quote): Quote {
  if (!q.doc?.customerPick) return q;
  const doc = {...q.doc};
  delete doc.customerPick;
  return {...q, doc};
}

export function changedFields(q: Quote): CustomerField[] {
  const pick = q.doc?.customerPick;
  if (!pick) return [];
  const current = orderFields(q);
  return buyerFields.filter(field => (current[field] ?? '') !== (pick.fields[field] ?? ''));
}

export function writeBack(customer: Customer, q: Quote, fields: readonly CustomerField[],
  overwrite: readonly CustomerField[] = [], updated?: string) {
  const doc = q.doc;
  const pick = doc?.customerPick;
  if (!pick || pick.customerId !== customer.id) throw new Error('找不到这张订单关联的客户');
  const selected = changedFields(q).filter(field => fields.includes(field));
  const conflicts = selected.filter(field => customer.version > pick.version
    && (customer[field] ?? '') !== (pick.fields[field] ?? '') && !overwrite.includes(field));
  if (conflicts.length || !selected.length) return {customer, order: q, conflicts};
  const values = orderFields(q);
  const changes: Partial<CustomerInput> = {};
  const nextPickFields: CustomerFields = {...pick.fields};
  for (const field of selected) {
    const val = values[field] ?? '';
    changes[field] = val;
    if (field === 'email' && !val) delete nextPickFields.email;
    else nextPickFields[field] = val;
  }
  const saved = update(customer, changes, updated);
  // Keep the original version and baseline for fields the user has yet to confirm.
  const order = {...q, doc: {...doc, customerPick: {...pick, fields: nextPickFields}}};
  return {customer: saved, order, conflicts};
}

export function ordersOf(data: Data, customerId: string): Quote[] {
  return data.quotes.filter(q => q.docType === 'order' && q.doc?.customerPick?.customerId === customerId);
}

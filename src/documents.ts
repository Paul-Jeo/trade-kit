import Decimal from 'decimal.js';
import {columnsFor, createQuote, defaultProductColumns, product, scheme, today, uid, validDecimal, type ProductColumn, type PackingInfo, type Product, type TradeDocument, type ContractDefaults, type BankInfo, type Company, type Data, type DocType, type DocumentSettings, type Quote, type SellerKey, type SellerProfile, type Template} from './domain.ts';

export const docPrefixes: Record<DocType, string> = { proforma: 'PI-', commercial: 'CI-', packing: 'PL-', contract: 'SC-' };
export const docTypes: DocType[] = ['proforma', 'contract', 'commercial', 'packing'];
const shipping = ['reference', 'transport', 'loadingPlace', 'destination', 'vehicle', 'shipDate'] as const;
// Fields each document type stores in addition to seller and buyer identity.
export const docFields: Record<DocType, readonly (keyof TradeDocument)[]> = {
  proforma: ['bank', 'validUntil', 'incoterm', 'payment', 'leadTime', 'showImages'],
  commercial: ['bank', 'incoterm', 'payment', 'showImages', ...shipping, 'origin', 'marks'],
  packing: [...shipping, 'marks'],
  contract: ['place', 'prepayment', 'balance', 'inspectionDays', 'latePolicy', 'law', 'forum', 'supplement', 'knownVi'],
};
export const sellerNames: Record<SellerKey, string> = { dongming: '东明', huawang: '华旺' };
export const docTypeFromPath = (value: string | undefined): DocType | undefined => docTypes.find(t => t === value);
export const isQuotation = (q: Quote) => !q.docType;
export const documentPath = (q: Quote) => q.docType ? `/documents/${q.docType}/${q.id}` : `/quotes/${q.id}`;

const fixed = () => ({ zh: '', vi: '' });
export const emptyContractDefaults = (): ContractDefaults => ({ place: fixed(), latePolicy: fixed(), law: fixed(), forum: fixed(), prepayment: '', balance: '', inspectionDays: '' });
export const emptyBank = (): BankInfo => ({ beneficiary: '', account: '', bank: '', swift: '', bankAddress: '' });

// The quote company keeps both firms: name/address is Dongming, partner is Huawang.
export function defaultDocumentSettings(company: Company): DocumentSettings {
  return { seller: 'dongming', profiles: {
    dongming: { name: company.name, address: company.address, contact: company.contact, phone: company.phone, email: company.email, registration: '', bank: emptyBank() },
    huawang: { name: company.partner, address: company.partnerAddress, contact: '', phone: '', email: '', registration: '', bank: emptyBank() },
  } };
}
export const documentSettings = (d: Data) => d.documentSettings ?? defaultDocumentSettings(d.company);

export function sellerCompany(p: SellerProfile): Company {
  return { name: p.name, address: p.address, contact: p.contact, phone: p.phone, zalo: '', email: p.email, partner: '', partnerAddress: '' };
}

export function nextDocumentNumber(type: DocType, existing: Quote[], date = today()) {
  const prefix = `${docPrefixes[type]}${date.replaceAll('-', '')}`;
  let serial = 1; while (existing.some(q => q.number === `${prefix}${String(serial).padStart(2, '0')}`)) serial++;
  return `${prefix}${String(serial).padStart(2, '0')}`;
}

// New documents snapshot the configured seller; later setting changes leave them unchanged.
export function createDocument(type: DocType, template: Template, data: Data): Quote {
  const settings = documentSettings(data); const profile = settings.profiles[settings.seller];
  const q = createQuote(template, data.company, data.quotes);
  q.docType = type; q.number = nextDocumentNumber(type, data.quotes, q.date);
  q.company = sellerCompany(profile); q.extras = []; q.sharedTerms = []; q.mode = 'order';
  q.schemes = [{ ...scheme(), trade: '', aggregateTiers: true }];
  if (type === 'packing') q.schemes[0].products = [packingProduct()];
  const doc: TradeDocument = { seller: settings.seller, sellerRegistration: profile.registration, buyerAddress: '', buyerRegistration: '' };
  for (const key of docFields[type]) (doc as Record<string, unknown>)[key] = key === 'bank' ? structuredClone(profile.bank) : key === 'showImages' ? true : key === 'origin' ? '中国' : '';
  if (type === 'contract') {
    q.schemes[0].products = [];
    const c = settings.contract ?? emptyContractDefaults();
    Object.assign(doc, { place: c.place.zh, latePolicy: c.latePolicy.zh, law: c.law.zh, forum: c.forum.zh, prepayment: c.prepayment, balance: c.balance, inspectionDays: c.inspectionDays });
    // Confirmed Vietnamese for defaults travels with the contract, so later setting edits do not change it.
    doc.knownVi = [c.place, c.latePolicy, c.law, c.forum].filter(t => t.zh.trim() && t.vi.trim()).map(t => ({ zh: t.zh.trim(), vi: t.vi.trim() }));
  }
  q.doc = doc;
  return q;
}

export const emptyPacking = (): PackingInfo => ({ packing: '纸箱', perCarton: '', netPerCarton: '', grossPerCarton: '', length: '', width: '', height: '', cartons: '', netWeight: '', grossWeight: '', volume: '' });
export const packingProduct = (): Product => ({ ...product(), unit: '个', packing: emptyPacking() });

type Measure = 'cartons' | 'netWeight' | 'grossWeight' | 'volume';
export const packingPlaces: Record<Measure, number> = { cartons: 0, netWeight: 2, grossWeight: 2, volume: 3 };
const number = (v: string) => validDecimal(v) ? new Decimal(v) : null;
// Cartons round up; weights follow cartons; volume converts carton centimetres to cubic metres.
export function packingRow(p: Product) {
  const k = p.packing ?? emptyPacking();
  const qty = validDecimal(p.quantity, true) ? new Decimal(p.quantity) : null, per = number(k.perCarton);
  const auto = {} as Record<Measure, Decimal | null>, value = {} as Record<Measure, Decimal | null>;
  auto.cartons = qty && per?.gt(0) ? qty.div(per).ceil() : null;
  value.cartons = k.cartons ? number(k.cartons) : auto.cartons;
  const each = (v: string, places: number) => value.cartons && number(v) ? value.cartons.mul(v).toDecimalPlaces(places, Decimal.ROUND_HALF_UP) : null;
  auto.netWeight = each(k.netPerCarton, 2); auto.grossWeight = each(k.grossPerCarton, 2);
  const [l, w, h] = [k.length, k.width, k.height].map(number);
  auto.volume = value.cartons && l && w && h ? value.cartons.mul(l).mul(w).mul(h).div(1_000_000).toDecimalPlaces(3, Decimal.ROUND_HALF_UP) : null;
  for (const m of ['netWeight', 'grossWeight', 'volume'] as const) value[m] = k[m] ? number(k[m]) : auto[m];
  return { auto, value };
}
export const formatMeasure = (v: Decimal | null, m: Measure) => v === null ? '' : v.toFixed(packingPlaces[m]);
export function packingSummary(q: Quote) {
  const products = q.schemes[0]?.products ?? [];
  const rows = products.map(p => packingRow(p).value);
  const sum = (m: Measure) => rows.reduce((n, r) => n.plus(r[m] ?? 0), new Decimal(0));
  const units = new Set(products.map(p => p.unit.trim()));
  const quantity = units.size === 1 && products.every(p => validDecimal(p.quantity, true)) ? products.reduce((n, p) => n.plus(p.quantity), new Decimal(0)).toFixed().replace(/^\d+/, n => n.replace(/\B(?=(\d{3})+$)/g, ',')) + ' ' + [...units][0] : '';
  const fmt = (r: Record<Measure, Decimal | null>) => ({ cartons: formatMeasure(r.cartons, 'cartons'), netWeight: formatMeasure(r.netWeight, 'netWeight'), grossWeight: formatMeasure(r.grossWeight, 'grossWeight'), volume: formatMeasure(r.volume, 'volume') });
  return { rows: rows.map(fmt), totals: { ...fmt({ cartons: sum('cartons'), netWeight: sum('netWeight'), grossWeight: sum('grossWeight'), volume: sum('volume') }), quantity } };
}

// Copy what the target type can hold from any quote or document. A quote may
// contribute selected rows from several schemes, merged into one order.
const shippingFields = ['transport', 'loadingPlace', 'destination', 'vehicle', 'shipDate', 'marks'] as const;
export function generateDocument(source: Quote, type: DocType, template: Template, data: Data, rowIds?: string[]): Quote {
  const q = createDocument(type, template, data);
  q.customer = source.customer; q.customerContact = source.customerContact; q.phone = source.phone; q.currency = source.currency;
  const from = source.doc, to = q.doc!;
  if (from) { to.buyerAddress = from.buyerAddress; to.buyerRegistration = from.buyerRegistration; }
  if (type === 'contract') return q;
  for (const key of ['incoterm', 'payment', 'showImages', ...shippingFields] as const)
    if (from?.[key] !== undefined && to[key] !== undefined) (to as Record<string, unknown>)[key] = from[key];
  if (source.docType && source.docType !== 'contract' && type !== 'packing' && source.docType !== 'packing') {
    // Priced document to priced document: the whole order with its charges.
    const s = structuredClone(source.schemes[0]); s.id = q.schemes[0].id;
    s.products.forEach(p => { p.id = uid(); p.extras.forEach(f => f.id = uid()); delete p.packing; });
    s.fees.forEach(f => f.id = uid()); s.extras.forEach(f => f.id = uid());
    q.schemes = [s];
  } else {
    const rows = source.schemes.flatMap(s => s.products.filter(p => !rowIds || rowIds.includes(p.id)).map(p => ({ s, p })));
    const columns = new Map<string, ProductColumn>();
    for (const { s } of rows) for (const c of columnsFor(s)) if (c.type) columns.set(c.key, structuredClone(c));
    const target = q.schemes[0];
    if (type !== 'packing' && columns.size) target.productColumns = [...defaultProductColumns, ...columns.values()];
    target.products = rows.map(({ s, p }) => {
      const copy: Product = { ...structuredClone(p), id: uid(), image: p.image || (s.kind === 'product' ? s.image ?? '' : ''), extras: type === 'packing' ? [] : p.extras.filter(f => !f.columnKey || columns.has(f.columnKey)).map(f => ({ ...structuredClone(f), id: uid() })) };
      if (type === 'packing') { copy.image = ''; copy.price = ''; copy.packing = source.docType === 'packing' && p.packing ? structuredClone(p.packing) : emptyPacking(); }
      else delete copy.packing;
      return copy;
    });
    if (!target.products.length) target.products = [type === 'packing' ? packingProduct() : product()];
  }
  if (source.docType && source.sharedTerms?.length) q.sharedTerms = source.sharedTerms.map(t => ({ ...t, id: uid() }));
  return q;
}

// Several documents from one source in a single step. Numbers continue across the
// batch, and a packing list made together with a CI starts from that CI.
export function generateDocuments(source: Quote, types: DocType[], template: Template, data: Data, rowIds?: string[]): Quote[] {
  const made: Quote[] = [];
  for (const type of docTypes.filter(t => types.includes(t))) {
    const ci = type === 'packing' ? made.find(d => d.docType === 'commercial') : undefined;
    made.push(generateDocument(ci ?? source, type, template, { ...data, quotes: [...made, ...data.quotes] }, ci ? undefined : rowIds));
  }
  return made;
}

import Decimal from 'decimal.js';
import {createQuote, product, scheme, today, validDecimal, type PackingInfo, type Product, type TradeDocument, type BankInfo, type Company, type Data, type DocType, type DocumentSettings, type Quote, type SellerKey, type SellerProfile, type Template} from './domain.ts';

export const docPrefixes: Record<DocType, string> = { proforma: 'PI-', commercial: 'CI-', packing: 'PL-' };
export const docTypes: DocType[] = ['proforma', 'commercial', 'packing'];
const shipping = ['reference', 'transport', 'loadingPlace', 'destination', 'vehicle', 'shipDate'] as const;
// Fields each document type stores in addition to seller and buyer identity.
export const docFields: Record<DocType, readonly (keyof TradeDocument)[]> = {
  proforma: ['bank', 'validUntil', 'incoterm', 'payment', 'leadTime', 'showImages'],
  commercial: ['bank', 'incoterm', 'payment', 'showImages', ...shipping, 'origin', 'marks'],
  packing: [...shipping, 'marks'],
};
export const sellerNames: Record<SellerKey, string> = { dongming: '东明', huawang: '华旺' };
export const docTypeFromPath = (value: string | undefined): DocType | undefined => docTypes.find(t => t === value);
export const isQuotation = (q: Quote) => !q.docType;
export const documentPath = (q: Quote) => q.docType ? `/documents/${q.docType}/${q.id}` : `/quotes/${q.id}`;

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

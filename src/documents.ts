import Decimal from 'decimal.js';
import {phase2, phase4} from './features.ts';
import {companiesOf, companySnapshot, findCompany, orderCompanyId, upgradeCompanyWorkspace} from './companies.ts';
import {createQuote, decimal, formatQuantity, orderProductColumns, prepaymentBalance, product, scheme, today, uid, validDecimal, type BankAccount, type BankInfo, type Company, type CompanyProfile, type CompanyTemplate, type Data, type DocEntry, type DocType, type DocumentSettings, type PackingInfo, type Product, type Quote, type Template, type TemplateLabels, type TradeDocument} from './domain.ts';

import {companyTemplatesFor, customTemplateFor, defaultCompanyTemplate, docTypes, emptyContractDefaults} from './company-templates.ts';
export {docTypes, emptyContractDefaults};
const isBought = (p: Product) => !p.quoteOnly;
export const boughtProducts = (products: Product[]): Product[] => products.filter(isBought);
export function orderDocumentTypes(q: Quote): DocType[] {
  const {products} = q.schemes[0];
  return products.length && !products.some(isBought) ? ['quotation'] : docTypes;
}
export const docPrefixes: Record<DocType, string> = { quotation: 'QT-', proforma: 'PI-', contract: 'SC-', commercial: 'CI-', packing: 'PL-' };
export {sellerNames} from './companies.ts';
export const isQuotation = (q: Quote) => !q.docType;
export const isOrder = (q: Quote) => q.docType === 'order';

export const emptyBank = (): BankInfo => ({ beneficiary: '', account: '', bank: '', swift: '', bankAddress: '' });

export function bankDetails({beneficiary, account, bank, swift, bankAddress, beneficiaryAddress}: BankAccount): BankInfo {
  return {beneficiary, account, bank, swift, bankAddress, ...(beneficiaryAddress !== undefined ? {beneficiaryAddress} : {})};
}

function hasBankDetails(bank?: BankInfo) {
  return !!bank && Object.values(bank).some(value => value?.trim());
}

export function automaticBank(accounts: BankAccount[] = [], current?: BankInfo) {
  const active = accounts.filter(account => !account.disabled);
  if (hasBankDetails(current) || active.length !== 1) return undefined;
  const bank = bankDetails(active[0]);
  return bank.account.trim() ? bank : undefined;
}

// The quote company keeps both firms: seller and local partner.
export function defaultDocumentSettings(company: Company): DocumentSettings {
  return { seller: 'dongming', partner: { name: company.partner, address: company.partnerAddress }, profiles: {
    dongming: { name: company.name, address: company.address, contact: company.contact, phone: company.phone, email: company.email, registration: '', bank: emptyBank() },
    huawang: { name: company.partner, address: company.partnerAddress, contact: '', phone: '', email: '', registration: '', bank: emptyBank() },
  } };
}
// Settings saved before the Vietnamese contact existed take it from the company profile.
export const documentSettings = (d: Data): DocumentSettings => d.documentSettings
  ? { ...d.documentSettings, partner: d.documentSettings.partner ?? { name: d.company.partner, address: d.company.partnerAddress } }
  : defaultDocumentSettings(d.company);

// One date serial shared by the order and its documents: OR-2026102301, PI-2026102301 ...
export function nextOrderSerial(existing: Quote[], date = today()) {
  const day = date.replaceAll('-', '');
  let serial = 1; while (existing.some(q => q.number === `OR-${day}${String(serial).padStart(2, '0')}`)) serial++;
  return `${day}${String(serial).padStart(2, '0')}`;
}

// Refill an order's seller from its company profile (the order keeps its own copy).
export function fillSeller(q: Quote, p: CompanyProfile) {
  q.company = companySnapshot(p); q.doc!.seller = p.id; q.doc!.sellerRegistration = p.registration;
  if (!q.companyTemplate) q.doc!.bank = structuredClone(p.bank);
}

// Seller details and the chosen template travel with the order.
export function createOrder(template: Template, data: Data, companyId?: string, companyTemplateId?: string): Quote {
  const workspace = upgradeCompanyWorkspace(data);
  const previous = data.quotes.find(isOrder);
  const profile = findCompany(workspace, companyId ?? (previous ? orderCompanyId(previous) : 'dongming')) ?? companiesOf(workspace)[0];
  if (!profile) throw new Error('请先新建公司资料');
  const chosen = companyTemplateId === undefined ? defaultCompanyTemplate(workspace, profile)
    : companyTemplatesFor(workspace, profile.id).find(t => t.id === companyTemplateId && !t.disabled);
  if (!chosen) throw new Error('请选择本公司可用的模板');
  const q = createQuote({ ...template, layout: chosen.layout, accent: chosen.accent, ...(chosen.logo ? { logo: chosen.logo } : {}) }, data.company, []);
  q.companyTemplate = structuredClone(chosen);
  const serial = nextOrderSerial(data.quotes, q.date);
  q.docType = 'order'; q.number = `OR-${serial}`; q.mode = 'order'; q.extras = []; delete q.sharedTerms;
  q.companyId = profile.id;
  q.schemes = [{ ...scheme(), productColumns: structuredClone(orderProductColumns), trade: '', aggregateTiers: true, products: [orderProduct()] }];
  const c = chosen.contract;
  const entry = (type: DocType): DocEntry => ({ number: `${docPrefixes[type]}${serial}`, date: q.date, ...(type === 'quotation' || type === 'proforma' ? { validUntil: '' } : {}), terms: chosen.docs[type].terms.filter(text => text.trim()).map(text => ({id: uid(), text})) });
  q.doc = { seller: profile.id, sellerRegistration: '', buyerAddress: '', buyerRegistration: '',
    ...(phase4.enabled ? {stage: 'quote'} : {}),
    incoterm: chosen.trade.incoterm, payment: chosen.trade.payment, leadTime: chosen.trade.leadTime,
    ...(chosen.trade.paymentMethods !== undefined ? {paymentMethods: chosen.trade.paymentMethods} : {}),
    ...(chosen.trade.declaration !== undefined ? {declaration: chosen.trade.declaration} : {}),
    showImages: true, origin: '中国', transport: '', loadingPlace: '', destination: '', vehicle: '', shipDate: '', marks: '',
    place: c.place.zh, prepayment: c.prepayment, inspectionDays: c.inspectionDays, latePolicy: c.latePolicy.zh, law: c.law.zh, forum: c.forum.zh, supplement: '',
    // Confirmed Vietnamese for defaults travels with the order, so later setting edits do not change it.
    knownVi: [c.place, c.latePolicy, c.law, c.forum].filter(t => t.zh.trim() && t.vi.trim()).map(t => ({ zh: t.zh.trim(), vi: t.vi.trim() })),
    docs: Object.fromEntries(docTypes.map(t => [t, entry(t)])) as Record<DocType, DocEntry> };
  fillSeller(q, profile);
  const account = chosen.bankId ? profile.banks?.find(b => b.id === chosen.bankId) : undefined;
  if (chosen.bankId) {
    if (account && !account.disabled) q.doc.bank = bankDetails(account);
  } else {
    q.doc.bank = automaticBank(profile.banks) ?? emptyBank();
  }
  return q;
}
export const orderProduct = (): Product => ({ ...product(), hsCode: '', packing: emptyPacking() });

// Copy an order for a different shipment or customer; numbers continue the serial.
export function copyOrder(source: Quote, data: Data): Quote {
  const q = structuredClone(source); const date = today(); const serial = nextOrderSerial(data.quotes, date);
  q.id = uid(); q.number = `OR-${serial}`; q.date = date; q.revision = 1; q.previewRevision = 0; q.updated = new Date().toISOString();
  q.doc!.copiedFrom = {id: source.id, number: source.number}; delete q.doc!.label; delete q.doc!.stamp;
  if (phase4.enabled) q.doc!.stage = 'quote';
  for (const p of q.schemes[0].products) {
    if (phase4.enabled) delete p.quoteOnly;
    p.id = uid(); p.extras.forEach(f => f.id = uid());
  }
  q.schemes[0].fees.forEach(f => f.id = uid());
  for (const t of docTypes) { const e = q.doc!.docs![t]; e.number = `${docPrefixes[t]}${serial}`; e.date = date; e.terms = e.terms.map(x => ({ ...x, id: uid() })); }
  return q;
}

const pick = <K extends keyof TradeDocument>(d: TradeDocument, keys: K[]) => Object.fromEntries(keys.map(k => [k, d[k]])) as Pick<TradeDocument, K>;
const shipping = ['transport', 'loadingPlace', 'destination', 'vehicle', 'shipDate', 'marks'] as const;
export const documentTemplate = (order: Quote, type?: DocType) =>
  (type ? order.doc?.templates?.[type] : undefined) ?? order.companyTemplate;
export const companyDocumentLayout = (template: CompanyTemplate, type?: DocType) =>
  customTemplateFor(template, type) ? 'formal' :
    (type === 'quotation' && phase2.enabled ? template.docs?.quotation?.layout : undefined) ?? template.layout;
export function setOrderTemplate(order: Quote, template: CompanyTemplate, type?: DocType) {
  if (type) (order.doc!.templates ??= {})[type] = structuredClone(template);
  else {
    order.companyTemplate = structuredClone(template);
    delete order.doc!.templates;
  }
}

export function refreshOrderTemplates(order: Quote, active: CompanyTemplate[]) {
  const latest = (saved: CompanyTemplate) => active.find(t => !t.disabled && t.id === saved.id && t.companyId === saved.companyId && t.revision > saved.revision);
  if (order.companyTemplate) order.companyTemplate = structuredClone(latest(order.companyTemplate) ?? order.companyTemplate);
  for (const type of docTypes) {
    const saved = order.doc?.templates?.[type];
    if (saved) order.doc!.templates![type] = structuredClone(latest(saved) ?? saved);
  }
}

export type DocumentView = Quote & {_companyTemplate?: true; _labels?: TemplateLabels};

// What one document prints: its own number, date and remarks over the shared order data.
export function documentView(order: Quote, type: DocType): DocumentView {
  const v: DocumentView = structuredClone(order); const d = v.doc!; const e = d.docs![type];
  v.docType = type; v.number = e.number; v.date = e.date; v.sharedTerms = e.terms;
  const s = v.schemes[0];
  s.products = type === 'contract' ? [] : type === 'quotation' ? s.products : boughtProducts(s.products);
  if (type !== 'quotation') v.company = { ...v.company, partner: '', partnerAddress: '' };
  const base = { seller: d.seller, sellerRegistration: d.sellerRegistration, buyerAddress: d.buyerAddress, buyerRegistration: d.buyerRegistration,
    ...(d.buyerEmail !== undefined ? { buyerEmail: d.buyerEmail } : {}),
    refs: { pi: d.docs!.proforma.number, sc: d.docs!.contract.number, ci: d.docs!.commercial.number } };
  const template = documentTemplate(v, type);
  const showBankOnQuotation = type === 'quotation' && (
    template?.themeConfig?.showBank === true ||
    Boolean(customTemplateFor(template, type)?.showBankOnQuotation)
  );
  const optionalDoc = <K extends 'declaration' | 'paymentMethods'>(keys: readonly K[]) =>
    Object.fromEntries(keys.flatMap(k => d[k] !== undefined ? [[k, d[k]]] : [])) as Partial<Pick<TradeDocument, K>>;
  const view: Record<DocType, () => TradeDocument> = {
    quotation: () => ({ ...base, ...(showBankOnQuotation ? pick(d, ['bank']) : {}), ...pick(d, ['incoterm', 'payment', 'leadTime', 'showImages']), ...optionalDoc(['declaration', 'paymentMethods']), validUntil: e.validUntil ?? '' }),
    proforma: () => ({ ...base, ...pick(d, ['bank', 'incoterm', 'payment', 'leadTime', 'showImages']), ...optionalDoc(['declaration', 'paymentMethods']), validUntil: e.validUntil ?? '' }),
    commercial: () => ({ ...base, ...pick(d, ['bank', 'incoterm', 'payment', 'showImages', 'origin', ...shipping]), ...optionalDoc(['declaration', 'paymentMethods']) }),
    packing: () => ({ ...base, ...pick(d, [...shipping]), ...optionalDoc(['declaration']) }),
    contract: () => {
      const prepayment = d.prepayment ?? '';
      const balance = prepaymentBalance(prepayment);
      return { ...base, ...pick(d, ['place', 'inspectionDays', 'latePolicy', 'law', 'forum', 'supplement', 'knownVi']), prepayment, balance };
    },
  };
  v.doc = view[type]();
  if (template) {
    delete v.companyTemplate;
    const {accent, logo, paper, layoutOptions} = template;
    const layout = companyDocumentLayout(template, type);
    v.template = {...v.template, layout, accent, logo, paper, layoutOptions};
    v._companyTemplate = true;
    v._labels = template.labels;
    const {title, columns, declaration} = template.docs[type];
    v.doc.title = title;
    if (v.doc.declaration === undefined && declaration?.trim()) v.doc.declaration = declaration;
    if (type === 'packing') v.doc.packingColumns = columns.map(c => ({...c, label: c.label.trim()}));
    else if (type !== 'contract') {
      const existing = s.productColumns ?? [];
      const configured = columns.filter(c => c.visible).flatMap(({key, label}) => {
        const column = existing.find(c => c.key === key);
        return column || !key.startsWith('custom-') ? [{...column, key, label: label.trim()}] : [];
      });
      s.productColumns = [...configured, ...existing.filter(c => c.type && !columns.some(col => col.key === c.key))];
    }
  }
  return v;
}
export const orderPath = (q: Quote) => `/orders/${q.id}`;

export const emptyPacking = (): PackingInfo => ({ packing: '纸箱', perCarton: '', netPerCarton: '', grossPerCarton: '', length: '', width: '', height: '', cartons: '', netWeight: '', grossWeight: '', volume: '' });

type Measure = 'cartons' | 'netWeight' | 'grossWeight' | 'volume';
export const packingPlaces: Record<Measure, number> = { cartons: 0, netWeight: 2, grossWeight: 2, volume: 3 };
// Cartons round up; weights follow cartons; volume converts carton centimetres to cubic metres.
export function packingRow(p: Product) {
  const k = p.packing ?? emptyPacking();
  const qty = decimal(p.quantity, true), per = decimal(k.perCarton, true);
  const auto = {} as Record<Measure, Decimal | null>, value = {} as Record<Measure, Decimal | null>;
  auto.cartons = qty && per ? qty.div(per).ceil() : null;
  value.cartons = k.cartons ? decimal(k.cartons) : auto.cartons;
  const each = (v: string, places: number) => value.cartons && validDecimal(v) ? value.cartons.mul(v).toDecimalPlaces(places, Decimal.ROUND_HALF_UP) : null;
  auto.netWeight = each(k.netPerCarton, packingPlaces.netWeight); auto.grossWeight = each(k.grossPerCarton, packingPlaces.grossWeight);
  const [l, w, h] = [k.length, k.width, k.height].map(v => decimal(v));
  auto.volume = value.cartons && l && w && h ? value.cartons.mul(l).mul(w).mul(h).div(1_000_000).toDecimalPlaces(packingPlaces.volume, Decimal.ROUND_HALF_UP) : null;
  for (const m of ['netWeight', 'grossWeight', 'volume'] as const) value[m] = k[m] ? decimal(k[m]) : auto[m];
  return { auto, value };
}
export const formatMeasure = (v: Decimal | null, m: Measure) => v === null ? '' : v.toFixed(packingPlaces[m]);
export function packingSummary(q: Quote) {
  const products = q.schemes[0]?.products ?? [];
  const rows = products.map(p => packingRow(p).value);
  const sum = (m: Measure) => rows.reduce((n, r) => n.plus(r[m] ?? 0), new Decimal(0));
  const units = new Set(products.map(p => p.unit.trim()));
  const quantity = units.size === 1 && products.every(p => validDecimal(p.quantity, true))
    ? formatQuantity(products.reduce((n, p) => n.plus(p.quantity), new Decimal(0))) + ' ' + [...units][0] : '';
  const fmt = (r: Record<Measure, Decimal | null>) => ({ cartons: formatMeasure(r.cartons, 'cartons'), netWeight: formatMeasure(r.netWeight, 'netWeight'), grossWeight: formatMeasure(r.grossWeight, 'grossWeight'), volume: formatMeasure(r.volume, 'volume') });
  return { rows: rows.map(fmt), totals: { ...fmt({ cartons: sum('cartons'), netWeight: sum('netWeight'), grossWeight: sum('grossWeight'), volume: sum('volume') }), quantity } };
}

export const orderRecordView = (q: Quote) => documentView(q, orderDocumentTypes(q).length === 1 ? 'quotation' : 'proforma');

export function orderProducts(q: Quote) {
  return orderRecordView(q).schemes[0].products.filter(p => p.name.trim() || p.quantity.trim()).map(p => {
    const count = decimal(p.quantity, true);
    const quantity = count ? formatQuantity(count) : p.quantity;
    return [p.name.trim(), quantity.trim(), quantity.trim() ? p.unit.trim() : ''].filter(Boolean).join(' ');
  }).join('、');
}

// An order made from a company profile keeps the layout it was created with. Orders saved
// before company profiles existed follow the workspace layout chosen back then; that old
// setting is no longer edited, so later profile changes leave both kinds alone.
// Legacy multi-option quotes keep their template.
export function orderLayout(q: Quote, settings?: Pick<DocumentSettings, 'layout'>, type?: DocType): Template['layout'] {
  if (q.docType !== 'order') return q.template.layout;
  const template = documentTemplate(q, type);
  if (template) return companyDocumentLayout(template, type);
  return q.companyId && q.template.layout ? q.template.layout : settings?.layout ?? 'formal';
}
export const orderLayoutIn = (data: Data, q: Quote, type?: DocType) => orderLayout(q, data.documentSettings, type);

// English, Spanish, German and French documents need the order's English name and address.
// 'fill' when the company profile holds every missing part, else 'profile' (fill the profile first).
export function englishIdentityAction(q: Quote, profile?: CompanyProfile): 'none' | 'fill' | 'profile' {
  const missing = (['nameEn', 'addressEn'] as const).filter(k => !q.company[k]?.trim());
  if (!missing.length) return 'none';
  return profile && missing.every(k => profile[k].trim()) ? 'fill' : 'profile';
}
// Copies only the missing English name and address from the profile; nothing else changes.
export function fillEnglishIdentity(q: Quote, profile: CompanyProfile) {
  for (const k of ['nameEn', 'addressEn'] as const) if (!q.company[k]?.trim() && profile[k].trim()) q.company[k] = profile[k];
}

// Older orders cannot distinguish an omitted Zalo from a deliberately cleared value.
// Orders made from a company profile already carry that company's Zalo.
export function fillOrderZalo(q: Quote, company: Company) {
  if (q.docType === 'order' && !q.companyId && !q.company.zalo.trim()) q.company.zalo = company.zalo;
}

import {createQuote, scheme, today, type BankInfo, type Company, type Data, type DocType, type DocumentSettings, type Quote, type SellerKey, type SellerProfile, type Template} from './domain.ts';

export const docPrefixes: Record<DocType, string> = { proforma: 'PI-' };
export const sellerNames: Record<SellerKey, string> = { dongming: '东明', huawang: '华旺' };
export const docTypeFromPath = (value: string | undefined): DocType | undefined => value === 'proforma' ? value : undefined;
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
  q.doc = { seller: settings.seller, sellerRegistration: profile.registration, bank: structuredClone(profile.bank), buyerAddress: '', buyerRegistration: '', validUntil: '', incoterm: '', payment: '', leadTime: '', showImages: true };
  return q;
}

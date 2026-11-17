import {uid, type BankInfo, type Company, type CompanyDefaults, type CompanyProfile, type Data, type Language, type Quote, type SellerKey, type SellerProfile} from './domain.ts';
import {fixedCompanyText} from './company-vietnamese.ts';

// Kept apart from domain.ts: company-vietnamese.ts reads domain.ts while it loads.
export const languages: Language[] = ['zh', 'vi', 'en', 'es', 'de', 'fr'];
export const languageNames: Record<Language, string> = {zh: '中文', vi: '越南语', en: '英语', es: '西班牙语', de: '德语', fr: '法语'};
// The classic Dongming layout prints Chinese and Vietnamese only.
export const layoutLanguages = (layout: CompanyProfile['layout']): Language[] => layout === 'dongming' ? ['zh', 'vi'] : languages;
const bank = (b?: BankInfo): BankInfo => ({beneficiary: b?.beneficiary ?? '', account: b?.account ?? '', bank: b?.bank ?? '', swift: b?.swift ?? '', bankAddress: b?.bankAddress ?? ''});
export const defaultCompanyDefaults = (): CompanyDefaults => ({
  quotationTerms: ['贸易条款：FOB。以上价格均按 FOB 条款报价，不含海运费和保险费。', '有效期：自报价日期起 7 天内有效（含报价当日）。', '付款方式：T/T，下单预付 50%，余款 50% 发货前付清。'],
  incoterm: 'FOB', payment: 'T/T，下单预付 50%，余款 50% 发货前付清', leadTime: '收到预付款后 25 天内发货',
});
export function newCompany(): CompanyProfile {
  return {id: `company-${uid()}`, name: '', address: '', nameEn: '', addressEn: '', nameVi: '', addressVi: '', contact: '', phone: '', zalo: '', email: '', registration: '',
    bank: bank(), partner: '', partnerAddress: '', defaults: defaultCompanyDefaults(), logo: '', layout: 'formal', accent: '#194D85', language: 'zh', disabled: false};
}

// The one place that decides which company an order belongs to.
export const orderCompanyId = (q: Quote): string => q.companyId || q.doc?.seller || 'dongming';
// What the screens called the two original sellers before company profiles existed.
export const sellerNames: Record<SellerKey, string> = { dongming: '东明', huawang: '华旺' };

// Workspaces saved before company profiles existed get the two original sellers, whose
// default language is Vietnamese. Only adds `companies`; running it again returns the same data.
export function upgradeCompanies(data: Data): Data {
  if (data.companies) return data;
  const c = data.company, settings = data.documentSettings;
  const fallback: Record<SellerKey, SellerProfile> = {
    dongming: {name: c.name, address: c.address, contact: c.contact, phone: c.phone, email: c.email, registration: '', bank: bank()},
    huawang: {name: c.partner, address: c.partnerAddress, contact: '', phone: '', email: '', registration: '', bank: bank()},
  };
  const partner = settings?.partner ?? {name: c.partner, address: c.partnerAddress};
  const orders = (id: SellerKey) => data.quotes.filter(q => orderCompanyId(q) === id);
  const make = (id: SellerKey): CompanyProfile | undefined => {
    const p = settings?.profiles?.[id] ?? fallback[id];
    // A seller saved without a name is left out unless orders use it; then it keeps the
    // short name the screens used, so saving any profile is never blocked by it.
    if (!p.name.trim() && !orders(id).length) return undefined;
    const name = p.name.trim() ? p.name : sellerNames[id];
    // An empty bank account or registration number in settings takes the value of this seller's
    // most recently saved order that has one; each looks back on its own. Values in settings stay.
    const saved = orders(id).flatMap(q => q.doc ? [{updated: q.updated, doc: q.doc}] : []).sort((a, b) => b.updated.localeCompare(a.updated)).map(x => x.doc);
    const filled = (b?: BankInfo) => !!b && Object.values(b).some(v => v.trim());
    const registration = p.registration.trim() ? p.registration : saved.find(d => d.sellerRegistration?.trim())?.sellerRegistration ?? p.registration;
    const account = filled(p.bank) ? p.bank : saved.find(d => filled(d.bank))?.bank ?? p.bank;
    return {id, name, address: p.address, nameEn: '', addressEn: '',
      // Confirmed Vietnamese only when the stored name and address are the confirmed ones.
      nameVi: fixedCompanyText('name', p.name) ?? '', addressVi: fixedCompanyText('address', p.address) ?? '',
      // Orders of either seller used to carry the workspace contact details.
      contact: p.contact || c.contact, phone: p.phone || c.phone, zalo: c.zalo, email: p.email || c.email, registration, bank: bank(account),
      partner: partner.name, partnerAddress: partner.address, defaults: defaultCompanyDefaults(), logo: '',
      layout: settings?.layout ?? 'formal', accent: settings?.accent ?? '#194D85', language: 'vi', disabled: false};
  };
  return {...data, companies: [make('dongming'), make('huawang')].filter((x): x is CompanyProfile => !!x)};
}
export const companiesOf = (data: Data): CompanyProfile[] => upgradeCompanies(data).companies!;
export const findCompany = (data: Data, id: string) => companiesOf(data).find(c => c.id === id);
export const activeCompanies = (data: Data) => companiesOf(data).filter(c => !c.disabled);
export const orderCompany = (data: Data, q: Quote) => findCompany(data, orderCompanyId(q));

// What a new order copies from its company; later profile edits leave the order alone.
export function companySnapshot(p: CompanyProfile): Company {
  return {name: p.name, address: p.address, contact: p.contact, phone: p.phone, zalo: p.zalo, email: p.email, partner: p.partner, partnerAddress: p.partnerAddress,
    nameEn: p.nameEn, addressEn: p.addressEn, nameVi: p.nameVi, addressVi: p.addressVi};
}

// Problems that stop a profile from being saved, in plain words.
export function companyProblems(p: CompanyProfile, all: CompanyProfile[]): string[] {
  const problems: string[] = [];
  if (!p.name.trim()) problems.push('请填写公司中文名称');
  if (all.some(x => x !== p && x.id === p.id)) problems.push('公司编号重复，请重新新建');
  if (!layoutLanguages(p.layout).includes(p.language)) problems.push('东明经典版式只有中文和越南文，请换成正式版式或改默认语言');
  return problems;
}
// Adds or replaces one profile; workspaces saved before profiles existed are upgraded first.
export function saveCompany(data: Data, p: CompanyProfile): Data {
  const list = companiesOf(data), copy = structuredClone(p);
  return {...data, companies: list.some(c => c.id === p.id) ? list.map(c => c.id === p.id ? copy : c) : [...list, copy]};
}
export function updateCompany(data: Data, id: string, fn: (p: CompanyProfile) => void): Data {
  const p = findCompany(data, id); if (!p) return data;
  const next = structuredClone(p); fn(next); return saveCompany(data, next);
}

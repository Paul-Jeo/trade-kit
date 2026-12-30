import {dongmingLanguages, uid, type BankInfo, type Company, type CompanyProfile, type ContractDefaults, type Data, type DocType, type Language, type Quote, type SellerKey} from './domain.ts';
import {defaultCompanyDefaults, defaultCompanyTemplate, emptyContractDefaults, presetCompanyTemplates, upgradeCompanyTemplates} from './company-templates.ts';
import {fixedCompanyText} from './company-vietnamese.ts';
import {phase6} from './features.ts';

export const languageNames: Record<Language, string> = {zh: '中文', vi: '越南语', en: '英语', es: '西班牙语', de: '德语', fr: '法语'};
export const languages = Object.keys(languageNames) as Language[];
// The classic layout prints Chinese and Vietnamese only.
export const layoutLanguages = (layout: CompanyProfile['layout']): Language[] => layout === 'dongming' ? [...dongmingLanguages] : languages;
const bank = (b?: BankInfo): BankInfo => ({beneficiary: b?.beneficiary ?? '', account: b?.account ?? '', bank: b?.bank ?? '', swift: b?.swift ?? '', bankAddress: b?.bankAddress ?? '',
  ...(b?.beneficiaryAddress !== undefined ? {beneficiaryAddress: b.beneficiaryAddress} : {})});
export function newCompany(): CompanyProfile {
  return {id: `company-${uid()}`, name: '', address: '', nameEn: '', addressEn: '', nameVi: '', addressVi: '', contact: '', phone: '', zalo: '', email: '', registration: '',
    bank: bank(), partner: '', partnerAddress: '', defaults: defaultCompanyDefaults(), logo: '', seal: '', layout: 'formal', accent: '#194D85', language: 'zh', disabled: false};
}

export const normalizeCompanyId = (id: string): string => id === 'huawang' ? 'dongming' : id;
const savedOrderCompanyId = (q: Quote): string => q.companyId || q.doc?.seller || 'dongming';
// The one place that decides which company an order belongs to.
export const orderCompanyId = (q: Quote): string => normalizeCompanyId(savedOrderCompanyId(q));
export const sellerNames: Record<SellerKey, string> = { dongming: '原卖方', huawang: '原合作方' };

// Upgrade company profiles without changing legacy settings or order snapshots.
export function upgradeCompanies(data: Data): Data {
  const companies = data.companies;
  if (companies !== undefined) {
    const huawang = companies.find(c => c.id === 'huawang');
    if (!huawang) return data;
    const dongming = companies.find(c => c.id === 'dongming');
    if (!dongming) {
      return {...data, companies: companies.map(c => c === huawang ? {...c, id: 'dongming'} : c)};
    }
    return {...data, companies: companies.filter(c => c !== huawang).map(c => c === dongming ? {
      ...c, partner: c.partner.trim() ? c.partner : huawang.name,
      partnerAddress: c.partnerAddress.trim() ? c.partnerAddress : huawang.address,
    } : c)};
  }
  if (!data.company.name.trim() && !data.documentSettings && !data.quotes.length) return {...data, companies: []};

  const c = data.company, settings = data.documentSettings;
  const p = settings?.profiles?.dongming ?? {
    name: c.name, address: c.address, contact: c.contact, phone: c.phone, email: c.email, registration: '', bank: bank(),
  };
  const partner = settings?.partner ?? {name: c.partner, address: c.partnerAddress};
  // Look up the seller's bank and registration in its own old orders.
  const saved = data.quotes.filter(q => savedOrderCompanyId(q) === 'dongming')
    .flatMap(q => q.doc ? [{updated: q.updated, doc: q.doc}] : []).sort((a, b) => b.updated.localeCompare(a.updated)).map(x => x.doc);
  const filled = (b?: BankInfo) => !!b && Object.values(b).some(v => v.trim());
  const registration = p.registration.trim() ? p.registration : saved.find(d => d.sellerRegistration?.trim())?.sellerRegistration ?? p.registration;
  const account = filled(p.bank) ? p.bank : saved.find(d => filled(d.bank))?.bank ?? p.bank;
  return {...data, companies: [{
    id: 'dongming', name: p.name.trim() ? p.name : sellerNames.dongming, address: p.address, nameEn: '', addressEn: '',
    nameVi: fixedCompanyText('name', p.name) ?? '', addressVi: fixedCompanyText('address', p.address) ?? '',
    contact: p.contact || c.contact, phone: p.phone || c.phone, zalo: c.zalo, email: p.email || c.email, registration, bank: bank(account),
    ...(c.whatsapp !== undefined ? {whatsapp: c.whatsapp} : {}),
    partner: partner.name, partnerAddress: partner.address, defaults: defaultCompanyDefaults(), logo: '', seal: '',
    layout: settings?.layout ?? 'formal', accent: settings?.accent ?? '#194D85', language: 'vi', disabled: false,
  }]};
}
export const companiesOf = (data: Data): CompanyProfile[] => upgradeCompanies(data).companies!;
export const findCompany = (data: Data, id: string) => companiesOf(data).find(c => c.id === normalizeCompanyId(id));
export const activeCompanies = (data: Data) => companiesOf(data).filter(c => !c.disabled);
export const orderCompany = (data: Data, q: Quote) => findCompany(data, orderCompanyId(q));

// The seal belongs to the seller printed on the order, including orders without a company id.
export function sealCompanyId(q: Quote, companies: readonly CompanyProfile[]): string {
  const seller = q.doc?.seller;
  if (!seller || (q.companyId !== undefined && q.companyId !== seller)) return '';
  const profile = companies.find(c => c.id === seller);
  return profile && q.company.name.trim() === profile.name.trim() ? seller : '';
}

export const canStampDocument = (q: Quote, view?: DocType) =>
  phase6.enabled && q.docType === 'order' && view !== undefined && view !== 'quotation' && q.doc?.stamp !== false;

export function sealForDocument(q: Quote, companies: readonly CompanyProfile[], view?: DocType): string {
  if (!canStampDocument(q, view)) return '';
  const id = sealCompanyId(q, companies);
  return id ? companies.find(c => c.id === id)?.seal ?? '' : '';
}

// What a new order copies from its company; later profile edits leave the order alone.
export function companySnapshot(p: CompanyProfile): Company {
  return {name: p.name, address: p.address, contact: p.contact, phone: p.phone, zalo: p.zalo, email: p.email, partner: p.partner, partnerAddress: p.partnerAddress,
    ...(p.whatsapp !== undefined ? {whatsapp: p.whatsapp} : {}),
    nameEn: p.nameEn, addressEn: p.addressEn, nameVi: p.nameVi, addressVi: p.addressVi};
}

// Problems that stop a profile from being saved, in plain words.
export function companyProblems(p: CompanyProfile, all: CompanyProfile[]): string[] {
  const problems: string[] = [];
  if (!p.name.trim()) problems.push('请填写公司中文名称');
  if (all.some(x => x !== p && x.id === p.id)) problems.push('公司编号重复，请重新新建');
  if (!layoutLanguages(p.layout).includes(p.language)) problems.push('经典双栏版式只有中文和越南文，请换成正式版式或改默认语言');
  return problems;
}
// Adds or replaces one profile; workspaces saved before profiles existed are upgraded first.
export function saveCompany(data: Data, p: CompanyProfile): Data {
  const workspace = upgradeCompanies(data), list = workspace.companies!, copy = structuredClone(p);
  const previous = list.find(c => c.id === p.id);
  const next = {...workspace, companies: previous ? list.map(c => c.id === p.id ? copy : c) : [...list, copy]};
  const upgraded = upgradeCompanyTemplates(next, previous ? undefined : copy.id);
  // The existing company form still edits these settings until template management is available.
  if (!previous?.defaultTemplateId) return upgraded;
  const template = defaultCompanyTemplate(upgraded, copy);
  if (!template) return upgraded;
  const changed = structuredClone(template);
  for (const key of ['layout', 'language', 'accent', 'logo'] as const) {
    if (copy[key] !== previous[key]) Object.assign(changed, {[key]: copy[key]});
  }
  for (const key of ['incoterm', 'payment', 'leadTime'] as const) {
    if (copy.defaults[key] !== previous.defaults[key]) changed.trade[key] = copy.defaults[key];
  }
  if (changed.layout !== template.layout) {
    const oldPacking = presetCompanyTemplates().find(t => t.layout === template.layout)!.docs.packing.columns;
    if (JSON.stringify(changed.docs.packing.columns) === JSON.stringify(oldPacking))
      changed.docs.packing.columns = presetCompanyTemplates().find(t => t.layout === changed.layout)!.docs.packing.columns;
    if (!layoutLanguages(changed.layout).includes(changed.language)) changed.language = copy.language;
  }
  if (JSON.stringify(copy.defaults.quotationTerms) !== JSON.stringify(previous.defaults.quotationTerms)) changed.docs.quotation.terms = copy.defaults.quotationTerms;
  if (JSON.stringify(copy.bank) !== JSON.stringify(previous.bank)) {
    const profile = upgraded.companies!.find(c => c.id === copy.id)!;
    const legacy = profile.banks?.find(b => b.id === 'legacy-bank');
    if (legacy) {
      Object.assign(legacy, copy.bank);
      changed.bankId ||= legacy.id;
    }
  }
  if (JSON.stringify(changed) !== JSON.stringify(template)) {
    changed.revision++;
    return {...upgraded, companyTemplates: upgraded.companyTemplates!.map(t => t.id === changed.id ? changed : t)};
  }
  return upgraded;
}
export function updateCompany(data: Data, id: string, fn: (p: CompanyProfile) => void): Data {
  const p = findCompany(data, id); if (!p) return data;
  const next = structuredClone(p); fn(next); return saveCompany(data, next);
}


// Apply the template upgrade after the earlier company-profile upgrade.
export const upgradeCompanyWorkspace = (data: Data) => upgradeCompanyTemplates(upgradeCompanies(data));

// While the old contract settings page is still in use, carry its changes forward
// only for templates that still use the migrated contract defaults.
export function applyLegacyContractDefaults(data: Data, contract?: ContractDefaults): Data {
  const previous = data.documentSettings?.contract ?? emptyContractDefaults();
  return {...data, companyTemplates: data.companyTemplates?.map(t =>
    t.id === `standard/${t.companyId}` && JSON.stringify(t.contract) === JSON.stringify(previous)
      ? {...t, revision:t.revision + 1, contract:structuredClone(contract ?? emptyContractDefaults())}
      : t)};
}

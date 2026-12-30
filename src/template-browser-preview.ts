import {newCompany} from './companies.ts';
import {customTemplateFor, docTypes} from './company-templates.ts';
import {createOrder, docPrefixes, documentView} from './documents.ts';
import {addProductColumn, initialWorkspace, setProductField, type CompanyTemplate, type DocType, type Language, type Quote} from './domain.ts';
import {applyTranslations, translationFields, usesEnglishIdentity, type Localization} from './localization.ts';
import type {CustomTemplateRenderInput} from './template-context.ts';
import {customTemplateHtml} from './template-engine.ts';

// Tiny 1x1 neutral placeholder raster images encoded statically so 0ms browser preview needs zero network or Node fs.
const SAMPLE_LOGO_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEgAAAAgCAYAAAA68f6LAAAAWElEQVR42u3PMQEAAAgDINc/9A02gAMH3pK6t0sBAgQIECBAgAABAgQIECBAgAABAgQIECBAgAABAgQIECBAgAABAgQIECBAgAABAgQIECBAgAABAgQIPBZo8wB92m4hXgAAAABJRU5ErkJggg==';
const SAMPLE_SEAL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAHgAAAAsCAYAAADjX7+HAAAAX0lEQVR42u3BAQ0AAADCoPdPbQ8HFAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADwN0vAAAGh2x4QAAAAAElFTkSuQmCC';

const previewBank = {
  id: 'example-bank',
  name: '示例收款账号',
  disabled: false,
  beneficiary: 'Sample Trading Ltd.',
  account: '253398449268',
  bank: 'Example International Bank',
  swift: 'EXAMPLE0XXX',
  bankAddress: '1 Example Financial Road, Shanghai, China',
  beneficiaryAddress: 'Room 1001, Block A, 1 Example Road, Shanghai',
};

export function createBrowserSampleOrder(draft: CompanyTemplate, docType: DocType): Quote {
  const data = initialWorkspace();
  const profile = {
    ...newCompany(),
    id: 'example',
    name: '示例外贸有限公司',
    address: '中国上海市浦东新区示例商务路 18 号',
    nameEn: 'Sample Trading Ltd.',
    addressEn: '18 Example Business Rd, Pudong, Shanghai, China',
    nameVi: 'Công ty Thương mại Mẫu',
    addressVi: 'Số 18 Đường Thương Mại, Thượng Hải',
    contact: '张明',
    phone: '+86-21-5555-8800',
    whatsapp: '+86-138-0000-8800',
    zalo: '0901234567',
    email: 'sales@example.invalid',
    registration: '91310000EXAMPLE01X',
    defaultTemplateId: 'example-template',
    banks: [previewBank],
  };
  const template: CompanyTemplate = {
    ...structuredClone(draft),
    id: profile.defaultTemplateId,
    companyId: profile.id,
    name: draft.name || '示例模板',
    disabled: false,
    bankId: draft.bankId ? previewBank.id : previewBank.id,
  };
  const q = createOrder(data.templates[0], {...data, companies: [profile], companyTemplates: [template]}, profile.id);
  q.customer = 'Global Horizon Imports Ltd.';
  q.customerContact = 'Alex Morgan';
  q.phone = '+61-400-111-222';
  q.demo = true;
  q.date = '2026-01-15';
  for (const type of docTypes) {
    const doc = q.doc!.docs![type];
    doc.number = docPrefixes[type] + '2026011501';
    doc.date = q.date;
    if (doc.validUntil !== undefined) doc.validUntil = '2026-01-30';
  }
  Object.assign(q.doc!, {
    buyerAddress: '88 Market Street, Sydney NSW 2000, Australia',
    buyerEmail: 'alex@horizon-imports.example',
    buyerRegistration: 'ABN-99887766',
    declaration: 'Buyer and Seller agree on the terms below in line with the principle of honesty and trust.',
    paymentMethods: 'T/T Bank Transfer / Trade Assurance',
    prepayment: q.doc!.prepayment || '30',
    inspectionDays: q.doc!.inspectionDays || '7',
    latePolicy: q.doc!.latePolicy || '双方友好协商处理',
    law: q.doc!.law || '适用中华人民共和国法律',
    forum: q.doc!.forum || '中国国际经济贸易仲裁委员会',
    place: q.doc!.place || '上海',
    loadingPlace: 'Shanghai Port, China',
    destination: 'Sydney Port, Australia',
    transport: 'Sea Freight (FCL)',
    vehicle: 'COSCO HARMONY V.2601',
    shipDate: '2026-02-10',
    marks: 'GHI / SYD / NO.1-10',
  });

  const s = q.schemes[0];
  if (docType !== 'packing') {
    s.discount = '150.00';
    s.fees = [{id: 'fee-sample', name: 'Wooden Crate Packing', amount: '120.00'}];
  }
  const powerCol = addProductColumn(s, 'Power', 'text');
  const first = s.products[0];
  Object.assign(first, {
    name: 'Industrial Food Mixer',
    model: 'FL-800',
    spec: '380V / 50Hz · SUS304 Stainless Steel',
    hsCode: '84381000',
    quantity: '2',
    unit: 'Set',
    price: '2450.00',
  });
  setProductField(first, powerCol, '5.5 kW');
  first.params = [
    {id: 'p1', name: 'Capacity', value: '800 L'},
    {id: 'p2', name: 'Voltage', value: '380V / 3-Phase'},
  ];
  Object.assign(first.packing!, {
    packing: 'Wooden Case', perCarton: '1', length: '120', width: '80', height: '95', netPerCarton: '185', grossPerCarton: '210',
  });

  const targetTerms = q.doc!.docs![docType].terms;
  if (!targetTerms.some(term => /^\s*(?:!|【重要】|\[IMPORTANT\])/i.test(term.text))) {
    targetTerms.push({id: 'example-important', text: '! Goods are insured during transit; verify seal integrity before unloading.'});
  }
  return q;
}

export function buildBrowserOrderPreviewInput(
  q: Quote,
  view: DocType,
  language: Language,
  localization?: Localization,
  seal?: string,
): CustomTemplateRenderInput {
  const source = localization && language !== 'zh'
    ? applyTranslations(q, localization.entries, language, view)
    : structuredClone(q);
  if (language !== 'zh' && usesEnglishIdentity(language)) {
    source.company = {
      ...source.company,
      name: q.company.nameEn?.trim() || source.company.name,
      address: q.company.addressEn?.trim() || source.company.address,
    };
  }
  const shown = documentView(source, view);
  if (source.doc && shown.doc) {
    const {
      origin, loadingPlace, destination, transport, vehicle, shipDate, marks,
      showImages, leadTime, incoterm, payment, paymentMethods, declaration, buyerEmail, reference, stamp,
    } = source.doc;
    shown.doc = {
      origin, loadingPlace, destination, transport, vehicle, shipDate, marks,
      showImages, leadTime, incoterm, payment, reference, stamp,
      ...(paymentMethods !== undefined ? {paymentMethods} : {}),
      ...(declaration !== undefined ? {declaration} : {}),
      ...(buyerEmail !== undefined ? {buyerEmail} : {}),
      ...shown.doc,
    };
  }
  const contractZh = view === 'contract' && language !== 'zh' ? documentView(q, 'contract').doc : undefined;
  return {
    ...shown,
    ...(language !== 'zh' ? {_language: language, _companyZh: q.company} : {}),
    ...(contractZh ? {_contractZh: contractZh} : {}),
    ...(seal ? {seal} : {}),
  };
}

export function canRenderBrowserSandboxPreview(template: CompanyTemplate | undefined, docType: DocType): boolean {
  return customTemplateFor(template, docType)?.engine === 'html';
}

export function buildBrowserTemplatePreviewHtml(
  template: CompanyTemplate,
  docType: DocType,
  language: Language,
  order?: Quote,
  localization?: Localization,
  seal?: string,
): string {
  const previewTemplate: CompanyTemplate = !template.logo && !order
    ? {...template, logo: SAMPLE_LOGO_PNG}
    : template;
  const q = order ?? createBrowserSampleOrder(previewTemplate, docType);
  const targetLang: Language = docType === 'contract' && !order ? (language === 'zh' ? 'vi' : language) : language;
  const syntheticLoc: Localization | undefined = !order && targetLang !== 'zh' ? {
    id: 'browser-example',
    quoteId: q.id,
    revision: q.revision,
    version: 1,
    status: 'succeeded',
    model: 'browser-preview',
    language: targetLang,
    entries: translationFields(q, targetLang).map(field => ({...field, text: field.fixed || field.source, origin: 'fixed'})),
  } : localization;
  const input = buildBrowserOrderPreviewInput(
    q,
    docType,
    targetLang,
    syntheticLoc,
    seal ?? (!order && docType !== 'quotation' ? SAMPLE_SEAL_PNG : undefined),
  );
  const rawHtml = customTemplateHtml(input, docType, previewTemplate);
  const previewStageStyle = '<style>html{background:#fff}body{margin:0;padding:18px 20px;box-sizing:border-box}</style>';
  return rawHtml + previewStageStyle;
}

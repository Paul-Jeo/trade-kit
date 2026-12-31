import Decimal from 'decimal.js';
import type { GlossaryEntry } from './glossary.ts';

export const fieldTypes = ['text', 'number', 'date', 'image', 'select'] as const;
export type FieldType = (typeof fieldTypes)[number];
export type FieldOption = { code: string; label: string };
export type CommonTerm = { id: string; name: string; text: string };
export type Extra = { options?: FieldOption[]; id: string; label: string; type: FieldType; value: string; required?: boolean; showInPdf?: boolean; columnKey?: string };
// An order's seller snapshot. The foreign names come from its company profile; orders saved
// before company profiles existed have none.
export type Company = { name: string; address: string; contact: string; phone: string; zalo: string; whatsapp?: string; email: string; partner: string; partnerAddress: string; nameEn?: string; addressEn?: string; nameVi?: string; addressVi?: string };
export type ParamRow = { id: string; name: string; value: string };
export type Variant = { id: string; label: string; price: string; params?: ParamRow[] };
export type LibraryProductFields = {
  name: string; model: string; unit: string; price: string; images: string[]; params: ParamRow[]; hsCode?: string;
};
export type LibraryProduct = LibraryProductFields & {
  companyId?: string;
  id: string; version: number; owner?: string; variants?: Variant[]; disabled: boolean; updated: string;
};
export type PickedProductFields = LibraryProductFields & { label?: string };
export type ProductPick = {
  libraryId: string; version: number;
  snapshot: PickedProductFields & { variantId?: string; library?: PickedProductFields };
};
export type Product = {
  hsCode?: string; quoteOnly?: boolean; packing?: PackingInfo; id: string; name: string; model: string; spec: string; quantity: string; unit: string; price: string; image: string; extras: Extra[];
  libraryId?: string; params?: ParamRow[]; images?: string[]; printImages?: string[]; block?: { id: string; title?: string }; variantOf?: string; picked?: ProductPick;
};
export type Fee = { id: string; name: string; amount: string };
export type ProductColumn = { options?: FieldOption[]; key: string; label: string; type?: FieldType };
export type Scheme = { freight?: string; insurance?: string; kind?: 'product'; image?: string; totalLabel?: string; showQuantityTotal?: boolean; aggregateTiers?: boolean; hideTotal?: boolean; productColumns?: ProductColumn[]; id: string; name: string; condition: string; trade: string; terms: string; products: Product[]; fees: Fee[]; discount: string; extras: Extra[] };
export type LayoutOptions = { fontSize?: 'compact' | 'standard' | 'large'; margin?: 'compact' | 'standard' | 'wide'; imageSize?: 'small' | 'medium'; columnWidths?: Record<string, number> };
// logo, note and packingColumns are read by the modern layout; the template editor sets them later.
export type Template = { logo?: string; note?: { zh: string; vi: string; image: string }; packingColumns?: boolean; layout?: 'dongming' | 'standard' | 'modern' | 'formal' | 'paramSheet'; layoutOptions?: LayoutOptions; id: string; name: string; description: string; accent: string; status: 'published' | 'draft' | 'inactive'; version: number; fields: Extra[]; sections: string[]; paper: 'portrait' | 'landscape' };
export type TermItem = { id: string; text: string };
// An order is stored as a quote record (docType 'order') so it reuses revisions,
// PDF jobs and translation. Its five documents are views built for rendering.
// A record without docType is a legacy multi-scheme quotation.
export type DocType = keyof typeof docTypeNames;
export const orderStages = ['quote', 'deal', 'shipping'] as const;
export type OrderStage = (typeof orderStages)[number];
export type DocEntry = { number: string; date: string; validUntil?: string; terms: TermItem[] };
export type SellerKey = 'dongming' | 'huawang';
export type Language = 'zh' | 'vi' | 'en' | 'es' | 'de' | 'fr';
export const dongmingLanguages: readonly Language[] = ['zh', 'vi'];
export type CompanyDefaults = { quotationTerms: string[]; incoterm: string; payment: string; leadTime: string; paymentMethods?: string; declaration?: string };
// A seller company kept in the workspace. The two original sellers keep their old codes as ids.
// Profiles are never deleted, only disabled; orders keep a snapshot of the profile they used.
export type CompanyProfile = { banks?: BankAccount[]; defaultTemplateId?: string; id: string; name: string; address: string; nameEn: string; addressEn: string; nameVi: string; addressVi: string;
  contact: string; phone: string; zalo: string; whatsapp?: string; email: string; registration: string; bank: BankInfo; partner: string; partnerAddress: string;
  defaults: CompanyDefaults; logo: string; seal?: string; layout: 'formal' | 'dongming'; accent: string; language: Language; disabled: boolean };
export type BankInfo = { beneficiary: string; account: string; bank: string; swift: string; bankAddress: string; beneficiaryAddress?: string };
export type BankAccount = BankInfo & { id: string; name: string; disabled: boolean };
export type SellerProfile = { name: string; address: string; contact: string; phone: string; email: string; registration: string; bank: BankInfo };
// A contract default is a Chinese value with its confirmed Vietnamese text.
export type FixedText = { zh: string; vi: string };
export type ContractDefaults = { place: FixedText; latePolicy: FixedText; law: FixedText; forum: FixedText; prepayment: string; inspectionDays: string };
export type TemplateColumn = { key: string; label: string; visible: boolean };
export type DocTemplate = { title: string; columns: TemplateColumn[]; terms: string[]; declaration?: string };
export type TemplateLabels = Record<string, Partial<Record<Exclude<Language, 'zh'>, { text: string; manual: boolean }>>>;
export type TemplateFieldMapping = { originalText: string; placeholder: string; label: string; location?: string };
export type TemplateDensity = 'compact' | 'standard' | 'comfortable';
export type TemplateThemeConfig = {
  accent?: string;
  density?: TemplateDensity;
  fontSize?: 'compact' | 'standard' | 'large';
  showLogo?: boolean;
  showSeal?: boolean;
  showBank?: boolean;
  showDeclaration?: boolean;
  highlightWarningTerms?: boolean;
};
export type CustomTemplateConfig = {
  engine: 'html' | 'xlsx';
  sourceKind: 'builtin' | 'imported-xlsx' | 'imported-docx' | 'imported-pdf' | 'imported-image';
  sourceFilename?: string;
  docTypes?: DocType[];
  html?: string;
  xlsxBase64?: string;
  xlsxAssetId?: string;
  coverImageId?: string;
  fieldMappings?: TemplateFieldMapping[];
  builtinId?: string;
  bilingualLabels?: boolean;
  showBankOnQuotation?: boolean;
  staticLabels?: Record<string, string>;
};
export type CompanyTemplate = {
  id: string; companyId: string; name: string; revision: number; disabled: boolean;
  layout: CompanyProfile['layout']; accent: string; logo: string; layoutOptions: LayoutOptions;
  paper: Template['paper']; language: Language; bankId: string;
  trade: Omit<CompanyDefaults, 'quotationTerms'>; contract: ContractDefaults;
  docs: Record<DocType, DocTemplate> & {quotation: DocTemplate & {layout?: 'paramSheet'}}; labels: TemplateLabels;
  customTemplate?: CustomTemplateConfig;
  themeConfig?: TemplateThemeConfig;
};
export type DocumentSettings = { layout?: 'formal' | 'dongming'; accent?: string; seller: SellerKey; profiles: Record<SellerKey, SellerProfile>; partner?: { name: string; address: string }; contract?: ContractDefaults };
export const CRM_TIERS = ['A', 'B', 'C', 'D'] as const;
export type CrmTier = (typeof CRM_TIERS)[number];
export const CRM_STAGES = [
  '① 新线索/未破冰',
  '② 需求摸底',
  '③ 已报价/方案',
  '④ 议价/核运费',
  '⑤ 逼单待定金',
  '⑥ 已成交',
  '⑦ 沉默待激活',
] as const;
export type CrmStage = (typeof CRM_STAGES)[number];
export type CustomerCrm = {
  recordId?: string;
  tier?: CrmTier;
  archivedPrevTier?: 'A' | 'B' | 'C';
  stage?: CrmStage;
  todoStatus?: string;
  lastSpeaker?: string;
  owner?: string;
  silentDays?: number;
  nextFollowup?: string;
  lastInteraction?: string;
  cityPort?: string;
  volume?: string;
  brands?: string;
  cycle?: string;
  role?: string;
  needs?: string;
  latestSummary?: string;
  nextAction?: string;
  historyLog?: string;
  whatsapp?: string;
  whatsappUrl?: string;
  metaUrl?: string;
  feishuSnapshotHash?: string;
  localCrmEdited?: boolean;
  pendingSyncFields?: string[];
};
export type CrmFollowupLog = {
  id: string;
  time: string;
  customerId?: string;
  customerName: string;
  channel: string;
  actionType: string;
  summary: string;
  detail: string;
  owner: string;
};
export type CustomerFields = {name: string; address: string; contact: string; phone: string; registration: string; email?: string};
export type Customer = CustomerFields & {id: string; email: string; note: string; language?: Language; currency?: string; disabled: boolean; version: number; updated: string; crm?: CustomerCrm};
// An order holds every field. A document view keeps the ones it prints.
export type TradeDocument = { customerPick?: {customerId: string; version: number; fields: CustomerFields}; language?: Language; templates?: Partial<Record<DocType, CompanyTemplate>>; title?: string; packingColumns?: TemplateColumn[]; label?: string; copiedFrom?: {id: string; number: string}; docs?: Record<DocType, DocEntry>; refs?: { pi: string; sc: string; ci: string }; seller: string; sellerRegistration: string; buyerAddress: string; buyerRegistration: string; buyerEmail?: string;
  bank?: BankInfo; validUntil?: string; incoterm?: string; payment?: string; paymentMethods?: string; leadTime?: string; declaration?: string; showImages?: boolean;
  stage?: OrderStage; stamp?: boolean;
  reference?: string; transport?: string; loadingPlace?: string; destination?: string; vehicle?: string; shipDate?: string; origin?: string; marks?: string;
  place?: string; prepayment?: string; balance?: string; inspectionDays?: string; latePolicy?: string; law?: string; forum?: string; supplement?: string; knownVi?: FixedText[] };
// Per-carton inputs; the four totals are manual overrides, empty means calculated.
export type PackingInfo = { packing: string; perCarton: string; netPerCarton: string; grossPerCarton: string; length: string; width: string; height: string; cartons: string; netWeight: string; grossWeight: string; volume: string };
export const docTypeNames = { quotation: '报价单', proforma: '形式发票', contract: '销售合同', commercial: '商业发票', packing: '装箱单' };
export const isDocType = (value: unknown): value is DocType => typeof value === 'string' && Object.hasOwn(docTypeNames, value);
export const docNumberLabels: Record<DocType, string> = { quotation: '报价编号', proforma: 'PI 编号', contract: '合同编号', commercial: '发票号', packing: '装箱单号' };
export type Quote = { companyTemplate?: CompanyTemplate; companyId?: string; docType?: DocType | 'order'; doc?: TradeDocument; sharedTerms?: TermItem[]; id: string; number: string; title: string; date: string; customer: string; customerContact: string; phone: string; currency: string; mode: 'order' | 'unit'; company: Company; template: Template; schemes: Scheme[]; extras: Extra[]; revision: number; previewRevision: number; updated: string; demo: boolean };
export type Data = { customers?: Customer[]; crmLogs?: CrmFollowupLog[]; productLibrary?: LibraryProduct[]; glossary?: GlossaryEntry[]; glossaryRevision?: number; companyTemplates?: CompanyTemplate[]; companies?: CompanyProfile[]; documentSettings?: DocumentSettings; commonTerms?: CommonTerm[]; version: 1; company: Company; templates: Template[]; templateVersions?: Template[]; templateDrafts?: Template[]; quotes: Quote[] };

export const uid = () => crypto.randomUUID();
export const today = (now = new Date(), timeZone?: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
export const company: Company = {
  name: '', address: '', contact: '', phone: '', zalo: '', email: '', partner: '', partnerAddress: '',
};
export type CurrencyMeta = {
  code: string;
  name: string;
  symbol: string;
  decimals: number;
  wordsName: string;
};
export const CURRENCY_CATALOG: readonly CurrencyMeta[] = [
  { code: 'USD', name: '美元 USD', symbol: '$', decimals: 2, wordsName: 'US DOLLARS' },
  { code: 'EUR', name: '欧元 EUR', symbol: '€', decimals: 2, wordsName: 'EUROS' },
  { code: 'GBP', name: '英镑 GBP', symbol: '£', decimals: 2, wordsName: 'BRITISH POUNDS' },
  { code: 'CNY', name: '人民币 CNY', symbol: '¥', decimals: 2, wordsName: 'CHINESE YUAN' },
  { code: 'JPY', name: '日元 JPY', symbol: '¥', decimals: 0, wordsName: 'JAPANESE YEN' },
  { code: 'VND', name: '越南盾 VND', symbol: '₫', decimals: 0, wordsName: 'VIETNAMESE DONG' },
  { code: 'AED', name: '阿联酋迪拉姆 AED', symbol: 'AED ', decimals: 2, wordsName: 'UAE DIRHAMS' },
  { code: 'SAR', name: '沙特里亚尔 SAR', symbol: 'SAR ', decimals: 2, wordsName: 'SAUDI RIYALS' },
  { code: 'BRL', name: '巴西雷亚尔 BRL', symbol: 'R$', decimals: 2, wordsName: 'BRAZILIAN REAIS' },
  { code: 'MXN', name: '墨西哥比索 MXN', symbol: 'MX$', decimals: 2, wordsName: 'MEXICAN PESOS' },
  { code: 'AUD', name: '澳元 AUD', symbol: 'A$', decimals: 2, wordsName: 'AUSTRALIAN DOLLARS' },
  { code: 'CAD', name: '加元 CAD', symbol: 'C$', decimals: 2, wordsName: 'CANADIAN DOLLARS' },
  { code: 'THB', name: '泰铢 THB', symbol: '฿', decimals: 2, wordsName: 'THAI BAHT' },
];
const currencyByCode = new Map(CURRENCY_CATALOG.map(entry => [entry.code, entry]));
export const currencyInfo = (currency: string): CurrencyMeta | undefined =>
  currencyByCode.get(currency.trim().toUpperCase());
export const currencySymbol = (currency: string): string =>
  currencyInfo(currency)?.symbol ?? `${currency.trim().toUpperCase()} `;
export const currencyNames: Record<string, string> = Object.fromEntries(
  CURRENCY_CATALOG.map(entry => [entry.code, entry.name]),
);
export const CUSTOMER_CURRENCIES = [
  'USD', 'EUR', 'GBP', 'CNY', 'JPY', 'VND', 'AED', 'SAR', 'BRL', 'MXN', 'AUD', 'CAD', 'THB',
] as const;
export type CustomerCurrency = (typeof CUSTOMER_CURRENCIES)[number];
export const isCustomerCurrency = (value: unknown): value is CustomerCurrency =>
  typeof value === 'string' && (CUSTOMER_CURRENCIES as readonly string[]).includes(value);
export const digits = (currency: string) => currencyInfo(currency)?.decimals ?? (currency === 'VND' || currency === 'JPY' ? 0 : 2);
export function decimal(value: string, positive = false) {
  if (!/^\d+(\.\d+)?$/.test(value)) return null;
  const n = new Decimal(value);
  return n.isFinite() && (!positive || n.gt(0)) ? n : null;
}
export const validDecimal = (v: string, positive = false) => decimal(v, positive) !== null;
// A blank balance means the prepayment is missing or out of range. Full payment leaves "0".
export function prepaymentBalance(value = ''): string {
  const paid = decimal(value);
  return paid?.lte(100) ? new Decimal(100).minus(paid).toFixed() : '';
}
export const formatQuantity = (value: Decimal) => value.toFixed().replace(/^\d+/, n => n.replace(/\B(?=(\d{3})+$)/g, ','));
const rounded = (value: Decimal, currency: string) => value.toDecimalPlaces(digits(currency), Decimal.ROUND_HALF_UP);
export function lineAmount(p: Product, currency: string) {
  const quantity = decimal(p.quantity, true), price = decimal(p.price);
  return quantity && price ? rounded(quantity.mul(price), currency) : null;
}
export function totals(s: Scheme, currency: string) {
  const lines = s.products.map(p => lineAmount(p, currency));
  let invalid = !lines.length || lines.includes(null);
  const subtotal = lines.reduce<Decimal>((sum, v) => sum.plus(v ?? 0), new Decimal(0));
  const charge = (value: string) => {
    const n = decimal(value);
    if (n) return rounded(n, currency);
    invalid = true;
    return new Decimal(0);
  };
  const discount = charge(s.discount === '' ? '0' : s.discount);
  const fees = s.fees.reduce((sum, fee) => sum.plus(charge(fee.amount)), new Decimal(0));
  const freight = charge(s.freight || '0'), insurance = charge(s.insurance || '0');
  const total = subtotal.minus(discount).plus(fees).plus(freight).plus(insurance);
  return { subtotal, discount, fees, freight, insurance, total, invalid };
}
export function money(value: Decimal | string | number | null, currency: string) {
  if (value === null) return '—';
  return new Decimal(value).toFixed(digits(currency), Decimal.ROUND_HALF_UP).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}
export function product(): Product { return { id: uid(), name: '', model: '', spec: '', quantity: '', unit: '件', price: '', image: '', extras: [] }; }
export function scheme(_index = 1): Scheme { return { id: uid(), name: '', condition: '', trade: 'FOB', terms: '', products: [product()], fees: [], discount: '', extras: [] }; }
export function copyScheme(source: Scheme): Scheme {
  const s = structuredClone(source);
  s.id = uid(); s.name = s.name.trim() ? `${s.name} · 副本` : '';
  s.products.forEach(p => { p.id = uid(); p.extras.forEach(f => f.id = uid()); });
  s.fees.forEach(f => f.id = uid()); s.extras.forEach(f => f.id = uid());
  return s;
}
export function createQuote(template: Template, profile: Company, existing: Quote[]): Quote {
  const date = today(); const prefix = date.replaceAll('-', '');
  let serial = 1; while (existing.some(q => q.number === `${prefix}${String(serial).padStart(2,'0')}`)) serial++;
  return { sharedTerms: [{id:uid(),text:'贸易条款：FOB。以上产品价格均按 FOB 条款报价。'},{id:uid(),text:'有效期：自报价日期起 7 天内有效（含报价当日）。'}], id: uid(), number: `${prefix}${String(serial).padStart(2,'0')}`, title: '', date, customer: '', customerContact: '', phone: '', currency: 'USD', mode: 'order', company: structuredClone(profile), template: structuredClone(template), schemes: [{...scheme(),kind:'product',trade:'',aggregateTiers:true}], extras: template.fields.map(f => ({ ...structuredClone(f), id: uid() })), revision: 1, previewRevision: 0, updated: new Date().toISOString(), demo: false };
}
export type QuoteIssue={message:string;groupId?:string;rowId?:string;field?:string;quoteField?:string};
export function quoteIssues(q:Quote):QuoteIssue[] {
  const issues:QuoteIssue[]=[];
  const add=(message:string,target:Omit<QuoteIssue,'message'>={})=>issues.push({message,...target});
  const numberLabel=q.docType==='order'?'订单编号':q.docType?docNumberLabels[q.docType]:'报价编号';
  if(!q.number.trim())add(`请填写${numberLabel}`,{quoteField:numberLabel});
  else if(q.number.trim().length>80 || /[\\/:*?"<>|\x00-\x1f]/.test(q.number))add(`${numberLabel}限 80 字，不可包含斜杠、冒号等文件名特殊字符`,{quoteField:numberLabel});
  const dateLabel=q.docType==='contract'?'签订日期':q.docType?'单据日期':'报价日期';
  if(!q.date)add(`请选择${dateLabel}`,{quoteField:dateLabel});
  if(q.docType==='contract'){
    // Contracts carry no product rows; every template blank must be filled.
    const d=q.doc!;
    if(!q.company.name.trim())add('甲方名称为空，请到基础设置 · 单证资料补齐');
    if(!q.customer.trim())add('请填写乙方名称',{quoteField:'乙方名称'});
    const text:[keyof TradeDocument,string][]=[['place','签订地点'],['latePolicy','逾期付款、逾期交货的处理方式'],['law','适用法律'],['forum','争议处理机构 / 法院']];
    for(const [k,label] of text)if(!String(d[k]??'').trim())add(`请填写${label}`,{quoteField:label});
    if(prepaymentBalance(d.prepayment)==='')add('请填写 0–100 之间的预付款比例',{quoteField:'预付款比例 %'});
    if(!/^[1-9]\d{0,2}$/.test(d.inspectionDays??''))add('请填写验收工作日（1–999 的整数）',{quoteField:'验收工作日'});
    return issues;
  }
  // An order checks only its header here; each document view checks what it prints.
  if(q.docType==='order')return issues;
  else if(q.docType){
    if(!q.company.name.trim())add('卖方名称为空，请到基础设置 · 单证资料补齐');
    if(!q.customer.trim())add('请填写买方名称',{quoteField:'买方名称'});
    if((q.docType==='proforma'||q.docType==='commercial') && q.doc && !q.doc.bank && '_companyTemplate' in q) add('请选择一个可用的收款账号',{quoteField:'银行账号'});
    if(!q.schemes[0]?.products.length)add('请至少添加一个产品',{quoteField:'产品'});
  }
  else if(!q.company.name.trim())add('模板缺少报价公司名称，请到模板管理补齐公司资料');
  const extras=(fs:Extra[],location:string,target:Omit<QuoteIssue,'message'>={})=>fs.forEach(f=>{
    const dest={...target,field:f.columnKey||f.label};
    if(f.required&&!f.value.trim())add(`${location}：请填写${f.label}`,dest);
    if(f.type==='number'&&f.value&&!/^-?\d+(\.\d+)?$/.test(f.value))add(`${location}：${f.label}应填写有效数字`,dest);
    if(f.type==='select'&&f.value&&!f.options?.some(o=>o.code===f.value))add(`${location}：请重新选择${f.label}`,dest);
  });
  extras(q.extras,'客户与贸易信息');
  q.schemes.forEach((s,si)=>{
    const name=q.docType==='packing'?'装箱明细':q.docType?'产品':s.products[0]?.name.trim()||s.name.trim()||`第 ${si+1} 款产品`;
    const group={groupId:s.id};
    if(!s.products.length&&!q.docType)add(`${name}：至少添加一行报价`,group);
    extras(s.extras,name,group);
    s.products.forEach((p,pi)=>{
      const loc=`${name} / 第 ${pi+1} 行`,target={...group,rowId:p.id};
      if(!p.name.trim())add(`${loc}：请填写产品名称`,{...target,field:'name'});
      if(!p.unit.trim())add(`${loc}：请填写单位`,{...target,field:'unit'});
      if(q.mode==='order'&&!validDecimal(p.quantity,true))add(`${loc}：请填写大于 0 的数量`,{...target,field:'quantity'});
      if(p.quantity.includes('.')&&p.quantity.split('.')[1].length>4)add(`${loc}：数量最多 4 位小数`,{...target,field:'quantity'});
      if(p.packing){
        // Packing lists carry no prices; their optional numbers must still be readable.
        const labels:Record<string,string>={perCarton:'每箱数量',netPerCarton:'每箱净重',grossPerCarton:'每箱毛重',length:'纸箱长',width:'纸箱宽',height:'纸箱高',cartons:'箱数',netWeight:'净重',grossWeight:'毛重',volume:'体积'};
        for(const [k,label] of Object.entries(labels)){const v=(p.packing as Record<string,string>|undefined)?.[k]??'';if(v&&!validDecimal(v))add(`${loc}：${label}应填写有效数字`,{...target,field:k});}
      }
      if(q.docType!=='packing'){
      if(!validDecimal(p.price))add(`${loc}：请填写有效单价（可以为 0）`,{...target,field:'price'});
      if(p.price.includes('.')&&p.price.split('.')[1].length>6)add(`${loc}：单价最多 6 位小数`,{...target,field:'price'});
      }
      extras(p.extras,loc,target);
    });
    if(s.discount!==''&&!validDecimal(s.discount))add(`${name}：折扣应为非负金额`,{...group,field:'折扣金额'});
    s.fees.forEach((f,i)=>{if(!f.name.trim()||!validDecimal(f.amount))add(`${name} / 费用 ${i+1}：请填写费用名称与金额`,{...group,field:`费用 ${i+1}`});});
  });
  return issues;
}
export function quoteErrors(q:Quote):string[]{return quoteIssues(q).map(e=>e.message);}
export const templateSections: readonly string[] = ['公司抬头', '客户与报价信息', '产品报价方案', '条款与说明', '页脚'];
export function defaultTemplates(): Template[] {
  return [
    { id: 'dongming', name: '经典双栏报价', description: '公司双栏抬头 · 图文产品明细 · 多套方案', accent: '#194D85', status: 'published', version: 1, fields: [], sections: [...templateSections], paper: 'portrait' },
    { id: 'standard', layout: 'standard', name: '标准商务报价', description: '简洁抬头 · 无图明细 · 通用业务字段', accent: '#384b5d', status: 'published', version: 1, fields: [], sections: [...templateSections], paper: 'portrait' },
  ];
}

// Old local drafts omit productColumns; keep their data and use the default order.
export const defaultProductColumns: ProductColumn[] = [
  { key: 'index', label: '序号' }, { key: 'name', label: '产品名称' },
  { key: 'image', label: '产品图片' }, { key: 'model', label: '产品型号' }, { key: 'spec', label: '规格与配件' },
  { key: 'quantity', label: '数量' }, { key: 'price', label: '单价' }, { key: 'amount', label: '金额' },
];
export const orderProductColumns: ProductColumn[] = [
  { key: 'index', label: '序号' }, { key: 'image', label: '图片' }, { key: 'name', label: '品名' },
  { key: 'model', label: '型号' }, { key: 'spec', label: '规格与配件' }, { key: 'hs', label: 'HS 编码' },
  { key: 'quantity', label: '数量' }, { key: 'price', label: '单价' }, { key: 'amount', label: '金额' },
];
export const validCustomColumnKey = (key: string) => /^custom-[\w-]{1,190}$/.test(key);
export const columnsFor = (s: Scheme): ProductColumn[] => {
  const columns = s.productColumns ?? (s.products.some(p => p.hsCode !== undefined || p.packing !== undefined) ? orderProductColumns : defaultProductColumns);
  if (columns.some(c => c.key === 'model')) return columns;
  const upgraded = [...columns];
  upgraded.splice(Math.max(0, upgraded.findIndex(c => c.key === 'spec')), 0, {key:'model',label:'产品型号'});
  return upgraded;
};
export function addProductColumn(s: Scheme, label: string, type: FieldType, options?: FieldOption[]) {
  const column = { key: `custom-${uid()}`, label: label.trim(), type, ...(type==='select'?{options:structuredClone(options??[])}:{}) };
  s.productColumns = [...columnsFor(s), column];
  return column;
}
export function setProductField(p: Product, column: ProductColumn, value: string) {
  const existing = p.extras.find(f => f.columnKey === column.key);
  const change = { value, ...(column.type === 'select' ? { options: structuredClone(column.options ?? []) } : {}) };
  if (existing) Object.assign(existing, change);
  else p.extras.push({ id: uid(), columnKey: column.key, label: column.label, type: column.type!, ...change });
}
export function moveColumn(s: Scheme, index: number, direction: -1 | 1) {
  const columns = [...columnsFor(s)]; const target = index + direction;
  if (target < 0 || target >= columns.length) return;
  [columns[index], columns[target]] = [columns[target], columns[index]];
  s.productColumns = columns;
}

export function reorderColumn(s: Scheme, sourceKey: string, targetKey: string) {
  const columns = [...columnsFor(s)];
  const from = columns.findIndex(c => c.key === sourceKey), to = columns.findIndex(c => c.key === targetKey);
  if (from < 0 || to < 0 || from === to) return;
  const [column] = columns.splice(from, 1); columns.splice(to, 0, column);
  s.productColumns = columns;
}
export function removeProductColumn(s: Scheme, key: string) {
  const columns = columnsFor(s);
  if (!columns.find(c => c.key === key)?.type) return;
  s.productColumns = columns.filter(c => c.key !== key);
  s.products.forEach(p => { p.extras = p.extras.filter(f => f.columnKey !== key); });
}

export function fieldDisplayValue(field: Extra): string {
  return field.type==='select'?(field.options?.find(o=>o.code===field.value)?.label??''):field.value;
}
export function validOptions(options: FieldOption[] | undefined): boolean {
  return !!options?.length && options.every(o=>o.code.trim() && o.label.trim()) && new Set(options.map(o=>o.code)).size===options.length;
}
export function applyCommonTerm(current:string,text:string,mode:'append'|'replace'):string {
  return mode==='replace' || !current.trim() ? text : `${current}\n\n${text}`;
}

export function initialWorkspace(): Data {
  return {version: 1, company: structuredClone(company), companies: [], companyTemplates: [],
    templates: defaultTemplates().filter(t => t.id === 'dongming'), quotes: []};
}

export function setProductGrouping(s: Scheme, enabled: boolean) {
  if(enabled){
    const images=[...new Set(s.products.map(p=>p.image).filter(Boolean))];
    const names=[...new Set(s.products.map(p=>p.name.trim()).filter(Boolean))];
    if(images.length>1 || names.length>1)throw new Error('本组包含不同产品，请先拆分为独立产品组。');
    s.kind='product';s.image=s.image||images[0]||'';
    s.products.forEach(p=>{p.image='';p.name=names[0]||'';});
    s.aggregateTiers ??= true;
  }else{
    if(s.image)s.products.forEach(p=>{if(!p.image)p.image=s.image!;});
    delete s.kind;delete s.image;
  }
}
export function schemeTotalLabel(s: Scheme, multiple=true): string {
  const label=s.totalLabel?.trim() || (s.kind==='product'?'本款合计':multiple?'本方案合计':'报价合计');
  const products=s.products;
  const units=new Set(products.map(p=>p.unit));
  if(!s.showQuantityTotal || units.size!==1 || products.some(p=>!validDecimal(p.quantity,true)))return label;
  const qty=products.reduce((n,p)=>n.plus(p.quantity),new Decimal(0)).toFixed().replace(/\B(?=(\d{3})+(?!\d))/g,',');
  return `${label}（${qty} ${products[0].unit}）`;
}

// Normalize only on blur: an incomplete decimal remains untouched while typing.
export function normalizeNumericInput(value:string):string {
  const text=value.trim();
  if(text.startsWith('-')){const value=normalizeNumericInput(text.slice(1));return /^\d+(\.\d+)?$/.test(value)?`-${value}`:text;}
  const plain=/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)?text:/^\d{1,3}(?:,\d{3})+(?:\.\d*)?$/.test(text)?text.replaceAll(',',''):value;
  return /^\.\d+$/.test(plain)?`0${plain}`:/^\d+\.$/.test(plain)?plain.slice(0,-1):plain;
}

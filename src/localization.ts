import { columnsFor, type Company, type DocType, type Language, type Quote, type Extra } from './domain.ts';
import {fixedCompanyText} from './company-vietnamese.ts';
import {languageNames} from './companies.ts';
import {docTypes, nonContractDocTypes} from './company-templates.ts';
import {structuredVietnamese} from './translation-numbers.ts';
import {isRedundantTradeLine} from './quote-regions.ts';
import {phase5} from './features.ts';
// The languages a document can be translated into. Vietnamese keeps its original strategy,
// so translations saved before other languages existed remain valid.
export type TranslationLanguage = Exclude<Language, 'zh'>;
const contractShort: Record<TranslationLanguage, string> = {vi: '越', en: '英', es: '西', de: '德', fr: '法'};
export const contractLanguageName = (language: Language) => `中${contractShort[language === 'zh' ? 'vi' : language]}对照`;
export type LanguageInfo = { code: Language; name: string; documents: DocType[]; layouts: ('formal' | 'dongming')[]; strategy?: string };
const allDocuments = [...docTypes];
const foreignDocuments = [...nonContractDocTypes];
const englishIdentityLanguages: Language[] = ['en', 'es', 'de', 'fr'];
export const languageTable: LanguageInfo[] = [
 { code: 'zh', name: languageNames.zh, documents: allDocuments, layouts: ['formal', 'dongming'] },
 { code: 'vi', name: languageNames.vi, documents: allDocuments, layouts: ['formal', 'dongming'], strategy: 'gemini-vi-v3' },
 ...englishIdentityLanguages.map((code): LanguageInfo => ({
  code, name: languageNames[code], get documents() { return phase5.enabled ? allDocuments : foreignDocuments; },
  layouts: ['formal'], strategy: `gemini-${code}-v1`,
 })),
];
export const translationLanguages = languageTable.filter(l => l.strategy).map(l => l.code as TranslationLanguage);
export const isTranslationLanguage = (value: unknown): value is TranslationLanguage => translationLanguages.includes(value as TranslationLanguage);
export const strategyOf = (language: TranslationLanguage) => languageTable.find(l => l.code === language)!.strategy!;
export const languageOfStrategy = (strategy: unknown) => languageTable.find(l => l.strategy && l.strategy === strategy)?.code as TranslationLanguage | undefined;
export const translationStrategy = strategyOf('vi');
// English, Spanish, German and French documents print the seller's English name and address.
export const usesEnglishIdentity = (language: Language) => englishIdentityLanguages.includes(language);
export const missingEnglishIdentity = (c: Pick<Company, 'nameEn' | 'addressEn'>) => [...(!c.nameEn?.trim() ? ['name' as const] : []), ...(!c.addressEn?.trim() ? ['address' as const] : [])];
// One check for both translating and printing: a missing English name or address stops it.
export function englishIdentityProblem(q: Quote, language: Language): string | undefined {
 if (!usesEnglishIdentity(language)) return undefined;
 const missing = missingEnglishIdentity(q.company);
 if (!missing.length) return undefined;
 return `这张订单还没有英文${missing.length === 2 ? '名称和地址' : missing[0] === 'name' ? '名称' : '地址'}，请先补上，再出${languageNames[language]}单据。`;
}
export type TranslationField = { id: string; path: (string | number)[]; source: string; context: string; mode: 'translate' | 'preserve'; fixed?: string; line?: number; libraryId?: string; customerId?: string; contractOnly?: true };
export type TranslationEntry = TranslationField & { text: string; origin: 'fixed' | 'preserved' | 'gemini' | 'deepseek' | 'openai' | 'manual' | 'glossary'; glossaryId?: string; glossaryRevision?: number };
export type Localization = { id: string; quoteId: string; revision: number; version: number; status: 'queued' | 'running' | 'succeeded' | 'failed'; entries: TranslationEntry[]; error?: string; usage?: { input: number; output: number; requests: number; elapsedMs: number; reused: number }; model: string; language?: TranslationLanguage };
// The seller name and address never go to the translation service. Vietnamese prefers the
// order's Vietnamese, then the confirmed text of the original sellers, then English;
// the other languages use the English the order was saved with.
function companyText(c: Company, k: 'name' | 'partner' | 'contact' | 'address' | 'partnerAddress', language: TranslationLanguage) {
 const own = k === 'name' ? (language === 'vi' ? [c.nameVi, c.nameEn] : [c.nameEn]) : k === 'address' ? (language === 'vi' ? [c.addressVi, c.addressEn] : [c.addressEn]) : [];
 const confirmed = fixedCompanyText(k, c[k]);
 const choices = language === 'vi' ? [own[0], confirmed, own[1]] : k === 'name' || k === 'address' ? own : [confirmed];
 return choices.map(x => x?.trim()).find(Boolean);
}
const fixed: Record<string,string> = {
 '纸箱':'Thùng carton','木箱':'Thùng gỗ','托盘':'Pallet',
 '序号':'STT','产品名称':'Tên sản phẩm','产品图片':'Hình ảnh','产品型号':'Mã sản phẩm','型号':'Mã sản phẩm','规格与配件':'Quy cách và phụ kiện','数量':'Số lượng','单价':'Đơn giá','金额':'Thành tiền','单位':'Đơn vị',
 '个':'cái','只':'cái','套':'bộ','箱':'thùng','件':'cái','杯':'cốc','包装':'Đóng gói','材质':'Chất liệu','颜色':'Màu sắc','容量':'Dung tích','交期':'Thời gian xuất hàng','付款方式':'Phương thức thanh toán','备注':'Ghi chú','模具费':'Phí khuôn','打样费':'Phí làm mẫu','运费':'Phí vận chuyển',
};
// IDs follow entities rather than array positions. Paths are rebuilt from each revision.
// The Vietnamese wording table and confirmed Vietnamese apply to Vietnamese only.
export function translationFields(q: Quote, language: TranslationLanguage = 'vi'): TranslationField[] {
 const fields:TranslationField[]=[];const vi=language==='vi';
 const order=q.docType==='order';
 const foreignContract=phase5.enabled&&order&&!vi;
 const contractScope=foreignContract?{contractOnly:true as const}:{};
 const companyTemplate=order&&q.companyTemplate;
 const add=(id:string,path:(string|number)[],source:string,context:string,mode:TranslationField['mode']='translate',libraryId?:string,customerId?:string,scope:Pick<TranslationField,'contractOnly'>={})=>{
  if(!source.trim())return;
  const known=vi&&mode==='translate'?fixed[source.trim()] || structuredVietnamese(source):undefined;
  fields.push({id,path,source,context,mode,...(known ? {fixed:known} : {}),...(libraryId ? {libraryId} : {}),...(customerId ? {customerId} : {}),...scope});
 };
 const extras=(fs:Extra[],path:(string|number)[],prefix:string)=>fs.forEach((f,i)=>{
  if(f.showInPdf===false || !f.value.trim())return;
  const templateColumn=companyTemplate&&f.columnKey;
  if(!templateColumn)add(`${prefix}/${f.id}/label`,[...path,i,'label'],f.label,'字段标签');
  if(f.type==='text')add(`${prefix}/${f.id}/value`,[...path,i,'value'],f.value,templateColumn?'产品栏目内容':`字段：${f.label}`);
  if(f.type==='select'){const oi=f.options?.findIndex(o=>o.code===f.value)??-1;if(oi>=0)add(`${prefix}/${f.id}/option/${f.value}`,[...path,i,'options',oi,'label'],f.options![oi].label,templateColumn?'产品栏目选项':`选项：${f.label}`);}
 });
 // Legal names and contacts stay editable and do not go to the provider.
 for(const k of ['name','partner','contact','address','partnerAddress'] as const){
  const source=q.company[k];const value=companyText(q.company,k,language);
  // English, Spanish, German and French print the English name and address even when the Chinese is empty.
  if(!source.trim()&&(vi||!value))continue;
  fields.push({id:`company/${k}`,path:['company',k],source,context:k.includes('Address')||k==='address'?'地址':'正式名称或联系人',mode:value?'preserve':k==='address'||k==='partnerAddress'?'translate':'preserve',...(value?{fixed:value}:{})});
 }
 for(const k of ['customer','customerContact'] as const)add(k,[k],q[k],'客户名称或联系人','preserve');
 if(q.doc){
  const doc=q.doc;
  // label and copiedFrom are private order metadata, never translation fields.
  add('doc/buyerAddress',['doc','buyerAddress'],doc.buyerAddress,'买方地址','translate',undefined,doc.customerPick?.customerId);
  for(const [k,context] of [['incoterm','贸易术语及指定地点'],['payment','付款方式'],['paymentMethods','付款渠道'],['leadTime','交货期'],['declaration','单据声明或诚信条款'],['transport','运输方式'],['loadingPlace','起运地'],['destination','目的地'],['origin','原产地']] as const)add(`doc/${k}`,['doc',k],doc[k]??'',context);
  // Identifiers and shipping marks must match the goods and other papers exactly.
  for(const [k,context] of [['reference','合同号或单据号'],['vehicle','车牌号或船名航次'],['marks','唛头']] as const)add(`doc/${k}`,['doc',k],doc[k]??'',context,'preserve');
  // Contract blanks: defaults confirmed in settings keep their Vietnamese; new wording is translated.
  if(vi||foreignContract)for(const [k,context] of [['place','合同签订地点'],['latePolicy','合同条款：逾期付款、逾期交货的处理方式'],['law','合同条款：适用法律'],['forum','合同条款：争议提交的仲裁机构或法院']] as const){
   const source=doc[k]??'';if(!source.trim())continue;const known=vi?doc.knownVi?.find(t=>t.zh===source.trim()):undefined;
   fields.push({id:`doc/${k}`,path:['doc',k],source,context,mode:'translate',...(known?{fixed:known.vi}:{}),...contractScope});
  }
  if(vi||foreignContract)(doc.supplement??'').split('\n').forEach((source,line)=>{if(source.trim())fields.push({id:`doc/supplement/line/${line}`,path:['doc','supplement'],source,context:'合同补充条款',mode:'translate',line,...contractScope});});
  if(doc.bank){
   add('doc/bank/bank',['doc','bank','bank'],doc.bank.bank,'开户银行名称','preserve');
   add('doc/bank/bankAddress',['doc','bank','bankAddress'],doc.bank.bankAddress,'银行地址','preserve');
   add('doc/bank/beneficiary',['doc','bank','beneficiary'],doc.bank.beneficiary,'收款人户名','preserve');
   add('doc/bank/beneficiaryAddress',['doc','bank','beneficiaryAddress'],doc.bank.beneficiaryAddress??'','收款人地址','preserve');
  }
 }
 extras(q.extras,['extras'],'quote');
 q.sharedTerms?.forEach((term,i)=>add(`term/${term.id}`,['sharedTerms',i,'text'],term.text,'整单共用报价条款，保留段内换行'));
 // Each order document keeps its own remarks.
 for(const [kind,entry] of Object.entries(q.doc?.docs??{}))if(vi||foreignContract||kind!=='contract')entry.terms.forEach((term,i)=>add(`doc/docs/${kind}/term/${term.id}`,['doc','docs',kind,'terms',i,'text'],term.text,'单证备注条款，保留段内换行','translate',undefined,undefined,kind==='contract'?contractScope:{}));
 if(q.docType!=='contract')q.schemes.forEach((s,si)=>{
  const root=['schemes',si];const prefix=`scheme/${s.id}`;
  if(s.totalLabel)add(`${prefix}/totalLabel`,[...root,'totalLabel'],s.totalLabel,'合计名称');
  if(!order)for(const k of (q.sharedTerms===undefined?['name','condition','trade']:['name','condition']) as ('name'|'condition'|'trade')[])add(`${prefix}/${k}`,[...root,k],s[k],k==='condition'?'报价条件':k==='trade'?'贸易术语':'方案名称');
  // Each source point is an independent field, so models cannot merge list items.
  if(q.sharedTerms===undefined)s.terms.split('\n').forEach((source,line)=>{if(source.trim())fields.push({id:`${prefix}/terms/line/${line}`,path:[...root,'terms'],source,context:'报价条款',mode:'translate',line,
   // Translate a redundant legacy clause identically to the renderer's fixed
   // clause, so numbering or model paraphrases cannot defeat PDF deduplication.
   ...(vi&&isRedundantTradeLine(s.trade,source)?{fixed:`Điều kiện thương mại: ${s.trade.trim()}. Giá của tất cả sản phẩm trên được báo theo điều kiện ${s.trade.trim()}.`}:{})});});
  columnsFor(s).forEach((c,ci)=>{if(!order || (c.type && !companyTemplate))add(`${prefix}/column/${c.key}`,[...root,'productColumns',ci,'label'],c.label,'字段标签');});
  extras(s.extras,[...root,'extras'],prefix);
  s.fees.forEach((f,fi)=>add(`${prefix}/fee/${f.id}`,[...root,'fees',fi,'name'],f.name,'附加费用名称'));
  s.products.forEach((p,pi)=>{
   const pp=[...root,'products',pi];const id=`${prefix}/product/${p.id}`;
   // A library product's name and spec are remembered with its parameters, so every order words it the same.
   const libraryId=order?p.libraryId??p.picked?.libraryId:undefined;
   add(`${id}/name`,[...pp,'name'],p.name,'产品名称','translate',libraryId);
   p.spec.split('\n').forEach((source,line)=>{if(source.trim())fields.push({id:`${id}/spec/line/${line}`,path:[...pp,'spec'],source,context:'产品规格',mode:'translate',line,...(libraryId?{libraryId}:{})});});
   if(order)p.params?.forEach((param,i)=>{
    const prefix=`product/${p.id}/param/${param.id}`;
    add(`${prefix}/name`,[...pp,'params',i,'name'],param.name,'参数名称','translate',libraryId);
    add(`${prefix}/value`,[...pp,'params',i,'value'],param.value,`参数值：${param.name}`,'translate',libraryId);
   });
   // Other languages need the plural after any quantity but one ("1,200 Pieces").
   add(`${id}/unit`,[...pp,'unit'],p.unit,vi?'计量单位':Number(p.quantity)===1?'计量单位（数量是 1，用单数）':'计量单位（数量不是 1，用复数）');
   if(p.packing)add(`${id}/packing`,[...pp,'packing','packing'],p.packing.packing,'包装方式');
   extras(p.extras,[...pp,'extras'],id);
  });
 });return fields;
}
export function sameField(a:TranslationField,b:TranslationField){return a.source===b.source&&a.context===b.context&&a.mode===b.mode&&a.fixed===b.fixed&&a.line===b.line&&a.libraryId===b.libraryId&&a.customerId===b.customerId&&a.contractOnly===b.contractOnly;}
// The saved translation is shared across the order. Only a contract needs the added terms.
export function entriesForDocument<T extends TranslationField>(entries:T[],language:TranslationLanguage,view?:DocType){
 return language!=='vi'&&(!phase5.enabled||(view!==undefined&&view!=='contract'))?entries.filter(e=>!e.contractOnly):entries;
}
export function entriesMatch(q:Quote,entries:TranslationEntry[],language:TranslationLanguage='vi',view?:DocType){
 const fields=entriesForDocument(translationFields(q,language),language,view);
 const selected=entriesForDocument(entries,language,view);const byId=new Map(selected.map(e=>[e.id,e]));
 return fields.length===selected.length&&byId.size===selected.length&&fields.every(f=>{
  const e=byId.get(f.id);return e&&sameField(f,e)&&!!e.text.trim()&&(!f.id.startsWith('company/')||!f.fixed||e.text===f.fixed);
 });
}
export const contractTranslationCode='CONTRACT_TRANSLATION_MISSING';
export const contractTranslationMessage='合同还有内容没有翻译，请补翻后再生成。';
export function needsContractTranslation(q:Quote,entries:TranslationEntry[],language:TranslationLanguage){
 return phase5.enabled&&language!=='vi'&&q.docType==='order'
  &&entriesMatch(q,entries,language,'quotation')&&!entriesMatch(q,entries,language,'contract');
}
export function applyTranslations(q:Quote,entries:TranslationEntry[],language:TranslationLanguage='vi',view?:DocType):Quote {
 if(view==='contract'&&needsContractTranslation(q,entries,language))throw new Error(contractTranslationMessage);
 const result=structuredClone(q);result.schemes.forEach(s=>{s.productColumns=structuredClone(columnsFor(s));});
 const current=entriesForDocument(translationFields(q,language),language,view);
 const selected=entriesForDocument(entries,language,view);const map=new Map(selected.map(e=>[e.id,e]));
 if(map.size!==selected.length || map.size!==current.length)throw new Error('译文字段不完整，请重新生成');
 for(const field of current){const entry=map.get(field.id);if(!entry||!sameField(field,entry)||!entry.text.trim())throw new Error('译文与当前报价不一致，请重新生成');let target:any=result;for(const part of field.path.slice(0,-1))target=target[part];const key=field.path.at(-1)!;const text=field.id.startsWith('company/')&&field.fixed?field.fixed:entry.text;if(field.line!==undefined){const lines=target[key].split('\n');lines[field.line]=text.replace(/\s*\n\s*/g,' ');target[key]=lines.join('\n');}else target[key]=text;}
 return result;
}

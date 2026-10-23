import { columnsFor, type Quote, type Extra } from './domain.ts';
import {fixedCompanyText} from './company-vietnamese.ts';
import {structuredVietnamese} from './translation-numbers.ts';
import {isRedundantTradeLine} from './quote-regions.ts';
export const translationStrategy = 'gemini-vi-v3';
export type TranslationField = { id: string; path: (string | number)[]; source: string; context: string; mode: 'translate' | 'preserve'; fixed?: string; line?: number };
export type TranslationEntry = TranslationField & { text: string; origin: 'fixed' | 'preserved' | 'gemini' | 'deepseek' | 'manual' };
export type Localization = { id: string; quoteId: string; revision: number; version: number; status: 'queued' | 'running' | 'succeeded' | 'failed'; entries: TranslationEntry[]; error?: string; usage?: { input: number; output: number; requests: number; elapsedMs: number; reused: number }; model: string };
const fixed: Record<string,string> = {
 '香氛瓶':'Chai đựng hương thơm',
 '纸箱':'Thùng carton','木箱':'Thùng gỗ','托盘':'Pallet',
 '序号':'STT','产品名称':'Tên sản phẩm','产品图片':'Hình ảnh','产品型号':'Mã sản phẩm','型号':'Mã sản phẩm','规格与配件':'Quy cách và phụ kiện','数量':'Số lượng','单价':'Đơn giá','金额':'Thành tiền','单位':'Đơn vị',
 '瓶':'chai','个':'cái','只':'cái','套':'bộ','箱':'thùng','件':'cái','杯':'cốc','包装':'Đóng gói','材质':'Chất liệu','颜色':'Màu sắc','容量':'Dung tích','交期':'Thời gian xuất hàng','付款方式':'Phương thức thanh toán','备注':'Ghi chú','模具费':'Phí khuôn','打样费':'Phí làm mẫu','运费':'Phí vận chuyển',
};
// IDs follow entities rather than array positions. Paths are rebuilt from each revision.
export function translationFields(q: Quote): TranslationField[] {
 const fields:TranslationField[]=[];
 const add=(id:string,path:(string|number)[],source:string,context:string,mode:TranslationField['mode']='translate')=>{
  if(!source.trim())return;
  fields.push({id,path,source,context,mode,...(mode==='translate' && (fixed[source.trim()] || structuredVietnamese(source)) ? {fixed:fixed[source.trim()] || structuredVietnamese(source)} : {})});
 };
 const extras=(fs:Extra[],path:(string|number)[],prefix:string)=>fs.forEach((f,i)=>{
  if(f.showInPdf===false || !f.value.trim())return;
  add(`${prefix}/${f.id}/label`,[...path,i,'label'],f.label,'字段标签');
  if(f.type==='text')add(`${prefix}/${f.id}/value`,[...path,i,'value'],f.value,`字段：${f.label}`);
  if(f.type==='select'){const oi=f.options?.findIndex(o=>o.code===f.value)??-1;if(oi>=0)add(`${prefix}/${f.id}/option/${f.value}`,[...path,i,'options',oi,'label'],f.options![oi].label,`选项：${f.label}`);}
 });
 // Legal names/contact identities are preserved, editable without being sent to Gemini.
 for(const k of ['name','partner','contact','address','partnerAddress'] as const){
  const source=q.company[k];if(!source.trim())continue;
  const value=fixedCompanyText(k,source);
  fields.push({id:`company/${k}`,path:['company',k],source,context:k.includes('Address')||k==='address'?'地址':'正式名称或联系人',mode:value?'preserve':k==='address'||k==='partnerAddress'?'translate':'preserve',...(value?{fixed:value}:{})});
 }
 for(const k of ['customer','customerContact'] as const)add(k,[k],q[k],'客户名称或联系人','preserve');
 if(q.doc){
  const doc=q.doc;
  // label and copiedFrom are private order metadata, never translation fields.
  add('doc/buyerAddress',['doc','buyerAddress'],doc.buyerAddress,'买方地址');
  for(const [k,context] of [['incoterm','贸易术语及指定地点'],['payment','付款方式'],['leadTime','交货期'],['transport','运输方式'],['loadingPlace','起运地'],['destination','目的地'],['origin','原产地']] as const)add(`doc/${k}`,['doc',k],doc[k]??'',context);
  // Identifiers and shipping marks must match the goods and other papers exactly.
  for(const [k,context] of [['reference','合同号或单据号'],['vehicle','车牌号或船名航次'],['marks','唛头']] as const)add(`doc/${k}`,['doc',k],doc[k]??'',context,'preserve');
  // Contract blanks: defaults confirmed in settings keep their Vietnamese; new wording is translated.
  for(const [k,context] of [['place','合同签订地点'],['latePolicy','合同条款：逾期付款、逾期交货的处理方式'],['law','合同条款：适用法律'],['forum','合同条款：争议提交的仲裁机构或法院']] as const){
   const source=doc[k]??'';if(!source.trim())continue;const known=doc.knownVi?.find(t=>t.zh===source.trim());
   fields.push({id:`doc/${k}`,path:['doc',k],source,context,mode:'translate',...(known?{fixed:known.vi}:{})});
  }
  (doc.supplement??'').split('\n').forEach((source,line)=>{if(source.trim())fields.push({id:`doc/supplement/line/${line}`,path:['doc','supplement'],source,context:'合同补充条款',mode:'translate',line});});
  if(doc.bank){
   add('doc/bank/bank',['doc','bank','bank'],doc.bank.bank,'开户银行名称','preserve');
   add('doc/bank/bankAddress',['doc','bank','bankAddress'],doc.bank.bankAddress,'银行地址','preserve');
   add('doc/bank/beneficiary',['doc','bank','beneficiary'],doc.bank.beneficiary,'收款人户名','preserve');
  }
 }
 extras(q.extras,['extras'],'quote');
 q.sharedTerms?.forEach((term,i)=>add(`term/${term.id}`,['sharedTerms',i,'text'],term.text,'整单共用报价条款，保留段内换行'));
 // Each order document keeps its own remarks.
 for(const [kind,entry] of Object.entries(q.doc?.docs??{}))entry.terms.forEach((term,i)=>add(`doc/docs/${kind}/term/${term.id}`,['doc','docs',kind,'terms',i,'text'],term.text,'单证备注条款，保留段内换行'));
 const order=q.docType==='order';
 if(q.docType!=='contract')q.schemes.forEach((s,si)=>{
  const root=['schemes',si];const prefix=`scheme/${s.id}`;
  if(s.totalLabel)add(`${prefix}/totalLabel`,[...root,'totalLabel'],s.totalLabel,'合计名称');
  if(!order)for(const k of (q.sharedTerms===undefined?['name','condition','trade']:['name','condition']) as ('name'|'condition'|'trade')[])add(`${prefix}/${k}`,[...root,k],s[k],k==='condition'?'报价条件':k==='trade'?'贸易术语':'方案名称');
  // Each source point is an independent field, so models cannot merge list items.
  if(q.sharedTerms===undefined)s.terms.split('\n').forEach((source,line)=>{if(source.trim())fields.push({id:`${prefix}/terms/line/${line}`,path:[...root,'terms'],source,context:'报价条款',mode:'translate',line,
   // Translate a redundant legacy clause identically to the renderer's fixed
   // clause, so numbering or model paraphrases cannot defeat PDF deduplication.
   ...(isRedundantTradeLine(s.trade,source)?{fixed:`Điều kiện thương mại: ${s.trade.trim()}. Giá của tất cả sản phẩm trên được báo theo điều kiện ${s.trade.trim()}.`}:{})});});
  columnsFor(s).forEach((c,ci)=>{if(!order || c.type)add(`${prefix}/column/${c.key}`,[...root,'productColumns',ci,'label'],c.label,'字段标签');});
  extras(s.extras,[...root,'extras'],prefix);
  s.fees.forEach((f,fi)=>add(`${prefix}/fee/${f.id}`,[...root,'fees',fi,'name'],f.name,'附加费用名称'));
  s.products.forEach((p,pi)=>{
   const pp=[...root,'products',pi];const id=`${prefix}/product/${p.id}`;
   add(`${id}/name`,[...pp,'name'],p.name,'产品名称');
   p.spec.split('\n').forEach((source,line)=>{if(source.trim())fields.push({id:`${id}/spec/line/${line}`,path:[...pp,'spec'],source,context:'产品规格',mode:'translate',line});});
   add(`${id}/unit`,[...pp,'unit'],p.unit,'计量单位');
   if(p.packing)add(`${id}/packing`,[...pp,'packing','packing'],p.packing.packing,'包装方式');
   extras(p.extras,[...pp,'extras'],id);
  });
 });return fields;
}
export function sameField(a:TranslationField,b:TranslationField){return a.source===b.source&&a.context===b.context&&a.mode===b.mode&&a.fixed===b.fixed&&a.line===b.line;}
export function entriesMatch(q:Quote,entries:TranslationEntry[]){const fields=translationFields(q);return fields.length===entries.length&&fields.every(f=>entries.some(e=>e.id===f.id&&sameField(f,e)&&!!e.text.trim()&&(!f.id.startsWith('company/')||!f.fixed||e.text===f.fixed)));}
export function applyTranslations(q:Quote,entries:TranslationEntry[]):Quote {
 const result=structuredClone(q);result.schemes.forEach(s=>{s.productColumns=structuredClone(columnsFor(s));});
 const current=translationFields(q);const map=new Map(entries.map(e=>[e.id,e]));
 if(map.size!==entries.length || map.size!==current.length)throw new Error('译文字段不完整，请重新生成');
 for(const field of current){const entry=map.get(field.id);if(!entry||!sameField(field,entry)||!entry.text.trim())throw new Error('译文与当前报价不一致，请重新生成');let target:any=result;for(const part of field.path.slice(0,-1))target=target[part];const key=field.path.at(-1)!;const text=field.id.startsWith('company/')&&field.fixed?field.fixed:entry.text;if(field.line!==undefined){const lines=target[key].split('\n');lines[field.line]=text.replace(/\s*\n\s*/g,' ');target[key]=lines.join('\n');}else target[key]=text;}
 return result;
}

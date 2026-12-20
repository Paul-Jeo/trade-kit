import {numericIdentity} from '../src/translation-numbers.ts';
import { randomUUID } from 'node:crypto';
import { store, workspaceId, quoteHash, hash } from './store.ts';
import { ApiError } from './api-error.ts';
import { uuidPattern } from './api-plugin.ts';
import { validateQuote } from './quote-validation.ts';
import { translationFields, sameField, entriesForDocument, entriesMatch, applyTranslations, needsContractTranslation, contractTranslationMessage, strategyOf, languageOfStrategy, englishIdentityProblem, type TranslationEntry, type TranslationField, type TranslationLanguage, type Localization } from '../src/localization.ts';
import { lookup, upsert, type GlossaryData, type GlossaryEntry } from '../src/glossary.ts';
import { translateBatch } from './document-translation.ts';
import { translationConfigStatus } from './translation-config.ts';
import type { DocType, Quote } from '../src/domain.ts';
import { languageNames } from '../src/companies.ts';
import type { PoolClient } from 'pg';
// Each language is one row per order revision, told apart by its strategy.
const rowLanguage=(r:any):TranslationLanguage=>languageOfStrategy(r.strategy)??'vi';
const publicRow=(r:any):Localization=>({id:r.id,quoteId:r.quote_id,revision:Number(r.revision),version:r.version,status:r.status,entries:r.entries,error:r.error,usage:r.usage,model:r.model,language:rowLanguage(r)});
const publicColumns='id,quote_id,revision,version,status,entries,error,usage,model,strategy';
// Shared by translating and printing; English, Spanish, German and French need the English name and address.
export function checkTargetLanguage(q:Quote,language:TranslationLanguage){
 if(language!=='vi'&&q.docType!=='order')throw new ApiError(400,'旧报价单只有中文和越南文');
 const problem=englishIdentityProblem(q,language);if(problem)throw new ApiError(400,problem);
}
export async function readLocalization(id:string){
 await store.migrate();
 const key=typeof id==='string'&&uuidPattern.test(id)?id:null;
 const r=await store.pool.query('SELECT * FROM localizations WHERE workspace_id=$1 AND id=$2',[workspaceId,key]);
 if(!r.rowCount)throw new ApiError(404,'译文不存在');return r.rows[0];
}
export async function localization(id:string){return publicRow(await readLocalization(id));}
export async function pollLocalization(id:string){
 await store.migrate();
 const r=await store.pool.query(`SELECT ${publicColumns} FROM localizations WHERE workspace_id=$1 AND id=$2`,[workspaceId,id]);
 if(!r.rowCount)throw new ApiError(404,'译文不存在');
 return publicRow(r.rows[0]);
}
export async function currentLocalization(q:Quote,language:TranslationLanguage='vi'){
 await store.migrate();const r=await store.pool.query(`SELECT ${publicColumns} FROM localizations WHERE workspace_id=$1 AND quote_id=$2 AND revision=$3 AND strategy=$4`,[workspaceId,q.id,q.revision,strategyOf(language)]);return r.rowCount && (r.rows[0].status!=='succeeded'||entriesMatch(q,r.rows[0].entries,language,'quotation'))?publicRow(r.rows[0]):null;
}
const needsTranslation=(f:TranslationField)=>f.mode==='translate'&&/[\u3400-\u9fff]/.test(f.source);
const glossaryReference=(entry:GlossaryEntry)=>({glossaryId:entry.id,glossaryRevision:entry.revision});
function glossaryMatch(data:GlossaryData,f:TranslationField,language:TranslationLanguage){
 const match=lookup(data,f.source,language,f.libraryId,f.customerId);
 return match?.scope==='product'&&!match.text.trim()?lookup(data,f.source,language):match;
}
function rememberTranslation(data:GlossaryData,e:TranslationEntry,language:TranslationLanguage,origin:GlossaryEntry['origin']){
 const scope=e.customerId?{scope:'customer' as const,customerId:e.customerId}:{scope:'product' as const,productId:e.libraryId};
 return upsert(data,{source:e.source,language,text:e.text,origin,...scope});
}
async function priorEntries(q:Quote,language:TranslationLanguage,db:Pick<PoolClient,'query'>=store.pool){
 const fields=translationFields(q,language);
 const missing=new Map(fields.map(field=>[field.id,field]));
 const known=new Map<string,TranslationEntry>();
 const batchSize=16;
 for(let offset=0;missing.size;offset+=batchSize){
  const {rows}=await db.query<{entries:TranslationEntry[]}>(
   `SELECT entries FROM localizations WHERE workspace_id=$1 AND quote_id=$2 AND strategy=$3 AND revision<=$4
    AND status IN ('succeeded','queued','running','failed') ORDER BY revision DESC,updated_at DESC LIMIT $5 OFFSET $6`,
   [workspaceId,q.id,strategyOf(language),q.revision,batchSize,offset]);
  for(const row of rows)for(const entry of row.entries){
   const field=missing.get(entry.id);
   if(field&&entry.text.trim()&&sameField(entry,field)){
    known.set(entry.id,entry);
    missing.delete(entry.id);
   }
  }
  if(rows.length<batchSize)break;
 }
 return {fields,known};
}
function prepareTranslations(q:Quote,language:TranslationLanguage,prior:Awaited<ReturnType<typeof priorEntries>>,glossary:GlossaryData){
 const entries:TranslationEntry[]=[],remaining:TranslationField[]=[];
 let reused=0;
 for(const f of prior.fields){
  const old=prior.known.get(f.id);
  const customerMatch=f.customerId&&glossaryMatch(glossary,f,language);
  if(customerMatch&&customerMatch.scope==='customer'){
   entries.push({...f,text:customerMatch.text,origin:'glossary',...glossaryReference(customerMatch)});reused++;continue;
  }
  if(f.fixed&&(f.id.startsWith('company/')||(q.docType==='order'&&old?.origin!=='manual'))){
   entries.push({...f,text:f.fixed,origin:'fixed'});continue;
  }
  const match=q.docType==='order'&&old?.origin!=='manual'&&f.mode==='translate'?glossaryMatch(glossary,f,language):undefined;
  if(match?.text.trim()){entries.push({...f,text:match.text,origin:'glossary',...glossaryReference(match)});reused++;}
  else if(old){entries.push({...old,...f});reused++;}
  else if(f.fixed)entries.push({...f,text:f.fixed,origin:'fixed'});
  else if(!needsTranslation(f))entries.push({...f,text:f.source,origin:'preserved'});
  else remaining.push(f);
 }
 return {entries,remaining,reused};
}
const maxBatchChars=16000;
function checkTranslationSize(fields:TranslationField[]){
 if(fields.reduce((n,f)=>n+f.source.length,0)>60000)throw new ApiError(413,'本单待翻译内容超过60000字，请拆分订单');
 if(fields.some(f=>f.source.length>maxBatchChars))throw new ApiError(413,'有一段待翻译内容超过16000字，请拆分内容');
}
export async function enqueueLocalization(id:string,revision:number,language:TranslationLanguage='vi'){
 const {quote}=await store.quote(id);const q=validateQuote(quote);
 if(q.revision!==revision)throw new ApiError(409,'报价已更新，请刷新后生成译文');
 checkTargetLanguage(q,language);
 const strategy=strategyOf(language);
 const {model}=await translationConfigStatus();
 const row=await store.transaction(async c=>{
  await c.query('INSERT INTO localizations(id,workspace_id,quote_id,revision,strategy,quote,status,model) VALUES($1,$2,$3,$4,$5,$6,\'queued\',$7) ON CONFLICT DO NOTHING',[randomUUID(),workspaceId,q.id,q.revision,strategy,q,model]);
  // A failed task is retried only through an explicit user action. Completed entries survive failures.
  await c.query("UPDATE localizations SET status='queued',error=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE workspace_id=$1 AND quote_id=$2 AND revision=$3 AND strategy=$4 AND status='failed'",[workspaceId,q.id,q.revision,strategy]);
  let saved=(await c.query('SELECT * FROM localizations WHERE workspace_id=$1 AND quote_id=$2 AND revision=$3 AND strategy=$4 FOR UPDATE',[workspaceId,q.id,q.revision,strategy])).rows[0];
  if(saved.status==='succeeded'&&!entriesMatch(q,saved.entries,language))saved=(await c.query("UPDATE localizations SET status='queued',version=version+1,error=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 RETURNING *",[saved.id])).rows[0];
  if(saved.status==='queued'){
   const known=await priorEntries(q,language,c);
   const glossary=q.docType==='order'?await store.glossary(c):{};
   checkTranslationSize(prepareTranslations(q,language,known,glossary).remaining);
  }
  return saved;
 });return publicRow(row);
}
export async function editLocalization(id:string,version:number,edits:unknown){
 if(!Array.isArray(edits)||edits.length>600||edits.some(e=>!e||typeof e.id!=='string'||typeof e.text!=='string'||!e.text.trim()||e.text.length>60000)||new Set(edits.map(e=>e.id)).size!==edits.length)throw new ApiError(400,'译文修改格式无效');
 return store.transaction(async c=>{
  const r=await c.query('SELECT * FROM localizations WHERE workspace_id=$1 AND id=$2 FOR UPDATE',[workspaceId,id]);const row=r.rows[0];
  if(!row)throw new ApiError(404,'译文不存在');
  if(row.version!==version||!['succeeded','failed'].includes(row.status))throw new ApiError(409,'译文已更新或尚未完成，请重新载入');
  const {quote}=await store.quote(row.quote_id,c);if(quote.revision!==Number(row.revision))throw new ApiError(409,'中文报价已修改，请返回最新修订');
  const language=rowLanguage(row);
  const entries:TranslationEntry[]=translationFields(row.quote,language).map(f=>row.entries.find((e:TranslationEntry)=>e.id===f.id&&sameField(e,f))??{...f,text:f.fixed||(f.mode==='preserve'||!/[\u3400-\u9fff]/.test(f.source)?f.source:''),origin:f.fixed?'fixed':'preserved'});
  const byId=new Map(entries.map(e=>[e.id,e]));
  const remember:TranslationEntry[]=[];
  for(const edit of edits){const e=byId.get(edit.id);if(!e)throw new ApiError(400,'译文字段不存在');
   if(e.id.startsWith('company/')&&e.fixed)throw new ApiError(400,'公司名称和地址使用已确认的固定译文');
   // Manual edits may choose official foreign names; numeric identity still must remain unchanged.
   if(numericIdentity(e.source)!==numericIdentity(edit.text))throw new ApiError(400,'修改译文时不能改变数字，请在中文报价中修改');
   e.text=edit.text.trim().normalize('NFC');e.origin='manual';
   delete e.glossaryId;delete e.glossaryRevision;
   if(e.libraryId||e.customerId){
    if(e.text.length>30000)throw new ApiError(400,e.customerId?'地址译文不能超过30000字':'参数译文不能超过30000字');
    remember.push(e);
   }
  }
  const complete=entriesMatch(row.quote,entries,language);if(complete)applyTranslations(row.quote,entries,language);
  if(remember.length)await store.updateGlossary(c,data=>remember.reduce((current,e)=>
   rememberTranslation(current,e,language,'manual'),data));
  const saved=await c.query('UPDATE localizations SET entries=$3,version=version+1,status=$4,error=$5,updated_at=now() WHERE workspace_id=$1 AND id=$2 RETURNING *',[workspaceId,id,JSON.stringify(entries),complete?'succeeded':'failed',complete?null:'请补全空白译文后保存']);return publicRow(saved.rows[0]);
 });
}
export class MissingContractTranslation extends ApiError {
 constructor(){super(409,contractTranslationMessage);}
}
export async function localizationForPdf(id:string,version:number,q:Quote,language:TranslationLanguage='vi',view?:DocType){
 const row=await readLocalization(id);
 const stale=()=>new ApiError(409,'译文与报价版本不一致，请刷新预览并生成译文');
 if(row.status!=='succeeded'||row.version!==version||row.quote_id!==q.id||Number(row.revision)!==q.revision||rowLanguage(row)!==language||quoteHash(row.quote)!==quoteHash(q))throw stale();
 if(!entriesMatch(q,row.entries,language,view)){
  if(view==='contract'&&needsContractTranslation(q,row.entries,language))throw new MissingContractTranslation();
  throw stale();
 }
 const result=publicRow(row);
 result.entries=entriesForDocument(result.entries,language,view);
 if(result.entries.some(e=>e.customerId||(e.origin!=='manual'&&e.glossaryId))){
  const glossary=await store.glossary();
  const byId=new Map(glossary.glossary?.map(entry=>[entry.id,entry]));
  result.entries=result.entries.map(e=>{
   const customerMatch=e.customerId&&glossaryMatch(glossary,e,language);
   if(customerMatch&&customerMatch.scope==='customer')
    return {...e,text:customerMatch.text,origin:'glossary',...glossaryReference(customerMatch)};
   const latest=e.origin!=='manual'&&e.glossaryId?byId.get(e.glossaryId):undefined;
   return latest&&latest.scope!=='customer'&&latest.revision!==e.glossaryRevision&&latest.text.trim()
    &&latest.source===e.source&&latest.language===language&&numericIdentity(latest.text)===numericIdentity(e.source)
    ?{...e,text:latest.text,...glossaryReference(latest)}:e;
  });
 }
 applyTranslations(q,result.entries,language,view);return result;
}
export async function claimLocalization(){
 await store.migrate();return store.transaction(async c=>{
  // A lost worker never silently repeats a potentially billed request.
  await c.query("UPDATE localizations SET status='failed',error='翻译进程中断，请点击重试；已完成的译文保留',lease_token=NULL,lease_until=NULL WHERE workspace_id=$1 AND status='running' AND lease_until<now()",[workspaceId]);
  const r=await c.query("SELECT * FROM localizations WHERE workspace_id=$1 AND status='queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1",[workspaceId]);if(!r.rowCount)return null;
  const token=randomUUID();await c.query("UPDATE localizations SET status='running',lease_token=$2,lease_until=now()+interval '660 seconds' WHERE id=$1",[r.rows[0].id,token]);return {...r.rows[0],token};
 });
}
export async function releaseLocalization(job:{id:string;token:string}){
 await store.pool.query("UPDATE localizations SET status='queued',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE workspace_id=$1 AND id=$2 AND lease_token=$3 AND status='running'",[workspaceId,job.id,job.token]);
}
export async function runLocalization(job:any,signal:AbortSignal){
 const language=rowLanguage(job);
 const known=await priorEntries(job.quote,language);
 const glossary=job.quote.docType==='order'?await store.glossary():{};
 const {entries,remaining,reused}=prepareTranslations(job.quote,language,known,glossary);
 const usage={input:0,output:0,requests:0,elapsedMs:0,reused:0,...job.usage};
 usage.reused+=reused;
 let usedModel = job.model;
 const persist=async(status:string,c?:PoolClient)=>{
  const r=await (c??store.pool).query("UPDATE localizations SET entries=$3,usage=$4,status=$5,model=COALESCE($7,model),lease_until=now()+interval '660 seconds',updated_at=now() WHERE workspace_id=$1 AND id=$2 AND lease_token=$6 AND status='running' AND lease_until>now()",[workspaceId,job.id,JSON.stringify(entries),usage,status,job.token,usedModel]);if(!r.rowCount)throw new ApiError(409,'翻译任务已失效');
 };
 // Group duplicates before batching so each source and context is sent at most once.
 const groups=new Map<string,TranslationField[]>();
 for(const f of remaining){
  const key=hash([f.source,f.context,f.mode]);
  const group=groups.get(key);
  if(group)group.push(f);else groups.set(key,[f]);
 }
 const pending=[...groups.values()];
 // Lines the service got wrong are left empty for a manual fix or a retry; the rest is kept.
 let failed=0,tooLong=0;
 // Save reused/fixed entries before an external request can fail or reach its limit.
 await persist('running');
 checkTranslationSize(remaining);
 for(let offset=0;offset<pending.length;){
  const batch:TranslationField[][]=[];let chars=0;
  // The provider's 40-line limit also keeps every request below the 600-field limit.
  while(offset<pending.length&&batch.length<40&&chars+pending[offset][0].source.length<=maxBatchChars){
   const group=pending[offset++];chars+=group[0].source.length;batch.push(group);
  }
  let result;try{result=await translateBatch(batch.map(group=>group[0]),signal,language);}catch(error){const consumed=(error as any)?.usage;if(consumed){for(const key of ['input','output','requests','elapsedMs'] as const)usage[key]+=consumed[key]||0;await persist('running');}throw error;}for(const key of ['input','output','requests','elapsedMs'] as const)usage[key]+=result.usage[key];
  usedModel = result.model;
  const remember:TranslationEntry[]=[];
  batch.forEach((group,i)=>{
   const text=result.translations[i];
   for(const f of group){
    if(text===null){failed++;continue;}
    if((f.libraryId||f.customerId)&&text.length>30000){tooLong++;continue;}
    const entry={...f,text,origin:result.provider};entries.push(entry);
    if(f.libraryId||f.customerId)remember.push(entry);
   }
  });
  if(!remember.length)await persist('running');
  else await store.transaction(async c=>{
   // Lock the localization before the workspace, as manual edits do.
   await c.query('SELECT id FROM localizations WHERE workspace_id=$1 AND id=$2 FOR UPDATE',[workspaceId,job.id]);
   await store.updateGlossary(c,data=>{
    let current=data;
    for(const e of remember){
     const existing=glossaryMatch(current,e,language);
     if(existing?.text.trim())Object.assign(e,{text:existing.text,origin:'glossary',...glossaryReference(existing)});
     else{
      current=rememberTranslation(current,e,language,result.provider);
      Object.assign(e,glossaryReference(lookup(current,e.source,language,e.libraryId,e.customerId)!));
     }
    }
    return current;
   });
   await persist('running',c);
  });
 }
 if(failed||tooLong){
  const name=language==='vi'?'越南文':languageNames[language];
  const reason=tooLong?`有 ${failed+tooLong} 条译文过长或数字和原文对不上`:`有 ${failed} 条译文里的数字和原文对不上`;
  throw new ApiError(502,`${reason}，这几条空着，其他译文已保存。请点“修改${name}”补上，或点“重试”只重新翻译这几条。`);
 }
 applyTranslations(job.quote,entries,language);await persist('succeeded');
}
export async function failLocalization(job:any,error:unknown){await store.pool.query("UPDATE localizations SET status='failed',error=$4,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE workspace_id=$1 AND id=$2 AND lease_token=$3 AND status='running'",[workspaceId,job.id,job.token,error instanceof ApiError?error.message:'翻译服务中断，请重试；中文报价已保留']);}

import {numericIdentity} from '../src/translation-numbers.ts';
import { randomUUID } from 'node:crypto';
import { store, workspaceId, quoteHash, hash } from './store.ts';
import { ApiError } from './validation.ts';
import { validateQuote } from './quote-validation.ts';
import { translationFields, sameField, entriesMatch, applyTranslations, strategyOf, languageOfStrategy, englishIdentityProblem, type TranslationEntry, type TranslationLanguage, type Localization } from '../src/localization.ts';
import { model, translateBatch } from './gemini.ts';
import type { Quote } from '../src/domain.ts';
import { languageNames } from '../src/companies.ts';
// Each language is one row per order revision, told apart by its strategy.
const rowLanguage=(r:any):TranslationLanguage=>languageOfStrategy(r.strategy)??'vi';
const publicRow=(r:any):Localization=>({id:r.id,quoteId:r.quote_id,revision:Number(r.revision),version:r.version,status:r.status,entries:r.entries,error:r.error,usage:r.usage,model:r.model,language:rowLanguage(r)});
// Shared by translating and printing; English, Spanish, German and French need the English name and address.
export function checkTargetLanguage(q:Quote,language:TranslationLanguage){
 if(language!=='vi'&&q.docType!=='order')throw new ApiError(400,'旧报价单只有中文和越南文');
 const problem=englishIdentityProblem(q,language);if(problem)throw new ApiError(400,problem);
}
export async function readLocalization(id:string){
 await store.migrate();const r=await store.pool.query('SELECT * FROM localizations WHERE workspace_id=$1 AND id=$2',[workspaceId,id]);
 if(!r.rowCount)throw new ApiError(404,'译文不存在');return r.rows[0];
}
export async function localization(id:string){return publicRow(await readLocalization(id));}
export async function currentLocalization(q:Quote,language:TranslationLanguage='vi'){
 await store.migrate();const r=await store.pool.query('SELECT * FROM localizations WHERE workspace_id=$1 AND quote_id=$2 AND revision=$3 AND strategy=$4',[workspaceId,q.id,q.revision,strategyOf(language)]);return r.rowCount && (r.rows[0].status!=='succeeded'||entriesMatch(q,r.rows[0].entries,language))?publicRow(r.rows[0]):null;
}
export async function enqueueLocalization(id:string,revision:number,language:TranslationLanguage='vi'){
 const {quote}=await store.quote(id);const q=validateQuote(quote);
 if(q.revision!==revision)throw new ApiError(409,'报价已更新，请刷新后生成译文');
 checkTargetLanguage(q,language);
 const strategy=strategyOf(language);
 const fields=translationFields(q,language);
 if(fields.length>600 || fields.reduce((n,f)=>n+f.source.length,0)>60000)throw new ApiError(413,'本单待翻译内容过多，请拆分报价');
 const row=await store.transaction(async c=>{
  await c.query('INSERT INTO localizations(id,workspace_id,quote_id,revision,strategy,quote,status,model) VALUES($1,$2,$3,$4,$5,$6,\'queued\',$7) ON CONFLICT DO NOTHING',[randomUUID(),workspaceId,q.id,q.revision,strategy,q,model]);
  // A failed task is retried only through an explicit user action. Completed entries survive failures.
  await c.query("UPDATE localizations SET status='queued',error=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE workspace_id=$1 AND quote_id=$2 AND revision=$3 AND strategy=$4 AND status='failed'",[workspaceId,q.id,q.revision,strategy]);
  let saved=(await c.query('SELECT * FROM localizations WHERE workspace_id=$1 AND quote_id=$2 AND revision=$3 AND strategy=$4 FOR UPDATE',[workspaceId,q.id,q.revision,strategy])).rows[0];
  if(saved.status==='succeeded'&&!entriesMatch(q,saved.entries,language))saved=(await c.query("UPDATE localizations SET status='queued',version=version+1,error=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 RETURNING *",[saved.id])).rows[0];
  return saved;
 });return publicRow(row);
}
export async function editLocalization(id:string,version:number,edits:unknown){
 if(!Array.isArray(edits)||edits.length>600||edits.some(e=>!e||typeof e.id!=='string'||typeof e.text!=='string'||!e.text.trim()||e.text.length>60000)||new Set(edits.map(e=>e.id)).size!==edits.length)throw new ApiError(400,'译文修改格式无效');
 return store.transaction(async c=>{
  const r=await c.query('SELECT * FROM localizations WHERE workspace_id=$1 AND id=$2 FOR UPDATE',[workspaceId,id]);const row=r.rows[0];
  if(!row)throw new ApiError(404,'译文不存在');
  if(row.version!==version||!['succeeded','failed'].includes(row.status))throw new ApiError(409,'译文已更新或尚未完成，请重新载入');
  const {quote}=await store.quote(row.quote_id);if(quote.revision!==Number(row.revision))throw new ApiError(409,'中文报价已修改，请返回最新修订');
  const language=rowLanguage(row);
  const entries:TranslationEntry[]=translationFields(row.quote,language).map(f=>row.entries.find((e:TranslationEntry)=>e.id===f.id&&sameField(e,f))??{...f,text:f.fixed||(f.mode==='preserve'||!/[\u3400-\u9fff]/.test(f.source)?f.source:''),origin:f.fixed?'fixed':'preserved'});
  for(const edit of edits){const e=entries.find(x=>x.id===edit.id);if(!e)throw new ApiError(400,'译文字段不存在');
   if(e.id.startsWith('company/')&&e.fixed)throw new ApiError(400,'公司名称和地址使用已确认的固定译文');
   // Manual edits may choose official foreign names; numeric identity still must remain unchanged.
   if(numericIdentity(e.source)!==numericIdentity(edit.text))throw new ApiError(400,'修改译文时不能改变数字，请在中文报价中修改');
   e.text=edit.text.trim().normalize('NFC');e.origin='manual';
  }
  const complete=entriesMatch(row.quote,entries,language);if(complete)applyTranslations(row.quote,entries,language);
  const saved=await c.query('UPDATE localizations SET entries=$3,version=version+1,status=$4,error=$5,updated_at=now() WHERE workspace_id=$1 AND id=$2 RETURNING *',[workspaceId,id,JSON.stringify(entries),complete?'succeeded':'failed',complete?null:'请补全空白译文后保存']);return publicRow(saved.rows[0]);
 });
}
export async function localizationForPdf(id:string,version:number,q:Quote,language:TranslationLanguage='vi'){
 const row=await readLocalization(id);
 if(row.status!=='succeeded'||row.version!==version||row.quote_id!==q.id||Number(row.revision)!==q.revision||rowLanguage(row)!==language||quoteHash(row.quote)!==quoteHash(q)||!entriesMatch(q,row.entries,language))throw new ApiError(409,'译文与报价版本不一致，请刷新预览并生成译文');
 applyTranslations(q,row.entries,language);return publicRow(row);
}
export async function claimLocalization(){
 await store.migrate();return store.transaction(async c=>{
  // A lost worker never silently repeats a potentially billed request.
  await c.query("UPDATE localizations SET status='failed',error='翻译进程中断，请点击重试；已完成的译文保留',lease_token=NULL,lease_until=NULL WHERE workspace_id=$1 AND status='running' AND lease_until<now()",[workspaceId]);
  const r=await c.query("SELECT * FROM localizations WHERE workspace_id=$1 AND status='queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1",[workspaceId]);if(!r.rowCount)return null;
  const token=randomUUID();await c.query("UPDATE localizations SET status='running',lease_token=$2,lease_until=now()+interval '660 seconds' WHERE id=$1",[r.rows[0].id,token]);return {...r.rows[0],token};
 });
}
export async function runLocalization(job:any,signal:AbortSignal){
 const language=rowLanguage(job);
 const fields=translationFields(job.quote,language);const entries:TranslationEntry[]=[];
 // Reuse only this language's earlier translations, including manual edits.
 const prior=await store.pool.query("SELECT entries FROM localizations WHERE workspace_id=$1 AND quote_id=$2 AND strategy=$3 AND revision<=$4 AND status IN ('succeeded','running','failed') ORDER BY revision DESC,updated_at DESC",[workspaceId,job.quote_id,strategyOf(language),job.revision]);
 const known:TranslationEntry[]=prior.rows.flatMap(r=>r.entries);
 const usage={input:0,output:0,requests:0,elapsedMs:0,reused:0,...job.usage};
 const cacheKey=(f:typeof fields[number])=>hash([f.source,f.context,f.mode]);
 for(const f of fields){
  const old=known.find(e=>e.id===f.id&&sameField(e,f)&&e.text.trim());
  if(f.fixed&&f.id.startsWith('company/'))entries.push({...f,text:f.fixed,origin:'fixed'});
  else if(old){entries.push({...f,text:old.text,origin:old.origin});usage.reused++;}
  else if(f.fixed)entries.push({...f,text:f.fixed,origin:'fixed'});
  else if(f.mode==='preserve'||!/[\u3400-\u9fff]/.test(f.source))entries.push({...f,text:f.source,origin:'preserved'});
 }
 const persist=async(status:string)=>{
  const r=await store.pool.query("UPDATE localizations SET entries=$3,usage=$4,status=$5,lease_until=now()+interval '660 seconds',updated_at=now() WHERE workspace_id=$1 AND id=$2 AND lease_token=$6 AND status='running' AND lease_until>now()",[workspaceId,job.id,JSON.stringify(entries),usage,status,job.token]);if(!r.rowCount)throw new ApiError(409,'翻译任务已失效');
 };
 const remaining=fields.filter(f=>!entries.some(e=>e.id===f.id));
 // Lines the service got wrong are left empty for a manual fix or a retry; the rest is kept.
 const failed:typeof fields=[];
 // Save reused/fixed entries before an external request can fail or reach its limit.
 await persist('running');
 while(remaining.length){
  const batch:typeof fields=[];let chars=0;
  while(remaining.length&&batch.length<40&&chars+remaining[0].source.length<=16000){const f=remaining.shift()!;chars+=f.source.length;if(!batch.some(b=>cacheKey(b)===cacheKey(f)))batch.push(f);}
  if(!batch.length)throw new ApiError(413,'单个文字字段超过16000字，请拆分内容');
  let result;try{result=await translateBatch(batch,signal,language);}catch(error){const consumed=(error as any)?.usage;if(consumed){for(const key of ['input','output','requests','elapsedMs'] as const)usage[key]+=consumed[key]||0;await persist('running');}throw error;}for(const key of ['input','output','requests','elapsedMs'] as const)usage[key]+=result.usage[key];
  batch.forEach((f,i)=>{const text=result.translations[i];for(const match of fields.filter(x=>cacheKey(x)===cacheKey(f)&&!entries.some(e=>e.id===x.id)))if(text===null)failed.push(match);else entries.push({...match,text,origin:result.provider});});
  for(let i=remaining.length-1;i>=0;i--)if(entries.some(e=>e.id===remaining[i].id))remaining.splice(i,1);
  await persist('running');
 }
 if(failed.length){
  const name=language==='vi'?'越南文':languageNames[language];
  throw new ApiError(502,`有 ${failed.length} 条译文里的数字和原文对不上，这几条空着，其他译文已保存。请点“修改${name}”补上，或点“重试”只重新翻译这几条。`);
 }
 applyTranslations(job.quote,entries,language);await persist('succeeded');
}
export async function failLocalization(job:any,error:unknown){await store.pool.query("UPDATE localizations SET status='failed',error=$4,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE workspace_id=$1 AND id=$2 AND lease_token=$3 AND status='running'",[workspaceId,job.id,job.token,error instanceof ApiError?error.message:'翻译服务中断，请重试；中文报价已保留']);}

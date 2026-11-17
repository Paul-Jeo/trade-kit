import type {Plugin,Connect} from 'vite';
import {requestUser,checkWrite} from './auth.ts';
import {ApiError} from './validation.ts';
import {store} from './store.ts';
import {deepseekStatus,saveDeepseekConfig} from './deepseek.ts';
import {apiKey} from './gemini.ts';
import {currentLocalization,enqueueLocalization,localization,editLocalization} from './localization-service.ts';
import {translationBudget} from './translation-budget.ts';
import {isTranslationLanguage,type TranslationLanguage} from '../src/localization.ts';
// Requests without a language are Vietnamese, as before other languages existed.
const targetLanguage=(value:unknown):TranslationLanguage=>{if(value===undefined||value===null||value==='')return 'vi';if(!isTranslationLanguage(value))throw new ApiError(400,'目标语言无效');return value;};
export function localizationMiddleware():Connect.NextHandleFunction{return async(req,res,next)=>{
 const url=new URL(req.url||'/', 'http://localhost');const path=url.pathname;
 const config=path==='/api/translation-config';
 const backup=path==='/api/deepseek-config';
 const status=path==='/api/translation-status';
 const usage=path==='/api/translation-usage';
 const quote=path.match(/^\/api\/quotes\/([^/]+)\/localization$/);
 const item=path.match(/^\/api\/localizations\/([a-f0-9-]{36})$/);
 if(!backup&&!config&&!status&&!usage&&!quote&&!item)return next();
 const reply=(status:number,data:unknown)=>{res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');res.end(JSON.stringify(data));};
 const user=requestUser(req);if(!user)return reply(401,{error:'请先登录'});
 try{
  if(config)throw new ApiError(404,'接口不存在');
  if(backup&&user.role!=='admin')throw new ApiError(403,'只有管理员可以修改翻译设置。');
  if(req.method==='GET'){
   if(backup)return reply(200,await deepseekStatus());
   if(usage)return reply(200,await translationBudget.read());
   if(status)return reply(200,{available:!!await apiKey(),budget:await translationBudget.read()});
   if(quote){const language=targetLanguage(url.searchParams.get('language'));const {quote:q}=await store.quote(decodeURIComponent(quote[1]));return reply(200,{localization:await currentLocalization(q,language)});}
   return reply(200,await localization(item![1]));
  }
  if((backup&&req.method!=='PUT')||usage||status||(quote&&req.method!=='POST')||(item&&req.method!=='PATCH'))throw new ApiError(405,'不支持的请求');
  checkWrite(req);let size=0;const chunks:Buffer[]=[];
  for await(const chunk of req){size+=Buffer.byteLength(chunk);if(size>1024*1024)throw new ApiError(413,'译文请求超过1MiB');chunks.push(Buffer.from(chunk));}
  const body=JSON.parse(Buffer.concat(chunks).toString());
  if(backup)return reply(200,await saveDeepseekConfig(body));
  if(quote){if(!Number.isSafeInteger(body.revision))throw new ApiError(400,'报价修订无效');return reply(200,await enqueueLocalization(decodeURIComponent(quote[1]),body.revision,targetLanguage(body.language)));}
  return reply(200,await editLocalization(item![1],body.version,body.edits));
 }catch(e){reply(e instanceof ApiError?e.status:e instanceof SyntaxError?400:503,{error:e instanceof ApiError?e.message:e instanceof SyntaxError?'JSON 格式错误':'翻译服务暂不可用，请重试'});}
};}
export function localizationApi():Plugin{return {name:'localization-api',configureServer(s){s.middlewares.use(localizationMiddleware());},configurePreviewServer(s){s.middlewares.use(localizationMiddleware());}};}

import type {Plugin,Connect} from 'vite';
import {requestUser,checkWrite} from './auth.ts';
import {ApiError} from './validation.ts';
import {store} from './store.ts';
import {apiKey,configureKey,model} from './gemini.ts';
import {currentLocalization,enqueueLocalization,localization,editLocalization} from './localization-service.ts';
import {translationBudget} from './translation-budget.ts';
export function localizationMiddleware():Connect.NextHandleFunction{return async(req,res,next)=>{
 const path=new URL(req.url||'/', 'http://localhost').pathname;
 const config=path==='/api/translation-config';
 const usage=path==='/api/translation-usage';
 const quote=path.match(/^\/api\/quotes\/([^/]+)\/localization$/);
 const item=path.match(/^\/api\/localizations\/([a-f0-9-]{36})$/);
 if(!config&&!usage&&!quote&&!item)return next();
 const reply=(status:number,data:unknown)=>{res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');res.end(JSON.stringify(data));};
 const user=requestUser(req);if(!user)return reply(401,{error:'请先登录'});
 try{
  if(config&&user.role!=='admin')throw new ApiError(403,'仅管理员可以配置翻译服务');
  if(req.method==='GET'){
   if(usage)return reply(200,await translationBudget.read());
   if(config)return reply(200,{configured:!!await apiKey(),model,managedByEnvironment:!!process.env.GEMINI_API_KEY,budget:await translationBudget.read()});
   if(quote){const {quote:q}=await store.quote(decodeURIComponent(quote[1]));return reply(200,{localization:await currentLocalization(q)});}
   return reply(200,await localization(item![1]));
  }
  if(usage||(config&&req.method!=='PUT')||(quote&&req.method!=='POST')||(item&&req.method!=='PATCH'))throw new ApiError(405,'不支持的请求');
  checkWrite(req);let size=0;const chunks:Buffer[]=[];
  for await(const chunk of req){size+=Buffer.byteLength(chunk);if(size>1024*1024)throw new ApiError(413,'译文请求超过1MiB');chunks.push(Buffer.from(chunk));}
  const body=JSON.parse(Buffer.concat(chunks).toString());
  if(config){if(!body||typeof body!=='object'||Object.keys(body).some(k=>k!=='apiKey'))throw new ApiError(400,'仅可修改 API 密钥；次数上限由服务端环境变量管理');const budget=await translationBudget.read();await configureKey(body.apiKey);return reply(200,{configured:true,model,managedByEnvironment:!!process.env.GEMINI_API_KEY,budget});}
  if(quote){if(!Number.isSafeInteger(body.revision))throw new ApiError(400,'报价修订无效');return reply(200,await enqueueLocalization(decodeURIComponent(quote[1]),body.revision));}
  return reply(200,await editLocalization(item![1],body.version,body.edits));
 }catch(e){reply(e instanceof ApiError?e.status:e instanceof SyntaxError?400:503,{error:e instanceof ApiError?e.message:e instanceof SyntaxError?'JSON 格式错误':'翻译服务暂不可用，请重试'});}
};}
export function localizationApi():Plugin{return {name:'localization-api',configureServer(s){s.middlewares.use(localizationMiddleware());},configurePreviewServer(s){s.middlewares.use(localizationMiddleware());}};}

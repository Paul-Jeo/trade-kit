import {readFile,mkdir,writeFile,rename,rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {resolve,dirname} from 'node:path';
import {randomUUID} from 'node:crypto';
import type {TranslationField,TranslationLanguage} from '../src/localization.ts';
import {ApiError} from './api-error.ts';
import {protectedText,translationPromptFor,validateTranslations,translationRetry} from './gemini.ts';
import {translationBudget} from './translation-budget.ts';
export const deepseekConfigPath=()=>resolve(process.env.QUOTE_DEEPSEEK_CONFIG||resolve(dirname(process.env.QUOTE_GEMINI_CONFIG||'server/private/gemini-config.json'),'deepseek-config.json'));
export async function deepseekConfig(){
 try{const data=JSON.parse(await readFile(deepseekConfigPath(),'utf8'));return {apiKey:String(data.apiKey||'').trim(),model:String(data.model||'deepseek-flash').trim()};}
 catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return {apiKey:'',model:'deepseek-flash'};throw new ApiError(503,'备用翻译设置暂时无法读取，请联系管理员。');}
}
export async function deepseekStatus(){const config=await deepseekConfig();return {configured:!!config.apiKey,model:config.model};}

async function writePrivateConfig(temp: string, contents: string) {
  if (process.platform !== 'win32') return writeFile(temp, contents, {mode: 0o600, flag: 'wx'});
  // Windows ignores owner-only mode bits. Set the ACL on creation, before streaming any key material.
  const shell = resolve(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const job = promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = [Security.AccessControl.FileSecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user, 'Read,Write,Delete', 'Allow'))
    $file = [IO.FileStream]::new($env:CONFIG_TEMP, 'CreateNew', 'Write', 'None', 4096, 'None', $acl)
    try { [Console]::OpenStandardInput().CopyTo($file) } finally { $file.Dispose() }
  `], {windowsHide: true, timeout: 15_000, env: {SystemRoot: process.env.SystemRoot, CONFIG_TEMP: temp}});
  await Promise.all([job, pipeline([contents], job.child.stdin!)]);
}

export async function saveDeepseekConfig(body:unknown){
 const data=body as {apiKey?:unknown;model?:unknown};
 if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).some(k=>!['apiKey','model'].includes(k))||
  (data.apiKey!==undefined&&(typeof data.apiKey!=='string'||data.apiKey.length>4096||/[\r\n]/.test(data.apiKey)))||
  (data.model!==undefined&&(typeof data.model!=='string'||! /^[a-zA-Z0-9._-]{1,100}$/.test(data.model))))throw new ApiError(400,'请检查密钥和模型名称后再保存。');
 const previous=await deepseekConfig();
 const config={apiKey:typeof data.apiKey==='string'?data.apiKey.trim():previous.apiKey,model:typeof data.model==='string'?data.model:previous.model};
 const path=deepseekConfigPath(),temp=`${path}.${randomUUID()}.tmp`;
 await mkdir(dirname(path),{recursive:true,mode:0o700});
 try{await writePrivateConfig(temp,JSON.stringify(config)+'\n');await rename(temp,path);}finally{await rm(temp,{force:true});}
 return {configured:!!config.apiKey,model:config.model};
}
export async function translateDeepSeekBatch(fields:TranslationField[],config:{apiKey:string;model:string},signal?:AbortSignal,language:TranslationLanguage='vi'){
 const protectedFields=fields.map(f=>({...f,...protectedText(f.source)}));
 const started=Date.now(),usage={input:0,output:0,requests:0,elapsedMs:0};
 const delays=[2000,4000,8000];
 const options={method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${config.apiKey}`},body:JSON.stringify({
  model:config.model,temperature:0,max_tokens:12000,response_format:{type:'json_object'},
  messages:[{role:'system',content:translationPromptFor(language)+' 输出 JSON 对象，格式为 {"translations":[{"id":"0","text":"译文"}]}。'},
   {role:'user',content:JSON.stringify(protectedFields.map((f,i)=>({id:String(i),context:f.context,text:f.text})))}],
 })};
 try{
  for(let attempt=0;;attempt++){
   if(signal?.aborted)throw new ApiError(409,'翻译已取消，已译好的部分保留了。');
   await translationBudget.reserve();usage.requests++;
   let response:Response;let body:any;
   try{
    response=await fetch('https://api.deepseek.com/chat/completions',{...options,signal:AbortSignal.any([AbortSignal.timeout(45000),...(signal?[signal]:[])])});
    if(response.ok){try{body=await response.json();}catch(error){if(error instanceof SyntaxError)throw new ApiError(502,'备用翻译结果未能读取，请重试。');throw error;}}
   }catch(error){
    if(signal?.aborted)throw new ApiError(409,'翻译已取消，已译好的部分保留了。');
    if(error instanceof ApiError)throw error;
    if(attempt>=delays.length)throw new ApiError(503,'备用翻译暂时无法使用。');
    await translationRetry.wait(delays[attempt],signal);continue;
   }
   if(!response.ok){
    const status=response.status;await response.body?.cancel();
    if(!(status===408||status===429||status>=500)||attempt>=delays.length)throw new ApiError(503,'备用翻译暂时无法使用。');
    await translationRetry.wait(delays[attempt],signal);continue;
   }
   usage.input=body?.usage?.prompt_tokens??0;usage.output=body?.usage?.completion_tokens??0;
   if(body?.choices?.[0]?.finish_reason!=='stop')throw new ApiError(502,'备用翻译未返回完整译文，请重试。');
   let items:any;try{items=JSON.parse(body.choices[0].message.content).translations;}catch{throw new ApiError(502,'备用翻译结果未能读取，请重试。');}
   const {translations,failed}=validateTranslations(items,protectedFields,language);usage.elapsedMs=Date.now()-started;
   return {translations,failed,usage};
  }
 }catch(error){usage.elapsedMs=Date.now()-started;if(error instanceof Error)Object.assign(error,{usage});throw error;}
}

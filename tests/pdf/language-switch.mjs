// Real browser and built React UI; every API response is synthetic and intercepted.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {fixture} from '../persistence/fixtures.mjs';
const {chromium}=await import(process.env.PERSISTENCE_PLAYWRIGHT||'/Users/yuri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs');
const root=resolve('dist'),evidence=resolve('.local/pdf-language-switch');await mkdir(evidence,{recursive:true});
const server=createServer(async(req,res)=>{
 try{
  const path=new URL(req.url,'http://localhost').pathname;
  const file=path.startsWith('/assets/')?resolve(root,'.'+path):resolve(root,'index.html');
  if(!file.startsWith(root+'/'))throw new Error('outside root');
  res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.html':'text/html'})[extname(file)]||'application/octet-stream');
  res.end(await readFile(file));
 }catch{res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({headless:true});
const page=await browser.newPage({viewport:{width:1400,height:1000}});page.setDefaultTimeout(5000);
let state={revision:1,data:fixture({complete:true})};
const counts={zh:0,vi:0};let rejectRegeneration=false;
const failures=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
const report=(language,revision)=>({id:`${language}-${revision}`,language,revision,filename:`synthetic-${language}.pdf`,url:`/synthetic-${language}-${revision}.pdf`,downloadUrl:`/synthetic-${language}-${revision}.pdf`,pages:[{url:`/synthetic-${language}-${revision}.svg`,width:500,height:700}],pageCount:1,warnings:[],sha256:'synthetic',rendererVersion:'synthetic'});
try{
 await page.route('**/synthetic-*.svg',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="500" height="700"><rect width="500" height="700" fill="white"/><text x="30" y="50">Synthetic PDF preview</text></svg>'}));
 await page.route('**/api/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname;
  if(path==='/api/session')return route.fulfill({json:{configured:true,user:{id:'test',name:'Synthetic Admin',role:'admin'}}});
  if(path==='/api/state')return route.fulfill({json:state});
  if(path==='/api/quotes/acceptance-quote'&&req.method()==='PATCH'){
   const body=req.postDataJSON();state={revision:state.revision+1,data:{...state.data,quotes:[body.quote]}};
   return route.fulfill({json:{quote:body.quote,workspaceRevision:state.revision}});
  }
  if(path.endsWith('/exports'))return route.fulfill({json:{exports:[]}});
  if(path.endsWith('/localization'))return route.fulfill({json:{localization:{id:'synthetic-localization',version:1,status:'succeeded',entries:[]}}});
  if(path==='/api/translation-usage')return route.fulfill({json:{daily:{used:1,limit:null},monthly:{used:1,limit:null},blocked:false,retryAt:null}});
  if(path==='/api/pdf'){
   const body=req.postDataJSON(),lang=body.language==='vi'?'vi':'zh';counts[lang]++;
   if(rejectRegeneration)return route.fulfill({status:503,json:{error:'Synthetic temporary PDF service outage'}});
   return route.fulfill({json:report(lang,(body.quote||body).revision)});
  }
  failures.push(`${req.method()} ${path}`);return route.fulfill({status:500,json:{error:'Unexpected synthetic request'}});
 });
 await page.goto(origin+'/quotes/acceptance-quote/preview');
 await page.getByRole('img',{name:'中文报价 PDF 第 1 页',exact:true}).waitFor();
 await page.getByRole('button',{name:'越南语版',exact:true}).click();
 await page.getByRole('button',{name:'生成越南语 PDF 预览',exact:true}).click();
 await page.getByRole('img',{name:'越南语报价 PDF 第 1 页',exact:true}).waitFor();
 assert.deepEqual(counts,{zh:1,vi:1});rejectRegeneration=true;
 for(let i=0;i<3;i++){
  await page.getByRole('button',{name:'中文版',exact:true}).click();
  await page.getByRole('img',{name:'中文报价 PDF 第 1 页',exact:true}).waitFor();
  assert.equal(await page.getByRole('img',{name:'越南语报价 PDF 第 1 页',exact:true}).count(),0);
  assert.match(await page.getByRole('link',{name:'下载中文 PDF',exact:true}).getAttribute('href'),/synthetic-zh-1/);
  await page.getByRole('button',{name:'越南语版',exact:true}).click();
  await page.getByRole('img',{name:'越南语报价 PDF 第 1 页',exact:true}).waitFor();
  assert.equal(await page.getByRole('img',{name:'中文报价 PDF 第 1 页',exact:true}).count(),0);
  assert.match(await page.getByRole('link',{name:'下载越南语 PDF',exact:true}).getAttribute('href'),/synthetic-vi-1/);
 }
 assert.deepEqual(counts,{zh:1,vi:1});
 // A changed quote must start a fresh preview; retained panels cannot show stale files.
 rejectRegeneration=false;
 await page.getByRole('button',{name:'继续修改',exact:true}).click();
 await page.getByLabel('客户公司',{exact:true}).fill('Updated Synthetic Customer');
 // The editor now updates the real PDF automatically after saving.
 await page.getByRole('link',{name:'下载中文 PDF',exact:true}).waitFor();
 await page.getByRole('img',{name:'中文报价 PDF 第 1 页',exact:true}).waitFor();
 assert.equal(counts.zh,2);assert.equal(counts.vi,1);
 assert.ok(state.data.quotes[0].revision>1);
 assert.match(await page.getByRole('link',{name:'下载中文 PDF',exact:true}).getAttribute('href'),new RegExp(`synthetic-zh-${state.data.quotes[0].revision}`));
 assert.deepEqual(failures,[]);assert.deepEqual(errors,[]);
 await page.screenshot({path:resolve(evidence,'restored-chinese.png'),fullPage:true});
 const result={passed:true,counts,api:'synthetic only',checks:['Chinese and Vietnamese retained across three round trips','No repeated generation even with temporary service outage','Visible image and download link match selected language','Edited quote gets a fresh Chinese preview']};
 await writeFile(resolve(evidence,'report.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}catch(error){await page.screenshot({path:resolve(evidence,'failure.png'),fullPage:true});console.error(error);process.exitCode=1;}
finally{await browser.close();await new Promise(r=>server.close(r));}

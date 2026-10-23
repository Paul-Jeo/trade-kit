// Real browser and built React UI; every API response is synthetic and intercepted.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {fixture} from '../persistence/fixtures.mjs';
const {chromium}=await import(process.env.PERSISTENCE_PLAYWRIGHT||'/Users/yuri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs');
const root=resolve('dist'),evidence=resolve('.local/order-preview-check');await mkdir(evidence,{recursive:true});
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
const q=state.data.quotes[0];q.docType='order';
q.doc={seller:'dongming',sellerRegistration:'',buyerAddress:'Buyer address',buyerRegistration:'',incoterm:'FOB',payment:'T/T',leadTime:'25 days',place:'天津',latePolicy:'协商',law:'中国法律',forum:'天津法院',prepayment:'30',inspectionDays:'7',docs:Object.fromEntries(['quotation','proforma','contract','commercial','packing'].map(t=>[t,{number:t,date:q.date,terms:[]}]))};
let calls=0,active=0,max=0;const errors=[];
page.on('pageerror',e=>errors.push(e.message));
const names=['报价单','形式发票','销售合同','商业发票','装箱单'];
try{
 await page.route('**/synthetic-*.svg',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="500" height="700"><rect width="500" height="700" fill="white"/></svg>'}));
 await page.route('**/api/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname;
  if(path==='/api/session')return route.fulfill({json:{configured:true,user:{id:'test',name:'Admin',role:'admin'}}});
  if(path==='/api/state')return route.fulfill({json:state});
  if(path==='/api/quotes/acceptance-quote'&&req.method()==='PATCH'){const body=req.postDataJSON();state={revision:state.revision+1,data:{...state.data,quotes:[body.quote]}};return route.fulfill({json:{quote:body.quote,workspaceRevision:state.revision}});}
  if(path.endsWith('/exports'))return route.fulfill({json:{exports:[]}});
  if(path.endsWith('/localization'))return route.fulfill({json:{localization:{id:'loc',version:1,revision:state.data.quotes[0].revision,status:'succeeded',entries:[]}}});
  if(path==='/api/translation-usage')return route.fulfill({json:{daily:{used:1,limit:null},monthly:{used:1,limit:null},blocked:false,retryAt:null}});
  if(path==='/api/pdf'){
   calls++;active++;max=Math.max(max,active);const body=req.postDataJSON(),id=`${body.view}-${body.language||'zh'}-${body.quote.revision}`;
   await new Promise(r=>setTimeout(r,50));
   active--;return route.fulfill({json:{id,revision:body.quote.revision,filename:id+'.pdf',url:'/'+id+'.pdf',downloadUrl:'/'+id+'.pdf',pages:[{url:`/synthetic-${id}.svg`,width:500,height:700}],pageCount:1,warnings:[]}});
  }
  return route.fulfill({status:500,json:{error:'Unexpected '+path}});
 });
 await page.goto(origin+'/orders/acceptance-quote/preview');
 await page.getByRole('link',{name:'下载中文 PDF',exact:true}).waitFor();
 await page.waitForFunction(()=>document.querySelectorAll('.preview-preparing').length===0);
 assert.equal(calls,9);assert.ok(max<=3);
 for(const name of names){await page.getByRole('tab',{name,exact:true}).click();await page.locator('.live-paper-scroll img').waitFor();if(name!=='销售合同'){await page.getByRole('button',{name:'越南语',exact:true}).click();await page.getByRole('link',{name:'下载越南语 PDF',exact:true}).waitFor();await page.getByRole('button',{name:'中文',exact:true}).click();}}
 assert.equal(calls,9);
 await page.getByRole('button',{name:'放大预览'}).click();assert.equal(await page.evaluate(()=>localStorage.getItem('trade-kit-preview-zoom')),'110');
 await page.reload();await page.getByRole('link',{name:'下载中文 PDF',exact:true}).waitFor();assert.equal(await page.evaluate(()=>localStorage.getItem('trade-kit-preview-zoom')),'110');
 // Missing contract law must agree between sidebar and tab, and focus its input.
 state.data.quotes[0].doc.law='';state.data.quotes[0].revision++;
 await page.reload();await page.getByRole('tab',{name:'销售合同 · 差 1 项',exact:true}).click();
 const sidebar=page.locator('.app-sidebar a').filter({hasText:'销售合同'});assert.equal(await sidebar.locator('.nav-count').textContent(),'1');
 await page.locator('.preview-validation li').filter({hasText:'适用法律'}).getByRole('button',{name:'去填写'}).click();
 await page.waitForFunction(()=>document.activeElement?.closest('label')?.textContent?.includes('适用法律'));
 assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,calls,max,checks:['nine previews','cached switches','zoom persisted','missing count and focus']}));
}catch(error){console.error(error);process.exitCode=1;}
finally{await browser.close();await new Promise(r=>server.close(r));}

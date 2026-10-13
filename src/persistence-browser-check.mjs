import {launchFrontendTest} from './testing/server-launcher.mjs';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
const require=createRequire('/Users/yuri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/package.json');
const {chromium}=require('playwright');
const server=await launchFrontendTest({mode:'mock',workspace:'frontend-mock-isolated'});const origin=server.origin;const browser=await chromium.launch({headless:true});server.bindBrowser(browser);try{
const ctx=await browser.newContext({viewport:{width:1440,height:1050}});
await server.guardContext(ctx);const page=await ctx.newPage();await page.route('**/api/session',route=>route.fulfill({json:{configured:true,user:{id:'test',name:'隔离测试管理员',role:'admin'}}}));const errors=[];page.on('pageerror',e=>errors.push(String(e)));let state={revision:0,data:null};let puts=0;let conflict=false;let fail=false;const pdfCalls=[];
await page.route('**/api/quotes/*',async route=>{const body=route.request().postDataJSON();puts++;if(conflict)return route.fulfill({status:409,json:{error:'有更新'}});if(fail)return route.fulfill({status:503,json:{error:'离线测试'}});const old=state.data.quotes.find(q=>q.id===body.quote.id);assert.equal(body.baseRevision,old.revision);state={revision:state.revision+1,data:{...state.data,quotes:state.data.quotes.map(q=>q.id===body.quote.id?body.quote:q)}};return route.fulfill({json:{workspaceRevision:state.revision,quote:body.quote}});});
await page.route('**/api/state',async route=>{
 if(route.request().method()==='GET')return route.fulfill({json:state});
 puts++;if(conflict)return route.fulfill({status:409,json:{error:'有更新',revision:state.revision+1}});
 if(fail)return route.fulfill({status:503,json:{error:'离线测试'}});
 const body=route.request().postDataJSON();assert.equal(body.baseRevision,state.revision);state={revision:state.revision+1,data:body.data};return route.fulfill({json:state});
});
const files=[{id:'old-file',filename:'报价单_TEST_中文版.pdf',url:'/old.pdf',downloadUrl:'/old.pdf?download=1',pageCount:1,pages:[],warnings:[],revision:1,sha256:'test',rendererVersion:'test',createdAt:'2026-10-12T08:00:00Z'}];
await page.route('**/api/quotes/*/exports',route=>route.fulfill({json:{exports:files}}));
await page.route('**/api/pdf',route=>{pdfCalls.push(route.request().postDataJSON());return route.fulfill({json:{...files[0],id:'current',revision:state.data.quotes[0].revision}});});
await page.goto(origin+'/quotes');await page.getByRole('heading',{name:'开始使用报价工作台'}).waitFor();assert.equal(puts,0);
await mkdir('src/test-artifacts',{recursive:true});await page.screenshot({path:'src/test-artifacts/persistence-empty.png'});
await page.getByText('其他开始方式',{exact:true}).click();await page.getByRole('button',{name:'使用示例开始'}).click();await page.getByRole('button',{name:'打开示例'}).waitFor();await page.waitForTimeout(550);assert.equal(puts,1);
const legacy=structuredClone(state.data);legacy.quotes[0].customer='隔离迁移草稿';legacy.quotes[0].number='';legacy.quotes[0].schemes[0].products[0].quantity='';
await page.evaluate(data=>localStorage.setItem('trade-kit-flow-prototype-v1',JSON.stringify(data)),legacy);await page.reload();await page.getByRole('button',{name:'查看并导入'}).click();await page.getByRole('dialog',{name:'导入浏览器草稿'}).waitFor();await page.screenshot({path:'src/test-artifacts/persistence-import.png'});
await page.getByRole('button',{name:'导入并保存'}).click();await page.waitForTimeout(500);assert.equal(state.data.quotes.length,2);assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('trade-kit-flow-prototype-v1')).quotes[0].customer),'隔离迁移草稿');
await page.getByRole('button',{name:'查看并导入'}).click();await page.getByRole('button',{name:'导入并保存'}).click();await page.waitForTimeout(500);assert.equal(state.data.quotes.length,2);
await page.getByRole('button',{name:'打开示例'}).click();await page.getByLabel('客户公司').fill('隔离编辑');fail=true;await page.waitForTimeout(700);await page.getByText('保存失败，本页内容尚未保存').waitFor();await page.screenshot({path:'src/test-artifacts/persistence-failed.png'});
assert.ok(await page.evaluate(()=>localStorage.getItem('trade-kit-pending-v1')));await page.getByRole('button',{name:'查看完整预览'}).first().click();await page.waitForTimeout(500);assert.equal(pdfCalls.length,0);
fail=false;conflict=true;await page.getByRole('button',{name:'重试保存'}).click();await page.getByRole('heading',{name:'有更新，保存已暂停'}).waitFor();await page.screenshot({path:'src/test-artifacts/persistence-conflict.png'});
conflict=false;await page.getByRole('button',{name:'保留为独立副本并继续'}).click();await page.waitForTimeout(500);assert.equal(state.data.quotes.length,3);
await page.goto(origin+'/quotes/demo/history');await page.getByRole('button',{name:'查看此版本'}).click();await page.getByText('中文 PDF · 修订 1 · 1 页').waitFor();await page.screenshot({path:'src/test-artifacts/pdf-history.png'});assert.equal(pdfCalls.length,0);await page.reload();await page.getByRole('button',{name:'查看此版本'}).waitFor();assert.equal(pdfCalls.length,0);
assert.deepEqual(errors,[]);console.log(JSON.stringify({ok:true,puts,quotes:state.data.quotes.length,pdfCalls:pdfCalls.length,screenshots:5}));}finally{await browser.close();await server.stop();}

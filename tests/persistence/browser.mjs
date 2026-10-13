import {verifyTarget} from './isolation.mjs';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {fixture} from './fixtures.mjs';
const {chromium}=await import(process.env.PERSISTENCE_PLAYWRIGHT || '/Users/yuri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs');
const origin=process.env.PERSISTENCE_TEST_ORIGIN;
if(process.env.PERSISTENCE_TEST_ISOLATED!=='yes')throw new Error('Use isolated launcher');
await verifyTarget(origin);
const browser=await chromium.launch({headless:true});const results=[];
const legacyKey='trade-kit-flow-prototype-v1';
async function scenario(name,initial,raw,action){
 const context=await browser.newContext();if(process.env.PERSISTENCE_TEST_COOKIE){const [name,value]=process.env.PERSISTENCE_TEST_COOKIE.split('=');await context.addCookies([{name,value,domain:'127.0.0.1',path:'/'}]);}const page=await context.newPage();page.setDefaultTimeout(5000);const errors=[];page.on('pageerror',e=>errors.push(e.message));let state=structuredClone(initial);const writes=[];
 await context.addInitScript(({key,raw})=>{if(!sessionStorage.getItem('acceptance-initialized')){if(raw!==null)localStorage.setItem(key,raw);sessionStorage.setItem('acceptance-initialized','yes');}},{key:legacyKey,raw});
 await context.route('**/api/state',async route=>{if(route.request().method()==='GET')return route.fulfill({json:state});const body=route.request().postDataJSON();writes.push(body);state={revision:state.revision+1,data:body.data};return route.fulfill({json:state});});
 await context.route('**/api/quotes/**',async route=>{const id=new URL(route.request().url()).pathname.split('/')[3];if(route.request().method()==='GET')return route.fulfill({json:{quote:state.data?.quotes.find(q=>q.id===id),workspaceRevision:state.revision}});const body=route.request().postDataJSON();writes.push(body);state={revision:state.revision+1,data:{...state.data,quotes:state.data.quotes.map(q=>q.id===id?body.quote:q)}};return route.fulfill({json:{quote:body.quote,workspaceRevision:state.revision}});});
 try{await page.goto(`${origin}/quotes`);await action({page,context,writes,getState:()=>state});assert.deepEqual(errors,[]);assert.equal(await page.evaluate(k=>localStorage.getItem(k),legacyKey),raw);results.push({name,status:'passed',writes:writes.length});}
 catch(e){results.push({name,status:'failed',error:e.message,pageErrors:errors,writes:writes.length});await page.screenshot({path:`${process.env.PERSISTENCE_TEST_EVIDENCE}/${name}.png`,fullPage:true});}
 finally{await context.close();}
}
const empty={revision:0,data:null};const local=fixture();const raw=JSON.stringify(local);
await scenario('empty-keeps-local',empty,raw,async({page,writes})=>{await page.getByRole('heading',{name:'开始使用报价工作台'}).waitFor();assert.equal(writes.length,0);await page.getByRole('button',{name:'导入本浏览器草稿',exact:true}).click();await page.getByRole('dialog').waitFor();assert.equal(writes.length,0);});
await scenario('incomplete-import-repeat',empty,raw,async({page,writes,getState})=>{await page.getByRole('button',{name:'导入本浏览器草稿',exact:true}).click();await page.getByRole('button',{name:'导入并保存',exact:true}).click();await page.getByText('草稿已导入并保存。重复导入相同内容不会新增报价。',{exact:false}).waitFor();assert.deepEqual(getState().data,local);await page.getByRole('button',{name:'查看并导入',exact:true}).click();await page.getByRole('button',{name:'导入并保存',exact:true}).click();await page.waitForTimeout(600);assert.equal(getState().data.quotes.length,1);await page.reload();await page.getByRole('heading',{name:'报价记录',exact:true}).waitFor();assert.ok(writes.length>=1);});
await scenario('invalid-json',empty,'{broken',async({page,writes})=>{await page.getByRole('button',{name:'导入本浏览器草稿',exact:true}).click();await page.waitForTimeout(200);assert.equal(await page.getByRole('dialog').count(),0);assert.equal(writes.length,0);assert.ok(await page.locator('.draft-import-bar').count());});
const nested=fixture();nested.quotes[0].schemes[0].products[0].extras=null;
await scenario('invalid-nested',empty,JSON.stringify(nested),async({page,writes})=>{await page.getByRole('button',{name:'导入本浏览器草稿',exact:true}).click();await page.waitForTimeout(200);assert.equal(await page.getByRole('dialog').count(),0,'Malformed nested product extras must not enter import confirmation');assert.equal(writes.length,0);});
const remote=fixture();remote.quotes[0].customer='服务端内容';
await scenario('different-local-import', {revision:3,data:remote},raw,async({page,writes,getState})=>{await page.getByRole('heading',{name:'报价记录',exact:true}).waitFor();assert.equal(writes.length,0);assert.deepEqual(getState().data,remote);await page.getByRole('button',{name:'查看并导入',exact:true}).click();await page.getByRole('button',{name:'导入并保存',exact:true}).click();await page.waitForTimeout(600);assert.equal(getState().data.quotes.length,2);assert.deepEqual(getState().data.quotes.find(q=>q.id==='acceptance-quote'),remote.quotes[0]);await page.getByRole('button',{name:'查看并导入',exact:true}).click();await page.getByRole('button',{name:'导入并保存',exact:true}).click();await page.waitForTimeout(600);assert.equal(getState().data.quotes.length,2);});
for(const status of [503,409]) await scenario(`failed-save-${status}`,{revision:9,data:fixture({complete:true})},null,async({page,context})=>{
 const remote={revision:9,data:fixture({complete:true})};
 await context.route('**/api/state',route=>route.request().method()==='GET'?route.fulfill({json:remote}):route.fulfill({status,json:{error:'独立注入失败',revision:10}}));
 await context.route('**/api/quotes/**',route=>route.request().method()==='GET'?route.fulfill({json:{quote:remote.data.quotes[0],workspaceRevision:9}}):route.fulfill({status,json:{error:'独立注入失败',revision:10}}));
 await page.goto(`${origin}/quotes/acceptance-quote/edit`);await page.getByLabel('客户公司',{exact:true}).fill('失败后本页草稿');await page.waitForTimeout(700);
 if(status===409)await page.getByRole('heading',{name:'有更新，保存已暂停',exact:true}).waitFor();else await page.getByText('保存失败，本页内容尚未保存',{exact:true}).waitFor();
 const pending=await page.evaluate(()=>JSON.parse(localStorage.getItem('trade-kit-pending-v1')));assert.equal(pending.data.quotes[0].customer,'失败后本页草稿');
 page.on('dialog',d=>d.accept());await page.reload();await page.getByLabel('客户公司',{exact:true}).waitFor();assert.equal(await page.getByLabel('客户公司',{exact:true}).inputValue(),'失败后本页草稿');
});
await browser.close();await writeFile(`${process.env.PERSISTENCE_TEST_EVIDENCE}/browser-results.json`,JSON.stringify({api:'independent HTTP stubs, real React browser',results},null,2));console.log(JSON.stringify(results,null,2));process.exitCode=results.some(x=>x.status==='failed')?1:0;

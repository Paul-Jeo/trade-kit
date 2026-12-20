import test from 'node:test';
import assert from 'node:assert/strict';
import {Store,hash,quoteHash} from './store.ts';
import {seed} from '../src/seed.fixture.ts';
import {createOrder} from '../src/documents.ts';

test('order appearance can differ from published template without changing its version',async()=>{
 const data=seed(), q=createOrder(data.templates[0],data);
 q.template.accent='#6B2737';
 const client={query:async(sql:string)=>{
  if(sql.startsWith('SELECT data FROM template_versions'))return {rowCount:1,rows:[{data:data.templates[0]}]};
  if(sql.startsWith('SELECT content_hash'))return {rows:[{content_hash:quoteHash(q)}]};
  if(sql.startsWith('INSERT INTO quote_revisions'))return {rows:[]};
  throw new Error(sql);
 }};
 const store=Object.create(Store.prototype) as Store;
 await store.freeze(client as any,q,'admin');
 q.template.name='unexpected change';
 await assert.rejects(store.freeze(client as any,q,'admin'),/模板内容/);
});
test('members can save existing order appearance but cannot recolor it',async()=>{
 const data=seed(),q=createOrder(data.templates[0],data),old=structuredClone(q);
 const client={query:async(sql:string)=>{
  if(sql.startsWith('SELECT data FROM template_versions'))return {rowCount:1,rows:[{data:data.templates[0]}]};
  if(sql.startsWith('SELECT r.data'))return {rows:[{data:old}]};
  if(sql.startsWith('SELECT content_hash'))return {rows:[{content_hash:quoteHash(q)}]};
  if(sql.startsWith('INSERT INTO quote_revisions'))return {rows:[]};
  throw new Error(sql);
 }};
 const store=Object.create(Store.prototype) as Store;
 await store.freeze(client as any,q,'member');
 q.template.accent='#6B2737';await assert.rejects(store.freeze(client as any,q,'member'),/只有管理员/);
 q.template.accent=old.template.accent;q.template.layout='dongming';await store.freeze(client as any,q,'member'); // Stored layout no longer controls appearance.
 q.companyTemplate!.accent='#6B2737';await assert.rejects(store.freeze(client as any,q,'member'),/只有管理员/);
});
test('member new orders use workspace defaults and cannot choose another color',async()=>{
 const data=seed();data.documentSettings={seller:'dongming',profiles:{} as any,layout:'dongming',accent:'#6B2737'};
 const q=createOrder(data.templates[0],data);
 const client={query:async(sql:string)=>{
  if(sql.startsWith('SELECT data FROM template_versions'))return {rowCount:1,rows:[{data:data.templates[0]}]};
  if(sql.startsWith('SELECT r.data'))return {rows:[]};
  if(sql.startsWith('SELECT data FROM workspace_state'))return {rows:[{data}]};
  if(sql.startsWith('SELECT content_hash'))return {rows:[{content_hash:quoteHash(q)}]};
  if(sql.startsWith('INSERT INTO quote_revisions'))return {rows:[]};
  throw new Error(sql);
 }};
 const store=Object.create(Store.prototype) as Store;
 await store.freeze(client as any,q,'member');
 q.template.accent='#194D85';await assert.rejects(store.freeze(client as any,q,'member'),/默认模板和颜色/);
});


test('members cannot change the global layout even through a direct state save',async()=>{
 const current=seed();const next=structuredClone(current);
 next.documentSettings={seller:'dongming',profiles:{} as any,layout:'dongming'};
 const store=Object.create(Store.prototype) as Store;
 store.migrate=async()=>{};
 store.transaction=async fn=>fn({query:async(sql:string)=>{
  if(sql.startsWith('INSERT INTO workspace_state'))return {rows:[]};
  if(sql.startsWith('SELECT revision,data'))return {rows:[{revision:1,data:current}]};
  throw new Error('Unexpected write: '+sql);
 }} as any);
 await assert.rejects(store.save(1,next,'member'),{status:403});
});

test('saving one order of a newly added company passes the payload check without the workspace list',async()=>{
 const {upgradeCompanies,newCompany,saveCompany}=await import('../src/companies.ts');
 const data=saveCompany(upgradeCompanies(seed()),{...newCompany(),id:'company-new',name:'虚构机械有限公司'});
 const q=createOrder(data.templates[0],data,'company-new');
 const store=Object.create(Store.prototype) as Store;
 store.migrate=async()=>{};
 store.transaction=async()=>{throw new Error('reached the database step');};
 await assert.rejects(store.patchQuote(q.id,1,q,'admin'),/reached the database step/);
});

test('landscape and large text stay outside the published template check when saving an order', async () => {
 const {upgradeCompanyWorkspace} = await import('../src/companies.ts');
 const seedData = seed();
 seedData.templates = seedData.templates.slice(0,1);
 seedData.quotes = [];
 const data = upgradeCompanyWorkspace(seedData);
 const {status: _status, ...published} = data.templates[0];
 const template = data.companyTemplates![0];
 template.paper = 'landscape';
 template.layoutOptions = {fontSize:'large', margin:'wide'};
 const q = createOrder(data.templates[0], data);
 data.quotes.push(q);
 const db = Object.create(Store.prototype) as Store;
 db.migrate = async () => {};
 db.transaction = async fn => fn({query: async (sql: string) => {
  if(sql.startsWith('SELECT revision,data')) return {rows:[{revision:1,data}]};
  if(sql.startsWith('SELECT data FROM template_versions')) return {rowCount:1,rows:[{data:data.templates[0]}]};
  if(sql.startsWith('SELECT content_hash FROM template_versions')) return {rowCount:1,rows:[{content_hash:hash(published)}]};
  if(sql.startsWith('SELECT content_hash')) return {rows:[{content_hash:quoteHash(q)}]};
  return {rows:[]};
 }} as any);
 const saved = await db.save(1,data);
 assert.equal(saved.revision,2);
 assert.equal(saved.data.quotes[0].companyTemplate!.paper,'landscape');
 assert.equal(saved.data.quotes[0].template.paper,'portrait');
});

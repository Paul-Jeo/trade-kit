import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Persistence, draftOwnerKey, BACKUP_KEY, LEGACY_KEY, mergeDrafts, parseData} from './persistence.ts';
import {seed} from './seed.fixture.ts';
import {upsert} from './glossary.ts';
const memory = () => {const m=new Map<string,string>();return {getItem:(k:string)=>m.get(k)??null,setItem:(k:string,v:string)=>{m.set(k,v);},removeItem:(k:string)=>{m.delete(k);}};};
const response = (value: unknown, status=200) => new Response(JSON.stringify(value),{status});
test('401 preserves only the owner’s draft across equal-revision logins and ignores unowned backups', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const tab = memory(), durable = memory();
  const remote = {revision: 3, data: seed()};
  let member = 'A';
  const writes: string[] = [];
  const request: typeof fetch = async (url, options) => {
    if (url === '/api/session') return response({user: {id: member}});
    if (!options?.method) return response(remote);
    writes.push(member);
    return response({}, 401);
  };
  const login = (id: string) => new Persistence(tab, () => {}, request, durable, draftOwnerKey({user: {id}}));
  const a = login('A');
  await a.load();
  const draft = structuredClone(remote.data);
  draft.quotes[0].customer = 'private A';
  a.edit(draft);
  a.backupForUnload();
  assert.equal(await a.flush(), false);
  member = 'B';
  const b = login('B');
  await b.load();
  assert.equal(b.phase, 'saved');
  assert.deepEqual(b.state, remote);
  b.scheduleFlush();
  t.mock.timers.tick(350);
  await b.flush();
  assert.deepEqual(writes, ['A']);
  assert.equal(a.state.data, null);
  member = 'A';
  const restored = login('A');
  await restored.load();
  assert.equal(restored.phase, 'pending');
  assert.deepEqual(restored.state.data, draft);
  member = 'B';
  assert.equal(await restored.flush(), false);
  assert.deepEqual(writes, ['A']);
  const unowned = JSON.stringify({revision: 3, data: draft});
  tab.setItem(BACKUP_KEY, unowned);
  durable.setItem(BACKUP_KEY, unowned);
  const clean = login('B');
  await clean.load();
  assert.deepEqual(clean.state, remote);
  const legacy = new Persistence(tab, () => {}, request, durable);
  await legacy.load();
  assert.equal(legacy.scheduleFlush(), undefined);
  t.mock.timers.tick(350);
  assert.deepEqual(writes, ['A']);
  assert.equal(tab.getItem(BACKUP_KEY), unowned);
  assert.equal(durable.getItem(BACKUP_KEY), unowned);
});

test('only a verified owner can auto-save at 350ms, and sign-out cancels the timer', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const tab = memory(), data = seed(), user = {id: 'A'};
  let checks = 0, writes = 0;
  const request: typeof fetch = async (url, options) => {
    if (url === '/api/session') {
      checks++;
      return response({user});
    }
    if (!options?.method) return response({revision: 1, data});
    writes++;
    return response({revision: 2, data: edited});
  };
  const login = () => new Persistence(tab, () => {}, request, undefined, draftOwnerKey({user}));
  const edited = {...data, company: {...data.company, name: 'A'}};
  const old = login();
  await old.load();
  old.edit(edited);
  old.scheduleFlush();
  old.endSession();
  t.mock.timers.tick(350);
  assert.equal(checks, 0);
  const restored = login();
  await restored.load();
  restored.scheduleFlush();
  t.mock.timers.tick(349);
  assert.equal(checks, 0);
  t.mock.timers.tick(1);
  assert.equal(checks, 1);
  assert.equal(await restored.flush(), true);
  assert.equal(writes, 1);
});

test('manual sign-out cancels in-flight saves and a delayed flush cannot send again', async () => {
  const tab = memory(), data = seed();
  let finish!: (r: Response) => void;
  let sent = 0;
  const p = new Persistence(tab, () => {}, async (_url, options) => {
    if (!options?.method) return response({revision: 1, data});
    sent++;
    return new Promise<Response>(resolve => { finish = resolve; });
  });
  await p.load();
  p.edit({...data, company: {...data.company, name: 'A'}});
  const pending = p.flush();
  p.endSession();
  finish(response({revision: 2, data}));
  assert.equal(await pending, false);
  assert.equal(await p.flush(), false);
  assert.equal(p.state.data, null);
  assert.equal(p.dirty, false);
  assert.equal(sent, 1);
});
test('empty server loads without seeding or writing; legacy stays intact',async()=>{
 const storage=memory(); const draft=JSON.stringify(seed());storage.setItem(LEGACY_KEY,draft);let puts=0;
 const p=new Persistence(storage,()=>{},async(_url,opts)=>{if(opts)puts++;return response({revision:0,data:null});});
 await p.load();assert.equal(p.phase,'empty');assert.equal(p.state.data,null);assert.equal(puts,0);assert.equal(storage.getItem(LEGACY_KEY),draft);
});
test('serialized quote saves capture latest input and never replace it with an older response',async()=>{
 const storage=memory();let complete!:(r:Response)=>void;let calls=0;const bodies:any[]=[];let remote={revision:3,data:seed()};
 const p=new Persistence(storage,()=>{},async(_url,opts)=>{if(!opts)return response(remote);bodies.push(JSON.parse(opts.body as string));calls++;if(calls===1)return new Promise<Response>(r=>complete=r);remote={revision:5,data:{...remote.data,quotes:[bodies[1].quote]}};return response({workspaceRevision:5,quote:bodies[1].quote});});
 await p.load();const first=structuredClone(p.state.data!);first.quotes[0].customer='first';first.quotes[0].revision++;p.edit(first);const saving=p.flush();assert.equal(p.flush(),saving);
 const latest=structuredClone(first);latest.quotes[0].customer='latest';latest.quotes[0].revision++;p.edit(latest);assert.equal(calls,1);remote={revision:4,data:first};complete(response({workspaceRevision:4,quote:first.quotes[0]}));assert.equal(await saving,true);
 assert.equal(calls,2);assert.equal(bodies[1].baseRevision,first.quotes[0].revision);assert.equal(p.state.data!.quotes[0].customer,'latest');assert.equal(p.phase,'saved');assert.equal(storage.getItem(BACKUP_KEY),null);
});
test('network failure retains pending backup and refresh restores it',async()=>{
 const storage=memory();const saved=seed();const p=new Persistence(storage,()=>{},async(_url,opts)=>{if(opts)throw new Error('offline');return response({revision:2,data:saved});});await p.load();const draft=structuredClone(saved);draft.quotes[0].number='';draft.quotes[0].schemes[0].products[0].image='data:image/png;base64,image';p.edit(draft);
 assert.equal(await p.flush(),false);assert.equal(p.phase,'failed');const restored=new Persistence(storage,()=>{},async()=>response({revision:2,data:saved}));await restored.load();assert.equal(restored.phase,'pending');assert.deepEqual(restored.state.data,draft);
});
test('409 pauses future saves; explicit recovery preserves different drafts as copies',async()=>{
 const storage=memory();const saved=seed();let puts=0;let remote=saved;let rev=1;
 const p=new Persistence(storage,()=>{},async(_url,opts)=>{if(!opts)return response({revision:rev,data:remote});puts++;if(puts===1)return response({error:'conflict'},409);const body=JSON.parse(opts.body as string);remote=body.data;rev++;return response({revision:rev,data:remote});});await p.load();const draft=structuredClone(saved);draft.quotes[0].customer='local';p.edit(draft);rev=2;
 assert.equal(await p.flush(),false);assert.equal(p.phase,'conflict');p.edit({...draft});assert.equal(await p.flush(),false);assert.equal(puts,1);assert.ok(storage.getItem(BACKUP_KEY));assert.equal(await p.resolveConflict(true),true);assert.equal(p.state.data!.quotes.length,2);assert.equal(p.state.data!.quotes[0].customer,saved.quotes[0].customer);assert.equal(p.state.data!.quotes[1].customer,'local');
});
test('migration keeps images, custom columns and incomplete drafts; repeated import remains idempotent',()=>{
 const remote=seed();const local=structuredClone(remote);const q=local.quotes[0];q.number='';q.schemes[0].products[0].quantity='';q.schemes[0].products[0].image='data:image/png;base64,original';q.extras.push({id:'pic',label:'图片',type:'image',value:'data:image/png;base64,extra'});
 const migrated=mergeDrafts(remote,parseData(JSON.stringify(local)));assert.equal(migrated.quotes.length,2);assert.deepEqual({...migrated.quotes[1],id:q.id},q);assert.deepEqual(mergeDrafts(migrated,local),migrated);
 migrated.quotes[1].customer='edited after import';assert.equal(mergeDrafts(migrated,local).quotes.length,2);assert.equal(migrated.company.name,remote.company.name);
});
test('backup from an older server revision restores locally and requires conflict decision',async()=>{
 const storage=memory();const data=seed();storage.setItem(BACKUP_KEY,JSON.stringify({revision:1,data}));const p=new Persistence(storage,()=>{},async()=>response({revision:2,data:seed()}));await p.load();assert.equal(p.phase,'conflict');assert.deepEqual(p.state.data,data);assert.equal(await p.flush(),false);
});
test('initial read failure never writes or substitutes example data',async()=>{let puts=0;const p=new Persistence(memory(),()=>{},async(_url,opts)=>{if(opts)puts++;throw new Error('offline');});await p.load();assert.equal(p.phase,'load-failed');assert.equal(p.state.data,null);assert.equal(await p.flush(),false);assert.equal(puts,0);});
test('repeated mount shares initial read',async()=>{let calls=0;let complete!:(r:Response)=>void;const p=new Persistence(memory(),()=>{},async()=>{calls++;return new Promise<Response>(r=>complete=r);});const a=p.load(),b=p.load();assert.equal(a,b);complete(response({revision:0,data:null}));await a;assert.equal(calls,1);});

test('different stable IDs preserve two otherwise identical blank drafts',()=>{
 const remote=seed();remote.quotes[0].number='';remote.quotes[0].customer='';const local=structuredClone(remote);local.quotes.push({...structuredClone(local.quotes[0]),id:'another-blank'});
 const merged=mergeDrafts(remote,local);assert.equal(merged.quotes.length,2);assert.equal(merged.quotes[1].id,'another-blank');assert.equal(mergeDrafts(merged,local).quotes.length,2);
});

test('migration rejects malformed nested fields without rejecting incomplete business input',()=>{
 const d=seed();d.quotes[0].number='';d.quotes[0].schemes[0].products[0].price='';assert.deepEqual(parseData(JSON.stringify(d)),d);
 for(const path of ['extras','products','fees']) {const broken=structuredClone(d);if(path==='extras')(broken.quotes[0].schemes[0].products[0] as any).extras=null;else(broken.quotes[0].schemes[0] as any)[path]=null;assert.throws(()=>parseData(JSON.stringify(broken)),/结构不完整/);}
});
test('template migration forks conflicting versions and keeps quote snapshot in the same mapping',()=>{
 const remote=seed();const local=structuredClone(remote);local.templates[0].accent='#123456';local.quotes[0].template.accent='#123456';local.quotes[0].customer='local';
 const result=mergeDrafts(remote,local);const t=result.templates.find(t=>t.accent==='#123456')!;const q=result.quotes.find(q=>q.customer==='local')!;assert.notEqual(t.id,remote.templates[0].id);assert.equal(q.template.id,t.id);assert.equal(q.template.accent,'#123456');assert.deepEqual(mergeDrafts(result,local),result);
});
test('explicit recovery gives removed historical quotes a stable new identity',()=>{
 const local=seed();const remote={...structuredClone(local),quotes:[]};const restored=mergeDrafts(remote,local,true);assert.notEqual(restored.quotes[0].id,local.quotes[0].id);assert.equal(mergeDrafts(restored,local,true).quotes.length,1);assert.deepEqual(restored.quotes[0].template,local.quotes[0].template);
});
test('two editors save different quotes with quote-level bases and stale PUT cannot overwrite peers',async()=>{
 const d=seed();d.quotes.push({...structuredClone(d.quotes[0]),id:'second'});let remote={revision:1,data:d};const methods:string[]=[];
 const request:typeof fetch=async(_url,options)=>{
  if(!options)return response(structuredClone(remote));methods.push(options.method!);const body=JSON.parse(options.body as string);
  if(options.method==='PATCH'){const old=remote.data.quotes.find(q=>q.id===body.quote.id)!;if(old.revision!==body.baseRevision)return response({error:'conflict'},409);remote={revision:remote.revision+1,data:{...remote.data,quotes:remote.data.quotes.map(q=>q.id===body.quote.id?body.quote:q)}};return response({quote:body.quote,workspaceRevision:remote.revision});}
  if(body.baseRevision!==remote.revision)return response({error:'workspace conflict'},409);remote={revision:remote.revision+1,data:body.data};return response(remote);
 };
 const a=new Persistence(memory(),()=>{},request),b=new Persistence(memory(),()=>{},request);await a.load();await b.load();
 const x=structuredClone(a.state.data!);x.quotes[0].customer='editor A';x.quotes[0].revision++;a.edit(x);const y=structuredClone(b.state.data!);y.quotes[1].customer='editor B';y.quotes[1].revision++;b.edit(y);
 assert.equal(await a.flush(),true);assert.equal(await b.flush(),true);assert.equal(remote.data.quotes[0].customer,'editor A');assert.equal(remote.data.quotes[1].customer,'editor B');assert.deepEqual(methods,['PATCH','PATCH']);
 const next=structuredClone(a.state.data!);next.company.contact='local config';a.edit(next);assert.equal(await a.flush(),false);assert.equal(a.phase,'conflict');assert.equal(remote.data.quotes[1].customer,'editor B');
});
test('same quote old base conflicts and preserves the losing local draft',async()=>{
 const original=seed();let remote={revision:1,data:original};const request:typeof fetch=async(_u,o)=>{if(!o)return response(structuredClone(remote));const body=JSON.parse(o.body as string);if(body.baseRevision!==remote.data.quotes[0].revision)return response({error:'conflict'},409);remote={revision:remote.revision+1,data:{...remote.data,quotes:[body.quote]}};return response({quote:body.quote,workspaceRevision:remote.revision});};
 const a=new Persistence(memory(),()=>{},request),b=new Persistence(memory(),()=>{},request);await a.load();await b.load();for(const [p,name]of [[a,'A'],[b,'B']] as const){const d=structuredClone(p.state.data!);d.quotes[0].customer=name;d.quotes[0].revision++;p.edit(d);}
 assert.equal(await a.flush(),true);assert.equal(await b.flush(),false);assert.equal(b.phase,'conflict');assert.equal(b.state.data!.quotes[0].customer,'B');assert.equal(remote.data.quotes[0].customer,'A');
});

test('a new order saves after a background glossary update without overwriting it',async()=>{
 const original=seed();let remote={revision:1,data:original};
 const bases:number[]=[];
 const p=new Persistence(memory(),()=>{},async(_url,opts)=>{
  if(!opts)return response(remote);
  const body=JSON.parse(opts.body as string);
  bases.push(body.baseRevision);
  if(body.baseRevision!==remote.revision)return response({error:'conflict'},409);
  remote={revision:remote.revision+1,data:body.data};return response(remote);
 });
 await p.load();
 const local=structuredClone(original);
 local.quotes.push({...local.quotes[0],id:'new-order'});
 p.edit(local);
 const remembered=upsert(original,{source:'材质',language:'es',text:'Material',scope:'product',productId:'product',origin:'gemini'});
 remote={revision:2,data:remembered};
 assert.equal(await p.flush(),true);
 assert.deepEqual(bases,[1,2]);
 assert.deepEqual(remote.data.glossary,remembered.glossary);
 assert.equal(remote.data.quotes.at(-1)?.id,'new-order');
});

test('quota exhaustion cannot prevent explicit remote recovery; local copy stays downloadable',async()=>{
 const data=seed();const storage=memory();let full=false;
 const bounded={...storage,setItem:(k:string,v:string)=>{if(full)throw new DOMException('full','QuotaExceededError');storage.setItem(k,v);}};
 const p=new Persistence(bounded,()=>{},async()=>response({revision:2,data}));await p.load();
 const local=structuredClone(data);local.quotes[0].customer='must survive';p.edit(local);full=true;
 assert.equal(await p.resolveConflict(false),true);assert.equal(p.phase,'saved');
 assert.equal(p.state.data!.quotes[0].customer,data.quotes[0].customer);
 assert.equal(p.recoveryBackup!.data!.quotes[0].customer,'must survive');assert.equal(p.recoveryInMemory,true);
});
test('identical preview metadata is a no-op and never writes a stale whole workspace',async()=>{
 const data=seed();let writes=0;const p=new Persistence(memory(),()=>{},async(_u,o)=>{if(o)writes++;return response({revision:8,data});});
 await p.load();p.edit(structuredClone(data));assert.equal(p.dirty,false);assert.equal(await p.flush(),true);assert.equal(writes,0);
});
test('saving a quote does not reread the full workspace after PATCH',async()=>{
 const data=seed();let reads=0;const p=new Persistence(memory(),()=>{},async(_u,o)=>{
  if(!o){reads++;return response({revision:1,data});}const body=JSON.parse(o.body as string);return response({workspaceRevision:2,quote:body.quote});
 });await p.load();const local=structuredClone(data);local.quotes[0].revision++;local.quotes[0].phone='123';p.edit(local);assert.equal(await p.flush(),true);assert.equal(reads,1);
});

test('accepted legacy recovery does not reopen the same conflict on reload',async()=>{
 const data=seed(),local=structuredClone(data),legacy=memory(),tab=memory();local.quotes[0].customer='legacy edit';legacy.setItem(BACKUP_KEY,JSON.stringify({revision:1,data:local}));
 const request:typeof fetch=async()=>response({revision:2,data});const p=new Persistence(tab,()=>{},request,legacy);await p.load();assert.equal(p.phase,'conflict');assert.equal(await p.resolveConflict(false),true);assert.equal(legacy.getItem(BACKUP_KEY),null);assert.equal(p.recoveryBackup!.data!.quotes[0].customer,'legacy edit');
 const reload=new Persistence(tab,()=>{},request,legacy);await reload.load();assert.equal(reload.phase,'saved');assert.deepEqual(reload.state.data,data);
});

test('unload fallback saves dirty drafts to durable storage without disturbing clean multi-tab sessions',async()=>{
 const saved=seed(),durable=memory(),tab1=memory();let online=false;
 const request:typeof fetch=async(_u,o)=>{
  if(!o)return response({revision:2,data:saved});
  if(!online)throw new Error('offline');
  const body=JSON.parse(o.body as string);
  return response({workspaceRevision:3,quote:body.quote});
 };
 const p1=new Persistence(tab1,()=>{},request,durable);await p1.load();
 p1.backupForUnload();assert.equal(durable.getItem(BACKUP_KEY),null);
 const draft=structuredClone(saved);draft.quotes[0].customer='offline edit';draft.quotes[0].revision++;p1.edit(draft);
 assert.equal(await p1.flush(),false);assert.equal(p1.phase,'failed');
 p1.backupForUnload();assert.ok(durable.getItem(BACKUP_KEY));
 // Closing the tab wipes sessionStorage; reopening in a new tab recovers from durable storage and clears it after saving.
 const tab2=memory();online=true;
 const p2=new Persistence(tab2,()=>{},request,durable);await p2.load();
 assert.equal(p2.phase,'pending');assert.equal(p2.state.data!.quotes[0].customer,'offline edit');
 assert.equal(await p2.flush(),true);assert.equal(p2.phase,'saved');assert.equal(durable.getItem(BACKUP_KEY),null);
});

test('load clears stale unload fallback when server already has the same data',async()=>{
 const saved=seed(),durable=memory(),tab=memory();
 durable.setItem(BACKUP_KEY,JSON.stringify({revision:2,data:saved}));
 const p=new Persistence(tab,()=>{},async()=>response({revision:2,data:saved}),durable);
 await p.load();assert.equal(p.phase,'saved');assert.equal(durable.getItem(BACKUP_KEY),null);
});

test('B5: syncExternalCustomer on clean workspace updates revision and customers so next company edit flushes without 409',async()=>{
 const original=seed();
 const newCustomer={id:'cust-quick-1',name:'快速建档客户',address:'',contact:'阿明',phone:'+84 900001111',registration:'',email:'',note:'聊天新建',language:'vi' as const,currency:'USD',disabled:false,version:1,updated:'2026-12-17T03:00:00Z'};
 let remote={revision:2,data:structuredClone(original)};
 const putBases:number[]=[];
 const p=new Persistence(memory(),()=>{},async(_url,opts)=>{
  if(!opts)return response(structuredClone(remote));
  const body=JSON.parse(opts.body as string);
  putBases.push(body.baseRevision);
  if(body.baseRevision!==remote.revision)return response({error:'conflict'},409);
  remote={revision:remote.revision+1,data:body.data};
  return response(structuredClone(remote));
 });
 await p.load();
 assert.equal(p.state.revision,2);
 assert.equal(p.state.data!.customers?.length??0,0);

 // Simulate backend POST /api/chat/threads/:id/quick-customer incrementing workspace_state.revision.
 remote={revision:3,data:{...structuredClone(remote.data),customers:[newCustomer]}};
 assert.equal(await p.syncExternalCustomer(),true);
 assert.equal(p.state.revision,3);
 assert.equal(p.state.data!.customers?.length,1);
 assert.equal(p.state.data!.customers?.[0]?.id,'cust-quick-1');

 // Next same-tab company profile edit flushes in 1 PUT with baseRevision=3 (no 409).
 const edited=structuredClone(p.state.data!);
 edited.company.contact='Updated Owner';
 p.edit(edited);
 assert.equal(await p.flush(),true);
 assert.equal(p.phase,'saved');
 assert.deepEqual(putBases,[3]);
 assert.equal(remote.data.company.contact,'Updated Owner');
 assert.equal(remote.data.customers?.[0]?.id,'cust-quick-1');
});

test('B5: syncExternalCustomer preserves unsaved local edits when remote only appends customers, and protects against other remote changes',async()=>{
 const original=seed();
 const addedCustomer={id:'cust-quick-2',name:'新客户二号',address:'',contact:'陈总',phone:'+84 900002222',registration:'',email:'',note:'',disabled:false,version:1,updated:'2026-12-17T03:05:00Z'};
 let remote={revision:4,data:structuredClone(original)};
 const putBases:number[]=[];
 const p=new Persistence(memory(),()=>{},async(_url,opts)=>{
  if(!opts)return response(structuredClone(remote));
  const body=JSON.parse(opts.body as string);
  putBases.push(body.baseRevision);
  if(body.baseRevision!==remote.revision)return response({error:'conflict'},409);
  remote={revision:remote.revision+1,data:body.data};
  return response(structuredClone(remote));
 });
 await p.load();

 // Unsaved local edit on company contact.
 const draft=structuredClone(p.state.data!);
 draft.company.contact='Local Unsaved Draft';
 p.edit(draft);
 assert.equal(p.dirty,true);

 // Remote appends a customer via quick-create without touching other fields.
 remote={revision:5,data:{...structuredClone(original),customers:[addedCustomer]}};
 assert.equal(await p.syncExternalCustomer(),true);
 assert.equal(p.state.revision,5);
 assert.equal(p.state.data!.company.contact,'Local Unsaved Draft');
 assert.equal(p.state.data!.customers?.[0]?.id,'cust-quick-2');
 assert.equal(await p.flush(),true);
 assert.deepEqual(putBases,[5]);
 assert.equal(remote.data.company.contact,'Local Unsaved Draft');
 assert.equal(remote.data.customers?.[0]?.id,'cust-quick-2');

 // Now another local unsaved edit + concurrent remote non-customer change must NOT overwrite remote.
 const draft2=structuredClone(p.state.data!);
 draft2.company.contact='Second Local Draft';
 p.edit(draft2);
 const remoteOther=structuredClone(remote.data);
 remoteOther.company.phone='+86 13999999999';
 remoteOther.customers=[...(remoteOther.customers??[]),{...addedCustomer,id:'cust-quick-3',name:'新客户三号'}];
 remote={revision:remote.revision+1,data:remoteOther};

 assert.equal(await p.syncExternalCustomer(),false);
 assert.equal(await p.flush(),false);
 assert.equal(p.phase,'conflict');
 assert.equal(p.state.data!.company.contact,'Second Local Draft');
 assert.equal(remote.data.company.phone,'+86 13999999999');
});

test('B5 R2: flush waits for in-flight slow syncExternalCustomer and saves in a single PUT with updated revision',async()=>{
 const original=seed();
 const addedCustomer={id:'cust-slow-1',name:'慢同步客户',address:'',contact:'林总',phone:'+84 900003333',registration:'',email:'',note:'',disabled:false,version:1,updated:'2026-12-17T03:10:00Z'};
 let remote={revision:2,data:structuredClone(original)};
 let holdSyncGet=false;
 let releaseSyncGet!:()=>void;
 const putBases:number[]=[];
 const p=new Persistence(memory(),()=>{},async(_url,opts)=>{
  if(!opts){
   if(holdSyncGet){
    holdSyncGet=false;
    await new Promise<void>(resolve=>{releaseSyncGet=resolve;});
   }
   return response(structuredClone(remote));
  }
  const body=JSON.parse(opts.body as string);
  putBases.push(body.baseRevision);
  if(body.baseRevision!==remote.revision)return response({error:'conflict'},409);
  remote={revision:remote.revision+1,data:body.data};
  return response(structuredClone(remote));
 });
 await p.load();

 // Quick-create advances server to rev 3 and starts a slow GET /api/state.
 remote={revision:3,data:{...structuredClone(original),customers:[addedCustomer]}};
 holdSyncGet=true;
 const syncPromise=p.syncExternalCustomer();

 // Before sync GET finishes, user edits company contact and triggers flush().
 const draft=structuredClone(p.state.data!);
 draft.company.contact='Slow Sync Edited';
 p.edit(draft);
 const flushPromise=p.flush();
 await new Promise(resolve=>setTimeout(resolve,0));
 // PUT must NOT have fired with stale baseRevision=2 while sync GET is in flight.
 assert.deepEqual(putBases,[]);

 releaseSyncGet();
 assert.equal(await syncPromise,true);
 assert.equal(await flushPromise,true);
 assert.deepEqual(putBases,[3]);
 assert.equal(remote.revision,4);
 assert.equal(remote.data.company.contact,'Slow Sync Edited');
 assert.equal(remote.data.customers?.[0]?.id,'cust-slow-1');
});

test('B5 R2: consecutive quick-creates during in-flight syncExternalCustomer re-read latest snapshot (rev 2 -> 3 -> 4) without dropping second customer',async()=>{
 const original=seed();
 const custA={id:'cust-a',name:'客户A',address:'',contact:'A',phone:'+84 1',registration:'',email:'',note:'',disabled:false,version:1,updated:'2026-12-17T01:00:00Z'};
 const custB={id:'cust-b',name:'客户B',address:'',contact:'B',phone:'+84 2',registration:'',email:'',note:'',disabled:false,version:1,updated:'2026-12-17T02:00:00Z'};
 const custC={id:'cust-c',name:'客户C',address:'',contact:'C',phone:'+84 3',registration:'',email:'',note:'',disabled:false,version:1,updated:'2026-12-17T03:00:00Z'};
 let remote={revision:2,data:{...structuredClone(original),customers:[custA]}};
 let holdFirstSync=false;
 let releaseFirstSync!:()=>void;
 let getCalls=0;
 const putBases:number[]=[];
 const p=new Persistence(memory(),()=>{},async(_url,opts)=>{
  if(!opts){
   getCalls++;
   if(holdFirstSync){
    holdFirstSync=false;
    const snapAtStart=structuredClone(remote);
    await new Promise<void>(resolve=>{releaseFirstSync=resolve;});
    return response(snapAtStart);
   }
   return response(structuredClone(remote));
  }
  const body=JSON.parse(opts.body as string);
  putBases.push(body.baseRevision);
  if(body.baseRevision!==remote.revision)return response({error:'conflict'},409);
  remote={revision:remote.revision+1,data:body.data};
  return response(structuredClone(remote));
 });
 await p.load();
 assert.equal(p.state.revision,2);

 // Quick-create #1 -> rev 3 [A, B], slow sync GET captured rev 3.
 remote={revision:3,data:{...structuredClone(original),customers:[custA,custB]}};
 holdFirstSync=true;
 const sync1=p.syncExternalCustomer();

 // Quick-create #2 completes while sync1 GET is still pending -> rev 4 [A, B, C].
 remote={revision:4,data:{...structuredClone(original),customers:[custA,custB,custC]}};
 const sync2=p.syncExternalCustomer();

 releaseFirstSync();
 const [ok1,ok2]=await Promise.all([sync1,sync2]);
 assert.equal(ok1,true);
 assert.equal(ok2,true);
 assert.equal(getCalls,3); // initial load + rev 3 + queued rev 4 re-read
 assert.equal(p.state.revision,4);
 assert.deepEqual(p.state.data!.customers?.map(c=>c.id),['cust-a','cust-b','cust-c']);

 // Editing existing customer A and flushing now succeeds in 1 PUT with baseRevision=4 (no conflict).
 const edited=structuredClone(p.state.data!);
 edited.customers![0].contact='Updated A';
 p.edit(edited);
 assert.equal(await p.flush(),true);
 assert.deepEqual(putBases,[4]);
 assert.equal(remote.revision,5);
 assert.deepEqual(remote.data.customers?.map(c=>c.id),['cust-a','cust-b','cust-c']);
 assert.equal(remote.data.customers?.[0]?.contact,'Updated A');
});

test('debounced backup coalesces rapid typing to 1 write after 250ms, cancels on flush, and flushes synchronously on unload',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const rawTab=memory(), durable=memory();
 let tabWrites=0;
 const tab={
  ...rawTab,
  setItem:(k:string,v:string)=>{tabWrites++;rawTab.setItem(k,v);},
 };
 let remote={revision:1,data:seed()};
 const p=new Persistence(tab,()=>{},async(_url,opts)=>{
  if(!opts)return response(structuredClone(remote));
  const body=JSON.parse(opts.body as string);
  if(opts.method==='PATCH'){
   remote={revision:remote.revision+1,data:{...remote.data,quotes:remote.data.quotes.map(q=>q.id===body.quote.id?body.quote:q)}};
   return response({workspaceRevision:remote.revision,quote:body.quote});
  }
  remote={revision:remote.revision+1,data:body.data};
  return response(structuredClone(remote));
 },durable);
 await p.load();

 // 5 rapid keystrokes within 100ms trigger 0 synchronous storage writes
 for(let i=1;i<=5;i++){
  const d=structuredClone(p.state.data!);
  d.quotes[0].customer=`Typing ${i}`;
  d.quotes[0].revision++;
  p.edit(d);
  t.mock.timers.tick(20);
 }
 assert.equal(tabWrites,0);
 assert.equal(p.dirty,true);
 assert.equal(p.phase,'pending');

 // At 249ms after last edit still 0 writes; at 250ms writes exactly once with latest value
 t.mock.timers.tick(229);
 assert.equal(tabWrites,0);
 t.mock.timers.tick(1);
 assert.equal(tabWrites,1);
 assert.ok(rawTab.getItem(BACKUP_KEY));

 // Subsequent edit flushed before 250ms cancels debounced backup and leaves storage clean
 const beforeFlush=tabWrites;
 const next=structuredClone(p.state.data!);
 next.quotes[0].customer='Saved Quickly';
 next.quotes[0].revision++;
 p.edit(next);
 assert.equal(await p.flush(),true);
 t.mock.timers.tick(300);
 assert.equal(tabWrites,beforeFlush);
 assert.equal(rawTab.getItem(BACKUP_KEY),null);

 // Unload before 250ms flushes backup synchronously to both session and durable storage
 const urgent=structuredClone(p.state.data!);
 urgent.quotes[0].customer='Unload Before Debounce';
 urgent.quotes[0].revision++;
 p.edit(urgent);
 assert.equal(tabWrites,beforeFlush);
 p.backupForUnload();
 assert.equal(tabWrites,beforeFlush+1);
 assert.ok(rawTab.getItem(BACKUP_KEY));
 assert.ok(durable.getItem(BACKUP_KEY));
});

test('debounced backup surfaces quota errors via backupError and notifies listeners',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const rawTab=memory();
 const quotaTab={
  ...rawTab,
  setItem:()=>{throw new DOMException('full','QuotaExceededError');},
 };
 let emits=0;
 const p=new Persistence(quotaTab,()=>{emits++;},async()=>response({revision:1,data:seed()}));
 await p.load();
 const emitsAfterLoad=emits;
 const edited=structuredClone(p.state.data!);
 edited.company.contact='Quota Test';
 p.edit(edited);
 assert.equal(p.backupError,'');
 const emitsAfterEdit=emits;
 assert.ok(emitsAfterEdit>emitsAfterLoad);
 t.mock.timers.tick(250);
 assert.ok(p.backupError.length>0);
 assert.ok(emits>emitsAfterEdit);
});

test('manual refresh distinguishes an unchanged workspace from stale, failed and blocked reads', async () => {
  const data = seed();
  let read = () => response({revision: 3, data});
  const p = new Persistence(memory(), () => {}, async () => read());
  await p.load();
  assert.equal(await p.syncExternalWorkspace(), 'noop');
  for (read of [
    () => response({}, 503),
    () => { throw new Error('offline'); },
    () => response({revision: 4, data: null}),
    () => response({revision: 2, data}),
    () => response({revision: 4, data: {}}),
  ]) {
    assert.equal(await p.syncExternalWorkspace(), 'failed');
    assert.equal(p.state.revision, 3);
  }
  const draft = structuredClone(data);
  draft.quotes[0].customer = 'local';
  p.edit(draft);
  read = () => response({revision: 4, data: {...data, quotes: []}});
  assert.equal(await p.syncExternalWorkspace(), 'dirty_blocked');
  assert.equal(p.state.data!.quotes[0].customer, 'local');
  p.endSession();
});

test('a follow-up read failure is not hidden by an earlier success in the same refresh', async () => {
  let reads = 0;
  const p = new Persistence(memory(), () => {}, async () =>
    ++reads <= 2 ? response({revision: reads, data: seed()}) : response({}, 502));
  await p.load();
  const first = p.syncExternalWorkspace();
  const second = p.syncExternalWorkspace();
  assert.equal(await second, 'failed');
  assert.equal(await first, 'failed');
  assert.equal(p.state.revision, 2);
});

test('prefill only opens the requested order after confirming the latest workspace', async () => {
  const data = seed();
  const order = data.quotes[0];
  order.docType = 'order';
  let ok = true;
  const p = new Persistence(memory(), () => {}, async () => ok ? response({revision: 1, data}) : response({}, 503));
  await p.load();
  ok = false;
  assert.equal(await p.syncAppliedOrder(order.id), 'failed');
  ok = true;
  assert.equal(await p.syncAppliedOrder('missing'), 'failed');
  assert.equal(await p.syncAppliedOrder(order.id), 'noop');
});

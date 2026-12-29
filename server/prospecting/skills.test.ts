import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import type { ProspectCandidate } from '../../src/prospect-types.ts';
import { pgBin } from '../../tests/runtime.ts';
import { isolatedPg } from './pg-fixture.ts';
import { publicSearch } from './public-web.ts';
import type { Providers } from './service.ts';

function buyer(name: string, extra: Partial<ProspectCandidate> = {}): ProspectCandidate {
  return {companyName:name,excerpt:name+' imports pumps',lineRef:'L1',url:'https://buyers.test/'+name,...extra};
}

test('Maps only reads public search excerpts with official URLs',async () => {
  const requests:string[] = [];
  const hits = await publicSearch({sourceMode:'google_maps',query:'pumps'},{
    resolve:async () => ['8.8.8.8'],read:async url => {
      requests.push(url.hostname);
      return {body:'<rss><item><title>ABC - Google Maps</title><link>https://www.google.com/maps/place/ABC</link>'+
        '<description>ABC imports pumps</description></item><item><link>https://evil.test/maps/place/x</link></item></rss>'};
    },
  });
  assert.deepEqual(requests,['www.bing.com']);
  assert.deepEqual(hits.map(h => h.companyName),['ABC']);
});

test('PAUL-8 built-ins share scoped PG writers with Vela and preserve manual edits',async t => {
  await isolatedPg(t,pgBin);
  const {store,workspaceId} = await import('../store.ts');
  const {prospectSkills:skills} = await import('./skills.ts');
  const {listWorkspace,getBatch} = await import('./store.ts');
  const {listLeads,dossier} = await import('./dossier.ts');
  const {listOutreachDrafts,saveOutreachDraft} = await import('./outreach.ts');
  const db = store.pool;
  const member = randomUUID(), other = randomUUID();
  const requests:string[] = [];
  const model = createServer(async (req,res) => {
    let body = '';
    for await (const chunk of req) body+=chunk;
    const {messages} = JSON.parse(body);
    const key = messages[0].content.split('.')[0];
    requests.push(key);
    if (req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer fake') return res.writeHead(403).end();
    const value = key === 'prospect_research' ?
      {summary:'越南进口情况',hsCandidates:[{code:'841370',label:'Pump'}],
        regionMetrics:[{index:0,region:'VN',estimatedVolume:'200 units',priceRange:'$999',note:'2025'}]} :
      key === 'prospect_find' ? {candidates:[{index:0,companyName:'Alpha',email:'sales@alpha.test',country:'VN'},
        {index:0,companyName:'Alpha'},{index:0,companyName:'Fiction'},{index:0,companyName:'Alpha',email:'guess@alpha.test'}]} :
      {subject:'Pump supply',body:'Hello Alpha,\n\nCan I share the specifications?'};
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(value)}}]}));
  });
  await new Promise<void>(resolve => model.listen(0,'127.0.0.1',resolve));
  const address = model.address();
  assert.ok(address && typeof address !== 'string');
  Object.assign(process.env,{PROSPECT_LLM_API_KEY:'fake',PROSPECT_LLM_MODEL:'mock',
    PROSPECT_LLM_BASE_URL:'http://127.0.0.1:'+address.port+'/v1'});
  try {
    await store.migrate();
    await db.query('INSERT INTO workspace_state(workspace_id,data) VALUES($1,$2)',[workspaceId,
      {customers:[],companies:[{id:'seller',name:'Atlas'}],productLibrary:[
        {name:'Pump',hsCode:'8413.50'},{name:'Pump',disabled:true,hsCode:'111111'},{name:'Other',hsCode:'222222'}]}]);
    const input = {productName:'Pump',region:'VN'};
    const web: Providers = {publicWeb:async () => [buyer('Alpha',{excerpt:'Alpha imports 200 units sales@alpha.test'})]};
    await t.test('regional metrics are grounded, catalog HS deduplicated, unsafe sources rejected',async () => {
      const report = await skills.prospect_research(member,input,web);
      assert.deepEqual(report.hsCandidates.map(h => h.code),['841350','841370']);
      assert.equal(report.status,'ready');
      assert.equal(report.regionMetrics?.[0].estimatedVolume,'200 units');
      assert.equal(report.regionMetrics?.[0].priceRange,undefined);
      assert.deepEqual((await listWorkspace(member)).reports[0].regionMetrics,report.regionMetrics);
      await assert.rejects(skills.prospect_research(member,input,{research:async () => ({
        ...report,sources:[buyer('Bad',{url:'http://127.1'})]})}),/内部地址/);
      const noData = await skills.prospect_research(member,input,{publicWeb:async () => []});
      assert.equal(noData.status,'needs_review');
      assert.deepEqual(noData.regionMetrics,[]);
      assert.deepEqual((await listWorkspace(other)).reports,[]);
      assert.equal((await listWorkspace(member)).reports.length,2);
    });
    const found = await skills.prospect_find(member,{query:'pumps',sourceMode:'agent_web'},web);
    const alpha = found.hits[0].leadId!;
    await t.test('reject unsupported contact data per hit, preserve all bucket counts and enrich across sources',async () => {
      assert.deepEqual(found.hits.map(h => h.bucket),['new_company','duplicate','error','error']);
      assert.deepEqual((await getBatch(member,found.id)).counts,found.counts);
      const customs = await skills.prospect_find(member,{query:'pumps',sourceMode:'customs_public'},{
        workflow:async (_,user) => {
          assert.equal(user,member);
          return [buyer('Alpha',{url:'https://trade.test/imports',email:'other@alpha.test'}),buyer('Beta')];
        },
      });
      assert.equal(customs.counts.known_new_evidence,1);
      assert.equal(customs.counts.new_company,1);
      const maps = await skills.prospect_find(member,{query:'pumps',sourceMode:'google_maps'},{
        workflow:async () => [buyer('Alpha',{url:'https://www.google.com/maps/place/Alpha'}),buyer('Fake')],
      });
      assert.equal(maps.counts.error,1);
      assert.equal(maps.hits[1].url,'');
      assert.equal((await dossier(member,alpha)).evidences.every(e => e.verdict === 'pending'),true);
      const a = (await listLeads(member)).find(l => l.id === alpha)!;
      assert.deepEqual(a.sourceTypes,['agent_web','customs_public','google_maps']);
      assert.equal(a.email,'sales@alpha.test');
      assert.equal(a.outreachStatus,null);
      const empty = await skills.prospect_find(member,{query:'pumps',sourceMode:'agent_web'},{publicWeb:async () => []});
      assert.equal((await getBatch(member,empty.id)).rawHitCount,0);
      assert.deepEqual(await listLeads(other),[]);
    });
    const request = {leadIds:[alpha,alpha,'bad'],currentCompanyId:'seller'};
    await t.test('one response per input, one completion per new lead, manual version retained',async () => {
      const batch = await skills.prospect_draft(member,request);
      assert.deepEqual(batch.items.map(i => i.ok),[true,false,false]);
      assert.equal(batch.items[0].generation,'model');
      const draft = batch.items[0].draft!;
      assert.equal(draft.modelSubject,'Pump supply');
      assert.match(draft.editedBody,/\n\nCan I/);
      assert.equal(draft.senderCompanyId,'seller');
      const edited = await saveOutreachDraft(member,alpha,{version:draft.version,editedBody:'My revision',senderCompanyId:''});
      const again = await skills.prospect_draft(member,request);
      assert.equal(again.items[0].generation,'existing');
      assert.equal(again.items[0].draft?.version,edited.version);
      assert.equal(again.items[0].draft?.editedBody,'My revision');
      assert.equal(again.items[0].draft?.senderCompanyId,'');
      assert.equal((await listLeads(member)).find(l => l.id === alpha)!.outreachStatus,'internal_draft');
      assert.equal((await skills.prospect_draft(other,request)).items[0].ok,false);
      assert.deepEqual(requests,['prospect_research','prospect_find','prospect_draft']);
    });
    await t.test('concurrent manual creation wins, provider errors stay per item and no email is sent',async () => {
      const imported = await skills.prospect_find(member,{query:'pumps',sourceMode:'manual_import',urls:['https://buyers.test/']},
        {publicWeb:async () => [buyer('Gamma'),buyer('Delta'),buyer('Epsilon'),buyer('Zeta')]});
      const leadIds = imported.hits.map(h => h.leadId!);
      await db.query("INSERT INTO prospect_dnc_registry(workspace_id,identity_key) VALUES($1,'name:zeta')",[workspaceId]);
      const calls:string[] = [];
      const result = await skills.prospect_draft(member,{leadIds,currentCompanyId:'seller'},{draft:async context => {
        calls.push(context.companyName);
        assert.equal(context.sender,'Atlas');
        if (context.companyName === 'Delta') throw new Error('private detail');
        if (context.companyName === 'Gamma') await saveOutreachDraft(member,leadIds[0],{editedBody:'Human draft'});
        return {subject:'New',body:'Model draft'};
      }});
      assert.deepEqual(result.items.map(i => i.ok),[true,false,true,false]);
      assert.equal(result.items[0].generation,'existing');
      assert.equal(result.items[0].draft?.editedBody,'Human draft');
      assert.doesNotMatch(result.items[1].error!,/private/);
      assert.equal(calls.includes('Zeta'),false);
      assert.equal((await listOutreachDrafts(member,leadIds[2]))[0].editedBody,'Model draft');
      assert.equal((await db.query('SELECT FROM prospect_contact_logs')).rowCount,0);
    });
  } finally {
    model.close();
    await db.end();
  }
});

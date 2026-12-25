import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { pgBin } from '../../tests/runtime.ts';
import { DOSSIER_DIMENSIONS, type ProspectCandidate } from '../../src/prospect-types.ts';
import { isolatedPg } from './pg-fixture.ts';
import { publicSearch } from './public-web.ts';

const industries = [
  {key:'pv',product:'solar modules',other:'solar batteries'},
  {key:'valve',product:'industrial valves',other:'industrial gauges'},
];

function sample({key,product,other}: typeof industries[number]) {
  const labels: [boolean,string][] = [
    [false,`Local retailer of ${other}`],
    [true,`Regional importer of ${product} for commercial projects`],
    [false,`Maintenance and repairs for ${product}`],
    [true,`Wholesale supplier and importer of ${product}`],
    [true,`Direct importer trading in ${product}`],
    [false,`Trade news about ${product} importer regulations`],
    [false,'Freight broker and customs consultant'],
    [true,`Importer of ${product} for local distribution`],
    [false,`Domestic manufacturer of ${other}`],
    [true,`Importer distributing certified ${product} to contractors`],
    [false,`Importer of ${other}`],
    [true,`Procurement office and importer for ${product}`],
    [false,`Training courses for ${product} installers`],
    [true,`Independent importer supplying ${product}`],
    [false,'Commercial property management'],
    [true,`Importer and stockist of ${product}`],
    [false,`Scrap collection for used ${product}`],
    [true,`Importer buying ${product} in bulk`],
    [false,`Distributor of ${other}`],
    [true,`Warehouse importer for ${product}`],
  ];
  return labels.map(([match,description],i) => {
    const domain = `${key}-${i}.test`;
    const companyName = `${key.toUpperCase()} Trading ${i}`;
    const email = i%4 === 0 ? '' : 'procurement@'+domain;
    const text = [companyName,description,email].filter(Boolean).join(' ');
    return {match,companyName,email,domain,url:'https://'+domain+'/',text,html:'<title>'+companyName+'</title> '+description+' '+email};
  });
}

test('M6 offline benchmark with 40 labelled companies and permanent opt-outs',async t => {
  await isolatedPg(t,pgBin);
  const {store,workspaceId} = await import('../store.ts');
  const {prospect} = await import('./service.ts');
  const {dossier} = await import('./dossier.ts');
  const {convertToCrm,previewCrmDiff} = await import('./conversion.ts');
  const {saveOutreachDraft,finalizeOutreachDraft,listOutreachDrafts} = await import('./outreach.ts');
  const {contact,listFollowups,resolveFollowup} = await import('./followups.ts');
  const db = store.pool;
  const member = randomUUID(), colleague = randomUUID();
  const ingest = (user: string, item: ProspectCandidate) =>
    prospect(user,{query:'buyer',sourceMode:'public_web'},{publicWeb:async () => [item]});
  try {
    await store.migrate();
    await db.query(`INSERT INTO workspace_state(workspace_id,data) VALUES($1,$2)`,
      [workspaceId,{customers:[],quotes:[],companies:[{id:'seller',disabled:false}]}]);
    for (const industry of industries) await t.test(industry.product,async t => {
      const samples = sample(industry);
      assert.equal(samples.length,20);
      const source = new Map(samples.map(row => [row.url,row]));
      const batch = await prospect(member,{query:industry.product+' importer',sourceMode:'public_web'},{
        publicWeb:input => publicSearch({...input,urls:[...source.keys()]},{
          resolve:async () => ['8.8.8.8'],read:async url => ({body:source.get(url.href)!.html}),
        }),
      });
      assert.equal(batch.counts.new_company,20);
      const matches = batch.hits.slice(0,10).filter(hit => source.get(hit.url)?.match).length;
      assert.ok(matches >= 8);
      const proofs = await db.query(`SELECT url,excerpt,line_ref FROM prospect_evidences WHERE workspace_id=$1
        AND member_id=$2 AND lead_id=ANY($3)`,[workspaceId,member,batch.hits.map(h => h.leadId)]);
      assert.equal(new Set(proofs.rows.map(p => p.url)).size,20);
      assert.equal(proofs.rowCount,20);
      for (const hit of batch.hits) {
        const original = source.get(hit.url)!;
        assert.equal(hit.companyName,original.companyName);
        assert.equal(hit.email,original.email);
        assert.equal(hit.domain,original.domain);
        assert.equal(hit.excerpt,original.text);
        assert.ok(proofs.rows.some(p => p.url === hit.url && p.excerpt === original.text && p.line_ref));
      }
      t.diagnostic(`Top 10: ${matches}/10, traceable: 20/20, fabricated evidence or contacts: 0`);

      const target = batch.hits.find(h => h.email && source.get(h.url)?.match)!;
      const id = target.leadId!;
      const twinId = (await ingest(colleague,target)).hits[0].leadId!;
      for (const [owner,leadId] of [[member,id],[colleague,twinId]] as const) {
        await dossier(owner,leadId,{add:DOSSIER_DIMENSIONS.map(dimensionKey => ({
          dimensionKey,sourceKind:'public_web',verdict:'supports',url:target.url,excerpt:target.excerpt,lineRef:target.lineRef,
        }))});
        const draft = await saveOutreachDraft(owner,leadId,{senderCompanyId:'seller',recipientName:'Procurement'});
        await finalizeOutreachDraft(owner,draft.id,{});
        if (owner === member) await contact(member,draft.id,{opId:randomUUID(),occurredAt:'2020-01-01T00:00:00Z'});
      }
      const due = (await listFollowups(member)).followups.find(f => f.leadId === id)!;
      const eventKind = industry.key === 'pv' ? 'unsubscribed' : 'refused';
      const stop = {opId:randomUUID(),eventKind} as const;
      // Hold the lead so both requests are in flight before the stop can commit.
      const barrier = await db.connect();
      await barrier.query('BEGIN');
      await barrier.query('SELECT id FROM prospect_leads WHERE id=$1 FOR UPDATE',[id]);
      const pending = contact(member,id,stop);
      const waitForLock = async (count: number) => {
        const deadline = Date.now()+5000;
        while (Date.now() < deadline) {
          const waiting = await barrier.query('SELECT FROM pg_locks WHERE NOT granted');
          if ((waiting.rowCount ?? 0) >= count) return;
        }
        assert.fail('expected concurrent transactions to wait on locks');
      };
      let completion;
      try {
        await waitForLock(1);
        completion = assert.rejects(resolveFollowup(member,due.id,'complete'),{status:409});
        await waitForLock(2);
      } finally {
        await barrier.query('ROLLBACK');
        barrier.release();
      }
      await Promise.all([pending,completion]);
      const queue = (await listFollowups(member)).followups.filter(f => f.leadId === id);
      assert.equal(queue.length,2);
      assert.ok(queue.every(f => f.status === 'blocked_dnc' && f.stopped));
      const [twin] = await listOutreachDrafts(colleague,twinId);
      assert.equal(twin.status,'invalidated');
      await assert.rejects(contact(colleague,twin.id,{opId:randomUUID()}),{status:422});
      assert.equal((await dossier(member,id)).dnc,true);
      for (const candidate of [
        {...target,companyName:'Renamed '+industry.key,email:'',domain:'WWW.'+target.domain},
        {...target,companyName:'Changed '+industry.key,domain:'',email:target.email!.toUpperCase()},
        {...target,companyName:target.companyName.toUpperCase(),domain:'',email:''},
      ]) {
        const hit = (await ingest(colleague,candidate)).hits[0];
        assert.equal(hit.bucket,'excluded');
        assert.equal(hit.hardExcluded,true);
      }
      const preview = await previewCrmDiff(member,id,{});
      assert.equal(preview.dnc,true);
      const result = await convertToCrm(member,id,{opId:randomUUID(),decisions:{},crmVersionToken:preview.crmVersionToken});
      const {rows:[profile]} = await db.query(`SELECT do_not_contact,dnc_reason,dnc_at FROM crm_profiles
        WHERE workspace_id=$1 AND customer_id=$2`,[workspaceId,result.crmCustomerId]);
      assert.ok(profile.do_not_contact && profile.dnc_reason && profile.dnc_at);
      t.diagnostic(eventKind+' blocked across batches, renamed identities, CRM conversion and concurrent resolution');
    });
  } finally {
    await db.end();
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {seed} from '../seed.fixture.ts';
import {createOrder} from '../documents.ts';
import {documentIssues,previewJobs} from './preview.ts';
import {cachedPdf,pdfKey,generatePdf,setPdfLayout} from '../shared/pdf-client.ts';
import type {Localization} from '../localization.ts';
function order(){const data=seed(),q=createOrder(data.templates[0],data);q.customer='Buyer';Object.assign(q.schemes[0].products[0],{name:'Bottle',quantity:'10',price:'2'});Object.assign(q.doc!,{place:'天津',latePolicy:'协商',law:'中国法律',forum:'天津法院',prepayment:'30',inspectionDays:'7'});return q;}
const loc=(revision:number)=>({id:'translation',revision,version:1,status:'succeeded'} as Localization);
test('four Chinese documents and five translated documents; missing fields and stale translation are skipped',()=>{
 const q=order();assert.equal(previewJobs(q,null).length,4);assert.equal(previewJobs(q,loc(q.revision)).length,9);
 assert.equal(previewJobs(q,loc(q.revision-1)).length,4);
 q.doc!.law='';assert.equal(documentIssues(q,'contract').length,1);assert.ok(previewJobs(q,loc(q.revision)).every(j=>j.view!=='contract'));
 q.customer='';assert.equal(previewJobs(q,loc(q.revision)).length,0);
});
test('choosing one preview shares only that render and downloads always recheck the server',async t=>{
 const {downloadPdf}=await import('../shared/pdf-client.ts');
 const q=order();const calls:string[]=[];
 t.mock.method(globalThis,'fetch',async(_url:string,init:RequestInit)=>{
  const {view,language}=JSON.parse(init.body as string);
  calls.push(view+'-'+(language??'zh'));
  return new Response(JSON.stringify({id:'pdf',pages:[],pageCount:1}));
 });
 const jobs=previewJobs(q,loc(q.revision),'',[],{view:'quotation',language:'zh'});
 assert.equal(jobs.length,1);
 const [job]=jobs;
 assert.equal(job.view,'quotation');
 assert.equal(job.localization,undefined);
 assert.deepEqual(calls,[]);
 const preview=()=>generatePdf(q,undefined,job.localization,job.view);
 await Promise.all([preview(),preview()]);
 assert.ok(cachedPdf(q,undefined,'quotation'));
 await downloadPdf(q,undefined,undefined,'proforma');
 assert.deepEqual(calls,['quotation-zh','proforma-zh']);
 const next=structuredClone(q);next.revision++;next.doc!.law='其他法律';
 assert.equal(pdfKey(next,undefined,'quotation'),pdfKey(q,undefined,'quotation'));
 next.customer='Another buyer';
 assert.equal(cachedPdf(next,undefined,'quotation'),undefined);
 assert.equal(calls.length,2);
});

test('an explicitly requested translated preview rechecks glossary references',async t=>{
 const q=order();let count=0;
 t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({id:String(++count),pages:[],pageCount:1,usesGlossary:true})));
 const preview=()=>generatePdf(q,undefined,loc(q.revision),'quotation');
 assert.equal((await preview()).id,'1');
 assert.equal((await preview()).id,'2');
});

test('retry resumes a failed job and preserves the previous preview until replacement succeeds',async t=>{
 const {previousPdf}=await import('../shared/pdf-client.ts');
 const q=order();let fail=false,retried=false;
 t.mock.method(globalThis,'fetch',async(url:any)=>{
  if(String(url).endsWith('/retry')){retried=true;return new Response(JSON.stringify({id:'replacement',pages:[],pageCount:1}));}
  if(String(url).startsWith('/api/jobs/'))return new Response(JSON.stringify({jobId:'failed-preview',status:'failed',error:'temporary'}));
  return fail?new Response(JSON.stringify({jobId:'failed-preview',status:'queued'}),{status:202}):new Response(JSON.stringify({id:'previous',pages:[],pageCount:1}));
 });
 await generatePdf(q,undefined,undefined,'quotation');
 q.companyTemplate!.accent='#abcdef';q.revision++;fail=true;
 await assert.rejects(generatePdf(q,undefined,undefined,'quotation'));
 assert.equal(previousPdf(q,undefined,'quotation')?.id,'previous');
 assert.equal(cachedPdf(q,undefined,'quotation'),undefined);
 assert.equal((await generatePdf(q,undefined,undefined,'quotation')).id,'replacement');
 assert.ok(retried);assert.equal(previousPdf(q,undefined,'quotation')?.id,'replacement');
});


test('switching the fallback layout invalidates all preview keys without modifying saved orders',async t=>{
 const q=order();delete q.companyTemplate;delete q.companyId;q.template.layout='formal';const before=JSON.stringify(q);let body:any;
 t.mock.method(globalThis,'fetch',async(_url: string | URL | Request,init?: RequestInit)=>{body=JSON.parse(init!.body as string);return new Response(JSON.stringify({id:'switched',pages:[],pageCount:1}));});
 setPdfLayout('formal');const first=previewJobs(q,loc(q.revision));
 setPdfLayout('dongming');const second=previewJobs(q,loc(q.revision));
 assert.ok(second.every((job,i)=>job.key!==first[i].key));
 await generatePdf(q,undefined,undefined,'quotation');
 assert.equal(JSON.stringify(q),before);assert.equal(body.quote.template.layout,'formal');
 setPdfLayout();
});

test('quote-only orders prepare only quotations and have no missing items for other documents',()=>{
 const q=order();q.schemes[0].products[0].quoteOnly=true;q.doc!.law='';
 assert.deepEqual(previewJobs(q,null).map(j=>j.view),['quotation']);
 assert.equal(previewJobs(q,loc(q.revision)).length,2);
 for(const type of ['proforma','commercial','packing','contract'] as const)assert.deepEqual(documentIssues(q,type),[]);
});

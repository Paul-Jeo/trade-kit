import {test} from 'node:test';
import assert from 'node:assert/strict';
import {unzipSync, strFromU8} from 'fflate';
import {seed} from '../seed.fixture.ts';
import {createOrder, orderProduct} from '../documents.ts';
import {allDocumentIssues, buildOrderArchive, orderExportDocuments} from './export.ts';
import {ensureTranslation} from '../shared/translation-client.ts';
import {PdfJobError, type PdfResult} from '../shared/pdf-client.ts';
import type {Localization} from '../localization.ts';

function order() {
 const d=seed(),q=createOrder(d.templates[0],d);
 q.customer='Buyer';Object.assign(q.doc!,{place:'河北',latePolicy:'按约定',law:'中国法律',forum:'贸仲',prepayment:'30',inspectionDays:'7'});
 q.schemes[0].products=[{...orderProduct(),name:'瓶',quantity:'100',price:'1'}];
 return q;
}
const loc=(revision:number):Localization=>({id:'loc',quoteId:'q',revision,version:1,status:'succeeded',entries:[],model:'test'});
function dependencies(q:ReturnType<typeof order>) {
 const calls:{view:string;vi:boolean}[]=[];let active=0,max=0;
 const deps={
  ensureTranslation:async()=>loc(q.revision),
  generatePdf:async(...args:Parameters<typeof import('../shared/pdf-client.ts').generatePdf>)=>{
   const [, , localization,view]=args;calls.push({view:view!,vi:!!localization});active++;max=Math.max(max,active);
   await new Promise(resolve=>setTimeout(resolve,2));active--;
   return {filename:`${view}_${localization?'vi':'zh'}.pdf`,downloadUrl:'/pdf'} as PdfResult;
  },
  retryPdfJob:async()=>({filename:'quotation_zh.pdf',downloadUrl:'/pdf'} as PdfResult),
  fetch:async()=>new Response('%PDF-test'),
 };
 return {deps,calls,maximum:()=>max};
}
test('archive contains exactly nine PDFs with original filenames and at most three active tasks',async()=>{
 const q=order(),{deps,calls,maximum}=dependencies(q),progress:number[]=[];
 assert.deepEqual(allDocumentIssues(q),[]);
 const bytes=await buildOrderArchive(q,n=>progress.push(n),deps);
 const files=unzipSync(bytes);
 assert.equal(Object.keys(files).length,9);assert.equal(maximum(),3);
 assert.deepEqual(progress,[1,2,3,4,5,6,7,8,9]);
 assert.deepEqual(calls.filter(c=>c.view==='contract'),[{view:'contract',vi:true}]);
 assert.equal(calls.filter(c=>c.vi).length,5);
 assert.ok(Object.values(files).every(f=>strFromU8(f)==='%PDF-test'));
});
test('missing required fields stop translation and PDF generation',async()=>{
 const q=order();q.customer='';const {deps,calls}=dependencies(q);
 deps.ensureTranslation=async()=>{throw new Error('must not translate');};
 assert.ok(allDocumentIssues(q).some(x=>x.view==='contract'));
 await assert.rejects(buildOrderArchive(q,()=>{},deps),/先填写/);assert.equal(calls.length,0);
});
test('translation, PDF and file download failures never return an incomplete archive; PDF retry uses its job',async()=>{
 const q=order();
 let d=dependencies(q);d.deps.ensureTranslation=async()=>{throw new Error('translation failed');};
 await assert.rejects(buildOrderArchive(q,()=>{},d.deps),/translation failed/);assert.equal(d.calls.length,0);
 d=dependencies(q);d.deps.fetch=async()=>new Response('',{status:503});
 await assert.rejects(buildOrderArchive(q,()=>{},d.deps),/下载没有完成/);
 d=dependencies(q);let failed=false;const generate=d.deps.generatePdf;
 d.deps.generatePdf=async(...args)=>{if(!failed){failed=true;throw new PdfJobError('pdf failed','job');}return generate(...args);};
 await assert.rejects(buildOrderArchive(q,()=>{},d.deps),/pdf failed/);
 let retried=false;d.deps.retryPdfJob=async()=>{retried=true;return {filename:'quotation_zh.pdf',downloadUrl:'/pdf'} as PdfResult;};
 assert.equal(Object.keys(unzipSync(await buildOrderArchive(q,()=>{},d.deps))).length,9);assert.equal(retried,true);
});
test('translation reuses current text and generates missing or stale text through the existing endpoint',async()=>{
 const original=globalThis.fetch,q=order();
 try {
  for(const current of [loc(q.revision),null,loc(q.revision-1),{...loc(q.revision),status:'failed'}]) {
   let posts=0;
   globalThis.fetch=async(_url,options)=>{if(options?.method==='POST'){posts++;assert.equal(JSON.parse(options.body as string).revision,q.revision);return Response.json(loc(q.revision));}return Response.json({localization:current});};
   assert.equal((await ensureTranslation(q)).status,'succeeded');
   assert.equal(posts,current?.status==='succeeded'&&current.revision===q.revision?0:1);
  }
 } finally {globalThis.fetch=original;}
});
test('queued translation is polled to completion and a failed translation prevents export',async()=>{
 const original=globalThis.fetch,q=order();
 try {
  let polled=0;
  globalThis.fetch=async(url)=>{if(String(url).includes('/api/localizations/')){polled++;return Response.json(loc(q.revision));}return Response.json({localization:{...loc(q.revision),status:'queued'}});};
  assert.equal((await ensureTranslation(q)).status,'succeeded');assert.equal(polled,1);
  globalThis.fetch=async(_url,options)=>Response.json(options?.method==='POST'?{...loc(q.revision),status:'failed'}:{localization:null});
  await assert.rejects(ensureTranslation(q),/没有生成完成/);
 } finally {globalThis.fetch=original;}
});
test('default archive download calls browser fetch with the global receiver',async()=>{
 const original=globalThis.fetch,q=order();let downloads=0;
 try {
  globalThis.fetch=async function(this:unknown,url,options) {
   if(String(url).startsWith('/download/')) {
    assert.equal(this,globalThis,'browser fetch must not receive the dependencies object as this');
    downloads++;return new Response('%PDF-test');
   }
   if(String(url).endsWith('/localization'))return Response.json({localization:loc(q.revision)});
   if(url==='/api/pdf') {
    const body=JSON.parse(options!.body as string);
    const filename=`${body.view}_${body.language??'zh'}.pdf`;
    return Response.json({filename,downloadUrl:`/download/${filename}`});
   }
   throw new Error(`Unexpected URL: ${url}`);
  };
  const files=unzipSync(await buildOrderArchive(q,()=>{}));
  assert.equal(downloads,9);assert.equal(Object.keys(files).length,9);
 } finally {globalThis.fetch=original;}
});

test('all quote-only products export only two quotations and ignore other document requirements',async()=>{
 const q=order();q.schemes[0].products[0].quoteOnly=true;
 q.doc!.law='';q.doc!.place='';q.doc!.prepayment='';
 const {deps,calls}=dependencies(q),progress:number[]=[];
 assert.deepEqual(allDocumentIssues(q),[]);
 assert.equal(orderExportDocuments(q).length,2);
 const files=unzipSync(await buildOrderArchive(q,n=>progress.push(n),deps));
 assert.deepEqual(Object.keys(files).sort(),['quotation_vi.pdf','quotation_zh.pdf']);
 assert.deepEqual(progress,[1,2]);assert.ok(calls.every(c=>c.view==='quotation'));
 q.schemes[0].products[0].price='';
 assert.ok(allDocumentIssues(q).length>0);
 assert.ok(allDocumentIssues(q).every(i=>i.view==='quotation'));
});
test('mixed products still export nine documents and enforce contract requirements',async()=>{
 const q=order();q.schemes[0].products.push({...q.schemes[0].products[0],id:'quote-only',quoteOnly:true});
 const {deps}=dependencies(q);
 assert.equal(orderExportDocuments(q).length,9);
 assert.equal(Object.keys(unzipSync(await buildOrderArchive(q,()=>{},deps))).length,9);
 q.doc!.law='';assert.ok(allDocumentIssues(q).some(i=>i.view==='contract'));
});

test('a mixed-layout archive uses Vietnamese for classic documents and the requested language for formal documents', async () => {
 const {copyCompanyTemplate, presetCompanyTemplates} = await import('../company-templates.ts');
 const q = order();
 Object.assign(q.company,{nameEn:'Example Seller',addressEn:'1 Industry Road'});
 q.doc!.templates = {packing:copyCompanyTemplate(presetCompanyTemplates()[1],q.companyId!,'装箱模板')};
 const requested: string[] = [];
 const bytes = await buildOrderArchive(q,()=>{},{
   ensureTranslation: async (_q,language = 'vi') => {
     requested.push(language);
     return {...loc(q.revision), id:language, language};
   },
   generatePdf: async (_q,_progress,localization,view) => ({
     filename:`${view}_${localization?.id ?? 'zh'}.pdf`,downloadUrl:'/pdf',
   }) as PdfResult,
   retryPdfJob: async () => { throw new Error('no PDF job failed'); },
   fetch: async () => new Response('%PDF-test'),
 }, 'de');
 assert.deepEqual(requested,['de','vi']);
 assert.deepEqual(Object.keys(unzipSync(bytes)).sort(),[
   'commercial_de.pdf','commercial_zh.pdf','contract_de.pdf','packing_vi.pdf','packing_zh.pdf',
   'proforma_de.pdf','proforma_zh.pdf','quotation_de.pdf','quotation_zh.pdf',
 ]);
});

test('single downloads and archives check the current seal even with a cached preview for the same order version', async t => {
 const {cachedPdf, downloadPdf, generatePdf, previousPdf, sealHashForDocument} = await import('../shared/pdf-client.ts');
 const {newCompany} = await import('../companies.ts');
 const q=order();
 const seller={...newCompany(),id:q.doc!.seller,name:q.company.name,seal:''};
 const hash = () => sealHashForDocument(q,[seller]);
 const staleMessage='印章刚改过，请刷新页面后再下载';
 let current = await hash(), posts = 0;
 const requested: {view:string;sealHash:string}[] = [];
 t.mock.method(globalThis,'fetch',async (url: string, options?:RequestInit) => {
  if(url.endsWith('/localization'))return Response.json({localization:loc(q.revision)});
  if(url.startsWith('/file/'))return new Response(url.slice('/file/'.length));
  assert.equal(url,'/api/pdf'); posts++;
  const body=JSON.parse(options!.body as string);
  assert.equal(body.quote.revision,q.revision);assert.equal(body.quote.seal,undefined);
  const effective=body.view==='quotation'?'':current;
  requested.push({view:body.view,sealHash:body.sealHash});
  if(body.sealHash!==effective)return Response.json({error:staleMessage},{status:409});
  const filename=`${body.view}_${body.language??'zh'}.pdf`;
  return Response.json({id:`pdf-${effective}`,filename,downloadUrl:'/file/'+(effective||'no-seal'),sealHash:effective});
 });
 const noSeal = current;
 assert.equal((await generatePdf(q,undefined,undefined,'proforma',{sealHash:noSeal})).sealHash,'');
 for (const value of ['test-seal-A','test-seal-B','']) {
  seller.seal=value;
  current=await hash();
  assert.equal((await sealHashForDocument(q,[seller],'quotation')),'');
  const before=posts;
  const single=await downloadPdf(q,undefined,undefined,'proforma',current);
  assert.equal(single.sealHash,current);
  assert.equal(posts,before+1);
  const offset=requested.length;
  const files=unzipSync(await buildOrderArchive(q,()=>{},undefined,'vi',current));
  assert.equal(Object.keys(files).length,9);
  for (const [name, bytes] of Object.entries(files))
   assert.equal(strFromU8(bytes),name.startsWith('quotation')?'no-seal':current||'no-seal');
  assert.equal(requested.slice(offset).length,9);
  for (const request of requested.slice(offset)) assert.equal(request.sealHash,request.view==='quotation'?'':current);
  if (current) {
   assert.equal(cachedPdf(q,undefined,'proforma',current),undefined);
   assert.equal(previousPdf(q,undefined,'proforma',current),undefined);
   await assert.rejects(downloadPdf(q,undefined,undefined,'proforma',noSeal), /刷新页面后再下载/);
  }
 }
 assert.equal(cachedPdf(q,undefined,'proforma',noSeal)?.sealHash,'');
});

test('archive cancels on a seal conflict or a result stamped with a different hash', async () => {
 const sealA='a'.repeat(64),sealB='b'.repeat(64);
 for (const conflict of [true,false]) {
  const q=order(),{deps}=dependencies(q);
  let starts=0;
  const generate = deps.generatePdf;
  deps.generatePdf=async(...args)=>{
   const index=++starts, view=args[3], options=args[4];
   const expected=view==='quotation'?'':sealA;
   assert.deepEqual(options,{download:true,sealHash:expected});
   const pdf=await generate(...args);
   if(view!=='quotation' && index>=4) {
    if(conflict)throw new Error('印章刚改过，请刷新页面后再下载');
    return {...pdf,sealHash:sealB};
   }
   return {...pdf,sealHash:expected};
  };
  await assert.rejects(buildOrderArchive(q,()=>{},deps,'vi',sealA),/刷新页面后再下载/);
  assert.ok(starts < 9, 'stops starting new work when a conflict is found');
 }
});

test('archive retries only jobs for the same seal and sends each document hash on retry', async () => {
 const q=order(),{deps}=dependencies(q),sealA='a'.repeat(64),sealB='b'.repeat(64);
 const generate=deps.generatePdf;
 let fail=true;
 deps.generatePdf=async(...args)=>{
  const view=args[3], expected=args[4]?.sealHash;
  if(view==='proforma' && !args[2] && fail){fail=false;throw new PdfJobError('test failure','proforma-A');}
  return {...await generate(...args),sealHash:expected};
 };
 const retries: [string,string|undefined][]=[];
 const dependenciesWithRetry={
  ...deps,
  retryPdfJob:async(job:string,_progress?:unknown,sealHash?:string)=>{
   retries.push([job,sealHash]);
   return {filename:'proforma_zh.pdf',downloadUrl:'/pdf',sealHash} as PdfResult;
  },
 };
 await assert.rejects(buildOrderArchive(q,()=>{},dependenciesWithRetry,'vi',sealA),/test failure/);
 assert.equal(Object.keys(unzipSync(await buildOrderArchive(q,()=>{},dependenciesWithRetry,'vi',sealB))).length,9);
 assert.deepEqual(retries,[]);
 assert.equal(Object.keys(unzipSync(await buildOrderArchive(q,()=>{},dependenciesWithRetry,'vi',sealA))).length,9);
 assert.deepEqual(retries,[['proforma-A',sealA]]);
});

test('explicit PDF retry posts the expected seal before it can use a completed job', async t => {
 const {retryPdfJob}=await import('../shared/pdf-client.ts');
 const sealA='a'.repeat(64);
 t.mock.method(globalThis,'fetch',async (url:string, options:RequestInit)=>{
  assert.equal(url,'/api/jobs/retry-seal-A/retry');assert.equal(options.method,'POST');
  assert.deepEqual(JSON.parse(options.body as string),{sealHash:sealA});
  return Response.json({error:'印章刚改过，请刷新页面后再下载'},{status:409});
 });
 await assert.rejects(retryPdfJob('retry-seal-A',undefined,sealA),/刷新页面后再下载/);
});

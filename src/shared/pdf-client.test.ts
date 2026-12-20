import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generatePdf} from './pdf-client.ts';
import {seed} from '../seed.fixture.ts';

test('automatic preview shares a pending generation across remounts', async t => {
  let complete!: (value: Response) => void;
  let calls = 0;
  t.mock.method(globalThis, 'fetch', () => { calls++; return new Promise<Response>(resolve => {complete=resolve;}); });
  const q=seed().quotes[0];
  const a=generatePdf(q), b=generatePdf({...q,previewRevision:12});
  assert.equal(calls,1);
  complete(new Response(JSON.stringify({id:'same-file',revision:q.revision})));
  assert.deepEqual(await a,await b);
});
test('failed automatic generation can be retried', async t => {
  let calls=0;
  t.mock.method(globalThis, 'fetch', async()=>++calls===1 ? new Response(JSON.stringify({error:'暂时失败'}),{status:500}) : new Response(JSON.stringify({id:'retried'})));
  const q=seed().quotes[0];
  await assert.rejects(generatePdf(q),/暂时失败/);
  assert.equal((await generatePdf(q)).id,'retried');
  assert.equal(calls,2);
});

test('202 is polled until success and pending consumers share generation',async t=>{
 const {generatePdf}=await import('./pdf-client.ts');let polls=0,posts=0;const statuses:string[]=[];
 t.mock.method(globalThis,'fetch',async(_url:any,options:any)=>{if(options){posts++;return new Response(JSON.stringify({jobId:'queued-job',status:'queued'}),{status:202});}polls++;return new Response(JSON.stringify(polls===1?{jobId:'queued-job',status:'running'}:{jobId:'queued-job',status:'succeeded',result:{id:'completed',revision:1}}));});
 const q=seed().quotes[0];const a=generatePdf(q,status=>statuses.push(status)),b=generatePdf(q);assert.deepEqual(await a,await b);assert.equal(posts,1);assert.equal(polls,2);assert.deepEqual(statuses,['queued','running']);
});
test('failed jobs stop polling and retry follows a new task identity',async t=>{
 const {generatePdf,retryPdfJob,PdfJobError}=await import('./pdf-client.ts');const calls:string[]=[];
 t.mock.method(globalThis,'fetch',async(url:any,options:any)=>{calls.push(`${options?.method||'GET'} ${url}`);if(url==='/api/pdf')return new Response(JSON.stringify({jobId:'old',status:'queued'}),{status:202});if(url==='/api/jobs/old/retry')return new Response(JSON.stringify({jobId:'new',status:'queued'}),{status:202});if(url==='/api/jobs/new')return new Response(JSON.stringify({jobId:'new',status:'succeeded',result:{id:'new-result'}}));return new Response(JSON.stringify({jobId:'old',status:'failed',error:'environment failed'}));});
 await assert.rejects(generatePdf(seed().quotes[0]),e=>e instanceof PdfJobError&&e.jobId==='old');assert.equal(calls.length,2);assert.equal((await retryPdfJob('old')).id,'new-result');assert.equal(calls.at(-1),'GET /api/jobs/new');
});
test('explicit retry consumes a cached 200 result without polling the failed job again',async t=>{
 const {retryPdfJob}=await import('./pdf-client.ts');let calls=0;t.mock.method(globalThis,'fetch',async(_url:any,options:any)=>{calls++;return new Response(JSON.stringify(options?{id:'cached-on-retry'}:{jobId:'failed-cache',status:'failed',error:'old failure'}));});assert.equal((await retryPdfJob('failed-cache')).id,'cached-on-retry');assert.equal(calls,2);
});

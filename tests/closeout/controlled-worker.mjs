// Test-only preload. Block all network calls except deterministic Gemini fixtures.
import assert from 'node:assert/strict';
import {readFile,appendFile} from 'node:fs/promises';
import {join} from 'node:path';
import {verifyDatabase} from '../persistence/isolation.mjs';
await verifyDatabase();assert.equal(process.env.GEMINI_API_KEY,'closeout-controlled-not-a-real-key');
const root=process.env.PERSISTENCE_TEST_EVIDENCE;
globalThis.fetch=async(input,options)=>{
 assert.match(String(input),/^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-3\.1-flash-lite:generateContent$/);
 const {mode}=JSON.parse(await readFile(join(root,'translation-control.json'),'utf8'));
 const fields=JSON.parse(JSON.parse(options.body).contents[0].parts[0].text);
 await appendFile(join(root,'controlled-model-calls.jsonl'),JSON.stringify({at:new Date().toISOString(),pid:process.pid,mode,fields:fields.length})+'\n');
 if(mode==='hold')await new Promise((r,j)=>{options.signal.addEventListener('abort',()=>j(new Error('controlled abort')),{once:true});});
 if(mode==='fail')return new Response('{}',{status:503});
 const items=fields.map(f=>({id:f.id,text:f.text.replace(/[\u3400-\u9fff]+/g,'thu nghiem')}));
 return new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(items)}]}}],usageMetadata:{promptTokenCount:100,candidatesTokenCount:100}}),{headers:{'Content-Type':'application/json'}});
};
await import('../../server/translation-worker.ts');

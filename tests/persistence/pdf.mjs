import {verifyTarget} from './isolation.mjs';
import assert from 'node:assert/strict';
import {readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {fixture} from './fixtures.mjs';
if(process.env.PERSISTENCE_TEST_ISOLATED!=='yes')throw new Error('Use isolated launcher');
const origin=process.env.PERSISTENCE_TEST_ORIGIN,root=process.env.PERSISTENCE_TEST_EVIDENCE;
const headers={Cookie:process.env.PERSISTENCE_TEST_COOKIE,'Content-Type':'application/json'};
const hash=b=>createHash('sha256').update(b).digest('hex');
const api=async(path,body,method=body?'POST':'GET')=>{await verifyTarget(origin);const r=await fetch(`${origin}${path}`,{method,headers,body:body?JSON.stringify(body):undefined});const data=await r.json();if(r.status===202&&path==='/api/pdf'){for(let i=0;i<150;i++){await new Promise(r=>setTimeout(r,100));const j=await api(`/api/jobs/${data.jobId}`);if(j.status==='succeeded')return j.result;if(j.status==='failed')throw new Error(j.error);}throw new Error('Job timeout');}assert.equal(r.status,200,JSON.stringify(data));return data;};
const bytes=async(path,cookie=headers.Cookie)=>{await verifyTarget(origin);const r=await fetch(`${origin}${path}`,{headers:{Cookie:cookie}});assert.equal(r.status,200);return Buffer.from(await r.arrayBuffer());};
const renderer=process.env.PERSISTENCE_TEST_RENDERER;assert.ok(renderer.startsWith(root));
const q=fixture({complete:true}).quotes[0];q.id='cache-upgrade';q.number='QA-CACHE-UPGRADE';
const state=await api('/api/state');state.data.quotes.push(q);await api('/api/state',{baseRevision:state.revision,data:state.data},'PUT');
const first=await api('/api/pdf',q);const firstBytes=await bytes(first.url);assert.equal(hash(firstBytes),first.sha256);
const source=await readFile(renderer,'utf8');const version=first.rendererVersion;assert.ok(source.includes(version));await writeFile(renderer,source.replaceAll(version,version+'-independent-upgrade'));
const upgraded=await api('/api/pdf',q);assert.notEqual(upgraded.id,first.id);assert.equal(upgraded.rendererVersion,version+'-independent-upgrade');assert.equal(hash(await bytes(first.url)),first.sha256);
await rm(join(process.env.QUOTE_PDF_ROOT,first.id),{recursive:true,force:true});assert.equal(hash(await bytes(first.url)),first.sha256);for(const p of first.pages){const original=await bytes(p.url);assert.ok(original.length>0);}
const anonymous=await fetch(`${origin}${first.url}`);assert.equal(anonymous.status,401);
const other=process.env.PERSISTENCE_TEST_OTHER_ORIGIN;if(other){await verifyTarget(other);const login=await fetch(`${other}/api/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Foreign Admin',password:'Acceptance-Foreign-2026'})});assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0];for(const path of [first.url,first.pages[0].url]){const r=await fetch(`${other}${path}`,{headers:{Cookie:cookie}});assert.ok([403,404].includes(r.status));}}
await writeFile(join(root,'pdf-independent-evidence.json'),JSON.stringify({rendererSnapshotSha256:hash(Buffer.from(source)),first,upgraded,oldBytesUnchanged:true,diskDeletionRecovered:true,anonymousExistingFileDenied:true},null,2));
console.log('Copied-renderer PDF content/cache/old bytes/disk recovery and existing-file access checks passed; snapshot is provisional until main review freeze.');

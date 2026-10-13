import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {verifyTarget,verifyDatabase} from './isolation.mjs';
test('impostor target cannot authorize any API write',async t=>{
 const old={...process.env};const root=await mkdtemp(join(tmpdir(),'trade-kit-independent-guard-')),nonce=randomUUID(),name=`acceptance_${randomUUID().replaceAll('-','')}`;let writes=0;let identity;
 const server=http.createServer((req,res)=>{if(req.url==='/__independent_test_identity'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(identity));return;}if(req.method==='POST')writes++;res.end('{}');});await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port,origin=`http://127.0.0.1:${port}`;
 process.env.PERSISTENCE_TEST_ISOLATED='yes';process.env.PERSISTENCE_TEST_EVIDENCE=root;process.env.PERSISTENCE_TEST_RUN_NONCE=nonce;process.env.DATABASE_URL=`postgresql://127.0.0.1:62001/${name}`;
 const target={origin,nonce,database:name,workspace:'guard-only',pid:process.pid,port};identity={...target};await writeFile(join(root,'targets.json'),JSON.stringify([target]));await writeFile(join(root,'environment.json'),JSON.stringify({nonce,dbName:name}));
 const guardedWrite=async()=>{await verifyTarget(origin);await fetch(`${origin}/api/setup`,{method:'POST',body:'{}'});};
 try{
 await t.test('wrong nonce',async()=>{identity.nonce=randomUUID();await assert.rejects(guardedWrite);assert.equal(writes,0);});
 await t.test('wrong PID',async()=>{identity={...target,pid:process.pid+1};await assert.rejects(guardedWrite);assert.equal(writes,0);});
 await t.test('wrong database',async()=>{identity={...target,database:'trade_kit'};await assert.rejects(guardedWrite);assert.equal(writes,0);});
 await t.test('unknown origin',async()=>{await assert.rejects(verifyTarget('http://127.0.0.1:62002'));assert.equal(writes,0);});
 await t.test('business ports and default database',async()=>{for(const port of [5173,4173,5197,5199,55432])await assert.rejects(verifyTarget(`http://127.0.0.1:${port}`));process.env.DATABASE_URL='postgresql://127.0.0.1:55432/trade_kit';await assert.rejects(verifyDatabase);assert.equal(writes,0);});
 await t.test('valid metadata accepted read-only',async()=>{identity={...target};assert.deepEqual(await verifyTarget(origin),target);assert.equal(writes,0);});
 }finally{await new Promise(r=>server.close(r));for(const key of Object.keys(process.env))if(!(key in old))delete process.env[key];Object.assign(process.env,old);}
});

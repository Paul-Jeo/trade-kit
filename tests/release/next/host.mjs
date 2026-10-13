import {spawn} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {verifyTarget,verifyDatabase} from '../../persistence/isolation.mjs';
export async function ownedHost(workspace){
 const metadata=await verifyDatabase(),root=process.env.PERSISTENCE_TEST_EVIDENCE,project=fileURLToPath(new URL('../../../',import.meta.url));
 const p=spawn(process.execPath,['--experimental-strip-types',join(project,'tests/release/api-host.ts')],{cwd:root,env:{...process.env,QUOTE_WORKSPACE_ID:workspace},stdio:['ignore','pipe','pipe','ipc']});let log='';for(const s of[p.stdout,p.stderr])s.on('data',b=>log+=b);
 const ready=await new Promise((ok,fail)=>{const timer=setTimeout(()=>{p.kill('SIGTERM');fail(new Error('Owned host handshake timeout'));},10000);p.once('exit',code=>{clearTimeout(timer);fail(new Error(`Owned host exited ${code}: ${log}`));});p.once('message',value=>{clearTimeout(timer);ok(value);});});
 assert.equal(ready.type,'independent-ready');assert.equal(ready.identity.pid,p.pid);assert.equal(ready.identity.nonce,metadata.nonce);assert.equal(ready.identity.database,metadata.dbName);assert.equal(ready.identity.workspace,workspace);
 const targets=JSON.parse(await readFile(join(root,'targets.json'),'utf8'));targets.push({origin:ready.origin,...ready.identity});await writeFile(join(root,'targets.json'),JSON.stringify(targets,null,2));await verifyTarget(ready.origin);
 return {origin:ready.origin,identity:ready.identity,log:()=>log,stop:async()=>{if(p.exitCode===null){p.kill('SIGTERM');await new Promise(r=>p.once('exit',r));}}};
}

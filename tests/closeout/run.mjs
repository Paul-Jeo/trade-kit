// Own cluster, random ports, frozen source, synthetic data. Never load .env.
import {pgBin as defaultPgBin} from '../runtime.ts';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, cp, symlink, readFile, writeFile, readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {randomUUID, createHash} from 'node:crypto';
import pg from 'pg';
const project=fileURLToPath(new URL('../../',import.meta.url));
const root=await mkdtemp(join(tmpdir(),'trade-kit-independent-closeout-'));
const snapshot=join(root,'snapshot'), nonce=randomUUID(), dbName='acceptance_'+randomUUID().replaceAll('-','');
const bin=process.env.CLOSEOUT_PG_BIN||defaultPgBin;
async function hashes(base){
 const result={};
 async function walk(path,relative){for(const e of await readdir(path,{withFileTypes:true})){if(['test-artifacts','artifacts','__pycache__'].includes(e.name))continue;const name=relative+'/'+e.name;if(e.isDirectory())await walk(join(path,e.name),name);else if(/\.(ts|tsx|sql|py|json|css|mjs)$/.test(e.name))result[name]=createHash('sha256').update(await readFile(join(path,e.name))).digest('hex');}}
 for(const name of ['server','src','tests'])await walk(join(base,name),name);
 return result;
}
const before=await hashes(project);await mkdir(snapshot);
for(const name of ['server','src','tests'])await cp(join(project,name),join(snapshot,name),{recursive:true,filter:p=>!p.split('/').some(x=>['test-artifacts','artifacts','__pycache__'].includes(x))});
await symlink(join(project,'node_modules'),join(snapshot,'node_modules'));
await cp(join(project,'package.json'),join(snapshot,'package.json'));
assert.deepEqual(await hashes(snapshot),before,'Source changed during snapshot; rerun before creating PG');
await writeFile(join(root,'source-snapshot.json'),JSON.stringify({source:project,snapshot,hashes:before},null,2));
async function freePort(){const s=createServer();await new Promise((r,j)=>{s.once('error',j);s.listen(0,'127.0.0.1',r);});const p=s.address().port;await new Promise(r=>s.close(r));assert.ok(![5173,4173,5197,5199,55432,3000].includes(p));return p;}
const pgPort=await freePort(),cluster=join(root,'postgres');
// Only pass runtime paths. Inherited database settings and real Gemini keys never reach a child.
const env={PATH:process.env.PATH,HOME:process.env.HOME,USER:process.env.USER,TMPDIR:process.env.TMPDIR,LANG:'C',LC_ALL:'C',
 DATABASE_URL:`postgresql://${process.env.USER}@127.0.0.1:${pgPort}/${dbName}`,QUOTE_WORKSPACE_ID:'independent-acceptance',
 GEMINI_API_KEY:'closeout-controlled-not-a-real-key',QUOTE_GEMINI_CONFIG:join(root,'unused-gemini.json'),
 PERSISTENCE_TEST_ISOLATED:'yes',PERSISTENCE_TEST_RUN_NONCE:nonce,PERSISTENCE_TEST_EVIDENCE:root,
 QUOTE_PDF_ROOT:join(root,'pdf'),PERSISTENCE_TEST_RENDERER:join(root,'server/pdf/render.py'),QUOTE_JOB_POLL_MS:'50',CLOSEOUT_STORAGE_MODE:process.env.CLOSEOUT_TEST_LZ4==='1'?'lz4-test-only':'default'};
await mkdir(join(root,'server'),{recursive:true});await cp(join(snapshot,'server/pdf'),join(root,'server/pdf'),{recursive:true});
await writeFile(join(root,'environment.json'),JSON.stringify({nonce,root,dbName,pgPort,startedAt:new Date().toISOString()},null,2));
await writeFile(join(root,'targets.json'),'[]');
const children=new Set();let owned=false;
async function command(file,args,name,childEnv=env){
 const p=spawn(file,args,{cwd:root,env:childEnv,stdio:['ignore','pipe','pipe']});children.add(p);let log='';for(const s of [p.stdout,p.stderr])s.on('data',b=>log+=b);
 const code=await new Promise((r,j)=>{p.once('error',j);p.once('exit',r);});children.delete(p);await writeFile(join(root,name+'.log'),log);console.log(`${name}: exit ${code}`);if(code!==0)throw new Error(`${name} failed; see ${join(root,name+'.log')}`);return log;
}
async function host(workspace){
 const p=spawn(process.execPath,['--experimental-strip-types',join(snapshot,'tests/closeout/api-host.ts')],{cwd:root,env:{...env,QUOTE_WORKSPACE_ID:workspace},stdio:['ignore','pipe','pipe','ipc']});children.add(p);let log='';for(const s of [p.stdout,p.stderr])s.on('data',b=>log+=b);
 const ready=await new Promise((r,j)=>{const t=setTimeout(()=>j(new Error('Owned API timeout')),15000);p.once('error',j);p.once('exit',()=>{clearTimeout(t);j(new Error('Owned API exited'));});p.once('message',m=>{clearTimeout(t);r(m);});});
 assert.equal(ready.identity.pid,p.pid);assert.equal(ready.identity.nonce,nonce);assert.equal(ready.identity.database,dbName);assert.equal(ready.identity.workspace,workspace);
 const targets=JSON.parse(await readFile(join(root,'targets.json'),'utf8'));targets.push({origin:ready.origin,...ready.identity});await writeFile(join(root,'targets.json'),JSON.stringify(targets,null,2));
 return {...ready,process:p,log:()=>log};
}
async function stop(p){if(p.exitCode===null&&p.signalCode===null){p.kill('SIGTERM');await new Promise(r=>p.once('exit',r));}children.delete(p);}
const results=[];
try{
 await command(join(bin,'initdb'),['-D',cluster,'--auth-local=trust','--auth-host=trust','--locale=C','--encoding=UTF8'],'initdb');
 await command(join(bin,'pg_ctl'),['-D',cluster,'-l',join(root,'postgres.log'),'-o',`-h 127.0.0.1 -p ${pgPort}`,'-w','start'],'pg-start');owned=true;
 const admin=new pg.Client({connectionString:`postgresql://${process.env.USER}@127.0.0.1:${pgPort}/postgres`});await admin.connect();await admin.query(`CREATE DATABASE "${dbName}"`);await admin.end();
 const primary=await host('independent-acceptance'),foreign=await host('independent-other');
 env.PERSISTENCE_TEST_ORIGIN=primary.origin;env.PERSISTENCE_TEST_OTHER_ORIGIN=foreign.origin;
 const {verifyTarget}=await import('../persistence/isolation.mjs');process.env.PERSISTENCE_TEST_ISOLATED='yes';process.env.PERSISTENCE_TEST_EVIDENCE=root;process.env.PERSISTENCE_TEST_RUN_NONCE=nonce;await verifyTarget(primary.origin);await verifyTarget(foreign.origin);
 const setup=await fetch(primary.origin+'/api/setup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Independent Admin',password:'Independent-Test-20261012'})});assert.equal(setup.status,200);env.PERSISTENCE_TEST_COOKIE=setup.headers.get('set-cookie').split(';')[0];
 if(process.env.CLOSEOUT_TEST_LZ4==='1'){
  // Explicitly requested diagnosis, only before fixtures in this owned database.
  const diagnostic=new pg.Client({connectionString:env.DATABASE_URL});await diagnostic.connect();
  await diagnostic.query('ALTER TABLE workspace_state ALTER COLUMN data SET COMPRESSION lz4');
  await diagnostic.query('ALTER TABLE quote_revisions ALTER COLUMN data SET COMPRESSION lz4');
  const columns=(await diagnostic.query("SELECT attrelid::regclass::text AS table_name,attname,attcompression FROM pg_attribute WHERE attrelid IN ('workspace_state'::regclass,'quote_revisions'::regclass) AND attname='data'")).rows;await diagnostic.end();
  await writeFile(join(root,'compression-diagnostic.json'),JSON.stringify({testOnly:true,beforeFixtures:true,columns},null,2));
 }
 const requested=process.env.CLOSEOUT_CASES?.split(',')||['heads','persistence','team','jobs','translation','performance'];
 assert.ok(requested.every(name=>['heads','persistence','team','jobs','translation','performance'].includes(name)),'Unknown closeout case');
 for(const [name,args] of [['heads',['--experimental-strip-types','tests/closeout/heads.mjs']],['persistence',['--test','tests/persistence/api.test.mjs']],['team',['--test','tests/team/api.test.mjs']],['jobs',['tests/jobs/run.mjs']],['translation',['--experimental-strip-types','tests/closeout/translation.mjs']],['performance',['tests/closeout/performance.mjs']]].filter(([name])=>requested.includes(name))){
  try{await command(process.execPath,args.map(x=>x.startsWith('tests/')?join(snapshot,x):x),name);results.push({name,status:'passed'});}catch(e){results.push({name,status:'failed',error:e.message});}
 }
 await writeFile(join(root,'primary-api.log'),primary.log());await writeFile(join(root,'foreign-api.log'),foreign.log());
 const db=new pg.Client({connectionString:env.DATABASE_URL});await db.connect();const state=(await db.query('SELECT revision,data FROM workspace_state ORDER BY workspace_id')).rows;const heads=(await db.query('SELECT workspace_id,quote_id,revision,metadata FROM quote_heads ORDER BY workspace_id,quote_id')).rows;await db.end();
 const apiStateBefore=await (await fetch(primary.origin+'/api/state',{headers:{Cookie:env.PERSISTENCE_TEST_COOKIE}})).json();
 await stop(primary.process);await stop(foreign.process);
 await command(join(bin,'pg_ctl'),['-D',cluster,'-w','stop'],'pg-stop');owned=false;
 await command(join(bin,'pg_ctl'),['-D',cluster,'-l',join(root,'postgres.log'),'-o',`-h 127.0.0.1 -p ${pgPort}`,'-w','start'],'pg-restart');owned=true;
 const restarted=await host('independent-acceptance');const check=new pg.Client({connectionString:env.DATABASE_URL});await check.connect();assert.deepEqual((await check.query('SELECT revision,data FROM workspace_state ORDER BY workspace_id')).rows,state);assert.deepEqual((await check.query('SELECT workspace_id,quote_id,revision,metadata FROM quote_heads ORDER BY workspace_id,quote_id')).rows,heads);await check.end();
 const response=await fetch(restarted.origin+'/api/session',{headers:{Cookie:env.PERSISTENCE_TEST_COOKIE}});assert.equal(response.status,200);assert.equal((await response.json()).user.name,'Independent Admin');const apiStateAfter=await (await fetch(restarted.origin+'/api/state',{headers:{Cookie:env.PERSISTENCE_TEST_COOKIE}})).json();assert.deepEqual(apiStateAfter,apiStateBefore);results.push({name:'PG/API restart state, quote heads, metadata and session persistence',status:'passed'});
}catch(e){results.push({name:'launcher',status:'failed',error:e.message});}
finally{
 for(const p of children)await stop(p);
 if(owned)await command(join(bin,'pg_ctl'),['-D',cluster,'-m','fast','-w','stop'],'cleanup-pg');
 const sourceNow=await hashes(project);const changed=Object.keys(before).filter(k=>before[k]!==sourceNow[k]);
 await writeFile(join(root,'summary.json'),JSON.stringify({root,dbName,pgPort,realGemini:false,sourceChangesDuringRun:changed,results},null,2));
 console.log(JSON.stringify({evidence:root,results,sourceChangesDuringRun:changed},null,2));
}
process.exitCode=results.some(r=>r.status==='failed')?1:0;

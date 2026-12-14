import {pgBin as defaultPgBin} from '../runtime.ts';
import { mkdtemp, mkdir, writeFile, symlink, readFile, cp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import net from 'node:net';
async function freePort(){const s=net.createServer();await new Promise((ok,fail)=>{s.once('error',fail);s.listen(0,'127.0.0.1',ok);});const port=s.address().port;await new Promise(ok=>s.close(ok));return port;}
import {fixture} from './fixtures.mjs';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';

const sourceProject=fileURLToPath(new URL('../../',import.meta.url));let project=sourceProject;
const nonce=randomUUID();
const root=await mkdtemp(join(tmpdir(),'trade-kit-independent-'));
const snapshot=join(root,'snapshot');await mkdir(snapshot);
async function productionFiles(dir,base=''){const result=[];for(const item of await readdir(dir,{withFileTypes:true})){const relative=base?base+'/'+item.name:item.name;if(item.isDirectory()){if(!['test-artifacts','__pycache__'].includes(item.name))result.push(...await productionFiles(join(dir,item.name),relative));}else if(/\.(?:ts|tsx|py|sql|json|css)$/.test(item.name))result.push(relative);}return result.sort();}
const snapshotFiles=[...(await productionFiles(join(sourceProject,'server'))).map(f=>'server/'+f),...(await productionFiles(join(sourceProject,'src'))).map(f=>'src/'+f),'package.json','package-lock.json'];
const sourceBefore=Object.fromEntries(await Promise.all(snapshotFiles.map(async f=>[f,createHash('sha256').update(await readFile(join(sourceProject,f))).digest('hex')])));
for(const name of ['server','src','tests'])await cp(join(sourceProject,name),join(snapshot,name),{recursive:true,filter:source=>!source.includes('/artifacts/')&&!source.endsWith('/artifacts')});
for(const name of ['package.json','package-lock.json','index.html'])await cp(join(sourceProject,name),join(snapshot,name));
await symlink(join(sourceProject,'node_modules'),join(snapshot,'node_modules'));
const copied=Object.fromEntries(await Promise.all(snapshotFiles.map(async f=>[f,createHash('sha256').update(await readFile(join(snapshot,f))).digest('hex')])));
assert.deepEqual(copied,sourceBefore,'Source changed during snapshot copy; abort before database creation');project=snapshot;
await writeFile(join(root,'source-snapshot.json'),JSON.stringify({sourceProject,snapshot,hashes:copied},null,2));
const dbName=`acceptance_${randomUUID().replaceAll('-','')}`;
const pgBin=process.env.PERSISTENCE_TEST_PG_BIN || defaultPgBin;
async function command(bin,args){const p=spawn(bin,args,{stdio:['ignore','pipe','pipe']});let output='';const targets=[];
async function register(p,listenPort,extraEnv={}){const expected={origin:`http://127.0.0.1:${listenPort}`,nonce,pid:p.pid,port:listenPort,database:new URL(extraEnv.DATABASE_URL||env.DATABASE_URL).pathname.slice(1),workspace:extraEnv.QUOTE_WORKSPACE_ID||env.QUOTE_WORKSPACE_ID};targets.splice(0,targets.length,...targets.filter(t=>t.origin!==expected.origin),expected);await writeFile(join(root,'targets.json'),JSON.stringify(targets,null,2));}for(const stream of [p.stdout,p.stderr])stream.on('data',b=>output+=b);const code=await new Promise(r=>p.once('exit',r));if(code!==0)throw new Error(`${bin}: ${output}`);return output;}
let ownedCluster=false;
if(process.env.PERSISTENCE_TEST_PG_ADMIN)throw new Error('External PostgreSQL administration is forbidden. Launcher must create its own cluster.');
let adminUrl;
if(!adminUrl){
 const pgPort=await freePort();const dir=join(root,'postgres');
 await command(join(pgBin,'initdb'),['-D',dir,'--auth-local=trust','--auth-host=trust']);
 await command(join(pgBin,'pg_ctl'),['-D',dir,'-l',join(root,'postgres.log'),'-o',`-h 127.0.0.1 -p ${pgPort}`,'-w','start']);ownedCluster=true;
 adminUrl=`postgresql://${process.env.USER}@127.0.0.1:${pgPort}/postgres`;
}
const url=new URL(adminUrl);if(!['127.0.0.1','localhost'].includes(url.hostname))throw new Error('Only local test PostgreSQL is allowed');
const admin=new pg.Client({connectionString:adminUrl});await admin.connect();await admin.query(`CREATE DATABASE "${dbName}"`);await admin.end();
url.pathname=`/${dbName}`;
const port=await freePort();
await mkdir(join(root,'server'),{recursive:true});await cp(join(project,'server/pdf'),join(root,'server/pdf'),{recursive:true});
const env={...process.env,DATABASE_URL:url.toString(),QUOTE_WORKSPACE_ID:'independent-acceptance',PERSISTENCE_TEST_ORIGIN:`http://127.0.0.1:${port}`,PERSISTENCE_TEST_ISOLATED:'yes',PERSISTENCE_TEST_RUN_NONCE:nonce,PERSISTENCE_TEST_EVIDENCE:root,QUOTE_PDF_ROOT:join(root,'output/pdf/generated'),PERSISTENCE_TEST_RENDERER:join(root,'server/pdf/render.py')};
const files=['server/auth.ts','server/http/guards.ts','server/state-api.ts','server/store.ts','server/storage/quotes.ts','server/storage/pdf-exports.ts','server/validation.ts','server/migrations.sql','server/pdf-api.ts','src/persistence.ts','src/app/PersistenceUI.tsx','src/App.tsx','server/jobs.ts','server/worker.ts','server/render-service.ts','server/pdf/render.py','server/pdf/style-reference.json'];
async function hashes(){return Object.fromEntries(await Promise.all(files.map(async file=>[file,createHash('sha256').update(await readFile(join(project,file))).digest('hex')])));}
const startHashes=await hashes();const evidence={nonce,root,dbName,port,startedAt:new Date().toISOString(),startHashes};
await writeFile(join(root,'environment.json'),JSON.stringify(evidence,null,2));
console.log(JSON.stringify(evidence));
let output='';const targets=[];
async function register(p,listenPort,extraEnv={}){const expected={origin:`http://127.0.0.1:${listenPort}`,nonce,pid:p.pid,port:listenPort,database:new URL(extraEnv.DATABASE_URL||env.DATABASE_URL).pathname.slice(1),workspace:extraEnv.QUOTE_WORKSPACE_ID||env.QUOTE_WORKSPACE_ID};targets.splice(0,targets.length,...targets.filter(t=>t.origin!==expected.origin),expected);await writeFile(join(root,'targets.json'),JSON.stringify(targets,null,2));}
function launch(extraEnv={},listenPort=port){const p=spawn(process.execPath,[join(project,'node_modules/vite/bin/vite.js'),'--config',join(project,'tests/persistence/vite.config.ts'),'--port',String(listenPort)],{cwd:root,env:{...env,...extraEnv},stdio:['ignore','pipe','pipe']});p.localReady=false;p.log='';for(const stream of [p.stdout,p.stderr])stream.on('data',b=>{output+=b;p.log+=b;if(p.log.includes(`Local:   http://127.0.0.1:${listenPort}/`))p.localReady=true;});return p;}
async function ready(listenPort=port,p=server){for(let i=0;i<100;i++){if(p.exitCode!==null)throw new Error(`Dedicated process exited before ready: ${p.log}`);if(!p.localReady){await new Promise(r=>setTimeout(r,100));continue;}try{const r=await fetch(`http://127.0.0.1:${listenPort}/api/session`);if(r.status===200){const expected=targets.find(t=>t.port===listenPort);assert.ok(expected);const identityResponse=await fetch(`http://127.0.0.1:${listenPort}/__independent_test_identity`);assert.equal(identityResponse.status,200);const identity=await identityResponse.json();for(const key of ['nonce','database','workspace','pid','port'])assert.equal(identity[key],expected[key],`Target identity mismatch ${key}`);return;}}catch{}await new Promise(r=>setTimeout(r,100));}throw new Error(`Isolated server did not become ready: ${output}`);}
async function stop(p){if(p.exitCode!==null)return;p.kill('SIGTERM');await new Promise(r=>p.once('exit',r));}
let server=launch();let other;let worker;let exit=1;
function launchWorker(){const p=spawn(process.execPath,['--experimental-strip-types',join(project,'server/worker.ts')],{cwd:root,env,stdio:['ignore','pipe','pipe']});for(const stream of [p.stdout,p.stderr])stream.on('data',b=>output+='Worker: '+b);return p;}
try{
 await register(server,port);await ready();
 const setup=await fetch(`${env.PERSISTENCE_TEST_ORIGIN}/api/setup`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Independent Admin',password:'Independent-Test-20261012'})});assert.equal(setup.status,200);env.PERSISTENCE_TEST_COOKIE=setup.headers.get('set-cookie').split(';')[0];
 if(process.env.PERSISTENCE_TEST_PDF==='yes'||process.env.PERSISTENCE_TEST_RELEASE==='yes'||process.env.PERSISTENCE_TEST_NEXT==='yes')worker=launchWorker();
 const child=spawn(process.execPath,['--test',join(project,'tests/persistence/api.test.mjs')],{cwd:root,env,stdio:['ignore','pipe','pipe']});let result='';for(const stream of [child.stdout,child.stderr])stream.on('data',b=>{result+=b;process.stdout.write(b);});exit=await new Promise(r=>child.once('exit',r));await writeFile(join(root,'http-results.txt'),result);
 if(process.env.PERSISTENCE_TEST_TEAM==='yes'){const otherPort=await freePort();other=launch({QUOTE_WORKSPACE_ID:'independent-other'},otherPort);await register(other,otherPort,{QUOTE_WORKSPACE_ID:'independent-other'});await ready(otherPort,other);env.PERSISTENCE_TEST_OTHER_ORIGIN=`http://127.0.0.1:${otherPort}`;const team=spawn(process.execPath,['--test',join(project,'tests/team/api.test.mjs')],{cwd:root,env,stdio:'inherit'});const code=await new Promise(r=>team.once('exit',r));if(code)exit=code;}
 if(process.env.PERSISTENCE_TEST_BROWSER==='yes'){const ui=spawn(process.execPath,[join(project,'tests/persistence/browser.mjs')],{cwd:root,env,stdio:'inherit'});const code=await new Promise(r=>ui.once('exit',r));if(code)exit=code;const live=spawn(process.execPath,[join(project,'tests/persistence/live-browser.mjs')],{cwd:root,env,stdio:'inherit'});const liveCode=await new Promise(r=>live.once('exit',r));if(liveCode)exit=liveCode;}
 if(process.env.PERSISTENCE_TEST_PDF==='yes'){const pdf=spawn(process.execPath,[join(project,'tests/persistence/pdf.mjs')],{cwd:root,env,stdio:'inherit'});const code=await new Promise(r=>pdf.once('exit',r));if(code)exit=code;}
 if(process.env.PERSISTENCE_TEST_NEXT==='yes'){const next=spawn(process.execPath,[join(project,'tests/release/next/run.mjs')],{cwd:root,env,stdio:'inherit'});const code=await new Promise(r=>next.once('exit',r));if(code)exit=code;}
 if(process.env.PERSISTENCE_TEST_RELEASE==='yes'){const release=spawn(process.execPath,[join(project,'tests/release/run.mjs')],{cwd:root,env,stdio:'inherit'});const code=await new Promise(r=>release.once('exit',r));if(code)exit=code;}
 if(worker){await stop(worker);worker=null;}
 if(process.env.PERSISTENCE_TEST_JOBS==='yes'){const jobs=spawn(process.execPath,[join(project,'tests/jobs/run.mjs')],{cwd:root,env,stdio:'inherit'});const code=await new Promise(r=>jobs.once('exit',r));if(code)exit=code;}
 const original=await readFile(join(project,'tests/pdf/assets/qa-reference-bottle.jpg'));
 const image='data:image/jpeg;base64,'+original.toString('base64');const images=fixture({image});images.quotes[0].id='image-acceptance';
 images.quotes[0].extras.push({id:'quote-image',label:'整单图片',type:'image',value:image});images.quotes[0].schemes[0].extras.push({id:'scheme-image',label:'方案图片',type:'image',value:image});images.quotes[0].schemes[0].products[0].extras.push({id:'extra-image',label:'附图',type:'image',value:image});
 const state=await (await fetch(`${env.PERSISTENCE_TEST_ORIGIN}/api/state`,{headers:{Cookie:env.PERSISTENCE_TEST_COOKIE}})).json();state.data.quotes.push(images.quotes[0]);
 const saved=await fetch(`${env.PERSISTENCE_TEST_ORIGIN}/api/state`,{method:'PUT',headers:{'Content-Type':'application/json',Cookie:env.PERSISTENCE_TEST_COOKIE},body:JSON.stringify({baseRevision:state.revision,data:state.data})});assert.equal(saved.status,200);
 const before=await (await fetch(`${env.PERSISTENCE_TEST_ORIGIN}/api/state`,{headers:{Cookie:env.PERSISTENCE_TEST_COOKIE}})).json();await stop(server);if(ownedCluster){await command(join(pgBin,'pg_ctl'),['-D',join(root,'postgres'),'-w','stop']);await command(join(pgBin,'pg_ctl'),['-D',join(root,'postgres'),'-l',join(root,'postgres.log'),'-o',`-h 127.0.0.1 -p ${new URL(adminUrl).port}`,'-w','start']);}server=launch();await register(server,port);await ready();
 const after=await (await fetch(`${env.PERSISTENCE_TEST_ORIGIN}/api/state`,{headers:{Cookie:env.PERSISTENCE_TEST_COOKIE}})).json();if(JSON.stringify(after)!==JSON.stringify(before))throw new Error('State changed across API restart');
 const db=new pg.Client({connectionString:url.toString()});await db.connect();const jobs=await db.query('SELECT id,status,attempts FROM pdf_jobs ORDER BY id');for(const j of jobs.rows){const r=await fetch(`${env.PERSISTENCE_TEST_ORIGIN}/api/jobs/${j.id}`,{headers:{Cookie:env.PERSISTENCE_TEST_COOKIE}});assert.equal(r.status,200);const read=await r.json();assert.equal(read.status,j.status);assert.equal(read.attempts,j.attempts);}const records=await db.query('SELECT quote_id,revision,data FROM quote_revisions ORDER BY revision');const assets=await db.query('SELECT bytes FROM assets');assert.ok(assets.rows.some(r=>r.bytes.equals(original)));const system=await db.query('SELECT version() AS version,current_database() AS database');await db.end();
 const backup=join(root,'backup.dump');await command(join(pgBin,'pg_dump'),['-Fc',url.toString(),'-f',backup]);
 const restoredName='trade_kit_restore_'+randomUUID().replaceAll('-','');const adm=new pg.Client({connectionString:adminUrl});await adm.connect();await adm.query(`CREATE DATABASE "${restoredName}"`);await adm.end();const restoredUrl=new URL(url);restoredUrl.pathname='/'+restoredName;
 await command(join(pgBin,'pg_restore'),['--exit-on-error','-d',restoredUrl.toString(),backup]);
 async function snapshot(connectionString){const c=new pg.Client({connectionString});await c.connect();const result={};for(const table of ['workspace_state','quote_revisions','assets','pdf_exports','pdf_files','members','sessions','template_versions','pdf_jobs','pdf_job_events','asset_previews']){const rows=await c.query(`SELECT * FROM ${table}`);result[table]=rows.rows.map(r=>JSON.stringify(r)).sort();}await c.end();return result;}
 assert.deepEqual(await snapshot(restoredUrl.toString()),await snapshot(url.toString()));
 const restoredPort=await freePort();const restoredServer=launch({DATABASE_URL:restoredUrl.toString(),QUOTE_PDF_ROOT:join(root,'restored-pdf')},restoredPort);let restoredDownloads=0;
 try{await register(restoredServer,restoredPort,{DATABASE_URL:restoredUrl.toString()});await ready(restoredPort,restoredServer);const restoredState=await (await fetch(`http://127.0.0.1:${restoredPort}/api/state`,{headers:{Cookie:env.PERSISTENCE_TEST_COOKIE}})).json();assert.deepEqual(restoredState,after);
 const c=new pg.Client({connectionString:restoredUrl.toString()});await c.connect();const exports=await c.query('SELECT manifest FROM pdf_exports');const previews=await c.query('SELECT asset_hash,bytes FROM asset_previews WHERE workspace_id=$1',[env.QUOTE_WORKSPACE_ID]);const originals=await c.query('SELECT hash,bytes FROM assets WHERE workspace_id=$1',[env.QUOTE_WORKSPACE_ID]);await c.end();for(const [kind,rows]of [['original',originals.rows],['preview',previews.rows]])for(const row of rows){const r=await fetch(`http://127.0.0.1:${restoredPort}/api/assets/${row.hash||row.asset_hash}/${kind}`,{headers:{Cookie:env.PERSISTENCE_TEST_COOKIE}});assert.equal(r.status,200);assert.equal(createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex'),createHash('sha256').update(row.bytes).digest('hex'));}for(const {manifest}of exports.rows){const r=await fetch(`http://127.0.0.1:${restoredPort}${manifest.url}`,{headers:{Cookie:env.PERSISTENCE_TEST_COOKIE}});assert.equal(r.status,200);const bytes=Buffer.from(await r.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),manifest.sha256);restoredDownloads++;}}finally{await stop(restoredServer);}

 await writeFile(join(root,'backup-evidence.json'),JSON.stringify({database:dbName,restoredName,allTablesEqual:true,restoredHTTPStateEqual:true,restoredDownloads,restoredOriginalAndPreviewHashesEqual:true,originalImageSha256:createHash('sha256').update(original).digest('hex'),assets:assets.rowCount},null,2));
 await writeFile(join(root,'database-evidence.json'),JSON.stringify({system:system.rows,revisions:records.rows,jobsAfterRestart:jobs.rows,restartEqual:true},null,2));
 console.log('Actual PostgreSQL query and API restart evidence saved.');
}finally{if(worker)await stop(worker);if(other)await stop(other);await stop(server);await writeFile(join(root,'server.log'),output);const endHashes=await hashes();await writeFile(join(root,'code-hashes.json'),JSON.stringify({start:startHashes,end:endHashes,changed:files.filter(f=>startHashes[f]!==endHashes[f])},null,2));if(ownedCluster)await command(join(pgBin,'pg_ctl'),['-D',join(root,'postgres'),'-w','stop']);console.log(`Evidence retained: ${root}; dedicated database retained: ${dbName}`);}
process.exitCode=exit;

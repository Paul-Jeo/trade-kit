import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const forbidden=new Set([5173,4173,55432]);
export async function verifyOwnedTarget(origin,expected,isAlive=()=>true){
 assert.ok(isAlive(),'Owned process exited');const url=new URL(origin);assert.equal(url.protocol,'http:');assert.equal(url.hostname,'127.0.0.1');assert.ok(!forbidden.has(Number(url.port)));assert.equal(Number(url.port),expected.port);
 const r=await fetch(origin+'/__frontend_test_identity',{headers:{'X-Frontend-Test-Nonce':expected.nonce},signal:AbortSignal.timeout(3000)});assert.equal(r.status,200,'Owned identity required');const actual=await r.json();for(const key of ['nonce','mode','database','workspace','pid','port'])assert.equal(actual[key],expected[key],`Wrong test target: ${key}`);assert.ok(isAlive(),'Owned process exited during handshake');return actual;
}
export async function launchFrontendTest({databaseUrl,workspace,mode='real',requestedPort=0}={}){
 assert.ok(['real','mock'].includes(mode));assert.ok(workspace?.endsWith('-isolated')&&workspace!=='local');assert.ok(!forbidden.has(requestedPort));
 let database=null;if(mode==='real'){const url=new URL(databaseUrl);assert.ok(['localhost','127.0.0.1'].includes(url.hostname));assert.match(url.pathname,/^\/frontend_(?:content_)?[a-f0-9]{32}$/);database=url.pathname.slice(1);}
 const nonce=randomBytes(32).toString('hex');const env={...process.env,DATABASE_URL:mode==='real'?databaseUrl:undefined,QUOTE_WORKSPACE_ID:workspace,FRONTEND_TEST_NONCE:nonce,FRONTEND_TEST_MODE:mode,FRONTEND_TEST_PORT:String(requestedPort)};
 const child=spawn(process.execPath,['--experimental-strip-types',fileURLToPath(new URL('./test-server.mjs',import.meta.url))],{env,stdio:['ignore','pipe','pipe']});let log='',alive=true,stopping=false;const listeners=new Set();
 const isAlive=()=>alive&&child.exitCode===null&&child.signalCode===null;
 const closed=new Promise(resolve=>child.once('exit',(code,signal)=>{alive=false;for(const listener of listeners)listener(new Error(`Owned test server exited (${code??signal})`));resolve();}));
 let buffered='';const ready=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Owned test startup timed out')),15000);child.once('error',e=>{clearTimeout(timer);reject(e);});child.once('exit',(code,signal)=>{clearTimeout(timer);reject(new Error(`Owned test startup exited (${code??signal}): ${log}`));});child.stdout.on('data',b=>{const text=String(b);log+=text;buffered+=text;let i;while((i=buffered.indexOf('\n'))>=0){const line=buffered.slice(0,i);buffered=buffered.slice(i+1);if(line.startsWith('FRONTEND_TEST_READY ')){try{const identity=JSON.parse(line.slice('FRONTEND_TEST_READY '.length));clearTimeout(timer);resolve(identity);}catch(e){clearTimeout(timer);reject(e);}}}});child.stderr.on('data',b=>log+=b);});
 try{
  const reported=await ready;const expected={nonce,mode,database,workspace,pid:child.pid,port:reported.port};assert.ok(!forbidden.has(expected.port));for(const key of Object.keys(expected))assert.equal(reported[key],expected[key],`Wrong child identity: ${key}`);Object.freeze(expected);const origin=`http://127.0.0.1:${expected.port}`;await verifyOwnedTarget(origin,expected,isAlive);
  return {origin,identity:expected,headers:{'X-Frontend-Test-Nonce':nonce},get log(){return log;},async verify(){return verifyOwnedTarget(origin,expected,isAlive);},assertAlive(){assert.ok(isAlive(),'Owned test process exited; writes are forbidden');},bindBrowser(browser){const fail=()=>{if(!stopping)void browser.close();};listeners.add(fail);if(!isAlive())fail();return()=>listeners.delete(fail);},async guardContext(context){assert.ok(isAlive(),'Owned process exited before browser context');await context.route('**/api/**',async route=>{if(!isAlive()){await route.abort();return;}await route.continue({headers:{...route.request().headers(),'X-Frontend-Test-Nonce':nonce}});});},async stop(){stopping=true;if(isAlive())child.kill('SIGTERM');await Promise.race([closed,new Promise(resolve=>setTimeout(()=>{if(isAlive())child.kill('SIGKILL');resolve();},3000))]);}};
 }catch(e){stopping=true;if(isAlive())child.kill('SIGTERM');await Promise.race([closed,new Promise(resolve=>setTimeout(resolve,3000))]);throw e;}
}

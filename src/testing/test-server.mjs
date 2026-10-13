import assert from 'node:assert/strict';
import {createServer} from 'vite';
import react from '@vitejs/plugin-react';
const nonce=process.env.FRONTEND_TEST_NONCE,mode=process.env.FRONTEND_TEST_MODE,workspace=process.env.QUOTE_WORKSPACE_ID;
assert.match(nonce||'',/^[a-f0-9]{64}$/);assert.ok(['real','mock'].includes(mode));assert.ok(workspace?.endsWith('-isolated')&&workspace!=='local');
let database=null,store,config={plugins:[react()]};
if(mode==='real'){
 const url=new URL(process.env.DATABASE_URL);assert.ok(['localhost','127.0.0.1'].includes(url.hostname));assert.match(url.pathname,/^\/frontend_(?:content_)?[a-f0-9]{32}$/);
 config=(await import('../../vite.config.ts')).default;
 const loaded=await import('../../server/store.ts');store=loaded.store;assert.equal(loaded.workspaceId,workspace);database=(await store.pool.query('SELECT current_database() AS database')).rows[0].database;assert.equal(database,url.pathname.slice(1));
}
let identity;
const guard={name:'frontend-owned-test-identity',configureServer(server){server.middlewares.use((req,res,next)=>{
 if(req.url?.split('?')[0]==='/__frontend_test_identity'){if(req.method!=='GET'||req.headers['x-frontend-test-nonce']!==nonce){res.statusCode=403;res.end('Test identity denied');return;}res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');res.end(JSON.stringify(identity));return;}
 if(req.url?.startsWith('/api/')){if(req.headers['x-frontend-test-nonce']!==nonce){res.statusCode=403;res.end('Owned test header required');return;}if(mode==='mock'){res.statusCode=503;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({error:'Mock test server never accesses backend data'}));return;}}
 next();
});}};
const requestedPort=Number(process.env.FRONTEND_TEST_PORT||0);assert.ok(Number.isInteger(requestedPort)&&requestedPort>=0&&!new Set([5173,4173,55432]).has(requestedPort));
const server=await createServer({...config,configFile:false,envFile:false,server:{host:'127.0.0.1',port:requestedPort,strictPort:true},plugins:[guard,...config.plugins]});
await server.listen();const address=server.httpServer.address();assert.ok(address&&typeof address==='object');assert.ok(![5173,4173,55432].includes(address.port));
identity={nonce,mode,database,workspace,pid:process.pid,port:address.port};process.stdout.write(`FRONTEND_TEST_READY ${JSON.stringify(identity)}\n`);
let closing=false;async function close(){if(closing)return;closing=true;await server.close();await store?.pool.end();process.exit(0);}
process.on('SIGTERM',()=>void close());process.on('SIGINT',()=>void close());

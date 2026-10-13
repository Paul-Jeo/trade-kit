import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import {assetsApi} from '../../server/assets-api.ts';
import {authApi} from '../../server/auth.ts';
import {stateApi} from '../../server/state-api.ts';
import {jobsApi} from '../../server/jobs-api.ts';
import {pdfApi} from '../../server/pdf-api.ts';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const connection=new URL(process.env.DATABASE_URL!);
const evidence=process.env.PERSISTENCE_TEST_EVIDENCE!;
const metadata=JSON.parse(readFileSync(`${evidence}/environment.json`,'utf8'));
assert.equal(process.env.PERSISTENCE_TEST_ISOLATED,'yes');
assert.equal(connection.hostname,'127.0.0.1');assert.notEqual(connection.port,'55432');
assert.match(connection.pathname,/^\/(acceptance|trade_kit_restore)_[a-f0-9]{32}$/);
assert.ok(evidence.includes('trade-kit-independent-'));
assert.equal(metadata.nonce,process.env.PERSISTENCE_TEST_RUN_NONCE);assert.ok(metadata.nonce);
const identity={name:'independent-test-identity',configureServer(server:any){server.middlewares.use(async(req:any,res:any,next:any)=>{
 if(req.url!=='/__independent_test_identity')return next();
 const db=new pg.Client({connectionString:connection.toString()});
 try{await db.connect();const row=(await db.query('SELECT current_database() AS database,inet_server_port() AS "dbPort"')).rows[0];
 assert.equal(row.database,connection.pathname.slice(1));assert.equal(row.dbPort,Number(connection.port));
 const port=server.httpServer.address().port;assert.ok(![5173,4173,5197,5199,55432].includes(port));
 res.setHeader('Content-Type','application/json');res.end(JSON.stringify({nonce:metadata.nonce,database:row.database,workspace:process.env.QUOTE_WORKSPACE_ID,pid:process.pid,port}));
 }catch(e){res.statusCode=503;res.end(JSON.stringify({error:'Independent identity unavailable'}));}finally{await db.end();}
 });}};
export default defineConfig({root:fileURLToPath(new URL('../../',import.meta.url)),server:{host:'127.0.0.1',strictPort:true},plugins:[identity,react(),authApi(),assetsApi(),stateApi(),jobsApi(),pdfApi()]});

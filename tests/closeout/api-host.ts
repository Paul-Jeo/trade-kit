// Diagnostic wrapper applies only inside the owned acceptance process.
import {appendFile} from 'node:fs/promises';
import {join} from 'node:path';
import {verifyDatabase} from '../persistence/isolation.mjs';
await verifyDatabase();
const {store}=await import('../../server/store.ts');
const connect=store.pool.connect.bind(store.pool);
function log(error:Error){void appendFile(join(process.env.PERSISTENCE_TEST_EVIDENCE!,'pool-errors.jsonl'),JSON.stringify({at:new Date().toISOString(),name:error.name,message:error.message})+'\n');}
(store.pool as any).connect=function(callback:any){
 if(callback)return connect((error,client,release)=>{if(error)log(error);callback(error,client,release);});
 return connect().catch((error:Error)=>{log(error);throw error;});
};
await import('../release/api-host.ts');

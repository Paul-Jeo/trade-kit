import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const forbiddenPorts=new Set(['5173','4173','5197','5199','55432']);
export async function verifyTarget(origin){
 const root=process.env.PERSISTENCE_TEST_EVIDENCE;
 assert.equal(process.env.PERSISTENCE_TEST_ISOLATED,'yes');assert.ok(root?.includes('trade-kit-independent-'));
 const url=new URL(origin);assert.equal(url.hostname,'127.0.0.1');assert.equal(url.protocol,'http:');assert.ok(!forbiddenPorts.has(url.port),'Business/default ports are forbidden');
 const expected=JSON.parse(await readFile(`${root}/targets.json`,'utf8')).find(t=>t.origin===origin);assert.ok(expected,'Target was not created by this launcher');
 assert.match(expected.database,/^(acceptance|trade_kit_restore)_[a-f0-9]{32}$/);assert.equal(expected.nonce,process.env.PERSISTENCE_TEST_RUN_NONCE);assert.ok(expected.nonce);
 const response=await fetch(`${origin}/__independent_test_identity`,{signal:AbortSignal.timeout(3000)});assert.equal(response.status,200,'Test-only identity endpoint is required');const identity=await response.json();
 for(const key of ['nonce','database','workspace','pid','port'])assert.equal(identity[key],expected[key],`Identity mismatch: ${key}`);
 return identity;
}
export async function verifyDatabase(){
 const root=process.env.PERSISTENCE_TEST_EVIDENCE;const url=new URL(process.env.DATABASE_URL);assert.equal(url.hostname,'127.0.0.1');assert.notEqual(url.port,'55432');assert.match(url.pathname,/^\/acceptance_[a-f0-9]{32}$/);
 const metadata=JSON.parse(await readFile(`${root}/environment.json`,'utf8'));assert.equal(metadata.dbName,url.pathname.slice(1));assert.equal(metadata.nonce,process.env.PERSISTENCE_TEST_RUN_NONCE);
 return metadata;
}

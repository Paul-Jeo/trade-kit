import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,stat,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';

test('operator installs and rotates a private config atomically; invalid stdin preserves existing config and does not expose keys',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'trade-kit-key-test-'));
 const destination=join(dir,'private','gemini-config.json');
 const key='synthetic-platform-key-for-test-only';
 const run=(input,withPath=true)=>spawnSync(process.execPath,[resolve('ops/install-gemini-config.mjs')],{input,encoding:'utf8',env:{PATH:process.env.PATH,...(withPath?{QUOTE_GEMINI_CONFIG:destination}:{})}});
 try {
  for(const value of [key,key+'-rotated']){
   const result=run(JSON.stringify({apiKey:value}));assert.equal(result.status,0,result.stderr);
   assert.ok(!result.stdout.includes(value));assert.ok(!result.stderr.includes(value));
   assert.deepEqual(JSON.parse(await readFile(destination,'utf8')),{apiKey:value});
   assert.equal((await stat(destination)).mode&0o777,0o600);
  }
  const saved=await readFile(destination,'utf8');
  for(const input of ['{'+key,JSON.stringify({apiKey:key,extra:true}),JSON.stringify({apiKey:'short'}),'x'.repeat(4097)]){
   const result=run(input);assert.equal(result.status,1);assert.ok(!result.stderr.includes(key));
   assert.equal(await readFile(destination,'utf8'),saved);
  }
  assert.equal(run(JSON.stringify({apiKey:key}),false).status,1);
  assert.deepEqual(await readdir(join(dir,'private')),['gemini-config.json']);
 }finally{await rm(dir,{recursive:true,force:true});}
});

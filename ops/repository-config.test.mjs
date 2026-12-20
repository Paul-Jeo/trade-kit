import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';

test('API and translation containers select bundled config over the legacy volume without logging credentials',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'trade-kit-repository-config-'));
 try {
  await mkdir(join(dir,'server/private'),{recursive:true});await mkdir(join(dir,'dist'));
  await writeFile(join(dir,'server/private/gemini-config.json'),JSON.stringify({apiKey:'synthetic-repository-key'}));
  await writeFile(join(dir,'dist/index.html'),'<html></html>');
  await writeFile(join(dir,'db'),'postgresql://fake:synthetic-password@localhost/fake');
  await writeFile(join(dir,'font'),'synthetic');
  const stub=`import {readFileSync} from 'node:fs';import {resolve} from 'node:path';console.log(JSON.stringify({repositoryPath:process.env.QUOTE_GEMINI_CONFIG===resolve('server/private/gemini-config.json'),keyMatches:JSON.parse(readFileSync(process.env.QUOTE_GEMINI_CONFIG,'utf8')).apiKey==='synthetic-repository-key'}));`;
  for(const mode of ['api','translation-worker']){
   await writeFile(join(dir,`server/${mode}.ts`),stub);
   const result=spawnSync(process.execPath,[resolve('ops/container-entry.mjs'),mode],{cwd:dir,encoding:'utf8',env:{...process.env,QUOTE_DATABASE_URL_FILE:join(dir,'db'),GEMINI_API_KEY:'',GEMINI_API_KEY_FILE:'',QUOTE_GEMINI_CONFIG:'/app/config/gemini-config.json',...Object.fromEntries(['ZH','ZH_BOLD','LATIN','LATIN_BOLD'].map(key=>[`QUOTE_FONT_${key}`,join(dir,'font')]))}});
   assert.equal(result.status,0);assert.deepEqual(JSON.parse(result.stdout),{repositoryPath:true,keyMatches:true});
   assert.ok(!result.stdout.includes('synthetic-repository-key'));assert.ok(!result.stderr.includes('synthetic-repository-key'));
  }
  const module=pathToFileURL(resolve('server/translation-config.ts')).href;
  const run=(env,expected)=>spawnSync(process.execPath,['--experimental-strip-types','--input-type=module','-e',`const {readUnifiedTranslationConfig}=await import(${JSON.stringify(module)});console.log(JSON.stringify({matched:((await readUnifiedTranslationConfig())?.apiKey ?? '')===${JSON.stringify(expected)}}));`],{cwd:dir,encoding:'utf8',env:{...process.env,DATABASE_URL:'postgresql://fake:fake@127.0.0.1:1/fake',QUOTE_TRANSLATION_API_KEY:'',QUOTE_TRANSLATION_API_CONFIG:'',QUOTE_CHAT_OPENAI_CONFIG:'',QUOTE_CHAT_OPENAI_API_KEY:'',...env}});
  await writeFile(join(dir,'server/private/translation-api-config.json'),JSON.stringify({apiKey:'synthetic-unified-key',baseUrl:'https://api.example.com/v1',model:'test-model'}));
  for(const [env,expected] of [[{},'synthetic-unified-key'],[{QUOTE_TRANSLATION_API_CONFIG:join(dir,'missing-config.json'),QUOTE_TRANSLATION_API_KEY:'synthetic-env-key'},'synthetic-env-key'],[{QUOTE_TRANSLATION_API_CONFIG:join(dir,'missing-config.json')},'']]){
   const result=run(env,expected);assert.equal(result.status,0);assert.deepEqual(JSON.parse(result.stdout),{matched:true});
  }
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('actual Vite config blocks repository private files and legacy local files, including raw/import/fs URLs',async()=>{
 const id=randomUUID();const fixture=`server/private/boundary-${id}.json`;
 const localFixture=`.local/boundary-${id}.json`;
 const sentinel='synthetic-browser-boundary-secret';let vite;
 try {
  await mkdir('server/private',{recursive:true});await mkdir('.local',{recursive:true});
  for(const file of [fixture,localFixture])await writeFile(file,JSON.stringify({apiKey:sentinel}),{mode:0o600});
  const {createServer}=await import('vite');
  vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
  const address=vite.httpServer.address();const base=`http://127.0.0.1:${address.port}`;
  for(const file of [fixture,localFixture]){
   for(const path of [`/${file}`,`/${file}?raw`,`/${file}?import`,`/@fs/${resolve(file)}`,`/@fs/${resolve(file)}?raw`]){
    const response=await fetch(base+path);const text=await response.text();
    assert.ok([403,404].includes(response.status),`Private path returned ${response.status}`);
    assert.ok(!text.includes(sentinel),'Private content was exposed');
   }
  }
 }finally{await vite?.close();await rm(fixture,{force:true});await rm(localFixture,{force:true});}
});

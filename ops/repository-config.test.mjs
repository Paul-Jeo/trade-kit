import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';

test('desktop releases upload directly to a draft and verify all platforms before publishing', async () => {
  const workflow = await readFile('.github/workflows/release.yml', 'utf8');
  const [prepare, build, publish] = ['prepare-release', 'build-installers', 'publish-release'].map(job =>
    workflow.split('\n  ' + job + ':')[1]?.split(/\n  \S/)[0] ?? '');
  assert.match(prepare, /gh release create "\$TAG" --draft/);
  assert.match(build, /if: startsWith\(github.ref, 'refs\/tags\/v'\).*inputs.tag != ''[\s\S]*gh release upload "\$TAG" desktop\/release\/out\/\* --clobber/);
  assert.match(build, /for attempt in 1 2 3; do[\s\S]*electron-builder .*--mac[\s\S]*hdiutil detach -force/);
  assert.equal(workflow.match(/actions\/upload-artifact/g)?.length, 1);
  const artifact = build.split(/\n      - /).find(step => step.includes('actions/upload-artifact'));
  assert.match(artifact, /if: needs\.prepare-release\.result == 'skipped' && github\.event_name == 'workflow_dispatch' && inputs\.tag == ''\s*$/m);
  assert.match(artifact, /retention-days: 3\s*$/m);
  assert.doesNotMatch(workflow, /actions\/download-artifact/);
  const [verify, after] = publish.split('gh release edit "$TAG" --draft=false');
  assert.ok(after !== undefined);
  assert.match(verify, /gh release view "\$TAG" --json assets/);
  for (const platform of ['win-x64', 'mac-arm64', 'mac-x64']) {
    assert.ok(verify.includes('Vela-*-' + platform + (platform === 'win-x64' ? '.exe' : '.dmg')));
    assert.ok(verify.includes('SHA256SUMS-' + platform + '.txt'));
  }
  assert.match(verify, /gh release upload "\$TAG" release-sums\/SHA256SUMS.txt/);
});

test('API and translation worker share a writable config volume with a read-only root', async () => {
  const compose = await readFile('compose.yaml', 'utf8');
  assert.match(compose, /QUOTE_TRANSLATION_API_CONFIG: \/app\/config\/translation-api-config.json/);
  for (const service of ['api', 'translation-worker']) {
    const block = compose.split(`\n  ${service}:`)[1].split('\n\n')[0];
    assert.match(block, /\*gemini-environment/);
    assert.match(block, /- gemini_config:\/app\/config\s/);
  }
  assert.match(await readFile('ops/deploy/backup.sh', 'utf8'), /--chat-media-root \/app\/chat-media/);
  assert.doesNotMatch(await readFile('Dockerfile', 'utf8'), /server\/private/);
  const dir = await mkdtemp(join(tmpdir(), 'vela-translation-'));
  try {
    await mkdir(join(dir, 'server/private'), {recursive:true});
    await mkdir(join(dir, 'dist'));
    await writeFile(join(dir, 'dist/index.html'), '<html></html>');
    await writeFile(join(dir, 'db'), 'postgresql://fake:synthetic-password@localhost/fake');
    await writeFile(join(dir, 'font'), 'synthetic');
    const module = pathToFileURL(resolve('server/translation-config.ts')).href;
    const config = join(dir, 'config/translation-api-config.json');
    for (const path of ['', config]) {
      for (const mode of ['api', 'translation-worker']) {
        const stub = `
          import {saveUnifiedTranslationConfig,readUnifiedTranslationConfig} from ${JSON.stringify(module)};
          const path = process.env.QUOTE_TRANSLATION_API_CONFIG;
          if (path === ${JSON.stringify(config)} && '${mode}' === 'api')
            await saveUnifiedTranslationConfig({apiKey:'synthetic-shared', baseUrl:'https://api.example.com', model:'example'});
          const visible = path === ${JSON.stringify(config)} && (await readUnifiedTranslationConfig())?.apiKey === 'synthetic-shared';
          console.log(JSON.stringify({path, visible}));`;
        await writeFile(join(dir, `server/${mode}.ts`), stub);
        const result = spawnSync(process.execPath, [resolve('ops/container-entry.mjs'), mode], {
          cwd: dir, encoding: 'utf8', env: {
            ...process.env, QUOTE_DATABASE_URL_FILE: join(dir, 'db'), GEMINI_API_KEY: '', GEMINI_API_KEY_FILE: '',
            QUOTE_TRANSLATION_API_CONFIG: path, QUOTE_TRANSLATION_API_KEY: '', QUOTE_CHAT_OPENAI_API_KEY: '', QUOTE_CHAT_OPENAI_CONFIG: '',
            ...Object.fromEntries(['ZH','ZH_BOLD','LATIN','LATIN_BOLD'].map(key => [`QUOTE_FONT_${key}`, join(dir,'font')])),
          },
        });
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(JSON.parse(result.stdout), {path: path || '/app/config/translation-api-config.json', visible: !!path});
        assert.doesNotMatch(result.stdout + result.stderr, /synthetic-shared|synthetic-password/);
      }
    }
  const run=(env,expected)=>spawnSync(process.execPath,['--experimental-strip-types','--input-type=module','-e',`const {readUnifiedTranslationConfig}=await import(${JSON.stringify(module)});console.log(JSON.stringify({matched:((await readUnifiedTranslationConfig())?.apiKey ?? '')===${JSON.stringify(expected)}}));`],{cwd:dir,encoding:'utf8',env:{...process.env,DATABASE_URL:'postgresql://fake:fake@127.0.0.1:1/fake',QUOTE_TRANSLATION_API_KEY:'',QUOTE_TRANSLATION_API_CONFIG:'',QUOTE_CHAT_OPENAI_CONFIG:'',QUOTE_CHAT_OPENAI_API_KEY:'',...env}});
  await writeFile(join(dir,'server/private/translation-api-config.json'),JSON.stringify({apiKey:'synthetic-unified-key',baseUrl:'https://api.example.com/v1',model:'test-model'}));
  for(const [env,expected] of [[{},'synthetic-unified-key'],[{QUOTE_TRANSLATION_API_CONFIG:join(dir,'missing-config.json'),QUOTE_TRANSLATION_API_KEY:'synthetic-env-key'},'synthetic-env-key'],[{QUOTE_TRANSLATION_API_CONFIG:join(dir,'missing-config.json')},'']]){
   const result=run(env,expected);assert.equal(result.status,0);assert.deepEqual(JSON.parse(result.stdout),{matched:true});
  }
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('worker fatal errors log only the category and exit with failure', () => {
  for (const [worker, event] of [['worker', 'pdf-worker-error'], ['translation-worker', 'translation-worker-error']]) {
    for (const stage of ['uncaughtException', 'unhandledRejection']) {
      const script = `
        const timer = setInterval(() => {
          if (!process.listenerCount('${stage}')) return;
          clearInterval(timer);
          const error = new TypeError('synthetic-private-value');
          if ('${stage}' === 'uncaughtException') throw error;
          Promise.reject(error);
        }, 20);
        await import('./server/${worker}.ts');`;
      const result = spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', script], {
        encoding: 'utf8', timeout: 12000, env: {...process.env, DATABASE_URL: 'postgresql://fake@127.0.0.1:1/isolated'},
      });
      assert.equal(result.status, 1, result.stderr);
      assert.doesNotMatch(result.stderr, /synthetic-private-value/);
      assert.ok(result.stderr.includes(JSON.stringify({event,stage,category:'TypeError'})), result.stderr);
    }
  }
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

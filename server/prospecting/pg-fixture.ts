import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

export async function isolatedPg(t: TestContext, pgBin: string) {
  const root = await mkdtemp(join(tmpdir(),'trade-prospect-'));
  const cluster = join(root,'pg');
  const env = {...process.env};
  const control = (...args:string[]) => execFileSync(join(pgBin,'pg_ctl'),['-D',cluster,...args],{stdio:'ignore',windowsHide:true});
  let started = false;
  t.after(async () => {
    if (started) control('-m','fast','-w','stop');
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env,env);
    await rm(root,{recursive:true,force:true,maxRetries:5});
  });
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0,'127.0.0.1',resolve));
  const address = socket.address();
  assert.ok(address && typeof address !== 'string');
  await new Promise<void>(resolve => socket.close(() => resolve()));
  execFileSync(join(pgBin,'initdb'),['-D',cluster,'-U','tester','--locale=C','-A','trust','-E','UTF8'],{stdio:'ignore',windowsHide:true});
  control('-l',join(root,'pg.log'),'-o',`-h 127.0.0.1 -p ${address.port}`,'-w','start');
  started = true;
  Object.assign(process.env,{DATABASE_URL:`postgresql://tester@127.0.0.1:${address.port}/postgres`,
    QUOTE_OPEN_ACCESS:'0',QUOTE_WORKSPACE_ID:'test',QUOTE_PUBLIC_ORIGIN:'',VELA_STANDALONE:'0',QUOTE_STANDALONE:'0'});
}

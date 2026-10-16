// Run the isolated workbench through the same supervisor as normal development.
// Configuration contains local paths/ports only; credentials stay server-side.
import {readFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {resolve} from 'node:path';

const config=JSON.parse(await readFile(process.argv[2] || '.local/workbench-preview/environment.json','utf8'));
if(!Number.isInteger(config.httpPort)||!Number.isInteger(config.dbPort)||!config.database||!config.workspace)throw new Error('本地工作台配置不完整');
const env={...process.env,
 DATABASE_URL:`postgresql://127.0.0.1:${config.dbPort}/${encodeURIComponent(config.database)}`,
 QUOTE_WORKSPACE_ID:config.workspace,
 QUOTE_PDF_ROOT:config.pdfRoot || '.local/workbench-preview/pdf',
 QUOTE_ASSET_ROOT:config.assetRoot || '.local/workbench-preview/assets',
 QUOTE_GEMINI_CONFIG:process.env.QUOTE_GEMINI_CONFIG || resolve('server/private/gemini-config.json'),
};
const child=spawn(process.execPath,['--experimental-strip-types','server/dev.ts','--port',String(config.httpPort),'--strictPort'],{env,stdio:'inherit'});
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>child.kill(signal));
child.on('error',()=>{process.stderr.write('本地工作台启动失败。\n');process.exitCode=1;});
child.on('exit',code=>{process.exitCode=code ?? 1;});

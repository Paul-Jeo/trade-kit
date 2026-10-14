// Server operator only. Accept JSON on stdin, never in command-line arguments.
import {mkdir,open,rename,unlink} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';

let temporary;
try {
  if(!process.env.QUOTE_GEMINI_CONFIG)throw new Error('missing destination');
  let size=0;const chunks=[];
  for await(const chunk of process.stdin){
    size+=chunk.length;if(size>4096)throw new Error('oversized config');
    chunks.push(chunk);
  }
  const config=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!config||typeof config!=='object'||Array.isArray(config)||Object.keys(config).length!==1||
    typeof config.apiKey!=='string'||config.apiKey.length<20||config.apiKey.length>300||/\s/.test(config.apiKey))throw new Error('invalid config');
  const destination=resolve(process.env.QUOTE_GEMINI_CONFIG);
  await mkdir(dirname(destination),{recursive:true,mode:0o700});
  temporary=destination+'.'+randomUUID()+'.tmp';
  const file=await open(temporary,'wx',0o600);
  try {await file.writeFile(JSON.stringify({apiKey:config.apiKey})+'\n');await file.sync();}finally{await file.close();}
  await rename(temporary,destination);temporary=undefined;
  process.stdout.write('Platform translation configuration installed.\n');
} catch {
  if(temporary)await unlink(temporary).catch(()=>{});
  process.stderr.write('Configuration installation failed. Check the JSON input, destination and permissions.\n');
  process.exitCode=1;
}

import { claimLocalization,runLocalization,failLocalization } from './localization-service.ts';
import { store } from './store.ts';
let stopped=false;let active:AbortController|undefined;
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{stopped=true;active?.abort();});
while(!stopped){
 try{const job=await claimLocalization();if(job){active=new AbortController();try{await runLocalization(job,active.signal);}catch(e){await failLocalization(job,e);}finally{active=undefined;}continue;}}
 catch{process.stderr.write('Translation worker: database unavailable\n');}
 await new Promise(r=>setTimeout(r,500));
}
await store.close();

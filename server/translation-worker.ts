import { claimLocalization, runLocalization, failLocalization, releaseLocalization } from './localization-service.ts';
import { store } from './store.ts';
let stopped=false;let active:AbortController|undefined;
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{stopped=true;active?.abort();});
function logFailure(stage: string, error: unknown) {
  process.stderr.write(JSON.stringify({
    event: 'translation-worker-error', stage, category: error instanceof Error ? error.constructor.name : 'unknown',
  }) + '\n');
}
while (!stopped) {
  let stage = 'claim';
  try {
    const job = await claimLocalization();
    if (stopped) {
      stage = 'release';
      if (job) await releaseLocalization(job);
      break;
    }
    if (job) {
      active = new AbortController();
      try {
        await runLocalization(job, active.signal);
      } catch (error) {
        logFailure('translate', error);
        stage = 'fail';
        await failLocalization(job, error);
      } finally {
        active = undefined;
      }
      continue;
    }
  } catch (error) {
    logFailure(stage, error);
  }
  await new Promise(r => setTimeout(r, 500));
}
await store.close();

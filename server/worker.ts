import { claim, heartbeat, failJob, heartbeatMs, releaseClaimedJob } from "./jobs.ts";
import { render } from "./render-service.ts";
import { store } from "./store.ts";
let stopped = false;
let active: AbortController | undefined;
function logFailure(stage: string, error: unknown) {
  process.stderr.write(JSON.stringify({
    event: "pdf-worker-error", stage, category: error instanceof Error ? error.constructor.name : "unknown",
  }) + "\n");
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    stopped = true;
    active?.abort();
  });
for (const stage of ["unhandledRejection", "uncaughtException"] as const) {
  process.once(stage, (error: unknown) => {
    logFailure(stage, error);
    process.exitCode = 1;
    stopped = true;
    setTimeout(() => process.exit(1), 5000).unref();
    active?.abort();
  });
}
while (!stopped) {
  let stage = "claim";
  try {
    const j = await claim();
    if (stopped) {
      stage = "release";
      if (j) await releaseClaimedJob(j.id, j.token);
      break;
    }
    if (!j) {
      await new Promise((ok) =>
        setTimeout(
          ok,
          Math.max(50, Number(process.env.QUOTE_JOB_POLL_MS) || 500),
        ),
      );
      continue;
    }
    active = new AbortController();
    let renewing = false;
    const controller = active;
    const timer = setInterval(async () => {
      if (renewing) return;
      renewing = true;
      try {
        if (!(await heartbeat(j.id, j.token))) controller.abort();
      } catch (error) {
        logFailure("heartbeat", error);
        controller.abort();
      } finally {
        renewing = false;
      }
    }, heartbeatMs);
    try {
      await render(
        j.quote,
        j.cache_key,
        j.renderer_hash,
        { id: j.id, token: j.token },
        controller.signal,
        j.localization,
        j.view || undefined,
        j.sealHash,
      );
    } catch (e) {
      if (!stopped) {
        logFailure("render", e);
        stage = "fail";
        await failJob(j.id, j.token, e);
      }
    } finally {
      clearInterval(timer);
      active = undefined;
    }
  } catch (e) {
    logFailure(stage, e);
    await new Promise((ok) => setTimeout(ok, 1000));
  }
}
await store.close();

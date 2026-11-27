import { claim, heartbeat, failJob, heartbeatMs } from "./jobs.ts";
import { render } from "./render-service.ts";
import { store } from "./store.ts";
let stopped = false;
let active: AbortController | undefined;
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    stopped = true;
    active?.abort();
  });
while (!stopped) {
  try {
    const j = await claim();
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
      } catch {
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
      if (!stopped)
        await failJob(
          j.id,
          j.token,
          e instanceof Error ? e.message : "PDF 生成失败",
        );
    } finally {
      clearInterval(timer);
      active = undefined;
    }
  } catch (e) {
    process.stderr.write(
      `Worker: ${e instanceof Error ? e.message : "数据库不可用"}\n`,
    );
    await new Promise((ok) => setTimeout(ok, 1000));
  }
}
await store.close();

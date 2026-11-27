import type { Localization } from "../src/localization.ts";
import { phase5 } from "../src/features.ts";
import { randomUUID } from "node:crypto";
import { store, workspaceId } from "./store.ts";
import { ApiError } from "./validation.ts";
import { cacheKey, rendererFingerprint } from "./render-service.ts";
import type { DocType, Quote } from "../src/domain.ts";
const configuredLease = Number(process.env.QUOTE_JOB_LEASE_SECONDS);
export const leaseSeconds =
  Number.isFinite(configuredLease) && configuredLease > 0
    ? Math.max(3, Math.min(300, configuredLease))
    : 90;
const configuredHeartbeat = Number(process.env.QUOTE_JOB_HEARTBEAT_MS);
export const heartbeatMs = Math.max(
  250,
  Math.min(
    Number.isFinite(configuredHeartbeat) && configuredHeartbeat > 0
      ? configuredHeartbeat
      : 5000,
    (leaseSeconds * 1000) / 3,
  ),
);
export async function enqueue(q: Quote, role: string, localization?: Localization, view?: DocType) {
  const fingerprint = await rendererFingerprint(q, view);
  const key = cacheKey(q, fingerprint, localization, view);
  await store.migrate();
  return store.transaction(async (c) => {
    await store.freeze(c, q, role);
    const cached = await c.query(
      "SELECT manifest FROM pdf_exports WHERE workspace_id=$1 AND cache_key=$2",
      [workspaceId, key],
    );
    if (cached.rowCount) return { result: cached.rows[0].manifest };
    await c.query(
      "INSERT INTO pdf_jobs(id,workspace_id,cache_key,quote_id,revision,quote,renderer_hash,status,localization,view) VALUES($1,$2,$3,$4,$5,$6,$7,'queued',$8,$9) ON CONFLICT DO NOTHING",
      [randomUUID(), workspaceId, key, q.id, q.revision, q, fingerprint, localization || null, view || null],
    );
    const r = await c.query(
      "SELECT id,status,attempts,cycle_attempts FROM pdf_jobs WHERE workspace_id=$1 AND cache_key=$2 FOR UPDATE",
      [workspaceId, key],
    );
    const j = r.rows[0];
    if (j.status === "failed") {
      if (j.cycle_attempts >= 3)
        throw new ApiError(409, "本周期已尝试3次，请使用任务重试接口");
      await c.query(
        "UPDATE pdf_jobs SET status='queued',error=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",
        [j.id],
      );
      j.status = "queued";
    }
    return { jobId: j.id, status: j.status };
  });
}
export async function jobState(id: string) {
  await store.migrate();
  const r = await store.pool.query(
    'SELECT id AS "jobId",status,attempts,cycle_attempts AS "cycleAttempts",created_at AS "createdAt",updated_at AS "updatedAt",result,error FROM pdf_jobs WHERE workspace_id=$1 AND id=$2',
    [workspaceId, id],
  );
  if (!r.rowCount) throw new ApiError(404, "任务不存在");
  return r.rows[0];
}
export async function claim() {
  await store.migrate();
  return store.transaction(async (c) => {
    const exhausted = await c.query(
      "UPDATE pdf_jobs SET status='failed',error='Worker 中断次数已达3次',lease_token=NULL,lease_until=NULL,updated_at=now() WHERE workspace_id=$1 AND status='running' AND lease_until<now() AND cycle_attempts>=3 RETURNING id",
      [workspaceId],
    );
    for (const row of exhausted.rows)
      await c.query(
        "INSERT INTO pdf_job_events(job_id,event,detail) VALUES($1,'failed','expired lease retry cycle exhausted')",
        [row.id],
      );
    const r = await c.query(
      "SELECT * FROM pdf_jobs WHERE workspace_id=$1 AND cycle_attempts<3 AND (status='queued' OR (status='running' AND lease_until<now())) ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1",
      [workspaceId],
    );
    if (!r.rowCount) return null;
    const token = randomUUID();
    const j = r.rows[0];
    await c.query(
      "UPDATE pdf_jobs SET status='running',attempts=attempts+1,cycle_attempts=cycle_attempts+1,lease_token=$2,lease_until=now()+($3*interval '1 second'),updated_at=now() WHERE id=$1",
      [j.id, token, leaseSeconds],
    );
    await c.query(
      "INSERT INTO pdf_job_events(job_id,event,detail) VALUES($1,'claimed',$2)",
      [
        j.id,
        j.status === "running" ? "expired lease recovery" : "queued claim",
      ],
    );
    return { ...j, token, attempts: j.attempts + 1 };
  });
}
export async function heartbeat(id: string, token: string) {
  const r = await store.pool.query(
    "UPDATE pdf_jobs SET lease_until=now()+($3*interval '1 second'),updated_at=now() WHERE id=$1 AND workspace_id=$4 AND lease_token=$2 AND status='running' AND lease_until>now()",
    [id, token, leaseSeconds, workspaceId],
  );
  return Boolean(r.rowCount);
}
export async function failJob(id: string, token: string, error: string) {
  await store.transaction(async (c) => {
    const r = await c.query(
      "UPDATE pdf_jobs SET status='failed',error=$3,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND workspace_id=$4 AND lease_token=$2 AND status='running' AND lease_until>now()",
      [id, token, error.slice(0, 2000), workspaceId],
    );
    if (r.rowCount)
      await c.query(
        "INSERT INTO pdf_job_events(job_id,event,detail) VALUES($1,'failed',$2)",
        [id, error.slice(0, 2000)],
      );
  });
}

export async function retryJob(id: string, role: string) {
  const j = await jobState(id);
  if (j.status === "succeeded") return { result: j.result };
  const row = await store.pool.query(
    "SELECT quote,renderer_hash,localization,view FROM pdf_jobs WHERE id=$1 AND workspace_id=$2",
    [id, workspaceId],
  );
  if (!phase5.enabled && row.rows[0].view === "contract" && (row.rows[0].localization?.language ?? "vi") !== "vi")
    throw new ApiError(400, "合同目前只有中文越南文对照版");
  const fingerprint = await rendererFingerprint(row.rows[0].quote, row.rows[0].view || undefined);
  if (fingerprint !== row.rows[0].renderer_hash)
    return enqueue(row.rows[0].quote, role, row.rows[0].localization, row.rows[0].view || undefined);
  return store.transaction(async (c) => {
    const locked = await c.query(
      "SELECT status,result FROM pdf_jobs WHERE id=$1 AND workspace_id=$2 FOR UPDATE",
      [id, workspaceId],
    );
    const current = locked.rows[0];
    if (current.status === "succeeded") return { result: current.result };
    if (current.status !== "failed")
      return { jobId: id, status: current.status };
    await c.query(
      "INSERT INTO pdf_job_events(job_id,event,detail) VALUES($1,'manual_retry','new retry cycle')",
      [id],
    );
    await c.query(
      "UPDATE pdf_jobs SET status='queued',cycle_attempts=0,error=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",
      [id],
    );
    return { jobId: id, status: "queued" };
  });
}

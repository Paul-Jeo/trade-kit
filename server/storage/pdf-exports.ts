import type pg from "pg";
import type { Quote } from "../../src/domain.ts";
import { ApiError } from "../api-error.ts";
import type { Store } from "../store.ts";

export async function cached(db: Pick<pg.PoolClient, "query">, workspaceId: string, key: string) {
  const r = await db.query(
    "SELECT manifest FROM pdf_exports WHERE workspace_id=$1 AND cache_key=$2",
    [workspaceId, key],
  );
  return r.rows[0]?.manifest;
}

export async function register(
  store: Pick<Store, "freeze" | "images">,
  c: pg.PoolClient,
  workspaceId: string,
  key: string,
  q: Quote,
  manifest: { id: string },
  files: Record<string, Buffer>,
  role: string,
  job?: { id: string; token: string },
) {
  if (job) {
    const owned = await c.query(
      "SELECT id FROM pdf_jobs WHERE id=$1 AND workspace_id=$2 AND lease_token=$3 AND status='running' AND lease_until>now() FOR UPDATE",
      [job.id, workspaceId, job.token],
    );
    if (!owned.rowCount) throw new ApiError(409, "任务租约已失效");
  }
  await store.freeze(c, q, role);
  await store.images(c, q);
  const r = await c.query(
    "INSERT INTO pdf_exports(workspace_id,cache_key,id,quote_id,revision,manifest) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id",
    [workspaceId, key, manifest.id, q.id, q.revision, manifest],
  );
  if (r.rowCount)
    for (const [name, bytes] of Object.entries(files))
      await c.query("INSERT INTO pdf_files VALUES($1,$2,$3)", [
        manifest.id,
        name,
        bytes,
      ]);
  const result = await c.query(
    "SELECT manifest FROM pdf_exports WHERE workspace_id=$1 AND cache_key=$2",
    [workspaceId, key],
  );
  if (job) {
    await c.query(
      "INSERT INTO pdf_job_events(job_id,event,detail) VALUES($1,'succeeded','export committed')",
      [job.id],
    );
    await c.query(
      "UPDATE pdf_jobs SET status='succeeded',result=$2,error=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",
      [job.id, result.rows[0].manifest],
    );
  }
  return result.rows[0].manifest;
}

export async function exports(db: Pick<pg.PoolClient, "query">, workspaceId: string, id: string) {
  const r = await db.query(
    "SELECT manifest FROM pdf_exports WHERE workspace_id=$1 AND quote_id=$2 ORDER BY created_at DESC",
    [workspaceId, id],
  );
  return r.rows.map((r) => r.manifest);
}

export async function exportById(db: Pick<pg.PoolClient, "query">, workspaceId: string, id: string) {
  const r = await db.query(
    "SELECT manifest FROM pdf_exports WHERE workspace_id=$1 AND id=$2",
    [workspaceId, id],
  );
  return r.rows[0]?.manifest;
}

export async function file(db: Pick<pg.PoolClient, "query">, workspaceId: string, id: string, name: string): Promise<Buffer | undefined> {
  const r = await db.query<{ bytes: Buffer }>(
    "SELECT f.bytes FROM pdf_files f JOIN pdf_exports e ON e.id=f.export_id WHERE e.workspace_id=$1 AND e.id=$2 AND f.name=$3",
    [workspaceId, id, name],
  );
  return r.rows[0]?.bytes;
}

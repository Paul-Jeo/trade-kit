import pg from "pg";
import { readFile } from "node:fs/promises";
import type { Data, Quote, Template } from "../src/domain.ts";
import type { GlossaryData } from "../src/glossary.ts";
import { collectImages } from "./images.ts";
import { persistImage } from "./asset-store.ts";
import { ApiError } from "./api-error.ts";
import { validateQuoteData } from "./validation.ts";
import { hash, quoteHash } from "./storage/quote-content.ts";
import { prepareWorkspaceSave } from "./storage/workspace.ts";
import * as quotes from "./storage/quotes.ts";
import * as pdfExports from "./storage/pdf-exports.ts";

export { hash, quoteHash };

export const workspaceId = process.env.QUOTE_WORKSPACE_ID || "local";

function poolSize() {
  const value = process.env.QUOTE_PG_POOL_MAX ?? "";
  return /^[1-9]\d?$/.test(value) && Number(value) <= 20 ? Number(value) : 5;
}

const selectGlossary = "SELECT data->'glossary' AS glossary,data->'glossaryRevision' AS \"glossaryRevision\" FROM workspace_state WHERE workspace_id=$1";
export class Store {
  pool: pg.Pool;
  ready?: Promise<void>;
  constructor(
    url = process.env.DATABASE_URL || "postgresql://localhost:55432/trade_kit",
  ) {
    this.pool = new pg.Pool({
      connectionString: url,
      connectionTimeoutMillis: 3000,
      max: poolSize(),
    });
    this.pool.on("error", () => {
      /* A disconnected idle client is evicted; the next request reconnects. */
    });
  }
  async migrate() {
    if (!this.ready)
      this.ready = this.transaction(async (c) => {
        await c.query("SELECT pg_advisory_xact_lock(74319321)");
        await c.query(
          await readFile(new URL("./migrations.sql", import.meta.url), "utf8"),
        );
      }).catch((e) => {
        this.ready = undefined;
        throw e;
      });
    await this.ready;
  }
  async transaction<T>(fn: (c: pg.PoolClient) => Promise<T>, timeouts?: { lockMs: number; statementMs: number }): Promise<T> {
    const c = await this.pool.connect();
    let destroy = false;
    try {
      await c.query("BEGIN");
      if (timeouts) await c.query(
        "SELECT set_config('lock_timeout',$1,true),set_config('statement_timeout',$2,true)",
        [timeouts.lockMs + "ms", timeouts.statementMs + "ms"],
      );
      const result = await fn(c);
      await c.query("COMMIT");
      return result;
    } catch (e) {
      try {
        await c.query("ROLLBACK");
      } catch {
        destroy = true;
      }
      throw e;
    } finally {
      c.release(destroy);
    }
  }
  async state() {
    await this.migrate();
    // One statement gives metadata and current quote revisions the same MVCC snapshot.
    const r = await this.pool.query(
      `SELECT w.revision, CASE WHEN w.data IS NULL THEN NULL ELSE
         jsonb_set(w.data, '{quotes}', COALESCE((
           SELECT jsonb_agg(COALESCE((r.data-'updated'-'previewRevision')||h.metadata,item.value) ORDER BY item.ordinality)
           FROM jsonb_array_elements(w.data->'quotes') WITH ORDINALITY item(value,ordinality)
           LEFT JOIN quote_heads h ON h.workspace_id=w.workspace_id AND h.quote_id=item.value->>'id'
           LEFT JOIN quote_revisions r ON r.workspace_id=h.workspace_id AND r.quote_id=h.quote_id AND r.revision=h.revision
         ),'[]'::jsonb)) END AS data
       FROM workspace_state w WHERE w.workspace_id=$1`,
      [workspaceId],
    );
    return r.rows.length
      ? { revision: Number(r.rows[0].revision), data: r.rows[0].data }
      : { revision: 0, data: null };
  }
  async glossary(db: Pick<pg.PoolClient, "query"> = this.pool): Promise<GlossaryData> {
    const {rows} = await db.query(selectGlossary, [workspaceId]);
    return rows[0] ?? {};
  }
  async updateGlossary(c: pg.PoolClient, update: (current: GlossaryData) => GlossaryData) {
    // Read after taking the same lock as workspace saves, then write only the changed glossary.
    const {rows} = await c.query(selectGlossary + " FOR UPDATE", [workspaceId]);
    if (!rows.length) throw new ApiError(409, "工作区尚未保存，请刷新后重试");
    const current = rows[0];
    const next = update(current);
    if (next !== current) await c.query(
      "UPDATE workspace_state SET revision=revision+1,data=data||$2::jsonb WHERE workspace_id=$1",
      [workspaceId, next],
    );
  }
  async template(c: pg.PoolClient, t: Template, role = "admin") {
    return quotes.template(c, workspaceId, t, role);
  }
  async freeze(c: pg.PoolClient, q: Quote, role = "admin") {
    return quotes.freeze(this, c, workspaceId, q, role);
  }
  async save(baseRevision: number, data: Data, role = "admin") {
    await this.migrate();
    return this.transaction(async (c) => {
      await c.query(
        "INSERT INTO workspace_state(workspace_id) VALUES($1) ON CONFLICT DO NOTHING",
        [workspaceId],
      );
      const r = await c.query(
        "SELECT revision,data FROM workspace_state WHERE workspace_id=$1 FOR UPDATE",
        [workspaceId],
      );
      const revision = Number(r.rows[0].revision);
      if (revision !== baseRevision) {
        const e = new ApiError(409, "工作区已被修改，请读取最新版本后合并");
        Object.assign(e, { revision });
        throw e;
      }
      const current: Data | null = r.rows[0].data;
      data = prepareWorkspaceSave(data, current, role);
      data = await quotes.saveWorkspaceQuotes(this, c, workspaceId, data, current, role);
      await this.images(c, data);
      await c.query(
        "UPDATE workspace_state SET revision=$2,data=$3 WHERE workspace_id=$1",
        [workspaceId, revision + 1, data],
      );
      return { revision: revision + 1, data };
    });
  }
  async quote(id: string, c?: pg.PoolClient) {
    if (!c) await this.migrate();
    return quotes.quote(c ?? this.pool, workspaceId, id);
  }
  async patchQuote(id: string, base: number, q: Quote, role: string) {
    // A quote-only update cannot change workspace settings or other quotes.
    // Validate its payload before taking the shared workspace write lock.
    validateQuoteData(q);
    await this.migrate();
    return this.transaction(c => quotes.patchQuote(this, c, workspaceId, id, base, q, role));
  }
  async images(c: pg.PoolClient, data: unknown) {
    for (const image of collectImages(data))
      await persistImage(c, workspaceId, image);
  }
  async cached(key: string) {
    await this.migrate();
    return pdfExports.cached(this.pool, workspaceId, key);
  }
  async register(
    key: string,
    q: Quote,
    manifest: any,
    files: Record<string, Buffer>,
    role = "admin",
    job?: { id: string; token: string },
  ) {
    await this.migrate();
    return this.transaction(c => pdfExports.register(this, c, workspaceId, key, q, manifest, files, role, job));
  }
  async exports(id: string) {
    await this.migrate();
    return pdfExports.exports(this.pool, workspaceId, id);
  }
  async revisions(id: string) {
    await this.migrate();
    return quotes.revisions(this.pool, workspaceId, id);
  }
  async exportById(id: string) {
    await this.migrate();
    return pdfExports.exportById(this.pool, workspaceId, id);
  }
  async file(id: string, name: string) {
    await this.migrate();
    return pdfExports.file(this.pool, workspaceId, id, name);
  }
  async close() {
    await this.pool.end();
  }
}
export const store = new Store();

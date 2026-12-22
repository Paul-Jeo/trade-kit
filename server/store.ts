import pg from "pg";
import { readFile } from "node:fs/promises";
import type { Data, Quote, Template } from "../src/domain.ts";
import type { GlossaryData } from "../src/glossary.ts";
import { collectImages } from "./images.ts";
import { persistImage } from "./asset-store.ts";
import { ApiError } from "./api-error.ts";
import { checkChangedGlossaryNumbers, validateQuoteData } from "./validation.ts";
import { hash, quoteHash, quoteMetadata } from "./storage/quote-content.ts";
import { prepareWorkspaceSave } from "./storage/workspace.ts";
import * as quotes from "./storage/quotes.ts";
import * as pdfExports from "./storage/pdf-exports.ts";

export { hash, quoteHash };

export const workspaceId = process.env.QUOTE_WORKSPACE_ID || "local";

type PrefillRequest = { runId: string; ownerMemberId: string };
const prefillWhere = "workspace_id=$1 AND owner_member_id=$2 AND id=$3 AND kind='order_prefill'";
const prefillKey = (request: PrefillRequest) => [workspaceId, request.ownerMemberId, request.runId];

async function prefillSource(c: pg.PoolClient, request: PrefillRequest) {
  const { rows } = await c.query(`SELECT target_thread_id FROM bot_runs WHERE ${prefillWhere}
    AND prefill_applied_quote_id IS NULL AND state='completed' AND prefill_expires_at>clock_timestamp()`, prefillKey(request));
  if (!rows.length) return;
  // Match the extraction lock order: account, thread, workspace, then run.
  const { localSnapshot } = await import("./crm/extraction/store.ts");
  return localSnapshot(c, request.ownerMemberId, rows[0].target_thread_id);
}

async function lockPrefill(c: pg.PoolClient, request: PrefillRequest, revision: number) {
  const row = (await c.query<{
    prefill_applied_quote_id: string | null;
    prefill_reserved_quote_id: string;
    prefill_company_id: string;
    prefill_customer_id: string;
    prefill_source_digest: string;
    prefill_manifest: { sourceRev: number } | null;
    ready: boolean;
  }>(`SELECT prefill_applied_quote_id,prefill_reserved_quote_id,prefill_company_id,
    prefill_customer_id,prefill_source_digest,prefill_manifest,state='completed' AND prefill_payload IS NOT NULL
    AND prefill_expires_at>clock_timestamp() AS ready FROM bot_runs WHERE ${prefillWhere} FOR UPDATE`, prefillKey(request))).rows[0];
  if (!row) throw new ApiError(404, "找不到预填提案");
  if (row.prefill_applied_quote_id) throw Object.assign(new ApiError(409, "提案已应用"),
    { appliedQuoteId: row.prefill_applied_quote_id, revision });
  if (!row.ready) throw new ApiError(410, "提案已过期或未就绪");
  return row;
}

async function checkPrefill(c: pg.PoolClient, row: Awaited<ReturnType<typeof lockPrefill>>,
  source: Awaited<ReturnType<typeof prefillSource>>, current: Data | null, data: Data) {
  const id = row.prefill_reserved_quote_id;
  const q = data.quotes.find(v => v.id === id);
  if (!source || source.contentDigest !== row.prefill_source_digest || source.sourceRev !== row.prefill_manifest?.sourceRev ||
      !current || !q || q.docType !== "order" || q.doc?.copiedFrom || q.companyId !== row.prefill_company_id ||
      q.doc?.customerPick?.customerId !== row.prefill_customer_id || q.doc?.seller !== q.companyId ||
      !current.customers?.some(v => v.id === row.prefill_customer_id && !v.disabled) ||
      !current.companies?.some(v => v.id === q.companyId && !v.disabled) ||
      !current.templates.some(v => v.id === q.template.id && v.version === q.template.version && v.status === "published") ||
      !current.companyTemplates?.some(v => v.companyId === q.companyId && !v.disabled && v.id === q.companyTemplate?.id &&
        v.revision === q.companyTemplate.revision)) throw new ApiError(409, "预填来源、公司、模板或客户已变化，请重新核对");
  const existing = new Map(data.quotes.filter(v => v.id !== id).map(v => [v.id, v]));
  if (data.quotes.length !== current.quotes.length + 1 || existing.size !== current.quotes.length ||
      current.quotes.some(v => !existing.has(v.id))) throw new ApiError(409, "应用提案只能新增一张订单");
  const heads = await c.query(`SELECT h.quote_id,h.metadata,r.content_hash FROM quote_heads h
    JOIN quote_revisions r USING(workspace_id,quote_id,revision) WHERE h.workspace_id=$1`, [workspaceId]);
  if (heads.rows.length !== existing.size || heads.rows.some(h => {
    const old = existing.get(h.quote_id);
    return !old || hash(quoteMetadata(old)) !== hash(h.metadata) || quoteHash(old) !== h.content_hash;
  })) throw new ApiError(409, "请先保存其他订单的修改，再应用提案");
  return id;
}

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
    return this.readState(this.pool);
  }
  async stateTx(c: pg.PoolClient): Promise<{ revision: number; data: Data | null }> {
    return this.readState(c);
  }
  private async readState(db: Pick<pg.PoolClient, "query">) {
    // One statement gives metadata and current quote revisions the same MVCC snapshot.
    const r = await db.query(
      `SELECT w.revision, CASE WHEN w.data IS NULL THEN NULL ELSE
         jsonb_set(w.data-'_botPreferences', '{quotes}', COALESCE((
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
  async save(baseRevision: number, data: Data, role = "admin", prefill?: PrefillRequest) {
    await this.migrate();
    return this.transaction(c => this.saveTx(c, baseRevision, data, role, prefill));
  }
  async saveTx(c: pg.PoolClient, baseRevision: number, data: Data, role: string, prefill?: PrefillRequest) {
      const source = prefill && await prefillSource(c, prefill);
      await c.query(
        "INSERT INTO workspace_state(workspace_id) VALUES($1) ON CONFLICT DO NOTHING",
        [workspaceId],
      );
      const r = await c.query(
        "SELECT revision,data FROM workspace_state WHERE workspace_id=$1 FOR UPDATE",
        [workspaceId],
      );
      const revision = Number(r.rows[0].revision);
      const run = prefill && await lockPrefill(c, prefill, revision);
      if (revision !== baseRevision) {
        const e = new ApiError(409, "工作区已被修改，请读取最新版本后合并");
        Object.assign(e, { revision });
        throw e;
      }
      const current: Data | null = r.rows[0].data;
      checkChangedGlossaryNumbers(data, current);
      const appliedQuoteId = run && await checkPrefill(c, run, source, current, data);
      data = prepareWorkspaceSave(data, current, role);
      data = await quotes.saveWorkspaceQuotes(this, c, workspaceId, data, current, role);
      await this.images(c, data);
      await c.query(
        `UPDATE workspace_state SET revision=$2,data=$3::jsonb ||
          CASE WHEN data ? '_botPreferences' THEN jsonb_build_object('_botPreferences',data->'_botPreferences') ELSE '{}'::jsonb END
          WHERE workspace_id=$1`,
        [workspaceId, revision + 1, data],
      );
      if (prefill && appliedQuoteId) {
        const applied = await c.query(`UPDATE bot_runs SET prefill_applied_quote_id=$4,prefill_applied_at=clock_timestamp(),
          updated_at=now() WHERE ${prefillWhere} AND prefill_applied_quote_id IS NULL AND prefill_expires_at>clock_timestamp()`,
          [...prefillKey(prefill), appliedQuoteId]);
        if (applied.rowCount !== 1) throw new ApiError(410, "提案已过期");
        return { revision: revision + 1, data, appliedQuoteId };
      }
      return { revision: revision + 1, data };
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

export async function lockWorkspaceTx(c: pg.PoolClient) {
  await c.query("INSERT INTO workspace_state(workspace_id) VALUES($1) ON CONFLICT DO NOTHING",[workspaceId]);
  await c.query("SELECT revision FROM workspace_state WHERE workspace_id=$1 FOR UPDATE",[workspaceId]);
}

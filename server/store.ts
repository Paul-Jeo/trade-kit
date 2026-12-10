import pg from "pg";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { findCompany, upgradeCompanyWorkspace } from "../src/companies.ts";
import { defaultCompanyTemplate } from "../src/company-templates.ts";
import type { CompanyTemplate, Data, Quote } from "../src/domain.ts";
import type { GlossaryData } from "../src/glossary.ts";
import { collectImages } from "./images.ts";
import { persistImage, persistTemplateXlsx, templateXlsxHash, templateXlsxMime } from "./asset-store.ts";
import { customXlsxLimit, decodeTemplateBase64 } from "./custom-template-validation.ts";
import { ApiError, checkQuoteCompanies, validateData, workspaceCompanyIds } from "./validation.ts";
export const workspaceId = process.env.QUOTE_WORKSPACE_ID || "local";
export const hash = (value: unknown) =>
  createHash("sha256")
    .update(
      typeof value === "string" ? value : JSON.stringify(canonical(value)),
    )
    .digest("hex");
function canonical(v: any): any {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, canonical(v[k])]),
    );
  return v;
}
export const quoteHash = (q: Quote) => {
  const { updated: _u, previewRevision: _p, ...content } = quoteWithTemplateRefs(q);
  return hash(content);
};
// Members can save an approved appearance with an order, as with the old accent.
const companyAppearance = (q?: Quote) => {
  const order = q && quoteWithTemplateRefs(q);
  return hash([order?.companyTemplate ?? null, order?.doc?.templates ?? {}]);
};
type TemplateFiles = { inline: Map<string, {bytes: Buffer; id: string}>; ids: Set<string> };
const templateFiles = (): TemplateFiles => ({inline: new Map(), ids: new Set()});

function templateWithRef(template: CompanyTemplate, files?: TemplateFiles): CompanyTemplate {
  const config = template.customTemplate;
  if (config?.engine !== 'xlsx') return template;
  const {xlsxBase64, ...customTemplate} = config;
  if (!xlsxBase64) {
    if (customTemplate.xlsxAssetId) files?.ids.add(customTemplate.xlsxAssetId);
    return template;
  }
  let asset = files?.inline.get(xlsxBase64);
  if (!asset) {
    const bytes = decodeTemplateBase64(xlsxBase64, customXlsxLimit);
    asset = {bytes, id: templateXlsxHash(bytes)};
    files?.inline.set(xlsxBase64, asset);
  }
  return {...template, customTemplate: {...customTemplate, xlsxAssetId: asset.id}};
}

function quoteWithTemplateRefs(q: Quote, files?: TemplateFiles): Quote {
  const companyTemplate = q.companyTemplate && templateWithRef(q.companyTemplate, files);
  const templates = q.doc?.templates && Object.fromEntries(Object.entries(q.doc.templates).map(
    ([type, template]) => [type, templateWithRef(template, files)],
  ));
  return {...q, ...(companyTemplate ? {companyTemplate} : {}),
    ...(templates ? {doc: {...q.doc!, templates}} : {})};
}

async function persistTemplateFiles(c: pg.PoolClient, files: TemplateFiles) {
  for (const {bytes} of files.inline.values()) await persistTemplateXlsx(c, workspaceId, bytes);
  if (!files.ids.size) return;
  const found = await c.query(
    "SELECT hash FROM assets WHERE workspace_id=$1 AND hash=ANY($2::text[]) AND mime=$3",
    [workspaceId, [...files.ids], templateXlsxMime],
  );
  if (found.rows.length !== files.ids.size) throw new ApiError(400, "这份 Excel 模板文件找不到，请重新导入。");
}
const quoteMetadata = (q: Quote) => ({ updated: q.updated, previewRevision: q.previewRevision });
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
      max: 5,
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
  async transaction<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN");
      const result = await fn(c);
      await c.query("COMMIT");
      return result;
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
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
  async template(c: pg.PoolClient, t: any, role = "admin") {
    const { status: _s, ...content } = t;
    const h = hash(content);
    const r = await c.query(
      "SELECT content_hash FROM template_versions WHERE workspace_id=$1 AND template_id=$2 AND version=$3",
      [workspaceId, t.id, t.version],
    );
    if (r.rowCount) {
      if (r.rows[0].content_hash !== h)
        throw new ApiError(409, "发布模板版本已有不同内容，请建立新版本");
      return;
    }
    if (role !== "admin") throw new ApiError(403, "成员不能发布新模板");
    await c.query(
      "INSERT INTO template_versions(workspace_id,template_id,version,content_hash,data) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
      [workspaceId, t.id, t.version, h, t],
    );
    const check = await c.query(
      "SELECT content_hash FROM template_versions WHERE workspace_id=$1 AND template_id=$2 AND version=$3",
      [workspaceId, t.id, t.version],
    );
    if (check.rows[0].content_hash !== h)
      throw new ApiError(409, "发布模板版本冲突");
  }
  async freeze(c: pg.PoolClient, q: Quote, role = "admin") {
    const files = templateFiles();
    q = quoteWithTemplateRefs(q, files);
    await persistTemplateFiles(c, files);
    return this.freezeQuote(c, q, role);
  }
  private async freezeQuote(c: pg.PoolClient, q: Quote, role: string) {
    if (!["published", "inactive"].includes(q.template.status))
      throw new ApiError(400, "报价应引用已发布模板");
    if (q.docType === "order") {
      // Accent and layout are order snapshots; the template version is checked without them.
      const base = await c.query("SELECT data FROM template_versions WHERE workspace_id=$1 AND template_id=$2 AND version=$3", [workspaceId, q.template.id, q.template.version]);
      if (!base.rowCount) await this.template(c, q.template, role);
      else {
        // The company logo is copied into the order like the accent.
        const { status: _s, layout: _l, accent: _a, logo: _g, ...content } = q.template;
        const { status: _bs, layout: _bl, accent: _ba, logo: _bg, ...original } = base.rows[0].data;
        if (hash(content) !== hash(original)) throw new ApiError(409, "订单模板内容与已发布模板不一致");
      }
      if (role !== "admin") {
        const previous = await c.query("SELECT r.data FROM quote_heads h JOIN quote_revisions r ON r.workspace_id=h.workspace_id AND r.quote_id=h.quote_id AND r.revision=h.revision WHERE h.workspace_id=$1 AND h.quote_id=$2", [workspaceId, q.id]);
        const old = previous.rows[0]?.data;
        if (old && (old.template.accent !== q.template.accent || companyAppearance(old) !== companyAppearance(q))) throw new ApiError(403, "只有管理员可以更换单据模板和颜色");
        if (!old) {
          const state = await c.query("SELECT data FROM workspace_state WHERE workspace_id=$1", [workspaceId]);
          const data = state.rows[0]?.data;
          const source = q.doc?.copiedFrom?.id;
          const copied = source ? await c.query("SELECT r.data FROM quote_heads h JOIN quote_revisions r ON r.workspace_id=h.workspace_id AND r.quote_id=h.quote_id AND r.revision=h.revision WHERE h.workspace_id=$1 AND h.quote_id=$2", [workspaceId, source]) : null;
          const original = copied?.rows[0]?.data;
          const base = data?.templates.find((t: any) => t.id === q.template.id && t.version === q.template.version);
          const owner = data?.companies?.find((x: any) => x.id === (q.companyId || q.doc?.seller));
          // A member on a workspace that has not yet saved the upgrade sees the same derived default.
          const upgraded = q.companyTemplate && data && !original ? upgradeCompanyWorkspace(data) : undefined;
          const profile = upgraded && findCompany(upgraded, q.companyId ?? q.doc!.seller);
          const approved = upgraded && profile ? defaultCompanyTemplate(upgraded, profile) : undefined;
          const accent = original?.template.accent ?? approved?.accent ?? owner?.accent ?? data?.documentSettings?.accent ?? base?.accent;
          const appearance = original ? companyAppearance(original) : hash([approved ? templateWithRef(approved) : null, {}]);
          if (q.template.accent !== accent || companyAppearance(q) !== appearance) throw new ApiError(403, "新订单应使用默认模板和颜色");
        }
      }
    } else await this.template(c, q.template, role);
    const h = quoteHash(q);
    await c.query(
      "INSERT INTO quote_revisions(workspace_id,quote_id,revision,content_hash,data) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
      [workspaceId, q.id, q.revision, h, q],
    );
    const r = await c.query(
      "SELECT content_hash FROM quote_revisions WHERE workspace_id=$1 AND quote_id=$2 AND revision=$3",
      [workspaceId, q.id, q.revision],
    );
    const saved = r.rows[0];
    if (saved.content_hash !== h) {
      const previous = await c.query(
        "SELECT data FROM quote_revisions WHERE workspace_id=$1 AND quote_id=$2 AND revision=$3",
        [workspaceId, q.id, q.revision],
      );
      const legacy = templateFiles();
      const stored = previous.rows[0]?.data;
      const converted = stored && quoteWithTemplateRefs(stored, legacy);
      if (!converted || !legacy.inline.size || quoteHash(converted) !== h)
        throw new ApiError(409, "报价修订已有不同内容，请增加报价修订后保存");
      // The same revision may still use the pre-asset encoding. Its business values are unchanged.
      await c.query(
        "UPDATE quote_revisions SET content_hash=$4,data=$5 WHERE workspace_id=$1 AND quote_id=$2 AND revision=$3",
        [workspaceId, q.id, q.revision, h, converted],
      );
    }
    return h;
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
      const current = r.rows[0].data;
      // Older workspace payloads may omit shared data.
      const sharedKeys = ["productLibrary", "glossary", "glossaryRevision", "customers"] as const;
      if (current && sharedKeys.some(key => data[key] === undefined && current[key] !== undefined)) {
        const omitted = sharedKeys.filter(key => data[key] === undefined && current[key] !== undefined);
        data = {...data, ...Object.fromEntries(omitted.map(key => [key, current[key]]))};
      }
      const extended = data as any;
      if (role !== "admin") {
        if (
          !current ||
          [
            "company",
            "templates",
            "templateVersions",
            "templateDrafts",
            "commonTerms",
            "documentSettings",
            "companies",
            "companyTemplates",
          ].some(k => {
            const value = (input: any) => k === "companyTemplates"
              ? input[k]?.map((template: CompanyTemplate) => templateWithRef(template)) ?? null
              : input[k] ?? (k === "commonTerms" ? [] : null);
            return hash(value(extended)) !== hash(value(current));
          })
        )
          throw new ApiError(403, "成员不能修改公司设置或模板");
      }
      const files = templateFiles();
      data = {...data, ...(data.companyTemplates ? {companyTemplates: data.companyTemplates.map(t => templateWithRef(t, files))} : {}),
        quotes: data.quotes.map(q => quoteWithTemplateRefs(q, files))};
      await persistTemplateFiles(c, files);
      for (const t of [...data.templates, ...(extended.templateVersions || [])])
        if (["published", "inactive"].includes(t.status))
          await this.template(c, t, role);
      for (const q of data.quotes) {
        if (
          current &&
          !current.quotes.some((old: Quote) => old.id === q.id) &&
          data.templates.some(
            (t) =>
              t.id === q.template.id && (t.status as string) === "inactive",
          )
        )
          throw new ApiError(409, "模板已停用，请选择可用模板");
        await this.freezeQuote(c, q, role);
        await c.query(
          `INSERT INTO quote_heads(workspace_id,quote_id,revision,metadata) VALUES($1,$2,$3,$4)
           ON CONFLICT(workspace_id,quote_id) DO UPDATE SET revision=excluded.revision,metadata=excluded.metadata`,
          [workspaceId, q.id, q.revision, quoteMetadata(q)],
        );
      }
      await c.query("DELETE FROM quote_heads WHERE workspace_id=$1 AND NOT (quote_id=ANY($2::text[]))", [workspaceId, data.quotes.map(q => q.id)]);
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
    // Return only this quote, not every quote and embedded image in the workspace.
    const result = await (c ?? this.pool).query(
      `SELECT w.revision, (r.data-'updated'-'previewRevision')||h.metadata AS quote
       FROM quote_heads h
       JOIN quote_revisions r ON r.workspace_id=h.workspace_id AND r.quote_id=h.quote_id AND r.revision=h.revision
       JOIN workspace_state w ON w.workspace_id=h.workspace_id
       WHERE h.workspace_id=$1 AND h.quote_id=$2`,
      [workspaceId, id],
    );
    if (!result.rowCount) throw new ApiError(404, "报价不存在");
    return { quote: result.rows[0].quote as Quote, workspaceRevision: Number(result.rows[0].revision) };
  }
  async patchQuote(id: string, base: number, q: Quote, role: string) {
    // A quote-only update cannot change workspace settings or other quotes.
    // Validate its payload before taking the shared workspace write lock.
    validateData({ version: 1, company: q.company, templates: [], quotes: [q] }, false);
    await this.migrate();
    return this.transaction(async (c) => {
      const r = await c.query(
        "SELECT revision,data->'companies' AS companies FROM workspace_state WHERE workspace_id=$1 FOR UPDATE",
        [workspaceId],
      );
      const state = r.rows[0];
      if (!state) throw new ApiError(404, "报价不存在");
      // The seller and owner must exist; the lock keeps the company list from changing meanwhile.
      checkQuoteCompanies(q, workspaceCompanyIds(state.companies));
      const selected = await c.query(
        `SELECT (r.data-'updated'-'previewRevision')||h.metadata AS quote FROM quote_heads h
         JOIN quote_revisions r ON r.workspace_id=h.workspace_id AND r.quote_id=h.quote_id AND r.revision=h.revision
         WHERE h.workspace_id=$1 AND h.quote_id=$2`,
        [workspaceId, id],
      );
      const old = selected.rows[0]?.quote as Quote | undefined;
      if (!old) throw new ApiError(404, "报价不存在");
      if (old.revision !== base)
        throw new ApiError(409, "报价已被修改，请读取最新修订");
      if (
        q.id !== id ||
        q.revision < base ||
        (quoteHash(q) !== quoteHash(old) && q.revision === base)
      )
        throw new ApiError(400, "报价身份或新修订无效");
      const files = templateFiles();
      q = quoteWithTemplateRefs(q, files);
      await persistTemplateFiles(c, files);
      await this.freezeQuote(c, q, role);
      await this.images(c, q);
      await c.query("UPDATE quote_heads SET revision=$3,metadata=$4 WHERE workspace_id=$1 AND quote_id=$2", [workspaceId, id, q.revision, quoteMetadata(q)]);
      const revision = Number(state.revision) + 1;
      await c.query(
        "UPDATE workspace_state SET revision=$2 WHERE workspace_id=$1",
        [workspaceId, revision],
      );
      return { quote: q, workspaceRevision: revision };
    });
  }
  async images(c: pg.PoolClient, data: unknown) {
    for (const image of collectImages(data))
      await persistImage(c, workspaceId, image);
  }
  async cached(key: string) {
    await this.migrate();
    const r = await this.pool.query(
      "SELECT manifest FROM pdf_exports WHERE workspace_id=$1 AND cache_key=$2",
      [workspaceId, key],
    );
    return r.rows[0]?.manifest;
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
    return this.transaction(async (c) => {
      if (job) {
        const owned = await c.query(
          "SELECT id FROM pdf_jobs WHERE id=$1 AND workspace_id=$2 AND lease_token=$3 AND status='running' AND lease_until>now() FOR UPDATE",
          [job.id, workspaceId, job.token],
        );
        if (!owned.rowCount) throw new ApiError(409, "任务租约已失效");
      }
      await this.freeze(c, q, role);
      await this.images(c, q);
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
      if (job)
        await c.query(
          "INSERT INTO pdf_job_events(job_id,event,detail) VALUES($1,'succeeded','export committed')",
          [job.id],
        );
      if (job)
        await c.query(
          "UPDATE pdf_jobs SET status='succeeded',result=$2,error=NULL,lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",
          [job.id, result.rows[0].manifest],
        );
      return result.rows[0].manifest;
    });
  }
  async exports(id: string) {
    await this.migrate();
    const r = await this.pool.query(
      "SELECT manifest FROM pdf_exports WHERE workspace_id=$1 AND quote_id=$2 ORDER BY created_at DESC",
      [workspaceId, id],
    );
    return r.rows.map((r) => r.manifest);
  }
  async revisions(id: string) {
    await this.migrate();
    const r = await this.pool.query(
      'SELECT revision,content_hash AS "contentHash",created_at AS "createdAt" FROM quote_revisions WHERE workspace_id=$1 AND quote_id=$2 ORDER BY revision DESC',
      [workspaceId, id],
    );
    return r.rows.map((r) => ({ ...r, revision: Number(r.revision) }));
  }
  async exportById(id: string) {
    await this.migrate();
    const r = await this.pool.query(
      "SELECT manifest FROM pdf_exports WHERE workspace_id=$1 AND id=$2",
      [workspaceId, id],
    );
    return r.rows[0]?.manifest;
  }
  async file(id: string, name: string) {
    await this.migrate();
    const r = await this.pool.query(
      "SELECT f.bytes FROM pdf_files f JOIN pdf_exports e ON e.id=f.export_id WHERE e.workspace_id=$1 AND e.id=$2 AND f.name=$3",
      [workspaceId, id, name],
    );
    return r.rows[0]?.bytes as Buffer | undefined;
  }
  async close() {
    await this.pool.end();
  }
}
export const store = new Store();

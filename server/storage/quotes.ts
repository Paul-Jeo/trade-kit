import type pg from "pg";
import type { Data, Quote, Template } from "../../src/domain.ts";
import { ApiError } from "../api-error.ts";
import type { Store } from "../store.ts";
import { checkQuoteCompanies, workspaceCompanyIds } from "../validation.ts";
import {
  companyAppearance, hash, persistQuoteTemplates, persistTemplateFiles, quoteHash, quoteMetadata,
  quoteWithTemplateRefs, templateFiles, templateWithRef,
} from "./quote-content.ts";
import { checkNewOrderAppearance } from "./workspace.ts";

// These values belong to the order snapshot rather than the published template.
const orderTemplateHash = ({status, layout, accent, logo, ...content}: Template) => hash(content);

export async function template(c: pg.PoolClient, workspaceId: string, t: Template, role: string) {
  const { status: _s, ...content } = t;
  const h = hash(content);
  const readVersion = () => c.query(
    "SELECT content_hash FROM template_versions WHERE workspace_id=$1 AND template_id=$2 AND version=$3",
    [workspaceId, t.id, t.version],
  );
  const r = await readVersion();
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
  const check = await readVersion();
  if (check.rows[0].content_hash !== h)
    throw new ApiError(409, "发布模板版本冲突");
}

async function checkMemberAppearance(c: pg.PoolClient, workspaceId: string, q: Quote) {
  const savedOrder = async (id: string): Promise<Quote | undefined> => {
    const result = await c.query(
      "SELECT r.data FROM quote_heads h JOIN quote_revisions r ON r.workspace_id=h.workspace_id AND r.quote_id=h.quote_id AND r.revision=h.revision WHERE h.workspace_id=$1 AND h.quote_id=$2",
      [workspaceId, id],
    );
    return result.rows[0]?.data;
  };
  const old = await savedOrder(q.id);
  if (old) {
    if (old.template.accent !== q.template.accent || companyAppearance(old) !== companyAppearance(q))
      throw new ApiError(403, "只有管理员可以更换单据模板和颜色");
    return;
  }
  const state = await c.query("SELECT data FROM workspace_state WHERE workspace_id=$1", [workspaceId]);
  const source = q.doc?.copiedFrom?.id;
  checkNewOrderAppearance(q, state.rows[0]?.data, source ? await savedOrder(source) : undefined);
}

async function freezeQuote(
  store: Pick<Store, "template">, c: pg.PoolClient, workspaceId: string, q: Quote, role: string,
) {
  if (!["published", "inactive"].includes(q.template.status))
    throw new ApiError(400, "报价应引用已发布模板");
  if (q.docType === "order") {
    const base = await c.query("SELECT data FROM template_versions WHERE workspace_id=$1 AND template_id=$2 AND version=$3",
      [workspaceId, q.template.id, q.template.version]);
    if (!base.rowCount) await store.template(c, q.template, role);
    else if (orderTemplateHash(q.template) !== orderTemplateHash(base.rows[0].data))
      throw new ApiError(409, "订单模板内容与已发布模板不一致");
    if (role !== "admin") await checkMemberAppearance(c, workspaceId, q);
  } else await store.template(c, q.template, role);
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

export async function freeze(
  store: Pick<Store, "template">, c: pg.PoolClient, workspaceId: string, q: Quote, role: string,
) {
  return freezeQuote(store, c, workspaceId, await persistQuoteTemplates(c, workspaceId, q), role);
}

export async function saveWorkspaceQuotes(
  store: Pick<Store, "template">, c: pg.PoolClient, workspaceId: string, data: Data, current: Data | null, role: string,
) {
  const files = templateFiles();
  data = {
    ...data,
    ...(data.companyTemplates ? { companyTemplates: data.companyTemplates.map(t => templateWithRef(t, files)) } : {}),
    quotes: data.quotes.map(q => quoteWithTemplateRefs(q, files)),
  };
  await persistTemplateFiles(c, workspaceId, files);
  for (const t of [...data.templates, ...(data.templateVersions || [])])
    if (["published", "inactive"].includes(t.status))
      await store.template(c, t, role);
  const inactive = new Set(data.templates.filter(t => t.status === "inactive").map(t => t.id));
  const existing = current && new Set(current.quotes.map(q => q.id));
  for (const q of data.quotes) {
    if (existing && !existing.has(q.id) && inactive.has(q.template.id))
      throw new ApiError(409, "模板已停用，请选择可用模板");
    await freezeQuote(store, c, workspaceId, q, role);
    await c.query(
      `INSERT INTO quote_heads(workspace_id,quote_id,revision,metadata) VALUES($1,$2,$3,$4)
       ON CONFLICT(workspace_id,quote_id) DO UPDATE SET revision=excluded.revision,metadata=excluded.metadata`,
      [workspaceId, q.id, q.revision, quoteMetadata(q)],
    );
  }
  await c.query("DELETE FROM quote_heads WHERE workspace_id=$1 AND NOT (quote_id=ANY($2::text[]))", [workspaceId, data.quotes.map(q => q.id)]);
  return data;
}

export async function quote(db: Pick<pg.PoolClient, "query">, workspaceId: string, id: string) {
  // Return only this quote, not every quote and embedded image in the workspace.
  const result = await db.query<{ revision: string; quote: Quote }>(
    `SELECT w.revision, (r.data-'updated'-'previewRevision')||h.metadata AS quote
     FROM quote_heads h
     JOIN quote_revisions r ON r.workspace_id=h.workspace_id AND r.quote_id=h.quote_id AND r.revision=h.revision
     JOIN workspace_state w ON w.workspace_id=h.workspace_id
     WHERE h.workspace_id=$1 AND h.quote_id=$2`,
    [workspaceId, id],
  );
  if (!result.rowCount) throw new ApiError(404, "报价不存在");
  return { quote: result.rows[0].quote, workspaceRevision: Number(result.rows[0].revision) };
}

export async function patchQuote(
  store: Pick<Store, "template" | "images">, c: pg.PoolClient, workspaceId: string,
  id: string, base: number, q: Quote, role: string,
) {
  const r = await c.query(
    "SELECT revision,data->'companies' AS companies FROM workspace_state WHERE workspace_id=$1 FOR UPDATE",
    [workspaceId],
  );
  const state = r.rows[0];
  if (!state) throw new ApiError(404, "报价不存在");
  // The seller and owner must exist; the lock keeps the company list from changing meanwhile.
  checkQuoteCompanies(q, workspaceCompanyIds(state.companies));
  const selected = await c.query<{ quote: Quote }>(
    `SELECT (r.data-'updated'-'previewRevision')||h.metadata AS quote FROM quote_heads h
     JOIN quote_revisions r ON r.workspace_id=h.workspace_id AND r.quote_id=h.quote_id AND r.revision=h.revision
     WHERE h.workspace_id=$1 AND h.quote_id=$2`,
    [workspaceId, id],
  );
  const old = selected.rows[0]?.quote;
  if (!old) throw new ApiError(404, "报价不存在");
  if (old.revision !== base) throw new ApiError(409, "报价已被修改，请读取最新修订");
  if (q.id !== id || q.revision < base || (q.revision === base && quoteHash(q) !== quoteHash(old)))
    throw new ApiError(400, "报价身份或新修订无效");
  q = await persistQuoteTemplates(c, workspaceId, q);
  await freezeQuote(store, c, workspaceId, q, role);
  await store.images(c, q);
  await c.query("UPDATE quote_heads SET revision=$3,metadata=$4 WHERE workspace_id=$1 AND quote_id=$2", [workspaceId, id, q.revision, quoteMetadata(q)]);
  const revision = Number(state.revision) + 1;
  await c.query(
    "UPDATE workspace_state SET revision=$2 WHERE workspace_id=$1",
    [workspaceId, revision],
  );
  return { quote: q, workspaceRevision: revision };
}

export async function revisions(db: Pick<pg.PoolClient, "query">, workspaceId: string, id: string) {
  const r = await db.query(
    'SELECT revision,content_hash AS "contentHash",created_at AS "createdAt" FROM quote_revisions WHERE workspace_id=$1 AND quote_id=$2 ORDER BY revision DESC',
    [workspaceId, id],
  );
  return r.rows.map((r) => ({ ...r, revision: Number(r.revision) }));
}

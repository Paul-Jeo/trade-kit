import { createHash } from "node:crypto";
import type pg from "pg";
import type { CompanyTemplate, Quote } from "../../src/domain.ts";
import { persistTemplateXlsx, templateXlsxHash, templateXlsxMime } from "../asset-store.ts";
import { customXlsxLimit, decodeTemplateBase64 } from "../custom-template-validation.ts";
import { ApiError } from "../api-error.ts";

export const hash = (value: unknown) =>
  createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(canonical(value)))
    .digest("hex");
function canonical(v: any): any {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object")
    return Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])]));
  return v;
}

export const quoteHash = (q: Quote) => {
  const { updated: _u, previewRevision: _p, ...content } = quoteWithTemplateRefs(q);
  return hash(content);
};
// Members can save an approved appearance with an order, as with the old accent.
export const companyAppearance = (q?: Quote) => {
  const order = q && quoteWithTemplateRefs(q);
  return hash([order?.companyTemplate ?? null, order?.doc?.templates ?? {}]);
};
type TemplateFiles = { inline: Map<string, { bytes: Buffer; id: string }>; ids: Set<string> };
export const templateFiles = (): TemplateFiles => ({ inline: new Map(), ids: new Set() });

export function templateWithRef(template: CompanyTemplate, files?: TemplateFiles): CompanyTemplate {
  const config = template.customTemplate;
  if (config?.engine !== "xlsx") return template;
  const { xlsxBase64, ...customTemplate } = config;
  if (!xlsxBase64) {
    if (customTemplate.xlsxAssetId) files?.ids.add(customTemplate.xlsxAssetId);
    return template;
  }
  let asset = files?.inline.get(xlsxBase64);
  if (!asset) {
    const bytes = decodeTemplateBase64(xlsxBase64, customXlsxLimit);
    asset = { bytes, id: templateXlsxHash(bytes) };
    files?.inline.set(xlsxBase64, asset);
  }
  return { ...template, customTemplate: { ...customTemplate, xlsxAssetId: asset.id } };
}

export function quoteWithTemplateRefs(q: Quote, files?: TemplateFiles): Quote {
  const { companyTemplate, doc } = q;
  const stored = { ...q };
  if (companyTemplate) stored.companyTemplate = templateWithRef(companyTemplate, files);
  if (doc?.templates) {
    const pairs = Object.entries(doc.templates).map(([type, t]) => [type, templateWithRef(t, files)]);
    stored.doc = { ...doc, templates: Object.fromEntries(pairs) };
  }
  return stored;
}

export async function persistTemplateFiles(c: pg.PoolClient, workspaceId: string, files: TemplateFiles) {
  for (const { bytes } of files.inline.values()) await persistTemplateXlsx(c, workspaceId, bytes);
  if (!files.ids.size) return;
  const found = await c.query("SELECT hash FROM assets WHERE workspace_id=$1 AND hash=ANY($2::text[]) AND mime=$3", [
    workspaceId,
    [...files.ids],
    templateXlsxMime,
  ]);
  if (found.rows.length !== files.ids.size) throw new ApiError(400, "这份 Excel 模板文件找不到，请重新导入。");
}

export async function persistQuoteTemplates(c: pg.PoolClient, workspaceId: string, q: Quote) {
  const files = templateFiles();
  const stored = quoteWithTemplateRefs(q, files);
  await persistTemplateFiles(c, workspaceId, files);
  return stored;
}
export const quoteMetadata = (q: Quote) => ({ updated: q.updated, previewRevision: q.previewRevision });

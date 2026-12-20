import { numericIdentity } from "../src/translation-numbers.ts";
import type { Data, Quote } from "../src/domain.ts";
import { fail, keys, textFields, arr, records, id, integer } from "./validation/fields.ts";
import { libraryProduct } from "./validation/products.ts";
import { customer, crmLogs } from "./validation/customers.ts";
import { languages } from "../src/companies.ts";
import { workspaceCompanyIds, profile, company } from "./validation/companies.ts";
import { template, companyTemplate, documentSettings } from "./validation/templates.ts";
import { validateStoredQuote } from "./validation/quotes.ts";

export { ApiError } from "./api-error.ts";
export { workspaceCompanyIds, checkQuoteCompanies } from "./validation/companies.ts";

const glossary = (value: any, allowLegacyTermNumbers = false) => {
  const entries = records(value);
  const identities = new Set();
  const origin = (v: any) => {
    if (!["gemini", "deepseek", "openai", "manual"].includes(v)) fail("译法来源无效");
  };
  for (const entry of entries) {
    textFields(entry, ["source", "text", "updated"], ["id", "language", "scope", "productId", "customerId", "origin", "revision", "history"]);
    if ((entry.scope === "customer" || !allowLegacyTermNumbers) &&
      entry.text.trim() && numericIdentity(entry.source) !== numericIdentity(entry.text))
      fail(entry.scope === "customer" ? "地址译文里的数字要和原文一致" : "术语译文里的数字要和原文一致");
    integer(entry.revision, 1);
    origin(entry.origin);
    if (!languages.includes(entry.language)) fail("术语语言无效");
    if ((entry.scope !== "product" && entry.productId !== undefined) ||
      (entry.scope !== "customer" && entry.customerId !== undefined)) fail("术语范围无效");
    if (entry.scope === "product") id(entry.productId);
    else if (entry.scope === "customer") id(entry.customerId);
    else if (entry.scope !== "term") fail("术语范围无效");
    const identity = JSON.stringify([entry.scope, entry.productId ?? entry.customerId, entry.language, entry.source]);
    if (identities.has(identity)) fail("术语重复");
    identities.add(identity);
    for (const revision of arr(entry.history)) {
      textFields(revision, ["text", "at"], ["origin"]);
      origin(revision.origin);
    }
  }
};

// Standalone quotes use the same object, id and nesting limits as workspace saves.
// Their seller is checked under the workspace lock when saved.
export function validateQuoteData(q: Quote) {
  validateData({ version: 1, company: q.company, templates: [], quotes: [q] }, false);
}

export function checkChangedGlossaryNumbers(next: Data, current?: Data | null) {
  const preserved = new Set(
    (current?.glossary ?? [])
      .filter(e => e.scope === "term" || e.scope === "product")
      .map(e => JSON.stringify([e.id, e.scope, e.productId ?? null, e.language, e.source, e.text])),
  );
  for (const entry of next.glossary ?? []) {
    if (!entry.text.trim() || numericIdentity(entry.source) === numericIdentity(entry.text)) continue;
    const key = JSON.stringify([entry.id, entry.scope, entry.productId ?? null, entry.language, entry.source, entry.text]);
    if ((entry.scope === "term" || entry.scope === "product") && preserved.has(key)) continue;
    fail(entry.scope === "customer" ? "地址译文里的数字要和原文一致" : "术语译文里的数字要和原文一致");
  }
}

export function validateData(value: unknown, checkCompanies = true, options?: { allowLegacyTermNumbers?: boolean }): Data {
  const d = keys(value, [
    "version", "company", "templates", "quotes", "templateVersions", "templateDrafts", "commonTerms",
    "documentSettings", "companies", "companyTemplates", "productLibrary", "customers", "crmLogs",
    "glossary", "glossaryRevision",
  ], "工作区字段无效");
  if (d.version !== 1) fail("数据版本无效");
  company(d.company);
  records(d.templates, 200).forEach(template);
  if (d.templateDrafts !== undefined) {
    records(d.templateDrafts, 200).forEach(template);
    if (d.templateDrafts.some((t: any) => t.status !== "draft")) fail("模板草稿状态无效");
  }
  if (d.templateVersions !== undefined) {
    const versions = arr(d.templateVersions, 2000);
    versions.forEach(template);
    if (versions.some((t: any) => !["published", "inactive"].includes(t.status))) fail("发布版本状态无效");
    if (new Set(versions.map((t: any) => JSON.stringify([t.id, t.version]))).size !== versions.length)
      fail("模板版本重复");
  }
  if (d.commonTerms !== undefined) {
    for (const t of records(d.commonTerms, 500)) textFields(t, ["name", "text"], ["id"]);
  }
  if (d.documentSettings !== undefined) documentSettings(d.documentSettings);
  if (d.companies !== undefined) records(d.companies, 200).forEach(profile);
  if (d.companyTemplates !== undefined) {
    const templates = records(d.companyTemplates, 2000);
    for (const t of templates) {
      const owner = d.companies?.find((c: any) => c.id === t.companyId);
      companyTemplate(t, owner, templates);
      if (!owner) fail("模板所属的公司不存在");
    }
    for (const c of d.companies ?? []) {
      if (!templates.some((t) => t.id === c.defaultTemplateId && t.companyId === c.id && !t.disabled))
        fail("每家公司都需要一份可用的默认模板");
    }
  } else if (d.companies?.some((c: any) => c.defaultTemplateId !== undefined)) {
    fail("每家公司都需要一份可用的默认模板");
  }
  if (d.productLibrary !== undefined) records(d.productLibrary).forEach(libraryProduct);
  if (d.customers !== undefined) records(d.customers, 5000).forEach(customer);
  if (d.crmLogs !== undefined) crmLogs(d.crmLogs);
  if (d.glossary !== undefined) glossary(d.glossary, options?.allowLegacyTermNumbers === true);
  if (d.glossaryRevision !== undefined) integer(d.glossaryRevision, 0);
  const companyIds = checkCompanies ? workspaceCompanyIds(d.companies) : undefined;
  for (const q of records(d.quotes, 1000)) validateStoredQuote(q, companyIds);
  // Reject unknown payload containers and unbounded nested values too.
  let nodes = 0;
  const walk = (v: any, depth: number) => {
    if (++nodes > 200000 || depth > 15) fail("数据结构过大");
    if (typeof v === "string" && v.length > 14 * 1024 * 1024) fail("字段过大");
    if (v && typeof v === "object")
      Object.entries(v).forEach(([k, x]) => {
        if (["__proto__", "constructor", "prototype"].includes(k)) fail("非法字段");
        walk(x, depth + 1);
      });
  };
  walk(d, 0);
  return d as Data;
}

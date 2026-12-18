import type { Data, Quote } from "../../src/domain.ts";
import { ApiError } from "../api-error.ts";
import { findCompany, upgradeCompanyWorkspace } from "../../src/companies.ts";
import { defaultCompanyTemplate } from "../../src/company-templates.ts";
import { companyAppearance, hash, templateWithRef } from "./quote-content.ts";

const sharedKeys = ["productLibrary", "glossary", "glossaryRevision", "customers", "crmLogs"] as const;
const settings = ["company", "templates", "templateVersions", "templateDrafts", "commonTerms",
  "documentSettings", "companies", "companyTemplates"] as const;

function setting(data: Data, key: (typeof settings)[number]) {
  if (key === "companyTemplates") return data.companyTemplates?.map((t) => templateWithRef(t)) ?? null;
  return data[key] ?? (key === "commonTerms" ? [] : null);
}

// Preserve omitted collections from older clients. An explicit empty array still clears the collection.
export function prepareWorkspaceSave(data: Data, current: Data | null, role: string): Data {
  if (
    role !== "admin" &&
    (!current || settings.some((key) => hash(setting(data, key)) !== hash(setting(current, key))))
  ) {
    throw new ApiError(403, "成员不能修改公司设置或模板");
  }
  if (!current) return data;
  const omitted = sharedKeys.filter((key) => data[key] === undefined && current[key] !== undefined);
  return omitted.length ? { ...data, ...Object.fromEntries(omitted.map((key) => [key, current[key]])) } : data;
}

// A copied order inherits its source appearance. A new one uses the workspace defaults,
// including defaults derived before a legacy workspace has saved its upgrade.
export function checkNewOrderAppearance(q: Quote, data?: Data, original?: Quote) {
  const base = data?.templates.find(t => t.id === q.template.id && t.version === q.template.version);
  const owner = data?.companies?.find(x => x.id === (q.companyId || q.doc?.seller));
  const upgraded = q.companyTemplate && data && !original ? upgradeCompanyWorkspace(data) : undefined;
  const profile = upgraded && findCompany(upgraded, q.companyId ?? q.doc!.seller);
  const approved = upgraded && profile ? defaultCompanyTemplate(upgraded, profile) : undefined;
  const accent = original?.template.accent ?? approved?.accent ?? owner?.accent ?? data?.documentSettings?.accent ?? base?.accent;
  const appearance = original ? companyAppearance(original) : hash([approved ? templateWithRef(approved) : null, {}]);
  if (q.template.accent !== accent || companyAppearance(q) !== appearance)
    throw new ApiError(403, "新订单应使用默认模板和颜色");
}

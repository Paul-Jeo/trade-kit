import { fieldDisplayValue, validOptions, type CompanyProfile, type CompanyTemplate, type DocType } from "../../src/domain.ts";
import { validCustomTemplate, validThemeConfig } from "../templates/validation.ts";
import { numericIdentity } from "../../src/translation-numbers.ts";
import { validateLayoutOptions, validateTemplateConfig } from "../template-validation.ts";
import { languages } from "../../src/companies.ts";
import { companyTemplateProblems, docTypes, validTemplateColumn } from "../../src/company-templates.ts";
import { obj, fail, keys, text, id, arr, records, textFields, bool, integer, image, extras } from "./fields.ts";
import { bank } from "./companies.ts";

export const fixedText = (v: any) => textFields(v, ["zh", "vi"]);
const contractDefaults = (v: any) => {
  keys(v, ["place", "latePolicy", "law", "forum", "prepayment", "inspectionDays"]);
  ["place", "latePolicy", "law", "forum"].forEach((k) => fixedText(v[k]));
  ["prepayment", "inspectionDays"].forEach((k) => text(v[k]));
};

export const templateColumns = (value: any, type: DocType) => {
  for (const column of records(value, 60, "key")) {
    keys(column, ["key", "label", "visible"]);
    text(column.label);
    bool(column.visible);
    if (!column.label.trim() || !validTemplateColumn(type, column.key)) fail("请检查单据栏目");
  }
};

const labelLanguages = languages.filter(language => language !== "zh");
export const companyTemplate = (t: any, owner?: CompanyProfile, all?: CompanyTemplate[]) => {
  keys(t, ["id", "companyId", "name", "revision", "disabled", "layout", "accent", "logo", "layoutOptions",
    "paper", "language", "bankId", "trade", "contract", "docs", "labels", "customTemplate", "themeConfig"]);
  if (t.customTemplate !== undefined && !validCustomTemplate(t.customTemplate))
    fail("这份自定义模板无法使用，请重新导入。");
  if (t.themeConfig !== undefined && !validThemeConfig(t.themeConfig))
    fail("模板主题配置无效");
  id(t.id);
  id(t.companyId);
  text(t.name);
  integer(t.revision, 1);
  bool(t.disabled);
  if (!["formal", "dongming"].includes(t.layout) || !languages.includes(t.language)) fail("模板版式或语言无效");
  if (typeof t.accent !== "string" || !/^#[0-9a-f]{6}$/i.test(t.accent)) fail("模板颜色无效");
  image(t.logo);
  if (!["portrait", "landscape"].includes(t.paper)) fail("纸张方向无效");
  validateLayoutOptions(obj(t.layoutOptions));
  text(t.bankId);
  if (t.bankId !== "") id(t.bankId);
  textFields(t.trade, ["incoterm", "payment", "leadTime"], ["paymentMethods", "declaration"]);
  for (const k of ["paymentMethods", "declaration"]) if (t.trade[k] !== undefined) text(t.trade[k]);
  contractDefaults(t.contract);
  keys(t.docs, docTypes);
  for (const type of docTypes) {
    const doc = t.docs[type];
    keys(doc, ["title", "columns", "terms", "declaration", ...(type === "quotation" ? ["layout"] : [])]);
    text(doc.title);
    if (doc.declaration !== undefined) text(doc.declaration);
    templateColumns(doc.columns, type);
    arr(doc.terms, 100).forEach(text);
  }
  for (const [label, entries] of Object.entries(obj(t.labels))) {
    text(label);
    if (!label.trim()) fail("请填写中文名称");
    keys(entries, labelLanguages);
    for (const translation of Object.values(entries as object)) {
      keys(translation, ["text", "manual"]);
      text(translation.text);
      bool(translation.manual);
      if (translation.manual && numericIdentity(label) !== numericIdentity(translation.text))
        fail("外文名称里的数字和中文不一样，请先改中文原文");
    }
  }
  const problem = companyTemplateProblems(t, owner, owner ? all : undefined)[0];
  if (problem) fail(problem);
};

export const documentSettings = (v: any) => {
  keys(v, ["seller", "profiles", "partner", "contract", "layout", "accent"]);
  if (v.layout !== undefined && !["formal", "dongming"].includes(v.layout)) fail("单证模板无效");
  if (v.accent !== undefined && (typeof v.accent !== "string" || !/^#[0-9a-f]{6}$/i.test(v.accent)))
    fail("单证颜色无效");
  if (v.partner !== undefined) textFields(v.partner, ["name", "address"]);
  if (v.contract !== undefined) contractDefaults(v.contract);
  const sellers = ["dongming", "huawang"];
  if (!sellers.includes(v.seller)) fail("单证卖方无效");
  keys(v.profiles, sellers);
  for (const key of sellers) {
    const p = v.profiles[key];
    textFields(p, ["name", "address", "contact", "phone", "email", "registration"], ["bank"]);
    bank(p.bank);
  }
};

export const template = (v: any) => {
  keys(v, ["id", "name", "description", "accent", "status", "version", "fields", "sections", "paper", "layout", "layoutOptions", "logo"]);
  id(v.id);
  if (v.logo !== undefined) image(v.logo);
  ["name", "description", "accent"].forEach((k) => text(v[k]));
  if (
    !/^#[0-9a-f]{6}$/i.test(v.accent) ||
    !["draft", "published", "inactive"].includes(v.status) ||
    !["portrait", "landscape"].includes(v.paper)
  )
    fail("模板配置无效");
  integer(v.version, 1);
  extras(v.fields);
  arr(v.sections, 30).forEach(text);
  validateTemplateConfig(v);
  if (v.status !== "draft")
    for (const f of v.fields) {
      if (f.type === "select" && (!validOptions(f.options) || (f.value && !fieldDisplayValue(f))))
        fail("发布模板下拉选项或默认代码无效");
    }
};

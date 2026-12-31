import { parseImage } from "../images.ts";
import { languages, layoutLanguages, normalizeCompanyId } from "../../src/companies.ts";
import { fail, keys, text, id, arr, records, textFields, bool, image } from "./fields.ts";

// Legacy Huawang owners belong to Dongming.
export const workspaceCompanyIds = (companies?: { id: string }[] | null): string[] =>
  companies?.map((c) => normalizeCompanyId(c.id)) ?? ["dongming"];
// Orders can still carry the legacy Huawang seller snapshot.
export function checkQuoteCompanies(q: any, companyIds: string[]) {
  if (q.doc && q.doc.seller !== "huawang" && !companyIds.includes(q.doc.seller))
    fail("卖方对应的公司资料不存在");
  if (q.companyId !== undefined && !companyIds.includes(normalizeCompanyId(q.companyId)))
    fail("订单所属的公司资料不存在");
}

const companyTexts = ["name", "address", "contact", "phone", "zalo", "email", "partner", "partnerAddress"];
const foreignTexts = ["nameEn", "addressEn", "nameVi", "addressVi"];

export function company(v: any) {
  const optional = [...foreignTexts, "whatsapp"];
  textFields(v, companyTexts, optional);
  for (const key of optional) if (v[key] !== undefined) text(v[key]);
}

export const bank = (v: any) => {
  textFields(v, ["beneficiary", "account", "bank", "swift", "bankAddress"], ["beneficiaryAddress"]);
  if (v.beneficiaryAddress !== undefined) text(v.beneficiaryAddress);
};

export const profile = (v: any) => {
  const texts = [...companyTexts, ...foreignTexts, "registration"];
  keys(v, ["id", "bank", "defaults", "logo", "seal", "layout", "accent", "language", "disabled",
    "banks", "defaultTemplateId", "whatsapp", ...texts]);
  id(v.id);
  texts.forEach((k) => text(v[k]));
  if (v.whatsapp !== undefined) text(v.whatsapp);
  if (!v.name.trim()) fail("公司中文名称不能为空");
  bank(v.bank);
  keys(v.defaults, ["quotationTerms", "incoterm", "payment", "leadTime", "paymentMethods", "declaration"]);
  arr(v.defaults.quotationTerms, 100).forEach(text);
  ["incoterm", "payment", "leadTime"].forEach((k) => text(v.defaults[k]));
  for (const k of ["paymentMethods", "declaration"]) if (v.defaults[k] !== undefined) text(v.defaults[k]);
  image(v.logo);
  const seal = v.seal === undefined ? "" : v.seal;
  if (seal !== "") {
    if (typeof seal !== "string" || !seal.startsWith("data:image/png;base64,")) fail("公司印章必须是 PNG 图片");
    parseImage(seal);
  }
  if (!["formal", "dongming"].includes(v.layout)) fail("公司默认版式无效");
  if (typeof v.accent !== "string" || !/^#[0-9a-f]{6}$/i.test(v.accent)) fail("公司默认颜色无效");
  if (!languages.includes(v.language)) fail("公司默认语言无效");
  if (!layoutLanguages(v.layout).includes(v.language)) fail("经典双栏版式只有中文和越南文");
  bool(v.disabled);
  if (v.defaultTemplateId !== undefined) id(v.defaultTemplateId);
  if (v.banks !== undefined) {
    for (const account of records(v.banks, 100)) {
      const { id: _id, name, disabled, ...details } = account;
      bank(details);
      text(name);
      if (!name.trim()) fail("请填写收款账号名称");
      bool(disabled);
    }
  }
};

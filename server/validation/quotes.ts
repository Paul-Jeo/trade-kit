import { validProductColumn } from "./columns.ts";
import { languages, normalizeCompanyId } from "../../src/companies.ts";
import { orderStages, validDecimal, type Quote } from "../../src/domain.ts";
import { docTypes } from "../../src/company-templates.ts";
import { fail, keys, text, id, arr, records, validCurrency, textFields, bool, integer, image, options, extras } from "./fields.ts";
import { orderProductKeys, orderProduct } from "./products.ts";
import { customerPickFields } from "./customers.ts";
import { checkQuoteCompanies, bank, company } from "./companies.ts";
import { template, companyTemplate, templateColumns, fixedText } from "./templates.ts";

function terms(value: unknown) {
  for (const t of records(value, 100)) textFields(t, ["text"], ["id"]);
}

const orderTexts = [
  "sellerRegistration", "buyerAddress", "buyerRegistration", "incoterm", "payment", "leadTime", "origin",
  "transport", "loadingPlace", "destination", "vehicle", "shipDate", "marks", "place", "prepayment",
  "inspectionDays", "latePolicy", "law", "forum", "supplement",
];
const optionalOrderTexts = ["buyerEmail", "declaration", "paymentMethods"];
const order = (q: any) => {
  if (q.docType !== "order") fail("单据类型无效");
  const v = q.doc;
  keys(v, ["seller", "bank", "showImages", "knownVi", "docs", "label", "copiedFrom", "templates",
    "title", "packingColumns", "customerPick", "language", "stage", "stamp", ...orderTexts, ...optionalOrderTexts]);
  if (v.language !== undefined && !languages.includes(v.language)) fail("订单默认语言无效");
  if (v.stamp !== undefined) bool(v.stamp);
  if (v.stage !== undefined && !orderStages.includes(v.stage)) fail("订单阶段无效");
  if (v.customerPick !== undefined) {
    const pick = v.customerPick;
    keys(pick, ["customerId", "version", "fields"]);
    id(pick.customerId);
    integer(pick.version, 1);
    customerPickFields(pick.fields);
  }
  if (v.title !== undefined) text(v.title);
  if (v.packingColumns !== undefined) templateColumns(v.packingColumns, "packing");
  const snapshots = q.companyTemplate === undefined ? [] : [q.companyTemplate];
  if (v.templates !== undefined) {
    keys(v.templates, docTypes);
    snapshots.push(...Object.values(v.templates));
  }
  for (const snapshot of snapshots) {
    companyTemplate(snapshot);
    if (normalizeCompanyId(snapshot.companyId) !== normalizeCompanyId(q.companyId ?? v.seller)) fail("模板不属于订单的公司");
  }
  if (v.label !== undefined) {
    text(v.label);
    if (v.label.length > 200) fail("备注名最多200字");
  }
  if (v.copiedFrom !== undefined) {
    keys(v.copiedFrom, ["id", "number"]);
    id(v.copiedFrom.id);
    text(v.copiedFrom.number);
    if (!v.copiedFrom.number.trim() || v.copiedFrom.number.length > 200) fail("来源编号无效");
  }
  id(v.seller);
  orderTexts.forEach((k) => text(v[k]));
  optionalOrderTexts.forEach((k) => { if (v[k] !== undefined) text(v[k]); });
  if (v.bank !== undefined || !q.companyTemplate) bank(v.bank);
  bool(v.showImages);
  arr(v.knownVi, 20).forEach(fixedText);
  keys(v.docs, docTypes);
  for (const type of docTypes) {
    const e = v.docs[type];
    textFields(e, ["number", "date"], ["validUntil", "terms"]);
    if (e.validUntil !== undefined) text(e.validUntil);
    terms(e.terms);
  }
  if (q.mode !== "order" || q.schemes.length !== 1 || q.schemes[0].kind !== undefined)
    fail("订单应只有一组按数量计价的产品");
};

const packingFields = ["packing", "perCarton", "netPerCarton", "grossPerCarton", "length",
  "width", "height", "cartons", "netWeight", "grossWeight", "volume"];

function validateProduct(p: any, s: any, isOrder: boolean) {
  textFields(p, ["name", "model", "spec", "quantity", "unit", "price"],
    ["id", "image", "extras", "packing", "hsCode", "quoteOnly", ...(isOrder ? orderProductKeys : [])]);
  image(p.image);
  extras(p.extras);
  if (p.hsCode !== undefined) text(p.hsCode);
  if (p.quoteOnly !== undefined) bool(p.quoteOnly);
  if ((p.packing !== undefined || p.hsCode !== undefined || p.quoteOnly !== undefined) && !isOrder)
    fail("只有订单可以包含装箱数据、HS 编码和仅报价标记");
  if (p.packing !== undefined) textFields(p.packing, packingFields);
  if (isOrder) orderProduct(p);
  p.extras.forEach((f: any) => {
    if (f.columnKey && !s.productColumns?.some((c: any) => c.key === f.columnKey)) fail("产品字段没有对应列配置");
  });
}

function validateScheme(s: any, docType: Quote["docType"]) {
  textFields(s, ["name", "condition", "trade", "terms", "discount"],
    ["id", "products", "fees", "extras", "freight", "insurance", "productColumns", "kind", "image",
      "totalLabel", "showQuantityTotal", "aggregateTiers", "hideTotal"]);
  for (const key of ["freight", "insurance"]) {
    if (s[key] !== undefined) {
      if (docType !== "order") fail("只有订单可以包含运费和保险费");
      text(s[key]);
      if (s[key] !== "" && !validDecimal(s[key])) fail("运费和保险费须为有效金额");
    }
  }
  if (s.kind !== undefined && s.kind !== "product") fail("产品分组类型无效");
  if (s.image !== undefined) image(s.image);
  if (s.totalLabel !== undefined) text(s.totalLabel);
  for (const key of ["showQuantityTotal", "aggregateTiers", "hideTotal"]) if (s[key] !== undefined) bool(s[key]);
  extras(s.extras);
  const products = records(s.products, 500);
  if (s.kind === "product" && (products.some(p => p.image) || new Set(products.map(p => p.name)).size > 1))
    fail("一款产品的名称和图片应共用，请拆分不同产品");
  for (const fee of records(s.fees, 100)) textFields(fee, ["name", "amount"], ["id"]);
  if (s.productColumns !== undefined) {
    for (const c of records(s.productColumns, 60, "key")) {
      textFields(c, ["label"], ["key", "type", "options"]);
      if (!validProductColumn(c, docType)) fail("产品字段无效");
      options(c, "列");
    }
  }
  for (const p of products) validateProduct(p, s, docType === "order");
}

export function validateStoredQuote(q: any, companyIds?: string[]) {
  textFields(q, ["number", "title", "date", "customer", "customerContact", "phone", "updated"],
    ["id", "currency", "mode", "company", "template", "schemes", "extras", "revision", "previewRevision",
      "demo", "sharedTerms", "docType", "doc", "companyId", "companyTemplate"]);
  if (q.sharedTerms !== undefined) terms(q.sharedTerms);
  integer(q.revision, 1);
  integer(q.previewRevision ?? 0, 0);
  bool(q.demo);
  if (!validCurrency(q.currency) || !["order", "unit"].includes(q.mode)) fail("币种或模式无效");
  company(q.company);
  template(q.template);
  extras(q.extras);
  const schemes = records(q.schemes, 30);
  if (q.docType !== undefined || q.doc !== undefined) order(q);
  if (q.companyTemplate !== undefined && q.docType !== "order") fail("只有订单可以使用公司模板");
  if (q.companyId !== undefined) id(q.companyId);
  if (companyIds) checkQuoteCompanies(q, companyIds);
  for (const s of schemes) validateScheme(s, q.docType);
}

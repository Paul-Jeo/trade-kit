import { validProductColumn } from './product-column-validation.ts';
import { parseImage } from "./images.ts";
import { validateTemplateConfig } from "./template-validation.ts";
import { normalizeCompanyId } from "../src/companies.ts";
import type { Data } from "../src/domain.ts";
import { docTypes } from "../src/documents.ts";
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
// Legacy Huawang owners belong to Dongming.
export const workspaceCompanyIds = (companies?: { id: string }[] | null): string[] =>
  companies?.map((c) => normalizeCompanyId(c.id)) ?? ["dongming"];
// Orders can still carry the legacy Huawang seller snapshot.
export function checkQuoteCompanies(q: any, companyIds: string[]) {
  if (q.doc && q.doc.seller !== "huawang" && !companyIds.includes(q.doc.seller)) throw new ApiError(400, "卖方对应的公司资料不存在");
  if (q.companyId !== undefined && !companyIds.includes(normalizeCompanyId(q.companyId))) throw new ApiError(400, "订单所属的公司资料不存在");
}
// checkCompanies: a whole workspace must name existing seller companies. A single quote
// is checked here without the workspace; saving one checks companies in its transaction.
export function validateData(value: unknown, checkCompanies = true): Data {
  const fail = (message: string): never => {
    throw new ApiError(400, message);
  };
  const obj = (v: any) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) fail("对象格式错误");
    return v;
  };
  const keys = (v: any, allowed: string[]) => {
    obj(v);
    if (Object.keys(v).some((k) => !allowed.includes(k)))
      fail("对象包含未知字段");
  };
  const text = (v: any) => {
    if (typeof v !== "string" || v.length > 30000)
      fail("文字字段格式错误或超过30000字");
  };
  const id = (v: any) => {
    text(v);
    if (!v.trim() || v.length > 200) fail("ID 无效");
  };
  const arr = (v: any, max: number) => {
    if (!Array.isArray(v) || v.length > max) fail("列表格式错误或内容过多");
    return v as any[];
  };
  const unique = (xs: any[], key = "id") => {
    const keys = xs.map((x) => {
      obj(x);
      id(x[key]);
      return x[key];
    });
    if (new Set(keys).size !== keys.length) fail("ID 重复");
  };
  const bool = (v: any) => {
    if (typeof v !== "boolean") fail("布尔字段格式错误");
  };
  const integer = (v: any, min: number) => {
    if (!Number.isSafeInteger(v) || v < min) fail("修订或版本无效");
  };
  const image = (v: any) => {
    if (v !== "") parseImage(v);
  };
  const options = (v: any) => {
    const values = arr(v, 100);
    unique(values, "code");
    values.forEach((o) => {
      keys(o, ["code", "label"]);
      text(o.label);
    });
  };
  const extras = (v: any) => {
    const xs = arr(v, 100);
    unique(xs);
    xs.forEach((f) => {
      keys(f, [
        "id",
        "label",
        "type",
        "value",
        "required",
        "columnKey",
        "showInPdf",
        "options",
      ]);
      text(f.label);
      if (!["text", "number", "date", "image", "select"].includes(f.type))
        fail("字段类型无效");
      f.type === "image" ? image(f.value) : text(f.value);
      if (f.required !== undefined) bool(f.required);
      if (f.showInPdf !== undefined) bool(f.showInPdf);
      if (f.columnKey !== undefined) id(f.columnKey);
      if (f.type === "select") options(f.options);
      else if (f.options !== undefined) fail("非下拉字段不能包含选项");
    });
  };
  const company = (v: any) => {
    keys(v, [
      "name",
      "address",
      "contact",
      "phone",
      "zalo",
      "email",
      "partner",
      "partnerAddress",
      "nameEn",
      "addressEn",
      "nameVi",
      "addressVi",
    ]);
    ["nameEn", "addressEn", "nameVi", "addressVi"].forEach((k) => {
      if (v[k] !== undefined) text(v[k]);
    });
    [
      "name",
      "address",
      "contact",
      "phone",
      "zalo",
      "email",
      "partner",
      "partnerAddress",
    ].forEach((k) => text(v[k]));
  };
  const bank = (v: any) => {
    keys(v, ["beneficiary", "account", "bank", "swift", "bankAddress"]);
    ["beneficiary", "account", "bank", "swift", "bankAddress"].forEach((k) => text(v[k]));
  };
  const seller = (v: any) => {
    if (!["dongming", "huawang"].includes(v)) fail("单证卖方无效");
  };
  const languages = ["zh", "vi", "en", "es", "de", "fr"];
  const profile = (v: any) => {
    const texts = ["name", "address", "nameEn", "addressEn", "nameVi", "addressVi", "contact", "phone", "zalo", "email", "registration", "partner", "partnerAddress"];
    keys(v, ["id", "bank", "defaults", "logo", "layout", "accent", "language", "disabled", ...texts]);
    id(v.id);
    texts.forEach((k) => text(v[k]));
    if (!v.name.trim()) fail("公司中文名称不能为空");
    bank(v.bank);
    keys(v.defaults, ["quotationTerms", "incoterm", "payment", "leadTime"]);
    arr(v.defaults.quotationTerms, 100).forEach(text);
    ["incoterm", "payment", "leadTime"].forEach((k) => text(v.defaults[k]));
    image(v.logo);
    if (!["formal", "dongming"].includes(v.layout)) fail("公司默认版式无效");
    if (typeof v.accent !== "string" || !/^#[0-9a-f]{6}$/i.test(v.accent)) fail("公司默认颜色无效");
    if (!languages.includes(v.language)) fail("公司默认语言无效");
    if (v.layout === "dongming" && !["zh", "vi"].includes(v.language)) fail("东明经典版式只有中文和越南文");
    bool(v.disabled);
  };
  const fixedText = (v: any) => {
    keys(v, ["zh", "vi"]);
    text(v.zh);
    text(v.vi);
  };
  const documentSettings = (v: any) => {
    keys(v, ["seller", "profiles", "partner", "contract", "layout", "accent"]);
    if (v.layout !== undefined && !["formal", "dongming"].includes(v.layout)) fail("单证模板无效");
    if (v.accent !== undefined && (typeof v.accent !== "string" || !/^#[0-9a-f]{6}$/i.test(v.accent))) fail("单证颜色无效");
    if (v.partner !== undefined) {
      keys(v.partner, ["name", "address"]);
      text(v.partner.name);
      text(v.partner.address);
    }
    if (v.contract !== undefined) {
      keys(v.contract, ["place", "latePolicy", "law", "forum", "prepayment", "inspectionDays"]);
      ["place", "latePolicy", "law", "forum"].forEach((k) => fixedText(v.contract[k]));
      ["prepayment", "inspectionDays"].forEach((k) => text(v.contract[k]));
    }
    seller(v.seller);
    keys(v.profiles, ["dongming", "huawang"]);
    for (const key of ["dongming", "huawang"]) {
      const p = v.profiles[key];
      keys(p, ["name", "address", "contact", "phone", "email", "registration", "bank"]);
      ["name", "address", "contact", "phone", "email", "registration"].forEach((k) => text(p[k]));
      bank(p.bank);
    }
  };
  const orderTexts = ["sellerRegistration", "buyerAddress", "buyerRegistration", "incoterm", "payment", "leadTime", "origin", "transport", "loadingPlace", "destination", "vehicle", "shipDate", "marks", "place", "prepayment", "inspectionDays", "latePolicy", "law", "forum", "supplement"];
  const order = (q: any) => {
    if (q.docType !== "order") fail("单据类型无效");
    const v = q.doc;
    keys(v, ["seller", "bank", "showImages", "knownVi", "docs", "label", "copiedFrom", ...orderTexts]);
    if (v.label !== undefined) { text(v.label); if (v.label.length > 200) fail("备注名最多200字"); }
    if (v.copiedFrom !== undefined) {
      keys(v.copiedFrom, ["id", "number"]); id(v.copiedFrom.id); text(v.copiedFrom.number);
      if (!v.copiedFrom.number.trim() || v.copiedFrom.number.length > 200) fail("来源编号无效");
    }
    id(v.seller);
    orderTexts.forEach((k) => text(v[k]));
    bank(v.bank);
    bool(v.showImages);
    arr(v.knownVi, 20).forEach(fixedText);
    keys(v.docs, docTypes);
    for (const type of docTypes) {
      const e = v.docs[type];
      keys(e, ["number", "date", "validUntil", "terms"]);
      text(e.number);
      text(e.date);
      if (e.validUntil !== undefined) text(e.validUntil);
      unique(arr(e.terms, 100));
      e.terms.forEach((t: any) => { keys(t, ["id", "text"]); text(t.text); });
    }
    if (q.mode !== "order" || q.schemes.length !== 1 || q.schemes[0].kind !== undefined) fail("订单应只有一组按数量计价的产品");
  };
  const packing = (v: any) => {
    const ks = ["packing", "perCarton", "netPerCarton", "grossPerCarton", "length", "width", "height", "cartons", "netWeight", "grossWeight", "volume"];
    keys(v, ks);
    ks.forEach((k) => text(v[k]));
  };
  const template = (v: any) => {
    keys(v, [
      "id",
      "name",
      "description",
      "accent",
      "status",
      "version",
      "fields",
      "sections",
      "paper",
      "layout",
      "layoutOptions",
      "logo",
    ]);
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
        if (
          f.type === "select" &&
          (!f.options.length ||
            f.options.some((o: any) => !o.label.trim()) ||
            (f.value && !f.options.some((o: any) => o.code === f.value)))
        )
          fail("发布模板下拉选项或默认代码无效");
      }
  };
  const d = obj(value);
  if (
    Object.keys(d).some(
      (k) =>
        ![
          "version",
          "company",
          "templates",
          "quotes",
          "templateVersions",
          "templateDrafts",
          "commonTerms",
          "documentSettings",
          "companies",
        ].includes(k),
    )
  )
    fail("工作区字段无效");
  if (d.version !== 1) fail("数据版本无效");
  company(d.company);
  unique(arr(d.templates, 200));
  d.templates.forEach(template);
  if (d.templateDrafts !== undefined) {
    unique(arr(d.templateDrafts, 200));
    d.templateDrafts.forEach(template);
    if (d.templateDrafts.some((t: any) => t.status !== "draft"))
      fail("模板草稿状态无效");
  }
  if (d.templateVersions !== undefined) {
    const versions = arr(d.templateVersions, 2000);
    versions.forEach(template);
    if (
      versions.some((t: any) => !["published", "inactive"].includes(t.status))
    )
      fail("发布版本状态无效");
    if (
      new Set(versions.map((t: any) => JSON.stringify([t.id, t.version])))
        .size !== versions.length
    )
      fail("模板版本重复");
  }
  if (d.commonTerms !== undefined) {
    const terms = arr(d.commonTerms, 500);
    unique(terms);
    terms.forEach((t) => {
      keys(t, ["id", "name", "text"]);
      text(t.name);
      text(t.text);
    });
  }
  if (d.documentSettings !== undefined) documentSettings(d.documentSettings);
  if (d.companies !== undefined) {
    unique(arr(d.companies, 200));
    d.companies.forEach(profile);
  }
  const companyIds = workspaceCompanyIds(d.companies);
  unique(arr(d.quotes, 1000));
  d.quotes.forEach((q: any) => {
    keys(q, [
      "id",
      "number",
      "title",
      "date",
      "customer",
      "customerContact",
      "phone",
      "currency",
      "mode",
      "company",
      "template",
      "schemes",
      "extras",
      "revision",
      "previewRevision",
      "updated",
      "demo", "sharedTerms", "docType", "doc", "companyId",
    ]);
    [
      "number",
      "title",
      "date",
      "customer",
      "customerContact",
      "phone",
      "updated",
    ].forEach((k) => text(q[k]));
    if(q.sharedTerms !== undefined){
      unique(arr(q.sharedTerms, 100));
      q.sharedTerms.forEach((t:any)=>{keys(t,["id","text"]);text(t.text);});
    }
    integer(q.revision, 1);
    integer(q.previewRevision ?? 0, 0);
    bool(q.demo);
    if (
      !["USD", "CNY", "EUR", "VND"].includes(q.currency) ||
      !["order", "unit"].includes(q.mode)
    )
      fail("币种或模式无效");
    company(q.company);
    template(q.template);
    extras(q.extras);
    unique(arr(q.schemes, 30));
    if (q.docType !== undefined || q.doc !== undefined) order(q);
    if (q.companyId !== undefined) id(q.companyId);
    if (checkCompanies) checkQuoteCompanies(q, companyIds);
    q.schemes.forEach((s: any) => {
      keys(s, [
        "id",
        "name",
        "condition",
        "trade",
        "terms",
        "products",
        "fees",
        "discount",
        "extras",
        "freight", "insurance", "productColumns", "kind", "image", "totalLabel", "showQuantityTotal", "aggregateTiers",
      ]);
      ["name", "condition", "trade", "terms", "discount"].forEach((k) =>
        text(s[k]),
      );
      for (const key of ['freight', 'insurance']) {
        if (s[key] !== undefined) {
          if (q.docType !== 'order') fail('只有订单可以包含运费和保险费');
          text(s[key]);
          if (s[key] !== '' && !/^\d+(\.\d+)?$/.test(s[key])) fail('运费和保险费须为有效金额');
        }
      }
      if(s.kind!==undefined && s.kind!=='product')fail('产品分组类型无效');
      if(s.image!==undefined)image(s.image);
      if(s.totalLabel!==undefined)text(s.totalLabel);
      if(s.showQuantityTotal!==undefined)bool(s.showQuantityTotal);
      if(s.aggregateTiers!==undefined)bool(s.aggregateTiers);
      extras(s.extras);
      unique(arr(s.products, 500));
      if(s.kind==='product' && (s.products.some((p:any)=>p.image) || new Set(s.products.map((p:any)=>p.name)).size>1))fail('一款产品的名称和图片应共用，请拆分不同产品');
      unique(arr(s.fees, 100));
      s.fees.forEach((f: any) => {
        keys(f, ["id", "name", "amount"]);
        text(f.name);
        text(f.amount);
      });
      if (s.productColumns !== undefined) {
        const cols = arr(s.productColumns, 60);
        unique(cols, "key");
        cols.forEach((c) => {
          keys(c, ["key", "label", "type", "options"]);
          text(c.label);
          if (!validProductColumn(c, q.docType)) fail("产品字段无效");
          if (c.type === "select") options(c.options);
          else if (c.options !== undefined) fail("非下拉列不能包含选项");
          if (
            c.type !== undefined &&
            !["text", "number", "date", "image", "select"].includes(c.type)
          )
            fail("列类型无效");
        });
      }
      s.products.forEach((p: any) => {
        keys(p, [
          "packing",
          "hsCode",
          "quoteOnly",
          "id",
          "name",
          "model",
          "spec",
          "quantity",
          "unit",
          "price",
          "image",
          "extras",
        ]);
        ["name", "model", "spec", "quantity", "unit", "price"].forEach((k) =>
          text(p[k]),
        );
        image(p.image);
        extras(p.extras);
        if (p.hsCode !== undefined) text(p.hsCode);
        if (p.quoteOnly !== undefined) bool(p.quoteOnly);
        if ((p.packing !== undefined || p.hsCode !== undefined || p.quoteOnly !== undefined) && q.docType !== "order") fail("只有订单可以包含装箱数据、HS 编码和仅报价标记");
        if (p.packing !== undefined) packing(p.packing);
        p.extras.forEach((f: any) => {
          if (
            f.columnKey &&
            !s.productColumns?.some((c: any) => c.key === f.columnKey)
          )
            fail("产品字段没有对应列配置");
        });
      });
    });
  });
  // Reject unknown payload containers and unbounded nested values too.
  let nodes = 0;
  const walk = (v: any, depth: number) => {
    if (++nodes > 200000 || depth > 15) fail("数据结构过大");
    if (typeof v === "string" && v.length > 14 * 1024 * 1024) fail("字段过大");
    if (v && typeof v === "object")
      Object.entries(v).forEach(([k, x]) => {
        if (["__proto__", "constructor", "prototype"].includes(k))
          fail("非法字段");
        walk(x, depth + 1);
      });
  };
  walk(d, 0);
  return d as Data;
}

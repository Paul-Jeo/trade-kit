import { validCustomTemplate } from './custom-template-validation.ts';
import { numericIdentity } from "../src/translation-numbers.ts";
import { validProductColumn } from './product-column-validation.ts';
import { parseImage } from "./images.ts";
import { validateLayoutOptions, validateTemplateConfig } from "./template-validation.ts";
import { normalizeCompanyId } from "../src/companies.ts";
import { currencyNames, type Data } from "../src/domain.ts";
import { companyTemplateProblems, docTypes, validTemplateColumn } from "../src/company-templates.ts";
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
  const arr = (v: any, max = Infinity) => {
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
  const imageHash = (v: any) => {
    if (typeof v !== "string" || v.length !== 64 || !/^[a-f0-9]{64}$/.test(v)) fail("图片编号无效");
  };
  const paramRows = (value: any) => {
    const rows = arr(value, 200);
    unique(rows);
    for (const row of rows) {
      keys(row, ["id", "name", "value"]);
      text(row.name);
      text(row.value);
    }
    return rows;
  };
  const libraryFieldKeys = ["name", "model", "unit", "price", "images", "params", "hsCode"];
  const libraryFields = (v: any) => {
    ["name", "model", "unit", "price"].forEach(k => text(v[k]));
    if (v.hsCode !== undefined) text(v.hsCode);
    arr(v.images).forEach(imageHash);
    return paramRows(v.params);
  };
  const libraryProduct = (v: any) => {
    keys(v, ["id", "version", "owner", "variants", "disabled", "updated", ...libraryFieldKeys]);
    integer(v.version, 1);
    if (v.owner !== undefined) id(v.owner);
    bool(v.disabled);
    text(v.updated);
    const base = libraryFields(v);
    if (v.variants === undefined) return;
    const variants = arr(v.variants, 20);
    unique(variants);
    for (const variant of variants) {
      keys(variant, ["id", "label", "price", "params"]);
      text(variant.label);
      text(variant.price);
      if (variant.params !== undefined) {
        const overrides = paramRows(variant.params);
        if (new Set([...base, ...overrides].map(row => row.id)).size > 200) fail("参数最多200行");
      }
    }
  };
  const orderProductKeys = ["libraryId", "params", "images", "printImages", "block", "variantOf", "picked"];
  const orderProduct = (p: any) => {
    if (p.libraryId !== undefined) id(p.libraryId);
    if (p.params !== undefined) paramRows(p.params);
    if (p.images !== undefined) arr(p.images).forEach(imageHash);
    if (p.printImages !== undefined) arr(p.printImages, 3).forEach(imageHash);
    if (p.block !== undefined) {
      keys(p.block, ["id", "title"]);
      id(p.block.id);
      if (p.block.title !== undefined) text(p.block.title);
    }
    if (p.variantOf !== undefined) id(p.variantOf);
    if (p.picked !== undefined) {
      keys(p.picked, ["libraryId", "version", "snapshot"]);
      id(p.picked.libraryId);
      integer(p.picked.version, 1);
      if (p.libraryId !== undefined && p.libraryId !== p.picked.libraryId) fail("库产品编号不一致");
      const snapshot = p.picked.snapshot;
      keys(snapshot, ["variantId", "label", "library", ...libraryFieldKeys]);
      if (snapshot.variantId !== undefined) id(snapshot.variantId);
      if (snapshot.label !== undefined) text(snapshot.label);
      libraryFields(snapshot);
      if (snapshot.library !== undefined) {
        keys(snapshot.library, ["label", ...libraryFieldKeys]);
        if (snapshot.library.label !== undefined) text(snapshot.library.label);
        libraryFields(snapshot.library);
      }
    }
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
      "whatsapp",
      "email",
      "partner",
      "partnerAddress",
      "nameEn",
      "addressEn",
      "nameVi",
      "addressVi",
    ]);
    ["nameEn", "addressEn", "nameVi", "addressVi", "whatsapp"].forEach((k) => {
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
  const customerFieldKeys = ["name", "address", "contact", "phone", "registration"];
  const customerFields = (value: any) => {
    customerFieldKeys.forEach(key => text(value[key]));
    if (!value.name.trim()) fail("请填写客户名称");
  };
  const crmTiers = ["A", "B", "C", "D"];
  const crmStages = [
    "① 新线索/未破冰",
    "② 需求摸底",
    "③ 已报价/方案",
    "④ 议价/核运费",
    "⑤ 逼单待定金",
    "⑥ 已成交",
    "⑦ 沉默待激活",
  ];
  const customerCrm = (value: any) => {
    const c = obj(value);
    keys(c, [
      "recordId", "tier", "archivedPrevTier", "stage", "todoStatus", "lastSpeaker",
      "owner", "silentDays", "nextFollowup", "lastInteraction", "cityPort", "volume",
      "brands", "cycle", "role", "needs", "latestSummary", "nextAction", "historyLog",
      "whatsapp", "whatsappUrl", "metaUrl", "feishuSnapshotHash", "localCrmEdited", "pendingSyncFields",
    ]);
    if (c.tier !== undefined && !crmTiers.includes(c.tier)) fail("客户档位无效");
    if (c.archivedPrevTier !== undefined && !["A", "B", "C"].includes(c.archivedPrevTier)) fail("原归档档位无效");
    if (c.stage !== undefined && !crmStages.includes(c.stage)) fail("销售阶段无效");
    if (c.silentDays !== undefined && (typeof c.silentDays !== "number" || !Number.isFinite(c.silentDays) || c.silentDays < 0)) fail("静默天数无效");
    if (c.localCrmEdited !== undefined) bool(c.localCrmEdited);
    if (c.pendingSyncFields !== undefined) arr(c.pendingSyncFields, 30).forEach(text);
    for (const k of [
      "recordId", "todoStatus", "lastSpeaker", "owner", "nextFollowup", "lastInteraction",
      "cityPort", "volume", "brands", "cycle", "role", "needs", "latestSummary",
      "nextAction", "historyLog", "whatsapp", "whatsappUrl", "metaUrl", "feishuSnapshotHash",
    ]) {
      if (c[k] !== undefined) text(c[k]);
    }
  };
  const customer = (value: any) => {
    keys(value, ["id", "email", "note", "language", "currency", "disabled", "version", "updated", "crm", ...customerFieldKeys]);
    customerFields(value);
    ["email", "note", "updated"].forEach(key => text(value[key]));
    bool(value.disabled);
    integer(value.version, 1);
    if (value.language !== undefined && !languages.includes(value.language)) fail("客户常用语言无效");
    if (value.currency !== undefined && (typeof value.currency !== "string" || !Object.hasOwn(currencyNames, value.currency))) fail("客户常用币种无效");
    if (value.crm !== undefined) customerCrm(value.crm);
  };
  const crmLogs = (value: any) => {
    const list = arr(value, 5000);
    unique(list);
    for (const item of list) {
      keys(item, ["id", "time", "customerId", "customerName", "channel", "actionType", "summary", "detail", "owner"]);
      ["time", "customerName", "channel", "actionType", "summary", "owner"].forEach(k => text(item[k]));
      text(item.detail);
      if (item.customerId !== undefined) id(item.customerId);
    }
  };
  const glossary = (value: any) => {
    const entries = arr(value);
    unique(entries);
    const identities = new Set();
    const origin = (v: any) => {
      if (!["gemini", "deepseek", "manual"].includes(v)) fail("译法来源无效");
    };
    for (const entry of entries) {
      keys(entry, ["id", "source", "language", "text", "scope", "productId", "customerId", "origin", "updated", "revision", "history"]);
      text(entry.source);
      text(entry.text);
      text(entry.updated);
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
        keys(revision, ["text", "origin", "at"]);
        text(revision.text);
        text(revision.at);
        origin(revision.origin);
      }
    }
  };
  const profile = (v: any) => {
    const texts = ["name", "address", "nameEn", "addressEn", "nameVi", "addressVi", "contact", "phone", "zalo", "email", "registration", "partner", "partnerAddress"];
    keys(v, ["id", "bank", "defaults", "logo", "seal", "layout", "accent", "language", "disabled", "banks", "defaultTemplateId", "whatsapp", ...texts]);
    id(v.id);
    texts.forEach((k) => text(v[k]));
    if (v.whatsapp !== undefined) text(v.whatsapp);
    if (!v.name.trim()) fail("公司中文名称不能为空");
    bank(v.bank);
    keys(v.defaults, ["quotationTerms", "incoterm", "payment", "leadTime"]);
    arr(v.defaults.quotationTerms, 100).forEach(text);
    ["incoterm", "payment", "leadTime"].forEach((k) => text(v.defaults[k]));
    image(v.logo);
    const seal = v.seal === undefined ? "" : v.seal;
    if (seal !== "") {
      if (typeof seal !== "string" || !seal.startsWith("data:image/png;base64,")) fail("公司印章必须是 PNG 图片");
      parseImage(seal);
    }
    if (!["formal", "dongming"].includes(v.layout)) fail("公司默认版式无效");
    if (typeof v.accent !== "string" || !/^#[0-9a-f]{6}$/i.test(v.accent)) fail("公司默认颜色无效");
    if (!languages.includes(v.language)) fail("公司默认语言无效");
    if (v.layout === "dongming" && !["zh", "vi"].includes(v.language)) fail("东明经典版式只有中文和越南文");
    bool(v.disabled);
    if (v.defaultTemplateId !== undefined) id(v.defaultTemplateId);
    if (v.banks !== undefined) {
      const accounts = arr(v.banks, 100);
      unique(accounts);
      for (const account of accounts) {
        const {id: _id, name, disabled, ...details} = account;
        bank(details);
        text(name);
        if (!name.trim()) fail("请填写收款账号名称");
        bool(disabled);
      }
    }
  };
  const fixedText = (v: any) => {
    keys(v, ["zh", "vi"]);
    text(v.zh);
    text(v.vi);
  };
  const contractDefaults = (v: any) => {
    keys(v, ["place", "latePolicy", "law", "forum", "prepayment", "inspectionDays"]);
    ["place", "latePolicy", "law", "forum"].forEach(k => fixedText(v[k]));
    ["prepayment", "inspectionDays"].forEach(k => text(v[k]));
  };
  const templateColumns = (value: any, type: typeof docTypes[number]) => {
    const columns = arr(value, 60);
    unique(columns, "key");
    for (const column of columns) {
      keys(column, ["key", "label", "visible"]);
      text(column.label);
      bool(column.visible);
      if (!column.label.trim() || !validTemplateColumn(type, column.key)) fail("请检查单据栏目");
    }
  };
  const companyTemplate = (t: any) => {
    keys(t, ["id", "companyId", "name", "revision", "disabled", "layout", "accent", "logo", "layoutOptions", "paper", "language", "bankId", "trade", "contract", "docs", "labels", "customTemplate"]);
    if (t.customTemplate !== undefined && !validCustomTemplate(t.customTemplate)) fail("这份自定义模板无法使用，请重新导入。");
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
    keys(t.trade, ["incoterm", "payment", "leadTime"]);
    [t.trade.incoterm, t.trade.payment, t.trade.leadTime].forEach(text);
    contractDefaults(t.contract);
    keys(t.docs, docTypes);
    for (const type of docTypes) {
      const doc = t.docs[type];
      keys(doc, ["title", "columns", "terms", ...(type === "quotation" ? ["layout"] : [])]);
      text(doc.title);
      templateColumns(doc.columns, type);
      arr(doc.terms, 100).forEach(text);
    }
    for (const [label, entries] of Object.entries(obj(t.labels))) {
      text(label);
      if (!label.trim()) fail("请填写中文名称");
      keys(entries, languages.slice(1));
      for (const translation of Object.values(entries as object)) {
        keys(translation, ["text", "manual"]);
        text(translation.text);
        bool(translation.manual);
        if (translation.manual && numericIdentity(label) !== numericIdentity(translation.text))
          fail("外文名称里的数字和中文不一样，请先改中文原文");
      }
    }
    const problem = companyTemplateProblems(t)[0];
    if (problem) fail(problem);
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
    if (v.contract !== undefined) contractDefaults(v.contract);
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
    keys(v, ["seller", "bank", "showImages", "knownVi", "docs", "label", "copiedFrom", "templates", "title", "packingColumns", "customerPick", "language", "stage", "stamp", ...orderTexts]);
    if (v.language !== undefined && !languages.includes(v.language)) fail("订单默认语言无效");
    if (v.stamp !== undefined) bool(v.stamp);
    if (v.stage !== undefined && !["quote", "deal", "shipping"].includes(v.stage)) fail("订单阶段无效");
    if (v.customerPick !== undefined) {
      const pick = v.customerPick;
      keys(pick, ["customerId", "version", "fields"]);
      id(pick.customerId);
      integer(pick.version, 1);
      keys(pick.fields, customerFieldKeys);
      customerFields(pick.fields);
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
      if (snapshot.companyId !== normalizeCompanyId(q.companyId ?? v.seller)) fail("模板不属于订单的公司");
    }
    if (v.label !== undefined) { text(v.label); if (v.label.length > 200) fail("备注名最多200字"); }
    if (v.copiedFrom !== undefined) {
      keys(v.copiedFrom, ["id", "number"]); id(v.copiedFrom.id); text(v.copiedFrom.number);
      if (!v.copiedFrom.number.trim() || v.copiedFrom.number.length > 200) fail("来源编号无效");
    }
    id(v.seller);
    orderTexts.forEach((k) => text(v[k]));
    if (v.bank !== undefined || !q.companyTemplate) bank(v.bank);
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
          "companyTemplates",
          "productLibrary",
          "customers",
          "crmLogs",
          "glossary",
          "glossaryRevision",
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
  if (d.companyTemplates !== undefined) {
    const templates = arr(d.companyTemplates, 2000);
    unique(templates);
    for (const t of templates) {
      companyTemplate(t);
      const owner = d.companies?.find((c: any) => c.id === t.companyId);
      if (!owner) fail("模板所属的公司不存在");
      const problem = companyTemplateProblems(t, owner, templates)[0];
      if (problem) fail(problem);
    }
    for (const c of d.companies ?? []) {
      if (!templates.some(t => t.id === c.defaultTemplateId && t.companyId === c.id && !t.disabled)) fail("每家公司都需要一份可用的默认模板");
    }
  } else if (d.companies?.some((c: any) => c.defaultTemplateId !== undefined)) {
    fail("每家公司都需要一份可用的默认模板");
  }
  if (d.productLibrary !== undefined) {
    const products = arr(d.productLibrary);
    unique(products);
    products.forEach(libraryProduct);
  }
  if (d.customers !== undefined) {
    const customers = arr(d.customers, 5000);
    unique(customers);
    customers.forEach(customer);
  }
  if (d.crmLogs !== undefined) crmLogs(d.crmLogs);
  if (d.glossary !== undefined) glossary(d.glossary);
  if (d.glossaryRevision !== undefined) integer(d.glossaryRevision, 0);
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
      "demo", "sharedTerms", "docType", "doc", "companyId", "companyTemplate",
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
    if (q.companyTemplate !== undefined && q.docType !== "order") fail("只有订单可以使用公司模板");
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
        "freight", "insurance", "productColumns", "kind", "image", "totalLabel", "showQuantityTotal", "aggregateTiers", "hideTotal",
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
      if(s.hideTotal!==undefined)bool(s.hideTotal);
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
          ...(q.docType === "order" ? orderProductKeys : []),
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
        if (q.docType === "order") orderProduct(p);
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

import { test } from "node:test";
import assert from "node:assert/strict";
import { validateQuote } from "./pdf-api.ts";
import {seed} from "../src/seed.fixture.ts";

test("PDF endpoint validates shape and business rules before rendering", () => {
  assert.throws(() => validateQuote(null));
  const q = seed().quotes[0];
  assert.equal(validateQuote(q).id, q.id);
  q.schemes[0].products[0].price = "";
  assert.throws(() => validateQuote(q), /单价/);
});
test("PDF endpoint rejects remote images, orphan fields and unsupported modules", () => {
  const q = seed().quotes[0];
  q.schemes[0].products[0].image = "https://example.com/a.png";
  assert.throws(() => validateQuote(q), /图片/);
  q.schemes[0].products[0].image = "";
  q.schemes[0].products[0].extras.push({
    id: "orphan",
    columnKey: "custom-missing",
    type: "text",
    label: "内容",
    value: "不可静默遗漏",
  });
  assert.throws(() => validateQuote(q), /对应列/);
  q.schemes[0].products[0].extras = [];
  q.template.sections[0] = "页脚";
  assert.throws(() => validateQuote(q), /模块/);
});

test("quotation number replaces title and controls the download filename", async () => {
  const { chinesePdfFilename } = await import("./pdf-api.ts");
  const q = seed().quotes[0];
  q.title = "";
  q.number = "202610081";
  assert.equal(validateQuote(q).number, "202610081");
  assert.equal(chinesePdfFilename(q.number), "报价单_202610081_中文版.pdf");
  q.number = "";
  assert.throws(() => validateQuote(q), /报价编号/);
  q.number = "2026/001";
  assert.throws(() => validateQuote(q), /特殊字符/);
});

test("select values retain stable codes and reject unmapped PDF values", () => {
  const q = seed().quotes[0];
  q.extras = [
    {
      id: "selection",
      label: "颜色",
      type: "select",
      options: [{ code: "clear", label: "透明" }],
      value: "",
    },
  ];
  assert.equal(validateQuote(q).extras[0].value, "");
  q.extras[0].value = "clear";
  assert.equal(validateQuote(q).extras[0].value, "clear");
  q.extras[0].value = "透明";
  assert.throws(() => validateQuote(q), /选项代码|重新选择/);
});

// Phase 001 (T019): languages a PDF can be printed in, file names and cache keys.
test("PDF languages: Vietnamese everywhere, the four new languages only for formal order documents with an English name and address", async (t) => {
  const { checkPdfLanguage } = await import("./pdf-api.ts");
  const { createOrder } = await import("../src/documents.ts");
  const { store } = await import("./store.ts");
  const data = seed();
  const order = createOrder(data.templates[0], data);
  Object.assign(order.company, { nameEn: "Example Co., Ltd.", addressEn: "1 Example Road" });
  for (const language of [undefined, "", null]) assert.equal(await checkPdfLanguage(order, "proforma", language), undefined);
  await assert.rejects(checkPdfLanguage(order, "proforma", "it"), /目标语言无效/);
  assert.equal(await checkPdfLanguage(order, "contract", "vi"), "vi");
  for (const language of ["en", "es", "de", "fr"]) assert.equal(await checkPdfLanguage(order, "packing", language), language);
  assert.equal(await checkPdfLanguage(order, "contract", "de"), "de");
  await assert.rejects(checkPdfLanguage(data.quotes[0], undefined, "en"), /旧报价单只有中文和越南文/);
  await assert.rejects(checkPdfLanguage({ ...order, companyTemplate: undefined, template: { ...order.template, layout: "dongming" } }, "proforma", "fr"), /只有中文和越南文，换成正式版式/);
  await assert.rejects(checkPdfLanguage({ ...order, company: { ...order.company, addressEn: " " } }, "proforma", "es"), /还没有英文地址/);
  // Orders saved before company profiles follow the old workspace layout.
  const old = { ...order, companyId: undefined, companyTemplate: undefined };
  t.mock.method(store.pool, "query", async () => ({ rows: [{ data: { ...data, documentSettings: { layout: "dongming" } } }] }));
  await assert.rejects(checkPdfLanguage(old, "proforma", "de"), /只有中文和越南文/);
  await assert.rejects(checkPdfLanguage(old, "contract", "de"), /只有中文和越南文/);
});
test("foreign PDF file names are English and cache keys keep languages apart", async () => {
  const { foreignPdfFilename, cacheKey } = await import("./render-service.ts");
  assert.equal(foreignPdfFilename("proforma", "PI-2026111301", "de"), "Proforma_Invoice_PI-2026111301_DE.pdf");
  assert.equal(foreignPdfFilename("quotation", " QT-1 ", "en"), "Quotation_QT-1_EN.pdf");
  assert.equal(foreignPdfFilename("commercial", "CI-1", "fr"), "Commercial_Invoice_CI-1_FR.pdf");
  assert.equal(foreignPdfFilename("packing", "PL-1", "es"), "Packing_List_PL-1_ES.pdf");
  const q = seed().quotes[0];
  const loc = { id: "l", quoteId: q.id, revision: 1, version: 1, status: "succeeded" as const, entries: [], model: "m" };
  const vi = cacheKey(q, "f", loc, "proforma");
  assert.equal(cacheKey(q, "f", { ...loc, language: "vi" }, "proforma"), vi, "Vietnamese keys are unchanged");
  const keys = new Set(["en", "es", "de", "fr"].map((language) => cacheKey(q, "f", { ...loc, language } as any, "proforma")));
  assert.equal(keys.size, 4);
  assert.ok(!keys.has(vi));
  assert.notEqual(cacheKey(q, "f", undefined, "proforma"), vi);
});

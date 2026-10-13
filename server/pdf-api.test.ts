import { test } from "node:test";
import assert from "node:assert/strict";
import { validateQuote } from "./pdf-api.ts";
import { seed } from "../src/domain.ts";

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

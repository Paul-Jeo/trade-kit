import { requiredProductKeys } from "./validation/columns.ts";
import { fail } from "./validation/fields.ts";
import { validateQuoteData } from "./validation.ts";
import { fieldDisplayValue, quoteErrors, type Extra, type Quote } from "../src/domain.ts";

// Drafts may keep incomplete selections. A printed option must have a display label.
function printableOptions(fields: Extra[]) {
  for (const f of fields) {
    if (f.type === "select" && f.value && !fieldDisplayValue(f).trim())
      fail("下拉字段选项代码无效或缺少显示名称");
  }
}

export function validateQuote(value: unknown): Quote {
  if (!value || typeof value !== "object") fail("报价数据格式错误");
  const q = value as Quote;
  validateQuoteData(q);
  printableOptions(q.extras);
  if (!q.schemes.length) fail("请添加报价方案");
  for (const s of q.schemes) {
    printableOptions(s.extras);
    if (s.productColumns) {
      const keys = new Set(s.productColumns.map(c => c.key));
      if (requiredProductKeys.some(key => !keys.has(key))) fail("基础产品字段缺失");
    }
    for (const p of s.products) printableOptions(p.extras);
  }
  const errors = quoteErrors(q);
  if (errors.length) fail(errors.join("；"));
  return q;
}

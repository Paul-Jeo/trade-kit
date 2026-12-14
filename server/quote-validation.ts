import { ApiError } from "./api-error.ts";
import { validateQuoteData } from "./validation.ts";
import { quoteErrors, type Extra, type Quote } from "../src/domain.ts";

// Drafts may keep incomplete selections. A printed option must have a display label.
function printableOptions(fields: Extra[]) {
  for (const f of fields) {
    if (f.type === "select" && f.value && !f.options?.find(o => o.code === f.value)?.label.trim())
      throw new ApiError(400, "下拉字段选项代码无效或缺少显示名称");
  }
}

export function validateQuote(value: unknown): Quote {
  if (!value || typeof value !== "object") throw new ApiError(400, "报价数据格式错误");
  const q = value as Quote;
  validateQuoteData(q);
  printableOptions(q.extras);
  if (!q.schemes.length) throw new ApiError(400, "请添加报价方案");
  for (const s of q.schemes) {
    printableOptions(s.extras);
    if (s.productColumns) {
      const keys = new Set(s.productColumns.map(c => c.key));
      for (const key of ["index", "name", "image", "spec", "quantity", "price", "amount"])
        if (!keys.has(key)) throw new ApiError(400, "基础产品字段缺失");
    }
    for (const p of s.products) printableOptions(p.extras);
  }
  const errors = quoteErrors(q);
  if (errors.length) throw new ApiError(400, errors.join("；"));
  return q;
}

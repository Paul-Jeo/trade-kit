import { validateTemplateConfig } from "./template-validation.ts";
import { ApiError, validateData } from "./validation.ts";
import { quoteErrors, type Quote } from "../src/domain.ts";

const requireValue = (ok: unknown, message: string) => {
  if (!ok) throw new ApiError(400, message);
};
export function validateQuote(value: unknown): Quote {
  requireValue(value && typeof value === "object", "报价数据格式错误");
  const q = value as Quote;
  validateData({ version: 1, company: q.company, templates: [], quotes: [q] });
  const text = (v: unknown) => {
    requireValue(
      typeof v === "string" && v.length <= 30000,
      "字段应为文字，且不超过30000字",
    );
  };
  const image = (v: unknown) => {
    requireValue(
      typeof v === "string" &&
        (v === "" ||
          /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v)),
      "图片格式错误",
    );
    requireValue((v as string).length < 14 * 1024 * 1024, "单张图片超过10MB");
  };
  const array = (v: unknown, max: number) => {
    requireValue(Array.isArray(v) && v.length <= max, "列表格式错误或内容过多");
  };
  const extras = (fs: Quote["extras"]) => {
    array(fs, 100);
    fs.forEach((f) => {
      text(f.id);
      text(f.label);
      if ((f as any).showInPdf !== undefined)
        requireValue(
          typeof (f as any).showInPdf === "boolean",
          "PDF 显示配置应为布尔值",
        );
      requireValue(
        ["text", "number", "date", "image", "select"].includes(f.type),
        "字段类型错误",
      );
      if (f.columnKey) text(f.columnKey);
      if (f.type === "select" && f.value) {
        const option = f.options?.find((o) => o.code === f.value);
        requireValue(
          option && option.label.trim(),
          "下拉字段选项代码无效或缺少显示名称",
        );
      }
      f.type === "image" ? image(f.value) : text(f.value);
    });
  };
  [
    "id",
    "number",
    "title",
    "date",
    "customer",
    "customerContact",
    "phone",
  ].forEach((k) => text(q[k as keyof Quote]));
  requireValue(
    Number.isSafeInteger(q.revision) && q.revision > 0,
    "报价修订无效",
  );
  requireValue(["USD", "CNY", "EUR", "VND"].includes(q.currency), "币种无效");
  requireValue(["order", "unit"].includes(q.mode), "报价模式无效");
  requireValue(q.company && q.template, "缺少公司或模板");
  [
    "name",
    "address",
    "contact",
    "phone",
    "zalo",
    "email",
    "partner",
    "partnerAddress",
  ].forEach((k) => text(q.company[k as keyof Quote["company"]]));
  requireValue(/^#[0-9a-f]{6}$/i.test(q.template.accent), "模板颜色无效");
  requireValue(
    ["portrait", "landscape"].includes(q.template.paper),
    "纸张方向无效",
  );
  requireValue(Number.isSafeInteger(q.template.version), "模板版本无效");
  validateTemplateConfig(q.template);
  extras(q.extras);
  array(q.schemes, 30);
  requireValue(q.schemes.length, "请添加报价方案");
  q.schemes.forEach((s) => {
    [s.id, s.name, s.condition, s.trade, s.terms, s.discount].forEach(text);
    extras(s.extras);
    array(s.products, 500);
    array(s.fees, 100);
    if (s.productColumns) {
      array(s.productColumns, 60);
      const keys = s.productColumns.map((c) => c.key);
      requireValue(new Set(keys).size === keys.length, "产品字段重复");
      for (const key of [
        "index",
        "name",
        "image",
        "spec",
        "quantity",
        "price",
        "amount",
      ])
        requireValue(keys.includes(key), "基础产品字段缺失");
      s.productColumns.forEach((c) => {
        text(c.key);
        text(c.label);
        requireValue(
          c.type
            ? ["text", "number", "date", "image", "select"].includes(c.type) &&
                c.key.startsWith("custom-")
            : [
                "index",
                "name",
                "image",
                "model",
                "spec",
                "quantity",
                "price",
                "amount",
              ].includes(c.key),
          "产品字段无效",
        );
      });
    }
    s.products.forEach((p) => {
      [p.id, p.name, p.model, p.spec, p.quantity, p.unit, p.price].forEach(
        text,
      );
      image(p.image);
      extras(p.extras);
      p.extras.forEach((f) => {
        if (f.columnKey)
          requireValue(
            s.productColumns?.some((c) => c.key === f.columnKey),
            "产品字段没有对应列配置",
          );
      });
    });
    s.fees.forEach((f) => [f.id, f.name, f.amount].forEach(text));
  });
  const errors = quoteErrors(q);
  requireValue(!errors.length, errors.join("；"));
  return q;
}

import { ApiError } from "./validation.ts";
export function validateTemplateConfig(t: any) {
  const require = (ok: unknown, message: string) => {
    if (!ok) throw new ApiError(400, message);
  };
  const sections = [
    "公司抬头",
    "客户与报价信息",
    "产品报价方案",
    "条款与说明",
    "页脚",
  ];
  require(Array.isArray(t.sections) &&
    t.sections.length === 5 &&
    new Set(t.sections).size === 5 &&
    t.sections.every((s: unknown) =>
      sections.includes(s as string),
    ), "模板模块必须各出现一次");
  require(t.layout === undefined ||
    ["dongming", "standard", "modern", "formal"].includes(t.layout), "模板版式无效");
  if (t.layoutOptions !== undefined) {
    const o = t.layoutOptions;
    require(o &&
      typeof o === "object" &&
      !Array.isArray(o), "模板选项格式错误");
    require(Object.keys(o).every((k) =>
      ["fontSize", "margin", "imageSize", "columnWidths"].includes(k),
    ), "模板选项无效");
    for (const [key, values] of Object.entries({
      fontSize: ["compact", "standard", "large"],
      margin: ["compact", "standard", "wide"],
      imageSize: ["small", "medium"],
    }))
      require(o[key] === undefined || values.includes(o[key]), "模板档位无效");
    if (o.columnWidths !== undefined) {
      require(o.columnWidths &&
        typeof o.columnWidths === "object" &&
        !Array.isArray(o.columnWidths), "列宽格式错误");
      require(Object.keys(o.columnWidths).length <= 60, "列宽项过多");
      for (const [key, v] of Object.entries(o.columnWidths)) {
        require([
          "index",
          "name",
          "image",
          "model",
          "spec",
          "quantity",
          "price",
          "amount",
        ].includes(key) || /^custom-[\w-]{1,190}$/.test(key), "列宽字段无效");
        require(typeof v === "number" &&
          Number.isFinite(v) &&
          v >= 0.25 &&
          v <= 8, "列宽权重无效");
      }
    }
  }
}

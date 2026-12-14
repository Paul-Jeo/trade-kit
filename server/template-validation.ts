import { templateSections } from "../src/domain.ts";
import { validColumnWidthKey } from "./validation/columns.ts";
import { fail } from "./validation/fields.ts";

export function validateTemplateConfig(t: any) {
  if (!Array.isArray(t.sections) || t.sections.length !== templateSections.length ||
    new Set(t.sections).size !== templateSections.length || !t.sections.every((s: string) => templateSections.includes(s)))
    fail("模板模块必须各出现一次");
  if (t.layout !== undefined && !["dongming", "standard", "modern", "formal"].includes(t.layout)) fail("模板版式无效");
  if (t.layoutOptions !== undefined) validateLayoutOptions(t.layoutOptions);
}
const layoutChoices = {
  fontSize: ["compact", "standard", "large"],
  margin: ["compact", "standard", "wide"],
  imageSize: ["small", "medium"],
};
export function validateLayoutOptions(o: any) {
  if (!o || typeof o !== "object" || Array.isArray(o)) fail("模板选项格式错误");
  if (Object.keys(o).some(k => k !== "columnWidths" && !Object.hasOwn(layoutChoices, k))) fail("模板选项无效");
  for (const [key, values] of Object.entries(layoutChoices))
    if (o[key] !== undefined && !values.includes(o[key])) fail("模板档位无效");
  const widths = o.columnWidths;
  if (widths === undefined) return;
  if (!widths || typeof widths !== "object" || Array.isArray(widths)) fail("列宽格式错误");
  if (Object.keys(widths).length > 60) fail("列宽项过多");
  for (const [key, v] of Object.entries(widths)) {
    if (!validColumnWidthKey(key)) fail("列宽字段无效");
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0.25 || v > 8) fail("列宽权重无效");
  }
}

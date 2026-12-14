import { currencyNames } from "../../src/domain.ts";
import { ApiError } from "../api-error.ts";
import { parseImage } from "../images.ts";

export const fail = (message: string): never => {
  throw new ApiError(400, message);
};
export const obj = (v: any) => {
  if (!v || typeof v !== "object" || Array.isArray(v)) fail("对象格式错误");
  return v;
};
export const keys = (v: any, allowed: string[], error = "对象包含未知字段") => {
  if (Object.keys(obj(v)).some(k => !allowed.includes(k))) fail(error);
  return v;
};
export const text = (v: any) => {
  if (typeof v !== "string" || v.length > 30000) fail("文字字段格式错误或超过30000字");
};
// The same list both permits the keys and requires their text values.
export function textFields(v: any, required: string[], other: string[] = []) {
  keys(v, [...required, ...other]);
  for (const key of required) text(v[key]);
}
export const validCurrency = (v: unknown) => typeof v === "string" && Object.hasOwn(currencyNames, v);
export const id = (v: any) => {
  text(v);
  if (!v.trim() || v.length > 200) fail("ID 无效");
};
export const arr = (v: any, max = Infinity) => {
  if (!Array.isArray(v) || v.length > max) fail("列表格式错误或内容过多");
  return v as any[];
};
export function records(value: unknown, max = Infinity, key = "id") {
  const rows = arr(value, max);
  const ids = rows.map(row => {
    const value = obj(row)[key];
    id(value);
    return value;
  });
  if (new Set(ids).size !== rows.length) fail("ID 重复");
  return rows;
}
export const bool = (v: any) => {
  if (typeof v !== "boolean") fail("布尔字段格式错误");
};
export const integer = (v: any, min: number) => {
  if (!Number.isSafeInteger(v) || v < min) fail("修订或版本无效");
};
export const image = (v: any) => {
  if (v !== "") parseImage(v);
};
export const imageHash = (v: any) => {
  if (typeof v !== "string" || v.length !== 64 || !/^[a-f0-9]{64}$/.test(v)) fail("图片编号无效");
};

export function options(field: any, kind: "列" | "字段") {
  if (field.type === "select") {
    for (const option of records(field.options, 100, "code")) textFields(option, ["label"], ["code"]);
  } else if (field.options !== undefined) fail(`非下拉${kind}不能包含选项`);
}
export const extras = (v: any) => {
  for (const f of records(v, 100)) {
    keys(f, ["id", "label", "type", "value", "required", "columnKey", "showInPdf", "options"]);
    text(f.label);
    if (!["text", "number", "date", "image", "select"].includes(f.type)) fail("字段类型无效");
    f.type === "image" ? image(f.value) : text(f.value);
    if (f.required !== undefined) bool(f.required);
    if (f.showInPdf !== undefined) bool(f.showInPdf);
    if (f.columnKey !== undefined) id(f.columnKey);
    options(f, "字段");
  }
};

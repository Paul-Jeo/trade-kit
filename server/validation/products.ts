import { fail, keys, text, id, arr, records, textFields, bool, integer, imageHash } from "./fields.ts";

const paramRows = (value: any) => {
  const rows = records(value, 200);
  for (const row of rows) textFields(row, ["name", "value"], ["id"]);
  return rows;
};
const libraryTexts = ["name", "model", "unit", "price"];
const libraryFieldKeys = [...libraryTexts, "images", "params", "hsCode"];
const libraryFields = (v: any) => {
  for (const key of libraryTexts) text(v[key]);
  if (v.hsCode !== undefined) text(v.hsCode);
  arr(v.images).forEach(imageHash);
  return paramRows(v.params);
};
export const libraryProduct = (v: any) => {
  keys(v, ["id", "version", "owner", "companyId", "variants", "disabled", "updated", ...libraryFieldKeys]);
  integer(v.version, 1);
  if (v.owner !== undefined) id(v.owner);
  if (v.companyId !== undefined) id(v.companyId);
  bool(v.disabled);
  text(v.updated);
  const base = libraryFields(v);
  if (v.variants === undefined) return;
  for (const variant of records(v.variants, 20)) {
    textFields(variant, ["label", "price"], ["id", "params"]);
    if (variant.params !== undefined) {
      const overrides = paramRows(variant.params);
      if (new Set([...base, ...overrides].map((row) => row.id)).size > 200) fail("参数最多200行");
    }
  }
};

export const orderProductKeys = ["libraryId", "params", "images", "printImages", "block", "variantOf", "picked"];
export const orderProduct = (p: any) => {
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

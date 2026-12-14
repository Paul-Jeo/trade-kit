import { defaultProductColumns, fieldTypes, orderProductColumns, validCustomColumnKey, type ProductColumn, type Quote } from "../../src/domain.ts";

const defaultKeys = defaultProductColumns.map(c => c.key);
const orderKeys = orderProductColumns.map(c => c.key);

// Old quotes can omit the model column. HS belongs to orders, not the legacy width settings.
export const requiredProductKeys = defaultKeys.filter(key => key !== "model");
export const validColumnWidthKey = (key: string) => defaultKeys.includes(key) || validCustomColumnKey(key);

// Saved custom columns predate the stricter keys used by template settings.
export function validProductColumn(column: ProductColumn, docType: Quote["docType"]) {
  if (column.type !== undefined) return fieldTypes.includes(column.type) && column.key.startsWith("custom-");
  return (docType === "order" ? orderKeys : defaultKeys).includes(column.key);
}

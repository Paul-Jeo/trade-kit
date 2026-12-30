import { languages } from "../../src/companies.ts";
import { CRM_STAGES, CRM_TIERS } from "../../src/domain.ts";
import { fail, keys, text, textFields, id, arr, records, bool, integer } from "./fields.ts";

export const customerFieldKeys = ["name", "address", "contact", "phone", "registration"];
export const customerPickFieldKeys = [...customerFieldKeys, "email"];
export const customerFields = (value: any) => {
  customerFieldKeys.forEach((key) => text(value[key]));
  if (!value.name.trim()) fail("请填写客户名称");
};
export const customerPickFields = (value: any) => {
  keys(value, customerPickFieldKeys);
  customerFields(value);
  if (value.email !== undefined) text(value.email);
};

const crmTexts = [
  "recordId", "todoStatus", "lastSpeaker", "owner", "nextFollowup", "lastInteraction", "cityPort", "volume",
  "brands", "cycle", "role", "needs", "latestSummary", "nextAction", "historyLog", "whatsapp", "whatsappUrl",
  "metaUrl", "feishuSnapshotHash",
];
function customerCrm(c: any) {
  keys(c, ["tier", "archivedPrevTier", "stage", "silentDays", "localCrmEdited", "pendingSyncFields", ...crmTexts]);
  if (c.tier !== undefined && !CRM_TIERS.includes(c.tier)) fail("客户档位无效");
  if (c.archivedPrevTier !== undefined && !["A", "B", "C"].includes(c.archivedPrevTier)) fail("原归档档位无效");
  if (c.stage !== undefined && !CRM_STAGES.includes(c.stage)) fail("销售阶段无效");
  if (c.silentDays !== undefined && (!Number.isFinite(c.silentDays) || c.silentDays < 0)) fail("静默天数无效");
  if (c.localCrmEdited !== undefined) bool(c.localCrmEdited);
  if (c.pendingSyncFields !== undefined) arr(c.pendingSyncFields, 30).forEach(text);
  for (const k of crmTexts) if (c[k] !== undefined) text(c[k]);
}

const customerCurrencies = new Set(["USD", "CNY", "VND", "EUR"]);
export const customer = (value: any) => {
  keys(value, ["id", "email", "note", "language", "currency", "disabled", "version", "updated", "crm", ...customerFieldKeys]);
  customerFields(value);
  ["email", "note", "updated"].forEach((key) => text(value[key]));
  bool(value.disabled);
  integer(value.version, 1);
  if (value.language !== undefined && !languages.includes(value.language)) fail("客户常用语言无效");
  if (value.currency !== undefined && (typeof value.currency !== "string" || !customerCurrencies.has(value.currency))) fail("客户常用币种无效");
  if (value.crm !== undefined) customerCrm(value.crm);
};

export const crmLogs = (value: any) => {
  for (const item of records(value, 5000)) {
    textFields(item, ["time", "customerName", "channel", "actionType", "summary", "owner", "detail"], ["id", "customerId"]);
    if (item.customerId !== undefined) id(item.customerId);
  }
};

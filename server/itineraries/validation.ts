import { randomUUID } from "node:crypto";
import {
  ITINERARY_STATUSES,
  ITINERARY_VISIT_TYPES,
  isCalendarDate,
  isIsoInstant,
  type ItineraryListFilter,
  type ItineraryPatchInput,
  type ItineraryStatus,
  type ItineraryVisitType,
  type ItineraryWriteInput,
  type MeetingActionItem,
  type MeetingMinuteListFilter,
  type MeetingMinutePatchInput,
  type MeetingMinuteWriteInput,
} from "../../src/itinerary-types.ts";
import { ApiError } from "../api-error.ts";
import { uuidPattern } from "../api-plugin.ts";

export function invalid(message = "提交的信息格式有误，请检查后重试"): never {
  throw new ApiError(400, message);
}

function asObject(value: unknown, allowedKeys?: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const obj = value as Record<string, unknown>;
  if (allowedKeys && Object.keys(obj).some(key => !allowedKeys.includes(key))) {
    invalid("包含不支持的字段，请刷新页面后重试");
  }
  return obj;
}

function parseText(value: unknown, max: number, label: string): string {
  if (typeof value !== "string" || value.includes("\0")) invalid(`${label}格式无效`);
  const trimmed = value.trim();
  if (trimmed.length > max) invalid(`${label}不能超过 ${max} 字`);
  return trimmed;
}

function parseRequiredText(value: unknown, max: number, label: string): string {
  const text = parseText(value, max, label);
  if (!text) invalid(`请填写${label}`);
  return text;
}

function parseOptionalId(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  return parseRequiredText(value, 256, label);
}

export function parseUuid(value: unknown, label = "编号"): string {
  const text = parseRequiredText(value, 64, label);
  if (!uuidPattern.test(text)) invalid(`${label}无效`);
  return text;
}

function parseChoice<const T extends string>(value: unknown, choices: readonly T[], label: string): T {
  const found = choices.find(item => item === value);
  if (!found) invalid(`${label}无效`);
  return found;
}

function parseInstant(value: unknown, label: string): string {
  const text = parseRequiredText(value, 64, label);
  if (!isIsoInstant(text)) invalid(`${label}时间格式无效`);
  return new Date(text).toISOString();
}

function parseDateOrInstantBoundary(value: string, endOfDay: boolean, label: string): string {
  const trimmed = value.trim();
  if (isCalendarDate(trimmed)) {
    return `${trimmed}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`;
  }
  if (isIsoInstant(trimmed)) return new Date(trimmed).toISOString();
  invalid(`${label}日期范围无效`);
}

function parseAttendees(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50) invalid("参与人列表格式无效");
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    const item = parseText(raw, 120, "参与人");
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function parseActionItems(value: unknown): MeetingActionItem[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100) invalid("待办事项格式无效");
  return value.map((raw, idx) => {
    const obj = asObject(raw, ["id", "text", "owner", "dueDate", "done"]);
    const text = parseRequiredText(obj.text, 500, `第 ${idx + 1} 条待办内容`);
    const owner = obj.owner === undefined || obj.owner === null ? "" : parseText(obj.owner, 120, "待办负责人");
    let dueDate: string | null = null;
    if (obj.dueDate !== undefined && obj.dueDate !== null && obj.dueDate !== "") {
      const candidate = parseText(obj.dueDate, 32, "待办截止日期");
      if (!isCalendarDate(candidate)) invalid("待办截止日期格式应为 YYYY-MM-DD");
      dueDate = candidate;
    }
    const done = obj.done === undefined ? false : Boolean(obj.done);
    if (obj.done !== undefined && typeof obj.done !== "boolean") invalid("待办完成状态无效");
    const id = obj.id !== undefined && obj.id !== null && String(obj.id).trim()
      ? parseText(obj.id, 120, "待办编号")
      : randomUUID();
    return { id, text, owner, dueDate, done };
  });
}

const ITINERARY_KEYS = [
  "customerId",
  "title",
  "visitType",
  "status",
  "startAt",
  "endAt",
  "location",
  "owner",
  "attendees",
  "objective",
  "travelNotes",
] as const;

export function parseItineraryCreate(body: unknown, defaultOwner: string): ItineraryWriteInput & {
  customerId: string | null;
  status: ItineraryStatus;
  location: string;
  owner: string;
  attendees: string[];
  objective: string;
  travelNotes: string;
} {
  const obj = asObject(body, ITINERARY_KEYS);
  const title = parseRequiredText(obj.title, 200, "行程主题");
  const visitType = parseChoice(obj.visitType ?? "visit", ITINERARY_VISIT_TYPES, "行程类型");
  const status = parseChoice(obj.status ?? "planned", ITINERARY_STATUSES, "行程状态");
  const startAt = parseInstant(obj.startAt, "开始时间");
  const endAt = parseInstant(obj.endAt, "结束时间");
  if (Date.parse(endAt) <= Date.parse(startAt)) {
    invalid("结束时间必须晚于开始时间");
  }
  const customerId = parseOptionalId(obj.customerId, "客户");
  const location = obj.location === undefined ? "" : parseText(obj.location, 300, "地点");
  const owner = obj.owner === undefined || String(obj.owner).trim() === ""
    ? defaultOwner
    : parseText(obj.owner, 120, "负责人");
  const attendees = parseAttendees(obj.attendees);
  const objective = obj.objective === undefined ? "" : parseText(obj.objective, 4000, "拜访目标");
  const travelNotes = obj.travelNotes === undefined ? "" : parseText(obj.travelNotes, 4000, "差旅备注");
  return {
    customerId,
    title,
    visitType,
    status,
    startAt,
    endAt,
    location,
    owner,
    attendees,
    objective,
    travelNotes,
  };
}

/** An editor sends back the `updatedAt` it loaded; a different stored value means someone saved since. */
export function isStaleVersion(expected: string | undefined, savedAt: string): boolean {
  return expected !== undefined && expected !== savedAt;
}

export function parseItineraryPatch(body: unknown): ItineraryPatchInput {
  const obj = asObject(body, [...ITINERARY_KEYS, "expectedUpdatedAt"]);
  if (!Object.keys(obj).some(key => key !== "expectedUpdatedAt")) invalid("没有需要更新的内容");
  const patch: ItineraryPatchInput = {};
  if ("expectedUpdatedAt" in obj) patch.expectedUpdatedAt = parseInstant(obj.expectedUpdatedAt, "记录更新");
  if ("customerId" in obj) patch.customerId = parseOptionalId(obj.customerId, "客户");
  if ("title" in obj) patch.title = parseRequiredText(obj.title, 200, "行程主题");
  if ("visitType" in obj) patch.visitType = parseChoice(obj.visitType, ITINERARY_VISIT_TYPES, "行程类型");
  if ("status" in obj) patch.status = parseChoice(obj.status, ITINERARY_STATUSES, "行程状态");
  if ("startAt" in obj) patch.startAt = parseInstant(obj.startAt, "开始时间");
  if ("endAt" in obj) patch.endAt = parseInstant(obj.endAt, "结束时间");
  if ("location" in obj) patch.location = parseText(obj.location ?? "", 300, "地点");
  if ("owner" in obj) patch.owner = parseText(obj.owner ?? "", 120, "负责人");
  if ("attendees" in obj) patch.attendees = parseAttendees(obj.attendees);
  if ("objective" in obj) patch.objective = parseText(obj.objective ?? "", 4000, "拜访目标");
  if ("travelNotes" in obj) patch.travelNotes = parseText(obj.travelNotes ?? "", 4000, "差旅备注");
  if (patch.startAt && patch.endAt && Date.parse(patch.endAt) <= Date.parse(patch.startAt)) {
    invalid("结束时间必须晚于开始时间");
  }
  return patch;
}

export function parseItineraryFilter(params: URLSearchParams): ItineraryListFilter {
  const filter: ItineraryListFilter = {};
  for (const [key, value] of params) {
    if (!value.trim()) continue;
    switch (key) {
      case "from": filter.from = parseDateOrInstantBoundary(value, false, "开始"); break;
      case "to": filter.to = parseDateOrInstantBoundary(value, true, "结束"); break;
      case "customerId": filter.customerId = parseRequiredText(value, 256, "客户"); break;
      case "status": filter.status = parseChoice(value, ITINERARY_STATUSES, "行程状态"); break;
      case "visitType": filter.visitType = parseChoice(value, ITINERARY_VISIT_TYPES, "行程类型"); break;
      case "owner": filter.owner = parseText(value, 120, "负责人"); break;
      case "q": filter.q = parseText(value, 200, "搜索词"); break;
      default: invalid("筛选参数无效");
    }
  }
  return filter;
}

export function parseConflictQuery(params: URLSearchParams): {
  owner: string;
  startAt: string;
  endAt: string;
  excludeId?: string;
} {
  const owner = parseText(params.get("owner") ?? "", 120, "负责人");
  const startAt = parseInstant(params.get("startAt"), "开始时间");
  const endAt = parseInstant(params.get("endAt"), "结束时间");
  if (Date.parse(endAt) <= Date.parse(startAt)) {
    invalid("结束时间必须晚于开始时间");
  }
  const excludeRaw = params.get("excludeId");
  const excludeId = excludeRaw && excludeRaw.trim() ? parseUuid(excludeRaw, "行程编号") : undefined;
  return { owner, startAt, endAt, excludeId };
}

const MINUTE_KEYS = [
  "customerId",
  "itineraryId",
  "title",
  "metAt",
  "location",
  "attendees",
  "summary",
  "customerNeeds",
  "commercialSignals",
  "actionItems",
  "nextFollowUpAt",
  "syncToCrm",
] as const;

export function parseMinuteCreate(body: unknown): Required<Omit<MeetingMinuteWriteInput, "syncToCrm">> & { syncToCrm: boolean } {
  const obj = asObject(body, MINUTE_KEYS);
  const customerId = parseRequiredText(obj.customerId, 256, "绑定客户");
  const itineraryId = obj.itineraryId === undefined || obj.itineraryId === null || obj.itineraryId === ""
    ? null
    : parseUuid(obj.itineraryId, "关联行程");
  const title = parseRequiredText(obj.title, 200, "纪要标题");
  const metAt = parseInstant(obj.metAt, "会面时间");
  const location = obj.location === undefined ? "" : parseText(obj.location, 300, "会面地点");
  const attendees = parseAttendees(obj.attendees);
  const summary = obj.summary === undefined ? "" : parseText(obj.summary, 16000, "会谈摘要");
  const customerNeeds = obj.customerNeeds === undefined ? "" : parseText(obj.customerNeeds, 8000, "客户需求与痛点");
  const commercialSignals = obj.commercialSignals === undefined ? "" : parseText(obj.commercialSignals, 8000, "商务信号");
  const actionItems = parseActionItems(obj.actionItems);
  let nextFollowUpAt: string | null = null;
  if (obj.nextFollowUpAt !== undefined && obj.nextFollowUpAt !== null && obj.nextFollowUpAt !== "") {
    const dateStr = parseText(obj.nextFollowUpAt, 32, "下次跟进日期");
    if (!isCalendarDate(dateStr)) invalid("下次跟进日期格式应为 YYYY-MM-DD");
    nextFollowUpAt = dateStr;
  }
  if (obj.syncToCrm !== undefined && typeof obj.syncToCrm !== "boolean") {
    invalid("同步选项无效");
  }
  return {
    customerId,
    itineraryId,
    title,
    metAt,
    location,
    attendees,
    summary,
    customerNeeds,
    commercialSignals,
    actionItems,
    nextFollowUpAt,
    syncToCrm: obj.syncToCrm === true,
  };
}

export function parseMinutePatch(body: unknown): MeetingMinutePatchInput {
  const obj = asObject(body, [...MINUTE_KEYS.filter(k => k !== "syncToCrm"), "expectedUpdatedAt"]);
  if (!Object.keys(obj).some(key => key !== "expectedUpdatedAt")) invalid("没有需要更新的内容");
  const patch: MeetingMinutePatchInput = {};
  if ("expectedUpdatedAt" in obj) patch.expectedUpdatedAt = parseInstant(obj.expectedUpdatedAt, "记录更新");
  if ("customerId" in obj) patch.customerId = parseRequiredText(obj.customerId, 256, "绑定客户");
  if ("itineraryId" in obj) {
    patch.itineraryId = obj.itineraryId === null || obj.itineraryId === ""
      ? null
      : parseUuid(obj.itineraryId, "关联行程");
  }
  if ("title" in obj) patch.title = parseRequiredText(obj.title, 200, "纪要标题");
  if ("metAt" in obj) patch.metAt = parseInstant(obj.metAt, "会面时间");
  if ("location" in obj) patch.location = parseText(obj.location ?? "", 300, "会面地点");
  if ("attendees" in obj) patch.attendees = parseAttendees(obj.attendees);
  if ("summary" in obj) patch.summary = parseText(obj.summary ?? "", 16000, "会谈摘要");
  if ("customerNeeds" in obj) patch.customerNeeds = parseText(obj.customerNeeds ?? "", 8000, "客户需求与痛点");
  if ("commercialSignals" in obj) patch.commercialSignals = parseText(obj.commercialSignals ?? "", 8000, "商务信号");
  if ("actionItems" in obj) patch.actionItems = parseActionItems(obj.actionItems);
  if ("nextFollowUpAt" in obj) {
    if (obj.nextFollowUpAt === null || obj.nextFollowUpAt === "") {
      patch.nextFollowUpAt = null;
    } else {
      const dateStr = parseText(obj.nextFollowUpAt, 32, "下次跟进日期");
      if (!isCalendarDate(dateStr)) invalid("下次跟进日期格式应为 YYYY-MM-DD");
      patch.nextFollowUpAt = dateStr;
    }
  }
  return patch;
}

export function parseMinuteFilter(params: URLSearchParams): MeetingMinuteListFilter {
  const filter: MeetingMinuteListFilter = {};
  for (const [key, value] of params) {
    if (!value.trim()) continue;
    switch (key) {
      case "customerId": filter.customerId = parseRequiredText(value, 256, "客户"); break;
      case "itineraryId": filter.itineraryId = parseUuid(value, "关联行程"); break;
      case "from": filter.from = parseDateOrInstantBoundary(value, false, "开始"); break;
      case "to": filter.to = parseDateOrInstantBoundary(value, true, "结束"); break;
      case "q": filter.q = parseText(value, 200, "搜索词"); break;
      default: invalid("筛选参数无效");
    }
  }
  return filter;
}

export function parseActionItemToggle(body: unknown): { done?: boolean } {
  const obj = asObject(body, ["done"]);
  if (obj.done !== undefined && typeof obj.done !== "boolean") invalid("完成状态无效");
  return { done: obj.done as boolean | undefined };
}

export type { ItineraryVisitType };

import type { CrmTier } from "../../src/domain.ts";
import type { NormalizedFeishuRecord, NormalizedFeishuLog, FeishuRecordPatch, FeishuLogCreate, FeishuPullResult } from "../../src/crm/feishu-types.ts";

export const FEISHU_TIERS: Record<CrmTier, string> = {
  A: "🔥 A-重点(1-2天)",
  B: "⭐ B-中档(3工作日)",
  C: "🌱 C-培育(5工作日)",
  D: "❄️ D-归档/放弃",
};

function asText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === "string" || typeof item === "number") return String(item).trim();
        if (item && typeof item === "object") {
          const obj = item as Record<string, unknown>;
          return asText(obj.text ?? obj.name ?? obj.link ?? "");
        }
        return "";
      })
      .filter(Boolean)
      .join(", ");
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (obj.value !== undefined) return asText(obj.value);
    if (obj.text !== undefined) return asText(obj.text);
    if (obj.link !== undefined) return asText(obj.link);
    if (obj.name !== undefined) return asText(obj.name);
  }
  return "";
}

export const tierCode = (value: string) => value.match(/\b([ABCD])\b/u)?.[1] ?? "";

export function firstOption(value: unknown): string {
  if (Array.isArray(value)) return asText(value[0]);
  return asText(value);
}

function extractUrl(raw: unknown): string {
  const s = asText(raw);
  if (!s) return "";
  const md = /^\[[^\]]*\]\((https:\/\/[^\s)]+)\)$/iu.exec(s);
  const candidate = md?.[1] ?? s;
  try {
    const u = new URL(candidate);
    return u.protocol === "https:" ? candidate : "";
  } catch {
    return "";
  }
}

function formatDateValue(raw: unknown): string {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 1_000_000_000_000) {
    return new Date(raw).toISOString();
  }
  return asText(raw);
}

export function normalizeRecordFromMap(recordId: string, get: (key: string) => unknown): NormalizedFeishuRecord | null {
  const customer = asText(get("客户名")) || asText(get("客户名称"));
  if (!customer) return null;
  const tier = firstOption(get("客户档位")) || firstOption(get("等级"));
  const silentRaw = asText(get("静默天数"));
  const silentNum = silentRaw ? Number(silentRaw) : NaN;
  return {
    record_id: recordId,
    customer,
    tier,
    tier_code: tierCode(tier),
    stage: firstOption(get("销售阶段")),
    todo_status: firstOption(get("今日待办状态")),
    last_speaker: firstOption(get("最后发言方")),
    owner: asText(get("跟进人")),
    silent_days: Number.isFinite(silentNum) ? silentNum : null,
    next_followup: formatDateValue(get("下次跟进日期")),
    last_interaction: formatDateValue(get("最后互动时间")),
    updated_at: formatDateValue(get("同步更新时间")),
    city_port: asText(get("城市/港口")),
    volume: firstOption(get("体量分级")),
    brands: asText(get("意向品牌")),
    cycle: firstOption(get("采购周期")),
    role: firstOption(get("客户身份")),
    needs: asText(get("核心需求与规格")),
    latest_summary: asText(get("最新对话摘要")),
    next_action: asText(get("建议下一步")),
    history_log: Array.from(asText(get("历史跟进日志"))).slice(0, 1200).join(""),
    whatsapp: asText(get("WhatsApp")),
    whatsapp_url: extractUrl(get("WhatsApp直达")),
    meta_url: extractUrl(get("Meta直达")),
  };
}

export function normalizeLogFromMap(
  recordId: string,
  get: (key: string) => unknown,
  customerById: Map<string, string>,
): NormalizedFeishuLog | null {
  const summary = asText(get("跟进摘要"));
  const detail = asText(get("详细记录与报价"));
  const linked = get("关联客户");
  const linkedIds: string[] = [];
  let customer = "";
  if (Array.isArray(linked)) {
    const names: string[] = [];
    for (const item of linked) {
      if (typeof item === "string") {
        if (customerById.has(item)) linkedIds.push(item);
        names.push(customerById.get(item) || item);
      } else if (item && typeof item === "object") {
        const o = item as Record<string, unknown>;
        if (typeof o.record_id === "string") linkedIds.push(o.record_id);
        if (Array.isArray(o.record_ids)) {
          for (const rid of o.record_ids) if (typeof rid === "string") linkedIds.push(rid);
        }
        const n =
          asText(o.text ?? o.name) || (typeof o.record_id === "string" ? customerById.get(o.record_id) || "" : "");
        if (n) names.push(n);
      }
    }
    customer = names.filter(Boolean).join(", ");
  } else if (linked && typeof linked === "object") {
    const o = linked as Record<string, unknown>;
    if (Array.isArray(o.record_ids)) {
      for (const rid of o.record_ids) if (typeof rid === "string") linkedIds.push(rid);
    }
    customer = asText(o.text) || linkedIds.map((id) => customerById.get(id) || id).join(", ");
  } else {
    customer = asText(linked);
  }
  const time = formatDateValue(get("跟进时间"));
  if (!summary && !detail && !customer && !time) return null;
  return {
    record_id: recordId,
    time,
    customer,
    ...(linkedIds.length ? { customer_record_ids: [...new Set(linkedIds)] } : {}),
    channel: firstOption(get("沟通渠道")),
    action_type: firstOption(get("动作类型")),
    summary,
    detail,
    owner: asText(get("跟进人")),
  };
}

export const updateTexts = [
  ["latestSummary", "最新对话摘要", 4000], ["nextAction", "建议下一步", 2000], ["needs", "核心需求与规格", 4000],
  ["cityPort", "城市/港口", 300], ["whatsapp", "WhatsApp", 120],
] as const;

// Single-select cells are strings over OpenAPI and arrays for lark-cli.
export function updateFields(patch: FeishuRecordPatch, mode: LiveMode): Record<string, unknown> {
  const choice = (text: string) => (mode === "openapi" ? text : [text]);
  const fields: Record<string, unknown> = {};
  if (patch.tier !== undefined) fields["客户档位"] = choice(FEISHU_TIERS[patch.tier]);
  if (patch.stage !== undefined) fields["销售阶段"] = choice(patch.stage);
  for (const [key, label] of updateTexts) if (patch[key] !== undefined) fields[label] = patch[key];
  return fields;
}

type LiveMode = "openapi" | "lark-cli";
type Row = (recordId: string, get: (key: string) => unknown) => void;

// Readers return false at a pagination limit. Keep partial logs when later pages fail.
export async function readLiveTables(mode: LiveMode, read: (table: "customers" | "logs", emit: Row) => Promise<boolean>): Promise<FeishuPullResult> {
  const records: NormalizedFeishuRecord[] = [];
  await read("customers", (id, get) => {
    const record = normalizeRecordFromMap(id, get);
    if (record) records.push(record);
  });
  const customerById = new Map(records.map(r => [r.record_id, r.customer]));
  const logs: NormalizedFeishuLog[] = [];
  let complete = false;
  try {
    complete = await read("logs", (id, get) => {
      const log = normalizeLogFromMap(id, get, customerById);
      if (log) logs.push(log);
    });
  } catch {
    // Customer data is still usable without the log table.
  }
  return {
    ok: true, mode, live: true, fetchedAt: new Date().toISOString(), records, logs,
    ...(!complete ? { logsIncomplete: true, warning: "客户主表已拉取最新，但飞书跟进日志未拉全（超过分页上限或后续页读取失败）" } : {}),
  };
}

function formatLarkDateTime(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function logFields(input: FeishuLogCreate, mode: LiveMode) {
  const cli = mode === "lark-cli";
  const id = input.customerRecordId;
  return {
    跟进摘要: input.summary,
    跟进时间: cli ? formatLarkDateTime() : Date.now(),
    沟通渠道: cli ? [input.channel] : input.channel,
    动作类型: cli ? [input.actionType] : input.actionType,
    详细记录与报价: [input.owner ? `跟进人：${input.owner}` : "", input.detail].filter(Boolean).join("\n"),
    ...(id ? { 关联客户: cli ? [{ id }] : [id] } : {}),
  };
}

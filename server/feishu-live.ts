import {execFile} from "node:child_process";
import {randomUUID} from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {promisify} from "node:util";
import type {CrmStage, CrmTier} from "../src/domain.ts";
import {ApiError} from "./validation.ts";

const execFileAsync = promisify(execFile);

export const DEFAULT_BASE_TOKEN = "A47Wb3oysaxUdfsqtjScrHVzntf";
export const DEFAULT_TABLE_ID = "tblfONl44ehdKofv";
export const DEFAULT_LOG_TABLE_ID = "tblDoNp8uVgGxgoz";
export const DEFAULT_CACHE_PATH = path.join(os.homedir(), "Documents", "外贸", "pv-data", "feishu_crm_cache.json");
const PREFERRED_LARK = path.join(os.homedir(), ".local", "bin", "lark-cli");

export const FEISHU_TIERS: Record<CrmTier, string> = {
  A: "🔥 A-重点(1-2天)",
  B: "⭐ B-中档(3工作日)",
  C: "🌱 C-培育(5工作日)",
  D: "❄️ D-归档/放弃",
};

export const FEISHU_STAGES: readonly CrmStage[] = [
  "① 新线索/未破冰",
  "② 需求摸底",
  "③ 已报价/方案",
  "④ 议价/核运费",
  "⑤ 逼单待定金",
  "⑥ 已成交",
  "⑦ 沉默待激活",
];

export type FeishuTransportMode = "openapi" | "lark-cli" | "cache";

export type NormalizedFeishuRecord = {
  record_id: string;
  customer: string;
  tier: string;
  tier_code: string;
  stage: string;
  todo_status: string;
  last_speaker: string;
  owner: string;
  silent_days: number | null;
  next_followup: string;
  last_interaction: string;
  updated_at: string;
  city_port: string;
  volume: string;
  brands: string;
  cycle: string;
  role: string;
  needs: string;
  latest_summary: string;
  next_action: string;
  history_log: string;
  whatsapp: string;
  whatsapp_url: string;
  meta_url: string;
};

export type NormalizedFeishuLog = {
  record_id: string;
  time: string;
  customer: string;
  customer_record_ids?: string[];
  channel: string;
  action_type: string;
  summary: string;
  detail: string;
  owner: string;
};

export type FeishuPullResult = {
  ok: true;
  mode: FeishuTransportMode;
  live: boolean;
  fetchedAt: string;
  records: NormalizedFeishuRecord[];
  logs: NormalizedFeishuLog[];
  logsIncomplete?: boolean;
  stale?: boolean;
  warning?: string;
};

export type FeishuRecordPatch = {
  recordId: string;
  tier?: CrmTier;
  stage?: CrmStage;
  latestSummary?: string;
  nextAction?: string;
  needs?: string;
  cityPort?: string;
  whatsapp?: string;
};

export type FeishuLogCreate = {
  customerRecordId?: string;
  customerName: string;
  channel: string;
  actionType: string;
  summary: string;
  detail: string;
  owner: string;
};

type Config = {
  appId: string;
  appSecret: string;
  baseToken: string;
  tableId: string;
  logTableId: string;
  cachePath: string;
  larkProfile: string;
  larkBin: string;
  liveDisabled: boolean;
};

function readConfig(): Config {
  return {
    appId: (process.env.FEISHU_APP_ID || "").trim(),
    appSecret: (process.env.FEISHU_APP_SECRET || "").trim(),
    baseToken: (process.env.FEISHU_CRM_BASE_TOKEN || DEFAULT_BASE_TOKEN).trim(),
    tableId: (process.env.FEISHU_CRM_TABLE_ID || DEFAULT_TABLE_ID).trim(),
    logTableId: (process.env.FEISHU_CRM_LOG_TABLE_ID || DEFAULT_LOG_TABLE_ID).trim(),
    cachePath: (process.env.FEISHU_CRM_CACHE_FILE || DEFAULT_CACHE_PATH).trim(),
    larkProfile: (process.env.FEISHU_LARK_PROFILE || "zhilian").trim(),
    larkBin: (process.env.FEISHU_LARK_CLI || PREFERRED_LARK).trim(),
    liveDisabled: process.env.FEISHU_CRM_LIVE === "0",
  };
}

function asText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  if (Array.isArray(value)) {
    return value
      .map(item => {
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

function firstOption(value: unknown): string {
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

function normalizeRecordFromMap(recordId: string, get: (key: string) => unknown): NormalizedFeishuRecord | null {
  const customer = asText(get("客户名")) || asText(get("客户名称"));
  if (!customer) return null;
  const tier = firstOption(get("客户档位")) || firstOption(get("等级"));
  const tierMatch = tier.match(/\b([ABCD])\b/u) || tier.match(/^([ABCD])$/u);
  const silentRaw = asText(get("静默天数"));
  const silentNum = silentRaw ? Number(silentRaw) : NaN;
  return {
    record_id: recordId,
    customer,
    tier,
    tier_code: tierMatch?.[1] ?? "",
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

function normalizeLogFromMap(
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
        const n = asText(o.text ?? o.name) || (typeof o.record_id === "string" ? customerById.get(o.record_id) || "" : "");
        if (n) names.push(n);
      }
    }
    customer = names.filter(Boolean).join(", ");
  } else if (linked && typeof linked === "object") {
    const o = linked as Record<string, unknown>;
    if (Array.isArray(o.record_ids)) {
      for (const rid of o.record_ids) if (typeof rid === "string") linkedIds.push(rid);
    }
    customer = asText(o.text) || linkedIds.map(id => customerById.get(id) || id).join(", ");
  } else {
    customer = asText(linked);
  }
  const time = formatDateValue(get("跟进时间"));
  if (!summary && !detail && !customer && !time) return null;
  return {
    record_id: recordId,
    time,
    customer,
    ...(linkedIds.length ? {customer_record_ids: [...new Set(linkedIds)]} : {}),
    channel: firstOption(get("沟通渠道")),
    action_type: firstOption(get("动作类型")),
    summary,
    detail,
    owner: asText(get("跟进人")),
  };
}

// ===== Mode 1: Direct Feishu OpenAPI (works inside Docker / cloud servers) =====
let cachedTenantToken: {token: string; expiresAt: number; appId: string} | null = null;

async function getTenantAccessToken(cfg: Config): Promise<string> {
  if (cachedTenantToken && cachedTenantToken.appId === cfg.appId && Date.now() < cachedTenantToken.expiresAt) {
    return cachedTenantToken.token;
  }
  const res = await fetch("https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({app_id: cfg.appId, app_secret: cfg.appSecret}),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as {code?: number; msg?: string; tenant_access_token?: string; expire?: number};
  if (!res.ok || body.code !== 0 || !body.tenant_access_token) {
    throw new ApiError(502, `飞书凭证认证失败，请检查 FEISHU_APP_ID 与 FEISHU_APP_SECRET（${body.msg || res.status}）`);
  }
  const ttlSec = Math.max(60, (body.expire || 7200) - 300);
  cachedTenantToken = {token: body.tenant_access_token, expiresAt: Date.now() + ttlSec * 1000, appId: cfg.appId};
  return body.tenant_access_token;
}

async function pullViaOpenApi(cfg: Config): Promise<FeishuPullResult> {
  const token = await getTenantAccessToken(cfg);
  const headers = {Authorization: `Bearer ${token}`, "Content-Type": "application/json"};
  const records: NormalizedFeishuRecord[] = [];
  let pageToken = "";
  for (let page = 0; page < 10; page++) {
    const qs = new URLSearchParams({page_size: "500", ...(pageToken ? {page_token: pageToken} : {})});
    const url = `https://open.feishu.cn/open-apis/bitable/v1/apps/${encodeURIComponent(cfg.baseToken)}/tables/${encodeURIComponent(cfg.tableId)}/records?${qs}`;
    const res = await fetch(url, {headers, signal: AbortSignal.timeout(20_000)});
    const body = (await res.json().catch(() => ({}))) as {
      code?: number;
      msg?: string;
      data?: {items?: {record_id?: string; fields?: Record<string, unknown>}[]; has_more?: boolean; page_token?: string};
    };
    if (!res.ok || body.code !== 0 || !Array.isArray(body.data?.items)) {
      throw new ApiError(502, `无法从飞书读取客户表（${body.msg || res.status}）`);
    }
    for (const item of body.data.items) {
      if (!item?.record_id || !item.fields) continue;
      const fields = item.fields;
      const normalized = normalizeRecordFromMap(item.record_id, k => fields[k]);
      if (normalized) records.push(normalized);
    }
    if (!body.data.has_more || !body.data.page_token) break;
    pageToken = body.data.page_token;
  }

  const customerById = new Map(records.map(r => [r.record_id, r.customer]));
  const logs: NormalizedFeishuLog[] = [];
  let logsIncomplete = false;
  try {
    let logPageToken = "";
    for (let page = 0; page < 10; page++) {
      const qs = new URLSearchParams({page_size: "200", ...(logPageToken ? {page_token: logPageToken} : {})});
      const logUrl = `https://open.feishu.cn/open-apis/bitable/v1/apps/${encodeURIComponent(cfg.baseToken)}/tables/${encodeURIComponent(cfg.logTableId)}/records?${qs}`;
      const res = await fetch(logUrl, {headers, signal: AbortSignal.timeout(15_000)});
      const body = (await res.json().catch(() => ({}))) as {
        code?: number;
        data?: {items?: {record_id?: string; fields?: Record<string, unknown>}[]; has_more?: boolean; page_token?: string};
      };
      if (!res.ok || body.code !== 0 || !Array.isArray(body.data?.items)) {
        logsIncomplete = true;
        break;
      }
      for (const item of body.data.items) {
        if (!item?.record_id || !item.fields) continue;
        const fields = item.fields;
        const normalized = normalizeLogFromMap(item.record_id, k => fields[k], customerById);
        if (normalized) logs.push(normalized);
      }
      if (!body.data.has_more) break;
      if (!body.data.page_token || page === 9) {
        logsIncomplete = true;
        break;
      }
      logPageToken = body.data.page_token;
    }
  } catch {
    logsIncomplete = true;
  }

  return {
    ok: true,
    mode: "openapi",
    live: true,
    fetchedAt: new Date().toISOString(),
    records,
    logs,
    ...(logsIncomplete ? {logsIncomplete: true, warning: "客户主表已拉取最新，但飞书跟进日志未拉全（超过分页上限或后续页读取失败）"} : {}),
  };
}

function buildOpenApiFields(patch: FeishuRecordPatch): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (patch.tier !== undefined) fields["客户档位"] = FEISHU_TIERS[patch.tier];
  if (patch.stage !== undefined) fields["销售阶段"] = patch.stage;
  if (patch.latestSummary !== undefined) fields["最新对话摘要"] = patch.latestSummary;
  if (patch.nextAction !== undefined) fields["建议下一步"] = patch.nextAction;
  if (patch.needs !== undefined) fields["核心需求与规格"] = patch.needs;
  if (patch.cityPort !== undefined) fields["城市/港口"] = patch.cityPort;
  if (patch.whatsapp !== undefined) fields["WhatsApp"] = patch.whatsapp;
  return fields;
}

async function updateViaOpenApi(cfg: Config, updates: FeishuRecordPatch[]): Promise<string[]> {
  const token = await getTenantAccessToken(cfg);
  const updatedIds: string[] = [];
  for (let i = 0; i < updates.length; i += 100) {
    const chunk = updates.slice(i, i + 100);
    const url = `https://open.feishu.cn/open-apis/bitable/v1/apps/${encodeURIComponent(cfg.baseToken)}/tables/${encodeURIComponent(cfg.tableId)}/records/batch_update`;
    const res = await fetch(url, {
      method: "POST",
      headers: {Authorization: `Bearer ${token}`, "Content-Type": "application/json"},
      body: JSON.stringify({
        records: chunk.map(u => ({record_id: u.recordId, fields: buildOpenApiFields(u)})),
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await res.json().catch(() => ({}))) as {
      code?: number;
      msg?: string;
      data?: {records?: {record_id?: string}[]};
    };
    if (!res.ok || body.code !== 0) {
      throw new ApiError(502, `回写飞书客户状态失败（${body.msg || res.status}）`);
    }
    for (const r of body.data?.records ?? chunk.map(c => ({record_id: c.recordId}))) {
      if (r.record_id) updatedIds.push(r.record_id);
    }
  }
  return updatedIds;
}

async function createLogViaOpenApi(cfg: Config, input: FeishuLogCreate): Promise<string> {
  const token = await getTenantAccessToken(cfg);
  const url = `https://open.feishu.cn/open-apis/bitable/v1/apps/${encodeURIComponent(cfg.baseToken)}/tables/${encodeURIComponent(cfg.logTableId)}/records`;
  const detailText = [input.owner ? `跟进人：${input.owner}` : "", input.detail].filter(Boolean).join("\n");
  const fields: Record<string, unknown> = {
    "跟进摘要": input.summary,
    "跟进时间": Date.now(),
    "沟通渠道": input.channel,
    "动作类型": input.actionType,
    "详细记录与报价": detailText,
    ...(input.customerRecordId ? {"关联客户": [input.customerRecordId]} : {}),
  };
  const res = await fetch(url, {
    method: "POST",
    headers: {Authorization: `Bearer ${token}`, "Content-Type": "application/json"},
    body: JSON.stringify({fields}),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as {code?: number; msg?: string; data?: {record?: {record_id?: string}}};
  if (!res.ok || body.code !== 0) {
    throw new ApiError(502, `写入飞书跟进日志失败（${body.msg || res.status}）`);
  }
  return body.data?.record?.record_id || "";
}

// ===== Mode 2: Local lark-cli --profile zhilian (zero-config on local Mac) =====
async function runLark(cfg: Config, args: string[]): Promise<string> {
  const env = {
    ...process.env,
    PATH: [path.join(os.homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH]
      .filter(Boolean)
      .join(path.delimiter),
  };
  const options = {env, timeout: 30_000, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" as const};
  try {
    return (await execFileAsync(cfg.larkBin, args, options)).stdout;
  } catch (err: any) {
    if (err?.code !== "ENOENT" && err?.code !== "EACCES") throw err;
    return (await execFileAsync("lark-cli", args, options)).stdout;
  }
}

async function pullViaLarkCli(cfg: Config): Promise<FeishuPullResult> {
  const records: NormalizedFeishuRecord[] = [];
  let offset = 0;
  while (offset < 2000) {
    const stdout = await runLark(cfg, [
      "--profile", cfg.larkProfile, "base", "+record-list",
      "--base-token", cfg.baseToken, "--table-id", cfg.tableId,
      "--format", "json", "--limit", "200", "--offset", String(offset), "--as", "user",
    ]);
    const parsed = JSON.parse(stdout) as {
      ok?: boolean;
      data?: {fields?: string[]; data?: unknown[][]; record_id_list?: string[]; has_more?: boolean};
    };
    const page = parsed?.data;
    if (parsed?.ok !== true || !Array.isArray(page?.fields) || !Array.isArray(page?.data) || !Array.isArray(page?.record_id_list)) {
      throw new ApiError(502, "飞书多维表格返回格式异常");
    }
    for (let i = 0; i < page.data.length; i++) {
      const row = page.data[i];
      const rid = page.record_id_list[i];
      if (!Array.isArray(row) || typeof rid !== "string") continue;
      const cells = new Map(page.fields.map((f, idx) => [f, row[idx]]));
      const rec = normalizeRecordFromMap(rid, k => cells.get(k));
      if (rec) records.push(rec);
    }
    if (!page.has_more || page.data.length === 0) break;
    offset += page.data.length;
  }

  const customerById = new Map(records.map(r => [r.record_id, r.customer]));
  const logs: NormalizedFeishuLog[] = [];
  let logsIncomplete = false;
  try {
    let logOffset = 0;
    while (logOffset < 2000) {
      const limit = Math.min(200, 2000 - logOffset);
      const stdout = await runLark(cfg, [
        "--profile", cfg.larkProfile, "base", "+record-list",
        "--base-token", cfg.baseToken, "--table-id", cfg.logTableId,
        "--format", "json", "--limit", String(limit), "--offset", String(logOffset), "--as", "user",
      ]);
      const parsed = JSON.parse(stdout) as {
        ok?: boolean;
        data?: {fields?: string[]; data?: unknown[][]; record_id_list?: string[]; has_more?: boolean};
      };
      const page = parsed?.data;
      if (parsed?.ok !== true || !Array.isArray(page?.fields) || !Array.isArray(page?.data) || !Array.isArray(page?.record_id_list)) {
        logsIncomplete = true;
        break;
      }
      for (let i = 0; i < page.data.length; i++) {
        const row = page.data[i];
        const rid = page.record_id_list[i];
        if (!Array.isArray(row) || typeof rid !== "string") continue;
        const cells = new Map(page.fields.map((f, idx) => [f, row[idx]]));
        const log = normalizeLogFromMap(rid, k => cells.get(k), customerById);
        if (log) logs.push(log);
      }
      if (!page.has_more) break;
      if (page.data.length === 0 || logOffset + page.data.length >= 2000) {
        logsIncomplete = true;
        break;
      }
      logOffset += page.data.length;
    }
  } catch {
    logsIncomplete = true;
  }

  return {
    ok: true,
    mode: "lark-cli",
    live: true,
    fetchedAt: new Date().toISOString(),
    records,
    logs,
    ...(logsIncomplete ? {logsIncomplete: true, warning: "客户主表已拉取最新，但飞书跟进日志未拉全（超过分页上限或后续页读取失败）"} : {}),
  };
}

function buildLarkCliFields(patch: FeishuRecordPatch): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (patch.tier !== undefined) fields["客户档位"] = [FEISHU_TIERS[patch.tier]];
  if (patch.stage !== undefined) fields["销售阶段"] = [patch.stage];
  if (patch.latestSummary !== undefined) fields["最新对话摘要"] = patch.latestSummary;
  if (patch.nextAction !== undefined) fields["建议下一步"] = patch.nextAction;
  if (patch.needs !== undefined) fields["核心需求与规格"] = patch.needs;
  if (patch.cityPort !== undefined) fields["城市/港口"] = patch.cityPort;
  if (patch.whatsapp !== undefined) fields["WhatsApp"] = patch.whatsapp;
  return fields;
}

async function updateViaLarkCli(cfg: Config, updates: FeishuRecordPatch[]): Promise<string[]> {
  const updatedIds: string[] = [];
  for (let i = 0; i < updates.length; i += 25) {
    const chunk = updates.slice(i, i + 25);
    const payload = {
      update_records: Object.fromEntries(chunk.map(u => [u.recordId, buildLarkCliFields(u)])),
    };
    const stdout = await runLark(cfg, [
      "--profile", cfg.larkProfile, "base", "+record-batch-update",
      "--base-token", cfg.baseToken, "--table-id", cfg.tableId,
      "--as", "user", "--json", JSON.stringify(payload),
    ]);
    let parsed: {ok?: boolean; data?: {ignored_fields?: Record<string, unknown>}} | null = null;
    try { parsed = JSON.parse(stdout); } catch { /* plain text output on older CLI */ }
    if (parsed?.ok === false) {
      throw new ApiError(502, "飞书拒绝了本次客户状态修改，请稍后重试");
    }
    const ignored = parsed?.data?.ignored_fields;
    if (ignored && Object.keys(ignored).length > 0) {
      throw new ApiError(502, "飞书跳过了部分未生效的栏位，请检查飞书表格结构");
    }
    // Verify stage & tier read-back when those fields were updated
    const verifyTargets = chunk.filter(u => u.stage !== undefined || u.tier !== undefined);
    if (verifyTargets.length > 0) {
      const verifyOut = await runLark(cfg, [
        "--profile", cfg.larkProfile, "base", "+record-get",
        "--base-token", cfg.baseToken, "--table-id", cfg.tableId,
        "--as", "user", "--format", "json",
        "--field-id", "客户档位", "--field-id", "销售阶段",
        "--json", JSON.stringify({record_id_list: verifyTargets.map(u => u.recordId)}),
      ]);
      const vParsed = JSON.parse(verifyOut) as {
        ok?: boolean;
        data?: {fields?: string[]; data?: unknown[][]; record_id_list?: string[]};
      };
      if (!vParsed?.ok || !vParsed.data?.fields || !vParsed.data.data || !vParsed.data.record_id_list) {
        throw new ApiError(502, "回写后核对飞书状态失败，请刷新确认");
      }
      const tierIdx = vParsed.data.fields.indexOf("客户档位");
      const stageIdx = vParsed.data.fields.indexOf("销售阶段");
      const actualById = new Map<string, {tier: string; stage: string}>();
      vParsed.data.record_id_list.forEach((rid, idx) => {
        const row = vParsed.data!.data![idx] || [];
        const tierStr = tierIdx >= 0 ? firstOption(row[tierIdx]) : "";
        actualById.set(rid, {
          tier: tierStr.match(/\b([ABCD])\b/u)?.[1] ?? "",
          stage: stageIdx >= 0 ? firstOption(row[stageIdx]) : "",
        });
      });
      for (const u of verifyTargets) {
        const actual = actualById.get(u.recordId);
        if (!actual) throw new ApiError(502, `飞书中未找到客户记录 ${u.recordId}`);
        if (u.tier !== undefined && actual.tier !== u.tier) {
          throw new ApiError(502, "飞书回读核验发现档位未生效，请刷新后重试");
        }
        if (u.stage !== undefined && actual.stage !== u.stage) {
          throw new ApiError(502, "飞书回读核验发现阶段未生效，请刷新后重试");
        }
      }
    }
    for (const u of chunk) updatedIds.push(u.recordId);
  }
  return updatedIds;
}

function formatLarkDateTime(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function createLogViaLarkCli(cfg: Config, input: FeishuLogCreate): Promise<string> {
  const detailText = [input.owner ? `跟进人：${input.owner}` : "", input.detail].filter(Boolean).join("\n");
  const fields: Record<string, unknown> = {
    "跟进摘要": input.summary,
    "跟进时间": formatLarkDateTime(),
    "沟通渠道": [input.channel],
    "动作类型": [input.actionType],
    "详细记录与报价": detailText,
    ...(input.customerRecordId ? {"关联客户": [{id: input.customerRecordId}]} : {}),
  };
  const stdout = await runLark(cfg, [
    "--profile", cfg.larkProfile, "base", "+record-upsert",
    "--base-token", cfg.baseToken, "--table-id", cfg.logTableId,
    "--as", "user", "--format", "json", "--json", JSON.stringify(fields),
  ]);
  const parsed = JSON.parse(stdout) as {
    ok?: boolean;
    data?: {record_id?: string; id?: string; record?: {record_id?: string; id?: string}};
  };
  const recordId = parsed?.data?.record_id || parsed?.data?.id || parsed?.data?.record?.record_id || parsed?.data?.record?.id || "";
  if (parsed?.ok === false || !recordId) {
    throw new ApiError(502, "写入飞书跟进日志表未返回记录编号，请稍后重试");
  }
  return recordId;
}

// ===== Local Cache File Helpers (best-effort atomic refresh) =====
async function readLocalCache(cachePath: string, minEpoch?: number): Promise<FeishuPullResult | null> {
  try {
    const raw = JSON.parse(await fs.readFile(cachePath, "utf8")) as {
      records?: unknown[];
      logs?: unknown[];
      fetched_at?: string;
      write_epoch?: number;
    };
    if (minEpoch !== undefined && minEpoch > 0) {
      if (typeof raw?.write_epoch !== "number" || raw.write_epoch < minEpoch) {
        return null;
      }
    } else if (minEpoch !== undefined && typeof raw?.write_epoch === "number" && raw.write_epoch < minEpoch) {
      return null;
    }
    const rawList = Array.isArray(raw?.records) ? raw.records : [];
    const records: NormalizedFeishuRecord[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      if (typeof r.customer === "string" && r.customer.trim()) {
        records.push(r as unknown as NormalizedFeishuRecord);
      } else if (r.fields && typeof r.fields === "object") {
        const f = r.fields as Record<string, unknown>;
        const norm = normalizeRecordFromMap(String(r.record_id || ""), k => f[k]);
        if (norm) records.push(norm);
      }
    }
    const logs = Array.isArray(raw?.logs) ? (raw.logs as NormalizedFeishuLog[]) : [];
    return {
      ok: true,
      mode: "cache",
      live: false,
      fetchedAt: raw?.fetched_at || "",
      records,
      logs,
    };
  } catch {
    return null;
  }
}

let cacheWriteChain: Promise<void> = Promise.resolve();

async function writeLocalCacheBestEffort(cachePath: string, result: FeishuPullResult, startEpoch: number): Promise<boolean> {
  let wrote = false;
  const job = cacheWriteChain.then(async () => {
    if (writeEpoch !== startEpoch) return;
    try {
      let existing: Record<string, unknown> = {};
      try {
        existing = JSON.parse(await fs.readFile(cachePath, "utf8"));
      } catch {
        existing = {};
      }
      if (writeEpoch !== startEpoch) return;
      const next = {
        ...existing,
        ok: true,
        fetched_at: result.fetchedAt,
        write_epoch: startEpoch,
        from_cache: false,
        records: result.records,
        logs: result.logs,
      };
      await fs.mkdir(path.dirname(cachePath), {recursive: true});
      const tmp = `${cachePath}.${randomUUID()}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(next) + "\n", {mode: 0o600});
      if (writeEpoch !== startEpoch) {
        await fs.unlink(tmp).catch(() => {});
        return;
      }
      await fs.rename(tmp, cachePath);
      wrote = true;
    } catch {
      // Non-fatal on read-only containers or servers without local cache dir.
    }
  });
  cacheWriteChain = job.catch(() => {});
  await job;
  return wrote;
}

// ===== Public Facade with Short TTL, Write Epoch Guard & Single-Flight Deduplication =====
const MEMORY_TTL_MS = 60_000;
let writeEpoch = 0;
let memorySnapshot: {cacheKey: string; epoch: number; expiresAt: number; result: FeishuPullResult} | null = null;
let inflightPull: {epoch: number; cacheKey: string; promise: Promise<FeishuPullResult>} | null = null;

export function invalidateFeishuMemoryCache() {
  writeEpoch++;
  memorySnapshot = null;
}

export async function pullFeishuCrm({refresh = false, allowLive = true}: {refresh?: boolean; allowLive?: boolean} = {}): Promise<FeishuPullResult> {
  const cfg = readConfig();
  const cacheKey = `${cfg.appId}:${cfg.baseToken}:${cfg.tableId}:${cfg.cachePath}`;

  if (!allowLive || cfg.liveDisabled) {
    const cached = await readLocalCache(cfg.cachePath);
    if (!cached) {
      throw new ApiError(404, "当前服务器没有本机飞书客户档案，请配置飞书应用凭证或点旁边的「导入客户文件」");
    }
    return cached;
  }

  const startEpoch = writeEpoch;
  if (!refresh && memorySnapshot && memorySnapshot.cacheKey === cacheKey && memorySnapshot.epoch === startEpoch && Date.now() < memorySnapshot.expiresAt) {
    return memorySnapshot.result;
  }

  if (inflightPull && inflightPull.epoch === startEpoch && inflightPull.cacheKey === cacheKey) {
    return inflightPull.promise;
  }

  const task = (async (): Promise<FeishuPullResult> => {
    let liveError = "";
    try {
      const liveResult = cfg.appId && cfg.appSecret
        ? await pullViaOpenApi(cfg)
        : await pullViaLarkCli(cfg);
      // If a Feishu writeback completed while this pull was in flight, never cache or overwrite local cache with stale data.
      if (writeEpoch !== startEpoch) {
        return {...liveResult, stale: true};
      }
      await writeLocalCacheBestEffort(cfg.cachePath, liveResult, startEpoch);
      if (writeEpoch !== startEpoch) {
        return {...liveResult, stale: true};
      }
      memorySnapshot = {cacheKey, epoch: startEpoch, expiresAt: Date.now() + MEMORY_TTL_MS, result: liveResult};
      return liveResult;
    } catch (e) {
      liveError = e instanceof Error ? e.message : "连接飞书失败";
    }

    // Fallback to local cache file if present and not older than the latest completed writeback epoch.
    const cached = await readLocalCache(cfg.cachePath, writeEpoch);
    if (cached) {
      return {
        ...cached,
        warning: `暂时连不上飞书线上表格（已回退到本地档案，拉取时间 ${cached.fetchedAt || "未知"}）`,
      };
    }
    throw new ApiError(
      503,
      cfg.appId && cfg.appSecret
        ? `暂时无法连接飞书多维表格：${liveError}`
        : "当前服务器未配置飞书应用凭证且没有本机飞书档案，请配置 FEISHU_APP_ID / FEISHU_APP_SECRET 或点「导入客户文件」",
    );
  })();

  const entry = {epoch: startEpoch, cacheKey, promise: task};
  inflightPull = entry;
  try {
    return await task;
  } finally {
    if (inflightPull === entry) inflightPull = null;
  }
}

export async function pushFeishuCrmUpdates(updates: FeishuRecordPatch[]): Promise<{mode: "openapi" | "lark-cli"; updatedIds: string[]}> {
  const cfg = readConfig();
  if (cfg.liveDisabled) {
    throw new ApiError(503, "当前环境已关闭飞书实时回写");
  }
  if (!updates.length || updates.length > 200) {
    throw new ApiError(400, "每次回写支持 1 到 200 位客户");
  }
  const seen = new Set<string>();
  for (const u of updates) {
    if (!/^rec[A-Za-z0-9_-]+$/.test(u.recordId)) throw new ApiError(400, "飞书记录编号格式不正确");
    if (seen.has(u.recordId)) throw new ApiError(400, "同一批里不能重复修改同一位客户");
    seen.add(u.recordId);
    if (u.tier !== undefined && !Object.hasOwn(FEISHU_TIERS, u.tier)) throw new ApiError(400, "客户档位无效");
    if (u.stage !== undefined && !FEISHU_STAGES.includes(u.stage)) throw new ApiError(400, "销售阶段无效");
    const hasAnyField = [u.tier, u.stage, u.latestSummary, u.nextAction, u.needs, u.cityPort, u.whatsapp].some(v => v !== undefined);
    if (!hasAnyField) throw new ApiError(400, "没有需要回写到飞书的变更");
  }

  const mode: "openapi" | "lark-cli" = cfg.appId && cfg.appSecret ? "openapi" : "lark-cli";
  const updatedIds = mode === "openapi"
    ? await updateViaOpenApi(cfg, updates)
    : await updateViaLarkCli(cfg, updates);
  invalidateFeishuMemoryCache();
  return {mode, updatedIds};
}

export async function pushFeishuFollowupLog(input: FeishuLogCreate): Promise<{mode: "openapi" | "lark-cli"; recordId: string}> {
  const cfg = readConfig();
  if (cfg.liveDisabled) {
    throw new ApiError(503, "当前环境已关闭飞书实时回写");
  }
  if (!input.summary.trim()) throw new ApiError(400, "请填写跟进摘要");
  if (input.customerRecordId && !/^rec[A-Za-z0-9_-]+$/.test(input.customerRecordId)) {
    throw new ApiError(400, "关联客户记录编号无效");
  }
  const mode: "openapi" | "lark-cli" = cfg.appId && cfg.appSecret ? "openapi" : "lark-cli";
  const recordId = mode === "openapi"
    ? await createLogViaOpenApi(cfg, input)
    : await createLogViaLarkCli(cfg, input);
  invalidateFeishuMemoryCache();
  return {mode, recordId};
}

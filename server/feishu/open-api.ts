import { ApiError } from "../api-error.ts";
import type {
  FeishuPullResult,
  FeishuRecordPatch,
  FeishuLogCreate,
} from "../../src/crm/feishu-types.ts";
import type { Config } from "./config.ts";
import { readLiveTables, updateFields, logFields } from "./records.ts";

let cachedTenantToken: { token: string; expiresAt: number; appId: string } | null = null;

async function getTenantAccessToken(cfg: Config): Promise<string> {
  if (cachedTenantToken && cachedTenantToken.appId === cfg.appId && Date.now() < cachedTenantToken.expiresAt) {
    return cachedTenantToken.token;
  }
  const res = await fetch("https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_id: cfg.appId, app_secret: cfg.appSecret }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as {
    code?: number;
    msg?: string;
    tenant_access_token?: string;
    expire?: number;
  };
  if (!res.ok || body.code !== 0 || !body.tenant_access_token) {
    throw new ApiError(502, `飞书凭证认证失败，请检查 FEISHU_APP_ID 与 FEISHU_APP_SECRET（${body.msg || res.status}）`);
  }
  const ttlSec = Math.max(60, (body.expire || 7200) - 300);
  cachedTenantToken = { token: body.tenant_access_token, expiresAt: Date.now() + ttlSec * 1000, appId: cfg.appId };
  return body.tenant_access_token;
}

type TableResult = {
  items?: { record_id?: string; fields?: Record<string, unknown> }[];
  has_more?: boolean;
  page_token?: string;
  records?: { record_id?: string }[];
  record?: { record_id?: string };
};

async function tableRequest(cfg: Config, token: string, table: string, suffix: string,
  timeout: number, failure: string, payload?: unknown) {
  const url = `https://open.feishu.cn/open-apis/bitable/v1/apps/${encodeURIComponent(cfg.baseToken)}/tables/${encodeURIComponent(table)}/records${suffix}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(payload ? { method: "POST", body: JSON.stringify(payload) } : {}),
    signal: AbortSignal.timeout(timeout),
  });
  const body = await res.json().catch(() => ({})) as { code?: number; msg?: string; data?: TableResult };
  if (!res.ok || body.code !== 0 || (!payload && !Array.isArray(body.data?.items)))
    throw new ApiError(502, `${failure}（${body.msg || res.status}）`);
  return body.data ?? {};
}

export async function pullViaOpenApi(cfg: Config): Promise<FeishuPullResult> {
  const token = await getTenantAccessToken(cfg);
  return readLiveTables("openapi", async (table, emit) => {
    const logs = table === "logs";
    const qs = new URLSearchParams({ page_size: logs ? "200" : "500" });
    for (let page = 0; page < 10; page++) {
      const data = await tableRequest(cfg, token, logs ? cfg.logTableId : cfg.tableId,
        `?${qs}`, logs ? 15_000 : 20_000, "无法从飞书读取客户表");
      for (const item of data.items!) {
        if (!item?.record_id || !item.fields) continue;
        const fields = item.fields;
        emit(item.record_id, key => fields[key]);
      }
      if (!data.has_more) return true;
      if (!data.page_token) return false;
      qs.set("page_token", data.page_token);
    }
    return false;
  });
}

export async function updateViaOpenApi(cfg: Config, updates: FeishuRecordPatch[]): Promise<string[]> {
  const token = await getTenantAccessToken(cfg);
  const updatedIds: string[] = [];
  for (let i = 0; i < updates.length; i += 100) {
    const chunk = updates.slice(i, i + 100);
    const records = chunk.map(u => ({ record_id: u.recordId, fields: updateFields(u, "openapi") }));
    const data = await tableRequest(cfg, token, cfg.tableId, "/batch_update", 20_000, "回写飞书客户状态失败", { records });
    for (const r of data.records ?? records) if (r.record_id) updatedIds.push(r.record_id);
  }
  return updatedIds;
}

export async function createLogViaOpenApi(cfg: Config, input: FeishuLogCreate): Promise<string> {
  const token = await getTenantAccessToken(cfg);
  const data = await tableRequest(cfg, token, cfg.logTableId, "", 15_000, "写入飞书跟进日志失败",
    { fields: logFields(input, "openapi") });
  return data.record?.record_id || "";
}

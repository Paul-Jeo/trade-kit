import { CRM_STAGES, CRM_TIERS } from "../src/domain.ts";
import { ApiError } from "./api-error.ts";
import {
  type FeishuPullResult,
  FEISHU_BATCH_LIMIT,
  SYNCABLE_CRM_KEYS,
  type FeishuRecordPatch,
  type FeishuLogCreate,
} from "../src/crm/feishu-types.ts";
import { readConfig } from "./feishu/config.ts";
import { pullViaOpenApi, updateViaOpenApi, createLogViaOpenApi } from "./feishu/open-api.ts";
import { pullViaLarkCli, updateViaLarkCli, createLogViaLarkCli } from "./feishu/lark-cli.ts";
import { readLocalCache, writeLocalCacheBestEffort } from "./feishu/cache.ts";

// A completed write invalidates both the cached result and any in-flight pull.
const MEMORY_TTL_MS = 60_000;
let writeEpoch = 0;
let memorySnapshot: { cacheKey: string; epoch: number; expiresAt: number; result: FeishuPullResult } | null = null;
let inflightPull: { epoch: number; cacheKey: string; promise: Promise<FeishuPullResult> } | null = null;

export function invalidateFeishuMemoryCache() {
  writeEpoch++;
  memorySnapshot = null;
}

export async function pullFeishuCrm({
  refresh = false,
  allowLive = true,
}: { refresh?: boolean; allowLive?: boolean } = {}): Promise<FeishuPullResult> {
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
  if (
    !refresh &&
    memorySnapshot &&
    memorySnapshot.cacheKey === cacheKey &&
    memorySnapshot.epoch === startEpoch &&
    Date.now() < memorySnapshot.expiresAt
  ) {
    return memorySnapshot.result;
  }

  if (inflightPull && inflightPull.epoch === startEpoch && inflightPull.cacheKey === cacheKey) {
    return inflightPull.promise;
  }

  const task = (async (): Promise<FeishuPullResult> => {
    let liveError = "";
    try {
      const liveResult = cfg.mode === "openapi" ? await pullViaOpenApi(cfg) : await pullViaLarkCli(cfg);
      // If a Feishu writeback completed while this pull was in flight, never cache or overwrite local cache with stale data.
      if (writeEpoch !== startEpoch) return { ...liveResult, stale: true };
      await writeLocalCacheBestEffort(cfg.cachePath, liveResult, startEpoch, () => writeEpoch);
      if (writeEpoch !== startEpoch) return { ...liveResult, stale: true };
      memorySnapshot = { cacheKey, epoch: startEpoch, expiresAt: Date.now() + MEMORY_TTL_MS, result: liveResult };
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
      cfg.mode === "openapi"
        ? `暂时无法连接飞书多维表格：${liveError}`
        : "当前服务器未配置飞书应用凭证且没有本机飞书档案，请配置 FEISHU_APP_ID / FEISHU_APP_SECRET 或点「导入客户文件」",
    );
  })();

  const entry = { epoch: startEpoch, cacheKey, promise: task };
  inflightPull = entry;
  try {
    return await task;
  } finally {
    if (inflightPull === entry) inflightPull = null;
  }
}

function writeConfig() {
  const cfg = readConfig();
  if (cfg.liveDisabled) throw new ApiError(503, "当前环境已关闭飞书实时回写");
  return cfg;
}

export async function pushFeishuCrmUpdates(
  updates: FeishuRecordPatch[],
): Promise<{ mode: "openapi" | "lark-cli"; updatedIds: string[] }> {
  const cfg = writeConfig();
  if (!updates.length || updates.length > FEISHU_BATCH_LIMIT) {
    throw new ApiError(400, "每次回写支持 1 到 200 位客户");
  }
  const seen = new Set<string>();
  for (const u of updates) {
    if (!/^rec[A-Za-z0-9_-]+$/.test(u.recordId)) throw new ApiError(400, "飞书记录编号格式不正确");
    if (seen.has(u.recordId)) throw new ApiError(400, "同一批里不能重复修改同一位客户");
    seen.add(u.recordId);
    if (u.tier !== undefined && !CRM_TIERS.includes(u.tier)) throw new ApiError(400, "客户档位无效");
    if (u.stage !== undefined && !CRM_STAGES.includes(u.stage)) throw new ApiError(400, "销售阶段无效");
    const hasAnyField = SYNCABLE_CRM_KEYS.some((key) => u[key] !== undefined);
    if (!hasAnyField) throw new ApiError(400, "没有需要回写到飞书的变更");
  }

  const { mode } = cfg;
  const updatedIds = mode === "openapi" ? await updateViaOpenApi(cfg, updates) : await updateViaLarkCli(cfg, updates);
  invalidateFeishuMemoryCache();
  return { mode, updatedIds };
}

export async function pushFeishuFollowupLog(
  input: FeishuLogCreate,
): Promise<{ mode: "openapi" | "lark-cli"; recordId: string }> {
  const cfg = writeConfig();
  if (!input.summary.trim()) throw new ApiError(400, "请填写跟进摘要");
  if (input.customerRecordId && !/^rec[A-Za-z0-9_-]+$/.test(input.customerRecordId)) {
    throw new ApiError(400, "关联客户记录编号无效");
  }
  const { mode } = cfg;
  const recordId = mode === "openapi" ? await createLogViaOpenApi(cfg, input) : await createLogViaLarkCli(cfg, input);
  invalidateFeishuMemoryCache();
  return { mode, recordId };
}

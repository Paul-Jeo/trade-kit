import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { NormalizedFeishuRecord, NormalizedFeishuLog, FeishuPullResult } from "../../src/crm/feishu-types.ts";
import { normalizeRecordFromMap } from "./records.ts";

// ===== Local Cache File Helpers (best-effort atomic refresh) =====
export async function readLocalCache(cachePath: string, minEpoch?: number): Promise<FeishuPullResult | null> {
  try {
    const raw = JSON.parse(await fs.readFile(cachePath, "utf8")) as {
      records?: unknown[];
      logs?: unknown[];
      fetched_at?: string;
      write_epoch?: number;
    };
    const epoch = typeof raw?.write_epoch === "number" ? raw.write_epoch : 0;
    if (minEpoch !== undefined && epoch < minEpoch) return null;
    const rawList = Array.isArray(raw?.records) ? raw.records : [];
    const records: NormalizedFeishuRecord[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      if (typeof r.customer === "string" && r.customer.trim()) {
        records.push(r as unknown as NormalizedFeishuRecord);
      } else if (r.fields && typeof r.fields === "object") {
        const f = r.fields as Record<string, unknown>;
        const norm = normalizeRecordFromMap(String(r.record_id || ""), (k) => f[k]);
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

export async function writeLocalCacheBestEffort(
  cachePath: string,
  result: FeishuPullResult,
  startEpoch: number,
  currentEpoch: () => number,
): Promise<boolean> {
  let wrote = false;
  const job = cacheWriteChain.then(async () => {
    if (currentEpoch() !== startEpoch) return;
    try {
      let existing: Record<string, unknown> = {};
      try {
        existing = JSON.parse(await fs.readFile(cachePath, "utf8"));
      } catch {
        existing = {};
      }
      if (currentEpoch() !== startEpoch) return;
      const next = {
        ...existing,
        ok: true,
        fetched_at: result.fetchedAt,
        write_epoch: startEpoch,
        from_cache: false,
        records: result.records,
        logs: result.logs,
      };
      await fs.mkdir(path.dirname(cachePath), { recursive: true });
      const tmp = `${cachePath}.${randomUUID()}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(next) + "\n", { mode: 0o600 });
      if (currentEpoch() !== startEpoch) {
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

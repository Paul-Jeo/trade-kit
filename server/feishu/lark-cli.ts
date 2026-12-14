import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { ApiError } from "../api-error.ts";
import type {
  FeishuPullResult,
  FeishuRecordPatch,
  FeishuLogCreate,
} from "../../src/crm/feishu-types.ts";
import type { Config } from "./config.ts";
import { readLiveTables, firstOption, tierCode, updateFields, logFields } from "./records.ts";

const execFileAsync = promisify(execFile);

async function runLark(cfg: Config, command: string, table: string, ...flags: string[]): Promise<string> {
  const args = ["--profile", cfg.larkProfile, "base", command, "--base-token", cfg.baseToken, "--table-id", table, ...flags];
  const env = {
    ...process.env,
    PATH: [path.join(os.homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH]
      .filter(Boolean)
      .join(path.delimiter),
  };
  const options = { env, timeout: 30_000, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" as const };
  try {
    return (await execFileAsync(cfg.larkBin, args, options)).stdout;
  } catch (err: any) {
    if (err?.code !== "ENOENT" && err?.code !== "EACCES") throw err;
    return (await execFileAsync("lark-cli", args, options)).stdout;
  }
}

export async function pullViaLarkCli(cfg: Config): Promise<FeishuPullResult> {
  return readLiveTables("lark-cli", async (table, emit) => {
    const logs = table === "logs";
    let offset = 0;
    while (offset < 2000) {
      const limit = logs ? Math.min(200, 2000 - offset) : 200;
      const stdout = await runLark(cfg, "+record-list", logs ? cfg.logTableId : cfg.tableId,
        "--format", "json", "--limit", String(limit), "--offset", String(offset), "--as", "user");
      const parsed = JSON.parse(stdout) as {
        ok?: boolean;
        data?: { fields?: string[]; data?: unknown[][]; record_id_list?: string[]; has_more?: boolean };
      };
      const page = parsed?.data;
      if (parsed?.ok !== true || !Array.isArray(page?.fields) || !Array.isArray(page.data) || !Array.isArray(page.record_id_list))
        throw new ApiError(502, "飞书多维表格返回格式异常");
      for (const [i, row] of page.data.entries()) {
        const id = page.record_id_list[i];
        if (!Array.isArray(row) || typeof id !== "string") continue;
        const cells = new Map(page.fields.map((f, idx) => [f, row[idx]]));
        emit(id, key => cells.get(key));
      }
      if (!page.has_more) return true;
      if (!page.data.length) return false;
      offset += page.data.length;
    }
    return false;
  });
}

export async function updateViaLarkCli(cfg: Config, updates: FeishuRecordPatch[]): Promise<string[]> {
  const updatedIds: string[] = [];
  for (let i = 0; i < updates.length; i += 25) {
    const chunk = updates.slice(i, i + 25);
    const payload = {
      update_records: Object.fromEntries(chunk.map((u) => [u.recordId, updateFields(u, "lark-cli")])),
    };
    const stdout = await runLark(cfg, "+record-batch-update", cfg.tableId, "--as", "user", "--json", JSON.stringify(payload));
    let parsed: { ok?: boolean; data?: { ignored_fields?: Record<string, unknown> } } | null = null;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      /* plain text output on older CLI */
    }
    if (parsed?.ok === false) {
      throw new ApiError(502, "飞书拒绝了本次客户状态修改，请稍后重试");
    }
    const ignored = parsed?.data?.ignored_fields;
    if (ignored && Object.keys(ignored).length > 0) {
      throw new ApiError(502, "飞书跳过了部分未生效的栏位，请检查飞书表格结构");
    }
    // Verify stage & tier read-back when those fields were updated
    const verifyTargets = chunk.filter((u) => u.stage !== undefined || u.tier !== undefined);
    if (verifyTargets.length > 0) {
      const verifyOut = await runLark(cfg, "+record-get", cfg.tableId, "--as", "user", "--format", "json",
        "--field-id", "客户档位", "--field-id", "销售阶段", "--json",
        JSON.stringify({ record_id_list: verifyTargets.map(u => u.recordId) }));
      const vParsed = JSON.parse(verifyOut) as {
        ok?: boolean;
        data?: { fields?: string[]; data?: unknown[][]; record_id_list?: string[] };
      };
      if (!vParsed?.ok || !vParsed.data?.fields || !vParsed.data.data || !vParsed.data.record_id_list) {
        throw new ApiError(502, "回写后核对飞书状态失败，请刷新确认");
      }
      const tierIdx = vParsed.data.fields.indexOf("客户档位");
      const stageIdx = vParsed.data.fields.indexOf("销售阶段");
      const actualById = new Map<string, { tier: string; stage: string }>();
      vParsed.data.record_id_list.forEach((rid, idx) => {
        const row = vParsed.data!.data![idx] || [];
        const tierStr = tierIdx >= 0 ? firstOption(row[tierIdx]) : "";
        actualById.set(rid, {
          tier: tierCode(tierStr),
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

export async function createLogViaLarkCli(cfg: Config, input: FeishuLogCreate): Promise<string> {
  const stdout = await runLark(cfg, "+record-upsert", cfg.logTableId,
    "--as", "user", "--format", "json", "--json", JSON.stringify(logFields(input, "lark-cli")));
  const parsed = JSON.parse(stdout) as {
    ok?: boolean;
    data?: { record_id?: string; id?: string; record?: { record_id?: string; id?: string } };
  };
  const recordId =
    parsed?.data?.record_id || parsed?.data?.id || parsed?.data?.record?.record_id || parsed?.data?.record?.id || "";
  if (parsed?.ok === false || !recordId) {
    throw new ApiError(502, "写入飞书跟进日志表未返回记录编号，请稍后重试");
  }
  return recordId;
}

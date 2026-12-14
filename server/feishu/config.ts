import os from "node:os";
import path from "node:path";

const DEFAULT_BASE_TOKEN = "A47Wb3oysaxUdfsqtjScrHVzntf";
const DEFAULT_TABLE_ID = "tblfONl44ehdKofv";
const DEFAULT_LOG_TABLE_ID = "tblDoNp8uVgGxgoz";
const DEFAULT_CACHE_PATH = path.join(os.homedir(), "Documents", "外贸", "pv-data", "feishu_crm_cache.json");
const PREFERRED_LARK = path.join(os.homedir(), ".local", "bin", "lark-cli");

export type Config = ReturnType<typeof readConfig>;

export function readConfig() {
  const appId = (process.env.FEISHU_APP_ID || "").trim();
  const appSecret = (process.env.FEISHU_APP_SECRET || "").trim();
  const mode = appId && appSecret ? "openapi" : "lark-cli";
  return {
    appId, appSecret, mode,
    baseToken: (process.env.FEISHU_CRM_BASE_TOKEN || DEFAULT_BASE_TOKEN).trim(),
    tableId: (process.env.FEISHU_CRM_TABLE_ID || DEFAULT_TABLE_ID).trim(),
    logTableId: (process.env.FEISHU_CRM_LOG_TABLE_ID || DEFAULT_LOG_TABLE_ID).trim(),
    cachePath: (process.env.FEISHU_CRM_CACHE_FILE || DEFAULT_CACHE_PATH).trim(),
    larkProfile: (process.env.FEISHU_LARK_PROFILE || "zhilian").trim(),
    larkBin: (process.env.FEISHU_LARK_CLI || PREFERRED_LARK).trim(),
    liveDisabled: process.env.FEISHU_CRM_LIVE === "0",
  } as const;
}

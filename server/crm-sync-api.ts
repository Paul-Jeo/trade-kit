import type {Connect, Plugin} from "vite";
import {requestUser} from "./auth.ts";
import {
  pullFeishuCrm,
  pushFeishuCrmUpdates,
  pushFeishuFollowupLog,
  type FeishuLogCreate,
  type FeishuRecordPatch,
} from "./feishu-live.ts";
import {ApiError} from "./validation.ts";

async function readJsonBody(req: Connect.IncomingMessage, maxBytes = 256 * 1024): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += Buffer.byteLength(chunk);
    if (size > maxBytes) throw new ApiError(413, "提交的内容太多了，请精简后再试");
    chunks.push(Buffer.from(chunk));
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ApiError(400, "提交的数据格式不对，请刷新页面后再试");
  }
}

function checkMaxLen(value: unknown, max: number, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new ApiError(400, `${label}格式不正确`);
  if (value.length > max) throw new ApiError(400, `${label}超过 ${max} 字上限，请精简后再回写飞书`);
  return value;
}
function checkSameOrigin(req: Connect.IncomingMessage): string | null {
  if (!req.headers.origin) return null;
  try {
    if (new URL(req.headers.origin).host !== req.headers.host) {
      return "不允许跨站修改飞书客户数据";
    }
    return null;
  } catch {
    return "当前来源无法修改飞书客户数据";
  }
}

/**
 * Live bidirectional Feishu CRM endpoints:
 * - GET  /api/crm/feishu-records[?refresh=1&live=0] : Pull live Feishu Base records + logs (OpenAPI or local lark-cli; cache fallback)
 * - POST /api/crm/feishu-update                     : Write stage / tier / drawer CRM edits directly back to Feishu Base
 * - POST /api/crm/feishu-log                        : Append a new follow-up log row into Feishu Base log table
 */
export function crmSyncMiddleware(): Connect.NextHandleFunction {
  const middleware: Connect.NextHandleFunction = async (req, res, next) => {
    const url = new URL(req.url || "/", "http://localhost");
    const isRecords = url.pathname === "/api/crm/feishu-records";
    const isUpdate = url.pathname === "/api/crm/feishu-update";
    const isLog = url.pathname === "/api/crm/feishu-log";
    if (!isRecords && !isUpdate && !isLog) return next();

    const reply = (status: number, data: unknown) => {
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end(JSON.stringify(data));
    };

    if (!requestUser(req)) return reply(401, {error: "请先登录"});

    try {
      if (isRecords) {
        if (req.method !== "GET") return reply(405, {error: "不支持这个操作"});
        const refresh = url.searchParams.get("refresh") === "1";
        const allowLive = url.searchParams.get("live") !== "0";
        const result = await pullFeishuCrm({refresh, allowLive});
        return reply(200, result);
      }

      if (req.method !== "POST") return reply(405, {error: "不支持这个操作"});
      const originErr = checkSameOrigin(req);
      if (originErr) return reply(403, {error: originErr});

      const body = await readJsonBody(req);

      if (isUpdate) {
        const rawUpdates = Array.isArray(body?.updates) ? body.updates : [];
        const updates: FeishuRecordPatch[] = rawUpdates.map((item: any) => {
          const latestSummary = checkMaxLen(item?.latestSummary, 4000, "最新对话摘要");
          const nextAction = checkMaxLen(item?.nextAction, 2000, "建议下一步");
          const needs = checkMaxLen(item?.needs, 4000, "核心需求与规格");
          const cityPort = checkMaxLen(item?.cityPort, 300, "城市/港口");
          const whatsapp = checkMaxLen(item?.whatsapp, 120, "WhatsApp");
          return {
            recordId: typeof item?.recordId === "string" ? item.recordId.trim() : "",
            ...(item?.tier !== undefined ? {tier: item.tier} : {}),
            ...(item?.stage !== undefined ? {stage: item.stage} : {}),
            ...(latestSummary !== undefined ? {latestSummary} : {}),
            ...(nextAction !== undefined ? {nextAction} : {}),
            ...(needs !== undefined ? {needs} : {}),
            ...(cityPort !== undefined ? {cityPort} : {}),
            ...(whatsapp !== undefined ? {whatsapp} : {}),
          };
        });
        const result = await pushFeishuCrmUpdates(updates);
        return reply(200, {ok: true, ...result});
      }

      if (isLog) {
        const channel = checkMaxLen(body?.channel ?? "Meta Messenger", 60, "沟通渠道") ?? "Meta Messenger";
        const actionType = checkMaxLen(body?.actionType ?? "日常跟进", 60, "动作类型") ?? "日常跟进";
        const summary = checkMaxLen(body?.summary ?? "", 1000, "跟进摘要") ?? "";
        const detail = checkMaxLen(body?.detail ?? "", 4000, "详细记录与报价") ?? "";
        const owner = checkMaxLen(body?.owner ?? "", 100, "跟进人") ?? "";
        const input: FeishuLogCreate = {
          customerRecordId: typeof body?.customerRecordId === "string" ? body.customerRecordId.trim() || undefined : undefined,
          customerName: "",
          channel: channel.trim(),
          actionType: actionType.trim(),
          summary: summary.trim(),
          detail: detail.trim(),
          owner: owner.trim(),
        };
        const result = await pushFeishuFollowupLog(input);
        return reply(200, {ok: true, ...result});
      }
    } catch (e) {
      reply(e instanceof ApiError ? e.status : 503, {
        error: e instanceof ApiError ? e.message : "暂时无法连接飞书多维表格，请稍后重试",
      });
    }
  };
  return middleware;
}

export function crmSyncApi(): Plugin {
  return {
    name: "crm-sync-api",
    configureServer(s) { s.middlewares.use(crmSyncMiddleware()); },
    configurePreviewServer(s) { s.middlewares.use(crmSyncMiddleware()); },
  };
}

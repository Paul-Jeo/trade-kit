import {defineApi, jsonReply, readSubmission} from './api-plugin.ts';
import type {Connect} from "vite";
import {requestUser, checkOrigin} from "./auth.ts";
import type {FeishuLogCreate, FeishuRecordPatch} from "../src/crm/feishu-types.ts";
import {pullFeishuCrm, pushFeishuCrmUpdates, pushFeishuFollowupLog} from "./feishu-live.ts";
import {updateTexts} from "./feishu/records.ts";
import {ApiError} from "./api-error.ts";

function checkMaxLen(value: unknown, max: number, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new ApiError(400, `${label}格式不正确`);
  if (value.length > max) throw new ApiError(400, `${label}超过 ${max} 字上限，请精简后再回写飞书`);
  return value;
}

/**
 * Live bidirectional Feishu CRM endpoints:
 * - GET  /api/crm/feishu-records[?refresh=1&live=0] : Pull live Feishu Base records + logs (OpenAPI or local lark-cli; cache fallback)
 * - POST /api/crm/feishu-update                     : Write stage / tier / drawer CRM edits directly back to Feishu Base
 * - POST /api/crm/feishu-log                        : Append a new follow-up log row into Feishu Base log table
 */
export function crmSyncMiddleware(): Connect.NextHandleFunction {
  return async (req, res, next) => {
    const url = new URL(req.url || "/", "http://localhost");
    const isRecords = url.pathname === "/api/crm/feishu-records";
    const isUpdate = url.pathname === "/api/crm/feishu-update";
    const isLog = url.pathname === "/api/crm/feishu-log";
    if (!isRecords && !isUpdate && !isLog) return next();

    const reply = jsonReply(res);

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
      checkOrigin(req, "不允许跨站修改飞书客户数据", "当前来源无法修改飞书客户数据");
      const body = await readSubmission(req, 256 * 1024);

      if (isUpdate) {
        const rawUpdates = Array.isArray(body?.updates) ? body.updates : [];
        const updates: FeishuRecordPatch[] = rawUpdates.map((item: any) => {
          const patch: FeishuRecordPatch = {recordId: typeof item?.recordId === "string" ? item.recordId.trim() : ""};
          if (item?.tier !== undefined) patch.tier = item.tier;
          if (item?.stage !== undefined) patch.stage = item.stage;
          for (const [key, label, max] of updateTexts) {
            const value = checkMaxLen(item?.[key], max, label);
            if (value !== undefined) patch[key] = value;
          }
          return patch;
        });
        const result = await pushFeishuCrmUpdates(updates);
        return reply(200, {ok: true, ...result});
      }

      if (isLog) {
        const field = (key: string, max: number, label: string, fallback = "") =>
          (checkMaxLen(body?.[key] ?? fallback, max, label) ?? fallback).trim();
        const input: FeishuLogCreate = {
          customerRecordId: typeof body?.customerRecordId === "string" ? body.customerRecordId.trim() || undefined : undefined,
          customerName: "",
          channel: field("channel", 60, "沟通渠道", "Meta Messenger"),
          actionType: field("actionType", 60, "动作类型", "日常跟进"),
          summary: field("summary", 1000, "跟进摘要"),
          detail: field("detail", 4000, "详细记录与报价"),
          owner: field("owner", 100, "跟进人"),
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
}

export const crmSyncApi = defineApi('crm-sync-api', crmSyncMiddleware);

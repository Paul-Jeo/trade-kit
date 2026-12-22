import { orderTranslationTx } from "./pdf-api.ts";
import type { PoolClient } from "pg";
import type { Quote, DocType } from "../src/domain.ts";
import {defineApi, jsonReply, readSubmission} from './api-plugin.ts';
import {randomBytes} from "node:crypto";
import type {Connect} from "vite";
import {isDocType} from "../src/domain.ts";
import {buildPublicOrderShare, publicShareIssues} from "../src/share-view.ts";
import {openAccess, requestUser, checkWrite} from "./auth.ts";
import {requestUrl} from "./http/guards.ts";
import {store, workspaceId} from "./store.ts";
import {ApiError} from "./api-error.ts";

export function shareMiddleware(): Connect.NextHandleFunction {
  return async (req, res, next) => {
    const reply = jsonReply(res);
    try {
      const {pathname} = requestUrl(req);
      const readMatch = pathname.match(/^\/api\/share\/([a-f0-9]{48})$/);
      if (readMatch) {
        if (req.method !== "GET") return reply(405, {error: "不支持这个操作"});
        await store.migrate();
        const r = await store.pool.query(
          "SELECT payload FROM public_shares WHERE token=$1 AND workspace_id=$2 AND (payload->>'expiresAt' IS NULL OR (payload->>'expiresAt')::timestamptz>now())",
          [readMatch[1], workspaceId],
        );
        if (!r.rowCount) return reply(404, {error: "这份报价分享链接不存在或已失效"});
        return reply(200, {share: r.rows[0].payload});
      }

      const createMatch = pathname.match(/^\/api\/orders\/([^/]+)\/share$/);
      if (!createMatch) return next();
      if (!requestUser(req)) return reply(401, {error: "请先登录"});
      if (req.method !== "POST") return reply(405, {error: "不支持这个操作"});
      checkWrite(req, "不允许跨站创建分享链接", "请使用 JSON 数据");
      const parsed = await readSubmission(req, 64 * 1024);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
        || Object.keys(parsed).some(key => key !== "docType" && key !== "expectedRevision")) {
        throw new ApiError(400, "分享参数无效");
      }
      const {docType = "quotation", expectedRevision} = parsed;
      if (!isDocType(docType)) throw new ApiError(400, "单据类型无效");
      if (expectedRevision !== undefined && !Number.isSafeInteger(expectedRevision)) throw new ApiError(400, "订单版本无效");

      const orderId = decodeURIComponent(createMatch[1]);
      const {quote: order} = await store.quote(orderId);
      if (order.docType !== "order") return reply(404, {error: "没有找到这张订单"});
      if (expectedRevision !== undefined && order.revision !== expectedRevision) {
        return reply(409, {error: "订单刚刚在其他地方被修改过，请刷新核对最新价格后再生成分享链接"});
      }
      const issues = publicShareIssues(order, docType);
      if (issues.length > 0) {
        const summary = issues.slice(0, 3).map(i => i.message).join("；");
        return reply(400, {
          error: `这张单据还有 ${issues.length} 项必填内容未补全，补齐后才能分享给客户：${summary}`,
          issues,
        });
      }

      const payload = buildPublicOrderShare(order, docType);
      const token = randomBytes(24).toString("hex");
      await store.pool.query(
        "INSERT INTO public_shares(token,workspace_id,quote_id,doc_type,payload) VALUES($1,$2,$3,$4,$5)",
        [token, workspaceId, order.id, docType, JSON.stringify(payload)],
      );
      return reply(200, {
        token,
        path: `/share/${token}`,
        share: payload,
        openAccessWarning: openAccess(),
      });
    } catch (e) {
      reply(e instanceof ApiError ? e.status : 503, {
        error: e instanceof ApiError ? e.message : "暂时无法处理分享链接，请稍后重试",
      });
    }
  };
}

export const shareApi = defineApi('share-api', shareMiddleware);

export async function createShareTx(c: PoolClient, order: Quote, docType: DocType, args: Record<string,unknown>) {
  if (args.confirmed !== true) throw new ApiError(403,"请先确认分享");
  const issues = publicShareIssues(order,docType);
  if (issues.length) throw new ApiError(400,issues.slice(0,3).map(i => i.message).join("；"));
  const expiresAt = new Date(Date.now()+Number(args.expiresInDays ?? 7)*86400000).toISOString();
  const localized = args.language && args.language !== "zh" ?
    (await orderTranslationTx(c,order,docType,args.language)).translated : order;
  const payload = { ...buildPublicOrderShare(localized,docType), expiresAt };
  const token = randomBytes(24).toString("hex");
  await c.query("INSERT INTO public_shares(token,workspace_id,quote_id,doc_type,payload) VALUES($1,$2,$3,$4,$5)",
    [token,workspaceId,order.id,docType,payload]);
  return {path:"/share/"+token,expiresAt};
}

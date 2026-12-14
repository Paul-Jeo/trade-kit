import {defineApi, jsonReply, readSubmission} from './api-plugin.ts';
import {docTypes} from '../src/company-templates.ts';
import {randomBytes} from "node:crypto";
import type {Connect} from "vite";
import type {DocType, Quote} from "../src/domain.ts";
import {buildPublicOrderShare, publicShareIssues} from "../src/share-view.ts";
import {openAccess, requestUser, checkOrigin} from "./auth.ts";
import {store, workspaceId} from "./store.ts";
import {ApiError} from "./api-error.ts";

const VALID_DOC_TYPES = new Set<DocType>(docTypes);

export function shareMiddleware(): Connect.NextHandleFunction {
  return async (req, res, next) => {
    const url = new URL(req.url || "/", "http://localhost");
    const createMatch = url.pathname.match(/^\/api\/orders\/([^/]+)\/share$/);
    const readMatch = url.pathname.match(/^\/api\/share\/([a-f0-9]{48})$/);
    if (!createMatch && !readMatch) return next();

    const reply = jsonReply(res);

    try {
      if (readMatch) {
        if (req.method !== "GET") return reply(405, {error: "不支持这个操作"});
        await store.migrate();
        const r = await store.pool.query(
          "SELECT payload FROM public_shares WHERE token=$1",
          [readMatch[1]],
        );
        if (!r.rowCount) return reply(404, {error: "这份报价分享链接不存在或已失效"});
        return reply(200, {share: r.rows[0].payload});
      }

      if (!requestUser(req)) return reply(401, {error: "请先登录"});
      if (req.method !== "POST") return reply(405, {error: "不支持这个操作"});
      checkOrigin(req, "不允许跨站创建分享链接", "当前来源无法创建分享链接");
      const parsed = await readSubmission(req, 64 * 1024);
      const docType: DocType = VALID_DOC_TYPES.has(parsed?.docType) ? parsed.docType : "quotation";
      const expectedRevision = Number.isSafeInteger(parsed?.expectedRevision) ? parsed.expectedRevision : undefined;

      const orderId = decodeURIComponent(createMatch![1]);
      const current = await store.state();
      const order = current.data?.quotes.find((q: Quote) => q.id === orderId && q.docType === "order");
      if (!order) return reply(404, {error: "没有找到这张订单"});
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
      await store.migrate();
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

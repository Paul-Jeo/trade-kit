import {randomBytes} from "node:crypto";
import type {Connect, Plugin} from "vite";
import type {DocType, Quote} from "../src/domain.ts";
import {buildPublicOrderShare, publicShareIssues} from "../src/share-view.ts";
import {openAccess, requestUser} from "./auth.ts";
import {store, workspaceId} from "./store.ts";
import {ApiError} from "./validation.ts";

const VALID_DOC_TYPES = new Set<DocType>(["quotation", "proforma", "contract", "commercial", "packing"]);

export function shareMiddleware(): Connect.NextHandleFunction {
  const middleware: Connect.NextHandleFunction = async (req, res, next) => {
    const url = new URL(req.url || "/", "http://localhost");
    const createMatch = url.pathname.match(/^\/api\/orders\/([^/]+)\/share$/);
    const readMatch = url.pathname.match(/^\/api\/share\/([a-f0-9]{48})$/);
    if (!createMatch && !readMatch) return next();

    const reply = (status: number, data: unknown) => {
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end(JSON.stringify(data));
    };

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
      if (req.headers.origin) {
        try {
          if (new URL(req.headers.origin).host !== req.headers.host)
            return reply(403, {error: "不允许跨站创建分享链接"});
        } catch {
          return reply(403, {error: "当前来源无法创建分享链接"});
        }
      }

      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += Buffer.byteLength(chunk);
        if (size > 64 * 1024) throw new ApiError(413, "提交的内容太多了，请精简后再试");
        chunks.push(Buffer.from(chunk));
      }
      let docType: DocType = "quotation";
      let expectedRevision: number | undefined;
      if (chunks.length) {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (parsed?.docType && VALID_DOC_TYPES.has(parsed.docType)) docType = parsed.docType;
          if (typeof parsed?.expectedRevision === "number" && Number.isSafeInteger(parsed.expectedRevision)) {
            expectedRevision = parsed.expectedRevision;
          }
        } catch {
          throw new ApiError(400, "提交的数据格式不对，请刷新页面后再试");
        }
      }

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
  return middleware;
}

export function shareApi(): Plugin {
  return {
    name: "share-api",
    configureServer(s) { s.middlewares.use(shareMiddleware()); },
    configurePreviewServer(s) { s.middlewares.use(shareMiddleware()); },
  };
}

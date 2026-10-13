import type { Plugin, Connect } from "vite";
import { existsSync, createReadStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { store, workspaceId } from "./store.ts";
import { requestUser } from "./auth.ts";
import { validateTemplateConfig } from "./template-validation.ts";
import { ApiError, validateData } from "./validation.ts";
import { enqueue } from "./jobs.ts";
import { chinesePdfFilename, pdfRoot } from "./render-service.ts";
export { chinesePdfFilename };
import { quoteErrors, type Quote } from "../src/domain.ts";

const ROOT = pdfRoot;
const legacyWorkspaceId = process.env.QUOTE_LEGACY_WORKSPACE_ID || "local";
const BODY_LIMIT = 40 * 1024 * 1024;
const requireValue = (ok: unknown, message: string) => {
  if (!ok) throw new ApiError(400, message);
};
export function validateQuote(value: unknown): Quote {
  requireValue(value && typeof value === "object", "报价数据格式错误");
  const q = value as Quote;
  validateData({ version: 1, company: q.company, templates: [], quotes: [q] });
  const text = (v: unknown) => {
    requireValue(
      typeof v === "string" && v.length <= 30000,
      "字段应为文字，且不超过30000字",
    );
  };
  const image = (v: unknown) => {
    requireValue(
      typeof v === "string" &&
        (v === "" ||
          /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v)),
      "图片格式错误",
    );
    requireValue((v as string).length < 14 * 1024 * 1024, "单张图片超过10MB");
  };
  const array = (v: unknown, max: number) => {
    requireValue(Array.isArray(v) && v.length <= max, "列表格式错误或内容过多");
  };
  const extras = (fs: Quote["extras"]) => {
    array(fs, 100);
    fs.forEach((f) => {
      text(f.id);
      text(f.label);
      if ((f as any).showInPdf !== undefined)
        requireValue(
          typeof (f as any).showInPdf === "boolean",
          "PDF 显示配置应为布尔值",
        );
      requireValue(
        ["text", "number", "date", "image", "select"].includes(f.type),
        "字段类型错误",
      );
      if (f.columnKey) text(f.columnKey);
      if (f.type === "select" && f.value) {
        const option = f.options?.find((o) => o.code === f.value);
        requireValue(
          option && option.label.trim(),
          "下拉字段选项代码无效或缺少显示名称",
        );
      }
      f.type === "image" ? image(f.value) : text(f.value);
    });
  };
  [
    "id",
    "number",
    "title",
    "date",
    "customer",
    "customerContact",
    "phone",
  ].forEach((k) => text(q[k as keyof Quote]));
  requireValue(
    Number.isSafeInteger(q.revision) && q.revision > 0,
    "报价修订无效",
  );
  requireValue(["USD", "CNY", "EUR", "VND"].includes(q.currency), "币种无效");
  requireValue(["order", "unit"].includes(q.mode), "报价模式无效");
  requireValue(q.company && q.template, "缺少公司或模板");
  [
    "name",
    "address",
    "contact",
    "phone",
    "zalo",
    "email",
    "partner",
    "partnerAddress",
  ].forEach((k) => text(q.company[k as keyof Quote["company"]]));
  requireValue(/^#[0-9a-f]{6}$/i.test(q.template.accent), "模板颜色无效");
  requireValue(
    ["portrait", "landscape"].includes(q.template.paper),
    "纸张方向无效",
  );
  requireValue(Number.isSafeInteger(q.template.version), "模板版本无效");
  validateTemplateConfig(q.template);
  extras(q.extras);
  array(q.schemes, 30);
  requireValue(q.schemes.length, "请添加报价方案");
  q.schemes.forEach((s) => {
    [s.id, s.name, s.condition, s.trade, s.terms, s.discount].forEach(text);
    extras(s.extras);
    array(s.products, 500);
    array(s.fees, 100);
    if (s.productColumns) {
      array(s.productColumns, 60);
      const keys = s.productColumns.map((c) => c.key);
      requireValue(new Set(keys).size === keys.length, "产品字段重复");
      for (const key of [
        "index",
        "name",
        "image",
        "spec",
        "quantity",
        "price",
        "amount",
      ])
        requireValue(keys.includes(key), "基础产品字段缺失");
      s.productColumns.forEach((c) => {
        text(c.key);
        text(c.label);
        requireValue(
          c.type
            ? ["text", "number", "date", "image", "select"].includes(c.type) &&
                c.key.startsWith("custom-")
            : [
                "index",
                "name",
                "image",
                "model",
                "spec",
                "quantity",
                "price",
                "amount",
              ].includes(c.key),
          "产品字段无效",
        );
      });
    }
    s.products.forEach((p) => {
      [p.id, p.name, p.model, p.spec, p.quantity, p.unit, p.price].forEach(
        text,
      );
      image(p.image);
      extras(p.extras);
      p.extras.forEach((f) => {
        if (f.columnKey)
          requireValue(
            s.productColumns?.some((c) => c.key === f.columnKey),
            "产品字段没有对应列配置",
          );
      });
    });
    s.fees.forEach((f) => [f.id, f.name, f.amount].forEach(text));
  });
  const errors = quoteErrors(q);
  requireValue(!errors.length, errors.join("；"));
  return q;
}

export function pdfMiddleware(): Connect.NextHandleFunction {
  const middleware: Connect.NextHandleFunction = async (req, res, next) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (!url.pathname.startsWith("/api/pdf")) return next();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const reply = (status: number, data: unknown) => {
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify(data));
    };
    if (!requestUser(req)) return reply(401, { error: "请先登录" });
    if (req.method === "GET") {
      const match = url.pathname.match(
        /^\/api\/pdf\/([a-f0-9-]{36})\/(quote\.pdf|page-[1-9]\d*\.png)$/,
      );
      if (!match) return reply(404, { error: "文件不存在" });
      const path = join(ROOT, match[1], match[2]);
      if (
        !existsSync(path) ||
        !existsSync(join(ROOT, match[1], "manifest.json"))
      ) {
        try {
          const bytes = await store.file(match[1], match[2]);
          const manifest = await store.file(match[1], "manifest.json");
          if (bytes && manifest) {
            await mkdir(join(ROOT, match[1]), { recursive: true });
            await writeFile(path, bytes);
            await writeFile(join(ROOT, match[1], "manifest.json"), manifest);
          }
        } catch {
          return reply(503, { error: "数据库不可用，无法恢复历史文件" });
        }
      }
      if (
        !existsSync(path) ||
        !existsSync(join(ROOT, match[1], "manifest.json"))
      )
        return reply(404, { error: "文件不存在或生成尚未完成" });
      let ownership;
      try {
        ownership = JSON.parse(
          await readFile(join(ROOT, match[1], "manifest.json"), "utf8"),
        );
      } catch {
        return reply(500, { error: "文件记录无法读取" });
      }
      if (
        ownership.workspaceId
          ? ownership.workspaceId !== workspaceId
          : requestUser(req)?.role !== "admin" ||
            workspaceId !== legacyWorkspaceId
      )
        return reply(403, { error: "没有此文件的访问权限" });
      if (ownership.workspaceId) {
        try {
          if (!(await store.exportById(match[1])))
            return reply(404, { error: "文件尚未完成登记" });
        } catch {
          return reply(503, { error: "数据库不可用，无法核对文件归属" });
        }
      }
      if (match[2] === "quote.pdf") {
        let manifest;
        try {
          manifest = JSON.parse(
            await readFile(join(ROOT, match[1], "manifest.json"), "utf8"),
          );
        } catch {
          return reply(500, { error: "文件记录无法读取，请重新生成" });
        }
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader(
          "Content-Disposition",
          `${url.searchParams.has("download") ? "attachment" : "inline"}; filename="quote_zh.pdf"; filename*=UTF-8''${encodeURIComponent(manifest.filename)}`,
        );
      } else res.setHeader("Content-Type", "image/png");
      createReadStream(path)
        .on("error", () => res.destroy())
        .pipe(res);
      return;
    }
    if (req.method !== "POST" || url.pathname !== "/api/pdf")
      return reply(405, { error: "不支持的请求" });
    if (req.headers.origin) {
      try {
        if (new URL(req.headers.origin).host !== req.headers.host)
          return reply(403, { error: "不允许跨站生成请求" });
      } catch {
        return reply(403, { error: "请求来源无效" });
      }
    }
    if (!req.headers["content-type"]?.startsWith("application/json"))
      return reply(415, { error: "请使用 JSON 报价数据" });
    try {
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        size += Buffer.byteLength(chunk);
        if (size > BODY_LIMIT)
          return reply(413, { error: "报价图片和内容超过40MiB" });
        chunks.push(Buffer.from(chunk));
      }
      const quote = validateQuote(
        JSON.parse(Buffer.concat(chunks).toString("utf8")),
      );
      const queued = await enqueue(quote, requestUser(req)!.role);
      return "result" in queued
        ? reply(200, queued.result)
        : reply(202, queued);
    } catch (e) {
      if (!(e instanceof ApiError) && !(e instanceof SyntaxError)) {
        const error = e as { name?: string; code?: string; syscall?: string };
        process.stderr.write(
          JSON.stringify({
            event: "pdf-task-infrastructure-error",
            name: error?.name,
            code: error?.code,
            syscall: error?.syscall,
          }) + "\n",
        );
      }
      reply(
        e instanceof ApiError ? e.status : e instanceof SyntaxError ? 400 : 503,
        {
          error:
            e instanceof ApiError
              ? e.message
              : e instanceof SyntaxError
                ? "JSON 格式错误"
                : "PDF 任务服务不可用，请检查数据库与渲染环境",
        },
      );
    }
  };
  return middleware;
}
export function pdfApi(): Plugin {
  return {
    name: "pdf-api",
    configureServer(s) {
      s.middlewares.use(pdfMiddleware());
    },
    configurePreviewServer(s) {
      s.middlewares.use(pdfMiddleware());
    },
  };
}

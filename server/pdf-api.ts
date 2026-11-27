import { checkTargetLanguage, localizationForPdf, MissingContractTranslation } from "./localization-service.ts";
import { contractTranslationCode, isTranslationLanguage, type TranslationLanguage } from "../src/localization.ts";
import { phase5 } from "../src/features.ts";
import type { DocType, Quote } from "../src/domain.ts";
import type { Plugin, Connect } from "vite";
import { existsSync, createReadStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { store, workspaceId } from "./store.ts";
import { requestUser } from "./auth.ts";
import { ApiError } from "./validation.ts";
import { enqueue } from "./jobs.ts";
import { chinesePdfFilename, pdfRoot, resolvedLayout } from "./render-service.ts";
export { chinesePdfFilename };
import { validateQuote } from "./quote-validation.ts";
import { docTypes, documentView } from "../src/documents.ts";
import { quoteErrors } from "../src/domain.ts";
export { validateQuote } from "./quote-validation.ts";

const ROOT = pdfRoot;
// Which languages a document can print in. No language means Chinese. English, Spanish,
// German and French need the order's English name and address.
export async function checkPdfLanguage(quote: Quote, view: DocType | undefined, language: unknown): Promise<TranslationLanguage | undefined> {
  if (language === undefined || language === null || language === "") {
    if (view === "contract") throw new ApiError(400, phase5.enabled
      ? "合同是中文和外文对照，请先选一种外语"
      : "合同是中越对照的，请先生成越南文再预览");
    return undefined;
  }
  if (!isTranslationLanguage(language)) throw new ApiError(400, "目标语言无效");
  if (language === "vi") return language;
  if (quote.docType !== "order") throw new ApiError(400, "旧报价单只有中文和越南文");
  if (view === "contract" && !phase5.enabled) throw new ApiError(400, "合同目前只有中文越南文对照版");
  const layout = await resolvedLayout(quote, view);
  if (layout === "dongming" || (view === "contract" && layout !== "formal"))
    throw new ApiError(400, "这种版式只有中文和越南文，换成正式版式可以出其他语言");
  checkTargetLanguage(quote, language);
  return language;
}
const legacyWorkspaceId = process.env.QUOTE_LEGACY_WORKSPACE_ID || "local";
const BODY_LIMIT = 40 * 1024 * 1024;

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
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const quote = validateQuote(body.quote ?? body);
      // An order names which of its documents to render; a legacy quotation names none.
      const view = quote.docType === "order" ? docTypes.find((t) => t === body.view) : undefined;
      if (quote.docType === "order" && !view) throw new ApiError(400, "请选择要预览的单据");
      if (body.view !== undefined && quote.docType !== "order") throw new ApiError(400, "请选择要预览的单据");
      if (view) {
        const problems = quoteErrors(documentView(quote, view));
        if (problems.length) throw new ApiError(400, problems.join("；"));
      }
      const language = await checkPdfLanguage(quote, view, body.language);
      const translated = language ? await localizationForPdf(body.localizationId, body.localizationVersion, quote, language, view) : undefined;
      const queued = await enqueue(quote, requestUser(req)!.role, translated, view, body.sealHash);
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
          ...(e instanceof MissingContractTranslation ? {code: contractTranslationCode} : {}),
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

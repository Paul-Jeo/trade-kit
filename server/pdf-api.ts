import type { PoolClient } from "pg";
import type { CompanyProfile } from "../src/domain.ts";
import type { WriteResult } from "./bots/core.ts";
import { canStampDocument, sealForDocument } from "../src/companies.ts";
import { documentTemplate } from "../src/documents.ts";
import { entriesForDocument, entriesMatch, applyTranslations, strategyOf, type TranslationEntry, type Localization } from "../src/localization.ts";
import { persistSeal } from "./asset-store.ts";
import { imageId } from "./images.ts";
import { cached } from "./storage/pdf-exports.ts";
import { quoteHash } from "./store.ts";
import { cacheKey, rendererFingerprint } from "./render-service.ts";
import {defineApi, jsonReply, readJson, uuidPattern} from './api-plugin.ts';
import { bodyBudget, BusyError, ConcurrencyGate } from "./http/budget.ts";
import { checkTargetLanguage, localizationForPdf, MissingContractTranslation } from "./localization-service.ts";
import { contractTranslationCode, isTranslationLanguage, type TranslationLanguage } from "../src/localization.ts";
import { phase5 } from "../src/features.ts";
import { isDocType, quoteErrors, type DocType, type Quote } from "../src/domain.ts";
import type {Connect} from "vite";
import { existsSync, createReadStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { join } from "node:path";
import { store, workspaceId } from "./store.ts";
import { requestUser, checkWrite } from "./auth.ts";
import { ApiError } from "./api-error.ts";
import { enqueue } from "./jobs.ts";
import { chinesePdfFilename, pdfRoot, resolvedLayout } from "./render-service.ts";
export { chinesePdfFilename };
import { validateQuote } from "./quote-validation.ts";
import { documentView } from "../src/documents.ts";
import { xlsxExportMiddleware } from "./xlsx-export-api.ts";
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
const submissions = new ConcurrencyGate(2);
const restoring = new Map<string, Promise<boolean>>();

async function restoreFile(id: string, file: string, path: string) {
  const bytes = await store.file(id, file);
  if (!bytes) return false;
  const dir = join(ROOT, id);
  await mkdir(dir, {recursive: true});
  const temporary = join(dir, `.${file}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, bytes, {flag: "wx"});
    if (!bytes.length || (await stat(temporary)).size !== bytes.length)
      throw new Error("Incomplete PDF file");
    if (file === "manifest.json") {
      const manifest = JSON.parse(await readFile(temporary, "utf8"));
      if (manifest?.id !== id || manifest.workspaceId !== workspaceId || typeof manifest.filename !== "string")
        throw new Error("Invalid PDF manifest");
    }
    if (!existsSync(path)) await rename(temporary, path);
    return true;
  } finally {
    await rm(temporary, {force: true});
  }
}

function ensureFile(id: string, file: string) {
  const path = join(ROOT, id, file);
  if (existsSync(path)) return true;
  const key = `${id}:${file}`;
  let pending = restoring.get(key);
  if (!pending) {
    pending = restoreFile(id, file, path).finally(() => restoring.delete(key));
    restoring.set(key, pending);
  }
  return pending;
}

export function pdfMiddleware(): Connect.NextHandleFunction {
  const handleXlsx = xlsxExportMiddleware();
  return async (req, res, next) => {
    const url = new URL(req.url || "/", "http://localhost");
    if (/^\/api\/orders\/[^/]+\/export-xlsx$/.test(url.pathname)) {
      return handleXlsx(req, res, next);
    }
    if (!url.pathname.startsWith("/api/pdf")) return next();
    const cacheControl = "private, no-store";
    res.setHeader("Cache-Control", cacheControl);
    res.setHeader("X-Content-Type-Options", "nosniff");
    const reply = jsonReply(res, cacheControl);
    const user = requestUser(req);
    if (!user) return reply(401, { error: "请先登录" });
    if (req.method === "GET") {
      const match = url.pathname.match(
        /^\/api\/pdf\/([^/]+)\/(quote\.pdf|manifest\.json|page-[1-9]\d*\.png)$/,
      );
      if (!match || !uuidPattern.test(match[1])) return reply(404, { error: "文件不存在" });
      const [, id, file] = match;
      const path = join(ROOT, id, file);
      const manifestPath = join(ROOT, id, "manifest.json");
      try {
        if (!await ensureFile(id, "manifest.json"))
          return reply(404, { error: "文件不存在或生成尚未完成" });
      } catch {
        return reply(503, { error: "历史文件暂时无法恢复，请稍后重试" });
      }
      let manifest;
      try {
        manifest = JSON.parse(await readFile(manifestPath, "utf8"));
        if (!manifest || typeof manifest.filename !== "string")
          return reply(500, { error: "文件记录无法读取" });
      } catch {
        return reply(500, { error: "文件记录无法读取" });
      }
      if (
        manifest.workspaceId
          ? manifest.workspaceId !== workspaceId
          : user.role !== "admin" ||
            workspaceId !== legacyWorkspaceId
      )
        return reply(403, { error: "没有此文件的访问权限" });
      if (manifest.workspaceId) {
        try {
          if (!(await store.exportById(id)))
            return reply(404, { error: "文件尚未完成登记" });
        } catch {
          return reply(503, { error: "数据库不可用，无法核对文件归属" });
        }
      }
      if (file.startsWith("page-") && (!Array.isArray(manifest.pages) ||
        !manifest.pages.some((page: {file: string}) => page?.file === file)))
        return reply(404, { error: "文件不存在" });
      try {
        if (!await ensureFile(id, file)) return reply(404, { error: "文件不存在或生成尚未完成" });
      } catch {
        return reply(503, { error: "历史文件暂时无法恢复，请稍后重试" });
      }
      if (res.destroyed) return;
      if (file === "quote.pdf") {
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader(
          "Content-Disposition",
          `${url.searchParams.has("download") ? "attachment" : "inline"}; filename="quote_zh.pdf"; filename*=UTF-8''${encodeURIComponent(manifest.filename)}`,
        );
      } else res.setHeader("Content-Type", file === "manifest.json" ? "application/json; charset=utf-8" : "image/png");
      try {
        await pipeline(createReadStream(path), res);
      } catch {
        res.destroy();
      }
      return;
    }
    if (req.method !== "POST" || url.pathname !== "/api/pdf")
      return reply(405, { error: "不支持的请求" });
    let release: (() => void) | undefined;
    try {
      checkWrite(req, "不允许跨站生成请求", "请使用 JSON 报价数据");
      release = await submissions.acquire();
      const body = await readJson(req, BODY_LIMIT, "报价图片和内容超过40MiB", {budget: bodyBudget});
      const quote = validateQuote(body.quote ?? body);
      // An order names which of its documents to render; a legacy quotation names none.
      const view = quote.docType === "order" && isDocType(body.view) ? body.view : undefined;
      if (quote.docType === "order" && !view) throw new ApiError(400, "请选择要预览的单据");
      if (body.view !== undefined && quote.docType !== "order") throw new ApiError(400, "请选择要预览的单据");
      if (view) {
        const problems = quoteErrors(documentView(quote, view));
        if (problems.length) throw new ApiError(400, problems.join("；"));
      }
      const language = await checkPdfLanguage(quote, view, body.language);
      const translated = language ? await localizationForPdf(body.localizationId, body.localizationVersion, quote, language, view) : undefined;
      const queued = await enqueue(quote, user.role, translated, view, body.sealHash);
      return "result" in queued
        ? reply(200, queued.result)
        : reply(202, queued);
    } catch (e) {
      if (req.aborted || res.destroyed) return;
      if (e instanceof BusyError) res.setHeader("Retry-After", "2");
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
    } finally {
      release?.();
    }
  };
}

export const pdfApi = defineApi('pdf-api', pdfMiddleware);

export async function enqueueOrderTx(c: PoolClient, q: Quote, view: DocType, requested: unknown, companies: CompanyProfile[]): Promise<WriteResult> {
  validateQuote(q);
  const problems = quoteErrors(documentView(q,view));
  if (problems.length) throw new ApiError(400,problems.join("；"));
  const {localization} = await orderTranslationTx(c,q,view,requested);
  const seal = canStampDocument(q,view) ? sealForDocument(q,companies,view) : "";
  const sealHash = seal ? imageId(seal) : "";
  if (seal) await persistSeal(c,workspaceId,sealHash,seal);
  const fingerprint = await rendererFingerprint(q,view);
  const key = cacheKey(q,fingerprint,localization,view,sealHash);
  const manifest = await cached(c,workspaceId,key);
  if (manifest) return {data:{result:manifest},mutatedScopes:[]};
  await c.query(`INSERT INTO pdf_jobs(id,workspace_id,cache_key,quote_id,revision,quote,renderer_hash,status,localization,view)
    VALUES($1,$2,$3,$4,$5,$6,$7,'queued',$8,$9) ON CONFLICT DO NOTHING`,
    [randomUUID(),workspaceId,key,q.id,q.revision,sealHash ? {order:q,sealHash} : q,fingerprint,localization,view]);
  const job = (await c.query('SELECT id AS "jobId",status FROM pdf_jobs WHERE workspace_id=$1 AND cache_key=$2 FOR UPDATE',
    [workspaceId,key])).rows[0];
  if (!job || job.status === "failed" || job.status === "succeeded") throw new ApiError(409,"请在订单页核对 PDF 任务状态");
  return {data:job,status:"queued",mutatedScopes:["exports"]};
}

export async function orderTranslationTx(c: PoolClient, q: Quote, view: DocType, requested: unknown) {
  if (!documentTemplate(q,view) && !(q.companyId && q.template.layout))
    throw new ApiError(409,"请先在订单页确认并保存旧订单版式");
  const language = await checkPdfLanguage(q,view,requested === "zh" ? undefined : requested);
  if (language) {
    const row = (await c.query("SELECT * FROM localizations WHERE workspace_id=$1 AND quote_id=$2 AND revision=$3 AND strategy=$4 AND status='succeeded' FOR SHARE",
      [workspaceId,q.id,q.revision,strategyOf(language)])).rows[0];
    if (!row || quoteHash(row.quote) !== quoteHash(q) || !entriesMatch(q,row.entries,language,view))
      throw new ApiError(409,"请先生成与订单版本一致的译文");
    const entries = entriesForDocument<TranslationEntry>(row.entries,language,view);
    const glossary = await store.glossary(c);
    if (entries.some(e => e.origin !== "manual" && e.glossaryId &&
      glossary.glossary?.find(v => v.id === e.glossaryId)?.revision !== e.glossaryRevision))
      throw new ApiError(409,"术语已变化，请先核对译文");
    const translated = applyTranslations(q,entries,language,view);
    const localization: Localization = {id:row.id,quoteId:q.id,revision:q.revision,version:row.version,status:row.status,
      entries,error:row.error,usage:row.usage,model:row.model,language};
    return {localization,translated};
  }
  return {localization:undefined,translated:q};
}

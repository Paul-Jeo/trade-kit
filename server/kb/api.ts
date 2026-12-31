import {
  normalizeKbAssetPath,
  type KbAssetWriteInput, type KbCompanyConfigPatch, type KbEntryWriteInput, type KbImportFilePayload, type KbMaterialMetadata, type KbQuoteWriteInput,
} from "../../src/kb-types.ts";
import { ApiError } from "../api-error.ts";
import { defineApi, jsonReply, readJson, uuidPattern } from "../api-plugin.ts";
import { requestUser } from "../auth.ts";
import { requestAbort } from "../http/budget.ts";
import { checkWrite, requestUrl } from "../http/guards.ts";
import { uploadKbImageAsset } from "./asset-upload.ts";
import { assetPolicy } from "./importer.ts";
import { runKbRecallTest } from "./recall-test.ts";
import { syncProductLibraryToKb } from "./sku-sync.ts";
import { batchUpsertAssets, editRecord, exportKb, finishImport, patchCompany, preview, workspace, type AssetCreatePatch, type Collection } from "./store.ts";

function invalid(): never {
  throw new ApiError(400, "知识库数据格式有误，请检查后重试");
}
function object(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
}
function text(value: unknown, max = 2048) {
  if (typeof value !== "string" || value.length > max || /[\0\ud800-\udfff]/u.test(value)) invalid();
  return value.trim();
}
function required(value: unknown, max = 2048) {
  return text(value, max) || invalid();
}
function uuid(value: string) {
  return uuidPattern.test(value) ? value : invalid();
}
function strings(value: unknown) {
  if (!Array.isArray(value)) invalid();
  return value.map(v => required(v));
}
function numeric(value: unknown, min = 0, max = 1e15) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) invalid();
  return value;
}
function bool(value: unknown) {
  if (value !== undefined && typeof value !== "boolean") invalid();
  return value;
}
function choice<const T extends string>(value: unknown, items: readonly T[]): T {
  return items.find(item => item === value) ?? invalid();
}
function canonicalAssetPath(value: unknown, fallback?: string): string {
  if (value === undefined || value === null) {
    if (fallback) return fallback;
    invalid();
  }
  if (typeof value !== "string" || value.length > 2048 || /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value)) invalid();
  const normalized = normalizeKbAssetPath(value);
  return normalized || invalid();
}
function materialMeta(data: Record<string, unknown>): KbMaterialMetadata {
  const out: KbMaterialMetadata = {};
  if (data.materialScope !== undefined) out.materialScope = choice(data.materialScope, ["company", "role"]);
  if (data.tags !== undefined) {
    if (!Array.isArray(data.tags) || data.tags.length > 20) invalid();
    const cleaned = [...new Set(data.tags.map(t => text(t, 64)).filter(Boolean))];
    out.tags = cleaned;
  }
  return out;
}

function parseAssetCreate(data: Record<string, unknown>): AssetCreatePatch {
  const filename = canonicalAssetPath(data.filename);
  const relativePath = canonicalAssetPath(data.relativePath, filename);
  const policy = choice(data.sendPolicy, ["allow", "forbidden"]);
  const sendPolicy = assetPolicy(relativePath + "/" + filename) === "forbidden" ? "forbidden" : policy;
  const out: AssetCreatePatch = { filename, relativePath, sendPolicy, ...materialMeta(data) };
  if (data.assetHash !== undefined) out.assetHash = data.assetHash === null ? null : text(data.assetHash);
  if (data.title !== undefined) out.title = text(data.title);
  if (data.useCase !== undefined) out.useCase = text(data.useCase);
  if (data.cautionNote !== undefined) out.cautionNote = text(data.cautionNote);
  return out;
}

function config(body: Record<string, unknown>): KbCompanyConfigPatch {
  const p = body.pricingConfig;
  const g = body.guardConfig;
  if (p === undefined && g === undefined) invalid();
  const patch: KbCompanyConfigPatch = {};
  if (p !== undefined) {
    object(p);
    if (p.markupTiers !== undefined && !Array.isArray(p.markupTiers)) invalid();
    patch.pricingConfig = {
      fxRate: p.fxRate === undefined ? undefined : numeric(p.fxRate, 0.000001),
      defaultMarkupRate: p.defaultMarkupRate === undefined ? undefined : numeric(p.defaultMarkupRate),
      decimalPlaces: p.decimalPlaces === undefined ? undefined : Number.isInteger(p.decimalPlaces) ? numeric(p.decimalPlaces, 0, 12) : invalid(),
      defaultIncoterms: p.defaultIncoterms === undefined ? undefined : text(p.defaultIncoterms),
      directFxCategories: p.directFxCategories === undefined ? undefined : strings(p.directFxCategories),
      markupTiers: p.markupTiers?.map(item => {
        object(item);
        return { label: required(item.label), minQty: item.minQty === undefined ? undefined : numeric(item.minQty),
          markupRate: numeric(item.markupRate) };
      }),
    };
  }
  if (g !== undefined) {
    object(g);
    patch.guardConfig = {
      colleagueWindowHours: g.colleagueWindowHours === undefined ? undefined : numeric(g.colleagueWindowHours),
      expectedSenders: g.expectedSenders === undefined ? undefined : strings(g.expectedSenders),
      colleagueNames: g.colleagueNames === undefined ? undefined : strings(g.colleagueNames),
      maxWordsPerMessage: g.maxWordsPerMessage == null ? g.maxWordsPerMessage : numeric(g.maxWordsPerMessage, 1),
      banTerms: g.banTerms === undefined ? undefined : strings(g.banTerms),
    };
  }
  return patch;
}

function record(collection: Collection, data: Record<string, unknown>): KbEntryWriteInput | KbQuoteWriteInput | KbAssetWriteInput {
  const meta = materialMeta(data);
  if (collection === "assets") {
    const filename = canonicalAssetPath(data.filename);
    const relativePath = canonicalAssetPath(data.relativePath, filename);
    const rawPolicy = data.sendPolicy === "restricted" ? "forbidden" : data.sendPolicy;
    const policy = choice(rawPolicy, ["allow", "forbidden"]);
    return { ...meta, filename, relativePath, assetHash: data.assetHash == null ? null : text(data.assetHash),
      title: text(data.title ?? filename), useCase: text(data.useCase ?? ""), cautionNote: text(data.cautionNote ?? ""),
      sendPolicy: assetPolicy(relativePath + "/" + filename) === "forbidden" ? "forbidden" : policy };
  }
  const common = { ...meta, searchAliases: text(data.searchAliases ?? "", 65536), sourceRef: text(data.sourceRef ?? "") };
  if (collection === "entries") {
    return { ...common, kind: choice(data.kind, ["rule", "fact"]), topic: required(data.topic), title: required(data.title),
      content: required(data.content, 256 * 1024), priority: numeric(data.priority ?? 100, -1e9),
      status: choice(data.status ?? "active", ["active", "deprecated"]) };
  }
  const brand = text(data.brand), model = text(data.model), spec = text(data.spec ?? "");
  if (!brand && !model && !spec) invalid();
  return { ...common, brand, model, spec, category: text(data.category ?? ""), unit: text(data.unit ?? ""),
    productId: data.productId == null ? null : text(data.productId), costPrice: data.costPrice == null ? null : numeric(data.costPrice),
    costCurrency: required(data.costCurrency ?? "CNY", 16), formulaMode: choice(data.formulaMode ?? "markup", ["markup", "fixed_usd", "direct_fx"]),
    stockStatus: choice(data.stockStatus ?? "check_required", ["in_stock", "check_required", "restricted", "out"]),
    restrictions: text(data.restrictions ?? "") };
}

function filePayload(value: unknown): KbImportFilePayload {
  object(value);
  const relativePath = required(value.relativePath).replaceAll("\\", "/");
  if (relativePath.startsWith("/") || /^[a-z]:/i.test(relativePath) || relativePath.split("/").includes("..")) invalid();
  const { textContent, base64Content, sha256 } = value;
  if (textContent !== undefined && (typeof textContent !== "string" || /[\0\ud800-\udfff]/u.test(textContent))) invalid();
  if (base64Content !== undefined && (typeof base64Content !== "string" || textContent !== undefined
    || !/^[a-zA-Z0-9+/]*={0,2}$/.test(base64Content))) invalid();
  if (sha256 !== undefined && (typeof sha256 !== "string" || !/^[a-f\d]{64}$/i.test(sha256))) invalid();
  return { relativePath, filename: required(value.filename), sizeBytes: numeric(value.sizeBytes),
    mime: text(value.mime ?? ""), assetOnly: bool(value.assetOnly), sha256, textContent, base64Content };
}

export const kbApi = defineApi("kb-api", () => async (req, res, next) => {
  const reply = jsonReply(res);
  try {
    const { pathname, searchParams } = requestUrl(req);
    if (!pathname.startsWith("/api/kb/")) return next();
    const user = requestUser(req);
    if (!user) throw new ApiError(401, "请先登录");
    const path = pathname.slice("/api/kb/".length);
    const { method } = req;
    const company = () => required(searchParams.get("companyId"), 128);
    if (method === "GET") {
      if (path === "workspace") return reply(200, await workspace(company()));
      if (path === "export") return reply(200, await exportKb(company()));
      return next();
    }
    if (method === "POST" && path === "recall-test") {
      checkWrite(req);
      const body: unknown = await readJson(req, 64 * 1024, "检索请求超过 64 KiB");
      object(body);
      const companyId = body.companyId !== undefined ? required(body.companyId, 128) : company();
      const queryText = text(body.queryText ?? "", 1024);
      const tags = body.tags === undefined ? undefined : strings(body.tags);
      const limit = body.limit === undefined ? undefined : numeric(body.limit, 1, 20);
      return reply(200, await runKbRecallTest({ companyId, queryText, tags, limit }, { userRole: user.role }));
    }
    if (user.role !== "admin") throw new ApiError(403, "仅管理员可修改公司知识库与价格规则");
    checkWrite(req);
    const run = /^imports\/([^/]+)\/(apply|discard)$/.exec(path);
    if (method === "POST" && run?.[2] === "discard") return reply(200, await finishImport(uuid(run[1])));
    const isPreview = method === "POST" && path === "imports/preview";
    const isImageUpload = method === "POST" && path === "assets/upload";
    const limit = isImageUpload ? 20 * 1024 * 1024 : isPreview ? 12 * 1024 * 1024 : 1024 * 1024;
    const limitMsg = isImageUpload ? "图片上传超过 14 MiB" : isPreview ? "导入内容超过 12 MiB" : "请求超过 1 MiB";
    const body: unknown = method === "DELETE" ? {} : await readJson(req, limit, limitMsg);
    object(body);
    if (isImageUpload) {
      const companyId = body.companyId !== undefined ? required(body.companyId, 128) : company();
      const filename = canonicalAssetPath(body.filename);
      const relativePath = body.relativePath !== undefined ? canonicalAssetPath(body.relativePath, filename) : filename;
      const sendPolicy = body.sendPolicy === undefined ? undefined : choice(body.sendPolicy, ["allow", "forbidden"]);
      const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl : invalid();
      return reply(200, await uploadKbImageAsset(companyId, {
        filename,
        relativePath,
        dataUrl,
        title: body.title === undefined ? undefined : text(body.title),
        useCase: body.useCase === undefined ? undefined : text(body.useCase),
        cautionNote: body.cautionNote === undefined ? undefined : text(body.cautionNote),
        sendPolicy,
        ...materialMeta(body),
      }));
    }
    if (method === "POST" && path === "sync-products") {
      const companyId = body.companyId !== undefined ? required(body.companyId, 128) : company();
      return reply(200, await syncProductLibraryToKb(companyId));
    }
    if (isPreview) {
      if (!Array.isArray(body.files) || !body.files.length) invalid();
      const files = body.files.map(filePayload);
      if (new Set(files.map(f => f.relativePath)).size !== files.length) invalid();
      const abort = requestAbort(req, res);
      try {
        return reply(200, await preview({ companyId: required(body.companyId, 128), files,
          useAiDistill: bool(body.useAiDistill) }, user.id, abort.signal));
      } finally { abort.dispose(); }
    }
    if (method === "POST" && run) return reply(200, await finishImport(uuid(run[1]),
      { acceptedOpIds: strings(body.acceptedOpIds), applyConfigPatches: bool(body.applyConfigPatches) }));
    if (method === "PATCH" && path === "company") return reply(200, await patchCompany(company(), config(body)));
    if (method === "POST" && path === "assets/batch") {
      if (!Array.isArray(body.assets) || !body.assets.length || body.assets.length > 200) invalid();
      const items = body.assets.map(raw => {
        object(raw);
        return parseAssetCreate(raw);
      });
      return reply(200, await batchUpsertAssets(company(), items));
    }
    const match = /^(entries|quotes|assets)(?:\/([^/]+))?$/.exec(path);
    if (match) {
      const collection = choice(match[1], ["entries", "quotes", "assets"]);
      const id = match[2] ? uuid(match[2]) : undefined;
      if (id && method === "DELETE") return reply(200, await editRecord(company(), collection, id));
      if (!id && method === "POST" && collection === "assets") {
        const res = await batchUpsertAssets(company(), [parseAssetCreate(body)]);
        return reply(200, { asset: res.assets[0], company: res.company });
      }
      if (id ? method === "PATCH" : method === "POST") {
        if (id && method === "PATCH" && collection === "assets" && body.sendPolicy !== undefined) {
          choice(body.sendPolicy, ["allow", "forbidden"]);
        }
        return reply(200, await editRecord(company(), collection, id, previous => record(collection, { ...previous, ...body })));
      }
    }
    return next();
  } catch (error) {
    if (res.destroyed) return;
    if (error instanceof ApiError) return reply(error.status, { error: error.message });
    return reply(503, { error: "知识库暂不可用，请稍后重试" });
  }
});

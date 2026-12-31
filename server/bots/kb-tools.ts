import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { VELA_CORE_TOOL_BY_NAME } from "../../src/bot-tools.ts";
import { assetPolicy } from "../kb/importer.ts";
import { matchQuoteRows } from "../kb/matcher.ts";
import { batchUpsertAssetsTx, bumpTx, editRecordTx, exportKb, loadKb, lockCompanyTx, upsertTx, workspace } from "../kb/store.ts";
import { ApiError } from "../api-error.ts";
import { object } from "../crm/validation.ts";
import type { WriteResult } from "./core.ts";
import { bad, forbidden, uuid, validate, type Actor } from "./validation.ts";

type Args = Record<string,unknown>;

export async function kbReadTx(c: PoolClient, tool: string, args: Args) {
  const id = String(args.companyId);
  if (tool === "vela_kb_workspace") return workspace(id,c);
  if (tool === "vela_kb_export" && args.format === "markdown") return exportKb(id,c);
  const {company,entries,quotes,assets} = await loadKb(id,c);
  if (tool === "vela_kb_export") return {company,entries,quotes,assets};
  const q = String(args.q).toLowerCase();
  const matches = (row: object) => Object.values(row).some(v => typeof v === "string" && v.toLowerCase().includes(q));
  const limit = Number(args.limit ?? 5);
  if (args.kind === "price") {
    const computed = matchQuoteRows(quotes,q,company.pricingConfig,limit);
    const byId = new Map(computed.map(hit => [hit.rowId,hit]));
    return quotes.filter(row => byId.has(row.id) || matches(row)).slice(0,limit)
      .map(row => ({...row,...byId.get(row.id),rowId:row.id,pricingConfig:company.pricingConfig}));
  }
  if (args.kind === "asset") return assets.filter(matches).slice(0,limit);
  return entries.filter(e => e.kind === args.kind && matches(e)).slice(0,limit);
}

function imported(args: Args): Args[] {
  const content = String(args.content).trim();
  let rows: unknown;
  if (content.startsWith("[") || content.startsWith("{")) {
    try { rows = JSON.parse(content); } catch { bad(); }
    if (!Array.isArray(rows)) rows = [rows];
  } else if (args.kind === "quote_rows") {
    const [header,...lines] = content.split(/\r?\n/);
    const fields = header.split("\t");
    rows = lines.map(line => Object.fromEntries(line.split("\t").map((v,i) => [fields[i],v])));
  } else {
    rows = [{ kind:"fact", title:content.split("\n")[0].slice(0,200), body:content }];
  }
  if (!Array.isArray(rows) || !rows.length || rows.length > 50) bad();
  if (args.kind === "quote_rows") validate(VELA_CORE_TOOL_BY_NAME.vela_kb_quote_rows_upsert.inputSchema,{companyId:args.companyId,rows});
  return rows.map((item: unknown) => {
    object(item);
    if (args.kind !== "quote_rows") {
      if ("companyId" in item || "expectedKbRevision" in item) bad();
      validate(VELA_CORE_TOOL_BY_NAME.vela_kb_entry_upsert.inputSchema,{...item,companyId:args.companyId});
    }
    return item;
  });
}

function positive(v: unknown) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1e15) bad();
  return n;
}

export async function kbWriteTx(c: PoolClient, a: Actor, tool: string, args: Args): Promise<WriteResult> {
  if (a.user.role !== "admin") forbidden();
  const id = String(args.companyId);
  const preview = tool === "vela_kb_import_preview";
  const revision = preview ? (await loadKb(id,c)).company.revision : await lockCompanyTx(c,id);
  if (args.expectedKbRevision !== undefined && args.expectedKbRevision !== revision)
    throw Object.assign(new ApiError(409,"知识库版本已变化"),{versions:{kb:revision}});
  const done = (ids: string[]): WriteResult => ({ data:{ids,revision:revision+1}, ids, versions:{kb:revision+1},mutatedScopes:["kb"] });
  if (tool === "vela_kb_company_config_update") {
    const fxRate = args.usdRate === undefined ? undefined : positive(args.usdRate);
    if (fxRate !== undefined && fxRate < 0.000001) bad();
    const pricingConfig = {fxRate,defaultMarkupRate:args.markupPct === undefined ? undefined : positive(args.markupPct)/100,
      pricingNote:args.pricingNote,replyTone:args.replyTone};
    await bumpTx(c,id,{pricingConfig});
    return done([id]);
  }
  if (tool === "vela_kb_entry_delete" || tool === "vela_kb_quote_row_delete") {
    const key = uuid(args.entryId ?? args.rowId);
    await editRecordTx(c,id,tool === "vela_kb_entry_delete" ? "entries" : "quotes",key);
    return done([key]);
  }
  const current = await loadKb(id,c);
  if (tool === "vela_kb_assets_upsert") {
    if (!Array.isArray(args.items)) bad();
    const inputs = args.items.map(item => {
      const old = item.id ? current.assets.find(asset => asset.id === item.id) ?? bad() : undefined;
      const filename = item.filename || old?.filename || item.title;
      if (/[\\/]|^\.{1,2}$/.test(filename) || old && old.filename !== filename) bad();
      const allow = item.sendPolicy ? item.sendPolicy === "allow" : old?.sendPolicy === "allow";
      return { filename,relativePath:old?.relativePath || filename,title:item.title,cautionNote:item.cautionNote,
        sendPolicy:allow ? assetPolicy(filename) : "forbidden" as const };
    });
    const saved = await batchUpsertAssetsTx(c,id,inputs);
    return done(saved.assets.map(v => v.id));
  }
  const quotes = tool === "vela_kb_quote_rows_upsert" || args.kind === "quote_rows";
  const rows = tool === "vela_kb_entry_upsert" ? [args] : tool === "vela_kb_quote_rows_upsert" ? args.rows : imported(args);
  if (!Array.isArray(rows)) bad();
  const changes = rows.map((r: Args) => {
    const key = r.entryId ?? r.id;
    if (key && !(quotes ? current.quotes : current.entries).some(v => v.id === key)) bad();
    if (quotes) {
      const old = current.quotes.find(v => v.id === key);
      const usd = r.priceUsd !== undefined;
      const cost = usd ? positive(r.priceUsd) : r.costCny !== undefined ? positive(r.costCny) : old?.costPrice ?? null;
      return { id:key ? uuid(key) : randomUUID(), data:{brand:r.productName,model:r.sku ?? old?.model ?? "",
        spec:r.spec ?? old?.spec ?? "",category:old?.category ?? "",unit:r.unit ?? old?.unit ?? "",costPrice:cost,
        costCurrency:usd ? "USD" : r.costCny !== undefined ? "CNY" : old?.costCurrency ?? "CNY",
        formulaMode:usd ? "fixed_usd" : r.costCny !== undefined ? "markup" : old?.formulaMode ?? "markup",
        stockStatus:old?.stockStatus ?? "check_required",restrictions:r.note ?? old?.restrictions ?? "",
        sourceRef:"Vela",searchAliases:"",productId:old?.productId ?? null,moq:r.moq,costCny:r.costCny,priceUsd:r.priceUsd} };
    }
    const old = current.entries.find(v => v.id === key);
    const status = r.status === undefined ? old?.status ?? "active" : r.status === "active" ? "active" : "deprecated";
    return { id:key ? uuid(key) : randomUUID(),data:{kind:r.kind === "rule" ? "rule" : "fact",topic:r.kind,
      title:r.title,content:r.body,sourceRef:"Vela",priority:old?.priority ?? 0,status,
      searchAliases:Array.isArray(r.tags) ? r.tags.join(" ") : old?.searchAliases ?? ""} };
  });
  if (new Set(changes.map(v => v.id)).size !== changes.length) bad();
  if (preview) {
    const updated = rows.filter(r => r.id || r.entryId).length;
    const created = rows.length - updated;
    return { data:{created,updated,revision},created,updated,status:"preview",mutatedScopes:[] };
  }
  await upsertTx(c,id,quotes ? "quotes" : "entries",changes);
  await bumpTx(c,id);
  return done(changes.map(v => v.id));
}

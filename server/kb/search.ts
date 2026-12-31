import type { PoolClient } from "pg";
import {
  DEFAULT_KB_GUARD_CONFIG, DEFAULT_KB_PRICING_CONFIG, KB_FORBIDDEN_PATH_PATTERN,
  type KbAsset, type KbCompanyConfig, type KbComputedQuote, type KbEntry, type KbQuoteRow,
  type KbRecallTestDiagnostics, type KbRecallTestRequest,
} from "../../src/kb-types.ts";
import { store, workspaceId } from "../store.ts";
import { aliases } from "./matcher.ts";
import { computeQuotePrice } from "./pricing.ts";

type Db = Pick<PoolClient, "query">;
type Records = { fact: KbEntry; price: KbQuoteRow; asset: KbAsset & { storedHash: string | null } };
type Kind = keyof Records;

// Field order must match the GIN expressions in migrations.sql.
function document(...fields: string[]) {
  return "(" + fields.map(key => `coalesce(data->>'${key}','')`).join(" || ' ' || ") + ")";
}

const active = "coalesce(data->>'status','active')='active'";
const allowed = `${active} AND coalesce(data->>'sendPolicy','allow')='allow'`;
const sources = {
  fact: { table: "kb_entries", doc: document("topic", "title", "searchAliases", "content"),
    visible: `${allowed} AND data->>'kind'='fact'` },
  price: { table: "kb_quote_rows", doc: document("brand", "model", "spec", "category", "restrictions", "searchAliases"),
    visible: allowed },
  asset: { table: "kb_assets", doc: document("filename", "relativePath", "title", "useCase"),
    visible: `${active} AND data->>'sendPolicy'='allow'` },
};
const scope = "workspace_id=$1 AND company_id=$2";

const sensitive = [
  ["内部成本/底价", /(?:内部|核心|出厂|采购|生产)?(?:成本|底价|出厂价|进货价|核价|公式)|\b(?:cost(?:s|price)?|bottom price|floor price|factory price|formula)\b/i],
  ["利润/加价公式", /毛利|利润|加价率?|\b(?:profit|margin|markup)\b/i],
  ["银行/收款账户", /收款|账[户号]|帐[户号]|银行|汇款|卡号|水单|\b(?:bank|beneficiary|swift|iban|routing|account(?:\s*(?:no|number))?|a\/c|payment account)\b/i],
  ["内部换算公式", /(?<![\d.,])(?:[¥￥]\s*\d[\d,.]{0,24}|(?:[¥￥]\s*)?\d[\d,.]{0,24}\s*[×x*]\s*\(?\s*1\s*(?:\+\s*)?[\d.]+%?\s*\)?)\s*[÷/]\s*\d+/i],
] as const;

function redactor(banTerms: string[], labels: Set<string>) {
  const terms = banTerms.map(t => t.normalize("NFKC").trim()).filter(Boolean)
    .map(t => new RegExp(t.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&"), "gi"));
  return (text = "") => {
    let out = text.normalize("NFKC").replace(/[^。；;\n!?！？]+/g, part => {
      let first = part.length;
      for (const [label, pattern] of sensitive) {
        const at = part.search(pattern);
        if (at >= 0) {
          first = Math.min(first, at);
          labels.add(label);
        }
      }
      return first === part.length ? part : part.slice(0, first) + "[已脱敏]";
    });
    for (const term of terms) {
      out = out.replace(term, () => {
        labels.add("禁用词");
        return "[已脱敏]";
      });
    }
    return out;
  };
}

function matches(doc: string) {
  return `(${doc} OPERATOR(public.%) $3 OR ${doc} ILIKE ANY($4::text[])
    OR to_tsvector('simple', ${doc}) @@ plainto_tsquery('simple', $3))`;
}

async function blockedCounts(db: Db, params: unknown[]) {
  const { rows } = await db.query(`SELECT
    (SELECT count(*)::int FROM kb_assets WHERE ${scope} AND data->>'sendPolicy' IS DISTINCT FROM 'allow'
      AND ${matches(sources.asset.doc)}) AS "blockedForbiddenAssets",
    (SELECT count(*)::int FROM kb_entries WHERE ${scope} AND data->>'status'='deprecated'
      AND ${matches(sources.fact.doc)}) AS "blockedDeprecatedEntries",
    (SELECT count(*)::int FROM kb_entries WHERE ${scope} AND data->>'kind'='rule' AND ${active}
      AND ${matches(sources.fact.doc)}) AS "blockedInternalRules"`, params);
  return rows[0];
}

type ExternalQuote = Omit<KbComputedQuote, "formulaText" | "internalFormula" | "markupRate">;
type Options = { only?: Kind; assetRefs?: string[]; diagnostic?: boolean };

async function retrieve<T>(input: KbRecallTestRequest, db: Db, options: Options,
  quoteView: (quote: ExternalQuote, formula: string, pricing: KbCompanyConfig["pricingConfig"]) => T) {
  const { companyId } = input;
  const query = input.queryText.normalize("NFKC").trim().slice(0, 1024).replace(/[\ud800-\udbff]$/, "");
  const limit = Math.max(1, Math.min(20, Math.round(input.limit ?? 5)));
  const tags = (input.tags ?? []).map(t => t.trim()).filter(Boolean);
  const terms = [...aliases(query)].filter(term => term.length >= 2).slice(0, 16);
  const patterns = [query, ...terms].map(t => "%" + t.replace(/[\\_%]/g, "\\$&") + "%");
  const params = [workspaceId, companyId, query, patterns];
  type Config = Pick<KbCompanyConfig, "pricingConfig" | "guardConfig" | "revision"> & { hasQuotes: boolean };
  const { rows: [config] } = await db.query<Config>(
    `SELECT revision, pricing_config AS "pricingConfig", guard_config AS "guardConfig",
      EXISTS(SELECT FROM kb_quote_rows WHERE ${scope} AND ${allowed}) AS "hasQuotes"
      FROM kb_companies WHERE ${scope}`, [workspaceId, companyId]);
  const pricing = { ...DEFAULT_KB_PRICING_CONFIG, ...config?.pricingConfig };
  const guardConfig = { ...DEFAULT_KB_GUARD_CONFIG, ...config?.guardConfig };
  const company = { companyId, revision: config?.revision ?? 0, guardConfig };
  const diagnostics: KbRecallTestDiagnostics = {
    blockedForbiddenAssets: 0, blockedDeprecatedEntries: 0, blockedInternalRules: 0, redactedFactCount: 0, redactedTerms: [],
  };

  async function ranked<K extends Kind>(kind: K): Promise<Records[K][]> {
    if (!config || (options.only && options.only !== kind) || (!query && !options.assetRefs?.length)) return [];
    const { table, doc, visible } = sources[kind];
    const score = `public.similarity(${doc}, $3) * 3
      + ts_rank_cd(to_tsvector('simple', ${doc}), plainto_tsquery('simple', $3)) * 2.5
      + CASE WHEN ${doc} ILIKE ANY($4::text[]) THEN 1.5 ELSE 0 END`;
    const tie = kind === "fact" ? "coalesce((data->>'priority')::numeric, 50) DESC," : "";
    const refs = options.assetRefs;
    const { rows } = await db.query<{ record: Records[K] }>(`
      SELECT data || jsonb_build_object('id',id,'companyId',company_id,'updatedAt',updated_at)
        ${kind === "asset" ? `|| jsonb_build_object('assetHash',CASE WHEN data->>'_storedAsset'='true' THEN asset_hash
          ELSE coalesce(asset_hash,data->>'assetHash') END, 'storedHash',asset_hash)` : ""} AS record
      FROM ${table} WHERE ${scope} AND ${visible}
        AND ${refs ? "(id::text=ANY($3::text[]) OR lower(data->>'filename')=ANY($3::text[]))" :
          `${matches(doc)} AND (cardinality($5::text[])=0 OR (data->'tags') ?| $5::text[])`}
      ORDER BY ${refs ? "" : score + " DESC,"} ${tie} updated_at DESC,id LIMIT ${refs ? "$4" : "$6"}`,
    refs ? [workspaceId, companyId, refs, limit] : [...params, tags, limit]);
    return rows.map(r => r.record);
  }

  const labels = new Set<string>();
  const clean = redactor(guardConfig.banTerms, labels);
  const metadata = (item: KbEntry | KbAsset) => ({
    id: item.id, companyId, updatedAt: item.updatedAt, materialScope: item.materialScope, tags: item.tags?.map(clean),
  });
  const facts: KbEntry[] = [];
  for (const row of await ranked("fact")) {
    labels.clear();
    const fact: KbEntry = {
      ...metadata(row), kind: "fact", status: "active", priority: row.priority, topic: clean(row.topic),
      title: clean(row.title), content: clean(row.content), sourceRef: clean(row.sourceRef), searchAliases: clean(row.searchAliases),
    };
    if (labels.size) {
      diagnostics.redactedFactCount++;
      diagnostics.redactedTerms.push(...labels);
      if (!/[\p{L}\p{N}]/u.test(fact.content.replaceAll("[已脱敏]", ""))) continue;
    }
    facts.push(fact);
  }
  diagnostics.redactedTerms = [...new Set(diagnostics.redactedTerms)];
  const qty = query.match(/(\d[\d,]*)\s*(?:pcs?\b|pieces?\b|units?\b|片|个|件|台|套)/i);
  const estimatedQty = qty ? Number(qty[1].replaceAll(",", "")) : undefined;
  const quotes = (await ranked("price")).map(row => {
    const q = computeQuotePrice(row, pricing, estimatedQty);
    return quoteView({
      rowId: q.rowId, brand: clean(q.brand), model: clean(q.model), spec: clean(q.spec), category: clean(q.category),
      unit: clean(q.unit), stockStatus: q.stockStatus, computedUsd: q.computedUsd, restrictions: clean(q.restrictions),
      restrictedWarning: clean(q.restrictedWarning), sourceRef: clean(q.sourceRef),
    }, q.formulaText, { ...pricing, defaultIncoterms: clean(pricing.defaultIncoterms) });
  });
  const assets: KbAsset[] = [];
  for (const row of await ranked("asset")) {
    if (KB_FORBIDDEN_PATH_PATTERN.test(row.relativePath + "/" + row.filename)) continue;
    const hash = row.storedHash;
    assets.push({
      ...metadata(row), filename: clean(row.filename), relativePath: clean(row.relativePath), title: clean(row.title),
      useCase: clean(row.useCase), cautionNote: clean(row.cautionNote), sendPolicy: "allow", assetHash: row.assetHash,
      ...(hash && { previewUrl: `/api/assets/${hash}/preview`, originalUrl: `/api/assets/${hash}/original` }),
    });
  }
  if (options.diagnostic && query && config) Object.assign(diagnostics, await blockedCounts(db, params));
  return { company, facts, quotes, assets, diagnostics, hasQuotes: config?.hasQuotes ?? false };
}

export function searchKb(input: KbRecallTestRequest, db: Db = store.pool, only?: Kind) {
  return retrieve(input, db, { only }, quote => quote);
}

export function recommendedAssets(companyId: string, refs: string[]) {
  const assetRefs = refs.slice(0, 40).map(ref => ref.trim().toLowerCase());
  return retrieve({ companyId, queryText: "", limit: 20 }, store.pool, { only: "asset", assetRefs }, quote => quote);
}

export function diagnoseKb(input: KbRecallTestRequest, admin: boolean) {
  return retrieve(input, store.pool, { diagnostic: true }, (quote, internalFormula, pricing): KbComputedQuote => {
    const suffix = quote.unit ? "/" + quote.unit : "";
    const formulaText = quote.computedUsd === null ? `价格待核实${suffix}`
      : `参考对外价 $${quote.computedUsd.toFixed(pricing.decimalPlaces)}${suffix}（${pricing.defaultIncoterms || "FOB China"}）`;
    return { ...quote, markupRate: null, formulaText, ...(admin && { internalFormula }) };
  });
}

import { performance } from "node:perf_hooks";
import {
  DEFAULT_KB_GUARD_CONFIG,
  DEFAULT_KB_PRICING_CONFIG,
  normalizeKbAssetPolicy,
  type KbAsset,
  type KbCompanyConfig,
  type KbComputedQuote,
  type KbEntry,
  type KbQuoteRow,
  type KbRecallTestDiagnostics,
  type KbRecallTestRequest,
  type KbRecallTestResponse,
} from "../../src/kb-types.ts";
import { store, workspaceId } from "../store.ts";
import { computeQuotePrice } from "./pricing.ts";

const BILINGUAL_GROUPS: readonly (readonly string[])[] = [
  ["晶澳", "JA Solar", "jasolar"],
  ["隆基", "LONGi"],
  ["晶科", "Jinko", "jinkosolar"],
  ["天合", "Trina", "trinasolar"],
  ["古瑞瓦特", "Growatt"],
  ["德业", "Deye"],
  ["锦浪", "Solis"],
  ["双面", "bifacial"],
  ["单面", "monofacial"],
  ["逆变器", "inverter", "inverters"],
  ["储能", "混合", "电池", "hybrid", "battery", "batteries", "ess"],
  ["三相", "3-phase", "three phase"],
  ["单相", "1-phase", "single phase"],
  ["玻璃", "glass"],
  ["瓶", "bottle", "bottles"],
  ["组件", "光伏板", "panel", "panels"],
  ["运费", "freight", "shipping"],
  ["交期", "lead time"],
  ["质保", "warranty"],
  ["证书", "认证", "certificate", "ce", "tuv", "iso"],
];

const SECRET_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "内部成本/底价",
    regex: /(?:内部成本|出厂底价|成本底价|成本价|出厂价|底价|cost\s*price|bottom\s*price|factory\s*cost)\s*[:：=]?\s*(?:[¥￥$€]|RMB|CNY|USD)?\s*\d[\d,.]*(?:\s*(?:元|\/[a-zA-Z]+))?/gi,
  },
  {
    label: "利润/加价公式",
    regex: /(?:毛利率?|加价率?|利润率?|markup|margin)\s*[:：=]?\s*\d[\d.]*\s*[%％]?/gi,
  },
  {
    label: "内部换算公式",
    regex: /[¥￥]\s*\d[\d,.]*\s*[×x*]\s*\(?\s*1\s*\+\s*[\d.]+%?\s*\)?\s*[÷/]\s*[\d.]+/gi,
  },
  {
    label: "银行/收款账户",
    regex: /(?:银行账号|收款账号|对公账号|卡号|SWIFT(?:\s*CODE)?|IBAN|Account\s*No\.?)\s*[:：#]?\s*[A-Z0-9][A-Z0-9\-\s]{6,32}/gi,
  },
];

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function expandSearchQuery(raw: string): { normalized: string; tokens: string[]; tsQuery: string } {
  const normalized = raw.normalize("NFKC").trim();
  const lower = normalized.toLowerCase();
  const rawTokens = lower.match(/[a-z0-9]+(?:[./_-][a-z0-9]+)*|[\p{Script=Han}]+/gu) ?? [];
  const tokenSet = new Set<string>(rawTokens);

  for (const group of BILINGUAL_GROUPS) {
    if (group.some(term => {
      const t = term.toLowerCase();
      return /[\p{Script=Han} ]/u.test(t) ? lower.includes(t) : tokenSet.has(t);
    })) {
      for (const alias of group) {
        for (const piece of alias.toLowerCase().match(/[a-z0-9]+|[\p{Script=Han}]+/gu) ?? []) {
          tokenSet.add(piece);
        }
      }
    }
  }

  for (const match of lower.matchAll(/(\d+(?:\.\d+)?)(kw|w)\b/g)) {
    tokenSet.add(match[1]);
    tokenSet.add(`${match[1]}${match[2]}`);
  }

  const tokens = [...tokenSet].filter(t => t.length >= 2 || /^\d+$/.test(t)).slice(0, 16);
  const tsQuery = tokens.length ? tokens.join(" ") : normalized;
  return { normalized, tokens, tsQuery };
}

function redactText(text: string, banTerms: readonly string[]): { text: string; matchedLabels: string[] } {
  let out = text;
  const matchedLabels = new Set<string>();

  for (const { label, regex } of SECRET_PATTERNS) {
    regex.lastIndex = 0;
    if (regex.test(out)) {
      matchedLabels.add(label);
      regex.lastIndex = 0;
      out = out.replace(regex, "[已脱敏]");
    }
  }

  for (const term of banTerms) {
    const clean = term.trim();
    if (!clean) continue;
    const re = new RegExp(escapeRegex(clean), "gi");
    if (re.test(out)) {
      matchedLabels.add(`禁用词(${clean})`);
      out = out.replace(re, "[已脱敏]");
    }
  }

  return { text: out, matchedLabels: [...matchedLabels] };
}

function sanitizeExternalQuote(
  computed: KbComputedQuote,
  defaultIncoterms: string,
  decimalPlaces: number,
  includeInternal: boolean,
): KbComputedQuote {
  const suffix = computed.unit ? `/${computed.unit}` : "";
  const incoterms = defaultIncoterms.trim() || "FOB China";
  const safeFormulaText =
    computed.computedUsd !== null
      ? `参考对外价 $${computed.computedUsd.toFixed(decimalPlaces)}${suffix}（${incoterms}）`
      : `价格待核实${suffix}`;

  return {
    ...computed,
    markupRate: null,
    formulaText: safeFormulaText,
    ...(includeInternal ? { internalFormula: computed.formulaText } : {}),
  };
}

export async function runKbRecallTest(
  input: KbRecallTestRequest,
  options: { userRole?: string } = {},
): Promise<KbRecallTestResponse> {
  const started = performance.now();
  const limit = Math.max(1, Math.min(20, Math.round(input.limit ?? 5)));
  const cleanTags = (input.tags ?? []).map(t => t.trim()).filter(Boolean);
  const { normalized, tokens, tsQuery } = expandSearchQuery(input.queryText);

  if (!normalized) {
    return {
      elapsedMs: Math.max(0, Math.round(performance.now() - started)),
      facts: [],
      quotes: [],
      assets: [],
      diagnostics: {
        blockedForbiddenAssets: 0,
        blockedDeprecatedEntries: 0,
        blockedInternalRules: 0,
        redactedFactCount: 0,
        redactedTerms: [],
      },
    };
  }

  const likePatterns = [...new Set([`%${normalized}%`, ...tokens.map(t => `%${t}%`)])];

  const { rows: configRows } = await store.pool.query<{
    pricing_config: KbCompanyConfig["pricingConfig"] | null;
    guard_config: KbCompanyConfig["guardConfig"] | null;
  }>(
    `SELECT pricing_config, guard_config FROM kb_companies WHERE workspace_id=$1 AND company_id=$2`,
    [workspaceId, input.companyId],
  );
  const pricingConfig = { ...DEFAULT_KB_PRICING_CONFIG, ...configRows[0]?.pricing_config };
  const guardConfig = { ...DEFAULT_KB_GUARD_CONFIG, ...configRows[0]?.guard_config };

  const entryDocExpr = `(coalesce(data->>'topic','') || ' ' || coalesce(data->>'title','') || ' ' || coalesce(data->>'searchAliases','') || ' ' || coalesce(data->>'content',''))`;
  const quoteDocExpr = `(coalesce(data->>'brand','') || ' ' || coalesce(data->>'model','') || ' ' || coalesce(data->>'spec','') || ' ' || coalesce(data->>'category','') || ' ' || coalesce(data->>'restrictions','') || ' ' || coalesce(data->>'searchAliases',''))`;
  const assetDocExpr = `(coalesce(data->>'filename','') || ' ' || coalesce(data->>'relativePath','') || ' ' || coalesce(data->>'title','') || ' ' || coalesce(data->>'useCase',''))`;

  const [factRes, quoteRes, assetRes, blockedRes] = await Promise.all([
    store.pool.query<{ record: KbEntry }>(`
      WITH scored AS (
        SELECT
          (data - 'syncHash') || jsonb_build_object('id',id,'companyId',company_id,'updatedAt',updated_at) AS record,
          (
            ts_rank_cd(to_tsvector('simple', ${entryDocExpr}), plainto_tsquery('simple', $3)) * 2.5
            + public.similarity(${entryDocExpr}, $4) * 3.0
            + CASE WHEN ${entryDocExpr} ILIKE ANY($5::text[]) THEN 1.5 ELSE 0 END
          ) AS score,
          coalesce((data->>'priority')::numeric, 50) AS priority
        FROM kb_entries
        WHERE workspace_id=$1 AND company_id=$2
          AND data->>'kind'='fact'
          AND coalesce(data->>'status','active')='active'
          AND (cardinality($6::text[])=0 OR (data->'tags') ?| $6::text[])
      )
      SELECT record FROM scored
      WHERE score > 0.08
      ORDER BY score DESC, priority DESC
      LIMIT $7
    `, [workspaceId, input.companyId, tsQuery, normalized, likePatterns, cleanTags, limit]),

    store.pool.query<{ record: KbQuoteRow }>(`
      WITH scored AS (
        SELECT
          (data - 'syncHash' - 'syncedPrice') || jsonb_build_object('id',id,'companyId',company_id,'updatedAt',updated_at) AS record,
          (
            ts_rank_cd(to_tsvector('simple', ${quoteDocExpr}), plainto_tsquery('simple', $3)) * 2.5
            + public.similarity(${quoteDocExpr}, $4) * 3.5
            + CASE WHEN ${quoteDocExpr} ILIKE ANY($5::text[]) THEN 2.0 ELSE 0 END
          ) AS score
        FROM kb_quote_rows
        WHERE workspace_id=$1 AND company_id=$2
          AND (cardinality($6::text[])=0 OR (data->'tags') ?| $6::text[])
      )
      SELECT record FROM scored
      WHERE score > 0.08
      ORDER BY score DESC
      LIMIT $7
    `, [workspaceId, input.companyId, tsQuery, normalized, likePatterns, cleanTags, limit]),

    store.pool.query<{ record: KbAsset }>(`
      WITH scored AS (
        SELECT
          (data - '_storedAsset' - 'syncHash') || jsonb_build_object(
            'id',id,'companyId',company_id,'updatedAt',updated_at,
            'assetHash',CASE WHEN (data->>'_storedAsset')::boolean IS TRUE THEN asset_hash ELSE COALESCE(asset_hash, data->>'assetHash') END
          ) || CASE
            WHEN asset_hash IS NOT NULL
            THEN jsonb_build_object('previewUrl','/api/assets/' || asset_hash || '/preview','originalUrl','/api/assets/' || asset_hash || '/original')
            ELSE '{}'::jsonb
          END AS record,
          (
            ts_rank_cd(to_tsvector('simple', ${assetDocExpr}), plainto_tsquery('simple', $3)) * 2.0
            + public.similarity(${assetDocExpr}, $4) * 3.0
            + CASE WHEN ${assetDocExpr} ILIKE ANY($5::text[]) THEN 1.5 ELSE 0 END
          ) AS score
        FROM kb_assets
        WHERE workspace_id=$1 AND company_id=$2
          AND coalesce(data->>'sendPolicy','forbidden')='allow'
          AND (cardinality($6::text[])=0 OR (data->'tags') ?| $6::text[])
      )
      SELECT record FROM scored
      WHERE score > 0.08
      ORDER BY score DESC
      LIMIT $7
    `, [workspaceId, input.companyId, tsQuery, normalized, likePatterns, cleanTags, limit]),

    store.pool.query<{
      blocked_forbidden_assets: number;
      blocked_deprecated_entries: number;
      blocked_internal_rules: number;
    }>(`
      SELECT
        (SELECT count(*)::int FROM kb_assets
         WHERE workspace_id=$1 AND company_id=$2
           AND coalesce(data->>'sendPolicy','forbidden') <> 'allow'
           AND (
             public.similarity(${assetDocExpr}, $4) > 0.08
             OR ${assetDocExpr} ILIKE ANY($5::text[])
             OR to_tsvector('simple', ${assetDocExpr}) @@ plainto_tsquery('simple', $3)
           )) AS blocked_forbidden_assets,
        (SELECT count(*)::int FROM kb_entries
         WHERE workspace_id=$1 AND company_id=$2
           AND coalesce(data->>'status','active') = 'deprecated'
           AND (
             public.similarity(${entryDocExpr}, $4) > 0.08
             OR ${entryDocExpr} ILIKE ANY($5::text[])
             OR to_tsvector('simple', ${entryDocExpr}) @@ plainto_tsquery('simple', $3)
           )) AS blocked_deprecated_entries,
        (SELECT count(*)::int FROM kb_entries
         WHERE workspace_id=$1 AND company_id=$2
           AND data->>'kind' = 'rule'
           AND coalesce(data->>'status','active') = 'active'
           AND (
             public.similarity(${entryDocExpr}, $4) > 0.08
             OR ${entryDocExpr} ILIKE ANY($5::text[])
             OR to_tsvector('simple', ${entryDocExpr}) @@ plainto_tsquery('simple', $3)
           )) AS blocked_internal_rules
    `, [workspaceId, input.companyId, tsQuery, normalized, likePatterns]),
  ]);

  let redactedFactCount = 0;
  const redactedTerms = new Set<string>();
  const facts: KbEntry[] = factRes.rows.map(({ record }) => {
    const titleRes = redactText(record.title, guardConfig.banTerms);
    const contentRes = redactText(record.content, guardConfig.banTerms);
    const labels = [...titleRes.matchedLabels, ...contentRes.matchedLabels];
    if (labels.length) {
      redactedFactCount++;
      for (const label of labels) redactedTerms.add(label);
    }
    return { ...record, title: titleRes.text, content: contentRes.text };
  });

  const qtyMatch = normalized.match(/(\d[\d,]*)\s*(?:pcs?\b|pieces?\b|units?\b|片|个|件|台|套)/i);
  const estimatedQty = qtyMatch ? Number(qtyMatch[1].replaceAll(",", "")) : undefined;
  const includeInternal = options.userRole === "admin";
  const quotes: KbComputedQuote[] = quoteRes.rows.map(({ record }) =>
    sanitizeExternalQuote(
      computeQuotePrice(record, pricingConfig, estimatedQty),
      pricingConfig.defaultIncoterms,
      pricingConfig.decimalPlaces,
      includeInternal,
    ),
  );

  const assets: KbAsset[] = assetRes.rows.map(({ record }) => ({
    ...record,
    sendPolicy: normalizeKbAssetPolicy(record.sendPolicy),
  }));

  const blocked = blockedRes.rows[0];
  const diagnostics: KbRecallTestDiagnostics = {
    blockedForbiddenAssets: blocked?.blocked_forbidden_assets ?? 0,
    blockedDeprecatedEntries: blocked?.blocked_deprecated_entries ?? 0,
    blockedInternalRules: blocked?.blocked_internal_rules ?? 0,
    redactedFactCount,
    redactedTerms: [...redactedTerms],
  };

  return {
    elapsedMs: Math.max(0, Math.round(performance.now() - started)),
    facts,
    quotes,
    assets,
    diagnostics,
  };
}

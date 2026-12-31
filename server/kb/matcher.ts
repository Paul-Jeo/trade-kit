import type { KbAsset, KbEntry, KbPricingConfig, KbQuoteRow } from "../../src/kb-types.ts";
import { computeQuotePrice } from "./pricing.ts";

const groups = [
  ["晶澳", "JA Solar", "jasolar"], ["隆基", "LONGi"], ["晶科", "Jinko", "jinkosolar"],
  ["天合", "Trina", "trinasolar"], ["古瑞瓦特", "Growatt"], ["德业", "Deye"], ["锦浪", "Solis"],
  ["双面", "bifacial"], ["单面", "monofacial"], ["逆变器", "inverter", "inverters"],
  ["储能", "混合", "电池", "hybrid", "battery", "batteries", "ess"],
  ["三相", "3-phase", "3 phase", "three phase"], ["单相", "1-phase", "1 phase", "single phase"],
  ["低压", "lv", "low voltage"], ["高压", "hv", "high voltage"],
  ["玻璃", "glass"], ["瓶", "bottle", "bottles"], ["组件", "光伏板", "panel", "panels"],
  ["运费", "freight", "shipping"], ["交期", "lead time"], ["质保", "warranty"],
];

const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/(\d)\s+(kw|w)\b/g, "$1$2");
const words = (s: string) => s.match(/[a-z0-9]+(?:[./_-][a-z0-9]+)*|[\p{Script=Han}]+/gu) ?? [];

function aliases(text: string) {
  const normal = normalize(text);
  const tokens = new Set(words(normal));
  for (const group of groups) {
    if (group.some(s => /[\p{Script=Han} ]/u.test(s) ? normal.includes(s.toLowerCase()) : tokens.has(s.toLowerCase()))) {
      for (const alias of group) tokens.add(alias);
    }
  }
  for (const match of normal.matchAll(/(\d+(?:\.\d+)?)(kw|w)\b/g)) {
    tokens.add(match[1]);
    tokens.add(match[1] + (match[2] === "kw" ? "kW" : "W"));
  }
  return tokens;
}

type SearchRow = Pick<KbQuoteRow, "brand" | "model" | "spec" | "category" | "restrictions"> & { searchAliases?: string };

export function buildQuoteSearchAliases(row: SearchRow) {
  const values = [row.brand, row.model, row.spec, row.category, row.restrictions, row.searchAliases ?? ""];
  return [...new Set([...values.filter(Boolean), ...aliases(values.join(" "))])].join(" ");
}

function scorer(query: string) {
  const text = normalize(query);
  const terms = new Set(words(text));
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)(kw|w)\b/g)) {
    terms.add(match[1]);
    if (match[2] === "kw") terms.add(match[1] + "k");
  }
  const partial = (s: string) => /\p{Script=Han}/u.test(s) || (s.length >= 3 && !/^\d+(?:\.\d+)?(?:kw|w|k)?$/.test(s));
  const contains = (s: string) => s && (terms.has(s) || (partial(s) && text.includes(s)));
  return (value: string, expand = false) => {
    const normal = normalize(value);
    const tokens = expand ? new Set([...aliases(normal)].map(s => s.toLowerCase())) : new Set(words(normal));
    let score = contains(normal) ? 4 : 0;
    for (const token of tokens) {
      if (terms.has(token)) score += 3;
      else if (contains(token)) score++;
    }
    for (const term of terms) {
      if (partial(term) && !tokens.has(term) && normal.includes(term)) score++;
    }
    return score;
  };
}

function ranked<T>(rows: T[], score: (row: T) => number, limit: number) {
  return rows.map(row => ({ row, score: score(row) })).filter(r => r.score > 0)
    .sort((a, b) => b.score - a.score).slice(0, limit).map(r => r.row);
}

export function matchQuoteRows(rows: KbQuoteRow[], queryText: string, config: KbPricingConfig, limit = 5) {
  const score = scorer(queryText);
  const qty = queryText.match(/(\d[\d,]*)\s*(?:pcs?\b|pieces?\b|units?\b|片|个|件|台|套)/i);
  const estimatedQty = qty ? Number(qty[1].replaceAll(",", "")) : undefined;
  return ranked(rows, row => {
    const relevance = score(row.model) * 5 + score(row.spec) * 3 + score(row.brand) * 2
      + score(buildQuoteSearchAliases(row));
    if (relevance <= 0) return 0;
    const bonus = (row.costPrice !== null ? 0.5 : 0) + (row.stockStatus === "in_stock" ? 0.5 : row.stockStatus === "out" ? -0.5 : 0);
    return relevance + bonus;
  }, limit).map(row => computeQuotePrice(row, config, estimatedQty));
}

export function matchFactsAndAssets(entries: KbEntry[], assets: KbAsset[], queryText: string, limit = 5) {
  const score = scorer(queryText);
  const facts = ranked(entries.filter(e => e.kind === "fact" && e.status === "active"),
    e => score([e.topic, e.title, e.searchAliases].join(" "), true) * 3 + score(e.content), limit);
  const allowed = ranked(assets.filter(a => a.sendPolicy !== "forbidden"),
    a => score([a.filename, a.title, a.useCase].join(" "), true), limit);
  return { facts, assets: allowed };
}

import type { KbQuoteRow } from "../../src/kb-types.ts";

const groups = [
  ["晶澳", "JA Solar", "jasolar"], ["隆基", "LONGi"], ["晶科", "Jinko", "jinkosolar"],
  ["天合", "Trina", "trinasolar"], ["古瑞瓦特", "Growatt"], ["德业", "Deye"], ["锦浪", "Solis"],
  ["双面", "bifacial"], ["单面", "monofacial"], ["逆变器", "inverter", "inverters"],
  ["储能", "混合", "电池", "hybrid", "battery", "batteries", "ess"],
  ["三相", "3-phase", "3 phase", "three phase"], ["单相", "1-phase", "1 phase", "single phase"],
  ["低压", "lv", "low voltage"], ["高压", "hv", "high voltage"],
  ["玻璃", "glass"], ["瓶", "bottle", "bottles"], ["组件", "光伏板", "panel", "panels"],
  ["运费", "freight", "shipping"], ["交期", "lead time"], ["质保", "warranty"],
  ["证书", "认证", "certificate", "ce", "tuv", "iso"],
];

const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/(\d)\s+(kw|w)\b/g, "$1$2");
const words = (s: string) => s.match(/\p{Script=Han}+|[\p{L}\p{N}]+(?:[./_-][\p{L}\p{N}]+)*/gu) ?? [];

export function aliases(text: string) {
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

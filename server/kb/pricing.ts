import { Decimal } from "decimal.js";
import type { KbComputedQuote, KbPricingConfig, KbQuoteRow } from "../../src/kb-types.ts";

export function computeQuotePrice(row: KbQuoteRow, config: KbPricingConfig, estimatedQty?: number): KbComputedQuote {
  const { id, brand, model, spec, category, unit, stockStatus, restrictions, sourceRef, costPrice } = row;
  const restrictedWarning = stockStatus === "restricted" || restrictions.trim()
    ? `禁售/限售红线：${restrictions.trim() || "请先核实销售范围"}` : "";
  const quote = { rowId: id, brand, model, spec, category, unit, stockStatus, restrictions, sourceRef, restrictedWarning };
  const fixed = row.formulaMode === "fixed_usd";
  const direct = row.formulaMode === "direct_fx" || config.directFxCategories.some(name =>
    name.trim() && category.toLowerCase().includes(name.trim().toLowerCase()));
  const suffix = [unit && "/" + unit, sourceRef && "（来源 " + sourceRef + "）"].join("");
  if (costPrice === null || (!fixed && config.fxRate <= 0)) {
    return { ...quote, computedUsd: null, markupRate: null, formulaText: "成本或汇率待核实" + suffix };
  }
  const tier = estimatedQty === undefined ? undefined : config.markupTiers
    .filter(t => t.minQty !== undefined && t.minQty <= estimatedQty)
    .sort((a, b) => (b.minQty ?? 0) - (a.minQty ?? 0))[0];
  const markupRate = fixed || direct ? 0 : tier?.markupRate ?? config.defaultMarkupRate;
  const cost = new Decimal(costPrice);
  const price = (fixed ? cost : cost.mul(new Decimal(1).plus(markupRate)).div(config.fxRate))
    .toDecimalPlaces(config.decimalPlaces, Decimal.ROUND_HALF_UP);
  const formula = fixed ? "固定美元价" : `¥${cost}${direct ? "" : ` × (1 + ${markupRate})`} ÷ ${config.fxRate}`;
  return { ...quote, computedUsd: price.toNumber(), markupRate,
    formulaText: `${formula} = $${price.toFixed(config.decimalPlaces)}${suffix}` };
}

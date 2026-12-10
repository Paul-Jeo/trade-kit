import Decimal from 'decimal.js';

export const PV_REDLINE_USD_PER_W = new Decimal('0.090');
export const DEFAULT_PV_FX_RATE = '6.7';

export type PvPricingResult = {
  valid: boolean;
  panelValid: boolean;
  usdPerW: string;
  usdPerPanel: string;
  overRedline: boolean;
  maxSafeMarginPct: string;
};

/**
 * Calculate PV FOB China price from tax-inclusive RMB/W cost:
 * Both redline alert and max-safe-margin use the exact unrounded USD/W rate
 * so there is never a contradiction around 0.090 boundaries.
 */
export function calculatePvPricing(input: {
  rmbPerW: string;
  marginPct: string;
  fxRate?: string;
  watts?: string;
}): PvPricingResult {
  const num = (v?: string) => {
    const s = String(v ?? '').trim();
    if (!/^\d+(\.\d+)?$/.test(s)) return null;
    const d = new Decimal(s);
    return d.isFinite() ? d : null;
  };
  const cost = num(input.rmbPerW);
  const margin = num(input.marginPct);
  const fx = num(input.fxRate || DEFAULT_PV_FX_RATE);
  const watts = num(input.watts);

  if (!cost || !cost.gt(0) || !margin || !fx || !fx.gt(0)) {
    return {valid: false, panelValid: false, usdPerW: '—', usdPerPanel: '—', overRedline: false, maxSafeMarginPct: '—'};
  }

  const rawUsdW = cost.mul(new Decimal(1).plus(margin.div(100))).div(fx);
  const usdW = rawUsdW.toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
  const overRedline = rawUsdW.gt(PV_REDLINE_USD_PER_W);

  const panelValid = Boolean(watts && watts.gt(0));
  const usdPanel = panelValid
    ? rawUsdW.mul(watts!).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)
    : '—';

  const maxMargin = PV_REDLINE_USD_PER_W.mul(fx).div(cost).minus(1).mul(100);
  const maxSafeMarginPct = maxMargin.lt(0)
    ? '成本已超红线'
    : `${maxMargin.toDecimalPlaces(1, Decimal.ROUND_FLOOR).toFixed(1)}%`;

  return {
    valid: true,
    panelValid,
    usdPerW: usdW.toFixed(3),
    usdPerPanel: usdPanel,
    overRedline,
    maxSafeMarginPct,
  };
}

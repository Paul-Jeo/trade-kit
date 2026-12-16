import DecimalJs from 'decimal.js';
import {digits} from '../domain.ts';

const Decimal = DecimalJs.clone({precision: 80});

export const initialEstimate = {
  cost: '', markup: '', costCurrency: 'CNY', currency: 'CNY', rate: '',
  unit: '件', quantity: '', ceiling: '',
};

export function estimatePrice(input: typeof initialEstimate) {
  const converting = input.costCurrency !== input.currency;
  const values = {
    cost: input.cost.trim(), markup: input.markup.trim() || '0',
    rate: converting ? input.rate.trim() : '1',
    quantity: input.quantity.trim() || '1', ceiling: input.ceiling.trim() || '0',
  };
  const labels = {cost: '单位成本', markup: '加价率', rate: '汇率', quantity: '数量', ceiling: '单价上限'};
  for (const field of Object.keys(values) as (keyof typeof values)[]) {
    const text = values[field];
    if (!text) return {error: `请输入${labels[field]}`, field};
    if (!/^(?:\d{1,15}(?:\.\d{1,10})?|\.\d{1,10})$/.test(text)) return {error: `${labels[field]}请输入非负数，整数最多 15 位，小数最多 10 位`, field};
    if (field !== 'markup' && !(field === 'ceiling' && !input.ceiling.trim()) && new Decimal(text).isZero()) {
      return {error: `${labels[field]}需大于 0`, field};
    }
  }
  const cost = new Decimal(values.cost);
  const markedUp = cost.mul(new Decimal(values.markup).div(100).plus(1));
  const price = markedUp.div(values.rate);
  const precision = digits(input.currency);
  const limit = input.ceiling.trim() ? new Decimal(values.ceiling).mul(values.rate) : null;
  const maxMarkup = limit?.div(cost).minus(1).mul(100);
  if (price.toFixed(10) === '0.0000000000') return {error: '单价过小，请换用更大的计价单位', field: 'cost'};
  return {
    unitPrice: price.toFixed(Math.max(precision, Math.min(10, price.decimalPlaces())), Decimal.ROUND_HALF_UP),
    total: price.mul(values.quantity).toFixed(precision, Decimal.ROUND_HALF_UP),
    overLimit: limit ? markedUp.gt(limit) : null,
    maxMarkup: maxMarkup && (maxMarkup.lt(0) ? '成本已超上限' : `${maxMarkup.toFixed(1, Decimal.ROUND_FLOOR)}%`),
  };
}

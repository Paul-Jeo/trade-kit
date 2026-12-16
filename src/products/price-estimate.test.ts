import assert from 'node:assert/strict';
import test from 'node:test';
import {estimatePrice, initialEstimate} from './price-estimate.ts';

test('same-currency estimate needs neither a rate nor a price ceiling', () => {
  const estimate = estimatePrice({...initialEstimate, cost: '12.5', markup: '20', rate: '7'});
  assert.equal(estimate.unitPrice, '15.00');
  assert.equal(estimate.total, '15.00');
  assert.equal(estimate.overLimit, null);
  assert.equal(estimatePrice({...initialEstimate, cost: '1.5', currency: 'VND', costCurrency: 'VND'}).total, '2');
});

test('price limit compares unrounded values and quantity scales before rounding', () => {
  const input = {...initialEstimate, cost: '0.52', currency: 'USD', rate: '6.7', markup: '5', quantity: '715', unit: 'W', ceiling: '.09'};
  const result = estimatePrice(input);
  assert.equal(result.total, '58.27');
  assert.equal(result.maxMarkup, '15.9%');
  assert.equal(estimatePrice({...input, cost: '.603', markup: '0'}).overLimit, false);
  assert.equal(estimatePrice({...input, cost: '.604', markup: '0'}).overLimit, true);
  assert.equal(estimatePrice({...input, ceiling: '.08'}).overLimit, true);
});

test('blank conversion and invalid numbers never silently generate a price', () => {
  for (const patch of [{currency: 'EUR'}, {cost: ''}, {rate: '0', currency: 'EUR'}, {markup: '-1'}, {quantity: '0'}, {ceiling: 'bad'}]) {
    assert.ok(estimatePrice({...initialEstimate, cost: '10', ...patch}).error);
  }
});

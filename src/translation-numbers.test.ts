import {test} from 'node:test';import assert from 'node:assert/strict';
import {normalizeNumbers,structuredVietnamese,numericIdentity} from './translation-numbers.ts';
test('counts generalize across quantities and capacities without turning model numbers into counts',()=>{
 for(const n of ['三','十二','20']){const src=`${n}款瓶型，每款分 150 ml、280 ml、700 ml`;const vi=structuredVietnamese(src)!;assert.match(vi,/^\d+ kiểu chai/);assert.equal(numericIdentity(vi),numericIdentity(src));}
 assert.equal(normalizeNumbers('一体瓶，三通阀，三河公司'),'一体瓶，三通阀，三河公司');assert.equal(structuredVietnamese('瓶型3，每款分300 ml'),undefined);
});

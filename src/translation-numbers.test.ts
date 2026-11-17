import {test} from 'node:test';import assert from 'node:assert/strict';
import {normalizeNumbers,structuredVietnamese,numericIdentity} from './translation-numbers.ts';
test('counts generalize across quantities and capacities without turning model numbers into counts',()=>{
 for(const n of ['三','十二','20']){const src=`${n}款瓶型，每款分 150 ml、280 ml、700 ml`;const vi=structuredVietnamese(src)!;assert.match(vi,/^\d+ kiểu chai/);assert.equal(numericIdentity(vi),numericIdentity(src));}
 assert.equal(normalizeNumbers('一体瓶，三通阀，三河公司'),'一体瓶，三通阀，三河公司');assert.equal(structuredVietnamese('瓶型3，每款分300 ml'),undefined);
});
// Phase 001 (T024): “百分之十” used to look number-free, so a translated 10% was refused.
test('percentages written in Chinese numerals compare with the translated percentage',()=>{
 assert.equal(normalizeNumbers('数量以实际装车为准，会有上下百分之十的浮动'),'数量以实际装车为准，会有上下10%的浮动');
 assert.equal(numericIdentity('上下百分之十的浮动'),numericIdentity('a tolerance of plus or minus 10%'));
 assert.equal(numericIdentity('预付百分之二十五，余款百分之七十五'),numericIdentity('25% in advance, 75% before shipment'));
 assert.equal(normalizeNumbers('百分之一百'),'100%');
 assert.notEqual(numericIdentity('上下百分之十的浮动'),numericIdentity('a tolerance of 15%'),'a changed percentage still fails');
 for(const plain of ['百分百满意','一百分','十分感谢','三通阀','百分之','百分比另议'])assert.equal(normalizeNumbers(plain),plain,plain);
});
// T027 finding 1: 万分之五 and 千分之三 compare with 0.05% and 0.3%.
test('per-mille and per-ten-thousand written in Chinese numerals compare with the translated percentage',()=>{
 assert.equal(normalizeNumbers('每日按金额的万分之五支付违约金'),'每日按金额的0.05%支付违约金');
 assert.equal(normalizeNumbers('破损率不超过千分之三'),'破损率不超过0.3%');
 assert.equal(numericIdentity('每日按金额的万分之五支付违约金'),numericIdentity('a penalty of 0.05% per day'));
 assert.equal(numericIdentity('不超过千分之三'),numericIdentity('no more than 0.3%'));
 assert.equal(normalizeNumbers('万分之十五'),'0.15%');assert.equal(normalizeNumbers('千分之二十五'),'2.5%');
 assert.notEqual(numericIdentity('万分之五'),numericIdentity('5%'),'a different number still fails');
 for(const plain of ['万分感谢','千分之','十万分'])assert.equal(normalizeNumbers(plain),plain,plain);
});

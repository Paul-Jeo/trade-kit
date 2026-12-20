import test from 'node:test';
import assert from 'node:assert/strict';
import {scheme} from './domain.ts';
import {termLines,termGroups,quoteRegions} from './quote-regions.ts';

test('a trade-only quote prints the complete requested clause and keeps distinct notes',()=>{
  assert.deepEqual(termLines({trade:'FOB',terms:''}),['贸易条款：FOB。以上产品价格均按 FOB 条款报价。']);
  assert.deepEqual(termLines({trade:'FOB',terms:'以上产品价格均按 FOB 条款报价。\n交期：30天。\nFOB 深圳港，运费另计。'}),['贸易条款：FOB。以上产品价格均按 FOB 条款报价。','交期：30天。','FOB 深圳港，运费另计。']);
  assert.deepEqual(termLines({trade:'',terms:'按样品确认'}),['按样品确认']);
});

test('different trade terms never collapse into a shared scope',()=>{
  const a={...scheme(),trade:'FOB',terms:'含盖子'};
  const b={...scheme(),trade:'DDP',terms:'含盖子'};
  const c={...scheme(),trade:'FOB',terms:'含盖子'};
  assert.deepEqual(termGroups([a,b,c]).map(g=>g.ids),[[a.id,c.id],[b.id]]);
});

test('legacy numbered FOB notes are deduplicated without removing distinct conditions or decimal prices',()=>{
  const fixed='贸易条款：FOB。以上产品价格均按 FOB 条款报价。';
  for(const marker of ['1. ', '1、', '1．', '1)', '1）']) {
    assert.deepEqual(termLines({trade:'FOB',terms:`${marker}${fixed}\n2. FOB 深圳港，运费另计。\n0.12 USD/件。`}),[fixed,'2. FOB 深圳港，运费另计。','0.12 USD/件。']);
  }
});

test('editor section order and chapter numbers follow the quote template snapshot',()=>{
  assert.deepEqual(quoteRegions(['公司抬头','条款与说明','客户与报价信息','产品报价方案','页脚']).map(r=>r.title),['公司抬头','一、条款与说明','二、客户与贸易信息','三、产品报价明细','页脚']);
});

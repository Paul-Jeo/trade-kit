import test from 'node:test';
import assert from 'node:assert/strict';
import {seed} from './domain.ts';
import {createOrder, documentView} from './documents.ts';
import {changeTrade, switchTrade, parseTrade, tradeCodes, tradeTerm, updateTradeTerm} from './orders/trade.ts';
import {orderRequirements} from './orders/required.ts';
const order = () => {const data = seed(); return createOrder(data.templates[0], data);};
test('old trade text retains Chinese and Vietnamese places, unknown text stays custom', () => {
 assert.deepEqual(parseTrade('FOB 天津'), {code:'FOB', place:'天津', custom:''});
 assert.equal(parseTrade('fob Thiên Tân').place, 'Thiên Tân');
 assert.equal(parseTrade('CIF').code, 'CIF');
 for (const value of ['自定义交货条件', 'FOBISH 港口', '']) assert.deepEqual(parseTrade(value), {code:'其他',place:'',custom:value});
});
test('system trade clause follows each term and place; PDF view keeps a single string', () => {
 const q = order(); const d = q.doc!;
 assert.equal(d.incoterm, 'FOB');
 for (const code of tradeCodes) {
  changeTrade(d, `${code} 海防`);
  assert.equal(d.docs!.quotation.terms[0].text, tradeTerm(`${code} 海防`));
  assert.equal(documentView(q, 'quotation').doc!.incoterm, `${code} 海防`);
 }
 changeTrade(d, 'DDP 河内');
 assert.equal(d.docs!.quotation.terms[0].text, tradeTerm('DDP 河内'));
});
test('explicit update appends a missing trade clause and preserves custom notes', () => {
 const d = order().doc!;
 const terms = d.docs!.quotation.terms;
 terms[0].text = '定金不退';
 terms.push({id: 'manual-trade', text: '贸易条款：FOB 天津。运费由双方另行约定。'});
 const before = structuredClone(terms);
 changeTrade(d, 'CIF 海防');
 assert.deepEqual(terms, before);
 updateTradeTerm(d);
 assert.deepEqual(terms.slice(0, -1), before);
 assert.equal(terms.at(-1)!.text, tradeTerm('CIF 海防'));
 updateTradeTerm(d);
 assert.equal(terms.length, before.length + 1);
 changeTrade(d, '另议');
 updateTradeTerm(d);
 assert.equal(terms.at(-1)!.text, tradeTerm('CIF 海防'));
 assert.equal(tradeTerm('另议'), '');
});

test('explicit update replaces a stale system clause after a manual first note', () => {
 const d = order().doc!;
 const terms = d.docs!.quotation.terms;
 const system = terms[0];
 terms.unshift({id: 'deposit', text: '定金不退'});
 d.incoterm = 'CIF 海防';
 updateTradeTerm(d);
 assert.deepEqual(terms[0], {id: 'deposit', text: '定金不退'});
 assert.equal(terms[1], system);
 assert.equal(system.text, tradeTerm('CIF 海防'));
 changeTrade(d, 'CFR 河内');
 assert.equal(system.text, tradeTerm('CFR 河内'));
});
test('required labels derive from document checks even when fields are already filled', () => {
 const q = order(); const before = structuredClone(q); const row = q.schemes[0].products[0];
 const rules = orderRequirements(q);
 assert.ok(rules['买方名称'].includes('quotation'));
 for (const key of ['name','quantity','price','unit']) assert.ok(rules[`${row.id}/${key}`].includes('quotation'));
 assert.deepEqual(rules['签订地点'], ['contract']);
 assert.equal(rules['税号 / 注册号'], undefined);
 assert.equal(rules[`${row.id}/spec`], undefined);
 assert.deepEqual(q, before);
 row.name='瓶'; row.quantity='100'; row.price='0'; q.customer='客户';
 assert.deepEqual(orderRequirements(q), rules);
 assert.deepEqual(orderRequirements(q, 'commercial')['单据日期'], ['commercial']);
});

test('switching between origin and destination terms clears the previous place and requests focus', () => {
 for (const origin of ['EXW','FOB']) for (const destination of ['CFR','CIF','DAP','DDP']) {
  assert.deepEqual(switchTrade(`${origin} 天津`,destination), {value:destination,clearPlace:true});
  assert.deepEqual(switchTrade(`${destination} 海防`,origin), {value:origin,clearPlace:true});
 }
 for (const group of [['EXW','FOB'],['CFR','CIF','DAP','DDP']]) for (const from of group) for (const to of group) {
  assert.deepEqual(switchTrade(`${from} Thiên Tân`,to), {value:`${to} Thiên Tân`,clearPlace:false});
 }
});
test('CIF without a destination has no extra space; entering the destination updates the system clause', () => {
 const d = order().doc!;
 changeTrade(d, switchTrade(d.incoterm!, 'CIF').value);
 assert.equal(d.incoterm, 'CIF');
 assert.equal(d.docs!.quotation.terms[0].text, '贸易条款：CIF。以上价格含海运费和保险费。');
 assert.equal(tradeTerm('CIF   '), '贸易条款：CIF。以上价格含海运费和保险费。');
 changeTrade(d, 'CIF 海防');
 assert.equal(d.docs!.quotation.terms[0].text, '贸易条款：CIF 海防。以上价格含海运费和保险费。');
 d.docs!.quotation.terms[0].text = '双方另行约定';
 changeTrade(d, switchTrade(d.incoterm!, 'FOB').value);
 assert.equal(d.incoterm, 'FOB');
 assert.equal(d.docs!.quotation.terms[0].text, '双方另行约定');
});

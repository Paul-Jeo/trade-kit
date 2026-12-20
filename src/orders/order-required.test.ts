import {test} from 'node:test';
import assert from 'node:assert/strict';
import {seed} from '../seed.fixture.ts';
import {createOrder, docTypes} from '../documents.ts';
import {filterOrderRequirements, orderRequirements} from './required.ts';

test('quote-only orders require only quotation fields; mixed orders retain other requirements',()=>{
 const d=seed(),q=createOrder(d.templates[0],d);
 q.schemes[0].products[0].quoteOnly=true;
 assert.ok(Object.values(orderRequirements(q)).length>0);
 assert.ok(Object.values(orderRequirements(q)).every(docs=>docs.length===1&&docs[0]==='quotation'));
 assert.deepEqual(orderRequirements(q,'proforma'),{});
 q.schemes[0].products.push({...structuredClone(q.schemes[0].products[0]),id:'ordered',quoteOnly:false});
 assert.ok(Object.values(orderRequirements(q)).some(docs=>docs.includes('proforma')));
 assert.ok(Object.values(orderRequirements(q)).some(docs=>docs.includes('contract')));
});

test('filterOrderRequirements derives single-document requirements without recomputing',()=>{
 const d=seed(),q=createOrder(d.templates[0],d);
 q.schemes[0].products[0].quoteOnly=true;
 const quoteOnlyAll=orderRequirements(q);
 for(const type of docTypes) assert.deepEqual(filterOrderRequirements(quoteOnlyAll,type),orderRequirements(q,type),type);
 q.schemes[0].products.push({...structuredClone(q.schemes[0].products[0]),id:'ordered',quoteOnly:false});
 const mixedAll=orderRequirements(q);
 for(const type of docTypes) assert.deepEqual(filterOrderRequirements(mixedAll,type),orderRequirements(q,type),type);
 assert.deepEqual(filterOrderRequirements(mixedAll,'quotation')['单据日期'],['quotation']);
});

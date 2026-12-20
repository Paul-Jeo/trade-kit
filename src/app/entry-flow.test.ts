import test from 'node:test';
import assert from 'node:assert/strict';
import {createQuote, normalizeNumericInput, quoteIssues, copyScheme, addProductColumn, setProductField, reorderColumn, columnsFor, totals} from '../domain.ts';
import {seed} from '../seed.fixture.ts';
import {parseData} from '../persistence.ts';
import {validateData} from '../../server/validation.ts';
import {translationFields,applyTranslations} from '../localization.ts';
import {splitNumberedPaste} from '../orders/terms-input.ts';

test('new quotes initialize independent shared terms and distinct editable quote numbers',()=>{
 const d=seed(),a=createQuote(d.templates[0],d.company,d.quotes),b=createQuote(d.templates[0],d.company,[...d.quotes,a]);
 assert.notEqual(a.number,b.number);assert.equal(a.sharedTerms?.length,2);assert.equal(a.schemes[0].kind,'product');
 a.sharedTerms![0].text='贸易条款：DDP。';assert.match(b.sharedTerms![0].text,/FOB/);
 d.quotes=[a];a.sharedTerms=[];assert.deepEqual(parseData(JSON.stringify(validateData(d))).quotes[0].sharedTerms,[]);
 delete a.sharedTerms;assert.equal(parseData(JSON.stringify(validateData(d))).quotes[0].sharedTerms,undefined);
});
test('shared terms alone feed translation; legacy scope and source remain unchanged',()=>{
 const d=seed(),q=createQuote(d.templates[0],d.company,[]);q.schemes[0].trade='DDP';q.schemes[0].terms='旧范围条款';
 const before=JSON.stringify(q.schemes);const fields=translationFields(q);
 assert.equal(fields.filter(f=>f.id.startsWith('term/')).length,2);assert.ok(!fields.some(f=>f.source==='DDP'||f.source==='旧范围条款'));
 const result=applyTranslations(q,fields.map(f=>({...f,text:f.fixed||f.source,origin:'manual'})));
 assert.deepEqual(result.sharedTerms,q.sharedTerms);assert.equal(JSON.stringify(q.schemes),before);
 q.sharedTerms!.reverse();assert.deepEqual(translationFields(q).filter(f=>f.id.startsWith('term/')).map(f=>f.id),fields.filter(f=>f.id.startsWith('term/')).map(f=>f.id).reverse());
});
test('numeric blur normalization accepts only unambiguous forms',()=>{
 for(const [input,expected] of [[' 20,000 ','20000'],['.49','0.49'],['0.','0'],[' 0.490000 ','0.490000'],['1,00','1,00'],['1e3','1e3'],['1.2.3','1.2.3'],['','']])assert.equal(normalizeNumericInput(input),expected);
});
test('pasted numbered clauses do not consume decimal or duration text',()=>{
 assert.deepEqual(splitNumberedPaste('1. 贸易条款：FOB。\n2. 有效期：7 天。'),['贸易条款：FOB。','有效期：7 天。']);
 assert.equal(splitNumberedPaste('1.5%\n2.5%'),null);assert.equal(splitNumberedPaste('7 天\n15 天'),null);assert.equal(splitNumberedPaste('1.5%'),null);
});
test('validation identifies stable product and row even when names repeat',()=>{
 const q=seed().quotes[0],s=copyScheme(q.schemes[0]);q.schemes.push(s);s.products[0].price='';
 const issue=quoteIssues(q).find(e=>e.field==='price')!;assert.equal(issue.groupId,s.id);assert.equal(issue.rowId,s.products[0].id);assert.match(issue.message,/第 1 行/);
});
test('custom numeric fields and moved amount column preserve amounts and isolated copies',()=>{
 const s=seed().quotes[0].schemes[0],value=totals(s,'USD').total.toFixed(2);const c=addProductColumn(s,'自定数','number');setProductField(s.products[0],c,'999999');reorderColumn(s,'amount','index');
 assert.equal(columnsFor(s)[0].key,'amount');assert.equal(totals(s,'USD').total.toFixed(2),value);
 const copy=copyScheme(s);setProductField(copy.products[0],c,'1');assert.equal(s.products[0].extras.find(f=>f.columnKey===c.key)?.value,'999999');
});

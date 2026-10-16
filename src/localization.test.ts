import {test} from 'node:test';
import assert from 'node:assert/strict';
import {seed,columnsFor} from './domain.ts';
import {translationFields,applyTranslations,sameField,entriesMatch} from './localization.ts';
test('fragrance containers use container wording and numbered legacy FOB clauses use the canonical translation',()=>{
 const q=seed().quotes[0];delete q.sharedTerms;
 q.schemes=q.schemes.slice(0,1);const s=q.schemes[0];s.trade='FOB';
 s.products[0].name='香氛瓶';s.terms='1. 贸易条款：FOB。以上产品价格均按 FOB 条款报价。\n2. FOB 深圳港，运费另计。';
 const fields=translationFields(q);
 assert.equal(fields.find(f=>f.context==='产品名称')?.fixed,'Chai đựng hương thơm');
 const terms=fields.filter(f=>f.context==='报价条款');
 assert.equal(terms[0].fixed,'Điều kiện thương mại: FOB. Giá của tất cả sản phẩm trên được báo theo điều kiện FOB.');
 assert.equal(terms[1].fixed,undefined);
});
test('localization includes visible custom labels and selected values without translating numeric or identity fields',()=>{
 const q=seed().quotes[0];q.extras=[{id:'hidden',label:'秘密',type:'text',value:'不发送',showInPdf:false},{id:'option',type:'select',label:'颜色',value:'clear',options:[{code:'clear',label:'透明'},{code:'red',label:'红色'}]}];
 const fs=translationFields(q);assert.ok(fs.some(f=>f.source==='透明'));assert.ok(!fs.some(f=>['红色','秘密','不发送',q.phone,q.schemes[0].products[0].price].includes(f.source)&&f.source));
 const entries=fs.map(f=>({...f,text:f.fixed??f.source,origin:'manual' as const}));
 const translated=applyTranslations(q,entries);assert.equal(translated.schemes[0].products[0].price,q.schemes[0].products[0].price);assert.equal(translated.schemes[0].products[0].model,q.schemes[0].products[0].model);assert.equal(translated.extras[1].value,'clear');assert.equal(q.schemes[0].productColumns,undefined);
 assert.throws(()=>applyTranslations(q,entries.slice(1)),/不完整/);
});
test('stable field identity survives product reorder; changed product context invalidates dependent specs, prices do not',()=>{
 const q=seed().quotes[0];const p=q.schemes[0].products[0];q.schemes[0].products.push({...structuredClone(p),id:'other',name:'茶壶'});q.schemes[0].productColumns=columnsFor(q.schemes[0]);
 const original=translationFields(q);q.schemes[0].products.reverse();q.schemes[0].products[1].price='2.5';
 const after=translationFields(q);for(const f of original)assert.ok(sameField(f,after.find(x=>x.id===f.id)!));
 const entries=original.map(f=>({...f,text:f.source==='透明玻璃水瓶'?'Chai thủy tinh':f.source,origin:'gemini' as const}));assert.equal(applyTranslations(q,entries).schemes[0].products[1].name,'Chai thủy tinh');
 q.schemes[0].products[1].name='新瓶型';assert.throws(()=>applyTranslations(q,entries),/不一致/);
});

test('approved company fields are fixed and terms keep their source line boundaries',()=>{
 const q=seed().quotes[0];q.schemes[0].terms='含瓶盖。\n\n不含杯子。\n预付款30%。';
 const fs=translationFields(q);const company=fs.filter(f=>f.id.startsWith('company/')&&f.fixed);assert.equal(company.length,4);
 assert.ok(company.every(f=>f.mode==='preserve'&&!/[\u3400-\u9fff]/.test(f.fixed!)));
 const terms=fs.filter(f=>f.context==='报价条款');assert.equal(terms.length,3);
 const vi=['Bao gồm nắp.','Không bao gồm cốc.','Thanh toán trước 30%.'];
 const entries=fs.map(f=>({...f,text:f.fixed??(f.context==='报价条款'?vi[terms.indexOf(f)]:f.source),origin:'fixed' as const}));
 const output=applyTranslations(q,entries);assert.equal(output.company.name,company.find(f=>f.id==='company/name')!.fixed);assert.equal(output.schemes[0].terms,vi[0]+'\n\n'+vi[1]+'\n'+vi[2]);
 assert.ok(entriesMatch(q,entries));
 const legacy=entries.filter(f=>f.line===undefined);legacy.push({id:`scheme/${q.schemes[0].id}/terms`,path:['schemes',0,'terms'],source:q.schemes[0].terms,context:'报价条款',mode:'translate',text:vi.join(' '),origin:'fixed'});assert.equal(entriesMatch(q,legacy),false);
 q.company.name='Another company';q.company.address='Different address';const changed=translationFields(q);assert.ok(!changed.find(f=>f.id==='company/name')!.fixed);assert.ok(!changed.find(f=>f.id==='company/address')!.fixed);
});

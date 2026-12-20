import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setProductGrouping, schemeTotalLabel, totals} from '../domain.ts';
import {seed} from '../seed.fixture.ts';
import {validateData} from '../../server/validation.ts';
test('product grouping preserves tier amounts and moves shared image to one slot',()=>{
 const data=seed(),s=data.quotes[0].schemes[0];s.products[0].image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=';
 s.products.push({...structuredClone(s.products[0]),id:'tier2',quantity:'20000'});const amount=totals(s,'USD').total.toString();const image=s.products[0].image;
 setProductGrouping(s,true);s.showQuantityTotal=true;assert.equal(s.image,image);assert.ok(s.products.every(p=>!p.image));assert.equal(totals(s,'USD').total.toString(),amount);assert.equal(schemeTotalLabel(s),'本款合计（25,000 件）');validateData(data);
 setProductGrouping(s,false);assert.ok(s.products.every(p=>p.image===image));
});
test('different products cannot silently share or discard their pictures',()=>{const s=seed().quotes[0].schemes[0];s.products.push({...structuredClone(s.products[0]),id:'other',name:'different'});assert.throws(()=>setProductGrouping(s,true),/拆分/);});

test('shared product name fills blank tiers without a save validation mismatch',()=>{const data=seed(),s=data.quotes[0].schemes[0];s.products.push({...structuredClone(s.products[0]),id:'blank',name:''});setProductGrouping(s,true);assert.equal(s.products[1].name,s.products[0].name);validateData(data);});

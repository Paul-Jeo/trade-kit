import {readFile} from 'node:fs/promises';
import {fixture} from '../persistence/fixtures.mjs';
// Independent decimal oracle: integer coefficients and rational rounding, no production helpers.
function decimal(s){const [whole,part='']=s.split('.');return {n:BigInt(whole+part),d:10n**BigInt(part.length)};}
function rounded(n,d,places){return (n*(10n**BigInt(places))+d/2n)/d;}
function money(s,places){const {n,d}=decimal(s||'0');return rounded(n,d,places);}
export function expectedTotals(q){const places=q.currency==='VND'?0:2;return q.schemes.map(s=>{const lines=s.products.map(p=>{if(q.mode==='unit')return null;const a=decimal(p.quantity),b=decimal(p.price);return rounded(a.n*b.n,a.d*b.d,places);});const subtotal=lines.reduce((sum,x)=>sum+(x||0n),0n);const total=subtotal-money(s.discount,places)+s.fees.reduce((sum,f)=>sum+money(f.amount,places),0n);const format=n=>{const sign=n<0n?'-':'';const s=(n<0n?-n:n).toString().padStart(places+1,'0');const whole=places?s.slice(0,-places):s;return sign+whole.replace(/\B(?=(\d{3})+(?!\d))/g,',')+(places?'.'+s.slice(-places):'');};return {schemeId:s.id,lineAmounts:lines.map(x=>x===null?null:format(x)),total:q.mode==='unit'?null:format(total)};});}
export async function cases(){
 const image='data:image/jpeg;base64,'+(await readFile(new URL('../pdf/assets/qa-reference-bottle.jpg',import.meta.url))).toString('base64');const all=[];
 for(let i=1;i<=30;i++){
  const q=fixture({complete:true}).quotes[0];q.id=`release-${i}`;q.number=`QA-RELEASE-${String(i).padStart(2,'0')}`;q.customer=`合成客户${i}（虚构）`;q.company.name='合成验收公司（虚构）';q.currency=['USD','CNY','EUR','VND'][(i-1)%4];q.mode=i%7===0?'unit':'order';
  q.template={...q.template,id:`release-template-${i}`,name:`合成模板${i}`,layout:i%2?'dongming':'standard',paper:i%3===0?'landscape':'portrait',layoutOptions:{fontSize:['compact','standard','large'][(i-1)%3],margin:['compact','standard','wide'][i%3],imageSize:i%2?'small':'medium',columnWidths:i%5===0?{name:1.5,spec:2,amount:1.2}:{}}};
  q.extras=[{id:`extra-${i}`,label:`整单资料${i}`,type:'text',value:`整单内容${i}`},{id:`hidden-${i}`,label:'内部资料',type:'text',value:`HIDDEN-RELEASE-${i}`,showInPdf:false}];
  q.schemes=Array.from({length:i%4===0?3:i%3===0?2:1},(_,si)=>{
   const s=structuredClone(fixture({complete:true}).quotes[0].schemes[0]);s.id=`scheme-${i}-${si}`;s.name=i%5===0?'':`合成方案${i}-${si+1}`;s.condition=`人工采购条件${i}-${si+1}`;s.discount='1.005';s.fees=[{id:`fee-${i}-${si}`,name:`固定费用${i}-${si+1}`,amount:'3.005'}];s.extras=[{id:`scheme-extra-${i}-${si}`,label:`方案资料${i}-${si+1}`,type:'date',value:'2026-10-12'}];
   s.terms=Array.from({length:i%6===0?45:2},(_,ti)=>`条款${i}-${si+1}-${ti+1}：这是虚构验收条款，报价不构成真实订单。`).join('\n');
   s.products=Array.from({length:i%10===0?20:i%4===0?6:i%3===0?3:1},(_,pi)=>{
    const p=structuredClone(fixture({complete:true}).quotes[0].schemes[0].products[0]);p.id=`product-${i}-${si}-${pi}`;p.name=`验收产品${i}-${si+1}-${pi+1}`;p.model=`MODEL-${i}-${si+1}-${pi+1}`;p.spec=i%8===0?Array.from({length:30},(_,j)=>`规格段${i}-${si+1}-${pi+1}-${j+1}：透明玻璃，按虚构样例核对完整内容。`).join('\n'):`规格标记${i}-${si+1}-${pi+1}`;p.quantity=q.mode==='unit'?'':['1000','3','0.1250','1','20000','8.8888'][pi%6];p.price=['1','0.3428','0','2.777777','0.004999','1000'][pi%6];p.unit=i%5===0&&pi%2?'箱':'瓶';p.image=i%5===0&&pi===0?image:'';p.extras=[{id:`p-extra-${i}-${si}-${pi}`,label:`产品资料${i}-${si+1}-${pi+1}`,type:'number',value:'123456.789'}];return p;
   });
   if(i%9===0){s.productColumns=[{key:'index',label:'序号'},{key:'name',label:'产品名称'},{key:'image',label:'图片'},{key:'model',label:'型号'},{key:'spec',label:'规格'},{key:'quantity',label:'数量'},{key:'price',label:'单价'},{key:'amount',label:'金额'},...Array.from({length:12},(_,ci)=>({key:`custom-${ci}`,label:`扩展资料${ci+1}`,type:'text'}))];for(const p of s.products)for(let ci=0;ci<12;ci++)p.extras.push({id:`${p.id}-custom-${ci}`,columnKey:`custom-${ci}`,label:`扩展资料${ci+1}`,type:'text',value:`扩展标记${i}-${si+1}-${ci+1}`});}
   return s;
  });
  const tokens=[q.number,q.customer,q.company.name,...q.extras.filter(f=>f.showInPdf!==false).flatMap(f=>[f.label,f.value]),...q.schemes.flatMap(s=>[s.condition,...s.terms.split('\n'),...s.extras.flatMap(f=>[f.label,f.value]),...s.products.flatMap(p=>[p.name,p.model,...p.spec.split('\n'),...p.extras.flatMap(f=>[f.label,f.value])])])];
  all.push({quote:q,expected:{totals:expectedTotals(q),tokens,hidden:[`HIDDEN-RELEASE-${i}`],layout:q.template.layout,paper:q.template.paper}});
 }
 return all;
}

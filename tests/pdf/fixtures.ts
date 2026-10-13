import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { seed, product, copyScheme, addProductColumn, setProductField } from '../../src/domain.ts';
const root=process.argv[2] || 'tmp/pdfs/fixtures';mkdirSync(root,{recursive:true});
const base=seed().quotes[0];base.number='QA-PDF-001';base.title='中文 PDF 排版验收（虚构数据）';base.schemes[0].name='';base.schemes[0].condition='';base.customer='';base.customerContact='';
base.schemes[0].fees=[];base.schemes[0].discount='';
const save=(name:string,q:typeof base)=>writeFileSync(`${root}/${name}.json`,JSON.stringify(q,null,2));
save('single',base);
const wide=structuredClone(base);wide.number='QA-WIDE-001';
for(let i=0;i<12;i++){const c=addProductColumn(wide.schemes[0],`扩展字段${i+1}`,'text');setProductField(wide.schemes[0].products[0],c,`字段内容${i+1}：按确认规格填写，不自动推断采购条件。`);}
wide.schemes[0].products.push({...product(),name:'第二款测试瓶',quantity:'800',price:'0.777777',spec:'第二款规格',unit:'只'});
save('wide',wide);
const long=structuredClone(base);long.number='QA-LONG-001';long.schemes[0].products[0].spec=Array.from({length:95},(_,i)=>`规格段${i+1}：玻璃瓶容量500毫升，表面透明，瓶口及配件按双方确认的样品生产。`).join('\n');long.schemes[0].terms=Array.from({length:35},(_,i)=>`条款${i+1}：包装及交货安排按本次报价确认内容执行。`).join('\n');save('long-row',long);
const multi=structuredClone(base);multi.number='QA-MULTI-001';multi.schemes[0].name='标准方案';
const bottle=readFileSync(new URL('./assets/qa-reference-bottle.jpg',import.meta.url)).toString('base64');
multi.schemes[0].products=Array.from({length:16},(_,i)=>({...product(),name:`测试玻璃瓶${i+1}`,model:`QA-${i+1}`,spec:'500毫升\n含瓶盖、纸箱与常规包装',quantity:'1000',price:'0.3428',image:i<3?'data:image/jpeg;base64,'+bottle:''}));
multi.schemes[0].fees=[{id:'fee',name:'模具费',amount:'120'}];multi.schemes[0].discount='50';multi.schemes.push(copyScheme(multi.schemes[0]));multi.schemes[1].name='第二套独立方案';multi.schemes[1].products=multi.schemes[1].products.slice(0,2);save('multi',multi);
const landscape=structuredClone(wide);landscape.number='QA-LANDSCAPE-001';landscape.template.paper='landscape';landscape.currency='EUR';save('landscape',landscape);
const unit=structuredClone(base);unit.number='QA-UNIT-001';unit.mode='unit';unit.schemes[0].products[0].quantity='';unit.schemes[0].fees=[{id:'fee',name:'另收样品费',amount:'20'}];save('unit',unit);
const mixed=structuredClone(base);mixed.number='QA-MIXED-001';mixed.schemes[0].products.push({...product(),name:'测试包装箱',model:'BOX-01',unit:'箱',quantity:'10',price:'2.5',spec:'每箱24瓶'});save('mixed-units',mixed);

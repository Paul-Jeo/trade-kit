import {fixture} from '../../persistence/fixtures.mjs';
export function selectImageQuote(images){
 const q=fixture({complete:true}).quotes[0];q.id='next-complete';q.number='QA-NEXT-SELECT-IMAGE';q.customer='专项虚构客户';q.template={...q.template,id:'next-template',name:'专项虚构模板'};
 const selected=(id,label,code,text,columnKey)=>({id,label,type:'select',value:code,options:[{code,label:text},{code:code+'-ALT',label:text+'备选'}],...(columnKey?{columnKey}:{})});
 q.extras=[selected('next-quote','整单下拉','INTERNAL-CODE-QUOTE','整单显示名称')];q.schemes[0].extras=[selected('next-scheme','方案下拉','INTERNAL-CODE-SCHEME','方案显示名称')];q.schemes[0].terms='第一版常用条款：明确的虚构文本快照。';
 q.schemes[0].productColumns=[{key:'index',label:'序号'},{key:'name',label:'产品名称'},{key:'image',label:'产品图片'},{key:'model',label:'型号'},{key:'spec',label:'规格'},{key:'quantity',label:'数量'},{key:'price',label:'单价'},{key:'amount',label:'金额'},{key:'custom-next-select',label:'产品列下拉',type:'select',options:[{code:'INTERNAL-CODE-COLUMN',label:'产品列显示名称'}]}];
 q.schemes[0].products=images.map((image,index)=>({...structuredClone(q.schemes[0].products[0]),id:`next-product-${image.orientation}`,name:`EXIF${image.orientation}方向样例`,model:`QA-EXIF-${image.orientation}`,quantity:'1',price:'1',image:image.dataUrl,extras:[selected(`next-product-extra-${index}`,'产品下拉','INTERNAL-CODE-PRODUCT','产品显示名称'),{id:`next-column-${index}`,label:'产品列下拉',type:'select',columnKey:'custom-next-select',value:'INTERNAL-CODE-COLUMN',options:[{code:'INTERNAL-CODE-COLUMN',label:'产品列显示名称'}]}]}));
 return {quote:q,expected:{labels:['整单显示名称','方案显示名称','产品显示名称','产品列显示名称'],forbiddenCodes:['INTERNAL-CODE-QUOTE','INTERNAL-CODE-SCHEME','INTERNAL-CODE-PRODUCT','INTERNAL-CODE-COLUMN'],total:'52.00 USD'}};
}

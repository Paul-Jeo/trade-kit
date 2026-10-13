import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {seed,addProductColumn,setProductField} from '../../src/domain.ts';
import type {Quote,Template} from '../../src/domain.ts';

type RenderTemplate=Template & {layout?: 'dongming'|'standard';layoutOptions?: {fontSize?:'compact'|'standard'|'large';margin?:'compact'|'standard'|'wide';imageSize?:'small'|'medium';columnWidths?:Record<string,number>}};
type RenderQuote=Quote & {template:RenderTemplate};
const argument=process.argv.indexOf('--root');
const root=argument>=0?process.argv[argument+1]:'tmp/pdfs/layout-work/templates';
if(!root)throw new Error('--root requires a directory');
mkdirSync(join(root,'inputs'),{recursive:true});
const base=structuredClone(seed().quotes[0]) as RenderQuote;
base.number='QT-DEMO-001';base.date='2026-10-12';base.revision=12;base.company.contact='Gene（本单演示）';
const second=structuredClone(base.schemes[0]);second.id='scheme-second';second.name='整柜采购方案';second.condition='20,000 瓶采购方案（演示数据）';second.products[0].quantity='20000';second.products[0].price='0.32';second.extras=[{id:'boxes',label:'每箱瓶数',type:'number',value:'24'}];base.schemes.push(second);
const expectations:Record<string,unknown>[]=[];
function save(name:string,q:RenderQuote,extra:Record<string,unknown>={}) {
  writeFileSync(join(root,'inputs',name+'.json'),JSON.stringify(q,null,2));
  expectations.push({name,totals:['1,800.00','6,450.00'],...extra});
}
function variant(){return structuredClone(base);}
const image='data:image/jpeg;base64,'+readFileSync(new URL('./assets/qa-reference-bottle.jpg',import.meta.url)).toString('base64');
save('default-compat',base,{baselineSha256:'98df34d583fe0e2219308cfe1a107029990c2d95e87bbf32405b9445ea058074'});
let q=variant();q.template.layout='dongming';q.template.layoutOptions={fontSize:'standard',margin:'standard',imageSize:'medium',columnWidths:{}};save('explicit-default',q,{sameAs:'default-compat'});
q=variant();q.template.layout='standard';save('standard',q,{differentFrom:'default-compat',stackedCompany:true});
q=variant();q.template.layoutOptions={fontSize:'compact',margin:'compact',imageSize:'small'};q.schemes[0].products[0].image=image;save('compact-small',q,{fontScale:.96,margin:20,images:1});
q=variant();q.template.layoutOptions={fontSize:'compact',margin:'compact',imageSize:'medium'};q.schemes[0].products[0].image=image;save('compact-medium',q,{fontScale:.96,margin:20,images:1,smallImage:'compact-small'});
q=variant();q.template.layoutOptions={fontSize:'large',margin:'wide',imageSize:'medium'};q.schemes[0].products[0].image=image;save('large-wide',q,{fontScale:1.12,margin:40,images:1});
q=variant();q.template.layoutOptions={columnWidths:{name:.25,spec:8,amount:8}};save('weighted',q,{columnMinimums:true});
q=variant();q.template.sections=['条款与说明','页脚','产品报价方案','公司抬头','客户与报价信息'];save('reordered',q,{order:['条款与说明','产品报价明细','客户与贸易信息'],companyAfterProducts:true});
q=variant();q.template.layout='standard';q.template.sections=['页脚','条款与说明','产品报价方案','客户与报价信息','公司抬头'];save('reverse-standard',q,{order:['条款与说明','产品报价明细','客户与贸易信息'],companyAfterProducts:true});
q=variant();q.template.sections=['客户与报价信息','公司抬头','页脚','条款与说明','产品报价方案'];save('interleaved',q,{order:['客户与贸易信息','条款与说明','产品报价明细']});
q=variant();q.schemes.forEach((s,si)=>s.terms=Array.from({length:65},(_,i)=>`${si?'整柜':'标准'}条款${String(i+1).padStart(3,'0')}：交付条件及包装按当前方案原文逐项保留。`).join('\n'));save('terms-scopes',q,{scopedContinuation:true});
q=variant();q.schemes=q.schemes.slice(0,1);q.schemes[0].terms=Array.from({length:65},(_,i)=>`单方案条款${String(i+1).padStart(3,'0')}：保留原文和方案归属。`).join('\n');save('single-scope',q,{totals:['1,800.00'],scopedContinuation:true});
q=variant();q.template.layout='standard';q.template.paper='landscape';q.template.layoutOptions={fontSize:'large',margin:'wide',columnWidths:{spec:8,name:.25,amount:8}};
for(let i=0;i<12;i++){const c=addProductColumn(q.schemes[0],`普通数字${i+1}`,'number');setProductField(q.schemes[0].products[0],c,String(900000+i));}
save('landscape-many',q,{fontScale:1.12,margin:40,ordinaryNumbers:true});
q=variant();q.template.layoutOptions={fontSize:'large',margin:'wide',columnWidths:{name:8,spec:.25}};q.schemes[0].products[0].spec=Array.from({length:65},(_,i)=>`长规格${i+1}：瓶口、材料、容量与客户确认样品一致。`).join('\n');
for(let i=0;i<12;i++){const c=addProductColumn(q.schemes[0],`普通文本${i+1}`,'text');setProductField(q.schemes[0].products[0],c,`完整扩展内容${i+1}：本列不参与计价。`);}
q.extras=[{id:'long-extra',label:'客户完整备注',type:'text',value:Array.from({length:45},(_,i)=>`备注${i+1}：全部文字须分页保留，不删字段。`).join('\n')},{id:'global-image',label:'全局模板图片',type:'image',value:image}];q.schemes[1].extras.push({id:'scheme-image',label:'方案模板图片',type:'image',value:image});save('long-fields-images',q,{fontScale:1.12,margin:40,images:2});
q=variant();q.mode='unit';q.schemes.forEach(s=>s.products[0].quantity='');q.template.layout='standard';q.template.layoutOptions={margin:'wide'};save('unit-standard',q,{totals:[],unitOnly:true,margin:40});
q=variant();q.template.layout='standard';
q.extras=[Object.assign({id:'hidden-global',label:'隐藏全局标记',type:'text' as const,value:'GLOBAL-HIDDEN-9281'},{showInPdf:false}),Object.assign({id:'visible-global',label:'显式显示标记',type:'text' as const,value:'GLOBAL-VISIBLE-9282'},{showInPdf:true}),Object.assign({id:'hidden-image',label:'隐藏全局图片',type:'image' as const,value:image},{showInPdf:false})];
q.schemes[0].extras.push(Object.assign({id:'hidden-scheme',label:'隐藏方案标记',type:'text' as const,value:'SCHEME-HIDDEN-9283'},{showInPdf:false}));
q.schemes[0].extras.push(Object.assign({id:'hidden-scheme-image',label:'隐藏方案图片',type:'image' as const,value:image},{showInPdf:false}));
q.schemes[0].products[0].extras.push(Object.assign({id:'hidden-product',label:'隐藏产品标记',type:'text' as const,value:'PRODUCT-HIDDEN-9284'},{showInPdf:false}),{id:'default-product',label:'默认显示产品标记',type:'text',value:'PRODUCT-VISIBLE-9285'});
const hiddenColumn=addProductColumn(q.schemes[0],'隐藏普通数字标记','number');setProductField(q.schemes[0].products[0],hiddenColumn,'987654321');Object.assign(q.schemes[0].products[0].extras.at(-1)!,{showInPdf:false});
save('hidden-extras',q,{imagesExactly:0,absent:['隐藏全局标记','GLOBAL-HIDDEN-9281','隐藏全局图片','隐藏方案标记','SCHEME-HIDDEN-9283','隐藏方案图片','隐藏产品标记','PRODUCT-HIDDEN-9284','隐藏普通数字标记','987654321'],present:['显式显示标记','GLOBAL-VISIBLE-9282','默认显示产品标记','PRODUCT-VISIBLE-9285']});
q=variant();q.extras=[Object.assign({id:'hidden-only-global',label:'隐藏全局原样比对',type:'text' as const,value:'HIDDEN-ONLY-GLOBAL'},{showInPdf:false})];
q.schemes[0].extras=[Object.assign({id:'hidden-only-scheme',label:'隐藏方案原样比对',type:'image' as const,value:image},{showInPdf:false})];
q.schemes[0].products[0].extras=[Object.assign({id:'hidden-only-product',label:'隐藏产品原样比对',type:'text' as const,value:'HIDDEN-ONLY-PRODUCT'},{showInPdf:false})];
const hiddenOnlyColumn=addProductColumn(q.schemes[0],'隐藏列原样比对','number');setProductField(q.schemes[0].products[0],hiddenOnlyColumn,'999999999');Object.assign(q.schemes[0].products[0].extras.at(-1)!,{showInPdf:false});
save('hidden-only-default',q,{sameAs:'default-compat',imagesExactly:0,absent:['隐藏全局原样比对','HIDDEN-ONLY-GLOBAL','隐藏方案原样比对','隐藏产品原样比对','HIDDEN-ONLY-PRODUCT','隐藏列原样比对','999999999']});
const select=(id:string,label:string,value:string,display:string)=>({id,label,type:'select' as const,value,options:[{code:value,label:display},{code:value+'-unused',label:'未选择标签不应输出'}]});
q=variant();q.extras=[select('select-global','付款渠道','PRIVATE-GLOBAL-915','整单旧快照标签：银行转账')];q.extras[0].options!.reverse();q.template.fields=[select('select-global','付款渠道','PRIVATE-GLOBAL-915','模板新标签不应输出')];
q.schemes[0].extras.push(select('select-scheme','包装方案','PRIVATE-SCHEME-916','方案快照标签：独立包装'));
q.schemes[0].products[0].extras.push(select('select-product','表面工艺','PRIVATE-PRODUCT-917','产品快照标签：磨砂 & 银盖'));
const selectedColumn=addProductColumn(q.schemes[1],'装箱选项','select',[{code:'PRIVATE-COLUMN-918',label:'产品列旧快照标签：每箱24瓶'}]);setProductField(q.schemes[1].products[0],selectedColumn,'PRIVATE-COLUMN-918');selectedColumn.options![0].label='列定义新标签不应输出';
save('select-scopes',q,{present:['付款渠道：整单旧快照标签：银行转账','包装方案：方案快照标签：独立包装','表面工艺：产品快照标签：磨砂 & 银盖','产品列旧快照标签：每箱24瓶'],absent:['PRIVATE-GLOBAL-915','PRIVATE-SCHEME-916','PRIVATE-PRODUCT-917','PRIVATE-COLUMN-918','模板新标签不应输出','列定义新标签不应输出','未选择标签不应输出']});
q=variant();q.extras=[{...select('empty-global','空整单下拉','PRIVATE-EMPTY-GLOBAL','空值标签不应输出'),value:''}];q.schemes[0].extras.push({...select('empty-scheme','空方案下拉','PRIVATE-EMPTY-SCHEME','空值标签不应输出'),value:''});q.schemes[0].products[0].extras.push({...select('empty-product','空产品下拉','PRIVATE-EMPTY-PRODUCT','空值标签不应输出'),value:''});
const emptyColumn=addProductColumn(q.schemes[0],'空产品列下拉','select',[{code:'PRIVATE-EMPTY-COLUMN',label:'空值标签不应输出'}]);setProductField(q.schemes[0].products[0],emptyColumn,'');save('select-empty',q,{sameAs:'default-compat',absent:['空整单下拉','空方案下拉','空产品下拉','空产品列下拉','空值标签不应输出']});
q=variant();q.extras=[{...select('hidden-select','隐藏下拉','PRIVATE-HIDDEN-919','隐藏下拉标签不应输出'),showInPdf:false}];save('select-hidden',q,{sameAs:'default-compat',absent:['隐藏下拉','PRIVATE-HIDDEN-919','隐藏下拉标签不应输出']});
q=variant();q.extras=[select('trade-select','报价方式','PRIVATE-TRADE-920','FOB')];save('select-trade-label',q,{present:['报价方式：FOB'],absent:['PRIVATE-TRADE-920'],counts:{'报价方式：FOB':1}});
q=variant();const longLabel=(prefix:string)=>Array.from({length:50},(_,i)=>`${prefix}${String(i+1).padStart(3,'0')}：按报价快照保留全部中文选项内容，不截断、不改计价。`).join('\n');
q.extras=[select('long-select-global','整单长下拉','PRIVATE-LONG-GLOBAL',longLabel('整单选项'))];q.schemes[0].extras.push(select('long-select-scheme','方案长下拉','PRIVATE-LONG-SCHEME',longLabel('方案选项')));q.schemes[0].products[0].extras.push(select('long-select-product','产品长下拉','PRIVATE-LONG-PRODUCT',longLabel('产品选项')));
const longColumn=addProductColumn(q.schemes[1],'产品列长下拉','select',[{code:'PRIVATE-LONG-COLUMN',label:longLabel('产品列选项')}]);setProductField(q.schemes[1].products[0],longColumn,'PRIVATE-LONG-COLUMN');save('select-long-labels',q,{present:['整单选项','方案选项','产品选项','产品列选项'].flatMap(prefix=>longLabel(prefix).split('\n')),absent:['PRIVATE-LONG-GLOBAL','PRIVATE-LONG-SCHEME','PRIVATE-LONG-PRODUCT','PRIVATE-LONG-COLUMN']});
for(const location of ['global','scheme','product','column','hidden']){q=variant();const bad={...select('bad-select','无匹配下拉','PRIVATE-EXPECTED','有效标签'),value:'PRIVATE-MISSING'};if(location==='global'||location==='hidden')q.extras=[{...bad,...(location==='hidden'?{showInPdf:false}:{})}];if(location==='scheme')q.schemes[0].extras.push(bad);if(location==='product')q.schemes[0].products[0].extras.push(bad);if(location==='column'){const c=addProductColumn(q.schemes[0],'无匹配下拉列','select',bad.options);setProductField(q.schemes[0].products[0],c,bad.value);}save('invalid-select-'+location,q,{reject:true});}
for(const kind of ['duplicate','missing-options','blank-label','nonstring-label']){q=variant();const f=select('invalid-options','无效选项快照','PRIVATE-OPTIONS','有效标签');if(kind==='duplicate')f.options.push({code:f.value,label:'重复标签'});if(kind==='missing-options')delete (f as any).options;if(kind==='blank-label')f.options[0].label=' ';if(kind==='nonstring-label')(f.options[0] as any).label=7;q.extras=[f];save('invalid-select-'+kind,q,{reject:true});}
q=variant();const mismatchColumn=addProductColumn(q.schemes[0],'类型不一致列','select',[{code:'PRIVATE-MISMATCH',label:'正确标签'}]);setProductField(q.schemes[0].products[0],mismatchColumn,'PRIVATE-MISMATCH');q.schemes[0].products[0].extras.at(-1)!.type='text';save('invalid-select-column-type',q,{reject:true});
const python=process.env.QUOTE_PYTHON??'/Users/yuri/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3';
const generated=spawnSync(python,['-c',`from PIL import Image,ImageDraw
from pathlib import Path
import sys,json,base64
root=Path(sys.argv[1])/'exif-assets';root.mkdir(parents=True,exist_ok=True)
result={}
for orientation in (6,8):
 im=Image.new('RGB',(120,70),'blue');d=ImageDraw.Draw(im);d.rectangle((0,0,59,69),fill='red');d.rectangle((0,0,19,19),fill='green');d.text((24,6),'TOP',fill='white');exif=im.getexif();exif[274]=orientation
 original=root/f'original-{orientation}.jpg';im.save(original,quality=95,exif=exif)
 with Image.open(original) as source:
  raw=source.convert('RGB');width,height=raw.size;expected=Image.new('RGB',(height,width))
  for x in range(width):
   for y in range(height):expected.putpixel((height-1-y,x) if orientation==6 else (y,width-1-x),raw.getpixel((x,y)))
  expected.save(root/f'expected-{orientation}.png')
 result[str(orientation)]='data:image/jpeg;base64,'+base64.b64encode(original.read_bytes()).decode()
print(json.dumps(result))`,root],{encoding:'utf8'});
if(generated.status!==0)throw new Error(generated.stderr);const exifImages=JSON.parse(generated.stdout) as Record<string,string>;
for(const orientation of [6,8]){q=variant();const original=exifImages[String(orientation)];q.extras=[{id:'exif-global',label:'整单方向图片',type:'image',value:original}];q.schemes[0].extras.push({id:'exif-scheme',label:'方案方向图片',type:'image',value:original});q.schemes[0].products[0].image=original;q.schemes[0].products[0].extras.push({id:'exif-product',label:'产品方向图片',type:'image',value:original});const c=addProductColumn(q.schemes[1],'产品列方向图片','image');setProductField(q.schemes[1].products[0],c,original);save('exif-'+orientation,q,{images:5,orientation,expectedImage:`exif-assets/expected-${orientation}.png`});}
const invalid:[string,unknown][]=[['unknown-layout',{layout:'other'}],['unknown-font',{layoutOptions:{fontSize:'tiny'}}],['unknown-margin',{layoutOptions:{margin:0}}],['unknown-image',{layoutOptions:{imageSize:'huge'}}],['unknown-option',{layoutOptions:{hideFields:true}}],['zero-weight',{layoutOptions:{columnWidths:{name:0}}}],['large-weight',{layoutOptions:{columnWidths:{name:9}}}],['unknown-column',{layoutOptions:{columnWidths:{missing:1}}}],['bool-weight',{layoutOptions:{columnWidths:{name:true}}}],['repeated-sections',{sections:['公司抬头','客户与报价信息','产品报价方案','条款与说明','公司抬头']}],['missing-sections',{sections:['公司抬头']}],['null-options',{layoutOptions:null}]];
for(const [name,template] of invalid){q=variant();Object.assign(q.template,template);save('invalid-'+name,q,{reject:true});}
writeFileSync(join(root,'expectations.json'),JSON.stringify(expectations,null,2));
console.log(`${expectations.length} template cases saved to ${root}`);

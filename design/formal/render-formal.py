#!/usr/bin/env python3
"""Render nine formal samples. QUOTE_PYTHON overrides the application's Python runtime.
Vietnamese sample data reuse packing-vi.json; additional translations are sample-only.
Run: python3 design/formal/render-formal.py
"""
import copy,json,os,subprocess,sys
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
PYTHON=os.environ.get('QUOTE_PYTHON',str(Path.home()/'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3'))
if Path(sys.executable).resolve()!=Path(PYTHON).resolve():
    os.execv(PYTHON,[PYTHON,str(Path(__file__).resolve())])
import pypdfium2 as pdfium
source=ROOT/'design/formal';out=source/'out';out.mkdir(exist_ok=True)
vi=json.loads((source/'packing-vi.json').read_text())
translations={'FOB 天津':'FOB Thiên Tân','收到预付款后 25 天':'25 ngày sau khi nhận tiền đặt cọc','中国':'Trung Quốc','报价有效期 7 天。':'Báo giá có hiệu lực trong 7 ngày.','请在付款时注明 PI 编号。':'Vui lòng ghi số PI khi thanh toán.','越南华旺国际贸易有限责任公司':'Công ty TNHH Thương mại Quốc tế Hoa Vượng Việt Nam','越南河内市龙边坊八块路565巷110A号':'Số 110A ngõ 565 Đường Bát Khối, Phường Long Biên, TP Hà Nội'}
def translate(q):
    q=copy.deepcopy(q);q['_companyZh']=copy.deepcopy(q['company']);q['_language']='vi'
    for key,value in vi['company'].items():
        if key in ('name','address','partner','partnerAddress') and q['company'].get(key):q['company'][key]=translations.get(q['company'][key],value)
    for key,value in vi['doc'].items():
        if isinstance(value,str) and q['doc'].get(key):q['doc'][key]='T/T, đặt cọc 30%, thanh toán 70% còn lại trước khi giao hàng' if key=='payment' else value
    for key,value in q['doc'].items():
        if isinstance(value,str):q['doc'][key]=translations.get(value,value)
    if q['doc'].get('payment'):q['doc']['payment']='T/T, đặt cọc 30%, thanh toán 70% còn lại trước khi giao hàng'
    by_model={p['model']:p for p in vi['schemes'][0]['products']}
    for col in q['schemes'][0].get('productColumns',[]):
        if col.get('type')=='select':col.update(label='Màu sắc',options=[{'code':'clear','label':'Trong suốt'}])
    for p in q['schemes'][0]['products']:
        for f in p['extras']:
            if f.get('columnKey')=='custom-color':f.update(label='Màu sắc',options=[{'code':'clear','label':'Trong suốt'}])
        v=by_model[p['model']]
        for key in ['name','spec','unit']:p[key]=v[key]
        if p.get('packing'):p['packing']['packing']=v['packing']['packing']
    for f,v in zip(q['schemes'][0]['fees'],vi['schemes'][0]['fees']):f['name']=v['name']
    for t in q.get('sharedTerms',[]):t['text']=translations.get(t['text'],t['text'])
    if q['docType']=='packing':q['_packing']=vi['_packing']
    return q
def enrich(q):
    q['company']['zalo']='+84 14783184703'
    s=q['schemes'][0]
    s.update(freight='300.00',insurance='20.00')
    if q['docType'] in ('proforma','commercial'):q['doc']['payment']='T/T，下单预付 30%，余款 70% 发货前付清'
    s['productColumns']=[{'key':key,'label':label} for key,label in [('index','序号'),('image','图片'),('name','品名'),('model','型号'),('spec','规格与配件'),('hs','HS 编码'),('quantity','数量'),('price','单价'),('amount','金额')]]
    col={'key':'custom-color','label':'颜色','type':'select','options':[{'code':'clear','label':'透明'}]}
    s['productColumns'].insert(5,col)
    for i,p in enumerate(s['products']):p['extras'].append(dict(col,id='color-'+str(i),columnKey=col['key'],value='clear'))
    return q
for name in ['quotation','proforma','commercial','packing','contract']:
    q=enrich(json.loads((source/(name+'.json')).read_text()));q['template']['layout']='formal'
    for lang in (['bilingual'] if name=='contract' else ['zh','vi']):
        data=translate(q) if lang=='vi' else q;dest=out/(name+'-'+lang);dest.mkdir(exist_ok=True)
        for old in dest.glob('page-*.png'):old.unlink()
        (dest/'input.json').write_text(json.dumps(data,ensure_ascii=False,indent=2))
        result=subprocess.run([PYTHON,str(ROOT/'server/pdf/render.py'),str(dest/'quote.pdf')],input=json.dumps(data),text=True,capture_output=True,check=True)
        pdf=pdfium.PdfDocument(str(dest/'quote.pdf'))
        for i in range(len(pdf)):
            page=pdf[i];bitmap=page.render(scale=1240/page.get_width());bitmap.to_pil().save(dest/f'page-{i+1}.png');bitmap.close();page.close()
        pdf.close();print(name,lang,json.loads(result.stdout)['pageCount'])
(out/'SAMPLE-NOTE.md').write_text('越南语样张复用 packing-vi.json 的译文，其余译文仅供版式展示，未经用户确认。公司英文名及 logo 未补造。\n')

# Extra quotation samples reuse the source row flags without changing tier membership.
for layout in ['formal','dongming']:
    for variant in ['burgundy','tiers']:
        q=enrich(json.loads((source/'quotation.json').read_text()));q['template']['layout']=layout
        if variant=='burgundy':q['template']['accent']='#6B2737'
        else:q['schemes'][0]['showQuantityTotal']=True
        dest=out/f'quotation-{layout}-{variant}'
        dest.with_suffix('.json').write_text(json.dumps(q,ensure_ascii=False,indent=2))
        subprocess.run([PYTHON,str(ROOT/'server/pdf/render.py'),str(dest.with_suffix('.pdf'))],input=json.dumps(q),text=True,capture_output=True,check=True)
        pdf=pdfium.PdfDocument(str(dest.with_suffix('.pdf')));page=pdf[0];bitmap=page.render(scale=1000/page.get_width())
        bitmap.to_pil().save(dest.with_suffix('.png'));bitmap.close();page.close();pdf.close()
        print(layout,variant)

# Both complete template galleries use the same enriched fixtures.
from PIL import Image
public=ROOT/'public/templates';public.mkdir(exist_ok=True)
for layout in ['formal','dongming']:
    for name in ['quotation','proforma','contract','commercial','packing']:
        q=enrich(json.loads((source/(name+'.json')).read_text()));q['template']['layout']=layout
        dest=out/f'{layout}-{name}';dest.mkdir(exist_ok=True)
        (dest/'input.json').write_text(json.dumps(q,ensure_ascii=False,indent=2))
        subprocess.run([PYTHON,str(ROOT/'server/pdf/render.py'),str(dest/'quote.pdf')],input=json.dumps(q),text=True,capture_output=True,check=True)
        pdf=pdfium.PdfDocument(str(dest/'quote.pdf'));pages=[]
        for i in range(len(pdf)):
            page=pdf[i];bitmap=page.render(scale=1240/page.get_width());im=bitmap.to_pil().copy();pages.append(im)
            im.save(dest/f'page-{i+1}.png');bitmap.close();page.close()
        pdf.close()
        thumb=pages[0].copy();thumb.thumbnail((320,453));thumb.save(public/f'{layout}-{name}.png')
        full=Image.new('RGB',(1240,sum(im.height for im in pages)+20*(len(pages)-1)),'#dddddd');y=0
        for im in pages:full.paste(im,(0,y));y+=im.height+20
        full.save(public/f'{layout}-{name}-large.png')
        print(layout,name,len(pages))

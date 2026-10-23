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
        if q['company'].get(key):q['company'][key]=translations.get(q['company'][key],value)
    for key,value in vi['doc'].items():
        if isinstance(value,str) and q['doc'].get(key):q['doc'][key]=value
    for key,value in q['doc'].items():
        if isinstance(value,str):q['doc'][key]=translations.get(value,value)
    by_model={p['model']:p for p in vi['schemes'][0]['products']}
    for p in q['schemes'][0]['products']:
        v=by_model[p['model']]
        for key in ['name','spec','unit']:p[key]=v[key]
        if p.get('packing'):p['packing']['packing']=v['packing']['packing']
    for f,v in zip(q['schemes'][0]['fees'],vi['schemes'][0]['fees']):f['name']=v['name']
    for t in q.get('sharedTerms',[]):t['text']=translations.get(t['text'],t['text'])
    if q['docType']=='packing':q['_packing']=vi['_packing']
    return q
for name in ['quotation','proforma','commercial','packing','contract']:
    q=json.loads((source/(name+'.json')).read_text());q['template']['layout']='formal'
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
        q=json.loads((source/'quotation.json').read_text());q['template']['layout']=layout
        if variant=='burgundy':q['template']['accent']='#6B2737'
        else:q['schemes'][0]['showQuantityTotal']=True
        dest=out/f'quotation-{layout}-{variant}'
        dest.with_suffix('.json').write_text(json.dumps(q,ensure_ascii=False,indent=2))
        subprocess.run([PYTHON,str(ROOT/'server/pdf/render.py'),str(dest.with_suffix('.pdf'))],input=json.dumps(q),text=True,capture_output=True,check=True)
        pdf=pdfium.PdfDocument(str(dest.with_suffix('.pdf')));page=pdf[0];bitmap=page.render(scale=1000/page.get_width())
        bitmap.to_pil().save(dest.with_suffix('.png'));bitmap.close();page.close();pdf.close()
        print(layout,variant)

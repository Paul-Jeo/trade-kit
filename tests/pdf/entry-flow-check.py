"""Actual PDF regressions for shared clauses, movable columns and legacy scope."""
import copy, importlib.util, json, re, sys
from pathlib import Path
from pypdf import PdfReader
spec=importlib.util.spec_from_file_location('renderer',Path(__file__).resolve().parents[2]/'server/pdf/render.py')
r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
base=json.loads(Path(sys.argv[1]).read_text());out=Path(sys.argv[2]);out.mkdir(parents=True,exist_ok=True)
base['number']='ENTRY-TEST';base['schemes']=base['schemes'][:1];s=base['schemes'][0]
s.update(kind='product',name='',condition='',trade='DDP',terms='旧说明，不应打印',image='',fees=[],discount='',aggregateTiers=True)
s['products']=s['products'][:1];p=s['products'][0];p.update(name='验收玻璃瓶',model='',quantity='1000',price='0.49',spec='300 ml',image='',extras=[])
s['products'].append({**copy.deepcopy(p),'id':'second','spec':'350 ml','quantity':'20000','price':'0.50'})
s['productColumns']=[c for c in copy.deepcopy(r.DEFAULT_COLUMNS) if c['key']!='model']
base['sharedTerms']=[{'id':'trade','text':'贸易条款：FOB。以上产品价格均按 FOB 条款报价。'},{'id':'valid','text':'有效期：自报价日期起 7 天内有效（含报价当日）。'}]
checks=[]
for case in ['shared','empty','changed','moved-amount','overflow','multipage','long-fee','vi']:
 q=copy.deepcopy(base);s=q['schemes'][0]
 if case=='empty':q['sharedTerms']=[]
 if case=='changed':q['sharedTerms']=[{'id':'trade','text':'贸易条款：EXW。\n包装另行确认。'}]
 if case=='moved-amount':s['productColumns'].insert(0,s['productColumns'].pop())
 if case=='overflow':
  for i in range(9):
   key=f'custom-{i}';s['productColumns'].append({'key':key,'label':f'自定字段{i}','type':'text'})
   for p in s['products']:p['extras'].append({'id':f'{p["id"]}-{i}','columnKey':key,'type':'text','label':f'自定字段{i}','value':f'内容标记{i}'})
 if case=='multipage':s['products']=[{**copy.deepcopy(s['products'][0]),'id':str(i),'spec':f'{i+1} ml'} for i in range(65)]
 if case=='long-fee':s['fees']=[{'id':'fee','name':'费用说明。'*600,'amount':'100'}]
 if case=='vi':
  q['_language']='vi';q['sharedTerms']=[{'id':'trade','text':'Điều kiện thương mại: FOB. Các sản phẩm trên được báo giá theo điều kiện FOB.'},{'id':'valid','text':'Báo giá có hiệu lực trong 7 ngày.'}]
 path=out/case/'quote.pdf';path.parent.mkdir(exist_ok=True);result=r.render(q,path)
 text=''.join(p.extract_text() or '' for p in PdfReader(path).pages);compact=re.sub(r'\s+','',text)
 assert '报价方式' not in compact and '旧说明' not in compact and 'DDP' not in compact
 if case=='shared':assert compact.count('贸易条款：FOB。')==1 and '10,490.00' in compact and compact.count('验收玻璃瓶')==1
 if case=='empty':assert 'FOB' not in text and '有效期' not in text
 if case=='changed':assert 'FOB' not in text and 'EXW' in text and '包装另行确认' in text
 if case=='overflow':
  assert result['warnings'];assert all(f'内容标记{i}' in compact for i in range(9))
 if case=='multipage':assert result['pageCount']>1 and '65ml' in compact and compact.count('贸易条款：FOB。')==1
 if case=='vi':assert 'Điềukiệnthươngmại:FOB.' in compact and '贸易条款' not in text
 if case=='moved-amount':
  positions=[]
  def visitor(text,cm,tm,font,size):
   if '10,490.00' in text or '490.00' in text:positions.append((text.strip(),cm[4]+tm[4]))
  for page in PdfReader(path).pages:page.extract_text(visitor_text=visitor)
  assert all(x<150 for text,x in positions),positions
 checks.append({'case':case,'pages':result['pageCount'],'warnings':result['warnings'],'ok':True})
print(json.dumps(checks,ensure_ascii=False,indent=2))

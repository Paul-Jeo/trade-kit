#!/usr/bin/env python3
"""Synthetic, isolated checks for continuous mixed-unit product tables."""
import argparse,copy,json,hashlib,re,subprocess,sys
from pathlib import Path
from decimal import Decimal
import pdfplumber
from PIL import Image,ImageDraw

parser=argparse.ArgumentParser();parser.add_argument('--root',type=Path,default=Path('tmp/pdfs/layout-work/continuous-table'));args=parser.parse_args();root=args.root;root.mkdir(parents=True,exist_ok=True);(root/'inputs').mkdir(exist_ok=True)
repo=Path(__file__).resolve().parents[2]
renderer=repo/'server/pdf/render.py';digest=lambda p:hashlib.sha256(p.read_bytes()).hexdigest();frozen=digest(renderer)
# Generate inputs from tracked source so a fresh checkout needs no prior tmp files.
fixtures=root/'fixtures'
subprocess.run(['node','--experimental-strip-types',str(repo/'tests/pdf/fixtures.ts'),str(fixtures.resolve())],check=True,cwd=repo)
base=json.loads((fixtures/'single.json').read_text());base.update(number='QA-CONTINUOUS-3670',date='2026-10-13',customer='版式试用合成客户',customerContact='');s=base['schemes'][0];s.update(name='',condition='',fees=[],discount='',terms='')
s['productColumns']=[{'key':key,'label':label} for key,label in [('index','序号'),('name','产品名称'),('image','产品图片'),('model','产品型号'),('spec','规格与配件'),('quantity','数量'),('price','单价'),('amount','金额')]]+[{'key':'custom-carton','label':'每箱数量','type':'number'},{'key':'custom-pack','label':'包装方式','type':'text'}]
a=s['products'][0];a.update(spec='500 ml',model='WB-500',quantity='5000',price='0.35',unit='瓶',image='',extras=[{'id':'carton-a','columnKey':'custom-carton','label':'每箱数量','type':'number','value':'24'},{'id':'pack-a','columnKey':'custom-pack','label':'包装方式','type':'text','value':'纸箱＋隔板'}]);b=copy.deepcopy(a);b.update(id='product-b',name='透明玻璃储物罐',model='GJ-1000',spec='1000 ml',quantity='2400',price='0.80',unit='个');b['extras'][0].update(id='carton-b',value='12');b['extras'][1].update(id='pack-b',value='单个气泡袋＋纸箱');s['products']=[a,b]
cases={'mixed-nine':copy.deepcopy(base)}
q=copy.deepcopy(base);q['schemes'][0]['products'][1]['unit']='瓶';cases['same-nine']=q
q=copy.deepcopy(base);q['template']['layoutOptions']={'margin':'wide'};cases['wide-nine']=q
q=copy.deepcopy(base);q['template']['layoutOptions']={'fontSize':'large','margin':'wide'};cases['large-readable-fallback']=q
q=copy.deepcopy(base);s=q['schemes'][0]
for i in range(20):
    column={'key':f'custom-extra-{i+1}','label':f'扩展信息{i+1}','type':'text'};s['productColumns'].append(column)
    for pi,p in enumerate(s['products']):p['extras'].append({'id':f'extra-{pi}-{i}','columnKey':column['key'],'label':column['label'],'type':'text','value':f'产品{pi+1}扩展值{i+1}：按当前报价逐项保留。'})
s['products'][0]['spec']='\n'.join(f'水瓶规格{i+1:03d}：容量500毫升，全部长文本按原顺序保留。' for i in range(65));s['products'][1]['extras'][-1]['value']='\n'.join(f'储物罐长字段{i+1:03d}：容量1000毫升，包装按确认内容执行。' for i in range(65));cases['many-long']=q
q=copy.deepcopy(base);bottle='data:image/jpeg;base64,'+__import__('base64').b64encode((repo/'tests/pdf/assets/qa-reference-bottle.jpg').read_bytes()).decode();q['schemes'][0]['products'][0]['image']=bottle;q['schemes'][0]['products'][1]['model']='QA-GJ-1000';cases['mixed-images']=q
q=copy.deepcopy(q);q['_language']='vi';s=q['schemes'][0]
labels=['STT','Tên sản phẩm','Hình ảnh','Mã sản phẩm','Quy cách và phụ kiện','Số lượng','Đơn giá','Thành tiền','Số lượng mỗi thùng','Phương thức đóng gói']
for c,label in zip(s['productColumns'],labels):c['label']=label
for p,name,unit in zip(s['products'],['Chai nước thủy tinh','Hũ đựng thủy tinh'],['chai','cái']):
    p.update(name=name,unit=unit,spec='500 ml; thủy tinh trong suốt; nắp nhôm màu bạc; bao gồm vòng đệm; đóng gói túi khí đơn lẻ, không bao gồm nhãn.')
    p['extras'][1]['value']='Thùng carton có vách ngăn'
cases['vi-mixed-images']=q
# A retained spec column can be blank for one product. It must stay a blank
# table cell rather than becoming a string inside a Flowable list.
for language,source in [('zh',base),('vi',cases['vi-mixed-images'])]:
    for layout in ['dongming','standard']:
        q=copy.deepcopy(source);q['template']['layout']=layout
        blank=0 if layout=='standard' else 1
        q['schemes'][0]['products'][blank]['spec']=''
        cases[f'empty-spec-{language}-{layout}']=q
q=copy.deepcopy(base);q['schemes'][0]['name']='第一独立方案';second=copy.deepcopy(q['schemes'][0]);second.update(id='second-scheme',name='第二独立方案');second['products'][0]['price']='0.40';q['schemes'].append(second);cases['independent-schemes']=q
compact=lambda value:re.sub(r'\s+','',value)
results=[]
for name,q in cases.items():
    source=root/'inputs'/(name+'.json');source.write_text(json.dumps(q,ensure_ascii=False,indent=2));before=digest(source);folder=root/name;folder.mkdir(exist_ok=True);target=folder/'quote.pdf'
    for old in folder.glob('page-*.png'):old.unlink()
    run=subprocess.run([sys.executable,str(renderer),str(target)],input=source.read_text(),text=True,capture_output=True,timeout=60);assert run.returncode==0,(name,run.stderr);manifest=json.loads(run.stdout)
    errors=[]
    def require(ok,message):
        if not ok:errors.append(message)
    with pdfplumber.open(target) as pdf:
        body=[];cells=[];rows=[];image_count=0
        for i,page in enumerate(pdf.pages):
            margin=40 if q['template'].get('layoutOptions',{}).get('margin')=='wide' else 26
            text=page.extract_text() or '';body.append(page.crop((margin,15,page.width-margin,page.height-50)).extract_text() or '')
            require((f'Trang {i+1} / {len(pdf.pages)}' if q.get('_language')=='vi' else f'第 {i+1} / {len(pdf.pages)} 页') in text,f'page {i+1}: actual footer')
            require(all(c['x0']>=margin-1 and c['x1']<=page.width-margin+1 and c['top']>=15 and c['bottom']<=page.height-15 for c in page.chars),f'page {i+1}: text outside margins')
            image_count+=len(page.images)
            for table in page.find_tables():
                extracted=table.extract();cells.extend(cell for row in extracted for cell in row if cell);rows.extend(extracted)
            if '水瓶规格' in text or '储物罐长字段' in text:require('序号' in compact(text) and '单价' in text,f'page {i+1}: missing repeated product header')
        joined=compact(''.join(body));content=joined+compact(''.join(cells))
        require('字段组' not in joined,'field-group title remains')
        for scheme in q['schemes']:
            for p in scheme['products']:
                for value in [p['name'],p['model'],p['spec']]+[f['value'] for f in p['extras']]:
                    for line in value.splitlines():require(compact(line) in content,'missing data '+line[:70])
            total=sum(Decimal(p['quantity'])*Decimal(p['price']) for p in scheme['products']);require(joined.count(f'{total:,.2f}')==1,'total missing or repeated '+str(total))
        if name=='same-nine':
            require('数量（瓶）' in content and '5,000' in joined and '2,400' in joined,'single-unit quantity semantics')
            require('USD/瓶' in content and '0.35/瓶' not in joined,'single-unit header/body semantics')
        elif q.get('_language')=='vi':
            require('5,000chai' in content and '2,400cái' in content,'Vietnamese mixed-unit quantity semantics')
            require('0.35/chai' in joined and '0.80/cái' in joined,'Vietnamese mixed-unit price semantics')
        else:require('5,000瓶' in joined and '2,400个' in joined,'mixed-unit quantity semantics')
        if name!='same-nine' and q.get('_language')!='vi':require('USD/单位' in content and '0.35/瓶' in joined and '0.80/个' in joined,'mixed-unit price semantics')
        if name in ('mixed-nine','same-nine','wide-nine'):
            headers=[row for row in rows if row and row[0] and compact(row[0])=='序号' and any(cell and '每箱数量' in compact(cell) for cell in row)]
            require(len(headers)==1 and len(headers[0])==9,'common nine columns were not one table')
            product_rows=[row for row in rows if row and row[0] and compact(row[0]) in ('01','02') and len(row)==9]
            require(len(product_rows)==2,'two products did not form two adjacent table rows')
            if len(product_rows)==2:
                require(compact(product_rows[0][2])=='WB-500' and compact(product_rows[1][2])=='GJ-1000','models changed or moved')
            model_words=page.extract_words() if len(pdf.pages)==1 else []
            require(any(word['text']=='WB-500' for word in model_words) and any(word['text']=='GJ-1000' for word in model_words),'ordinary model codes wrapped')
            require(len(pdf.pages)==1,'short nine-column fixture exceeded one page')
        if name=='many-long':
            require(len(pdf.pages)>1 and '补充信息' in joined,'many fields lack a readable adjacent fallback')
            first=next((i for i,row in enumerate(rows) if row and row[0] and compact(row[0]).startswith('产品01')),-1)
            second=next((i for i,row in enumerate(rows) if row and row[0] and compact(row[0])=='02'),-1)
            last_a=max((i for i,row in enumerate(rows) if '产品1扩展值20' in compact(''.join(cell or '' for cell in row))),default=-1)
            require(first>=0 and last_a>=first and second>last_a,'supplemental values not adjacent to first product')
        if name in ('mixed-images','vi-mixed-images'):
            require(image_count>=1 and '—' in joined,'mixed image/empty row is not retained in one scheme table')
            require(not manifest['warnings'] and '补充信息' not in joined and 'Thôngtinbổsung' not in joined,'ordinary ten-column fields moved below products')
            headers=[row for row in rows if row and row[0] and compact(row[0]) in ('序号','STT')]
            require(headers and all(len(row)==10 for row in headers),'ten configured columns not retained')
            indices=[i for i,row in enumerate(rows) if row and row[0] and compact(row[0]) in ('01','02')]
            require(len(indices)==2 and indices[1]==indices[0]+1,'normal products separated by inserted rows')
            for i in indices:
                require(len(rows[i])==10 and rows[i][-1] and rows[i][-2],'packaging or carton quantity missing from product row')
            models=[cell for cell in cells if compact(cell)=='QA-GJ-1000']
            require(bool(models) and all('1000' in cell.splitlines()[-1] and all(len(line)>1 for line in cell.splitlines()) for cell in models),'hyphenated model leaves a lone trailing character')
        if name.startswith('empty-spec-'):
            headers=[row for row in rows if row and row[0] and compact(row[0]) in ('序号','STT')]
            label='Quycáchvàphụkiện' if q.get('_language')=='vi' else '规格与配件'
            spec_index=next((i for row in headers for i,cell in enumerate(row) if cell and compact(cell)==label),None)
            require(spec_index is not None,'spec column disappeared despite another product having content')
            blank_id='01' if q['template']['layout']=='standard' else '02'
            product_rows=[row for row in rows if row and row[0] and compact(row[0]) in ('01','02')]
            require(len(product_rows)==2,'empty spec removed a product row')
            if spec_index is not None:
                require(any(compact(row[0])==blank_id and not (row[spec_index] or '').strip() for row in product_rows),'empty spec gained content or shifted columns')
    require(before==digest(source),'input JSON modified')
    results.append({'name':name,**manifest,'errors':errors,'passed':not errors});print(name,'PASS' if not errors else 'FAIL',errors,flush=True)
    tiles=[]
    for path in sorted(folder.glob('page-*.png'),key=lambda p:int(p.stem.split('-')[-1])):
        im=Image.open(path).convert('RGB');im.thumbnail((350,490));tile=Image.new('RGB',(370,520),'#eee');tile.paste(im,((370-im.width)//2,22));ImageDraw.Draw(tile).text((5,4),name+' '+path.stem,fill='black');tiles.append(tile)
    sheet=Image.new('RGB',(370*min(4,len(tiles)),520*((len(tiles)+3)//4)),'white')
    for i,tile in enumerate(tiles):sheet.paste(tile,((i%4)*370,(i//4)*520))
    sheet.save(folder/'contact.jpg')
report={'rendererSha256Before':frozen,'rendererSha256After':digest(renderer),'cases':results,'passed':digest(renderer)==frozen and all(c['passed'] for c in results)};(root/'results.json').write_text(json.dumps(report,ensure_ascii=False,indent=2));print('RESULT',report['passed']);sys.exit(0 if report['passed'] else 1)

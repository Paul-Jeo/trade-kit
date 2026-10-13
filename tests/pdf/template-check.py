#!/usr/bin/env python3
"""Independent black-box checks for the optional PDF template contract."""
import argparse
from collections import Counter
from decimal import Decimal, ROUND_HALF_UP
import hashlib,json,re,subprocess,sys
from pathlib import Path
import pdfplumber
from PIL import Image,ImageDraw
from pypdf import PdfReader

def compact(value):return re.sub(r'\s+','',value)
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()

def inspect(q,expected,path):
    errors=[]
    def require(value,message):
        if not value:errors.append(message)
    texts=[];cells=[];words=[];images=[];locations=[];page_records=[];column_bodies=[[],[]];body_texts=[]
    margin=expected.get('margin',26)
    with pdfplumber.open(path) as pdf:
        for i,page in enumerate(pdf.pages):
            text=page.extract_text() or '';texts.append(text)
            body_texts.append(page.crop((margin-1,14,page.width-margin+1,page.height-50)).extract_text() or '')
            for table in page.find_tables():cells.extend(value for row in table.extract() for value in row if value)
            for side,(left,right) in enumerate([(margin,page.width/2),(page.width/2,page.width-margin)]):
                column=page.crop((left,15,right,page.height-50)).extract_text() or ''
                cells.append(column);column_bodies[side].append(column)
            words.extend(page.extract_words(extra_attrs=['fontname','size']))
            images.extend(page.images)
            require(f'第 {i+1} / {len(pdf.pages)} 页' in text,f'page {i+1}: incorrect footer')
            require(compact(q['number'])+'|'+q['currency']+'|修订'+str(q['revision']) in compact(text),f'page {i+1}: missing footer identity')
            require(bool((page.crop((margin-1,14,page.width-margin+1,page.height-50)).extract_text() or '').strip()) or bool(page.images),f'page {i+1}: blank body with only a footer')
            footer=[word for word in page.extract_words() if word['text']==q['number'] and word['top']>page.height-40]
            require(footer and abs(footer[0]['x0']-margin)<.1,f'page {i+1}: margin setting did not reach footer')
            outside=[c['text'] for c in page.chars if c['x0']<margin-1 or c['x1']>page.width-margin+1 or c['top']<14 or c['bottom']>page.height-15]
            require(not outside,f'page {i+1}: text outside margins {outside[:10]}')
            require(not [c for c in page.chars if c['bottom']>page.height-50 and c['top']<page.height-38],f'page {i+1}: body overlaps footer')
            require(all(im['x0']>=margin-1 and im['x1']<=page.width-margin+1 and im['top']>=14 and im['bottom']<=page.height-50 for im in page.images),f'page {i+1}: image outside body')
            image_fields=q['extras']+[f for s in q['schemes'] for f in s['extras']]
            for f in image_fields:
                if f.get('showInPdf') is not False and f['type']=='image' and f['value']:
                    for match in page.search(re.escape(f['label']+'：')) or []:
                        require(any(im['top']>=match['top']-1 for im in page.images),f'page {i+1}: stranded image label {f["label"]}')
            if expected.get('scopedContinuation'):
                for si,s in enumerate(q['schemes']):
                    marker=('单方案' if len(q['schemes'])==1 else '整柜' if si else '标准')+'条款'
                    matches=page.search(marker) or []
                    if matches:
                        scope=page.search(re.escape(s['name'])) or []
                        require(any(m['top']<matches[0]['top'] for m in scope),f'page {i+1}: no specific scope before {marker}')
            for name in [q['company']['name'],q['company']['partner']]:
                hits=page.search(re.escape(name)) if name else []
                for hit in hits or []:locations.append((name,i,hit['top'],hit['x0']))
            page_records.append({'page':i+1,'width':page.width,'height':page.height})
        joined=compact('\n'.join(texts));content=joined+compact(''.join(cells))+compact(''.join(body_texts))+''.join(compact(''.join(parts)) for parts in column_bodies)
        for value in q['company'].values():
            for line in value.splitlines():require(compact(line) in content,'missing company content: '+line[:60])
        for key in ['customer','customerContact','phone']:
            for line in q[key].splitlines():require(compact(line) in content,'missing customer content: '+line[:60])
        for f in q['extras']+[f for s in q['schemes'] for f in s['extras']]:
            if f.get('showInPdf') is False:continue
            if not f['value'].strip():continue
            require(compact(f['label']) in content,'missing field label '+f['label'])
            if f['type'] not in ('image','select'):
                for line in f['value'].splitlines():require(compact(line) in content,'missing field value '+line[:60])
        blocks=[]
        for s in q['schemes']:
            block=tuple(([('贸易条款：'+s['trade'])] if s['trade'].strip() else [])+[line for line in s['terms'].splitlines() if line.strip()])
            if block not in blocks:blocks.append(block)
            for p in s['products']:
                for key in ['name','model','spec','price']:
                    for line in p[key].splitlines():require(compact(line) in content,'missing product '+key+' '+line[:60])
                for f in p['extras']:
                    if f.get('showInPdf') is False:continue
                    if f['type'] not in ('image','select'):
                        for line in f['value'].splitlines():require(compact(line) in content,'missing product extra '+line[:60])
                if q['mode']=='order':
                    amount=(Decimal(p['quantity'])*Decimal(p['price'])).quantize(Decimal('.01'),rounding=ROUND_HALF_UP)
                    require(f'{amount:,.2f}' in joined,'missing line amount '+str(amount))
            for fee in s['fees']:
                require(compact(fee['name']) in content,'changed fee name')
                require(f"{Decimal(fee['amount']):,.2f}" in joined,'missing fee amount')
        for line,n in Counter(compact(line) for block in blocks for line in block).items():
            require(joined.count(line)>=n,'missing complete term '+line[:60])
        scale=expected.get('fontScale',1)
        total_words=[word for word in words if word['size']>13 and re.fullmatch(r'[\d,.]+',word['text'])]
        require(len(total_words)==len(expected['totals']),'changed number of independent totals')
        for amount in expected['totals']:
            matches=[word for word in total_words if word['text']==amount]
            require(len(matches)==1,'total missing or repeated '+amount)
            require(any('Arial-BoldMT' in word['fontname'] and abs(word['size']-14.3*scale)<.02 for word in matches),'incorrect total font '+amount)
        if q['mode']=='order':
            independently=[]
            for s in q['schemes']:
                subtotal=sum((Decimal(p['quantity'])*Decimal(p['price'])).quantize(Decimal('.01'),rounding=ROUND_HALF_UP) for p in s['products'])
                total=subtotal-Decimal(s['discount'] or '0')+sum(Decimal(f['amount']) for f in s['fees'])
                independently.append(f'{total:,.2f}')
            require(independently==expected['totals'],'fixture totals disagree with independent arithmetic')
            for value in ['5,000','0.35']:
                require(any(word['text']==value and 'Arial' in word['fontname'] for word in words),'numeric body font '+value)
        if expected.get('unitOnly'):
            require('方案合计' not in joined and '报价合计' not in joined,'unit mode gained an order total')
        require(len(images)>=expected.get('images',0),'missing images')
        if 'imagesExactly' in expected:require(len(images)==expected['imagesExactly'],'hidden image was rendered')
        for text in expected.get('absent',[]):require(compact(text) not in content,'explicitly hidden field was rendered: '+text)
        for text in expected.get('present',[]):require(compact(text) in content,'default or explicitly visible field was hidden: '+text)
        for text,count in expected.get('counts',{}).items():require(joined.count(compact(text))==count,'display label duplicated or missing: '+text)
        if expected.get('order'):
            positions=[joined.find('一二三'[i]+'、'+name) for i,name in enumerate(expected['order'])]
            require(all(pos>=0 for pos in positions) and positions==sorted(positions),'module order or chapter numbers changed')
        if expected.get('companyAfterProducts'):
            require(joined.find(compact(q['company']['name']))>joined.find('产品报价明细'),'company module did not move')
        if expected.get('stackedCompany'):
            first=next((location for location in locations if location[0]==q['company']['name']),None)
            partner=next((location for location in locations if location[0]==q['company']['partner']),None)
            require(first and partner and partner[1:3]>first[1:3] and abs(partner[3]-first[3])<2,'standard company details are not vertically stacked')
        if expected.get('columnMinimums'):
            minimums={'序号':30,'产品名称':55,'产品型号':44,'规格与配件':60,'数量':44,'单价':62,'金额':65}
            found=False
            for page in pdf.pages:
                for table in page.find_tables():
                    for row in table.extract():
                        if '序号' in row and '产品名称' in row:
                            for label,column in zip(row,table.columns):
                                for key,minimum in minimums.items():
                                    if label and compact(label).startswith(key):
                                        require(column.bbox[2]-column.bbox[0]>=minimum-.1,'unreadable configured column '+key)
                            found=True
            require(found,'configured columns not detected')
    return {'errors':errors,'pages':page_records,'imageSizes':[[im['width'],im['height']] for im in images],'totals':total_words}

def contact(folder):
    tiles=[]
    for path in sorted(folder.glob('page-*.png'),key=lambda p:int(p.stem.split('-')[-1])):
        with Image.open(path) as original:
            im=original.convert('RGB');im.thumbnail((350,490))
        tile=Image.new('RGB',(370,520),'#eee');tile.paste(im,((370-im.width)//2,22));ImageDraw.Draw(tile).text((6,4),folder.name+' '+path.stem,fill='black');tiles.append(tile)
    if not tiles:return
    sheet=Image.new('RGB',(370*min(4,len(tiles)),520*((len(tiles)+3)//4)),'white')
    for i,tile in enumerate(tiles):sheet.paste(tile,((i%4)*370,(i//4)*520))
    sheet.save(folder/'contact.jpg')

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--root',type=Path,default=Path('tmp/pdfs/layout-work/templates'));args=parser.parse_args()
    renderer=Path('server/pdf/render.py');before=sha(renderer);cases=[];hashes={};results_by_name={}
    for expected in json.loads((args.root/'expectations.json').read_text()):
        name=expected['name'];source=args.root/'inputs'/(name+'.json');folder=args.root/name;folder.mkdir(exist_ok=True);target=folder/'quote.pdf';q=json.loads(source.read_text());errors=[]
        for old in folder.glob('page-*.png'):old.unlink()
        run=subprocess.run([sys.executable,str(renderer),str(target)],input=source.read_text(),text=True,capture_output=True,timeout=60)
        result={'name':name,'errors':errors,'inputSha256':sha(source)}
        if expected.get('reject'):
            if run.returncode==0 or not run.stderr.strip():errors.append('invalid template was accepted or lacks an error message')
            result['rejection']=run.stderr.strip()
        elif run.returncode:errors.append('render failed: '+run.stderr.strip())
        else:
            manifest=json.loads(run.stdout);result.update(inspect(q,expected,target));errors=result['errors'];hashes[name]=sha(target);result.update(manifest=manifest,pdfSha256=hashes[name]);contact(folder)
            if manifest['sha256']!=hashes[name] or manifest['pageCount']!=len(result['pages']):errors.append('manifest disagrees with actual PDF')
            if expected.get('baselineSha256') and hashes[name]!=expected['baselineSha256']:errors.append('default PDF differs from frozen v1.2 PDF')
            if expected.get('sameAs') and hashes[name]!=hashes[expected['sameAs']]:errors.append('explicit defaults changed the PDF')
            if expected.get('differentFrom') and hashes[name]==hashes[expected['differentFrom']]:errors.append('second layout is identical')
            if expected.get('smallImage'):
                small=results_by_name[expected['smallImage']]['imageSizes'][0];medium=result['imageSizes'][0]
                if any(abs(a/b-.75)>.01 for a,b in zip(small,medium)):errors.append('small image slot is not 75 percent of medium')
            if expected.get('orientation'):
                expected_path=args.root/expected['expectedImage']
                with Image.open(expected_path) as expected_image:
                    pixels=expected_image.convert('RGB').tobytes();size=expected_image.size
                decoded=[image.image.convert('RGB') for page in PdfReader(target).pages for image in page.images]
                if not decoded or any(image.size!=size or image.tobytes()!=pixels for image in decoded):errors.append('EXIF output pixels do not match the correctly oriented original')
                if any(abs(width/height-size[0]/size[1])>.001 for width,height in result['imageSizes']):errors.append('EXIF orientation is inconsistent across image placements')
        if result['inputSha256']!=sha(source):errors.append('renderer modified the source quote JSON')
        result['passed']=not errors;cases.append(result);print(name,'PASS' if not errors else 'FAIL',flush=True)
        results_by_name[name]=result
        for error in errors:print(' ',error,flush=True)
    after=sha(renderer);report={'rendererSha256Before':before,'rendererSha256After':after,'rendererChangedDuringRun':before!=after,'cases':cases,'passed':before==after and all(case['passed'] for case in cases)}
    (args.root/'results.json').write_text(json.dumps(report,ensure_ascii=False,indent=2));print('RESULT',report['passed'],after);sys.exit(0 if report['passed'] else 1)
if __name__=='__main__':main()

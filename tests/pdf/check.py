import json,subprocess,sys,re
from pathlib import Path
import pdfplumber
from PIL import Image, ImageOps, ImageDraw
ROOT=Path('tmp/pdfs/regression');ROOT.mkdir(parents=True,exist_ok=True)
results=[]
for source in sorted(Path('tmp/pdfs/fixtures').glob('*.json')):
    target=ROOT/source.stem/'quote.pdf';target.parent.mkdir(exist_ok=True)
    for old in target.parent.glob('page-*.png'):old.unlink()
    run=subprocess.run([sys.executable,'server/pdf/render.py',str(target)],input=source.read_text(),text=True,capture_output=True)
    if run.returncode:print(source.stem,run.stderr);sys.exit(1)
    manifest=json.loads(run.stdout);q=json.loads(source.read_text()); texts=[];bad=[]; column_text={}
    with pdfplumber.open(target) as pdf:
        for i,p in enumerate(pdf.pages):
            text=p.extract_text() or '';texts.append(text)
            for tbl in p.find_tables():
                header=None
                for row in tbl.extract():
                    texts.extend(v for v in row if v)
                    if '序号' in row and '产品名称' in row: header=row;continue
                    if header:
                        for label,value in zip(header,row):
                            if label and value:column_text[label]=column_text.get(label,'')+value
            assert f'第 {i+1} / {len(pdf.pages)} 页' in text, (source.stem,i,'page number')
            for c in p.chars:
                if c['x0']<25 or c['x1']>p.width-25 or c['top']<15 or c['bottom']>p.height-15:bad.append((i,c['text'],c['x0'],c['top']))
        assert not bad,(source.stem,'out of page',bad[:10])
    joined=re.sub(r'\s+','', ''.join(texts)+''.join(column_text.values()))
    for s in q['schemes']:
        for p in s['products']:
            for value in [p['name'],p['model'],p['spec']]+[f['label']+'：'+f['value'] for f in p['extras'] if not f.get('columnKey') and f['type']!='image']:
                wanted=re.sub(r'\s+','',value)
                if wanted and wanted not in joined:
                    for line in value.split('\n'):
                        assert re.sub(r'\s+','',line) in joined,(source.stem,'missing',line[:60])
            for f in p['extras']:
                if f.get('columnKey') and f['type']!='image': assert re.sub(r'\s+','',f['value']) in joined,(source.stem,'missing custom',f['label'])
    results.append({'fixture':source.stem,**manifest,'textBounds':'pass','content':'pass'})
    thumbs=[]
    for image in sorted(target.parent.glob('page-*.png'),key=lambda p:int(p.stem.split('-')[1])):
        im=Image.open(image);im.thumbnail((350,490));tile=Image.new('RGB',(370,520),'#dddddd');tile.paste(im,((370-im.width)//2,22));ImageDraw.Draw(tile).text((8,4),source.stem+' '+image.stem,fill='black');thumbs.append(tile)
    sheet=Image.new('RGB',(370*min(4,len(thumbs)),520*((len(thumbs)+3)//4)),'white')
    for i,im in enumerate(thumbs):sheet.paste(im,((i%4)*370,(i//4)*520))
    sheet.save(target.parent/'contact.jpg')
    print(source.stem,manifest['pageCount'],'pages PASS')
(ROOT/'results.json').write_text(json.dumps(results,ensure_ascii=False,indent=2))

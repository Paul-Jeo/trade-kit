import json,sys
from pathlib import Path
from PIL import Image,ImageOps,ImageDraw
root=Path(sys.argv[1]);records=json.loads((root/'release-records.json').read_text());pages=[(r['quote']['id'],i,root/f"{r['quote']['id']}-page-{i}.png") for r in records for i in range(1,r['result']['pageCount']+1)];out=root/'contact';out.mkdir(exist_ok=True)
for start in range(0,len(pages),12):
    canvas=Image.new('RGB',(1230,2300),'#e8e8e8');draw=ImageDraw.Draw(canvas)
    for offset,(name,page,path) in enumerate(pages[start:start+12]):
        x=(offset%3)*410;y=(offset//3)*575;draw.text((x+10,y+8),f'{name} / page {page}',fill='black');img=Image.open(path).convert('RGB');img.thumbnail((390,540));canvas.paste(img,(x+10+(390-img.width)//2,y+28))
    canvas.save(out/f'board-{start//12+1:02}.jpg',quality=88)
print(json.dumps({'pages':len(pages),'boards':(len(pages)+11)//12,'root':str(out)}))

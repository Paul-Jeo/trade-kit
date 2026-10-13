import json,sys,math
from pathlib import Path
from PIL import Image
from pypdf import PdfReader
root=Path(sys.argv[1]);data=json.loads((root/'records.json').read_text());colors={'red':(255,0,0),'green':(0,255,0),'blue':(0,0,255),'yellow':(255,255,0)}
def corners(img):
    img=img.convert('RGB');w,h=img.size
    return [min(colors,key=lambda name:sum((a-b)**2 for a,b in zip(img.getpixel((int(w*x),int(h*y))),colors[name]))) for x,y in [(.25,.25),(.75,.25),(.25,.75),(.75,.75)]]
errors=[];images=[]
for image in data['images']:
    preview=Image.open(image['previewFile'])
    if preview.size!=(120,80):errors.append(f"EXIF{image['orientation']} preview dimensions")
    actual=corners(preview)
    if actual!=image['corners']:errors.append(f"EXIF{image['orientation']} preview corners {actual}")
    images.append({'orientation':image['orientation'],'corners':actual,'size':list(preview.size)})
reader=PdfReader(data['pdfFile']);text=''.join(p.extract_text() for p in reader.pages);flat=''.join(text.split())
for label in data['expected']['labels']:
    if label not in flat:errors.append('label missing: '+label)
for code in data['expected']['forbiddenCodes']:
    if code in flat:errors.append('internal code leaked: '+code)
if '第一版常用条款：明确的虚构文本快照。' not in flat:errors.append('old terms missing')
if '第二版常用条款' in flat:errors.append('new library overwrote old terms')
if ''.join(data['expected']['total'].split()) not in flat:errors.append('independent total missing')
pdf_images=[]
for page in reader.pages:
    for embedded in page.images:
        import io
        img=Image.open(io.BytesIO(embedded.data));pdf_images.append({'size':list(img.size),'corners':corners(img)})
for expected in data['images']:
    if not any(img['size']==[120,80] and img['corners']==expected['corners'] for img in pdf_images):errors.append(f"EXIF{expected['orientation']} normalized PDF image missing")
result={'status':'failed' if errors else 'passed','errors':errors,'previewImages':images,'pdfImages':pdf_images,'pages':len(reader.pages)}
(root/'content-image-check.json').write_text(json.dumps(result,ensure_ascii=False,indent=2));(root/'pdf-text.txt').write_text(text);print(json.dumps(result,ensure_ascii=False));sys.exit(bool(errors))

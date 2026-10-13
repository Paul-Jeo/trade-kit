import json,sys,base64,hashlib
from pathlib import Path
from PIL import Image,ImageDraw
root=Path(sys.argv[1]);root.mkdir(parents=True,exist_ok=True);records=[]
# Four asymmetric quadrants; expected rotations below are handwritten geometry.
for orientation,expected in [(6,['blue','red','yellow','green']),(8,['green','yellow','red','blue'])]:
    img=Image.new('RGB',(80,120));draw=ImageDraw.Draw(img)
    for box,color in [((0,0,39,59),'red'),((40,0,79,59),'lime'),((0,60,39,119),'blue'),((40,60,79,119),'yellow')]:draw.rectangle(box,fill=color)
    exif=Image.Exif();exif[274]=orientation;path=root/f'exif-{orientation}.jpg';img.save(path,quality=100,subsampling=0,exif=exif);raw=path.read_bytes()
    records.append({'orientation':orientation,'originalWidth':80,'originalHeight':120,'previewWidth':120,'previewHeight':80,'corners':expected,'sha256':hashlib.sha256(raw).hexdigest(),'file':str(path.resolve()),'dataUrl':'data:image/jpeg;base64,'+base64.b64encode(raw).decode()})
(root/'images.json').write_text(json.dumps(records,indent=2));print(json.dumps({'fixtures':2,'root':str(root)}))

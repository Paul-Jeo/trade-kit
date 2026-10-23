import hashlib,json,subprocess
from pathlib import Path
import os
python=os.environ.get('QUOTE_PYTHON',str(Path.home()/'.cache/codex-runtimes/codex-primary-runtime/dependencies/python/bin/python3'))
root=Path('design/formal/baseline/current-legacy');root.mkdir(exist_ok=True)
q=Path('design/formal/baseline/legacy.json').read_bytes()
subprocess.run([python,'server/pdf/render.py',str(root/'quote.pdf')],input=q,check=True,stdout=subprocess.DEVNULL)
digest=hashlib.sha256((root/'quote.pdf').read_bytes()).hexdigest()
record=root/'sha256.txt'
if record.exists():assert record.read_text().strip()==digest
else:record.write_text(digest+'\n')
print('Legacy PDF SHA-256 unchanged:',digest)

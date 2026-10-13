"""Check the PDF downloaded from the documented isolated local UI acceptance flow."""
import argparse, hashlib, json, re
from pathlib import Path
import pdfplumber

parser = argparse.ArgumentParser()
parser.add_argument('pdf', type=Path)
args = parser.parse_args()
compact = lambda text: re.sub(r'\s+', '', text)
with pdfplumber.open(args.pdf) as pdf:
    assert len(pdf.pages) >= 2, 'Expected a cross-page quote'
    text = compact(''.join(page.extract_text() or '' for page in pdf.pages))
    cells = compact(''.join(cell for page in pdf.pages for table in page.extract_tables() for row in table for cell in row if cell))
    for marker in ['QA-FINAL-20261013', '单图玻璃水瓶', '无图玻璃储物罐',
                   'QA-WB-500', 'QA-GJ-1000', '每箱数量', '纸箱＋隔板',
                   '单个气泡袋＋纸箱', '一次性模具费', '30%定金', '25个工作日']:
        assert compact(marker).replace('＋', '+') in (text + cells).replace('＋', '+'), marker
    for i in range(1, 36):
        assert text.count(f'规格{i:02d}：') == 1, f'Missing or duplicate specification {i}'
    assert text.count('3,720.00') == 1, 'Total missing or duplicated'
    assert '1,750.00' in text and '1,920.00' in text
    assert '字段组' not in text
    assert sum(len(page.images) for page in pdf.pages) >= 1
    for i, page in enumerate(pdf.pages):
        content = compact(page.extract_text() or '')
        assert f'第{i+1}/{len(pdf.pages)}页' in content
        assert '序号' in content and '单价' in content, 'Missing repeated table header'
        assert all(c['x0'] >= 25 and c['x1'] <= page.width-25 and c['top'] >= 15 and c['bottom'] <= page.height-15 for c in page.chars)
    result = {'ok': True, 'pages': len(pdf.pages), 'specificationLines': 35,
              'total': '3720.00 USD', 'sha256': hashlib.sha256(args.pdf.read_bytes()).hexdigest()}
print(json.dumps(result, ensure_ascii=False, indent=2))

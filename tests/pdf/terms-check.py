"""Regression: a trade-only quote must show its clause below the terms heading."""
import copy
import importlib.util
import json
import re
import sys
from pathlib import Path
from pypdf import PdfReader

spec = importlib.util.spec_from_file_location('quote_renderer', Path(__file__).resolve().parents[2] / 'server/pdf/render.py')
renderer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(renderer)
base = json.loads(Path(sys.argv[1]).read_text())
out = Path(sys.argv[2]); out.mkdir(parents=True, exist_ok=True)
compact = lambda text: re.sub(r'\s+', '', text)
checks = []
for case in ['trade-only', 'numbered', 'same', 'different', 'vi', 'vi-numbered']:
    q = copy.deepcopy(base)
    q.pop('sharedTerms', None)
    q['schemes'] = q['schemes'][:1]
    first = q['schemes'][0]
    first.update(trade='FOB', terms='', name='方案 A')
    if case == 'numbered':
        first['terms'] = '1. 贸易条款：FOB。以上产品价格均按 FOB 条款报价。\n2. FOB 深圳港，运费另计。\n0.12 USD/瓶。'
    if case in ('same', 'different'):
        second = copy.deepcopy(first); second.update(id='second', name='方案 B')
        if case == 'same':
            first['terms'] = '以上产品价格均按 FOB 条款报价。\n配件：含盖子。'
            second['terms'] = '配件：含盖子。'
        else:
            second['trade'] = 'DDP'
        q['schemes'].append(second)
    if case.startswith('vi'): q['_language'] = 'vi'
    if case == 'vi-numbered':
        first['terms']='1. Điều kiện thương mại: FOB. Giá của tất cả sản phẩm trên được báo theo điều kiện FOB.\n2. Giao hàng sau 7 ngày.'
    path = out / (case + '.pdf')
    result = renderer.render(q, path)
    text = compact(''.join(p.extract_text() or '' for p in PdfReader(path).pages))
    heading = 'Điềukhoảnvàghichú' if case.startswith('vi') else '条款与说明'
    terms = text.split(heading, 1)[1]
    if case.startswith('vi'):
        assert terms.count('Điềukiệnthươngmại:FOB.') == 1
        assert '贸易条款' not in terms
        if case == 'vi-numbered': assert 'Giaohàngsau7ngày.' in terms
    else:
        line = '1.贸易条款：FOB。以上产品价格均按FOB条款报价。'
        assert terms.count(line) == 1, terms
        if case == 'numbered':
            assert '1.1.贸易条款' not in terms and '2.1.贸易条款' not in terms
            assert 'FOB深圳港，运费另计。' in terms and '0.12USD/瓶。' in terms
        if case == 'same':
            assert '共同条款' in terms
            assert terms.count('配件：含盖子。') == 1
        if case == 'different':
            assert '1.贸易条款：DDP。以上产品价格均按DDP条款报价。' in terms
            assert '共同条款' not in terms
    checks.append({'case':case,'pages':result['pageCount'],'ok':True})
print(json.dumps(checks, ensure_ascii=False, indent=2))

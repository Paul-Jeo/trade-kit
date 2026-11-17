#!/usr/bin/env python3
"""Read-only font/glyph check. Readability does not prove a license to redistribute."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sys

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--require-env', action='store_true', help='require all four explicit QUOTE_FONT_* paths')
args = parser.parse_args()
try:
    from reportlab.pdfbase.ttfonts import TTFont
    style = json.loads(Path('server/pdf/style-reference.json').read_text())
except Exception:
    print('Font check prerequisites unavailable.', file=sys.stderr)
    sys.exit(1)
# German, French and Spanish order documents (phase 001), plus the degree sign used in "N°".
LATIN_EXTRA = ' ÄÖÜäöüß ÀÂÆÇÈÉÊËÎÏÔŒÙÛÜŸàâæçèéêëîïôœùûüÿ«» ÁÉÍÑÓÚÜáéíñóúü¿¡ °'
results = []
for key, config in style['fonts'].items():
    env_key = 'QUOTE_FONT_' + key.upper()
    record = {'role': key, 'explicitPath': bool(os.environ.get(env_key)), 'passed': False}
    if args.require_env and not record['explicitPath'] and not config.get('fallback'):
        record['error'] = 'EXPLICIT_FONT_PATH_REQUIRED'
    else:
        try:
            path = Path(os.environ.get(env_key) or config['path'])
            index = config.get('subfontIndex', 0)
            if not path.is_file() and config.get('fallback'):
                fallback = config['fallback']
                path = Path(os.environ.get('QUOTE_FONT_' + fallback.upper()) or style['fonts'][fallback]['path'])
                index = style['fonts'][fallback].get('subfontIndex', 0)
                record['fallback'] = fallback
            font = TTFont('ops_' + key, str(path), subfontIndex=index)
            sample = '报价单客户联系人贸易玻璃数量单价金额元瓶每箱条款折扣银色铝盖（）：' if key.startswith('zh') else '0123456789.,-USD EUR VND Công ty TNHH Sản phẩm Thủy tinh Đông Minh, Thành Sa, Tỉnh Hà Bắc Thôn Tây Phùng, Thành Sa, Thành phố Hình Đài, Tỉnh Hà Bắc Công ty TNHH Thương mại Quốc tế Hoa Vượng Việt Nam Số 110A ngõ 565 Đường Bát Khối, Phường Long Biên, TP Hà Nội khoản thanh toán trước xuất hàng hàng đến đường nối khuôn vết mẻ vết nứt ẮẰẲẴẶẤẦẨẪẬẾỀỂỄỆỐỒỔỖỘỚỜỞỠỢỨỪỬỮỰỲỶỸỴ ắằẳẵặấầẩẫậếềểễệốồổỗộớờởỡợứừửữựỳỷỹỵ' + LATIN_EXTRA
            missing = sorted(set(char for char in sample if ord(char) not in font.face.charToGlyph))
            record.update({'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'missingSampleGlyphs': missing, 'passed': not missing})
        except Exception:
            record['error'] = 'FONT_UNREADABLE_OR_UNSUPPORTED'
    results.append(record)
report = {'passed': all(item['passed'] for item in results), 'licenseVerified': False, 'sampleOnly': True, 'fonts': results}
print(json.dumps(report, ensure_ascii=False, indent=2))
sys.exit(0 if report['passed'] else 1)

#!/usr/bin/env python3
"""Read-only font/glyph check. Readability does not prove a license to redistribute."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sys

if __name__ == '__main__':
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8')

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'server/pdf'))
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--require-env', action='store_true', help='require all four explicit QUOTE_FONT_* paths')
args = parser.parse_args()
try:
    from reportlab.pdfbase.ttfonts import TTFont
    from system_fonts import STYLE as style, resolve_font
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
            path, index = resolve_font(key)
            record['subfontIndex'] = index
            font = TTFont('ops_' + key, str(path), subfontIndex=index)
            sample = '报价单客户联系人贸易数量单价金额元件每箱条款折扣包装（）：' if key.startswith('zh') else '0123456789.,-USD EUR VND Công ty Thương mại Mẫu khoản thanh toán trước xuất hàng hàng đến ẮẰẲẴẶẤẦẨẪẬẾỀỂỄỆỐỒỔỖỘỚỜỞỠỢỨỪỬỮỰỲỶỸỴ ắằẳẵặấầẩẫậếềểễệốồổỗộớờởỡợứừửữựỳỷỹỵ' + LATIN_EXTRA
            missing = sorted(set(char for char in sample if ord(char) not in font.face.charToGlyph))
            record.update({'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'missingSampleGlyphs': missing, 'passed': not missing})
        except Exception:
            record['error'] = 'FONT_UNREADABLE_OR_UNSUPPORTED'
    results.append(record)
report = {'passed': all(item['passed'] for item in results), 'licenseVerified': False, 'sampleOnly': True, 'fonts': results}
print(json.dumps(report, ensure_ascii=False, indent=2))
sys.exit(0 if report['passed'] else 1)

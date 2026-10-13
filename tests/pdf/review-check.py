#!/usr/bin/env python3
"""Black-box PDF acceptance. Inputs and expectations are independent of render.py.

Usage: python review-check.py [--renderer path/to/render.py] [--root directory]
Use --render-command 'python another.py {target}' for a compatible stdin JSON CLI.
Use --no-render to inspect existing PDFs; reported renderer hashes then describe current files only.
"""
import argparse
from collections import Counter
from decimal import Decimal, ROUND_HALF_UP
import hashlib
import json
from pathlib import Path
import re
import shlex
import subprocess
import sys

import pdfplumber
from PIL import Image, ImageDraw


def compact(value):
    return re.sub(r'\s+', '', value)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None


def inspect(source, expected, target):
    q = json.loads(source.read_text())
    errors = []
    def require(condition, message):
        if not condition:
            errors.append(message)
    texts, pages, numeric_runs, total_locations, images, table_cells, column_texts = [], [], [], [], [], [], []
    with pdfplumber.open(target) as pdf:
        count = len(pdf.pages)
        for i, page in enumerate(pdf.pages):
            text = page.extract_text(x_tolerance=2) or ''
            texts.append(text)
            for table in page.find_tables():
                table_cells.extend(cell for row in table.extract() for cell in row if cell)
            # An unruled metadata table has no detectable cells. Crop columns to preserve full field strings.
            for left, right in [(25, page.width/2), (page.width/2, page.width-25)]:
                column_texts.append(page.crop((left, 15, right, page.height-50)).extract_text() or '')
            pages.append({'page': i + 1, 'width': page.width, 'height': page.height})
            require(f'第 {i + 1} / {count} 页' in text, f'page {i+1}: missing actual page number')
            out = [c['text'] for c in page.chars if c['x0'] < 25 or c['x1'] > page.width - 25 or c['top'] < 15 or c['bottom'] > page.height - 15]
            require(not out, f'page {i+1}: text outside page margins: {out[:12]}')
            footer_intrusion = [c['text'] for c in page.chars if c['bottom'] > page.height-50 and c['top'] < page.height-38]
            require(not footer_intrusion, f'page {i+1}: body enters footer area: {footer_intrusion[:12]}')
            for im in page.images:
                images.append(im)
                require(im['x0'] >= 25 and im['x1'] <= page.width-25 and im['top'] >= 15 and im['bottom'] <= page.height-50, f'page {i+1}: image outside body bounds')
            image_fields = [field for field in q['extras'] if field['type'] == 'image' and field['value']]
            image_fields += [field for scheme in q['schemes'] for field in scheme['extras'] if field['type'] == 'image' and field['value']]
            for field in image_fields:
                for label in page.search(re.escape(field['label']+'：')) or []:
                    require(any(im['top'] >= label['top']-1 for im in page.images), f'page {i+1}: image label {field["label"]} is stranded without its image')
            for word in page.extract_words(extra_attrs=['fontname', 'size']):
                if word['size'] >= 14 and re.fullmatch(r'[\d,.]+', word['text']):
                    numeric_runs.append({'text': word['text'], 'font': word['fontname'], 'size': word['size'], 'page': i+1})
                    total_locations.append((i, word['top'], word['text']))
            # Semantic columns: client identity belongs to the left column, document identity to the right.
            if expected.get('customerColumns') and i == 0:
                for label, side in [('客户：', 'left'), ('报价编号：', 'right'), ('报价日期：', 'right'), ('币种：', 'right')]:
                    matches = page.search(re.escape(label)) or []
                    require(bool(matches), f'missing metadata label {label}')
                    if matches:
                        x = matches[0]['x0']
                        require(x < page.width/2 if side == 'left' else x >= page.width/2, f'{label} is not in {side} semantic column')
            if expected.get('emptyCustomer') and i == 0:
                number = page.search(re.escape('报价编号：')) or []
                require(bool(number) and number[0]['x0'] < page.width/2, 'empty client area still reserves a left column')
        joined = compact('\n'.join(texts))
        split = joined.find('三、条款与说明')
        require(split >= 0, 'missing terms section')
        body, term_text = joined[:split], joined[split:] if split >= 0 else ''
        # Cross-column text can interleave in page extraction. Table cells provide a second content view.
        content = body + compact(''.join(table_cells)) + compact(''.join(column_texts))
        # PDFs may repeat section captions at page breaks; strip only those captions, never business text.
        term_text = term_text.replace('三、条款与说明', '')
        expected_lines = Counter()
        for s in q['schemes']:
            lines = ([f"贸易条款：{s['trade']}"] if s['trade'].strip() else []) + [line for line in s['terms'].splitlines() if line.strip()]
            expected_lines.update(compact(line) for line in lines)
        if expected.get('common'):
            expected_lines = Counter({line: 1 for line in expected_lines})
        for line, occurrences in expected_lines.items():
            require(term_text.count(line) == occurrences, f'terms {line[:60]!r}: expected {occurrences}, found {term_text.count(line)}')
        if expected.get('common'):
            names = [compact(s['name']) for s in q['schemes'] if s['name']]
            scope = bool(re.search(r'(?:全部|所有|各)(?:报价)?方案', term_text)) or all(name in term_text for name in names)
            require(scope, 'merged terms have no explicit common scope')
        elif len(q['schemes']) > 1:
            # Each original block retains its scope and line order. No partial extraction is required.
            for si, s in enumerate(q['schemes']):
                name = compact(s['name'])
                start = term_text.find(name)
                require(start >= 0, f'missing terms scope {name}')
                if start < 0:
                    continue
                next_names = [term_text.find(compact(other['name']), start+len(name)) for other in q['schemes'] if other['id'] != s['id']]
                ends = [value for value in next_names if value >= 0]
                block = term_text[start:min(ends)] if ends else term_text[start:]
                previous = -1
                for line in ([f"贸易条款：{s['trade']}"] if s['trade'].strip() else []) + [line for line in s['terms'].splitlines() if line.strip()]:
                    pos = block.find(compact(line), previous+1)
                    require(pos >= 0, f'{name}: missing or reordered {line[:45]!r}')
                    previous = max(previous, pos)
                require(not re.search(re.escape(name)+r'/\d+[.、]', block), f'{name}: scheme prefix repeated on every terms row')
        for si, s in enumerate(q['schemes']):
            if len(q['schemes']) > 1:
                start = body.find(compact(s['name']))
                ends = [body.find(compact(other['name']), start+1) for other in q['schemes'] if other['id'] != s['id']]
                ends = [end for end in ends if end >= 0]
                scheme_body = body[start:min(ends)] if ends else body[start:]
                require(start >= 0, f'scheme {si+1}: missing product scope heading')
            else:
                scheme_body = body
            require(scheme_body.count(expected['totals'][si]) == 1, f'scheme {si+1}: total missing, repeated, or assigned to another scheme')
            for p in s['products']:
                for key in ['name', 'model', 'spec', 'price']:
                    for line in p[key].splitlines():
                        require(compact(line) in content, f'scheme {si+1}: missing product {key} {line[:50]!r}')
                require(compact(f"{Decimal(p['quantity']):,f}") in scheme_body, f'scheme {si+1}: changed or reassigned quantity')
                require(compact(p['price']) in scheme_body, f'scheme {si+1}: changed or reassigned price')
                amount = (Decimal(p['quantity']) * Decimal(p['price'])).quantize(Decimal('.01'), rounding=ROUND_HALF_UP)
                require(f'{amount:,.2f}' in scheme_body, f'scheme {si+1}: missing or reassigned line amount {amount}')
            for fee in s['fees']:
                require(compact(fee['name']) in scheme_body and f"{Decimal(fee['amount']):,.2f}" in scheme_body, f'scheme {si+1}: missing or reassigned fee label or value')
            require(f"-{Decimal(s['discount']):,.2f}" in scheme_body, f'scheme {si+1}: changed or reassigned discount')
            independently_calculated = sum((Decimal(p['quantity'])*Decimal(p['price'])).quantize(Decimal('.01'), rounding=ROUND_HALF_UP) for p in s['products']) - Decimal(s['discount']) + sum(Decimal(f['amount']) for f in s['fees'])
            require(f'{independently_calculated:,.2f}' == expected['totals'][si], f'scheme {si+1}: fixture and independent literal expectation disagree')
        for amount in expected['totals']:
            runs = [run for run in numeric_runs if run['text'] == amount]
            require(bool(runs), f'total {amount}: missing large total')
            require(any(re.search(r'(Arial|Helvetica|LiberationSans|DejaVuSans).*Bold', run['font'], re.I) for run in runs), f'total {amount}: not Latin Bold, actual {runs}')
        require(len(numeric_runs) == len(expected['totals']), f'expected {len(expected["totals"])} totals, found {numeric_runs}')
        require('8,250.00' not in body, 'independent schemes incorrectly combined into order total')
        for f in q['extras']:
            if f['type'] == 'image' and f['value']:
                require(compact(f['label']+'：') in body, f'missing global image label {f["label"]}')
            if f['type'] != 'image' and f['value'].strip():
                require(compact(f['label']) in body, f'missing global field label {f["label"]}')
                for line in f['value'].splitlines():
                    require(compact(line) in content, f'missing global field content {line[:45]}')
        for s in q['schemes']:
            for f in s['extras']:
                if f['value'].strip():
                    require(compact(f['label']+'：') in body, f'missing scheme field label {f["label"]}')
                    if f['type'] != 'image':
                        require(compact(f['label']+'：'+f['value']) in content, f'missing scheme field value {f["label"]}')
        for key in ['customer', 'customerContact', 'phone']:
            if q[key]:
                require(compact(q[key]) in content, f'missing customer field {key}')
        if expected.get('emptyCustomer'):
            client_area = body[body.find('一、'):body.find('二、产品报价明细')]
            require(not any(label in client_area for label in ['客户：', '客户联系电话：', '联系人：']), 'empty customer labels were retained')
        if expected.get('unnamed'):
            require('报价方案1' not in joined, 'single unnamed scheme gained a placeholder heading')
        # Preserve business input exactly while avoiding a second system label.
        require(not re.search(r'另收[^\n（）)]{0,8}[）)]\s*[（(]另收', joined), 'duplicate appended 另收 label')
        if expected.get('feeLabels'):
            for label in ['模具费（另收一次）', '样品费（另收）', '另收包装费']:
                start = body.find(label)
                require(start >= 0 and '（另收）' not in body[start+len(label):start+len(label)+5], f'duplicate system label after {label}')
            require('打样费（另收）' in body or bool(re.search(r'(?:固定费用|额外费用|费用)[（(]另收[）)]', body)), 'plain fee lacks separate-charge label or scoped fee heading')
        if expected.get('schemeExtra'):
            extra = expected['schemeExtra']; text = compact(extra['text']); name = compact(extra['scheme'])
            pos = body.find(text)
            require(pos >= 0 and body.count(text) == 1, f'scheme field {text}: missing or duplicated')
            if pos >= 0:
                prefix = body[:pos]
                last_total = max(prefix.rfind(amount) for amount in expected['totals'])
                last_scope = prefix.rfind(name)
                # Extras before the total remain inside the table's named scope. Extras after a total need a new named scope.
                require(last_scope >= 0 and last_scope > last_total, f'{text}: no explicit {name} scope after preceding total')
        require(len(images) >= expected.get('images', 0), f'expected at least {expected.get("images",0)} images, found {len(images)}')
    return {'pages': pages, 'totals': numeric_runs, 'imageCount': len(images), 'errors': errors, 'text': '\n'.join(texts)}


def contact_sheet(folder):
    paths = sorted(folder.glob('page-*.png'), key=lambda p: int(p.stem.split('-')[-1]))
    if not paths:
        return
    tiles = []
    for path in paths:
        with Image.open(path) as source:
            im = source.convert('RGB'); im.thumbnail((350, 490))
        tile = Image.new('RGB', (370, 520), '#eeeeee')
        tile.paste(im, ((370-im.width)//2, 22))
        ImageDraw.Draw(tile).text((8, 4), f'{folder.name} {path.stem}', fill='black')
        tiles.append(tile)
    sheet = Image.new('RGB', (370*min(4, len(tiles)), 520*((len(tiles)+3)//4)), 'white')
    for i, tile in enumerate(tiles):
        sheet.paste(tile, ((i % 4)*370, (i//4)*520))
    sheet.save(folder/'contact.jpg')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path('tmp/pdfs/review-acceptance'))
    parser.add_argument('--renderer', type=Path, default=Path('server/pdf/render.py'))
    parser.add_argument('--render-command', help='stdin JSON CLI command; {target} is replaced without a shell')
    parser.add_argument('--no-render', action='store_true')
    args = parser.parse_args()
    expectations = json.loads((args.root/'expectations.json').read_text())
    initial_hash = digest(args.renderer)
    report = {'renderer': str(args.renderer.resolve()), 'rendererSha256Before': initial_hash, 'rendered': not args.no_render, 'cases': []}
    for expected in expectations:
        name = expected['name']; source = args.root/'inputs'/f'{name}.json'; folder = args.root/name
        folder.mkdir(parents=True, exist_ok=True); target = folder/'quote.pdf'
        case = {'name': name, 'input': str(source), 'pdf': str(target), 'errors': []}
        if not args.no_render:
            for old in folder.glob('page-*.png'):
                old.unlink()
            command = [piece.replace('{target}', str(target)) for piece in shlex.split(args.render_command)] if args.render_command else [sys.executable, str(args.renderer), str(target)]
            try:
                run = subprocess.run(command, input=source.read_text(), text=True, capture_output=True, timeout=60)
                if run.returncode:
                    case['errors'].append('render failed: '+run.stderr.strip())
                else:
                    try:
                        case['manifest'] = json.loads(run.stdout)
                    except ValueError:
                        case['errors'].append('renderer returned invalid manifest')
            except (subprocess.TimeoutExpired, OSError) as exc:
                case['errors'].append(f'render command failed: {exc}')
        if not case['errors']:
            try:
                result = inspect(source, expected, target)
                (folder/'text.txt').write_text(result.pop('text'))
                case.update(result)
                case['pdfSha256'] = digest(target)
                if case.get('manifest') and (case['manifest'].get('sha256') != case['pdfSha256'] or case['manifest'].get('pageCount') != len(case['pages'])):
                    case['errors'].append('renderer manifest hash/page count disagrees with actual PDF')
                contact_sheet(folder)
            except Exception as exc:
                case['errors'].append(f'inspection exception: {type(exc).__name__}: {exc}')
        case['passed'] = not case['errors']; report['cases'].append(case)
        print(name, 'PASS' if case['passed'] else 'FAIL', f'({len(case["errors"])} findings)')
        for error in case['errors']:
            print('  '+error)
    report['rendererSha256After'] = digest(args.renderer)
    report['rendererChangedDuringRun'] = initial_hash != report['rendererSha256After']
    report['passed'] = not report['rendererChangedDuringRun'] and all(case['passed'] for case in report['cases'])
    (args.root/'results.json').write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print('RESULT', 'PASS' if report['passed'] else 'FAIL', 'renderer SHA-256', report['rendererSha256After'])
    sys.exit(0 if report['passed'] else 1)


if __name__ == '__main__':
    main()

import json,re,sys
from pathlib import Path
from pypdf import PdfReader
import pypdfium2 as pdfium
root=Path(sys.argv[1]);records=json.loads((root/'release-records.json').read_text());results=[]
norm=lambda s:re.sub(r'\s+','',s)
for record in records:
    q=record['quote'];expected=record['expected'];pdf=record['result'];reader=PdfReader(record['file']);texts=[p.extract_text() for p in reader.pages];joined=norm('\n'.join(texts));errors=[]
    if len(reader.pages)!=pdf['pageCount']:errors.append('page count differs')
    for index,text in enumerate(texts,1):
        if norm(f'第 {index} / {len(texts)} 页') not in norm(text):errors.append(f'page {index} numbering missing')
        if norm(f"修订 {q['revision']}") not in norm(text):errors.append(f'page {index} revision missing')
        w,h=float(reader.pages[index-1].mediabox.width),float(reader.pages[index-1].mediabox.height)
        if (w>h)!=(expected['paper']=='landscape'):errors.append(f'page {index} paper mismatch')
    content_tokens=expected['tokens']+[q['date'],q['currency']]+[v for v in q['company'].values() if isinstance(v,str) and v.strip()]
    for scheme in q['schemes']:
        content_tokens += [scheme['name'],scheme['trade']]
        if q['mode']!='unit':content_tokens += [f['name'] for f in scheme['fees']]
    document=pdfium.PdfDocument(record['file'])
    for index in range(len(document)):
        page=document[index];tp=page.get_textpage();width,height=page.get_size();outside=[]
        for ci in range(tp.count_chars()):
            if not tp.get_text_range(ci,1).strip():continue
            left,bottom,right,top=tp.get_charbox(ci)
            if left<0 or right>width+.5 or bottom<0 or top>height+.5:outside.append(ci)
        if outside:errors.append(f'page {index+1} text outside paper: {len(outside)} chars')
        body=re.sub(r'QA-RELEASE-\d+\|(?:USD|CNY|EUR|VND)\|修订\d+第\d+/\d+页','',norm(texts[index]))
        if not body:errors.append(f'page {index+1} contains only footer')
        tp.close();page.close()
    document.close()
    for token in content_tokens:
        if not token.strip():continue
        if norm(token) not in joined:errors.append(f'content missing: {token[:120]}')
    for token in expected['hidden']:
        if norm(token) in joined:errors.append(f'hidden content exposed: {token}')
    actual_totals=re.findall(r'(?:本方案合计|报价合计)(-?[\d,]+(?:\.\d+)?)(USD|CNY|EUR|VND)',joined)
    expected_totals=[(t['total'],q['currency']) for t in expected['totals'] if t['total'] is not None]
    if actual_totals!=expected_totals:errors.append(f'total sequence differs: {actual_totals} != {expected_totals}')
    for total in expected['totals']:
        if total['total'] is not None and norm(total['total']+' '+q['currency']) not in joined:errors.append(f"total missing: {total['total']}")
        for amount in total['lineAmounts']:
            if amount is not None and norm(amount) not in joined:errors.append(f'line amount missing: {amount}')
    if q['mode']=='unit' and ('报价合计' in joined or '本方案合计' in joined):errors.append('unit quote incorrectly shows total')
    (root/(q['id']+'-text.txt')).write_text('\n\n'.join(texts))
    results.append({'id':q['id'],'pages':len(texts),'status':'failed' if errors else 'passed','errors':errors})
(root/'release-content-results.json').write_text(json.dumps(results,ensure_ascii=False,indent=2));print(json.dumps({'quotes':len(results),'pages':sum(r['pages'] for r in results),'failed':[r for r in results if r['status']=='failed']},ensure_ascii=False));sys.exit(any(r['status']=='failed' for r in results))

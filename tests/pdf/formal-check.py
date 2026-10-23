"""Database-free formal PDF regression tests."""
import copy,importlib.util,json,os,subprocess,sys,tempfile,unittest
from pathlib import Path
from pypdf import PdfReader
spec=importlib.util.spec_from_file_location('renderer','server/pdf/render.py');r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
class FormalTests(unittest.TestCase):
    def test_tier_totals_and_labels_in_both_layouts(self):
        for layout in ('formal','dongming'):
            for language in ('zh','vi'):
                q=self.fixture('quotation');q['template']['layout']=layout;q['_language']=language
                s=q['schemes'][0];p=copy.deepcopy(s['products'][0]);p.update(quantity='5000',price='0.35',quoteOnly=False)
                tier=copy.deepcopy(p);tier.update(quantity='10000',price='0.32',quoteOnly=True)
                s.update(products=[p,tier],fees=[],discount='',showQuantityTotal=True)
                text=''.join(self.render(q))
                self.assertIn('3,200.00',text);self.assertIn('1,750.00',text);self.assertNotIn('4,950.00',text);self.assertNotIn('15,000',text)
                self.assertIn('Giá theo bậc' if language=='vi' else '阶梯价',text)
    def test_quotation_source_has_one_tier_and_correct_formal_totals(self):
        q=self.fixture('quotation')
        text=''.join(self.render(q))
        self.assertEqual(text.count('阶梯价'),1)
        self.assertNotIn('Tier price',text)
        for value in ('8,000','3,610.00','100.00','3,710.00'):self.assertIn(value,text)
        self.assertNotIn('1,960.00',text)
        self.assertLess(text.index('1,750.00'),text.index('阶梯价'))
        self.assertLess(text.index('阶梯价'),text.index('3,200.00'))
    def test_dongming_quantity_digits_stay_together(self):
        q=self.fixture('quotation');q['template']['layout']='dongming'
        text=''.join(self.render(q));self.assertIn('10,000',text);self.assertNotIn('10,00\n0',text)
    def test_quantity_fit_leaves_fitting_cells_unchanged(self):
        cell=r.paragraph('5,000',10,latin=True);before=copy.deepcopy(cell.__dict__)
        self.assertIs(r.fit_quantity(cell,'5,000',100),cell)
        self.assertEqual(cell.style.fontSize,before['style'].fontSize)
        self.assertEqual([f.fontSize for f in cell.frags],[f.fontSize for f in before['frags']])
        r.fit_quantity(cell,'5,000',20)
        self.assertLess(cell.style.fontSize,before['style'].fontSize)
        self.assertLessEqual(r.pdfmetrics.stringWidth('5,000','latin',cell.style.fontSize),20)
    def test_preview_resolution_does_not_change_pdf(self):
        q=self.fixture('proforma')
        with tempfile.TemporaryDirectory() as tmp:
            outputs=[]
            for scale in ('1.5','3'):
                p=Path(tmp)/scale/'quote.pdf'
                result=subprocess.run([sys.executable,'server/pdf/render.py',str(p)],input=json.dumps(q),text=True,capture_output=True,check=True,env=dict(os.environ,QUOTE_PREVIEW_SCALE=scale))
                outputs.append((p.read_bytes(),json.loads(result.stdout)['pages'][0]))
            self.assertEqual(outputs[0][0],outputs[1][0])
            self.assertEqual(outputs[1][1]['width'],1786)
            self.assertEqual(outputs[0][1]['width'],893)

    def test_words(self):
        cases=[('1750','USD','SAY US DOLLARS ONE THOUSAND SEVEN HUNDRED AND FIFTY ONLY.'),('0','CNY','SAY CHINESE YUAN ZERO ONLY.'),('1.05','EUR','SAY EUROS ONE AND CENTS FIVE ONLY.'),('12.5','VND','SAY VIETNAMESE DONG THIRTEEN ONLY.'),('999.995','USD','SAY US DOLLARS ONE THOUSAND ONLY.'),('1000001','USD','SAY US DOLLARS ONE MILLION AND ONE ONLY.')]
        for amount,currency,expected in cases:self.assertEqual(r.amount_in_words(amount,currency),expected)
        for amount in ('-1','NaN','Infinity'):
            with self.assertRaises(ValueError):r.amount_in_words(amount,'USD')
    def fixture(self,name):
        q=json.loads(Path('design/formal/'+name+'.json').read_text());q['template']['layout']='formal';return q
    def render(self,q,env=None):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'quote.pdf'
            subprocess.run([sys.executable,'server/pdf/render.py',str(p)],input=json.dumps(q),text=True,capture_output=True,check=True,env=env)
            return [page.extract_text() for page in PdfReader(p).pages]
    def test_packing_uses_supplied_totals_and_no_money(self):
        q=self.fixture('packing');q['_packing']['totals']['cartons']='12345'
        text=''.join(self.render(q));self.assertIn('12,345',text)
        for forbidden in ('USD','3,710','AMOUNT','UNIT PRICE','SAY '):self.assertNotIn(forbidden,text)
    def test_repeated_header_and_unsplit_rows(self):
        q=self.fixture('proforma');product=q['schemes'][0]['products'][0]
        q['schemes'][0]['products']=[dict(copy.deepcopy(product),name=f'ITEM-{i:03d}',model=f'MODEL-{i:03d}') for i in range(35)]
        pages=self.render(q);self.assertGreater(len(pages),1)
        for i in range(35):
            matches=[p for p in pages if f'ITEM-{i:03d}' in p];self.assertEqual(len(matches),1);self.assertIn(f'MODEL-{i:03d}',matches[0]);self.assertIn('UNIT PRICE',matches[0])
        self.assertIn('REMARKS',pages[-1]);self.assertIn('Signature',pages[-1])
    def test_optional_font_fallback_and_no_image_column(self):
        q=self.fixture('proforma')
        for p in q['schemes'][0]['products']:p['image']=''
        env=dict(os.environ,QUOTE_FONT_ZH_SERIF='/missing/songti.ttc',QUOTE_FONT_LATIN_SERIF='/missing/times.ttf')
        text=''.join(self.render(q,env));self.assertIn('SAY US DOLLARS',text);self.assertNotIn('PHOTO',text);self.assertNotIn('—',text)
    def test_accent_only_changes_two_tokens(self):
        q=self.fixture('commercial');original=r.formal_colors(q);q['template']['accent']='#123456';changed=r.formal_colors(q)
        self.assertEqual({k for k in changed if changed[k]!=original[k]},{'navy','doc-qt'})
    def test_formal_line_breaks_and_tracking(self):
        text='产品应符合双方确认的规格、样品及质量要求。乙方应在收货后7个工作日内检查数量、型号、包装及明显外观问题；隐蔽质量问题应在发现后及时书面通知（并提供合理证据）。'
        for width in (40,57,91,141,230):
            paragraph=r.formal_p(text,7.5);paragraph.wrap(width,10000)
            lines=[''.join(g[0] for g in line) for line in paragraph.lines]
            self.assertEqual(''.join(lines),text)
            for line in lines:
                self.assertNotIn(line[0],'，。、；：？！）】》')
                self.assertNotIn(line[-1],'（【《')
            for line in paragraph.lines:self.assertLessEqual(paragraph.measure(line),width+.01)
        title=r.formal_p('形式发票',22.5,serif=True,tracking=22.5*.18)
        self.assertAlmostEqual(r.FormalText.measure(title.glyphs()),r.pdfmetrics.stringWidth('形式发票','zh_serif',22.5)+3*22.5*.18)
    def test_translated_formal_keeps_chinese_brand_and_bank_panels(self):
        q=self.fixture('proforma');q['_language']='vi';q['_companyZh']=copy.deepcopy(q['company'])
        q['_companyZh']['name']='测试玻璃公司';q['company']['name']='Công ty Thủy tinh Mẫu'
        q['doc']['bank']={'beneficiary':'Test Company','account':'12345678','bank':'Test Bank','swift':'TESTCN','bankAddress':'Test Address'}
        text=''.join(self.render(q));self.assertIn('测试玻璃公司',text);self.assertIn('CÔNG TY THỦY TINH MẪU',text)
        self.assertIn('12345678',text);self.assertIn('BENEFICIARY BANK',text);self.assertIn('REMARKS',text)
    def test_vietnamese_titles_and_currency_headers_fit_one_line(self):
        for kind in ('quotation','proforma','commercial','packing'):
            text=r.MODERN_TITLES[kind][2]
            for width in (195,170):
                title,actual_width=r.formal_title_vi(text,width,r.HexColor('#14213d'))
                title.wrap(actual_width,1000)
                self.assertEqual(len(title.lines),1)
                self.assertGreaterEqual(min(run[2] for run in title.runs),15)
        for language in ('zh','vi'):
            previous=r.LANGUAGE;r.LANGUAGE=language
            try:
                for currency in ('USD','CNY','EUR','VND'):
                    for label,en,width in [('单价','UNIT PRICE',52),('金额','AMOUNT',62)]:
                        header=r.formal_label(label,stack=True,english=en+' '+currency,width=width)
                        header.wrap(width,1000)
                        self.assertEqual(len(header.lines),2)
                        self.assertEqual(''.join(ch[0] for ch in header.lines[1]),en+' '+currency)
            finally:r.LANGUAGE=previous

    def test_seals_only_on_shipping_documents_and_contract(self):
        for kind in ('quotation','proforma','commercial','packing','contract'):
            text=''.join(self.render(self.fixture(kind)))
            if kind in ('quotation','proforma'):
                self.assertNotIn('COMPANY',text)
                self.assertIn('Signature',text)
            else:self.assertIn('盖章处',text)

    def test_contract_clauses_unchanged(self):
        q=self.fixture('contract');formal=''.join(self.render(q));q['template'].pop('layout');old=''.join(self.render(q))
        # Compare every fixed clause paragraph, independent of line wrapping and column order.
        import ast,re
        tree=ast.parse(Path('server/pdf/render.py').read_text())
        normalize=lambda x:re.sub(r'\s+','',x)
        for node in ast.walk(tree):
            if isinstance(node,ast.FunctionDef) and node.name=='render_contract':
                for value in ast.walk(node):
                    if isinstance(value,ast.Constant) and isinstance(value.value,str) and len(value.value)>90:
                        if normalize(value.value) in normalize(old):self.assertIn(normalize(value.value),normalize(formal))
if __name__=='__main__':unittest.main()

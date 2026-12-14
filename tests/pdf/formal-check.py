"""Database-free formal PDF regression tests."""
import copy,importlib.util,json,os,subprocess,sys,tempfile,unittest
from io import BytesIO
from unittest.mock import patch
from pathlib import Path
from pypdf import PdfReader
spec=importlib.util.spec_from_file_location('renderer','server/pdf/render.py');r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
class FormalTests(unittest.TestCase):
    def test_zalo_in_all_five_documents_for_both_layouts(self):
        for layout in ('formal','dongming'):
            for kind in ('quotation','proforma','contract','commercial','packing'):
                q=self.fixture(kind);q['template']['layout']=layout
                q['company']['zalo']='+84 14783184703'
                text=''.join(self.render(q))
                self.assertIn('Zalo',text);self.assertIn('+84 14783184703',text)
                q['company']['zalo']=''
                self.assertNotIn('Zalo',''.join(self.render(q)))

    def test_whatsapp_is_optional_in_all_formal_languages(self):
        for language in ('zh','vi','en','es','de','fr'):
            with self.subTest(language=language):
                q=self.fixture('quotation');q['_language']=language
                q['company']['zalo']='+84 14783184703'
                default=self.render_pdf(q)
                self.assertNotIn('WhatsApp',''.join(self.pdf_text(default)))
                q['company']['whatsapp']=''
                self.assertEqual(self.render_pdf(q),default)
                q['company']['whatsapp']='+86 181 2785 8418'
                text=' '.join(''.join(self.render(q)).split())
                self.assertIn('WhatsApp +86 181 2785 8418',text)
                self.assertIn('Zalo +84 14783184703',text)

    def test_hide_total_only_affects_formal_quotation(self):
        q=self.fixture('quotation');q['_language']='en'
        s=q['schemes'][0]
        default=self.render_pdf(q)
        text=''.join(self.pdf_text(default))
        for label in ('Total 18,000','Subtotal 6,810.00','Quotation total USD 6,910.00'):
            self.assertIn(label,text)
        s['hideTotal']=False
        self.assertEqual(self.render_pdf(q),default)
        s['hideTotal']=True
        text=''.join(self.render(q))
        for value in ('1,750.00','3,200.00'):
            self.assertIn(value,text)
        for value in ('Total','Subtotal','Quotation total','18,000','6,810.00','6,910.00'):
            self.assertNotIn(value,text)

        for kind,layout in (('proforma','formal'),('quotation','dongming')):
            with self.subTest(kind=kind,layout=layout):
                other=self.fixture(kind);other['template']['layout']=layout
                default=self.render_pdf(other)
                other['schemes'][0]['hideTotal']=True
                self.assertEqual(self.render_pdf(other),default)

    def test_english_pv_quotation_is_one_page(self):
        q=json.loads(Path('design/formal/quotation-pv-en.json').read_text())
        pages=self.render(q)
        self.assertEqual(len(pages),1)
        text=''.join(pages[0].split())
        for value in ('WhatsApp+8618127858418','JAM66D50-645/GB','LR8-66HGD-620M','1,008pcs','1,044pcs',
                      '56.76','55.18','57,214.08','57,607.92','Packing','Power','UnitPrice/W'):
            self.assertIn(value,text)
        for term in q['sharedTerms']:
            self.assertIn(''.join(term['text'].split()),text)
        self.assertNotIn('114,822.00',text)

    def test_dongming_product_columns_and_charges(self):
        for kind in ('quotation','proforma','commercial'):
            q=self.fixture(kind);q['template']['layout']='dongming';s=q['schemes'][0]
            s.update(freight='300.00',insurance='20.00')
            s['productColumns']=[{'key':k,'label':k} for k in ('index','name','model','quantity','price','amount')]+[{'key':'custom-color','label':'COLOR','type':'select','options':[{'code':'clear','label':'Transparent'}]}]
            for p in s['products']:p['extras']=[{'id':'color','columnKey':'custom-color','label':'COLOR','type':'select','value':'clear','options':[{'code':'clear','label':'Transparent'}]}]
            text=''.join(self.render(q))
            for value in ('300.00','20.00','7,230.00' if kind=='quotation' else '4,030.00','COLOR','Transparent','WB-500'):
                # Font metrics can wrap a cell's word; preserve the full text check.
                self.assertIn(value,''.join(text.splitlines()))

    def test_formal_widths_fit_short_specs_and_keep_compact_columns_narrow(self):
        q=self.fixture('proforma');s=q['schemes'][0]
        cols=[('index','序号',28),('image','图片',40),('name','品名',90),('model','型号',60),('spec','规格与配件',85),('hs','HS 编码',65),('quantity','数量',60),('price','单价',62),('amount','金额',72)]
        widths=r.formal_product_widths(cols,s['products'],{},lambda p,k:'',q['currency'],523)
        sizes=dict(zip([c[0] for c in cols],widths))
        self.assertAlmostEqual(sum(widths),523)
        needed=r.FormalText.measure(r.formal_p('500 ml · 银色铝盖',8.25).glyphs())+9
        self.assertGreaterEqual(sizes['spec'],needed)
        self.assertGreater(sizes['spec'],sizes['hs'])
        self.assertLess(sizes['price'],65)

    def test_quote_only_totals_and_labels_in_both_layouts(self):
        for layout in ('formal','dongming'):
            for language in ('zh','vi'):
                q=self.fixture('quotation');q['template']['layout']=layout;q['_language']=language
                s=q['schemes'][0];p=copy.deepcopy(s['products'][0]);p.update(quantity='5000',price='0.35',quoteOnly=False)
                tier=copy.deepcopy(p);tier.update(quantity='10000',price='0.32',quoteOnly=True)
                s.update(products=[p,tier],fees=[],discount='',showQuantityTotal=True)
                text=''.join(self.render(q))
                self.assertIn('3,200.00',text);self.assertIn('1,750.00',text);self.assertIn('4,950.00',text);self.assertIn('15,000',text)
                self.assertNotIn('Giá theo bậc',text);self.assertNotIn('阶梯价',text)
                for product in s['products']:product['quoteOnly']=True
                self.assertEqual(''.join(self.render(q)),text)
    def test_quotation_source_includes_all_products_in_formal_totals(self):
        q=self.fixture('quotation')
        text=''.join(self.render(q))
        self.assertNotIn('阶梯价',text)
        self.assertNotIn('Tier price',text)
        for value in ('18,000','6,810.00','100.00','6,910.00'):self.assertIn(value,text)
        self.assertNotIn('1,960.00',text)
        self.assertLess(text.index('1,750.00'),text.index('3,200.00'))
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

    def test_order_columns_charges_and_quotation_parties(self):
        for kind in ('quotation','proforma','commercial'):
            for language in ('zh','vi'):
                q=self.fixture(kind);q['_language']=language;q['company']['zalo']='+84 14783184703'
                s=q['schemes'][0];s.update(freight='300.00',insurance='20.00')
                s['productColumns']=[{'key':k,'label':k} for k in ('index','name','model','quantity','price','amount')]+[{'key':'custom-color','label':'COLOR','type':'select','options':[{'code':'clear','label':'Transparent'}]},{'key':'custom-empty','label':'EMPTY','type':'text'}]
                for p in s['products']:p['extras']=[{'id':'color','columnKey':'custom-color','label':'COLOR','type':'select','value':'clear','options':[{'code':'clear','label':'Transparent'}]}]
                text=''.join(self.render(q))
                for value in ('300.00','20.00','7,230.00' if kind=='quotation' else '4,030.00','Zalo','+84 14783184703','COLOR','Transparent'):self.assertIn(value,text)
                self.assertNotIn('EMPTY',text)
                if kind=='quotation':
                    self.assertNotIn('交易条件',text);self.assertNotIn('Điều kiện giao dịch',text);self.assertNotIn('TRANSACTION TERMS',text);self.assertNotIn('Signature',text);self.assertNotIn('签字',text)
                    self.assertIn('VIETNAM CONTACT',text)
                else:self.assertNotIn('VIETNAM CONTACT',text)

    def test_custom_types_order_empty_columns_and_optional_charges(self):
        q=self.fixture('proforma');s=q['schemes'][0]
        cols=[{'key':'index','label':'序号'},{'key':'name','label':'品名'},{'key':'model','label':'型号'}]
        for key,kind,value in [('note','text','NOTE-VALUE'),('count','number','42'),('date','date','2026-10-23'),('photo','image',s['products'][0]['image'])]:
            cols.append({'key':key,'label':key.upper(),'type':kind})
            for p in s['products']:p['extras'].append({'id':key,'columnKey':key,'label':key.upper(),'type':kind,'value':value})
        s['productColumns']=cols;s.update(freight='',insurance='0')
        text=''.join(self.render(q))
        self.assertLess(text.index('NOTE'),text.index('COUNT'));self.assertLess(text.index('COUNT'),text.index('DATE',text.index('COUNT')))
        for value in ('NOTE-VALUE','42','2026-10-23','PHOTO','Insurance'):self.assertIn(value,text)
        self.assertNotIn('Freight',text)
        for p in s['products']:
            for f in p['extras']:f['value']=''
        text=''.join(self.render(q))
        for value in ('NOTE','COUNT','PHOTO'):self.assertNotIn(value,text)

    def test_words(self):
        cases=[('1750','USD','SAY US DOLLARS ONE THOUSAND SEVEN HUNDRED AND FIFTY ONLY.'),('0','CNY','SAY CHINESE YUAN ZERO ONLY.'),('1.05','EUR','SAY EUROS ONE AND CENTS FIVE ONLY.'),('12.5','VND','SAY VIETNAMESE DONG THIRTEEN ONLY.'),('999.995','USD','SAY US DOLLARS ONE THOUSAND ONLY.'),('1000001','USD','SAY US DOLLARS ONE MILLION AND ONE ONLY.')]
        for amount,currency,expected in cases:self.assertEqual(r.amount_in_words(amount,currency),expected)
        for amount in ('-1','NaN','Infinity'):
            with self.assertRaises(ValueError):r.amount_in_words(amount,'USD')
    def fixture(self,name):
        q=json.loads(Path('design/formal/'+name+'.json').read_text());q['template']['layout']='formal';return q
    def render_pdf(self,q,env=None):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp)/'quote.pdf'
            # Reuse loaded fonts unless this case changes the renderer's environment.
            if env is None:
                with patch.dict(vars(r)):  # Restore the renderer's language and layout after each sample.
                    r.render(copy.deepcopy(q),p)
            else:
                subprocess.run([sys.executable,'server/pdf/render.py',str(p)],input=json.dumps(q),text=True,capture_output=True,check=True,env=env)
            return p.read_bytes()
    def pdf_text(self,pdf):
        return [page.extract_text() for page in PdfReader(BytesIO(pdf)).pages]
    def render(self,q,env=None):
        return self.pdf_text(self.render_pdf(q,env))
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
                (self.assertNotIn if kind=='quotation' else self.assertIn)('Signature',text)
            else:self.assertIn('盖章处',text)

    def test_quotation_falls_back_to_seller_panel_when_partner_empty(self):
        for language,seller_marker,port_marker in (('zh','卖方','起运地：上海港'),('en','Seller','From: Shanghai')):
            q=self.fixture('quotation');q['_language']=language
            q['company']['partner']='';q['company']['partnerAddress']=''
            q['doc']['loadingPlace']='上海港' if language=='zh' else 'Shanghai'
            text=''.join(self.render(q))
            self.assertIn(seller_marker,text)
            self.assertIn(port_marker,text)
            self.assertNotIn('VIETNAM CONTACT',text)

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

#!/usr/bin/env python3
"""Chinese application renderer, adapted from dongming-blue-1.2.0 visual contract.
Input: current app quote JSON on stdin. No currency conversion or translation.
"""
import base64, hashlib, io, json, os, re, sys
from pathlib import Path
from decimal import Decimal, ROUND_HALF_UP
from xml.sax.saxutils import escape
from PIL import Image as PILImage, ImageOps
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.colors import HexColor, white
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.enums import TA_LEFT, TA_RIGHT, TA_CENTER
from reportlab.platypus import BaseDocTemplate, Frame, PageTemplate, Paragraph, Table, TableStyle, Spacer, Image, Flowable, KeepTogether
from reportlab.lib.pagesizes import A4, landscape
from reportlab.pdfgen.canvas import Canvas
from pypdf import PdfReader
import pypdfium2 as pdfium

STYLE = json.loads(Path(__file__).with_name('style-reference.json').read_text())
for key, f in STYLE['fonts'].items():
    path = os.environ.get('QUOTE_FONT_' + key.upper(), f['path'])
    if not Path(path).is_file(): raise ValueError('缺少报价字体，请配置 QUOTE_FONT_' + key.upper())
    pdfmetrics.registerFont(TTFont(key, path))
INK, BLUE, PALE, LINE, RED = [HexColor(STYLE['colors'][k]) for k in ('ink','blue','pale','line','red')]
DEFAULT_COLUMNS = [dict(key=k,label=v) for k,v in [('index','序号'),('name','产品名称'),('image','产品图片'),('model','产品型号'),('spec','规格与配件'),('quantity','数量'),('price','单价'),('amount','金额')]]
IMAGE_CACHE = {}
MODULES=['公司抬头','客户与报价信息','产品报价方案','条款与说明','页脚']
FONT_SCALE=IMAGE_SCALE=1
LAYOUT='dongming'
HEADER_TEXT=white
HEADER_FILL=BLUE
LANGUAGE='zh'
DOC=None
MODERN=False
# Trade documents reuse the quotation layout; only these blocks differ.
DOC_TITLES={'quotation':('报 价 单','Q U O T A T I O N','Bảng báo giá'),'proforma':('形 式 发 票','P R O F O R M A\u00a0\u00a0\u00a0I N V O I C E','Hóa đơn chiếu lệ'),
 'commercial':('商 业 发 票','C O M M E R C I A L\u00a0\u00a0\u00a0I N V O I C E','Hóa đơn thương mại'),
 'packing':('装 箱 单','P A C K I N G\u00a0\u00a0\u00a0L I S T','Phiếu đóng gói')}
DOC_HEADINGS={'quotation':('客户与贸易信息','产品报价明细','条款与说明'),'proforma':('买方与交易信息','产品明细','付款与备注'),'commercial':('收货人与发票信息','产品明细','付款与备注'),'packing':('收货人与装运信息','装箱明细','备注')}
REGISTRATION_LABELS={'dongming':'统一社会信用代码：','huawang':'企业注册号：'}
VI_LABELS={
 '形 式 发 票':'HÓA ĐƠN CHIẾU LỆ','买方与交易信息':'Thông tin bên mua và giao dịch','产品明细':'Chi tiết sản phẩm','付款与备注':'Thanh toán và ghi chú',
 '统一社会信用代码：':'Mã số doanh nghiệp: ','企业注册号：':'Mã số doanh nghiệp: ','买方':'Bên mua','买方地址':'Địa chỉ bên mua','税号/注册号':'Mã số thuế / Mã số doanh nghiệp',
 'PI 编号':'Số PI','单据日期':'Ngày lập','有效期至':'Hiệu lực đến','贸易术语':'Điều kiện thương mại','交货期':'Thời gian giao hàng','订单合计':'Tổng cộng',
 '收款银行信息':'Thông tin tài khoản nhận tiền','收款人':'Người thụ hưởng','银行账号':'Số tài khoản','开户银行':'Ngân hàng','银行地址':'Địa chỉ ngân hàng',
 '备注':'Ghi chú','卖方签章':'Bên bán ký tên, đóng dấu','日期：':'Ngày: ',
 '电话':'Điện thoại','付款方式':'Phương thức thanh toán','地址':'Địa chỉ',
 '交易条件':'Điều kiện giao dịch','附加说明':'Ghi chú bổ sung','小计':'Tạm tính','折扣':'Giảm giá','图片':'Hình ảnh','HS 编码':'Mã HS','型号':'Mã sản phẩm','参数':'Thông số',
 '单价':'Đơn giá','金额':'Thành tiền','纸箱尺寸':'Kích thước thùng','买方确认':'Bên mua xác nhận','卖方':'Bên bán','签字 / 盖章':'Ký tên / đóng dấu','箱':'thùng',
 '体积':'Thể tích','单据信息':'Thông tin chứng từ','合同号':'Số hợp đồng','发货人':'Người gửi hàng','毛重':'Tổng trọng lượng','净重':'Trọng lượng tịnh','装箱合计':'Tổng đóng gói','编号':'Số','日期':'Ngày',
 '商 业 发 票':'HÓA ĐƠN THƯƠNG MẠI','装 箱 单':'PHIẾU ĐÓNG GÓI','收货人与发票信息':'Thông tin người nhận hàng và hóa đơn','收货人与装运信息':'Thông tin người nhận hàng và vận chuyển','装箱明细':'Chi tiết đóng gói',
 '收货人':'Người nhận hàng','收货人地址':'Địa chỉ người nhận hàng','发票号':'Số hóa đơn','合同号/PI 号':'Số hợp đồng / PI','原产地':'Xuất xứ','装箱单号':'Số phiếu đóng gói',
 '运输信息':'Thông tin vận chuyển','运输方式':'Phương thức vận chuyển','起运地':'Nơi đi','目的地':'Nơi đến','车牌号/船名航次':'Biển số xe / Tên tàu, chuyến','发货日期':'Ngày giao hàng','唛头':'Ký mã hiệu',
 '序号':'STT','数量':'Số lượng','品名':'Tên hàng','型号/规格':'Mã hàng / Quy cách','包装':'Đóng gói','每箱数量':'Số lượng mỗi thùng','箱数':'Số thùng','净重(KG)':'Trọng lượng tịnh (KG)','毛重(KG)':'Tổng trọng lượng (KG)','体积(CBM)':'Thể tích (CBM)','合计':'Tổng cộng','发货人签章':'Người gửi hàng ký tên, đóng dấu',
 '报 价 单':'BẢNG BÁO GIÁ','报价单 / QUOTATION':'BẢNG BÁO GIÁ / QUOTATION','越南业务联系方':'Đầu mối liên hệ tại Việt Nam',
 '客户与贸易信息':'Thông tin khách hàng và thương mại','产品报价明细':'Chi tiết báo giá','条款与说明':'Điều khoản và ghi chú',
 '地址：':'Địa chỉ: ','联系人：':'Liên hệ: ','电话：':'Điện thoại: ','电子邮箱：':'Email: ',
 '客户':'Khách hàng','联系人':'Liên hệ','客户联系电话':'Điện thoại khách hàng','报价方式':'Điều kiện thương mại','报价编号':'Số báo giá','报价日期':'Ngày báo giá','币种':'Tiền tệ',
 '贸易条款：':'Điều kiện thương mại: ','报价方案':'Phương án báo giá','单位':'Đơn vị','产品型号':'Mã sản phẩm',
 '详见本产品下方明细':'Xem chi tiết bên dưới sản phẩm','规格与配件':'Quy cách và phụ kiện','补充信息':'Thông tin bổ sung',
 '产品':'Sản phẩm','（续）':' (tiếp)','（本产品明细续）':'(Chi tiết sản phẩm tiếp theo)','本方案':'Phương án này',
 '固定费用：':'Phí cố định: ','固定费用（另收）：':'Phí cố định (tính riêng): ','本款合计':'Tổng cộng','共同条款':'Điều khoản chung','折扣金额':'Giảm giá','本方案合计':'Tổng phương án','报价合计':'Tổng báo giá',
 '共同条款（适用于：':'Điều khoản chung (áp dụng cho: ',' 个报价方案（名称见本块标题）':' (tên xem tại tiêu đề)', '适用于第 ':'Áp dụng cho phương án ',
}
# A Latin phrase (letters, digits, spaces, light punctuation and escaped entities) with at least one Vietnamese letter.
_LATIN_RUN=r'[A-Za-z0-9\u00c0-\u024f\u1e00-\u1eff .,()/&;\-]*'
VIETNAMESE_WORD=re.compile(_LATIN_RUN+r'[\u00c0-\u024f\u1e00-\u1eff]'+_LATIN_RUN)
def localized_label(text):return VI_LABELS.get(text,text) if LANGUAGE=='vi' else text

def visible(field):return field.get('showInPdf') is not False

def field_text(field):
    value=field['value']
    if field['type']!='select' or not value.strip():return value
    options=field.get('options')
    if not isinstance(options,list) or not options:raise ValueError('下拉字段缺少选项快照：'+field['label'])
    labels={}
    for option in options:
        if not isinstance(option,dict) or not isinstance(option.get('code'),str) or not option['code'].strip() or not isinstance(option.get('label'),str) or not option['label'].strip():raise ValueError('下拉选项快照无效：'+field['label'])
        if option['code'] in labels:raise ValueError('下拉选项 code 重复：'+field['label'])
        labels[option['code']]=option['label']
    if value not in labels:raise ValueError('下拉字段的值不在选项快照中：'+field['label'])
    return labels[value]

def validate_select_fields(quote):
    fields=list(quote['extras'])
    for scheme in quote['schemes']:
        fields.extend(scheme['extras'])
        columns={c['key']:c for c in scheme.get('productColumns',[])}
        for product in scheme['products']:
            fields.extend(product['extras'])
            for field in product['extras']:
                column=columns.get(field.get('columnKey'))
                if column and column.get('type')=='select' and field['value'].strip() and field['type']!='select':raise ValueError('下拉产品字段类型与列不一致：'+field['label'])
    for field in fields:
        if field['type']=='select':field_text(field)

def layout_settings(template,schemes):
    layout=template.get('layout','dongming')
    if layout not in ('dongming','standard'):raise ValueError('不支持的模板布局')
    options=template.get('layoutOptions',{})
    if not isinstance(options,dict) or set(options)-{'fontSize','margin','imageSize','columnWidths'}:raise ValueError('模板版式选项无效')
    choices={'fontSize':('compact','standard','large'),'margin':('compact','standard','wide'),'imageSize':('small','medium')}
    defaults={'fontSize':'standard','margin':'standard','imageSize':'medium'}
    for key,values in choices.items():
        if options.get(key,defaults[key]) not in values:raise ValueError('模板选项 '+key+' 无效')
    weights=options.get('columnWidths',{})
    keys={c['key'] for s in schemes for c in (s.get('productColumns') or DEFAULT_COLUMNS)}|{'model'}
    if not isinstance(weights,dict) or len(weights)>60:raise ValueError('列宽权重无效')
    for key,value in weights.items():
        if key not in keys or isinstance(value,bool) or not isinstance(value,(int,float)) or not .25<=value<=8:raise ValueError('列宽权重应为现有列的 0.25 到 8 的有限数值')
    sections=template.get('sections',MODULES)
    if not isinstance(sections,list) or len(sections)!=5 or any(not isinstance(x,str) for x in sections) or set(sections)!=set(MODULES):raise ValueError('模板模块应各出现一次')
    return layout,options,sections

def column_widths(columns,width,nominal,weights,minimum=None):
    if weights is None:return [width*nominal(c)/sum(nominal(x) for x in columns) for c in columns]
    floors=[(minimum or readable_width)(c) for c in columns]
    if sum(floors)>width+.01:raise ValueError('当前纸张无法容纳可读列宽')
    factors=[weights.get(c['key'],nominal(c)/75) for c in columns]
    spare=width-sum(floors)
    return [minimum+spare*factor/sum(factors) for minimum,factor in zip(floors,factors)]

def readable_width(column):
    return {'index':30,'name':55,'model':44,'image':48,'spec':60,'quantity':44,'price':62,'amount':65}.get(column['key'],64)*max(1,FONT_SCALE)

def paragraph(value, size=8.8, bold=False, color=INK, align=TA_LEFT, latin=False):
    size=max(8,size*FONT_SCALE)
    value=localized_label(str(value))
    if LANGUAGE=='vi':value=value.translate(str.maketrans({'：':': ', '（':'(', '）':')', '｜':' | ', '、':', '}))
    if LANGUAGE=='vi' and value in ('BẢNG BÁO GIÁ','HÓA ĐƠN CHIẾU LỆ','HÓA ĐƠN THƯƠNG MẠI','PHIẾU ĐÓNG GÓI'):size=17*FONT_SCALE
    text=escape(str(value))
    if LANGUAGE=='vi':
        font='latin_bold' if bold else 'latin'
        chinese='zh_bold' if bold else 'zh'
        text=re.sub(r'[\u3400-\u9fff]+',lambda m:f'<font name="{chinese}">{m.group()}</font>',text)
    elif latin:
        # Latin numbers use Arial; Chinese units retain the Chinese font.
        font='latin_bold' if bold else 'latin'
        text=re.sub(r'[\x20-\x7e]+',lambda m:f'<font name="{font}">{m.group()}</font>',text)
    else:
        # The Chinese font lacks many Vietnamese letters; whole Vietnamese phrases use Arial.
        font='latin_bold' if bold else 'latin'
        text=VIETNAMESE_WORD.sub(lambda m:f'<font name="{font}">{m.group()}</font>',text)
        # The Chinese font draws a full-width middle dot; order documents use the Latin one.
        if MODERN or DOC:text=text.replace('·',f'<font name="{font}">·</font>')
    return Paragraph(text.replace('\n','<br/>'), ParagraphStyle('q',fontName=('latin_bold' if bold else 'latin') if LANGUAGE=='vi' else ('zh_bold' if bold else 'zh'),fontSize=size,leading=size*1.35,textColor=color,wordWrap=None if LANGUAGE=='vi' else 'CJK',alignment=align,splitLongWords=True,rightIndent=1.5))

def model_paragraph(value, width, latin=False):
    # Preserve model codes and prefer their separators over arbitrary CJK breaks.
    size=max(8,9.3*FONT_SCALE)
    measure=lambda text:sum(pdfmetrics.stringWidth(c,'latin' if latin and ' '<=c<='~' else 'zh',size) for c in text)
    lines=[]
    for source in value.split('\n'):
        while source and measure(source)>width:
            count=0
            while count<len(source) and measure(source[:count+1])<=width:count+=1
            count=max(1,count)
            boundaries=[m.end() for m in re.finditer(r'[-_/ .]',source[:count])]
            split=boundaries[-1] if boundaries else count
            # A code without usable separators still must not strand one character.
            if len(source)-split==1 and split>1:split-=1
            lines.append(source[:split]);source=source[split:]
        lines.append(source)
    return paragraph('\n'.join(lines),9.3,latin=latin)

def image(value, width=68, height=88):
    if not value: return ''
    if value not in IMAGE_CACHE:
        header, encoded = value.split(',',1)
        if header not in ['data:image/png;base64','data:image/jpeg;base64','data:image/webp;base64']: raise ValueError('不支持的图片格式')
        raw=base64.b64decode(encoded,validate=True)
        if len(raw)>10*1024*1024: raise ValueError('单张图片超过10MB')
        im=PILImage.open(io.BytesIO(raw)); im.load();im=ImageOps.exif_transpose(im)
        im.thumbnail((1600,1600))
        # Transparent areas print white, not black.
        if im.mode in ('RGBA','LA','P'):
            im=im.convert('RGBA');flat=PILImage.new('RGB',im.size,'white');flat.paste(im,mask=im.getchannel('A'));im=flat
        else:im=im.convert('RGB')
        dest=io.BytesIO(); im.save(dest,format='PNG'); IMAGE_CACHE[value]=(dest.getvalue(),im.size)
    raw,(w,h)=IMAGE_CACHE[value]; scale=min(width*IMAGE_SCALE/w,height*IMAGE_SCALE/h)
    return Image(io.BytesIO(raw),width=w*scale,height=h*scale)

def money(v, currency):
    d=Decimal(str(v or '0')); places=Decimal('1') if currency=='VND' else Decimal('.01')
    if not d.is_finite() or d<0: raise ValueError('金额应为非负有限数值')
    return d.quantize(places,rounding=ROUND_HALF_UP)

def fmt(v,currency): return f'{v:,.0f}' if currency=='VND' else f'{v:,.2f}'

def table(rows,widths,header_rows=0,style=None,grid=True):
    t=Table(rows,colWidths=widths,repeatRows=header_rows,splitByRow=1,splitInRow=1,hAlign='LEFT')
    t.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'TOP'),('LEFTPADDING',(0,0),(-1,-1),8),('RIGHTPADDING',(0,0),(-1,-1),8),('TOPPADDING',(0,0),(-1,-1),4),('BOTTOMPADDING',(0,0),(-1,-1),4)]+([('GRID',(0,0),(-1,-1),.45,LINE)] if grid else [])+(style or [])))
    return t

def cell_chunks(value,width,limit=280):
    pending=list(value) if isinstance(value,list) else [value]
    chunks=[]; current=[]; used=0
    while pending:
        item=pending.pop(0)
        if isinstance(item,str):item=paragraph(item)
        _,height=item.wrap(width,100000)
        if height<=limit-used:
            current.append(item);used+=height;continue
        parts=item.split(width,limit-used)
        if parts:
            current.append(parts[0]);pending=parts[1:]+pending;chunks.append(current);current=[];used=0
        elif current:
            chunks.append(current);current=[];used=0;pending.insert(0,item)
        else:raise ValueError('单个图片或字段无法放入纸张，请减少图片尺寸或拆分内容')
    if current:chunks.append(current)
    # A cell's flowable list must stay empty when it has no content.
    # A raw string inside that list is not a Flowable and has no wrapOn().
    return chunks or [[]]

def row_chunks(row,widths,anchor_columns=None,padding=8):
    chunks=[cell_chunks(v,w-2*padding) for v,w in zip(row,widths)]; count=max(map(len,chunks));result=[]
    for i in range(count):
        r=[]
        for j,parts in enumerate(chunks):
            if i<len(parts):r.append(parts[i])
            elif anchor_columns and j in anchor_columns:r.append(row[j])
            else:r.append('')
        if i and anchor_columns:
            # A visible product identity accompanies every continued fragment.
            name_col=anchor_columns[-1]; original=row[name_col]
            r[name_col]=[original,paragraph('（本产品明细续）',8.8)]
        result.append(r)
    return result

def image_field(label,value,width):
    # The final label fragment and image form one unsplittable field.
    # Oversized labels can still continue before that final fragment.
    labels=cell_chunks(paragraph(label),width,180)
    pair=Table([[labels[-1]],[image(value,min(100,width),90)]],colWidths=[width],splitByRow=0,splitInRow=0,hAlign='LEFT')
    pair.setStyle(TableStyle([('LEFTPADDING',(0,0),(-1,-1),0),('RIGHTPADDING',(0,0),(-1,-1),0),('TOPPADDING',(0,0),(-1,-1),0),('BOTTOMPADDING',(0,0),(-1,-1),0),('VALIGN',(0,0),(-1,-1),'TOP')]))
    return [item for chunk in labels[:-1] for item in chunk]+[pair]

def section(text,w):
    styles=[('BACKGROUND',(0,0),(-1,-1),BLUE)] if LAYOUT=='dongming' else [('LINEBELOW',(0,0),(-1,-1),.8,BLUE)]
    t=table([[paragraph(text,10,True,white if LAYOUT=='dongming' else BLUE)]],[w],style=styles+[('TOPPADDING',(0,0),(-1,-1),4),('BOTTOMPADDING',(0,0),(-1,-1),4)],grid=LAYOUT=='dongming')
    t.keepWithNext=True; return t

def extras_rows(fields,w):
    result=[]
    for f in fields:
        if not visible(f) or not f['value'].strip(): continue
        if f['type']=='image': cell=[paragraph(f['label']+'：'),image(f['value'],100,90)]
        else: cell=paragraph(f['label']+'：'+field_text(f))
        result.append([cell])
    return table(result,[w]) if result else None

def scheme_title(s, index):
    return s['name'].strip() or f"{localized_label('报价方案')} {index+1}"

def trade_sentence(value):
    trade=value.strip()
    if not trade:return ''
    return (f'Điều kiện thương mại: {trade}. Giá của tất cả sản phẩm trên được báo theo điều kiện {trade}.' if LANGUAGE=='vi'
            else f'贸易条款：{trade}。以上产品价格均按 {trade} 条款报价。')

def term_lines(s):
    fixed=trade_sentence(s['trade'])
    normalize=lambda text: re.sub(r'\s+', '',re.sub(r'^\s*\d+[.、．)）]\s*(?!\d)', '',text)).rstrip('。.')
    trade=s['trade'].strip()
    duplicates={normalize(text) for text in [fixed,localized_label('贸易条款：')+trade,
                f'以上产品价格均按 {trade} 条款报价。']}
    notes=[line.strip() for line in s['terms'].split('\n') if line.strip()]
    return ([fixed] if fixed else [])+[line for line in notes if not fixed or normalize(line) not in duplicates]

def terms_blocks(schemes):
    """Group only identical complete blocks, including trade and line order."""
    blocks=[]
    for i,s in enumerate(schemes):
        lines=term_lines(s)
        if not lines:continue
        key=tuple(lines)
        existing=next((block for block in blocks if block[0]==key),None)
        if existing:existing[1].append(scheme_title(s,i))
        else:blocks.append((key,[scheme_title(s,i)]))
    return blocks

class TitleRule(Flowable):
    def __init__(self,width):
        super().__init__();self.width=width;self.height=27*FONT_SCALE*1.35
    def draw(self):
        self.canv.setStrokeColor(LINE);self.canv.setLineWidth(.5)
        self.canv.line(0,self.height/2,self.width,self.height/2)

class NumberedCanvas(Canvas):
    def __init__(self,*a,quote=None,margin=26,**kw):
        kw['invariant']=1; super().__init__(*a,**kw); self.saved=[]; self.quote=quote;self.margin=margin
    def showPage(self):
        self.saved.append(dict(self.__dict__)); self._startPage()
    def save(self):
        count=len(self.saved)
        for state in self.saved:
            self.__dict__.update(state); w,h=self._pagesize
            self.setStrokeColor(BLUE); self.setLineWidth(.5); self.line(self.margin,37,w-self.margin,37)
            self.setFillColor(INK); self.setFont('latin' if LANGUAGE=='vi' else 'zh',8)
            self.drawString(self.margin,24,self.quote['number'] if self.quote.get('docType') in ('packing','contract') else f"{self.quote['number']} | {self.quote['currency']}")
            if self.quote.get('docType')=='contract':self.setFont('zh',8);self.drawRightString(w-self.margin,24,f'第 {self._pageNumber} / {count} 页 · Trang {self._pageNumber} / {count}')
            else:self.drawRightString(w-self.margin,24,f'Trang {self._pageNumber} / {count}' if LANGUAGE=='vi' else f'第 {self._pageNumber} / {count} 页')
            Canvas.showPage(self)
        Canvas.save(self)

def shipping_box(d,w):
    colon='：' if LANGUAGE=='zh' else ': '
    cells=[paragraph(localized_label(label)+colon+d[key]) for label,key in [('运输方式','transport'),('起运地','loadingPlace'),('目的地','destination'),('车牌号/船名航次','vehicle'),('发货日期','shipDate')] if d[key].strip()]
    marks=d['marks'].strip()
    if not cells and not marks:return []
    half=(len(cells)+1)//2
    columns=[cells[:half],cells[half:]]+([[paragraph(localized_label('唛头'),8.8,True),paragraph(marks,latin=True)]] if marks else [])
    widths=[w*.36,w*.32,w*.32] if marks else [w/2,w/2]
    rows=[[paragraph(localized_label('运输信息'),9.3,True)]+['']*(len(widths)-1)]
    rows+=[[column[i] if i<len(column) else '' for column in columns] for i in range(max(len(c) for c in columns))]
    style=[('SPAN',(0,0),(-1,0)),('BACKGROUND',(0,0),(-1,0),PALE),('BOX',(0,0),(-1,-1),.45,LINE),('LINEBEFORE',(1,1),(-1,-1),.45,LINE),('VALIGN',(0,1),(-1,-1),'TOP'),('TOPPADDING',(0,0),(-1,-1),3),('BOTTOMPADDING',(0,0),(-1,-1),3)]
    if marks:style.append(('SPAN',(2,2),(2,len(rows)-1))) if len(rows)>3 else None
    return [Spacer(1,6),table(rows,widths,style=style,grid=False)]

def packing_table(q,w):
    """Packing rows use totals calculated by the application (_packing)."""
    summary=q.get('_packing')
    products=q['schemes'][0]['products']
    if not summary or len(summary['rows'])!=len(products):raise ValueError('缺少装箱计算结果')
    labels=['序号','品名','型号/规格','包装','每箱数量','箱数','数量','净重(KG)','毛重(KG)','体积(CBM)']
    weights=[.5,1.45,1.5,.72,.8,.62,.95,.9,.9,.9]
    widths=[w*x/sum(weights) for x in weights]
    numeric=set(range(4,10))
    rows=[[paragraph(localized_label(l),8,True,HEADER_TEXT,TA_CENTER) for l in labels]]
    for i,(p,r) in enumerate(zip(products,summary['rows'])):
        k=p['packing']
        spec='\n'.join(x for x in [p['model'],p['spec']] if x.strip())
        qty=(format(Decimal(p['quantity']),',f')+' '+p['unit'].strip()) if p['quantity'] else ''
        values=[f'{i+1:02d}',p['name'],spec,k['packing'],k['perCarton'],r['cartons'],qty,r['netWeight'],r['grossWeight'],r['volume']]
        rows.append([paragraph(v,8.8,bold=j==1,align=TA_RIGHT if j in numeric else TA_CENTER if j==0 else TA_LEFT,latin=j in numeric or j==0) for j,v in enumerate(values)])
    t=summary['totals']
    rows.append([paragraph(localized_label('合计'),9.3,True)]+['']*4+[paragraph(v,9.3,True,align=TA_RIGHT,latin=True) for v in [t['cartons'],t['quantity'],t['netWeight'],t['grossWeight'],t['volume']]])
    style=[('BACKGROUND',(0,0),(-1,0),HEADER_FILL),('VALIGN',(0,0),(-1,-1),'MIDDLE'),('SPAN',(0,len(rows)-1),(4,len(rows)-1)),('BACKGROUND',(0,len(rows)-1),(-1,len(rows)-1),PALE),('LEFTPADDING',(0,0),(-1,-1),4),('RIGHTPADDING',(0,0),(-1,-1),4)]
    return [table(rows,widths,1,style)]

def document_closing(q,heading,w):
    """Bank account, numbered remarks and the seller signature of a trade document."""
    colon='：' if LANGUAGE=='zh' else ': '
    bank=q['doc'].get('bank') or dict(beneficiary='',account='',bank='',swift='',bankAddress='')
    # A section bar only when there is a bank account or a remark to show under it.
    has_content=any(v.strip() for v in bank.values()) or any(t['text'].strip() for t in q['sharedTerms'])
    story=[Spacer(1,12)]+([section(heading,w),Spacer(1,4)] if has_content else [])
    cells=[paragraph(localized_label(label)+colon+value,latin=True) for label,value in [('收款人',bank['beneficiary']),('银行账号',bank['account']),('开户银行',bank['bank']),('SWIFT',bank['swift']),('银行地址',bank['bankAddress'])] if value.strip()]
    if cells:
        half=(len(cells)+1)//2
        rows=[[cells[i],cells[half+i] if half+i<len(cells) else ''] for i in range(half)]
        bank_table=table([[paragraph(localized_label('收款银行信息'),9.3,True),'']]+rows,[w/2,w/2],style=[('SPAN',(0,0),(-1,0)),('BACKGROUND',(0,0),(-1,0),PALE),('BOX',(0,0),(-1,-1),.45,LINE),('LINEBEFORE',(1,1),(1,-1),.45,LINE),('TOPPADDING',(0,0),(-1,-1),3),('BOTTOMPADDING',(0,0),(-1,-1),3)],grid=False);bank_table.splitByRow=0
        story.extend([bank_table,Spacer(1,8)])
    lines=[t['text'].strip() for t in q['sharedTerms'] if t['text'].strip()]
    terms=None
    if lines:
        rows=[[paragraph(localized_label('备注'),9.3,True)]]+[r for n,line in enumerate(lines) for r in row_chunks([paragraph(f'{n+1}. '+line)],[w])]
        terms=table(rows,[w],1,[('BACKGROUND',(0,0),(-1,0),PALE)])
    # Space above the rule is left for a handwritten signature and stamp.
    block=Table([['',paragraph(localized_label('发货人签章' if DOC=='packing' else '卖方签章')+colon+q['company']['name'],8.8),paragraph(localized_label('日期：'),8.8)]],colWidths=[w*.30,w*.48,w*.22])
    block.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'BOTTOM'),('TOPPADDING',(0,0),(-1,-1),30),('BOTTOMPADDING',(0,0),(-1,-1),3),('LINEBELOW',(1,0),(-1,0),.5,LINE)]))
    # A short remark list stays with the signature instead of leaving it alone on a page.
    if terms is not None:
        terms.wrap(w,100000)
        story.append(KeepTogether([terms,block]) if terms._height<=200 else terms)
        if terms._height>200:story.append(block)
    else:story.append(block)
    return story

MODERN_TITLES={'quotation':('报价单','QUOTATION','BẢNG BÁO GIÁ'),'proforma':('形式发票','PROFORMA INVOICE','HÓA ĐƠN CHIẾU LỆ'),'commercial':('商业发票','COMMERCIAL INVOICE','HÓA ĐƠN THƯƠNG MẠI'),'packing':('装箱单','PACKING LIST','PHIẾU ĐÓNG GÓI')}
MUTED=HexColor('#5d6876')
def render_modern(q,target):
    """商务简约: company and logo top left, title and numbers top right, hairline tables."""
    global BLUE,MODERN
    MODERN=True
    t=q['template'];d=q['doc'];s=q['schemes'][0];currency=q['currency'];vi=LANGUAGE=='vi'
    BLUE=HexColor(t['accent']);L=localized_label;colon=': ' if vi else '：'
    packing_doc=DOC=='packing';priced=not packing_doc
    # A packing list always shows measures; PI and CI only when the template asks.
    packing=packing_doc or (DOC in ('proforma','commercial') and bool(t.get('packingColumns')))
    combined=packing and DOC in ('proforma','commercial')
    zh_title,en_title,vi_title=MODERN_TITLES[DOC]
    title=(vi_title.upper()+(' KIÊM PHIẾU ĐÓNG GÓI' if combined else '')) if vi else zh_title+('及装箱单' if combined else '')
    subtitle=en_title+(' & PACKING LIST' if combined else '')
    refs=d.get('refs') or {}
    margin=30
    doc=BaseDocTemplate(str(target),pagesize=A4,leftMargin=margin,rightMargin=margin,topMargin=28,bottomMargin=52,title=q['number']+' '+(vi_title if vi else zh_title),author=q['company']['name'],allowSplitting=True)
    doc.addPageTemplates(PageTemplate(id='modern',frames=[Frame(doc.leftMargin,doc.bottomMargin,doc.width,doc.height,leftPadding=0,rightPadding=0,topPadding=0,bottomPadding=0)]))
    w=doc.width;story=[]
    def caption(text):return paragraph(L(text),8,True,MUTED)
    def kv(label,value,size=8.6,align=TA_LEFT):return paragraph(L(label)+colon+value,size,align=align)
    plain=lambda:[('LEFTPADDING',(0,0),(-1,-1),0),('RIGHTPADDING',(0,0),(-1,-1),0),('TOPPADDING',(0,0),(-1,-1),0),('BOTTOMPADDING',(0,0),(-1,-1),0),('VALIGN',(0,0),(-1,-1),'TOP')]
    # Header
    c=q['company'];lines=[paragraph(c['name'],11.5,True)]
    contact=' | '.join(x for x in [(L('联系人：')+c['contact']) if c['contact'] else '',(L('电话：')+c['phone']) if c['phone'] else ''] if x)
    for v in [(L('地址：')+c['address']) if c['address'] else '',contact,(L('电子邮箱：')+c['email']) if c['email'] else '',(L(REGISTRATION_LABELS[d['seller']])+d['sellerRegistration']) if d['sellerRegistration'].strip() else '']:
        if v:lines.extend([Spacer(1,2),paragraph(v,8,color=MUTED)])
    logo=image(t.get('logo',''),50,50)
    # A quotation also names the Vietnamese contact under the seller.
    if DOC=='quotation' and c.get('partner','').strip():
        lines.extend([Spacer(1,4),paragraph(L('越南业务联系方')+colon+c['partner']+((' · '+c['partnerAddress']) if c.get('partnerAddress','').strip() else ''),8,color=MUTED)])
    left=Table([[logo,lines]],colWidths=[60,w*.6-60]) if logo else Table([[lines]],colWidths=[w*.6])
    left.setStyle(TableStyle(plain()))
    number_label={'quotation':'报价编号','proforma':'PI 编号','commercial':'发票号','packing':'装箱单号'}[DOC]
    meta=[(number_label,q['number']),('单据日期',q['date'])]+([('有效期至',d['validUntil'])] if DOC in ('quotation','proforma') and d.get('validUntil','').strip() else [])
    right=[paragraph(title,15 if vi else 19,True,BLUE,TA_RIGHT),Spacer(1,2),paragraph(subtitle,8,False,MUTED,TA_RIGHT,latin=True),Spacer(1,8)]+[x for a,b in meta for x in (kv(a,b,8.6,TA_RIGHT),Spacer(1,1))]
    head=Table([[left,right]],colWidths=[w*.6,w*.4]);head.setStyle(TableStyle(plain()+[('LINEBELOW',(0,0),(-1,0),1.2,BLUE),('BOTTOMPADDING',(0,0),(-1,0),10)]))
    story.extend([head,Spacer(1,10)])
    # Parties and terms
    party='买方' if DOC in ('quotation','proforma') else '收货人'
    buyer=[caption(party),Spacer(1,3),paragraph(q['customer'] or '—',9.6,True)]
    for label,v in [('地址：',d['buyerAddress']),('联系人：',q['customerContact']),('电话：',q['phone']),('税号/注册号',d['buyerRegistration'])]:
        if v.strip():buyer.extend([Spacer(1,2),paragraph((L(label) if label.endswith('：') else L(label)+colon)+v,8.6)])
    terms=[caption('单据信息' if packing_doc else '交易条件'),Spacer(1,3)]
    # Numbers of the other documents in the same order.
    related=[('合同号',refs.get('sc','')),('PI 编号',refs.get('pi',''))]
    rows={'quotation':lambda:[('币种',currency),('贸易术语',d.get('incoterm','')),('付款方式',d.get('payment','')),('交货期',d.get('leadTime',''))],
          'proforma':lambda:[('币种',currency),('贸易术语',d.get('incoterm','')),('付款方式',d.get('payment','')),('交货期',d.get('leadTime',''))],
          'commercial':lambda:[('币种',currency),('贸易术语',d.get('incoterm','')),('付款方式',d.get('payment','')),('原产地',d.get('origin',''))]+related,
          'packing':lambda:[('发票号',refs.get('ci',''))]+related}[DOC]()
    for label,v in rows:
        if v.strip():terms.extend([kv(label,v),Spacer(1,2)])
    info=Table([[buyer,terms]],colWidths=[w*.6,w*.4]);info.setStyle(TableStyle(plain()))
    story.extend([info,Spacer(1,10)])
    if DOC in ('commercial','packing'):
        ship=[kv(label,d[key]) for label,key in [('运输方式','transport'),('起运地','loadingPlace'),('目的地','destination'),('车牌号/船名航次','vehicle'),('发货日期','shipDate')] if d[key].strip()]
        if ship or d['marks'].strip():
            half=(len(ship)+1)//2;marks=[caption('唛头'),Spacer(1,3),paragraph(d['marks'],8.6,latin=True)] if d['marks'].strip() else []
            box=Table([[[caption('运输信息'),Spacer(1,3)]+ship[:half],[Spacer(1,13)]+ship[half:],marks]],colWidths=[w*.34,w*.33,w*.33]) if ship else Table([[marks]],colWidths=[w])
            box.setStyle(TableStyle(plain()+[('BOX',(0,0),(-1,-1),.5,LINE),('LEFTPADDING',(0,0),(-1,-1),8),('TOPPADDING',(0,0),(-1,-1),6),('BOTTOMPADDING',(0,0),(-1,-1),6)]))
            story.extend([box,Spacer(1,10)])
    # Products
    products=s['products'];summary=q.get('_packing')
    if packing and (not summary or len(summary['rows'])!=len(products)):raise ValueError('缺少装箱计算结果')
    labels={c2['key']:c2['label'] for c2 in (s.get('productColumns') or DEFAULT_COLUMNS)}
    # The default spec column reads 参数 in this layout; a renamed column keeps its own name.
    spec_label=labels.get('spec','规格与配件');spec_label='参数' if spec_label in ('规格与配件',VI_LABELS['规格与配件']) else spec_label
    cols=[('index','序号',.45),('image','图片',.8),('hs','HS 编码',1.05),('model','型号',1),('name','品名',1.1),('spec',spec_label,1.9)]
    cols+=[('price','单价',1.05),('qty','数量',.9),('amount','金额',1.25)] if priced else [('kind','包装',.8),('qty','数量',.9)]
    cols=[x for x in cols if (x[0]!='image' or (priced and d.get('showImages',True) and any(p['image'] for p in products))) and (x[0]!='hs' or any(p.get('hsCode','').strip() for p in products)) and (x[0]!='model' or any(p['model'].strip() for p in products))]
    if packing:
        # Measures nobody filled in are left out rather than printed as dashes.
        measure={'cartons':'cartons','cbm':'volume','gw':'grossWeight','nw':'netWeight'}
        cols+=[('size','纸箱尺寸',1.0)]+[(k,label,.7) for k,label in [('cartons','箱数'),('cbm','CBM'),('gw','GW'),('nw','NW')] if any(r[measure[k]] for r in summary['rows'])]
    numeric={'price','qty','amount','cartons','cbm','gw','nw'}
    unit_suffix={'price':f'\n({currency})','amount':f'\n({currency})','size':'\n(cm)','gw':'\n(KG)','nw':'\n(KG)'}
    # Codes and numbers get their natural width so they never break; text columns share the rest.
    pad=4
    def text_width(text,size=8.6,bold=False):
        return max((sum(pdfmetrics.stringWidth(ch,('latin_bold' if bold else 'latin') if ' '<=ch<='~' else ('zh_bold' if bold else 'zh'),size) for ch in line) for line in str(text).split('\n')),default=0)
    def cell_value(p,i,key):
        k=p.get('packing') or {};r=summary['rows'][i] if packing else {}
        dims=[k.get(x,'') for x in ('length','width','height')]
        return {'kind':k.get('packing',''),'size':'×'.join(dims) if all(x.strip() for x in dims) else '','index':f'{i+1:02d}','hs':p.get('hsCode',''),'model':p['model'],'price':p['price'],'qty':format(Decimal(p['quantity']),',f')+' '+p['unit'].strip(),
                'amount':fmt(money(Decimal(p['quantity'])*Decimal(p['price'] or '0'),currency),currency),'cartons':r.get('cartons',''),'cbm':r.get('volume',''),'gw':r.get('grossWeight',''),'nw':r.get('netWeight','')}.get(key,'')
    fixed_keys={'index','hs','model','price','qty','amount','cartons','cbm','gw','nw'}
    # Headers may wrap between words; values may not.
    header_width=lambda text:max(text_width(word,8,True) for word in re.split(r'[\s\n]+',text) if word)
    natural={key:max([header_width(L(label)+unit_suffix.get(key,''))]+[text_width(cell_value(p,i,key),8.6,key=='amount') for i,p in enumerate(products)])+2*pad+1 for key,label,_ in cols if key in fixed_keys}
    flex=[x for x in cols if x[0] not in fixed_keys];room=w-sum(natural.values())
    if room<w*.25:raise ValueError('产品表列数过多，请减少显示的列或改用横版纸张')
    flex_total=sum(x[2] for x in flex)
    widths=[natural[key] if key in natural else room*weight/flex_total for key,_,weight in cols]
    header=[paragraph(L(label)+unit_suffix.get(key,''),8,True,INK,TA_CENTER,latin=True) for key,label,_ in cols]
    body=[header];subtotal=Decimal(0)
    for i,p in enumerate(products):
        qty=Decimal(p['quantity']);price=Decimal(p['price'] or '0');amount=money(qty*price,currency);subtotal+=amount
        k=p.get('packing') or {};r=summary['rows'][i] if packing else {}
        size='×'.join(k.get(x,'') for x in ('length','width','height')) if all(k.get(x,'').strip() for x in ('length','width','height')) else ''
        values={'kind':k.get('packing',''),'index':f'{i+1:02d}','hs':p.get('hsCode',''),'model':p['model'],'name':p['name'],'spec':p['spec'],'price':p['price'],'qty':format(qty,',f')+' '+p['unit'].strip(),'amount':fmt(amount,currency),'size':size,'cartons':r.get('cartons',''),'cbm':r.get('volume',''),'gw':r.get('grossWeight',''),'nw':r.get('netWeight','')}
        row=[]
        for (key,_,_),cw in zip(cols,widths):  # noqa: cw is used by the size wrapping
            if key=='image':row.append(image(p['image'],cw-6,46) if p['image'] else paragraph('—',8,align=TA_CENTER));continue
            v=values[key] or ('—' if key in numeric or key=='size' else '')
            # A carton size breaks only after a multiplication sign, never inside a number.
            if key=='size' and v!='—':
                parts=v.split('×');lines=[]
                for part in parts:
                    piece=part if not lines else lines[-1]+'×'+part
                    if lines and text_width(piece,8.6)<=cw-pad:lines[-1]=piece
                    else:lines.append(part if not lines else '×'+part)
                v='\n'.join(lines)
            row.append(paragraph(v,8.6,bold=key in ('name','amount'),align=TA_RIGHT if key in numeric else TA_CENTER if key in ('index','size') else TA_LEFT,latin=key in numeric or key in ('index','hs','size')))
        body.append(row)
    style=[('BACKGROUND',(0,0),(-1,0),PALE),('LINEBELOW',(0,0),(-1,0),.9,BLUE),('LINEBELOW',(0,1),(-1,-1),.4,LINE),('VALIGN',(0,0),(-1,-1),'MIDDLE'),('LEFTPADDING',(0,0),(-1,-1),pad/2),('RIGHTPADDING',(0,0),(-1,-1),pad/2),('TOPPADDING',(0,0),(-1,-1),5),('BOTTOMPADDING',(0,0),(-1,-1),5)]
    products_table=table(body,widths,1,style,grid=False);products_table.splitInRow=0
    story.extend([products_table,Spacer(1,8)])
    # Totals, with packing totals on the left when shown
    fees=[(f['name'],money(f['amount'],currency)) for f in s['fees']];discount=money(s['discount'],currency)
    grand=subtotal+sum((v for _,v in fees),Decimal(0))-discount
    lines=[(L('小计'),fmt(subtotal,currency),False)]+[(name,fmt(v,currency),False) for name,v in fees]+([(L('折扣'),'- '+fmt(discount,currency),False)] if s['discount'] else [])+[(L('合计'),f'{currency} {fmt(grand,currency)}',True)]
    trows=[[paragraph(a,9.6 if b2 else 8.6,b2),paragraph(b,10.5 if b2 else 8.6,b2,BLUE if b2 else INK,TA_RIGHT,latin=True)] for a,b,b2 in lines]
    totals=Table(trows,colWidths=[w*.22,w*.2]);totals.setStyle(TableStyle(plain()+[('TOPPADDING',(0,0),(-1,-1),3),('BOTTOMPADDING',(0,0),(-1,-1),3),('LINEABOVE',(0,len(trows)-1),(-1,len(trows)-1),1.2,BLUE),('TOPPADDING',(0,len(trows)-1),(-1,len(trows)-1),6)]))
    left_box=''
    if packing:
        tt=summary['totals'];unit=L('箱')
        parts=[f"{L('箱数')}{colon}{tt['cartons']} {unit}" if tt['cartons'] else '',f"{L('体积')}{colon}{tt['volume']} CBM" if tt['volume'] else '',f"{L('毛重')}{colon}{tt['grossWeight']} KG" if Decimal(tt['grossWeight'] or '0') else '',f"{L('净重')}{colon}{tt['netWeight']} KG" if Decimal(tt['netWeight'] or '0') else '']
        left_box=[caption('装箱合计'),Spacer(1,3)]+[x for v in parts if v for x in (paragraph(v,8.6,latin=True),Spacer(1,2))]
    sums=Table([[left_box,totals if priced else '']],colWidths=[w*.58,w*.42]);sums.setStyle(TableStyle(plain()))
    sums.keepWithNext=False
    story.extend([sums,Spacer(1,10)])
    # Remarks beside the optional note box
    remark_lines=[x['text'].strip() for x in q['sharedTerms'] if x['text'].strip()]
    remarks=[caption('备注'),Spacer(1,4)]+[x for n,line in enumerate(remark_lines) for x in (paragraph(f'{n+1}. {line}',8.6),Spacer(1,2))] if remark_lines else []
    note=t.get('note') or {};note_text=(note.get('vi') if vi else note.get('zh','')) or ''
    note_box=''
    if note_text.strip() or note.get('image'):
        content=[caption('附加说明'),Spacer(1,4)]+([paragraph(note_text,8.6)] if note_text.strip() else [])+([Spacer(1,4),image(note['image'],70,52)] if note.get('image') else [])
        note_box=Table([[content]],colWidths=[w*.3]);note_box.setStyle(TableStyle([('BOX',(0,0),(-1,-1),.5,LINE),('LEFTPADDING',(0,0),(-1,-1),8),('RIGHTPADDING',(0,0),(-1,-1),8),('TOPPADDING',(0,0),(-1,-1),6),('BOTTOMPADDING',(0,0),(-1,-1),8)]))
    closing=[]
    if remarks or note_box:
        block=Table([[remarks,note_box]],colWidths=[w*.68,w*.32]) if note_box else Table([[remarks]],colWidths=[w])
        block.setStyle(TableStyle(plain()));closing.extend([block,Spacer(1,8)])
    bank=d.get('bank') or {}
    bank_rows=[kv(label,bank[key]) for label,key in [('收款人','beneficiary'),('银行账号','account'),('开户银行','bank'),('SWIFT','swift'),('银行地址','bankAddress')] if bank.get(key,'').strip()]
    if bank_rows:
        half=(len(bank_rows)+1)//2
        bt=Table([[[caption('收款银行信息'),Spacer(1,3)]+[x for v in bank_rows[:half] for x in (v,Spacer(1,2))],[Spacer(1,13)]+[x for v in bank_rows[half:] for x in (v,Spacer(1,2))]]],colWidths=[w*.5,w*.5])
        bt.setStyle(TableStyle(plain()));closing.extend([bt,Spacer(1,12)])
    # Signatures: a PI asks the buyer to countersign
    def sign_box(label,name):
        return [paragraph(L(label),8.6,True),Spacer(1,2),paragraph(name or ' ',8.6,color=MUTED),Spacer(1,20),paragraph(L('签字 / 盖章')+'\u00a0'*14+L('日期：'),8,color=MUTED)]
    cells=[sign_box('买方确认',q['customer']) if DOC in ('quotation','proforma') else '',sign_box('发货人' if packing_doc else '卖方',c['name'])]
    sign=Table([cells],colWidths=[w*.5,w*.5]);sign.setStyle(TableStyle(plain()+[('LINEBELOW',(0,0),(0,0),.5,LINE) if DOC=='proforma' else ('LINEBELOW',(1,0),(1,0),0,white),('LINEBELOW',(1,0),(1,0),.5,LINE),('RIGHTPADDING',(0,0),(0,0),24),('LEFTPADDING',(1,0),(1,0),24),('VALIGN',(0,0),(-1,-1),'BOTTOM')]))
    # Remarks, bank and signatures move to a new page together rather than leaving the signatures alone.
    closing.append(sign)
    story.append(KeepTogether(closing))
    doc.build(story,canvasmaker=lambda *a,**kw:NumberedCanvas(*a,quote=q,margin=margin,**kw))
    return finish(q,target,[])

BLANK='________________'
def render_contract(q,target):
    """Bilingual sales contract following the user's 玻璃器皿购销合同（简版）; clause text is fixed."""
    global LANGUAGE,BLUE
    if '_vi' not in q:raise ValueError('合同为中越对照，请先生成越南文后预览')
    color=q['template']['accent'];BLUE=HexColor('#194D85' if color=='#245897' else color)
    z,v=q,q['_vi'];zd,vd=z['doc'],v['doc']
    margin=40
    def zh(text,size=9.5,bold=False,align=TA_LEFT,color=INK):
        global LANGUAGE
        LANGUAGE='zh';return paragraph(text,size,bold,color,align)
    def vi(text,size=9.3,bold=False,align=TA_LEFT,color=INK):
        global LANGUAGE
        LANGUAGE='vi';result=paragraph(text,size,bold,color,align);LANGUAGE='zh';return result
    fill=lambda x:x.strip() or BLANK
    pair=lambda a,b:a if a.strip()==b.strip() else f'{a} / {b}'
    contact=lambda r:' / '.join(x for x in [r['customerContact'],r['phone']] if x.strip())
    seller_contact=lambda r:' / '.join(x for x in [r['company']['contact'],r['company']['phone']] if x.strip())
    reg=REGISTRATION_LABELS[zd['seller']].rstrip('：')
    cur=z['currency'];known=('CNY','VND','USD')
    box=lambda code:'■' if cur==code else '□'
    other=cur if cur not in known else ''
    currency_zh=' '.join(f'{box(c)} {c}' for c in known)+f" {'■' if other else '□'} 其他：{other or '________'}"
    currency_vi=' '.join(f'{box(c)} {c}' for c in known)+f" {'■' if other else '□'} Khác: {other or '________'}"
    sections=[
     ('一、合同双方','1. Thông tin các bên',
      [f"甲方（卖方）：{fill(z['company']['name'])}   注册地址：{fill(z['company']['address'])}",f"{reg}：{fill(zd['sellerRegistration'])}   联系人/电话：{fill(seller_contact(z))}",
       f"乙方（买方）：{fill(z['customer'])}   注册地址：{fill(zd['buyerAddress'])}",f"企业注册号/税号：{fill(zd['buyerRegistration'])}   联系人/电话：{fill(contact(z))}"],
      [f"Bên A (Bên bán): {fill(v['company']['name'])}   Địa chỉ: {fill(v['company']['address'])}",f"Mã đăng ký doanh nghiệp: {fill(vd['sellerRegistration'])}   Người liên hệ/Điện thoại: {fill(seller_contact(v))}",
       f"Bên B (Bên mua): {fill(v['customer'])}   Địa chỉ: {fill(vd['buyerAddress'])}",f"Mã đăng ký doanh nghiệp/Mã số thuế: {fill(vd['buyerRegistration'])}   Người liên hệ/Điện thoại: {fill(contact(v))}"]),
     ('二、产品、数量及价格','2. Sản phẩm, số lượng và giá',
      ['产品名称、型号、规格、数量、单价及总金额以双方确认的订单/报价单为准。订单及确认的产品图纸、样品可作为本合同附件。结算币种：'+currency_zh],
      ['Tên sản phẩm, mã hàng, quy cách, số lượng, đơn giá và tổng giá trị căn cứ vào đơn đặt hàng/báo giá được hai bên xác nhận. Đơn hàng, bản vẽ và mẫu đã xác nhận có thể là phụ lục hợp đồng. Đồng tiền thanh toán: '+currency_vi]),
     ('三、付款方式','3. Phương thức thanh toán',
      [f"乙方支付订单总金额的{fill(zd['prepayment'])}%作为预付款；余款{fill(zd['balance'])}%应在发货前付清。甲方在收到约定款项后按订单安排备货或发货。收款账户以甲方书面提供的信息为准。"],
      [f"Bên B thanh toán trước {fill(zd['prepayment'])}% tổng giá trị đơn hàng; {fill(zd['balance'])}% còn lại phải được thanh toán đầy đủ trước khi giao hàng. Bên A chuẩn bị hoặc giao hàng theo đơn sau khi nhận đủ khoản tiền đến hạn. Tài khoản nhận tiền theo thông tin Bên A cung cấp bằng văn bản."]),
     ('四、交货方式及费用','4. Giao hàng và chi phí',
      ['每笔订单应明确交货模式、地点、预计交期及运输费用承担方。可选择中国发货至越南或越南本地供货。出口/进口清关、税费、运输及保险责任按订单约定执行。采用贸易术语时，应注明指定地点及适用版本。'],
      ['Mỗi đơn hàng phải ghi rõ phương thức, địa điểm, thời hạn giao hàng dự kiến và bên chịu chi phí vận chuyển. Có thể giao từ Trung Quốc sang Việt Nam hoặc cung cấp hàng tại Việt Nam. Trách nhiệm thông quan xuất/nhập khẩu, thuế phí, vận chuyển và bảo hiểm theo thỏa thuận trong đơn hàng. Nếu sử dụng điều kiện thương mại, phải ghi rõ địa điểm và phiên bản áp dụng.']),
     ('五、质量及验收','5. Chất lượng và nghiệm thu',
      [f"产品应符合双方确认的规格、样品及质量要求。乙方应在收货后{fill(zd['inspectionDays'])}个工作日内检查数量、型号、包装及明显外观问题；隐蔽质量问题应在发现后及时书面通知并提供合理证据。经确认属于责任方的问题，双方协商补发、更换、折价或退款等处理方式。"],
      [f"Sản phẩm phải phù hợp với quy cách, mẫu và yêu cầu chất lượng đã được hai bên xác nhận. Trong vòng {fill(zd['inspectionDays'])} ngày làm việc kể từ khi nhận hàng, Bên B kiểm tra số lượng, mã hàng, bao bì và lỗi ngoại quan rõ ràng; lỗi tiềm ẩn phải được thông báo bằng văn bản ngay sau khi phát hiện kèm bằng chứng hợp lý. Đối với vấn đề được xác nhận thuộc trách nhiệm của một bên, hai bên thương lượng việc giao bù, đổi hàng, giảm giá hoặc hoàn tiền."]),
     ('六、违约及不可抗力','6. Vi phạm và bất khả kháng',
      [f"任何一方违约并造成损失的，应依本合同及适用法律承担相应责任。逾期付款、逾期交货的处理方式：{fill(zd['latePolicy'])}。因适用法律认可的不可抗力导致无法履约的，受影响方应及时通知另一方并提供合理证明，双方协商处理。"],
      [f"Bên vi phạm hợp đồng gây thiệt hại phải chịu trách nhiệm theo hợp đồng và pháp luật áp dụng. Cách xử lý chậm thanh toán/chậm giao hàng: {fill(vd['latePolicy'])}. Nếu sự kiện bất khả kháng được pháp luật áp dụng công nhận khiến một bên không thể thực hiện nghĩa vụ, bên bị ảnh hưởng phải thông báo kịp thời và cung cấp bằng chứng hợp lý; hai bên thương lượng giải quyết."]),
     ('七、适用法律及争议解决','7. Luật áp dụng và giải quyết tranh chấp',
      [f"适用法律：{fill(zd['law'])}。争议应先友好协商；协商不成，提交以下机构/法院处理：{fill(zd['forum'])}。签署前应确认该约定有效且适用于跨境交易。"],
      [f"Luật áp dụng: {fill(vd['law'])}. Tranh chấp trước hết được giải quyết bằng thương lượng; nếu không thành, đưa đến cơ quan trọng tài/tòa án sau: {fill(vd['forum'])}. Trước khi ký, cần xác nhận thỏa thuận này có hiệu lực và phù hợp với giao dịch xuyên biên giới."]),
     ('八、合同生效及语言','8. Hiệu lực và ngôn ngữ',
      ['本合同自双方授权代表签字并按约定盖章（如适用）之日起生效。中文与越南文文本并列，双方约定中文为优先解释文本；其法律效力应经专业人士核实。本合同未约定事项由双方书面协商确认。'],
      ['Hợp đồng có hiệu lực kể từ ngày đại diện được ủy quyền của hai bên ký và đóng dấu theo thỏa thuận (nếu có). Hợp đồng được lập bằng tiếng Trung và tiếng Việt; hai bên thỏa thuận bản tiếng Trung được ưu tiên giải thích, nhưng hiệu lực pháp lý cần được chuyên gia kiểm tra. Các vấn đề chưa quy định sẽ được hai bên thống nhất bằng văn bản.']),
    ]
    if zd['supplement'].strip():
        sections.append(('九、补充条款','9. Điều khoản bổ sung',[x for x in zd['supplement'].split('\n') if x.strip()],[x for x in vd['supplement'].split('\n') if x.strip()]))
    doc=BaseDocTemplate(str(target),pagesize=A4,leftMargin=margin,rightMargin=margin,topMargin=36,bottomMargin=52,title=z['number']+' 销售合同',author=z['company']['name'],allowSplitting=True)
    w=doc.width
    doc.addPageTemplates(PageTemplate(id='contract',frames=[Frame(doc.leftMargin,doc.bottomMargin,doc.width,doc.height,leftPadding=0,rightPadding=0,topPadding=0,bottomPadding=0)]))
    # Same title treatment as the other documents: rules either side, Vietnamese title below.
    title=Table([[TitleRule(w*.2-12),zh('玻璃器皿购销合同（简版）',19,True,TA_CENTER),TitleRule(w*.2-12)]],colWidths=[w*.2,w*.6,w*.2])
    title.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'MIDDLE'),('TOPPADDING',(0,0),(-1,-1),0),('BOTTOMPADDING',(0,0),(-1,-1),0)]))
    story=[title,Spacer(1,4),vi('HỢP ĐỒNG MUA BÁN SẢN PHẨM THỦY TINH',11,True,TA_CENTER,BLUE),Spacer(1,14),
        zh(f"合同编号 / Số hợp đồng：{fill(z['number'])}\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0签订日期 / Ngày ký：{fill(z['date'])}"),Spacer(1,3),
        zh('签订地点 / Địa điểm ký：'+fill(pair(zd['place'],vd['place']))),Spacer(1,10)]
    for heading_zh,heading_vi,zh_lines,vi_lines in sections:
        # Blue section bar as on the quotation; Chinese first, Vietnamese below in grey.
        bar=Table([[zh(heading_zh+' / '+heading_vi,10,True,color=white)]],colWidths=[w]);bar.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,-1),BLUE),('LEFTPADDING',(0,0),(-1,-1),8),('TOPPADDING',(0,0),(-1,-1),4),('BOTTOMPADDING',(0,0),(-1,-1),4)]))
        body=[x for line in zh_lines for x in (zh(line),Spacer(1,2))]+[Spacer(1,2)]+[x for line in vi_lines for x in (vi(line,color=HexColor('#3d4a5c')),Spacer(1,2))]
        content=Table([[body]],colWidths=[w]);content.setStyle(TableStyle([('BOX',(0,0),(-1,-1),.45,LINE),('LEFTPADDING',(0,0),(-1,-1),8),('RIGHTPADDING',(0,0),(-1,-1),8),('TOPPADDING',(0,0),(-1,-1),6),('BOTTOMPADDING',(0,0),(-1,-1),6)]))
        story.append(KeepTogether([bar,content,Spacer(1,8)]))
    def party(title_zh,title_vi,name):
        return [zh(f'{title_zh} / {title_vi}',9.5,True),Spacer(1,6),zh('公司名称：'+name,9.2),Spacer(1,18),zh('授权代表签字：',9.2),Spacer(1,22),zh('盖章（如适用）：',9.2),Spacer(1,22),zh('日期：',9.2)]
    sign=Table([[party('甲方（卖方）','BÊN A (BÊN BÁN)',z['company']['name']),party('乙方（买方）','BÊN B (BÊN MUA)',z['customer'])]],colWidths=[w/2,w/2])
    sign.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'TOP'),('BOX',(0,0),(-1,-1),.5,LINE),('LINEBEFORE',(1,0),(1,0),.5,LINE),('LEFTPADDING',(0,0),(-1,-1),10),('TOPPADDING',(0,0),(-1,-1),10),('BOTTOMPADDING',(0,0),(-1,-1),14)]))
    story.append(KeepTogether([Spacer(1,8),zh('签署页 / Trang ký',10.3,True),Spacer(1,6),sign]))
    LANGUAGE='zh'
    doc.build(story,canvasmaker=lambda *a,**kw:NumberedCanvas(*a,quote=q,margin=margin,**kw))
    return finish(q,target,[])

def render(q,target):
    global BLUE,FONT_SCALE,IMAGE_SCALE,LAYOUT,HEADER_TEXT,HEADER_FILL,LANGUAGE,DOC
    LANGUAGE=q.get('_language','zh')
    DOC=q.get('docType')
    if DOC=='contract':return render_contract(q,target)
    if DOC in MODERN_TITLES and q['template'].get('layout')=='modern':return render_modern(q,target)
    if DOC is not None and DOC not in DOC_TITLES:raise ValueError('不支持的单证类型')
    if LANGUAGE not in ('zh','vi'):raise ValueError('不支持的语言')
    if not q.get('schemes'): raise ValueError('请至少添加一个报价方案')
    validate_select_fields(q)
    LAYOUT,options,sections=layout_settings(q['template'],q['schemes'])
    FONT_SCALE={'compact':.96,'standard':1,'large':1.12}[options.get('fontSize','standard')]
    IMAGE_SCALE=.75 if options.get('imageSize','medium')=='small' else 1
    margin,top,bottom={'compact':(20,20,52),'standard':(26,24,52),'wide':(40,32,60)}[options.get('margin','standard')]
    weights=options.get('columnWidths',{})
    configured_widths=bool(weights) or FONT_SCALE!=1 or margin!=26
    color=q['template']['accent']; BLUE=HexColor('#194D85' if color=='#245897' else color)
    HEADER_TEXT=white if LAYOUT=='dongming' else INK
    HEADER_FILL=BLUE if LAYOUT=='dongming' else PALE
    names=dict(zip(['客户与报价信息','产品报价方案','条款与说明'],DOC_HEADINGS[DOC])) if DOC else {'客户与报价信息':'客户与贸易信息','产品报价方案':'产品报价明细','条款与说明':'条款与说明'}
    if DOC:sections=MODULES
    headings={key:(str(i+1)+'. '+localized_label(names[key]) if LANGUAGE=='vi' else '一二三'[i]+'、'+names[key]) for i,key in enumerate(x for x in sections if x in names)}
    pagesize=landscape(A4) if q['template']['paper']=='landscape' else A4
    w=pagesize[0]-2*margin; currency=q['currency']; order=q['mode']=='order'; multiple=len(q['schemes'])>1
    doc_title=(' '+DOC_TITLES[DOC][2] if LANGUAGE=='vi' else ' '+DOC_TITLES[DOC][0].replace(' ','')) if DOC else (' Bảng báo giá' if LANGUAGE=='vi' else ' 中文报价单')
    doc=BaseDocTemplate(str(target),pagesize=pagesize,leftMargin=margin,rightMargin=margin,topMargin=top,bottomMargin=bottom,title=q['number']+doc_title,author=q['company']['name'],allowSplitting=True)
    doc.addPageTemplates(PageTemplate(id='quote',frames=[Frame(doc.leftMargin,doc.bottomMargin,doc.width,doc.height,leftPadding=0,rightPadding=0,topPadding=0,bottomPadding=0)]))
    story=[]; warnings=[];modules={}
    company=q['company']; left=[paragraph(company['name'],12.7 if LANGUAGE=='vi' else 16.1,True)]
    for v in [(localized_label('地址：')+company['address']) if company['address'] else '', ' ｜ '.join(x for x in [(localized_label('联系人：')+company['contact']) if company['contact'] else '',('Zalo：'+company['zalo']) if company['zalo'] else '',(localized_label('电话：')+company['phone']) if company['phone'] else ''] if x),(localized_label('电子邮箱：')+company['email']) if company['email'] else '']:
        if v:left.extend([Spacer(1,3),paragraph(v,8.3)])
    if DOC and q['doc']['sellerRegistration'].strip():left.extend([Spacer(1,3),paragraph(localized_label(REGISTRATION_LABELS[q['doc']['seller']])+q['doc']['sellerRegistration'],8.3)])
    right=[paragraph('越南业务联系方',8.5,True),Spacer(1,4),paragraph(company['partner'],8.4,True),Spacer(1,4),paragraph(company['partnerAddress'],8.1)] if company['partner'] or company['partnerAddress'] else []
    head=Table([[left,right]],colWidths=[w*.60,w*.40]);head.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'TOP'),('LINEBEFORE',(1,0),(1,0),.5,LINE),('LINEBELOW',(0,0),(-1,0),.7,BLUE),('LEFTPADDING',(0,0),(0,0),0),('LEFTPADDING',(1,0),(1,0),10),('BOTTOMPADDING',(0,0),(-1,-1),10)]))
    # Only the quotation of an order names the Vietnamese contact on the right.
    if DOC and not right:
        head=Table([[left]],colWidths=[w]);head.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'TOP'),('LINEBELOW',(0,0),(-1,0),.7,BLUE),('LEFTPADDING',(0,0),(0,0),0),('BOTTOMPADDING',(0,0),(-1,-1),10)]))
    title_text,title_latin=DOC_TITLES[DOC][:2] if DOC else ('报 价 单','Q U O T A T I O N')
    side=.22 if DOC and LANGUAGE=='vi' else .32
    title=Table([[TitleRule(w*side-12),paragraph(title_text,27,True,align=TA_CENTER),TitleRule(w*side-12)]],colWidths=[w*side,w*(1-2*side),w*side])
    title.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'MIDDLE'),('TOPPADDING',(0,0),(-1,-1),0),('BOTTOMPADDING',(0,0),(-1,-1),0)]))
    if LAYOUT=='standard':
        company_rows=row_chunks([left+([Spacer(1,6)]+right if right else [])],[w])
        story.extend([paragraph('报价单 / QUOTATION',24,True,latin=True),Spacer(1,10),table(company_rows,[w],grid=False),Spacer(1,10)])
    else:
        head.wrap(w,100000)
        if head._height>280:
            head=table(row_chunks([left],[w]),[w],grid=False) if DOC and not right else table(row_chunks([left,right],[w*.60,w*.40]),[w*.60,w*.40],grid=False)
        story.extend([head,Spacer(1,12),title,paragraph(title_latin,8.5,align=TA_CENTER,latin=True),Spacer(1,10)])
    modules['公司抬头']=story;story=[]
    story.append(section(headings['客户与报价信息'],w)); story.append(Spacer(1,4))
    if DOC:
        d=q['doc']
        party=('客户','地址') if DOC=='quotation' else ('买方','买方地址') if DOC=='proforma' else ('收货人','收货人地址')
        info=[(label,v) for label,v in [(party[0],q['customer']),(party[1],d['buyerAddress']),('联系人',q['customerContact']),('电话',q['phone']),('税号/注册号',d['buyerRegistration'])] if v.strip()]
    else:info=[(label,q[k]) for k,label in [('customer','客户'),('customerContact','联系人'),('phone','客户联系电话')] if q[k].strip()]
    customer_cells=[paragraph(localized_label(a)+('：' if LANGUAGE=='zh' else ': ')+b) for a,b in info]
    for f in q['extras']:
        if not visible(f) or not f['value'].strip():continue
        customer_cells.append(image_field(f['label']+'：',f['value'],w/2-16) if f['type']=='image' else paragraph(f['label']+'：'+field_text(f)))
    d=q.get('doc',{});refs=d.get('refs') or {}
    related=[('合同号',refs.get('sc','')),('PI 编号',refs.get('pi',''))]
    document_rows={'quotation':lambda:[('报价编号',q['number']),('报价日期',q['date']),('有效期至',d.get('validUntil','')),('币种',currency),('贸易术语',d.get('incoterm','')),('付款方式',d.get('payment','')),('交货期',d.get('leadTime',''))],
        'proforma':lambda:[('PI 编号',q['number']),('单据日期',q['date']),('有效期至',d['validUntil']),('币种',currency),('贸易术语',d['incoterm']),('付款方式',d['payment']),('交货期',d['leadTime'])],
        'commercial':lambda:[('发票号',q['number']),('单据日期',q['date']),('币种',currency),('贸易术语',d['incoterm']),('付款方式',d['payment']),('原产地',d['origin'])]+related,
        'packing':lambda:[('装箱单号',q['number']),('单据日期',q['date']),('发票号',refs.get('ci',''))]+related,
        None:lambda:[('报价编号',q['number']),('报价日期',q['date']),('币种',currency)]}[DOC]()
    document_cells=[paragraph(localized_label(a)+('：' if LANGUAGE=='zh' else ': ')+b) for a,b in document_rows if b.strip()]
    cells=[customer_cells,document_cells] if customer_cells and document_cells else [customer_cells or document_cells]
    widths=[w/len(cells)]*len(cells)
    # Row-wise flow allows either semantic column to continue across pages.
    info_rows=[]
    for i in range(max(map(len,cells))):
        row=[column[i] if i<len(column) else '' for column in cells]
        info_rows.extend(row_chunks(row,widths))
    if info_rows:
        info_table=table(info_rows,widths,style=[('BOX',(0,0),(-1,-1),.45,LINE),('TOPPADDING',(0,0),(-1,-1),4),('BOTTOMPADDING',(0,0),(-1,-1),4)]+([('LINEBEFORE',(1,0),(1,-1),.45,LINE)] if len(cells)==2 else []),grid=False)
        story.append(info_table)
    if DOC in ('commercial','packing'):story.extend(shipping_box(d,w))
    modules['客户与报价信息']=story;story=[]
    story.extend([Spacer(1,12),section(headings['产品报价方案'],w),Spacer(1,4)])
    if DOC=='packing':story.extend(packing_table(q,w))
    for si,s in enumerate([] if DOC=='packing' else q['schemes']):
        grouped=s.get('kind')=='product'
        name=s['name'].strip() or (f"{localized_label('报价方案')} {si+1}" if multiple else '')
        columns=list(s.get('productColumns') or DEFAULT_COLUMNS)
        if not any(c['key']=='model' for c in columns):
            position=next((i for i,c in enumerate(columns) if c['key']=='spec'),0)
            columns.insert(position,dict(key='model',label='产品型号'))
        values=lambda p,c: next((field_text(f) for f in p['extras'] if visible(f) and f.get('columnKey')==c['key']),'')
        if DOC and not (q['doc']['showImages'] and any(p['image'] for p in s['products'])):columns=[c for c in columns if c['key']!='image']
        if DOC and any(p.get('hsCode','').strip() for p in s['products']):
            columns.insert(next((i for i,c in enumerate(columns) if c['key']=='model'),len(columns)),dict(key='hs',label='HS 编码'))
        columns=[c for c in columns if not(c['key']=='amount' and not order) and ('sharedTerms' in q or not c.get('type') or any(values(p,c).strip() for p in s['products'])) and (c['key']!='model' or any(p['model'].strip() for p in s['products'])) and ('sharedTerms' in q or c['key']!='spec' or any(p['spec'].strip() or any(visible(f) and not f.get('columnKey') and f['value'].strip() for f in p['extras']) for p in s['products']))]
        # One continuous scheme table retains product order, including units
        # and rows without an image when other products do have images.
        units={p['unit'].strip() for p in s['products']}
        mixed_units=len(units)>1
        unit=next(iter(units)) if not mixed_units else localized_label('单位')
        groups=[((bool(s.get('image')) if grouped else any(p['image'] for p in s['products']),unit),list(enumerate(s['products'])))]
        subtotal=Decimal(0)
        for p in s['products']:
            price=Decimal(p['price'])
            if not price.is_finite() or price<0:raise ValueError('单价无效')
            if order:
                qty=Decimal(p['quantity'])
                if not qty.is_finite() or qty<=0:raise ValueError('数量应大于0')
                subtotal+=money(qty*price,currency)
        fixed=sum((money(f['amount'],currency) for f in s['fees']),Decimal(0)); discount=money(s['discount'],currency); total=subtotal-discount+fixed
        minwidth=lambda c: {'index':36,'name':75,'model':62,'image':65,'spec':92,'quantity':56,'price':78,'amount':92 if DOC else 79}.get(c['key'],86)
        def adaptive_minimum(c):
            key=c['key']
            if LANGUAGE=='vi':
                if c.get('type'):return (48 if c['type']=='number' else 56 if c['type']=='image' else 72)*max(1,FONT_SCALE)
                return {'index':26,'name':82,'model':52,'image':56,'spec':62,'quantity':53,'price':62,'amount':70}.get(key,64)*max(1,FONT_SCALE)
            if key in ('index','model'):return {'index':35,'model':64}[key]*max(1,FONT_SCALE)
            if mixed_units and key in ('quantity','price'):return {'quantity':60,'price':64}[key]*max(1,FONT_SCALE)
            if c.get('type'):return (52 if c['type']=='number' else 64 if c['type']=='image' else 56)*max(1,FONT_SCALE)
            return readable_width(c)
        for gi,((has_image,unit),products) in enumerate(groups):
            cs=[c for c in columns if 'sharedTerms' in q or c['key']!='image' or has_image]
            # Prefer the editor's continuous product table. Narrow cell padding
            # before moving fields out of their configured columns.
            def compact_minimum(c):
                if c.get('type'):return (38 if c['type']=='number' else 42 if c['type']=='image' else 50 if LANGUAGE=='zh' else 56)*max(1,FONT_SCALE)
                return {'index':24,'name':50 if LANGUAGE=='zh' else 60,'model':54,'image':42,'spec':64,'quantity':48,'price':55,'amount':55}.get(c['key'],50)*max(1,FONT_SCALE)
            compact_table=sum(adaptive_minimum(c) for c in cs)>w and sum(compact_minimum(c) for c in cs)<=w
            minimum=compact_minimum if compact_table else adaptive_minimum
            cell_padding=3 if compact_table else 4 if LANGUAGE=='vi' else 8
            overflow=[]
            candidates=list(cs)
            inline=list(candidates)
            if sum(minimum(c) for c in inline)>w:
                inline=[c for c in candidates if not c.get('type')]
                if sum(minimum(c) for c in inline)>w:
                    inline=[c for c in cs if c['key'] in ('index','name','quantity','price','amount')]
                for c in candidates:
                    if c in inline:continue
                    if sum(minimum(x) for x in inline)+minimum(c)<=w:inline.append(c)
                    else:overflow.append(c)
                inline=[c for c in candidates if c in inline]
            if overflow:
                warnings.append('字段较多，超出可读列宽的内容已放在所属产品下方。')
            active_bands=[(inline,products)]
            for bi,(cols,band_products) in enumerate(active_bands):
                adaptive=LANGUAGE=='vi' or compact_table or bool(overflow) or mixed_units or any(c.get('type') for c in cols)
                widths=column_widths(cols,w,minwidth,weights if configured_widths or adaptive else None,minimum if adaptive else None)
                caption=' · '.join(x for x in [name, s['condition'].strip()] if x)
                units_label={'quantity':f'\n（{unit}）','price':f'\n（{currency}/{unit}）','amount':f'\n（{currency}）'}
                if LANGUAGE=='vi' and mixed_units:units_label={'price':f'\n({currency})','amount':f'\n({currency})'}
                header=[paragraph(c['label']+units_label.get(c['key'],''),8.3,True,HEADER_TEXT,TA_CENTER,latin=True) for c in cols]
                rows=[]; commands=[]; product_groups=[]
                if caption:
                    rows.append([paragraph(caption,10,True)]+['']*(len(cols)-1));commands.extend([('SPAN',(0,0),(-1,0)),('BACKGROUND',(0,0),(-1,0),PALE)])
                header_idx=len(rows);rows.append(header); repeats=len(rows)
                commands.extend([('BACKGROUND',(0,header_idx),(-1,header_idx),HEADER_FILL),('VALIGN',(0,repeats),(-1,-1),'MIDDLE'),('ALIGN',(0,repeats),(-1,-1),'CENTER')])
                if LANGUAGE=='vi':commands.extend([('VALIGN',(0,header_idx),(-1,header_idx),'MIDDLE'),('LEFTPADDING',(0,0),(-1,-1),4),('RIGHTPADDING',(0,0),(-1,-1),4),('TOPPADDING',(0,header_idx),(-1,-1),6),('BOTTOMPADDING',(0,header_idx),(-1,-1),6)])
                if compact_table:commands.extend([('LEFTPADDING',(0,0),(-1,-1),cell_padding),('RIGHTPADDING',(0,0),(-1,-1),cell_padding),('VALIGN',(0,header_idx),(-1,header_idx),'MIDDLE')])
                for pi,p in band_products:
                    product_start=len(rows)
                    row=[];long_details=[]
                    for c,cw in zip(cols,widths):
                        k=c['key']; numeric=k in ('quantity','price','amount') or c.get('type')=='number'
                        if c.get('type'):
                            v=values(p,c); cell=image(v,min(cw-2*cell_padding,78),90) if c['type']=='image' and v else paragraph(v,9.3,align=TA_RIGHT if numeric else TA_LEFT,latin=numeric)
                            if c['type']!='image' and len(v)>400:
                                long_details.append((c['label'],[paragraph(v,9.3)]));cell=paragraph('详见本产品下方明细',8.8)
                        elif k=='image':
                            value=s.get('image','') if grouped else p['image']
                            cell=image(value,cw-2*cell_padding,64 if sum(len(sc['products']) for sc in q['schemes'])<=2 else 88) if value else paragraph('' if grouped else '—',8.8,align=TA_CENTER)
                        elif k=='spec':
                            parts=[paragraph(v,9.3) for v in [p['spec']] if v.strip()]
                            for f in p['extras']:
                                if not visible(f) or f.get('columnKey') or not f['value'].strip():continue
                                parts.append(paragraph(f['label']+'：'+('' if f['type']=='image' else field_text(f)),9.3))
                                if f['type']=='image':parts.append(image(f['value'],cw-2*cell_padding,90))
                            cell=parts
                            if len(p['spec'])+sum(len(field_text(f)) for f in p['extras'] if visible(f) and not f.get('columnKey') and f['type']!='image')>400:
                                long_details.append(('规格与配件',parts));cell=paragraph('详见本产品下方明细',8.8)
                        else:
                            v={'hs':p.get('hsCode',''),'index':f'{pi+1:02d}','name':p['name'],'model':p['model'],'quantity':format(Decimal(p['quantity']),',f') if p['quantity'] else '—','price':p['price'],'amount':fmt(money(Decimal(p['quantity'] or '0')*Decimal(p['price']),currency),currency)}.get(k,'')
                            if mixed_units and k=='quantity' and p['quantity']:v+=('\n' if LANGUAGE=='vi' else ' ')+p['unit'].strip()
                            if mixed_units and k=='price':v+='/'+p['unit'].strip()
                            cell=paragraph(v,10 if numeric else 8.8 if LANGUAGE=='vi' and k=='name' else 9.3,bold=k in ('name','amount'),align=TA_RIGHT if numeric else TA_CENTER if k=='index' else TA_LEFT,latin=numeric or k in ('index','hs') or (adaptive and k=='model'))
                            if k=='model':cell=model_paragraph(v,cw-2*cell_padding-1.5,latin=adaptive)
                        row.append(cell)
                    anchors=[j for j,c in enumerate(cols) if c['key'] in ('index','name')]
                    rows.extend(row_chunks(row,widths,anchors,padding=cell_padding))
                    supplemental=[]
                    for c in overflow:
                        if c.get('type'):
                            value=values(p,c)
                            if not value.strip():continue
                            if c['type']=='image':supplemental.extend(image_field(c['label']+'：',value,w-16))
                            else:supplemental.append(paragraph(c['label']+'：'+value,9.3,latin=c['type']=='number'))
                        elif c['key']=='image' and (p['image'] or (grouped and pi==0 and s.get('image'))):supplemental.extend(image_field(c['label']+'：',s.get('image') if grouped else p['image'],w-16))
                        elif c['key']=='model' and p['model']:supplemental.append(paragraph(c['label']+'：'+p['model'],9.3))
                        elif c['key']=='spec':
                            if p['spec'].strip():supplemental.append(paragraph(c['label']+'：'+p['spec'],9.3))
                            for f in p['extras']:
                                if not visible(f) or f.get('columnKey') or not f['value'].strip():continue
                                if f['type']=='image':supplemental.extend(image_field(f['label']+'：',f['value'],w-16))
                                else:supplemental.append(paragraph(f['label']+'：'+field_text(f),9.3))
                    if supplemental:long_details.append(('补充信息',supplemental))
                    for label,content in long_details:
                        for ci,chunk in enumerate(cell_chunks(content,w-16,300)):
                            title=f"{'Sản phẩm' if LANGUAGE=='vi' else '产品'} {pi+1:02d} · {p['name']} · {VI_LABELS.get(label,label) if LANGUAGE=='vi' else label}"+((' (tiếp)' if LANGUAGE=='vi' else '（续）') if ci else '')
                            rows.append([[paragraph(title,9.3,True),Spacer(1,4)]+chunk]+['']*(len(cols)-1))
                            commands.append(('SPAN',(0,len(rows)-1),(-1,len(rows)-1)))
                    product_groups.append((product_start,len(rows)-1))
                # Merge a product's identity cells when its rows fit together.
                # Longer products repeat identity on continuation rows instead of creating an unsplittable span.
                if grouped and not overflow and all(end==start for start,end in product_groups):
                    identity_table=table(rows,widths,repeats,commands);identity_table.wrap(w,100000)
                    if identity_table._height<=doc.height-50:
                        for col_index,c in enumerate(cols):
                            if c['key'] in ('name','image') and len(rows)>repeats+1:
                                commands.append(('SPAN',(col_index,repeats),(col_index,len(rows)-1)))
                final=(gi==len(groups)-1 and bi==len(active_bands)-1)
                if final:
                    fields=[f for f in s['extras'] if visible(f) and f['value'].strip()]
                    if fields:
                        for f in fields:
                            label=(name or localized_label('本方案'))+'｜'+f['label']+'：'
                            content=image_field(label,f['value'],w-16) if f['type']=='image' else [paragraph(label+field_text(f))]
                            for chunk in cell_chunks(content,w-16):
                                rows.append([chunk]+['']*(len(cols)-1));commands.append(('SPAN',(0,len(rows)-1),(-1,len(rows)-1)))
                    charge_start=len(rows)
                    amount_index=next((i for i,c in enumerate(cols) if c['key']=='amount'),len(cols)-1)
                    label_index=0 if amount_index>=2 else amount_index+1
                    label_end=amount_index-1 if amount_index>=2 else len(cols)-1
                    def summary_row(label,value,bold=False):
                        cells=[paragraph(label,9.3,bold),paragraph(value,10.5 if bold else 9.3,bold,RED if bold else BLUE,TA_RIGHT,latin=True)]
                        for chunk in row_chunks(cells,[sum(widths[label_index:label_end+1]),widths[amount_index]]):
                            row=['']*len(cols)
                            row[label_index],row[amount_index]=chunk
                            rows.append(row)
                            if label_end>label_index:commands.append(('SPAN',(label_index,len(rows)-1),(label_end,len(rows)-1)))
                    for f in s['fees']:
                        label=localized_label('固定费用：') if '另收' in f['name'] else localized_label('固定费用（另收）：')
                        summary_row(label+f['name'],fmt(money(f['amount'],currency),currency)+' '+currency)
                    if s['discount']:
                        summary_row(localized_label('折扣金额'),'- '+fmt(discount,currency)+' '+currency)
                    if order and s.get('aggregateTiers') is not False:
                        total_label=s.get('totalLabel','').strip() or localized_label('报价合计' if DOC=='quotation' else '订单合计' if DOC else '本款合计' if grouped else '本方案合计' if multiple else '报价合计')
                        if s.get('showQuantityTotal') and not mixed_units:
                            count=sum((Decimal(p['quantity']) for p in s['products']),Decimal(0))
                            total_label+=f' ({count:,f} {unit})'
                        summary_row(total_label,fmt(total,currency)+' '+currency,True)
                        commands.append(('BACKGROUND',(0,len(rows)-1),(-1,len(rows)-1),PALE))
                        # Keep normal charges with the preceding detail. For long
                        # fee text, protect only the suffix that fits one page.
                        measured=table(rows,widths,repeats,commands)
                        measured.wrap(w,100000)
                        heights=measured._rowHeights
                        protected=max(repeats,charge_start-1)
                        available=doc.height-sum(heights[:repeats])
                        while protected<len(rows)-2 and sum(heights[protected:])>available:
                            protected+=1
                        commands.append(('NOSPLIT',(0,protected),(-1,len(rows)-1)))
                measured=table(rows,widths,repeats,commands);measured.wrap(w,100000)
                available=doc.height-sum(measured._rowHeights[:repeats])
                for start,end in product_groups:
                    if end>start and sum(measured._rowHeights[start:end+1])<=available:
                        commands.append(('NOSPLIT',(0,start),(-1,end)))
                if final and order and product_groups:
                    start=product_groups[-1][0]
                    if sum(measured._rowHeights[start:])<=available:
                        commands.append(('NOSPLIT',(0,start),(-1,len(rows)-1)))
                if grouped and measured._height<=doc.height:commands.append(('NOSPLIT',(0,0),(-1,-1)))
                t=table(rows,widths,repeats,commands);t.splitInRow=0;story.append(t);story.append(Spacer(1,7))
    modules['产品报价方案']=story;story=[Spacer(1,5)]
    shared='sharedTerms' in q
    blocks=[(tuple(t['text'].strip() for t in q['sharedTerms'] if t['text'].strip()),[])] if shared and any(t['text'].strip() for t in q['sharedTerms']) else [] if shared else terms_blocks(q['schemes'])
    for block_index,(lines,names) in enumerate(blocks):
        single_scope=q['schemes'][0]['name'].strip() if not multiple and not shared else ''
        chapter_rows=1 if block_index==0 else 0
        terms=[[paragraph(headings['条款与说明']+(' · '+single_scope if single_scope else ''),10,True,HEADER_TEXT)]] if chapter_rows else []
        term_styles=[('BACKGROUND',(0,0),(-1,0),HEADER_FILL)] if chapter_rows else []
        repeats=chapter_rows
        if multiple and not shared:
            title=localized_label('共同条款') if len(names)==len(q['schemes']) else (localized_label('共同条款（适用于：')+'、'.join(names)+'）') if len(names)>1 else names[0]
            title_rows=row_chunks([paragraph(title,9.3,True)],[w])
            terms.extend(title_rows)
            term_styles.extend([('BACKGROUND',(0,chapter_rows),(0,len(terms)-1),PALE),('NOSPLIT',(0,len(terms)-1),(0,len(terms)))])
            # Ordinary scope captions repeat with this block's table on each
            # continuation page. Very long captions use a short unique index.
            if len(title_rows)==1:repeats=chapter_rows+1
            else:
                indexes=[]
                for i,s in enumerate(q['schemes']):
                    original=term_lines(s)
                    if tuple(original)==lines:indexes.append(str(i+1))
                scope=localized_label('适用于第 ')+'、'.join(indexes)+localized_label(' 个报价方案（名称见本块标题）')
                terms.insert(chapter_rows,[paragraph(scope,8.8,True)])
                repeats=chapter_rows+1
                term_styles=([('BACKGROUND',(0,0),(-1,0),HEADER_FILL)] if chapter_rows else [])+[('BACKGROUND',(0,chapter_rows),(0,len(title_rows)+chapter_rows),PALE)]
        for n,line in enumerate(lines):terms.extend(row_chunks([paragraph(f'{n+1}. '+line)],[w]))
        term_table=table(terms,[w],repeats,term_styles)
        term_table.wrap(w,100000)
        if term_table._height<=doc.height/2:
            term_table.splitByRow=0;term_table.splitInRow=0
        story.append(term_table)
    if not blocks:story.extend([section(headings['条款与说明'],w),paragraph('—')])
    modules['条款与说明']=document_closing(q,headings['条款与说明'],w) if DOC else story
    story=[]
    for key in sections:
        if key=='页脚':continue
        if key=='客户与报价信息' and story and sections!=MODULES:story.append(Spacer(1,12))
        story.extend(modules[key])
    # A last-module spacer must not create a page containing only a footer.
    while story and isinstance(story[-1],Spacer):story.pop()
    doc.build(story,canvasmaker=lambda *a,**kw:NumberedCanvas(*a,quote=q,margin=margin,**kw))
    return finish(q,target,warnings)

def finish(q,target,warnings):
    reader=PdfReader(str(target)); page_count=len(reader.pages)
    if page_count>100:raise ValueError('报价超过100页，请拆分后生成')
    pdf=pdfium.PdfDocument(str(target)); pages=[]
    for i in range(len(pdf)):
        dest=target.parent/f'page-{i+1}.png'; pg=pdf[i]; bitmap=pg.render(scale=1.5); im=bitmap.to_pil(); im.save(dest);pages.append({'file':dest.name,'width':im.width,'height':im.height}); bitmap.close();pg.close()
    pdf.close()
    return {'pageCount':page_count,'pages':pages,'warnings':list(dict.fromkeys(warnings)),'sha256':hashlib.sha256(target.read_bytes()).hexdigest(),'language':LANGUAGE,'rendererVersion':'trade-kit-bilingual-1.6.1','revision':q['revision'],'templateVersion':q['template']['version']}

if __name__=='__main__':
    try:
        q=json.load(sys.stdin); dest=Path(sys.argv[1]); dest.parent.mkdir(parents=True,exist_ok=True)
        result=render(q,dest);print(json.dumps(result,ensure_ascii=False))
    except Exception as e:
        print(str(e),file=sys.stderr);sys.exit(1)

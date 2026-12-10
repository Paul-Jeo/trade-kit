#!/usr/bin/env python3
"""Chinese application renderer, adapted from dongming-blue-1.2.0 visual contract.
Input: current app quote JSON on stdin. No currency conversion or translation.
"""
import base64, hashlib, io, json, os, re, sys
from pathlib import Path
from itertools import groupby, zip_longest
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
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas
from pypdf import PdfReader
import pypdfium2 as pdfium

STYLE = json.loads(Path(__file__).with_name('style-reference.json').read_text())
for key, f in STYLE['fonts'].items():
    path = os.environ.get('QUOTE_FONT_' + key.upper(), f['path'])
    if not Path(path).is_file():
        if not f.get('fallback'):raise ValueError('缺少报价字体，请配置 QUOTE_FONT_' + key.upper())
        fallback=f['fallback'];path=os.environ.get('QUOTE_FONT_'+fallback.upper(),STYLE['fonts'][fallback]['path'])
        pdfmetrics.registerFont(TTFont(key,path))
    else:pdfmetrics.registerFont(TTFont(key,path,subfontIndex=f.get('subfontIndex',0)))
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
# Sellers added as company profiles use the mainland registration label.
def registration_label(seller):return REGISTRATION_LABELS.get(seller,'统一社会信用代码：')
# The two original sellers keep the Vietnamese contact title; other companies name a local contact.
def partner_label(seller):return '越南业务联系方' if seller in REGISTRATION_LABELS else '当地联系方'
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
 '报 价 单':'BẢNG BÁO GIÁ','报价单 / QUOTATION':'BẢNG BÁO GIÁ / QUOTATION','越南业务联系方':'Đầu mối liên hệ tại Việt Nam','当地联系方':'Đầu mối liên hệ tại địa phương',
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

def company_label(q,text,language):
    if q.get('_companyTemplate') and language!='zh':
        return q.get('_labels',{}).get(text,{}).get(language,{}).get('text','').strip()
    return ''

def company_title(q,default,language):
    title=q['doc'].get('title','').strip() if q.get('_companyTemplate') else ''
    return (title if language=='zh' else company_label(q,title,language)) or default

def company_column_label(q,label,original,localize):
    if LANGUAGE=='zh':return label
    return company_label(q,label,LANGUAGE) or localize(original or label)

def company_page(q,left,top,bottom):
    size=A4
    if q.get('_companyTemplate'):
        if q['template']['paper']=='landscape':size=landscape(A4)
        left,top,bottom={'compact':(20,20,52),'wide':(40,40,60)}.get(q['template'].get('layoutOptions',{}).get('margin'),(left,top,bottom))
    return size,left,top,bottom

def company_font_scale(q):
    options=q['template'].get('layoutOptions',{}) if q.get('_companyTemplate') else {}
    return {'compact':.96,'large':1.12}.get(options.get('fontSize'),1)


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

def fit_quantity(cell, number, width):
    # Only shrink overflowing order quantities; untouched cells retain their exact metrics.
    measured=pdfmetrics.stringWidth(number,'latin',cell.style.fontSize)
    if measured>width:
        ratio=max(.1,width-.1)/measured
        cell.style.fontSize*=ratio;cell.style.leading*=ratio
        for frag in cell.frags:
            if hasattr(frag,'fontSize'):frag.fontSize*=ratio
    return cell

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

def seal_image(value,size):
    header,encoded=value.split(',',1)
    if header!='data:image/png;base64':raise ValueError('公司印章必须是 PNG 图片')
    raw=base64.b64decode(encoded,validate=True)
    with PILImage.open(io.BytesIO(raw),formats=['PNG']) as image:
        ink=ImageReader(image.convert('RGBA'))
    w,h=ink.getSize()
    scale=size/max(w,h)
    return ink,w*scale,h*scale

class SealOverlay(Flowable):
    _ZEROSIZE=True
    def __init__(self,value,size,dx,dy):
        super().__init__();self.width=self.height=0
        self.value=value;self.size=size;self.dx=dx;self.dy=dy
    def draw(self):
        ink,w,h=seal_image(self.value,self.size)
        x,y=self.dx-w/2,self.dy-h/2
        _,bottom=self.canv.absolutePosition(x,y)
        y+=max(0,self.canv.footer_line+4-bottom)
        self.canv.drawImage(ink,x,y,w,h,mask='auto')

def seller_seal(value,width,center,dy=0):
    size=min(38*mm,width-6)
    half=size/2+3
    return SealOverlay(value,size,min(width-half,max(half,center)),dy)

def money(v, currency):
    d=Decimal(str(v or '0')); places=Decimal('1') if currency=='VND' else Decimal('.01')
    if not d.is_finite() or d<0: raise ValueError('金额应为非负有限数值')
    return d.quantize(places,rounding=ROUND_HALF_UP)

def fmt(v,currency): return f'{v:,.0f}' if currency=='VND' else f'{v:,.2f}'

NARROW_NBSP='\u202f'
NUMBER_SEPARATORS={'de':str.maketrans(',.','.,'),'es':str.maketrans(',.','.,'),'fr':str.maketrans(',.',NARROW_NBSP+',')}

def num(value, places=None):
    value=Decimal(value)
    text=format(value,',f' if places is None else f',.{places}f')
    return text.translate(NUMBER_SEPARATORS.get(LANGUAGE,{}))

def formal_money(value,currency):
    return num(value,0 if currency=='VND' else 2)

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
    if LANGUAGE in FORMAL_FOREIGN:return f'Incoterm: {trade}. All prices above are quoted on {trade} terms.'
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
    footer_line=37
    def __init__(self,*a,quote=None,margin=26,**kw):
        kw['invariant']=1; super().__init__(*a,**kw); self.saved=[]; self.quote=quote;self.margin=margin
    def showPage(self):
        self.saved.append(dict(self.__dict__)); self._startPage()
    def save(self):
        count=len(self.saved)
        for state in self.saved:
            self.__dict__.update(state); w,h=self._pagesize
            self.setStrokeColor(BLUE); self.setLineWidth(.5); self.line(self.margin,self.footer_line,w-self.margin,self.footer_line)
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
    configured=q['doc'].get('packingColumns') if q.get('_companyTemplate') else None
    if configured is not None:
        keys=['index','name','model','pack','perCarton','cartons','quantity','netWeight','grossWeight','volume']
        standard=[dict(key=k,label=l,visible=True) for k,l in zip(keys,labels)]
        if configured!=standard or any(company_label(q,label,LANGUAGE) for label in labels):
            return configured_packing_table(q,w,products,summary,configured,keys,labels,weights)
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

def configured_packing_table(q,w,products,summary,configured,keys,labels,weights):
    defaults=dict(zip(keys,zip(labels,weights)))
    defaults['size']=('纸箱尺寸',1)
    cols=[c for c in configured if c['visible']]
    if not cols:return []
    factors=[defaults[c['key']][1] for c in cols]
    widths=[w*x/sum(factors) for x in factors]
    rows=[[paragraph(company_column_label(q,c['label'],defaults[c['key']][0],localized_label),8,True,HEADER_TEXT,TA_CENTER) for c in cols]]
    for i,(p,r) in enumerate(zip(products,summary['rows'])):
        k=p['packing']
        values={**r,'index':f'{i+1:02d}','name':p['name'],'model':'\n'.join(x for x in [p['model'],p['spec']] if x.strip()),
                'pack':k['packing'],'perCarton':k['perCarton'],'size':'×'.join(k[x] for x in ('length','width','height')) if all(k.get(x) for x in ('length','width','height')) else '',
                'quantity':(format(Decimal(p['quantity']),',f')+' '+p['unit'].strip()) if p['quantity'] else ''}
        rows.append([paragraph(values[c['key']],8.8,bold=c['key']=='name',align=TA_LEFT if c['key'] in ('name','model','pack') else TA_RIGHT,latin=c['key'] not in ('name','model','pack')) for c in cols])
    totals={**summary['totals'],'name':localized_label('合计')}
    rows.append([paragraph(totals.get(c['key'],''),9.3,True,align=TA_LEFT if c['key']=='name' else TA_RIGHT,latin=True) for c in cols])
    return [table(rows,widths,1,[('BACKGROUND',(0,0),(-1,0),HEADER_FILL),('VALIGN',(0,0),(-1,-1),'MIDDLE'),('BACKGROUND',(0,-1),(-1,-1),PALE),('LEFTPADDING',(0,0),(-1,-1),4),('RIGHTPADDING',(0,0),(-1,-1),4)])]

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
    signature=[block]
    if DOC!='quotation' and q.get('seal'):
        overlay=seller_seal(q['seal'],w*.48,w*.24)
        overlay.dx+=w*.30
        signature.append(overlay)
    # A short remark list stays with the signature instead of leaving it alone on a page.
    if terms is not None:
        terms.wrap(w,100000)
        story.append(KeepTogether([terms]+signature) if terms._height<=200 else terms)
        if terms._height>200:story.extend(signature)
    else:story.extend(signature)
    return story

MODERN_TITLES={'quotation':('报价单','QUOTATION','BẢNG BÁO GIÁ'),'proforma':('形式发票','PROFORMA INVOICE','HÓA ĐƠN CHIẾU LỆ'),'commercial':('商业发票','COMMERCIAL INVOICE','HÓA ĐƠN THƯƠNG MẠI'),'packing':('装箱单','PACKING LIST','PHIẾU ĐÓNG GÓI')}
MUTED=HexColor('#5d6876')
def render_modern(q,target):
    """商务简约: company and logo top left, title and numbers top right, hairline tables."""
    global BLUE,MODERN
    if LANGUAGE not in ('zh','vi'):raise ValueError('这种版式只有中文和越南文，换成正式版式可以出其他语言')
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
    for v in [(L('地址：')+c['address']) if c['address'] else '',contact,(L('电子邮箱：')+c['email']) if c['email'] else '',(L(registration_label(d['seller']))+d['sellerRegistration']) if d['sellerRegistration'].strip() else '']:
        if v:lines.extend([Spacer(1,2),paragraph(v,8,color=MUTED)])
    logo=image(t.get('logo',''),50,50)
    # A quotation also names the Vietnamese contact under the seller.
    if DOC=='quotation' and c.get('partner','').strip():
        lines.extend([Spacer(1,4),paragraph(L(partner_label(d['seller']))+colon+c['partner']+((' · '+c['partnerAddress']) if c.get('partnerAddress','').strip() else ''),8,color=MUTED)])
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
    if DOC!='quotation' and q.get('seal'):
        overlay=seller_seal(q['seal'],w/2,w/4)
        overlay.dx+=w/2
        closing.append(overlay)
    story.append(KeepTogether(closing))
    doc.build(story,canvasmaker=lambda *a,**kw:NumberedCanvas(*a,quote=q,margin=margin,**kw))
    return finish(q,target,[])

# Formal layouts are isolated from the original renderer and its font metrics.
FORMAL_VI={
 '货物明细':'Chi tiết hàng hóa','大写金额':'Số tiền bằng chữ','盖章处':'Đóng dấu',
 '签字':'Chữ ký','港口':'Cảng','起运与目的地':'Tuyến vận chuyển',
 '原产地声明':'Tuyên bố xuất xứ','邮箱':'Email','WhatsApp':'WhatsApp',
 '统一社会信用代码':'Mã số doanh nghiệp','企业注册号':'Mã số doanh nghiệp',
 '货值':'Giá trị hàng hóa','发票总额':'Tổng giá trị hóa đơn','报价合计':'Tổng báo giá',
 '当地联系方':'Đầu mối liên hệ tại địa phương',
}
FORMAL_EN={'编号':'NO.','日期':'DATE','有效期至':'VALID UNTIL','PI 编号':'PI NO.','合同号':'S/C NO.','发票号':'INVOICE NO.',
 '地址':'ADDRESS','电话':'TEL','联系人':'CONTACT','邮箱':'EMAIL','WhatsApp':'WhatsApp','税号/注册号':'TAX ID',
 '卖方':'SELLER','买方':'BUYER','客户':'TO','收货人':'CONSIGNEE','发货人':'SHIPPER',
 '交易条件':'TERMS','币种':'CURRENCY','贸易术语':'INCOTERM','付款方式':'PAYMENT','交货期':'LEAD TIME',
 '运输信息':'SHIPMENT','运输方式':'VIA','车牌号/船名航次':'VEHICLE / VESSEL','发货日期':'SHIP DATE',
 '港口':'PORTS','起运与目的地':'ROUTE','起运地':'FROM','目的地':'TO','唛头':'SHIPPING MARKS',
 '原产地':'ORIGIN','货物明细':'DESCRIPTION OF GOODS','装箱明细':'PACKING DETAILS',
 '序号':'NO.','图片':'PHOTO','品名':'DESCRIPTION','规格与配件':'SPECIFICATION','HS 编码':'HS CODE',
 '数量':'QTY','单价':'UNIT PRICE','金额':'AMOUNT','包装':'PACKAGE','纸箱尺寸':'CTN SIZE CM',
 '箱数':'CTNS','净重':'N.W. KG','毛重':'G.W. KG','体积':'CBM','合计':'TOTAL','小计':'SUBTOTAL','折扣':'DISCOUNT',
 '大写金额':'AMOUNT IN WORDS','收款银行信息':'BENEFICIARY BANK','收款人':'BENEFICIARY','银行账号':'A/C NO.',
 '开户银行':'BANK','银行地址':'BANK ADDRESS','SWIFT':'SWIFT','备注':'REMARKS','条款与说明':'TERMS & CONDITIONS',
 '买方确认':'ACCEPTED BY','签字':'SIGNATURE','盖章处':'COMPANY SEAL','原产地声明':'DECLARATION OF ORIGIN',
 '越南业务联系方':'VIETNAM CONTACT','当地联系方':'LOCAL CONTACT','统一社会信用代码':'REGISTRATION NO.','企业注册号':'REGISTRATION NO.'}
# English, Spanish, German and French print only in the formal layout of the four order documents.
# Every label the formal layout prints has an entry in each language (checked by tests).
FORMAL_KEYS=('地址','联系人','电话','Zalo','WhatsApp','邮箱','统一社会信用代码','企业注册号','编号','日期','PI 编号','合同号','发票号','有效期至',
 '卖方','发货人','买方确认','签字','盖章处','越南业务联系方','当地联系方','收货人','买方','币种','贸易术语','付款方式','交货期','原产地','交易条件',
 '运输信息','运输方式','车牌号/船名航次','发货日期','港口','起运与目的地','起运地','目的地','唛头','装箱明细','货物明细','条款与说明',
 '序号','图片','品名','型号','规格与配件','HS 编码','数量','单价','金额','包装','纸箱尺寸','箱数','体积','毛重','净重',
 '合计','小计','货值','折扣','运费','保险费','报价合计','发票总额','大写金额','收款银行信息','收款人','银行账号','开户银行','SWIFT','银行地址','备注','原产地声明')
def formal_table_of(*values):return dict(zip(FORMAL_KEYS,values))
FORMAL_FOREIGN={
 'en':formal_table_of('Address','Contact','Tel','Zalo','WhatsApp','Email','Registration No.','Registration No.','No.','Date','PI No.','S/C No.','Invoice No.','Valid until',
  'Seller','Shipper','Accepted by buyer','Signature','Company seal','Vietnam contact','Local contact','Consignee','Buyer','Currency','Incoterm','Payment terms','Lead time','Origin','Terms of sale',
  'Shipment','Transport','Vehicle / vessel','Ship date','Ports','Route','From','To','Shipping marks','Packing details','Description of goods','Terms & conditions',
  'No.','Photo','Description','Model','Specification','HS code','Qty','Unit price','Amount','Package','Carton size (cm)','Cartons','Volume (CBM)','G.W. (kg)','N.W. (kg)',
  'Total','Subtotal','Goods value','Discount','Freight','Insurance','Quotation total','Invoice total','Amount in words','Beneficiary bank','Beneficiary','Account no.','Bank','SWIFT','Bank address','Remarks','Declaration of origin'),
 'es':formal_table_of('Dirección','Contacto','Teléfono','Zalo','WhatsApp','Correo electrónico','N.º de registro','N.º de registro','Número','Fecha','N.º de PI','N.º de contrato','N.º de factura','Válido hasta',
  'Vendedor','Expedidor','Aceptado por el comprador','Firma','Sello de la empresa','Contacto en Vietnam','Contacto local','Destinatario','Comprador','Moneda','Incoterm','Forma de pago','Plazo de entrega','Origen','Condiciones de venta',
  'Envío','Medio de transporte','Matrícula / buque y viaje','Fecha de envío','Puertos','Ruta','Lugar de salida','Destino','Marcas de envío','Detalle de embalaje','Descripción de la mercancía','Términos y condiciones',
  'N.º','Foto','Descripción','Modelo','Especificaciones','Código HS','Cantidad','Precio unitario','Importe','Embalaje','Medidas de la caja','Cajas','Volumen','Peso bruto','Peso neto',
  'Total','Subtotal','Valor de la mercancía','Descuento','Flete','Seguro','Total de la cotización','Total de la factura','Importe en letras','Datos bancarios','Beneficiario','N.º de cuenta','Banco','SWIFT','Dirección del banco','Observaciones','Declaración de origen'),
 'de':formal_table_of('Adresse','Ansprechpartner','Telefon','Zalo','WhatsApp','E-Mail','Registernummer','Registernummer','Nummer','Datum','PI-Nr.','Vertrags-Nr.','Rechnungs-Nr.','Gültig bis',
  'Verkäufer','Versender','Bestätigt vom Käufer','Unterschrift','Firmenstempel','Ansprechpartner in Vietnam','Ansprechpartner vor Ort','Empfänger','Käufer','Währung','Incoterm','Zahlungsbedingungen','Lieferzeit','Ursprungsland','Verkaufsbedingungen',
  'Versand','Versandart','Kennzeichen / Schiff und Reise','Versanddatum','Häfen','Route','Versandort','Bestimmungsort','Versandmarkierung','Verpackungsdetails','Warenbeschreibung','Bedingungen und Hinweise',
  'Pos.','Bild','Bezeichnung','Modell','Spezifikation','HS-Code','Menge','Einzelpreis','Betrag','Verpackung','Kartonmaße','Kartons','Volumen','Bruttogewicht','Nettogewicht',
  'Summe','Zwischensumme','Warenwert','Rabatt','Fracht','Versicherung','Angebotssumme','Rechnungsbetrag','Betrag in Worten','Bankverbindung','Begünstigter','Kontonummer','Bank','SWIFT','Bankadresse','Bemerkungen','Ursprungserklärung'),
 'fr':formal_table_of('Adresse','Contact','Téléphone','Zalo','WhatsApp','E-mail',"N° d'immatriculation","N° d'immatriculation",'Numéro','Date','N° de PI','N° de contrat','N° de facture',"Valable jusqu'au",
  'Vendeur','Expéditeur',"Bon pour accord de l'acheteur",'Signature',"Cachet de l'entreprise",'Contact au Vietnam','Contact local','Destinataire','Acheteur','Devise','Incoterm','Conditions de paiement','Délai de livraison','Origine','Conditions de vente',
  'Expédition','Mode de transport','Immatriculation / navire et voyage',"Date d'expédition",'Ports','Itinéraire','Lieu de départ','Destination',"Marques d'expédition",'Détail du colisage','Désignation des marchandises','Conditions et remarques',
  'N°','Photo','Désignation','Modèle','Spécifications','Code SH','Quantité','Prix unitaire','Montant','Emballage','Dimensions du carton','Cartons','Volume','Poids brut','Poids net',
  'Total','Sous-total','Valeur des marchandises','Remise','Fret','Assurance','Total du devis','Total de la facture','Montant en lettres','Coordonnées bancaires','Bénéficiaire','N° de compte','Banque','SWIFT','Adresse de la banque','Remarques',"Déclaration d'origine"),
}
FORMAL_TITLES={'en':{'quotation':'QUOTATION','proforma':'PROFORMA INVOICE','commercial':'COMMERCIAL INVOICE','packing':'PACKING LIST'},
 'es':{'quotation':'COTIZACIÓN','proforma':'FACTURA PROFORMA','commercial':'FACTURA COMERCIAL','packing':'LISTA DE EMPAQUE'},
 'de':{'quotation':'ANGEBOT','proforma':'PROFORMARECHNUNG','commercial':'HANDELSRECHNUNG','packing':'PACKLISTE'},
 'fr':{'quotation':'DEVIS','proforma':'FACTURE PRO FORMA','commercial':'FACTURE COMMERCIALE','packing':'LISTE DE COLISAGE'}}
FORMAL_PAGES={'en':'Page {n} of {count}','es':'Página {n} de {count} · Page {n} of {count}','de':'Seite {n} von {count} · Page {n} of {count}','fr':'Page {n} sur {count} · Page {n} of {count}'}
# The English sentence follows on its own line; English documents print only that one.
FORMAL_ORIGIN={'en':'','es':'Certificamos que la mercancía arriba descrita es originaria de {origin} y que esta factura es veraz y correcta.',
 'de':'Wir bestätigen, dass die oben beschriebenen Waren ihren Ursprung in {origin} haben und diese Rechnung wahr und richtig ist.',
 'fr':'Nous certifions que les marchandises décrites ci-dessus sont originaires de {origin} et que la présente facture est sincère et exacte.'}
def foreign():return LANGUAGE in FORMAL_FOREIGN
# English documents drop the small English caption that would repeat the label; in the other
# new languages it is dropped when the local word is the same ("Signature", "Subtotal").
def same_words(a,b):return re.sub(r'[^\w]','',a.casefold())==re.sub(r'[^\w]','',b.casefold())
def english_caption(text,local=''):return '' if LANGUAGE=='en' or (local and foreign() and same_words(text,local)) else text

def amount_in_words(value,currency):
    names={'USD':'US DOLLARS','CNY':'CHINESE YUAN','EUR':'EUROS','VND':'VIETNAMESE DONG'}
    if currency not in names:raise ValueError('不支持的大写金额币种')
    small='ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN'.split()
    tens='ZERO TEN TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY'.split()
    def words(n):
        if n<20:return small[n]
        if n<100:return tens[n//10]+(' '+small[n%10] if n%10 else '')
        if n<1000:return small[n//100]+' HUNDRED'+(' AND '+words(n%100) if n%100 else '')
        for scale,name in [(10**15,'QUADRILLION'),(10**12,'TRILLION'),(10**9,'BILLION'),(10**6,'MILLION'),(1000,'THOUSAND')]:
            if n>=scale:return words(n//scale)+' '+name+((' AND ' if n%scale<100 else ' ')+words(n%scale) if n%scale else '')
    value=money(value,currency);integer=int(value);cents=int((value-integer)*100)
    return 'SAY '+names[currency]+' '+words(integer)+(' AND CENTS '+words(cents) if cents else '')+' ONLY.'

def formal_colors(q):
    colors={k:HexColor(v) for k,v in STYLE['formal']['colors'].items()}
    if q['template'].get('accent'):colors['navy']=colors['doc-qt']=HexColor(q['template']['accent'])
    return colors

# Text runs retain script-specific fonts, tracking and Chinese line-break rules.
FORMAL_NO_START=set('，。、；：？！）］｝〉》」』】〕〗〙〛’”％‰…,.!?;:%)]}')
FORMAL_NO_END=set('（［｛〈《「『【〔〖〘〚‘“([{')
FORMAL_CJK=re.compile(r'[\u2e80-\u9fff\uff00-\uffef■□]')

def formal_runs(value,size=8.25,bold=False,serif=False,color=None,tracking=0):
    zh='zh_serif' if serif else ('zh_bold' if bold else 'zh')
    latin='latin_serif' if serif else ('latin_bold' if bold else 'latin')
    color=color or HexColor(STYLE['formal']['colors']['ink'])
    return [(text,zh if FORMAL_CJK.search(text) else latin,size,color,tracking)
            for text in re.findall(r'[\u2e80-\u9fff\uff00-\uffef■□]+|[^\u2e80-\u9fff\uff00-\uffef■□]+',str(value))]

class FormalText(Flowable):
    def __init__(self,runs,leading,align=TA_LEFT):
        super().__init__();self.runs=runs;self.leading=leading
        if FONT_SCALE!=1:
            self.runs=[(text,font,size*FONT_SCALE,color,tracking*FONT_SCALE) for text,font,size,color,tracking in runs]
            self.leading*=FONT_SCALE
        self.style=ParagraphStyle('formal',alignment=align)
        self.text=''.join(r[0] for r in runs);self.lines=[]
    def glyphs(self):
        return [(ch,*run[1:]) for run in self.runs for ch in run[0]]
    @staticmethod
    def measure(chars):
        return sum(pdfmetrics.stringWidth(ch,font,size)+tracking for ch,font,size,color,tracking in chars)-(chars[-1][4] if chars else 0)
    @staticmethod
    def boundary(left,right):
        if LANGUAGE=='fr' and NARROW_NBSP in (left[0],right[0]):return False
        if right[0] in FORMAL_NO_START or left[0] in FORMAL_NO_END:return False
        return left[0].isspace() or right[0].isspace() or bool(FORMAL_CJK.search(left[0]+right[0])) or left[0] in '-/×'
    def wrap(self,width,height):
        self.width=width;self.lines=[];source=self.glyphs();start=0
        while start<len(source):
            if source[start][0]=='\n':self.lines.append([]);start+=1;continue
            end=start;used=0
            while end<len(source) and source[end][0]!='\n':
                ch,font,size,color,tracking=source[end]
                advance=pdfmetrics.stringWidth(ch,font,size)+tracking
                if used+advance-tracking>width+.001 and end>start:break
                used+=advance;end+=1
            stop=end
            if end<len(source) and source[end][0]!='\n':
                candidates=[j for j in range(start+1,end+1) if self.boundary(source[j-1],source[j])]
                if candidates:stop=candidates[-1]
                else:
                    # A long identifier may break, but closing punctuation stays with its predecessor.
                    while stop>start+1 and (source[stop][0] in FORMAL_NO_START or source[stop-1][0] in FORMAL_NO_END):stop-=1
            line=source[start:stop]
            while line and line[-1][0].isspace() and not (LANGUAGE=='fr' and line[-1][0]==NARROW_NBSP):line.pop()
            self.lines.append(line);start=stop
            if start<len(source) and source[start][0]=='\n':start+=1
            else:
                while start<len(source) and source[start][0]==' ':start+=1
        self.height=max(1,len(self.lines))*self.leading
        return width,self.height
    def split(self,width,height):
        self.wrap(width,height);count=int(height//self.leading)
        if count<1 or count>=len(self.lines):return []
        def fragment(lines):
            runs=[]
            for i,line in enumerate(lines):
                if i:runs.append(('\n','latin',8.25,HexColor('#14213d'),0))
                runs.extend(line)
            return FormalText(runs,self.leading,self.style.alignment)
        return [fragment(self.lines[:count]),fragment(self.lines[count:])]
    def minWidth(self):return max((pdfmetrics.stringWidth(ch,font,size) for ch,font,size,_,_ in self.glyphs()),default=0)
    def draw(self):
        c=self.canv
        for index,line in enumerate(self.lines):
            width=self.measure(line);x=0 if self.style.alignment==TA_LEFT else (self.width-width)/2 if self.style.alignment==TA_CENTER else self.width-width
            y=self.height-(index+1)*self.leading+(self.leading-max((r[2] for r in line),default=8.25))*.5
            groups=[]
            for ch,font,size,color,tracking in line:
                if groups and groups[-1][1:]==(font,size,color,tracking):groups[-1]=(groups[-1][0]+ch,font,size,color,tracking)
                else:groups.append((ch,font,size,color,tracking))
            for text,font,size,color,tracking in groups:
                obj=c.beginText(x,y);obj.setFont(font,size);obj.setFillColor(color);obj.setCharSpace(tracking);obj.textOut(text);c.drawText(obj)
                x+=pdfmetrics.stringWidth(text,font,size)+len(text)*tracking

def formal_p(value,size=8.25,bold=False,serif=False,color=None,align=TA_LEFT,tracking=0,leading=None):
    return FormalText(formal_runs(value,size,bold,serif,color,tracking),leading or size*16/11,align)

def formal_local(label):
    if foreign():return FORMAL_FOREIGN[LANGUAGE].get(label,label)
    return {'运费':'Cước vận chuyển','保险费':'Phí bảo hiểm'}.get(label,FORMAL_VI.get(label,VI_LABELS.get(label,label))) if LANGUAGE=='vi' else label

def formal_label(label,color=None,stack=False,english=None,width=None,local=None):
    local=formal_local(label) if local is None else local;en=english if english is not None else english_caption(FORMAL_EN.get(label,''))
    if foreign() and en and same_words(en,local):en=''
    size=6.75 if stack else 6.375;en_size=5.625 if stack else 6.375
    runs=formal_runs(local,size,True,color=color,tracking=size*.04)
    if en or not foreign():
        runs+=formal_runs('\n' if stack else '  ',size)
        runs+=formal_runs(en.upper(),en_size,True,color=color or HexColor(STYLE['formal']['colors']['ink-muted']),tracking=en_size*.12)
    if stack and width is not None:
        fitted=[]
        for text,font,size,ink,tracking in runs:
            if text!='\n':
                natural=pdfmetrics.stringWidth(text,font,size)
                tracking=min(tracking,max(0,(width-natural)/max(1,len(text)-1)))
                if natural>width:size*=width/natural
            fitted.append((text,font,size,ink,tracking))
        runs=fitted
    return FormalText(runs,9)

def formal_title_vi(text,width,color,max_width=None):
    title=formal_p(text,16.5,serif=True,color=color,align=TA_RIGHT,tracking=.66,leading=27)
    natural=FormalText.measure(title.glyphs())
    size=max(15,min(16.5,16.5*(width-.1)/max(1,natural)))
    title=formal_p(text,size,serif=True,color=color,align=TA_RIGHT,tracking=size*.04,leading=27)
    measured=max(width,FormalText.measure(title.glyphs())+.1)
    return title,min(measured,max_width) if max_width else measured

def formal_mixed(label,en,size=7.5,color=None):
    if LANGUAGE=='en' or (foreign() and same_words(formal_local(label),en)):return formal_p(formal_local(label),size,color=color or HexColor(STYLE['formal']['colors']['ink-muted']),leading=11.25)
    return formal_p(formal_local(label)+' '+en,size,color=color or HexColor(STYLE['formal']['colors']['ink-muted']),leading=11.25)

class FormalSection(Flowable):
    def __init__(self,n,label,translation,width,colors,code,bilingual=False):
        super().__init__();self.width=width;self.colors=colors;self.keepWithNext=True
        self.parts=[formal_p(f'{n:02d}',9,serif=True,color=colors['doc-'+code],leading=12),
                    formal_p(label if bilingual else formal_local(label),8.25,True,tracking=8.25*.06,leading=12),
                    formal_p(translation.upper(),6.375,True,color=colors['ink-muted'],tracking=6.375*.14,leading=12)]
    def wrap(self,width,height):
        self.width=width;self.widths=[]
        for part in self.parts[:2]:self.widths.append(FormalText.measure(part.glyphs()))
        self.widths.append(min(FormalText.measure(self.parts[2].glyphs()),max(36,width-sum(self.widths)-30)))
        self.height=max(part.wrap(w,height)[1] for part,w in zip(self.parts,self.widths))+4.5
        return width,self.height
    def draw(self):
        x=0
        for part,w in zip(self.parts,self.widths):part.drawOn(self.canv,x,self.height-part.height);x+=w+6
        if x<self.width:
            self.canv.setStrokeColor(self.colors['rule']);self.canv.setLineWidth(.5);self.canv.line(x,self.height-7.5,self.width,self.height-7.5)

def formal_table(rows,widths,style=None,repeat=0,pad=6):
    t=Table(rows,colWidths=widths,repeatRows=repeat,splitByRow=1,splitInRow=0,hAlign='LEFT')
    t.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'TOP'),('LEFTPADDING',(0,0),(-1,-1),pad),('RIGHTPADDING',(0,0),(-1,-1),pad),('TOPPADDING',(0,0),(-1,-1),3),('BOTTOMPADDING',(0,0),(-1,-1),3)]+(style or [])))
    return t

class FormalRule(Flowable):
    def __init__(self,width,color,double=False,hair=False):
        super().__init__();self.width=width;self.height=0 if hair else 3;self.color=color;self.double=double;self.hair=hair
    def draw(self):
        c=self.canv;c.setStrokeColor(self.color);c.setLineWidth(.5 if self.hair else 1);c.line(0,self.height,self.width,self.height)
        if self.double:c.setLineWidth(.5);c.line(0,0,self.width,0)

class FormalTitleRule(Flowable):
    def __init__(self,color,center=False):
        super().__init__();self.color=color;self.center=center;self.height=0
    def wrap(self,width,height):self.width=width;return width,0
    def draw(self):
        x=(self.width-27)/2 if self.center else self.width-27
        self.canv.setStrokeColor(self.color);self.canv.setLineWidth(1.5);self.canv.line(x,0,x+27,0)

class FormalSeal(Flowable):
    def __init__(self,colors,contract=False,labels=None):
        super().__init__();self.width=self.height=66;self.colors=colors;self.contract=contract;self.labels=labels
    def draw(self):
        c=self.canv;c.saveState();c.setStrokeColor(self.colors['seal-red']);c.setLineWidth(.75);c.setDash(2,2);c.circle(33,33,32);c.restoreState()
        text='盖章处\nĐóng dấu' if self.contract else ('' if LANGUAGE=='en' else formal_local('盖章处')+'\n')+'COMPANY\nSEAL' if foreign() else (FORMAL_VI['盖章处'] if LANGUAGE=='vi' else '盖章处')+'\nCOMPANY\nSEAL'
        if self.labels:text='\n'.join(labels['seal'] for labels in self.labels)
        p=formal_p(text,6.375,color=self.colors['seal-red'],align=TA_CENTER);_,h=p.wrap(58,66);p.drawOn(c,4,(66-h)/2)

class FormalThumbnail(Flowable):
    def __init__(self,value,colors):
        super().__init__();self.width=self.height=30;self.picture=image(value,28,28);self.colors=colors
    def draw(self):
        c=self.canv;c.setFillColor(self.colors['paper-tint']);c.setStrokeColor(self.colors['rule']);c.setLineWidth(.5);c.rect(0,0,30,30,stroke=1,fill=1)
        self.picture.drawOn(c,(30-self.picture.drawWidth)/2,(30-self.picture.drawHeight)/2)

class FormalCanvas(NumberedCanvas):
    footer_line=32
    def __init__(self,*args,contract_labels=None,**kwargs):
        super().__init__(*args,**kwargs);self.contract_labels=contract_labels

    def save(self):
        count=len(self.saved);q=self.quote;colors=formal_colors(q);code={'quotation':'qt','proforma':'pi','commercial':'ci','packing':'pl','contract':'sc'}[q['docType']]
        for state in self.saved:
            self.__dict__.update(state);w,h=self._pagesize
            self.setFillColor(colors['doc-'+code]);self.rect(0,h-4.5,w,4.5,stroke=0,fill=1)
            self.setStrokeColor(colors['rule']);self.setLineWidth(.5);self.line(self.margin,self.footer_line,w-self.margin,self.footer_line)
            text=q['number']
            if self.contract_labels:text=' / '.join(labels['number'] for labels in self.contract_labels)+'  '+(text or BLANK)
            p=formal_p(text,6.375,color=colors['doc-'+code]);p.wrap(w/3,20);p.drawOn(self,self.margin,19)
            if code not in ('pl','sc'):
                x=self.margin+pdfmetrics.stringWidth(text,'latin',6.375*FONT_SCALE)+4
                p=formal_p('· '+q['currency'],6.375,color=colors['ink-muted']);p.wrap(70,20);p.drawOn(self,x,19)
            if code=='ci':
                p=formal_p('ORIGINAL' if foreign() else 'ORIGINAL 正本',6.375,True,color=colors['gold-ink'],align=TA_CENTER);p.wrap(110,20);p.drawOn(self,(w-110)/2,19)
            n=self._pageNumber
            page=f'第 {n} / {count} 页 · Trang {n} / {count}' if code=='sc' else FORMAL_PAGES[LANGUAGE].format(n=n,count=count) if foreign() else (f'Trang {n} / {count}' if LANGUAGE=='vi' else f'第 {n} / {count} 页')+f' · Page {n} of {count}'
            if self.contract_labels:page=f'第 {n} / {count} 页 · '+FORMAL_PAGES[LANGUAGE].split(' · ')[0].format(n=n,count=count)
            p=formal_p(page,6.375,color=colors['ink-muted'],align=TA_RIGHT);p.wrap(190,20);p.drawOn(self,w-self.margin-190,19)
            Canvas.showPage(self)
        Canvas.save(self)

FORMAL_FLAT=[('TOPPADDING',(0,0),(-1,-1),0),('BOTTOMPADDING',(0,0),(-1,-1),0)]
FORMAL_COMPANIES={
 '河北沙河市东明玻璃制品有限公司':'Công ty TNHH Sản phẩm Thủy tinh Đông Minh, Thành Sa, Tỉnh Hà Bắc',
 '越南华旺国际贸易有限责任公司':'Công ty TNHH Thương mại Quốc tế Hoa Vượng Việt Nam',
}
def formal_company_names(q):
    name=q.get('_companyZh',q['company'])['name'];translated=q.get('_vi',{}).get('company',{}).get('name','')
    # The English name leads; the Chinese name follows in small type.
    if foreign():return q['company']['name'],name if name!=q['company']['name'] else ''
    for zh,vi in FORMAL_COMPANIES.items():
        if name in (zh,vi):return zh,vi
    if LANGUAGE=='vi':translated=q['company']['name']
    return name,translated if translated!=name else ''

class FormalPanelHeading(Flowable):
    def __init__(self,label,color):super().__init__();self.label=label;self.color=color
    def wrap(self,width,height):
        self.width=width;self.height=self.label.wrap(width,height)[1]+7.5;return width,self.height
    def draw(self):
        self.label.drawOn(self.canv,0,7.5);self.canv.setStrokeColor(self.color);self.canv.setLineWidth(.5);self.canv.line(0,4.5,self.width,4.5)

class FormalKV(Flowable):
    def __init__(self,label,value):super().__init__();self.label=label;self.value=value
    def wrap(self,width,height):
        labelwidth=min(90,width*.42)
        self.table=formal_table([[self.label,self.value]],[labelwidth+6,width-labelwidth-6],FORMAL_FLAT,pad=0)
        self.width,self.height=self.table.wrap(width,height);self.height+=2.25
        return self.width,self.height
    def draw(self):self.table.drawOn(self.canv,0,2.25)

class FormalCaps(Flowable):
    def __init__(self,left,right,color):
        super().__init__();self.left=formal_p(left,6.375,color=color,tracking=.255,leading=9);self.right=formal_p(right,6.375,color=color,tracking=.255,leading=9,align=TA_RIGHT)
    def wrap(self,width,height):
        self.width=width;lw=FormalText.measure(self.left.glyphs());rw=FormalText.measure(self.right.glyphs())
        self.lw=width*lw/(lw+rw+6);self.rw=width-self.lw-6
        self.height=max(self.left.wrap(self.lw,height)[1],self.right.wrap(self.rw,height)[1]);return width,self.height
    def draw(self):self.left.drawOn(self.canv,0,0);self.right.drawOn(self.canv,self.width-self.rw,0)

class FormalLayout:
    def __init__(self,q,target,contract_labels=None):
        self.q=q;self.c=formal_colors(q);self.contract_labels=contract_labels
        pagesize,margin,top,bottom=company_page(q,36,36,54)
        self.w=pagesize[0]-2*margin
        self.code={'quotation':'qt','proforma':'pi','commercial':'ci','packing':'pl','contract':'sc'}[q['docType']]
        self.doc=BaseDocTemplate(str(target),pagesize=pagesize,leftMargin=margin,rightMargin=margin,topMargin=top,bottomMargin=bottom,title=q['number'],author=q['company']['name'])
        self.doc.addPageTemplates(PageTemplate(id='formal',frames=[Frame(margin,bottom,self.w,pagesize[1]-top-bottom,leftPadding=0,rightPadding=0,topPadding=0,bottomPadding=0)]))
    def section(self,n,zh,en=None):
        return FormalSection(n,zh,en if en is not None else FORMAL_EN.get(zh,''),self.w,self.c,self.code,bilingual=self.contract_labels is not None)
    def kv(self,label,value):
        if not str(value or '').strip():return []
        return [FormalKV(formal_mixed(label,FORMAL_EN.get(label,'').capitalize()),formal_p(value,7.5,leading=11.25))]
    def panels(self,columns,width=None,separate=False,weights=None):
        columns=[x for x in columns if x]
        if not columns:return []
        width=width or self.w;gap=9 if separate else 0
        weights=weights if weights and len(weights)==len(columns) else [1]*len(columns)
        widths=[(width-gap*(len(columns)-1))*x/sum(weights) for x in weights]
        if not separate:
            return [formal_table([columns],widths,[('BOX',(0,0),(-1,-1),.5,self.c['rule']),('INNERGRID',(0,0),(-1,-1),.5,self.c['rule']),('TOPPADDING',(0,0),(-1,-1),9),('BOTTOMPADDING',(0,0),(-1,-1),9)],pad=9)]
        cells=[];cw=[];style=[('TOPPADDING',(0,0),(-1,-1),6),('BOTTOMPADDING',(0,0),(-1,-1),9)]
        for column,w in zip(columns,widths):
            if cells:cells.append('');cw.append(gap)
            col=len(cells);cells.append([FormalPanelHeading(column[0],self.c['rule'])]+column[1:]);cw.append(w)
            style.append(('BOX',(col,0),(col,0),.5,self.c['rule']))
        return [formal_table([cells],cw,style,pad=9)]
    def header(self,contract=False):
        q=self.q;company=q['company'];d=q['doc'];right=195;labels=self.contract_labels
        if labels:company=q['_foreign']['company']
        if not contract and LANGUAGE!='zh':
            original=FORMAL_TITLES[LANGUAGE][q['docType']] if foreign() else MODERN_TITLES[q['docType']][2]
            vi_title,right=formal_title_vi(company_title(q,original,LANGUAGE),right,self.c['navy'],self.w*.55 if q.get('_companyTemplate') else None)
        left=self.w-right-15
        name,vi_name=(company['name'],q['company']['name']) if labels else formal_company_names(q)
        if labels and vi_name==name:vi_name=''
        brand=[formal_p(name,14.25,serif=True,leading=19.5)] if name.strip() else []
        if vi_name:brand.extend([Spacer(1,.75),formal_p(vi_name.upper(),6.375,True,color=self.c['ink-muted'],tracking=6.375*.14,leading=9)])
        contacts=[]
        contact_fields=[('地址','address'),('联系人','contact'),('电话','phone'),('Zalo','zalo'),('邮箱','email')]
        if (company.get('whatsapp') or '').strip():contact_fields.insert(4,('WhatsApp','whatsapp'))
        for label,key in contact_fields:
            if company.get(key):
                labeltext=label if contract and not labels else formal_local(label)
                if labels and key=='address':labeltext=labels[1]['address']
                runs=formal_runs(labeltext+' ',7.125,color=self.c['ink-muted'])+formal_runs(company[key],7.125,color=self.c['ink'])
                contacts.append(FormalText(runs,10.5))
            else:contacts.append('')
        reg=registration_label(d['seller']).rstrip('：')
        if d.get('sellerRegistration'):contacts.extend([formal_p((reg if contract and not labels else formal_local(reg))+' '+d['sellerRegistration'],7.125,color=self.c['ink-muted']), ''])
        if len(contacts)%2:contacts.append('')
        rows=[[contacts[i],'',contacts[i+1]] for i in range(0,len(contacts),2) if contacts[i] or contacts[i+1]]
        if rows:brand.extend([Spacer(1,6),formal_table(rows,[(left-15)*.55,15,(left-15)*.45],FORMAL_FLAT,pad=0)])
        tag=formal_table([[formal_p(self.code.upper(),6.375,True,color=self.c['on-navy'],align=TA_CENTER,tracking=6.375*.16,leading=9)]],[25],[('BACKGROUND',(0,0),(-1,-1),self.c['doc-'+self.code]),('TOPPADDING',(0,0),(-1,-1),1.5),('BOTTOMPADDING',(0,0),(-1,-1),1.5)],pad=4.5)
        title=[formal_table([['',tag]],[right-25,25],FORMAL_FLAT,pad=0),Spacer(1,4.5)]
        if not contract:
            zh,en,vi=MODERN_TITLES[q['docType']];is_vi=LANGUAGE!='zh';size=16.5 if is_vi else 22.5;en=english_caption(en)
            title.extend([vi_title if is_vi else formal_p(company_title(q,zh,'zh'),size,serif=True,color=self.c['navy'],align=TA_RIGHT,tracking=size*.18,leading=27),formal_p(en,7.5,True,color=self.c['ink-muted'],align=TA_RIGHT,tracking=2.4,leading=10.5),Spacer(1,6)])
            title.extend([FormalTitleRule(self.c['gold']),Spacer(1,6)])
        metas=[('编号',q['number']),('日期',q['date'])]
        if labels:
            places=[d.get('place') or '',q['_foreign']['doc'].get('place') or '']
            metas=[('number',q['number']),('date',q['date']),('place',' / '.join(dict.fromkeys(x.strip() for x in places if x.strip())))]
        elif contract:
            places=[d.get('place',''),q['_vi']['doc'].get('place','')]
            metas.append(('签订地点',' / '.join(dict.fromkeys(x for x in places if x.strip()))))
        else:metas.extend([('PI 编号',d.get('refs',{}).get('pi','') if self.code=='ci' else ''),('合同号',d.get('refs',{}).get('sc','')),('发票号',d.get('refs',{}).get('ci','') if self.code=='pl' else ''),('有效期至',d.get('validUntil',''))])
        rows=[]
        for label,value in metas:
            if not value and not contract:continue
            if labels:labelp=formal_label(labels[0][label],local=labels[0][label],english=labels[1][label])
            else:labelp=formal_label({'编号':'合同编号','日期':'签订日期','签订地点':'签订地点'}[label],english={'编号':'Số hợp đồng','日期':'Ngày ký','签订地点':'Địa điểm ký'}[label]) if contract else formal_label(label)
            rows.append([labelp,formal_p(value or BLANK,8.25,True,align=TA_RIGHT,leading=12)])
        label_width=min(105,max(FormalText.measure(row[0].glyphs())+12 for row in rows))
        title.append(formal_table(rows,[label_width,right-label_width],[('BACKGROUND',(0,0),(-1,-1),self.c['paper-tint']),('LINEBELOW',(0,0),(-1,-1),.5,self.c['paper']),('TOPPADDING',(0,0),(-1,-1),1.5),('BOTTOMPADDING',(0,0),(-1,-1),1.5)],pad=6))
        if q['template'].get('logo'):brand=[formal_table([[image(q['template']['logo'],39,39),brand]],[48,left-48],FORMAL_FLAT,pad=0)]
        h=formal_table([[brand,'',title]],[left,15,right],FORMAL_FLAT,pad=0)
        return [h,Spacer(1,6),FormalRule(self.w,self.c['rule-strong'],True),Spacer(1,15)]
    def signatures(self,contract=False):
        q=self.q;labels=self.contract_labels;half=(self.w-24)/2;has_seal=self.code not in ('qt','pi');who=half-75 if has_seal else half
        def cell(label,name,vi_name='',translation=None):
            names=[formal_label(label,english=translation),Spacer(1,3),formal_p(name or BLANK,7.875,True,leading=11.25)]
            if contract:names.append(formal_p(vi_name if vi_name!=name else ' ',7.125,color=self.c['ink-muted'],leading=10.5))
            lines=[Spacer(1,30),FormalRule(who,self.c['rule-strong'],hair=True),Spacer(1,3)]
            if labels:
                lines += [formal_p('授权代表签字 / '+formal_local('签字'),6.375,color=self.c['ink-muted'],leading=9),Spacer(1,21),FormalRule(who,self.c['rule-strong'],hair=True),Spacer(1,3),formal_p(labels[0]['date']+' / '+labels[1]['date'],6.375,color=self.c['ink-muted'],leading=9)]
            elif contract:
                lines += [formal_p('授权代表签字 / Đại diện được ủy quyền ký',6.375,color=self.c['ink-muted'],leading=9),Spacer(1,21),FormalRule(who,self.c['rule-strong'],hair=True),Spacer(1,3),formal_p('日期 / Ngày',6.375,color=self.c['ink-muted'],leading=9)]
            else:
                cap=FormalCaps(formal_local('签字')+english_caption(' Signature',formal_local('签字')),formal_local('日期')+english_caption(' Date',formal_local('日期')),self.c['ink-muted'])
                lines.append(cap)
            seal=[FormalSeal(self.c,contract,labels)]
            if contract and not labels:seal.extend([Spacer(1,3),formal_p('盖章（如适用）',6,color=self.c['ink-muted'],align=TA_CENTER,leading=9)])
            return names,lines,seal
        if labels:
            v=q['_foreign']
            seller=cell(labels[0]['seller'],q['company']['name'],v['company']['name'] or BLANK,labels[1]['seller'])
            buyer=cell(labels[0]['buyer'],q['customer'],v['customer'] or BLANK,labels[1]['buyer'])
        else:
            seller=cell('甲方（卖方）' if contract else ('发货人' if self.code=='pl' else '卖方'),q['company']['name'],q.get('_vi',{}).get('company',{}).get('name',''),'BÊN A (BÊN BÁN)' if contract else None)
            buyer=cell('乙方（买方）' if contract else '买方确认',q['customer'],q.get('_vi',{}).get('customer',''),'BÊN B (BÊN MUA)' if contract else None) if self.code in ('qt','pi','sc') else None
        cells=[seller,buyer] if contract else [buyer,seller]
        rows=[[],[]];widths=[who,9,66,24,who,9,66] if has_seal else [half,24,half];style=list(FORMAL_FLAT)
        for i,cell in enumerate(cells):
            if i:
                for row in rows:row.append('')
            names,lines,seal=cell if cell else ('','','')
            if cell is seller and self.code!='qt' and q.get('seal'):
                lines.insert(2,seller_seal(q['seal'],half,who/2))
            if has_seal:
                rows[0].extend([names,'',seal]);rows[1].extend([lines,'',''])
                col=i*4+2;style += [('SPAN',(col,0),(col,1)),('VALIGN',(col,0),(col,1),'BOTTOM')]
            else:
                rows[0].append(names);rows[1].append(lines)
        return [Spacer(1,24 if buyer else 15),formal_table(rows,widths,style,pad=0)]
    def build(self,story):
        self.doc.build(story,canvasmaker=lambda *a,**kw:FormalCanvas(*a,quote=self.q,margin=self.doc.leftMargin,contract_labels=self.contract_labels,**kw))

def formal_product_widths(cols,products,custom,custom_value,cur,width):
    # Fit compact columns to their printed values; give spare space to descriptions.
    compact={'index','hs','quantity','price','amount'}
    natural=[];minimum=[];flex=[]
    for key,label,_ in cols:
        is_image=key=='image' or custom.get(key,{}).get('type')=='image'
        values=[]
        for i,p in enumerate(products):
            qty=Decimal(p['quantity'] or 0)
            value=custom_value(p,key) if key in custom else {
                'index':f'{i+1:02d}','hs':p.get('hsCode',''),
                'quantity':num(qty)+' '+p['unit'] if p['quantity'] else '',
                'price':formal_money(money(p['price'],cur),cur) if p['price'] else '',
                'amount':formal_money(money(qty*Decimal(p['price'] or 0),cur),cur) if p['price'] and p['quantity'] else '',
            }.get(key,p.get(key,''))
            if not is_image:values.extend(str(value).splitlines())
        header=FormalText.measure(formal_p(formal_local(label),6.75,True).glyphs())+10
        content=max([0]+[FormalText.measure(formal_p(v,8.25,bold=key in ('name','amount')).glyphs())+10 for v in values])
        english=FORMAL_EN.get(label,'')+(' '+cur if key in ('price','amount') else '')
        english_width=FormalText.measure(formal_p(english.upper(),5.625,True).glyphs())+10
        low=40 if is_image else max(24,min(header,52),min(english_width,65))
        desired=40 if is_image else max(low,min(content,100 if key in compact else 185))
        natural.append(desired);minimum.append(desired if key in compact or is_image else min(low,30));flex.append(not is_image and key not in compact)
    total=sum(natural)
    if total<=width:
        weights=[max(1,n) if f else 0 for n,f in zip(natural,flex)]
        if not sum(weights):weights=natural
        return [n+(width-total)*weight/sum(weights) for n,weight in zip(natural,weights)]
    # Preserve compact values first, then proportionally wrap text when space is tight.
    result=list(natural);excess=total-width
    for indices in ([i for i,f in enumerate(flex) if f],list(range(len(cols)))):
        capacity=sum(result[i]-minimum[i] for i in indices)
        if capacity<=0:continue
        take=min(excess,capacity)
        for i in indices:result[i]-=take*(result[i]-minimum[i])/capacity
        excess-=take
        if excess<.001:return result
    return [v*width/sum(result) for v in result]

def check_glyphs(q):
    """A foreign document never prints a missing letter: the Latin fonts must hold every letter used."""
    texts=[]
    def walk(v,key=''):
        if isinstance(v,str):
            if key not in ('image','logo','value','printImages') or not v.startswith('data:'):texts.append(v)
        elif isinstance(v,dict):
            for k,x in v.items():walk(x,k)
        elif isinstance(v,list):
            for x in v:walk(x,key)
    if q.get('_companyTemplate'):
        walk({k:v for k,v in q.items() if k!='_labels'})
        labels=[q['doc'].get('title','')]+[c['label'] for s in q['schemes'] for c in s.get('productColumns',[])]
        labels.extend(c['label'] for c in q['doc'].get('packingColumns',[]) if c['visible'])
        texts.extend(company_label(q,label,LANGUAGE) for label in labels)
    else:walk(q)
    texts.extend(FORMAL_FOREIGN[LANGUAGE].values());texts.extend(FORMAL_TITLES[LANGUAGE].values());texts.append(FORMAL_PAGES[LANGUAGE]+FORMAL_ORIGIN[LANGUAGE])
    faces=[pdfmetrics.getFont(name).face.charToGlyph for name in ('latin','latin_bold','latin_serif')]
    missing=sorted({ch for text in texts for ch in text if not ch.isspace() and ord(ch)>=32 and not FORMAL_CJK.search(ch) and any(ord(ch) not in face for face in faces)})
    if missing:raise ValueError('字体里缺少这些字母：'+' '.join(missing)+'。请联系管理员更换字体后再生成。')

def check_formal_input(q):
    if LANGUAGE not in ('zh','vi') and not foreign():raise ValueError('不支持的语言')
    if LANGUAGE=='fr':
        # Older Latin fonts lack U+202F. Use their space glyph with a narrow advance and keep U+202F in the PDF text.
        code=ord(NARROW_NBSP)
        for name in ('latin','latin_bold','latin_serif'):
            face=pdfmetrics.getFont(name).face
            if code not in face.charToGlyph:
                face.charToGlyph[code]=face.charToGlyph[32]
                face.charWidths[code]=min(200,face.getCharWidth(32))
    if foreign():check_glyphs(q)
    validate_select_fields(q)

def formal_intro(layout):
    q=layout.q;c=layout.c;d=q['doc'];co=q['company'];cur=q['currency']
    story=layout.header()
    def party(label,name,address,contact='',phone='',registration='',note=''):
        content=[]
        if name.strip():content.extend([formal_p(name,8.25,True,leading=12),Spacer(1,1.5)])
        if address.strip():content.append(formal_p(address,7.5,color=c['ink-muted'],leading=11.25))
        attn=' · '.join(x for x in (contact,phone) if x.strip())
        if attn:content.append(formal_p(('Attn. ' if contact.strip() else '')+attn,7.5,color=c['ink-muted'],leading=11.25))
        if registration.strip():content.append(formal_p('Tax ID '+registration,7.5,color=c['ink-muted'],leading=11.25))
        if note.strip():content.append(formal_p(note,7.5,color=c['ink-muted'],leading=11.25))
        return [formal_label(label),Spacer(1,4.5)]+content if content else []
    contact=party(partner_label(d['seller']),co.get('partner',''),co.get('partnerAddress',''))
    if DOC=='quotation' and not contact:
        loading=d.get('loadingPlace','').strip()
        port_sep='：' if LANGUAGE=='zh' else ': '
        port_note=(formal_local('起运地')+port_sep+loading) if loading else ''
        contact=party('卖方',co.get('name',''),co.get('address',''),note=port_note)
    buyer=party('收货人' if DOC in ('commercial','packing') else '买方',q['customer'],d.get('buyerAddress',''),q['customerContact'],q['phone'],d.get('buyerRegistration',''))
    terms=[item for label,value in [('币种',cur),('贸易术语',d.get('incoterm','')),('付款方式',d.get('payment','')),('交货期',d.get('leadTime','')),('原产地',d.get('origin',''))] for item in layout.kv(label,value)] if DOC not in ('quotation','packing') else []
    story+=layout.panels([contact,buyer] if DOC=='quotation' else [buyer,[formal_label('交易条件'),Spacer(1,4.5)]+terms if terms else []])+[Spacer(1,15)]
    return story

def formal_totals(layout,subtotal):
    q=layout.q;w=layout.w;c=layout.c;cur=q['currency'];s=q['schemes'][0]
    fees=[(f['name'],money(f['amount'],cur)) for f in s['fees'] if str(f['amount']).strip()];discount=money(s.get('discount'),cur);charges=[(label,en,money(s[key],cur)) for key,label,en in [('freight','运费','Freight'),('insurance','保险费','Insurance')] if s.get(key,'').strip()];grand=subtotal+sum((v for _,v in fees),Decimal(0))-discount+sum((v for _,_,v in charges),Decimal(0))
    lines=[(formal_mixed('小计' if DOC=='quotation' else '货值','Subtotal' if DOC=='quotation' else 'Goods value',7.875),formal_money(subtotal,cur))]+[(formal_p(name,7.875,color=c['ink-muted']),formal_money(v,cur)) for name,v in fees]+([(formal_mixed('折扣','Discount',7.875),'− '+formal_money(discount,cur))] if discount else [])
    lines += [(formal_mixed(label,en,7.875),formal_money(v,cur)) for label,en,v in charges]
    tr=[[a,formal_p(b,7.875,align=TA_RIGHT)] for a,b in lines]+[[formal_p(formal_local('报价合计' if DOC=='quotation' else '发票总额')+english_caption(' Total'),8.25,True,color=c['ink']),formal_p(cur+' '+formal_money(grand,cur),12.75,serif=True,color=c['navy'],align=TA_RIGHT,leading=16.5)]]
    total=formal_table(tr,[87,108],[('LINEABOVE',(0,-1),(-1,-1),1,c['rule-strong']),('TOPPADDING',(0,-1),(-1,-1),6)],pad=0)
    total=[total,Spacer(1,2.25),FormalRule(195,c['rule-strong'],hair=True)]
    words=[formal_label('大写金额'),Spacer(1,3),formal_p(amount_in_words(grand,cur),7.125,True)] if DOC in ('proforma','commercial') else []
    box=layout.panels([words],w-210)[0] if words else ''
    return formal_table([[box,'',total]],[w-210,15,195],pad=0)

def formal_quotation_terms(layout,remarks,details=()):
    q=layout.q;w=layout.w;c=layout.c
    remarks=remarks+term_lines(q['schemes'][0])
    if not remarks and not details:return []
    closing=[Spacer(1,15),layout.section(2,'条款与说明')]
    closing.extend(details)
    if remarks:
        cells=[[formal_p(f'{i+1:02d}',6.75,color=c['doc-qt']),formal_p(text,7.125)] for i,text in enumerate(remarks)]
        closing.append(formal_table(cells,[18,w-18],pad=0))
    return closing

def render_formal(q,target):
    check_formal_input(q)
    layout=FormalLayout(q,target);w=layout.w;c=layout.c;d=q['doc'];cur=q['currency'];packing=DOC=='packing'
    story=formal_intro(layout)
    if DOC in ('commercial','packing'):
        columns=[]
        for label,fields in [('运输信息',[('运输方式','transport'),('车牌号/船名航次','vehicle'),('发货日期','shipDate')]),('港口' if not packing else '起运与目的地',[('起运地','loadingPlace'),('目的地','destination')]),('唛头',[('唛头','marks')])]:
            content=([formal_p(d['marks'],7.125)] if label=='唛头' and d.get('marks') else [item for text,key in fields for item in layout.kv(text,d.get(key,''))])
            if content:columns.append([formal_label(label)]+content)
        story+=layout.panels(columns,separate=True,weights=[1.3,1,1])+([Spacer(1,15)] if columns else [])
    story.append(layout.section(1,'装箱明细' if packing else '货物明细'))
    products=q['schemes'][0]['products'];s=q['schemes'][0];summary=q.get('_packing')
    hide_total=DOC=='quotation' and s.get('hideTotal')
    if packing and (not summary or len(summary['rows'])!=len(products)):raise ValueError('缺少装箱计算结果')
    has_image=d.get('showImages',True) and any(p.get('image') for p in products)
    defaults=[('index','序号',28),('image','图片',40),('name','品名',90),('model','型号',60),('spec','规格与配件',85),('hs','HS 编码',65),('quantity','数量',60),('price','单价',62),('amount','金额',72)]
    custom={col['key']:col for col in s.get('productColumns',[]) if col.get('type')}
    def custom_value(p,key):
        return next((field_text(f) for f in p['extras'] if visible(f) and f.get('columnKey')==key),'')
    packing_columns=d.get('packingColumns') if q.get('_companyTemplate') else None
    if packing:
        cols=[('index','序号',28),('name','品名',90),('model','型号',60),('pack','包装',42),('quantity','数量',54),('size','纸箱尺寸',58),('cartons','箱数',36),('volume','体积',46),('grossWeight','毛重',49),('netWeight','净重',49)]
        if packing_columns is not None:
            # Templates can mix the columns found in both packing layouts.
            originals={key:(label,weight) for key,label,weight in cols}
            originals['perCarton']=('每箱数量',48)
            cols=[(col['key'],col['label'],originals[col['key']][1]) for col in packing_columns if col['visible']]
    else:
        builtin={key:(key,label,weight) for key,label,weight in defaults}
        configured=s.get('productColumns')
        if q.get('_companyTemplate'):
            cols=[(col['key'],col['label'],builtin.get(col['key'],('', '',65))[2]) for col in configured or []]
        else:
            cols=[(col['key'],col['label'],65) if col.get('type') else builtin[col['key']] for col in configured if col.get('type') or col['key'] in builtin] if configured else defaults
        def populated(key):
            if key=='index':return bool(products)
            if key=='amount':return any(p['quantity'] and p['price'] for p in products)
            if key=='image':return has_image
            return any((custom_value(p,key) if key in custom else p.get('hsCode' if key=='hs' else key,'' )).strip() for p in products)
        cols=[col for col in cols if populated(col[0])]
        if not cols and not q.get('_companyTemplate'):cols=[defaults[0]]
    widths=([w*weight/sum(x[2] for x in cols) for _,_,weight in cols] if packing else formal_product_widths(cols,products,custom,custom_value,cur,w)) if cols else []
    caption=lambda key,label:(english_caption(FORMAL_EN.get(label,''))+(' '+cur if key in ('price','amount') else '')).strip() if LANGUAGE=='en' else FORMAL_EN.get(label,'')+(' '+cur if key in ('price','amount') else '')
    def heading(key,label,width):
        if not q.get('_companyTemplate'):return formal_label(label,c['on-navy'],True,caption(key,label),width=width)
        original=(originals.get(key,('',0))[0] if packing_columns is not None else label) if packing else builtin.get(key,('','',0))[1]
        return formal_label(label,c['on-navy'],True,caption(key,original or label),width=width,local=company_column_label(q,label,original,formal_local))
    rows=[[heading(key,label,cw-9) for (key,label,_),cw in zip(cols,widths)]]
    for cell,(key,_,_) in zip(rows[0],cols):
        if key in ('quantity','price','amount','cartons','volume','grossWeight','netWeight'):cell.style.alignment=TA_RIGHT
    packing_measures=('cartons','volume','grossWeight','netWeight')
    subtotal=Decimal(0);quantity={}
    for i,p in enumerate(products):
        qty=Decimal(p['quantity'] or 0)
        quantity[p['unit']]=quantity.get(p['unit'],Decimal(0))+qty
        amount=Decimal(0) if packing else money(qty*Decimal(p['price'] or '0'),cur)
        subtotal+=amount
        values={'index':f'{i+1:02d}','name':p['name'],'model':p['model'],'spec':p['spec'],'hs':p.get('hsCode',''),'quantity':(num(qty)+' '+p['unit']) if p['quantity'] else '', 'price':formal_money(money(p['price'],cur),cur) if p['price'] and not packing else '', 'amount':formal_money(amount,cur) if p['price'] and p['quantity'] else ''}
        if packing:
            k=p['packing'];values.update(summary['rows'][i]);values['pack']=k.get('packing','');values['perCarton']=k.get('perCarton','');values['size']='×'.join(k[x] for x in ('length','width','height')) if all(k.get(x) for x in ('length','width','height')) else ''
        row=[]
        for key,_,_ in cols:
            if key=='image':row.append(FormalThumbnail(p['image'],c) if p.get('image') else '');continue
            if key=='name':row.append([formal_p(p['name'],8.25,True)]+[formal_p(v,7.125,color=c['ink-muted']) for v in [p['spec'] if packing else ''] if v]);continue
            numeric=key in ('quantity','price','amount','cartons','volume','grossWeight','netWeight')
            value=custom_value(p,key) if key in custom else values.get(key,'')
            if key in custom and custom[key]['type']=='image':
                row.append(image(value,max(12,widths[len(row)]-9),36) if value else '');continue
            if key in packing_measures and value:value=num(value)
            if key=='perCarton' and foreign() and re.fullmatch(r'[0-9]+(?:\.[0-9]+)?',value):value=num(value)
            cell=formal_p(value,8.25,bold=key=='amount',align=TA_RIGHT if numeric else TA_LEFT)
            if key in ('hs','model') and value:
                size=min(8.25,8.25*(widths[len(row)]-9)/max(1,FormalText.measure(cell.glyphs())))
                cell=formal_p(value,max(6,size))
            row.append(cell)
        rows.append(row)
    item_style=[('BACKGROUND',(0,0),(-1,0),c['navy-deep']),('LINEBELOW',(0,1),(-1,-1),.5,c['rule'])]
    if not hide_total:
        totals={'index':'','name':formal_local('合计'),'quantity':' / '.join(num(v)+' '+u for u,v in quantity.items()),'amount':formal_money(subtotal,cur)}
        if packing:
            totals.update(summary['totals'])
            if foreign():
                for key in packing_measures:
                    if totals[key]:totals[key]=num(totals[key])
                if totals['quantity']:
                    # The packing summary supplies an English-formatted count followed by the unit.
                    count,separator,unit=totals['quantity'].partition(' ')
                    totals['quantity']=num(count.replace(',',''))+separator+unit
        rows.append([formal_p(totals.get(key,''),7.125,True,align=TA_LEFT if key=='name' else TA_RIGHT) for key,_,_ in cols])
        item_style.extend([('BACKGROUND',(0,-1),(-1,-1),c['paper-tint']),('LINEABOVE',(0,-1),(-1,-1),1,c['rule-strong'])])
    if cols:
        itemtable=formal_table(rows,widths,item_style,repeat=1,pad=4.5)
        story.extend([itemtable,Spacer(1,9)])
    closing=[]
    if not packing:
        if not hide_total:story.append(formal_totals(layout,subtotal))
    else:
        tt=summary['totals'];stats=[]
        for label,key,unit in [('箱数','cartons','CTNS'),('净重','netWeight','KG'),('毛重','grossWeight','KG'),('体积','volume','CBM')]:
            if tt.get(key):stats.append([formal_label(label),formal_p(num(tt[key])+' '+unit,9.75,True,align=TA_RIGHT)])
        closing+=layout.panels(stats)
    remarks=[t['text'].strip() for t in q.get('sharedTerms',[]) if t['text'].strip()]
    if DOC=='quotation':
        closing+=formal_quotation_terms(layout,remarks)
    else:
        bank=d.get('bank') or {};bank_content=[item for label,key in [('收款人','beneficiary'),('银行账号','account'),('开户银行','bank'),('SWIFT','swift'),('银行地址','bankAddress')] for item in layout.kv(label,bank.get(key,''))]
        panels=layout.panels([[formal_label('收款银行信息')]+bank_content] if bank_content else [],separate=True)
        if remarks:panels+=([Spacer(1,9)] if panels else [])+layout.panels([[formal_label('备注')]+[formal_p(f'{i+1}. '+text,7.125) for i,text in enumerate(remarks)]],separate=True)
        if panels:closing += [Spacer(1,15)]+panels
    if DOC=='commercial':
        origin=d.get('origin','').strip()
        if origin:
            en={'中国':'China','Trung Quốc':'China','越南':'Vietnam','Việt Nam':'Vietnam'}.get(origin,origin)
            local=FORMAL_ORIGIN[LANGUAGE].format(origin=origin) if foreign() else (f'Chúng tôi xác nhận hàng hóa nêu trên có xuất xứ từ {origin} và nội dung hóa đơn là đúng sự thật.' if LANGUAGE=='vi' else f'兹证明上述货物原产于{origin}，发票内容真实无误。')
            closing += [Spacer(1,9),formal_table([[formal_label('原产地声明'),formal_p((local+'\n' if local else '')+'We hereby certify that the goods described above originate in '+en+' and that this invoice is true and correct.',7.125)]],[100,w-100],[('BACKGROUND',(0,0),(-1,-1),c['paper-tint'])],pad=9)]
    if DOC!='quotation':closing+=layout.signatures()
    story.append(KeepTogether(closing));layout.build(story)
    return finish(q,target,[])

PARAM_SHEET_HEADERS={
 'zh':('参数名','数值'),'vi':('Thông số','Giá trị'),'en':('Parameter','Value'),
 'es':('Parámetro','Valor'),'de':('Parameter','Wert'),'fr':('Paramètre','Valeur'),
}
PARAM_SHEET_IMAGE_WARNING='有些产品图片无法显示，已跳过。'

class ParamSheetBlock(Flowable):
    def __init__(self,tables,photos,photo_width,page_height,rule):
        super().__init__()
        self.tables=tables;self.photos=photos;self.photo_width=photo_width
        self.page_height=page_height;self.rule=rule
        self.photo_height=sum(photo.drawHeight+4 for photo in photos)+4 if photos else 0
        self.spaceBefore=8

    def wrap(self,width,height):
        self.width=width
        self.table_heights=[table.wrapOn(self.canv,width-self.photo_width,float('inf'))[1] for table in self.tables]
        self.height=max(self.photo_height,sum(self.table_heights))
        return width,self.height

    def split(self,width,height):
        # Move a block to a fresh page if it fits there as a whole.
        if self.height<=self.page_height or self.photo_height>height:return []
        head=[];tail=[];remaining=height
        for i,(table,table_height) in enumerate(zip(self.tables,self.table_heights)):
            if table_height<=remaining:
                head.append(table);remaining-=table_height
                continue
            parts=table.splitOn(self.canv,width-self.photo_width,remaining)
            head.extend(parts[:1])
            tail=parts[1:]+self.tables[i+1:] if parts else self.tables[i:]
            break
        if not head:return []
        return [ParamSheetBlock(head,self.photos,self.photo_width,self.page_height,self.rule),
                ParamSheetBlock(tail,[],self.photo_width,self.page_height,self.rule)]

    def draw(self):
        c=self.canv
        c.setStrokeColor(self.rule);c.setLineWidth(.5)
        c.rect(0,0,self.width,self.height)
        c.line(self.photo_width,0,self.photo_width,self.height)
        y=self.height-4
        for photo in self.photos:
            y-=photo.drawHeight
            photo.drawOn(c,(self.photo_width-photo.drawWidth)/2,y)
            y-=4
        y=self.height
        for table,height in zip(self.tables,self.table_heights):
            y-=height
            table.drawOn(c,self.photo_width,y)

def param_sheet_price(row,currency):
    qty=Decimal(row['quantity'] or '0')
    rate=Decimal(row['price'] or '0')
    amount=money(qty*rate,currency)
    price=formal_money(money(rate,currency),currency) if row['price'] else ''
    if price and row['quantity'] and qty!=1:
        price=f'{price} × {num(qty)} = {formal_money(amount,currency)}'
    return price,amount

def param_sheet_row_parts(cells,widths,pad,max_height):
    # Split a cell across pages only when its row cannot fit below the repeated headers.
    for cell,width in zip(cells,widths):
        cell.wrap(width-2*pad,max_height)
    if max(cell.height for cell in cells)<=max_height:return [cells]
    counts=[max(1,int(max_height//cell.leading)) for cell in cells]
    parts=[]
    for i in range(max((len(cell.lines)+count-1)//count for cell,count in zip(cells,counts))):
        row=[]
        for cell,count in zip(cells,counts):
            fragment=FormalText([],1,cell.style.alignment)
            fragment.leading=cell.leading
            for j,line in enumerate(cell.lines[i*count:(i+1)*count]):
                if j:fragment.runs.append(('\n','latin',8.25,INK,0))
                fragment.runs.extend(line)
            row.append(fragment)
        parts.append(row)
    return parts

def param_sheet_table(products,width,page_height,colors,currency):
    parallel=len(products)>1
    first=products[0]
    title=' · '.join(filter(None,(first['name'],'' if parallel else first['spec'])))
    params=[{p['id']:p for p in row.get('params',[])} for row in products]
    names={}
    for column in params:
        for key,param in column.items():
            names.setdefault(key,param['name'])
    prices,amounts=zip(*(param_sheet_price(row,currency) for row in products))
    count=len(products)
    widths=[width*.36]+[width*.64/count]*count
    pad=min(5,widths[-1]*.15)
    rows=[[formal_p(title,9,True,color=colors['navy'])]+['']*count]
    style=[('SPAN',(0,0),(-1,0)),('BACKGROUND',(0,0),(-1,0),colors['paper-tint']),
           ('LINEBELOW',(0,0),(-1,-1),.5,colors['rule'])]
    if names or parallel:
        name_heading,value_heading=PARAM_SHEET_HEADERS[LANGUAGE]
        headings=[name_heading]+([p['spec'] or p['model'] or p['name'] for p in products] if parallel else [value_heading])
        rows.append([formal_p(text,7.125,True,color=colors['ink-muted']) for text in headings])
    repeat=len(rows)
    header_height=formal_table(rows,widths,style[:2],pad=pad).wrap(width,page_height)[1]
    for key,name in names.items():
        values=[name]+[column.get(key,{}).get('value','') for column in params]
        rows.extend(param_sheet_row_parts([formal_p(value) for value in values],widths,pad,page_height-header_height-6))
    price_label='单价' if all(Decimal(row['quantity'] or '0')==1 for row in products) else '金额'
    rows.append([formal_p(formal_local(price_label)+' ('+currency+')',7.125,True)]+
                [formal_p(price,8.25,True,color=colors['navy']) for price in prices])
    style.extend([('LINEBEFORE',(1,1),(-1,-1),.5,colors['rule']),
                  ('BACKGROUND',(0,-1),(-1,-1),colors['paper-tint'])])
    return formal_table(rows,widths,style,repeat=repeat,pad=pad),sum(amounts)

def render_param_sheet(q,target):
    check_formal_input(q)
    layout=FormalLayout(q,target)
    w=layout.w;c=layout.c;d=q['doc'];cur=q['currency']
    page_height=layout.doc.height
    story=formal_intro(layout)
    story.append(layout.section(1,'货物明细'))
    warnings=[PARAM_SHEET_IMAGE_WARNING] if q.get('_missingPrintImages') else []
    subtotal=Decimal(0)
    products=q['schemes'][0]['products']
    for _,rows in groupby(products,lambda row: ('block',row['block']['id']) if row.get('block') else ('row',row['id'])):
        block=list(rows)
        photo_width=w*.29
        photos=[]
        if d.get('showImages',True):
            first=block[0]
            selected=first.get('printImages',[first['image']] if first.get('image') else [])
            scale=.75 if q['template'].get('layoutOptions',{}).get('imageSize')=='small' else 1
            for data in selected[:3]:
                try:
                    photo=image(data,(photo_width-8)*scale,82*scale)
                    if photo:photos.append(photo)
                except (OSError,ValueError,PILImage.DecompressionBombError):
                    warnings.append(PARAM_SHEET_IMAGE_WARNING)
        if not photos:photo_width=9
        tables=[]
        for _,variants in groupby(block,lambda row: ('variant',row['variantOf']) if row.get('variantOf') else ('row',row['id'])):
            table,amount=param_sheet_table(list(variants),w-photo_width,page_height,c,cur)
            tables.append(table);subtotal+=amount
        story.append(ParamSheetBlock(tables,photos,photo_width,page_height,c['rule']))
    story.extend([Spacer(1,9),formal_totals(layout,subtotal)])
    details=[item for label,key in [('贸易术语','incoterm'),('交货期','leadTime'),('付款方式','payment')]
             for item in layout.kv(label,d.get(key,''))]
    remarks=[t['text'].strip() for t in q.get('sharedTerms',[]) if t['text'].strip()]
    story.append(KeepTogether(formal_quotation_terms(layout,remarks,details)))
    layout.build(story)
    return finish(q,target,warnings)

def render_formal_contract(q,target,sections):
    layout=FormalLayout(q,target);w=layout.w;c=layout.c
    title_rule=FormalTitleRule(c['gold'],center=True)
    story=layout.header(True)+[formal_p(company_title(q,'玻璃器皿购销合同（简版）','zh'),19.5,serif=True,color=c['navy'],align=TA_CENTER,tracking=19.5*.12,leading=25.5),formal_p(company_title(q,'HỢP ĐỒNG MUA BÁN SẢN PHẨM THỦY TINH','vi'),7.5,True,color=c['ink-muted'],align=TA_CENTER,tracking=7.5*.24,leading=10.5),Spacer(1,6),title_rule,Spacer(1,15)]
    for i,(zh,vi,zlines,vlines) in enumerate(sections):
        heading=layout.section(i+1,zh.split('、',1)[-1],re.sub(r'^\d+\.\s*','',vi))
        if i==0:
            columns=[];half=(w-9)/2;inner=half-18
            for seller in (True,False):
                z,v=q,q['_vi'];zd,vd=z['doc'],v['doc']
                label='甲方（卖方）' if seller else '乙方（买方）'
                reg=registration_label(zd['seller']).rstrip('：') if seller else '企业注册号/税号'
                values=[('名称 Tên',z['company']['name'] if seller else z['customer'],v['company']['name'] if seller else v['customer']),
                        ('注册地址 Địa chỉ',z['company']['address'] if seller else zd['buyerAddress'],v['company']['address'] if seller else vd['buyerAddress']),
                        (reg,zd['sellerRegistration'] if seller else zd['buyerRegistration'],vd['sellerRegistration'] if seller else vd['buyerRegistration']),
                        ('联系人/电话',' / '.join(x for x in ((z['company']['contact'],z['company']['phone']) if seller else (z['customerContact'],z['phone'])) if x.strip()),' / '.join(x for x in ((v['company']['contact'],v['company']['phone']) if seller else (v['customerContact'],v['phone'])) if x.strip()))]
                rows=[]
                for text,first,second in values:
                    value=[formal_p(first.strip() or BLANK,7.5,leading=11.25)]
                    if second.strip() and second.strip()!=first.strip():value.append(formal_p(second,7.125,color=c['ink-muted'],leading=10.5))
                    rows.append([formal_p(text,7.5,color=c['ink-muted'],leading=11.25),value])
                body=formal_table(rows,[inner*.3,inner*.7],[('TOPPADDING',(0,0),(-1,-1),1.125),('BOTTOMPADDING',(0,0),(-1,-1),1.125)],pad=0)
                columns.append([formal_label(label,english='BÊN A (BÊN BÁN)' if seller else 'BÊN B (BÊN MUA)'),body])
            content=layout.panels(columns,separate=True)[0]
        else:
            content=formal_table([[[formal_p(line,7.5,leading=11.25) for line in zlines],[formal_p(line,7.5,color=c['ink-muted'],leading=11.25) for line in vlines]]],[w*.46,w*.54],FORMAL_FLAT+[('LINEBEFORE',(1,0),(1,0),.5,c['rule']),('LEFTPADDING',(0,0),(0,0),0),('RIGHTPADDING',(0,0),(0,0),10.5),('LEFTPADDING',(1,0),(1,0),10.5),('RIGHTPADDING',(1,0),(1,0),0)],pad=0)
        block=[heading,content,Spacer(1,15)]
        if i==len(sections)-1:block += [formal_p('签署页 / Trang ký',8.25,True)]+layout.signatures(True)
        story.append(KeepTogether(block))
    layout.build(story);return finish(q,target,[])


BLANK='________________'

def render_foreign_contract(q,target):
    if q['template'].get('layout')!='formal':
        raise ValueError('这种版式只有中文和越南文，换成正式版式可以出其他语言')
    clauses=json.loads(Path(__file__).with_name('contract-clauses.json').read_text(encoding='utf-8'))
    zh,translated=clauses['zh'],clauses[LANGUAGE]
    zlabels,flabels=zh['labels'],translated['labels']
    v=q['_foreign'];zd,vd=q['doc'],v['doc']
    check_formal_input({**q,'_contractClauses':translated})
    layout=FormalLayout(q,target,(zlabels,flabels));w=layout.w;c=layout.c
    fill=lambda value:(value or '').strip() or BLANK

    def party(seller):
        key='seller' if seller else 'buyer'
        reg_label=registration_label(zd['seller']).rstrip('：') if seller else zlabels['buyerRegistration']
        foreign_reg=formal_local(reg_label) if seller else flabels['buyerRegistration']
        reg=zd['sellerRegistration'] if seller else zd['buyerRegistration']
        name=lambda r:r['company']['name'] if seller else r['customer']
        address=lambda r:r['company']['address'] if seller else r['doc']['buyerAddress']
        def contact(r):
            values=(r['company']['contact'],r['company']['phone']) if seller else (r['customerContact'],r['phone'])
            return ' / '.join(x for x in values if x.strip())
        heading=formal_label(zlabels[key],local=zlabels[key],english=flabels[key])
        rows=[[formal_p(fill(name(q)),7.5,True),formal_p(fill(name(v)),7.5,True,color=c['ink-muted'])]]
        for zl,fl,zvalue,fvalue in [
            (zlabels['address'],flabels['address'],address(q),address(v)),
            (reg_label,foreign_reg,reg,reg),
            (zlabels['contact'],flabels['contact'],contact(q),contact(v)),
        ]:
            rows.append([formal_p(zl+'\n'+fill(zvalue),7.125),formal_p(fl+'\n'+fill(fvalue),7.125,color=c['ink-muted'])])
        half=(w-9)/2
        return [heading,formal_table(rows,[(half-24)/2]*2,pad=3)]

    def currency(labels):
        codes=zh['currencies'];cur=q['currency']
        boxes=[('■' if code==cur else '□')+' '+code for code in codes]
        other=cur not in codes
        return ' '.join(boxes+[('■' if other else '□')+' '+labels['other']+' '+(fill(cur) if other else BLANK)])

    def values(doc,labels,localized=False):
        numbers={k:fill(zd.get(k)) for k in ('prepayment','balance','inspectionDays')}
        if localized:numbers={k:num(value) if value!=BLANK else BLANK for k,value in numbers.items()}
        return {**numbers,**{k:fill(doc.get(k)) for k in ('latePolicy','law','forum')},
                'currency':currency(labels),'languageName':zh['languageName'][LANGUAGE]}

    def text_columns(zlines,flines):
        widths=[w*.46,w*.54]
        def paragraphs(text,width,color=None):
            paragraph=formal_p(fill(text),7.5,color=color,leading=11.25)
            paragraph.wrap(width,layout.doc.height)
            max_lines=int(layout.doc.height/2/paragraph.leading)
            if len(paragraph.lines)<=max_lines:return [paragraph]
            # Bound each row so one long note can continue on subsequent pages.
            lines=[''.join(glyph[0] for glyph in line) for line in paragraph.lines]
            return [formal_p('\n'.join(lines[i:i+max_lines]),7.5,color=color,leading=11.25)
                    for i in range(0,len(lines),max_lines)]
        rows=[row for zl,fl in zip(zlines,flines) for row in zip_longest(
            paragraphs(zl,widths[0]-10.5),paragraphs(fl,widths[1]-10.5,c['ink-muted']),fillvalue='')]
        return formal_table(rows,widths,FORMAL_FLAT+[
            ('LINEBEFORE',(1,0),(1,-1),.5,c['rule']),('RIGHTPADDING',(0,0),(0,-1),10.5),
            ('LEFTPADDING',(1,0),(1,-1),10.5)],pad=0)

    story=layout.header(True)+[
        formal_p(company_title(q,zh['title'],'zh'),19.5,serif=True,color=c['navy'],align=TA_CENTER,tracking=19.5*.12,leading=25.5),
        formal_p(company_title(q,translated['title'],LANGUAGE),7.5,True,color=c['ink-muted'],align=TA_CENTER,tracking=7.5*.24,leading=10.5),
        Spacer(1,6),FormalTitleRule(c['gold'],center=True),Spacer(1,15)]
    zvalues,fvalues=values(zd,zlabels),values(vd,flabels,localized=True)
    for i,(zs,fs) in enumerate(zip(zh['sections'],translated['sections']),1):
        heading=layout.section(i,zs['heading'].split('、',1)[-1],re.sub(r'^\d+\.\s*','',fs['heading']))
        if i==1:content=layout.panels([party(True),party(False)],separate=True)[0]
        else:content=text_columns([line.format_map(zvalues) for line in zs['lines']],
                                  [line.format_map(fvalues) for line in fs['lines']])
        story.extend([heading,content,Spacer(1,9)])
    if (zd.get('supplement') or '').strip():
        zlines=zd['supplement'].split('\n');flines=(vd.get('supplement') or '').split('\n')
        pairs=[(line,flines[i] if i<len(flines) else '') for i,line in enumerate(zlines) if line.strip()]
        story.extend([layout.section(9,zh['supplement'].split('、',1)[-1],re.sub(r'^\d+\.\s*','',translated['supplement'])),
                      text_columns(*zip(*pairs)),Spacer(1,9)])
    foreign_notes={term['id']:term['text'] for term in v.get('sharedTerms',[])}
    notes=[(term['text'],foreign_notes.get(term['id'],'')) for term in q.get('sharedTerms',[]) if term['text'].strip()]
    if notes:
        story.extend([formal_label(zh['notes'],local=zh['notes'],english=translated['notes']),
                      text_columns(*zip(*notes)),Spacer(1,9)])
    story.append(KeepTogether([formal_p(zlabels['signaturePage']+' / '+flabels['signaturePage'],8.25,True)]+layout.signatures(True)))
    layout.build(story)
    return finish(q,target,[])

def render_contract(q,target):
    """Bilingual sales contract following the user's 玻璃器皿购销合同（简版）; clause text is fixed."""
    global LANGUAGE,BLUE
    if q.get('_language') in FORMAL_FOREIGN:return render_foreign_contract(q,target)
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
    reg=registration_label(zd['seller']).rstrip('：')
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
    if q.get('_companyTemplate') and q.get('sharedTerms'):
        sections.append(('备注','Ghi chú',[term['text'] for term in q['sharedTerms']],[term['text'] for term in v['sharedTerms']]))
    if q['template'].get('layout')=='formal':return render_formal_contract(q,target,sections)
    pagesize,margin,top,bottom=company_page(q,margin,36,52)
    doc=BaseDocTemplate(str(target),pagesize=pagesize,leftMargin=margin,rightMargin=margin,topMargin=top,bottomMargin=bottom,title=z['number']+' 销售合同',author=z['company']['name'],allowSplitting=True)
    w=doc.width
    doc.addPageTemplates(PageTemplate(id='contract',frames=[Frame(doc.leftMargin,doc.bottomMargin,doc.width,doc.height,leftPadding=0,rightPadding=0,topPadding=0,bottomPadding=0)]))
    # Same title treatment as the other documents: rules either side, Vietnamese title below.
    title=Table([[TitleRule(w*.2-12),zh(company_title(q,'玻璃器皿购销合同（简版）','zh'),19,True,TA_CENTER),TitleRule(w*.2-12)]],colWidths=[w*.2,w*.6,w*.2])
    title.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'MIDDLE'),('TOPPADDING',(0,0),(-1,-1),0),('BOTTOMPADDING',(0,0),(-1,-1),0)]))
    story=[title,Spacer(1,4),vi(company_title(q,'HỢP ĐỒNG MUA BÁN SẢN PHẨM THỦY TINH','vi'),11,True,TA_CENTER,BLUE),Spacer(1,14),
        zh(f"合同编号 / Số hợp đồng：{fill(z['number'])}\u00a0\u00a0\u00a0\u00a0\u00a0\u00a0签订日期 / Ngày ký：{fill(z['date'])}"),Spacer(1,3),
        zh('签订地点 / Địa điểm ký：'+fill(pair(zd['place'],vd['place']))),Spacer(1,10)]
    if z['company'].get('zalo','').strip():
        story.insert(0,zh('Zalo: '+z['company']['zalo'],9,align=TA_CENTER))
        story.insert(1,Spacer(1,6))
    for heading_zh,heading_vi,zh_lines,vi_lines in sections:
        # Blue section bar as on the quotation; Chinese first, Vietnamese below in grey.
        bar=Table([[zh(heading_zh+' / '+heading_vi,10,True,color=white)]],colWidths=[w]);bar.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,-1),BLUE),('LEFTPADDING',(0,0),(-1,-1),8),('TOPPADDING',(0,0),(-1,-1),4),('BOTTOMPADDING',(0,0),(-1,-1),4)]))
        body=[x for line in zh_lines for x in (zh(line),Spacer(1,2))]+[Spacer(1,2)]+[x for line in vi_lines for x in (vi(line,color=HexColor('#3d4a5c')),Spacer(1,2))]
        content=Table([[body]],colWidths=[w]);content.setStyle(TableStyle([('BOX',(0,0),(-1,-1),.45,LINE),('LEFTPADDING',(0,0),(-1,-1),8),('RIGHTPADDING',(0,0),(-1,-1),8),('TOPPADDING',(0,0),(-1,-1),6),('BOTTOMPADDING',(0,0),(-1,-1),6)]))
        story.append(KeepTogether([bar,content,Spacer(1,8)]))
    def party(title_zh,title_vi,name,value=''):
        stamp=zh('盖章（如适用）：',9.2)
        parts=[zh(f'{title_zh} / {title_vi}',9.5,True),Spacer(1,6),zh('公司名称：'+name,9.2),Spacer(1,18),zh('授权代表签字：',9.2),Spacer(1,22),stamp]
        if value:
            parts.append(seller_seal(value,w/2-16,(w/2-16)/2,stamp.style.leading/2))
        return parts+[Spacer(1,22),zh('日期：',9.2)]
    sign=Table([[party('甲方（卖方）','BÊN A (BÊN BÁN)',z['company']['name'],q.get('seal','')),party('乙方（买方）','BÊN B (BÊN MUA)',z['customer'])]],colWidths=[w/2,w/2])
    sign.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'TOP'),('BOX',(0,0),(-1,-1),.5,LINE),('LINEBEFORE',(1,0),(1,0),.5,LINE),('LEFTPADDING',(0,0),(-1,-1),10),('TOPPADDING',(0,0),(-1,-1),10),('BOTTOMPADDING',(0,0),(-1,-1),14)]))
    story.append(KeepTogether([Spacer(1,8),zh('签署页 / Trang ký',10.3,True),Spacer(1,6),sign]))
    LANGUAGE='zh'
    doc.build(story,canvasmaker=lambda *a,**kw:NumberedCanvas(*a,quote=q,margin=margin,**kw))
    return finish(q,target,[])

def render(q,target):
    global BLUE,FONT_SCALE,IMAGE_SCALE,LAYOUT,HEADER_TEXT,HEADER_FILL,LANGUAGE,DOC
    LANGUAGE=q.get('_language','zh')
    DOC=q.get('docType')
    FONT_SCALE=company_font_scale(q)
    if DOC=='contract':return render_contract(q,target)
    if DOC=='quotation' and q['template'].get('layout')=='paramSheet':return render_param_sheet(q,target)
    if DOC in DOC_TITLES and q['template'].get('layout')=='formal':return render_formal(q,target)
    if DOC in MODERN_TITLES and q['template'].get('layout')=='modern':return render_modern(q,target)
    if DOC is not None and DOC not in DOC_TITLES:raise ValueError('不支持的单证类型')
    if LANGUAGE not in ('zh','vi'):raise ValueError('这种版式只有中文和越南文，换成正式版式可以出其他语言' if LANGUAGE in FORMAL_FOREIGN else '不支持的语言')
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
    if q.get('_companyTemplate') and q['template'].get('logo'):left.insert(0,image(q['template']['logo'],39,39))
    for v in [(localized_label('地址：')+company['address']) if company['address'] else '', ' ｜ '.join(x for x in [(localized_label('联系人：')+company['contact']) if company['contact'] else '',('Zalo：'+company['zalo']) if company['zalo'] else '',(localized_label('电话：')+company['phone']) if company['phone'] else ''] if x),(localized_label('电子邮箱：')+company['email']) if company['email'] else '']:
        if v:left.extend([Spacer(1,3),paragraph(v,8.3)])
    if DOC and q['doc']['sellerRegistration'].strip():left.extend([Spacer(1,3),paragraph(localized_label(registration_label(q['doc']['seller']))+q['doc']['sellerRegistration'],8.3)])
    right=[paragraph(partner_label(q['doc']['seller']) if DOC else '越南业务联系方',8.5,True),Spacer(1,4),paragraph(company['partner'],8.4,True),Spacer(1,4),paragraph(company['partnerAddress'],8.1)] if company['partner'] or company['partnerAddress'] else []
    head=Table([[left,right]],colWidths=[w*.60,w*.40]);head.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'TOP'),('LINEBEFORE',(1,0),(1,0),.5,LINE),('LINEBELOW',(0,0),(-1,0),.7,BLUE),('LEFTPADDING',(0,0),(0,0),0),('LEFTPADDING',(1,0),(1,0),10),('BOTTOMPADDING',(0,0),(-1,-1),10)]))
    # Only the quotation of an order names the Vietnamese contact on the right.
    if DOC and not right:
        head=Table([[left]],colWidths=[w]);head.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'TOP'),('LINEBELOW',(0,0),(-1,0),.7,BLUE),('LEFTPADDING',(0,0),(0,0),0),('BOTTOMPADDING',(0,0),(-1,-1),10)]))
    title_text,title_latin=DOC_TITLES[DOC][:2] if DOC else ('报 价 单','Q U O T A T I O N')
    if DOC:title_text=company_title(q,title_text,LANGUAGE)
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
        company_template=bool(q.get('_companyTemplate'))
        columns=list(s.get('productColumns',[]) if company_template else s.get('productColumns') or DEFAULT_COLUMNS)
        if not company_template and not any(c['key']=='model' for c in columns):
            position=next((i for i,c in enumerate(columns) if c['key']=='spec'),0)
            columns.insert(position,dict(key='model',label='产品型号'))
        values=lambda p,c: next((field_text(f) for f in p['extras'] if visible(f) and f.get('columnKey')==c['key']),'')
        if DOC and not (q['doc']['showImages'] and any(p['image'] for p in s['products'])):columns=[c for c in columns if c['key']!='image']
        if DOC and not company_template and not any(c['key']=='hs' for c in columns) and any(p.get('hsCode','').strip() for p in s['products']):
            columns.insert(next((i for i,c in enumerate(columns) if c['key']=='model'),len(columns)),dict(key='hs',label='HS 编码'))
        columns=[c for c in columns if not(c['key']=='amount' and not order) and ('sharedTerms' in q or not c.get('type') or any(values(p,c).strip() for p in s['products'])) and (c['key']!='model' or any(p['model'].strip() for p in s['products'])) and ('sharedTerms' in q or c['key']!='spec' or any(p['spec'].strip() or any(visible(f) and not f.get('columnKey') and f['value'].strip() for f in p['extras']) for p in s['products']))]
        if company_template:
            original_labels={'image':'图片','name':'品名','model':'型号','hs':'HS 编码',**{c['key']:c['label'] for c in DEFAULT_COLUMNS if c['key'] not in ('image','name','model')}}
            columns=[{**col,'label':company_column_label(q,col['label'],original_labels.get(col['key']),localized_label)}
                     for col in columns if col['key']!='hs' or any(p.get('hsCode','').strip() for p in s['products'])]
            if not columns:continue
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
        if DOC:total+=sum((money(s.get(key),currency) for key in ('freight','insurance')),Decimal(0))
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
                            if k=='quantity' and DOC and LAYOUT=='dongming' and p['quantity']:cell=fit_quantity(cell,format(Decimal(p['quantity']),',f'),cw-2*cell_padding-cell.style.rightIndent)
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
                        if company_template and len(cols)==1:
                            for chunk in cell_chunks(cells,widths[0],180):rows.append([chunk])
                            return
                        for chunk in row_chunks(cells,[sum(widths[label_index:label_end+1]),widths[amount_index]]):
                            row=['']*len(cols)
                            row[label_index],row[amount_index]=chunk
                            rows.append(row)
                            if label_end>label_index:commands.append(('SPAN',(label_index,len(rows)-1),(label_end,len(rows)-1)))
                    for f in s['fees']:
                        label=localized_label('固定费用：') if '另收' in f['name'] else localized_label('固定费用（另收）：')
                        summary_row(label+f['name'],fmt(money(f['amount'],currency),currency)+' '+currency)
                    if DOC:
                        for key,zh,vi in [('freight','运费 Freight','Cước vận chuyển Freight'),('insurance','保险费 Insurance','Phí bảo hiểm Insurance')]:
                            if s.get(key,'').strip():summary_row(vi if LANGUAGE=='vi' else zh,fmt(money(s[key],currency),currency)+' '+currency)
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
        dest=target.parent/f'page-{i+1}.png'; pg=pdf[i]; bitmap=pg.render(scale=float(os.environ.get('QUOTE_PREVIEW_SCALE','1.5'))); im=bitmap.to_pil(); im.save(dest);pages.append({'file':dest.name,'width':im.width,'height':im.height}); bitmap.close();pg.close()
    pdf.close()
    return {'pageCount':page_count,'pages':pages,'warnings':list(dict.fromkeys(warnings)),'sha256':hashlib.sha256(target.read_bytes()).hexdigest(),'language':LANGUAGE,'rendererVersion':'trade-kit-bilingual-1.6.1','revision':q['revision'],'templateVersion':q['template']['version']}

if __name__=='__main__':
    try:
        q=json.load(sys.stdin); dest=Path(sys.argv[1]); dest.parent.mkdir(parents=True,exist_ok=True)
        result=render(q,dest);print(json.dumps(result,ensure_ascii=False))
    except Exception as e:
        print(str(e),file=sys.stderr);sys.exit(1)

"""Generate a clean, print-ready .xlsx workbook with real Excel formulas."""
import base64
from io import BytesIO
import json
import re
import sys

from openpyxl import Workbook
from openpyxl.drawing.image import Image as XLImage
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from PIL import Image as PillowImage

CURRENCY_PREFIXES = {
    "USD": '"$"',
    "EUR": '"€"',
    "GBP": '"£"',
    "CNY": '"¥"',
    "JPY": '"¥"',
    "VND": '"₫"',
    "AED": '"AED "',
    "SAR": '"SAR "',
    "BRL": '"R$"',
    "MXN": '"MX$"',
    "AUD": '"A$"',
    "CAD": '"C$"',
    "THB": '"฿"',
}

DATA_IMAGE_RE = re.compile(r"^data:image/(?:png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=]+)$", re.I)
HEX_RE = re.compile(r"^#?([0-9a-fA-F]{6})$")
FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def safe_text(value):
    text = "" if value is None else str(value)
    text = text.replace("\x00", "").strip()
    if text and text[0] in FORMULA_PREFIXES:
        return "'" + text
    return text


def parse_number(value):
    if value is None or value == "":
        return None
    try:
        cleaned = str(value).replace(",", "").strip()
        if not cleaned:
            return None
        num = float(cleaned)
        return int(num) if num.is_integer() else num
    except (TypeError, ValueError):
        return None


def hex_rgb(value, fallback="194D85"):
    match = HEX_RE.match(str(value or "").strip())
    return match.group(1).upper() if match else fallback


def significant_decimals(value):
    if value is None or value == "":
        return 0
    cleaned = str(value).replace(",", "").strip()
    if "." not in cleaned:
        return 0
    frac = cleaned.split(".", 1)[1].rstrip("0")
    return min(len(frac), 6)


def money_format(currency, decimals=2):
    code = str(currency or "USD").upper()
    prefix = CURRENCY_PREFIXES.get(code, f'"{code} "')
    if decimals <= 0:
        return f"{prefix}#,##0"
    return f"{prefix}#,##0.{'0' * decimals}"


def decode_logo(data_url):
    match = DATA_IMAGE_RE.match(str(data_url or "").strip())
    if not match:
        return None
    raw = base64.b64decode(match.group(1))
    with PillowImage.open(BytesIO(raw)) as img:
        img = img.convert("RGBA")
        img.thumbnail((180, 56))
        out = BytesIO()
        img.save(out, format="PNG")
        out.seek(0)
        xl_img = XLImage(out)
        xl_img.width = img.width
        xl_img.height = img.height
        return xl_img


def sanitize_sheet_title(title):
    cleaned = re.sub(r"[\\/*?:\[\]]+", " ", str(title or "Document")).strip()
    return (cleaned or "Document")[:31]


def strip_metadata(wb):
    wb.defined_names.clear()
    wb.custom_doc_props.props.clear()
    for prop in ("title", "subject", "creator", "keywords", "description", "lastModifiedBy", "category", "identifier"):
        setattr(wb.properties, prop, "")


def build_workbook(payload):
    wb = Workbook()
    ws = wb.active
    doc = payload.get("doc") or {}
    labels = payload.get("labels") or {}
    seller = payload.get("seller") or {}
    buyer = payload.get("buyer") or {}
    trade = payload.get("trade") or {}
    shipping = payload.get("shipping") or {}
    bank = payload.get("bank") or {}
    totals = payload.get("totals") or {}
    items = payload.get("items") or []
    terms = payload.get("terms") or []
    is_packing = bool(doc.get("isPacking"))
    currency = str(totals.get("currency") or trade.get("currency") or "USD").upper()
    decimals = int(payload.get("currencyDigits", 0 if currency in ("JPY", "VND") else 2))
    cur_fmt = money_format(currency, decimals)
    accent = hex_rgb(payload.get("accentColor"), "194D85")
    num_cols = 8 if is_packing else 6
    last_col = get_column_letter(num_cols)

    ws.title = sanitize_sheet_title(doc.get("titlePrimary") or doc.get("title") or "Quotation")
    ws.views.sheetView[0].showGridLines = False

    thin_side = Side(style="thin", color="D4D4D8")
    med_accent = Side(style="medium", color=accent)
    dark_side = Side(style="thin", color="334155")
    box_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)
    header_border = Border(left=thin_side, right=thin_side, top=dark_side, bottom=dark_side)
    total_border = Border(top=med_accent, bottom=med_accent, left=thin_side, right=thin_side)

    accent_fill = PatternFill("solid", fgColor=accent)
    soft_fill = PatternFill("solid", fgColor="F4F4F5")
    tint_fill = PatternFill("solid", fgColor="F8FAFC")

    font_family = "Arial"
    f_title = Font(name=font_family, size=15, bold=True, color="FFFFFF")
    f_sub_white = Font(name=font_family, size=10, color="FFFFFF")
    f_section = Font(name=font_family, size=10, bold=True, color=accent)
    f_head = Font(name=font_family, size=9.5, bold=True, color="111827")
    f_body = Font(name=font_family, size=9.5, color="111827")
    f_bold = Font(name=font_family, size=9.5, bold=True, color="111827")
    f_muted = Font(name=font_family, size=8.5, color="52525B")
    f_warn = Font(name=font_family, size=9.5, bold=True, color="9A201B")
    f_total = Font(name=font_family, size=10.5, bold=True, color=accent)

    # Column widths
    if is_packing:
        widths = [6, 30, 18, 12, 11, 13, 13, 13]
    else:
        widths = [7, 40, 17, 12, 15, 18]
    for idx, w in enumerate(widths, start=1):
        ws.column_dimensions[get_column_letter(idx)].width = w

    row = 1
    # Brand banner
    ws.merge_cells(f"A{row}:{last_col}{row}")
    banner_cell = ws.cell(row, 1, safe_text(doc.get("title") or doc.get("titlePrimary") or "QUOTATION"))
    banner_cell.font = f_title
    banner_cell.fill = accent_fill
    banner_cell.alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws.row_dimensions[row].height = 30
    row += 1

    # Seller & Document Meta band
    meta_left = [safe_text(seller.get("name"))]
    if seller.get("address"):
        meta_left.append(safe_text(seller.get("address")))
    contact_parts = [p for p in [
        f"{labels.get('contact', 'Contact')}: {seller.get('contact')}" if seller.get("contact") else "",
        f"{labels.get('phone', 'Tel')}: {seller.get('phone')}" if seller.get("phone") else "",
        f"{labels.get('email', 'Email')}: {seller.get('email')}" if seller.get("email") else "",
    ] if p]
    if contact_parts:
        meta_left.append(safe_text(" | ".join(contact_parts)))
    extra_contacts = [p for p in [
        f"WhatsApp: {seller.get('whatsapp')}" if seller.get("whatsapp") else "",
        f"Zalo: {seller.get('zalo')}" if seller.get("zalo") else "",
        f"{labels.get('registration', 'Tax ID')}: {seller.get('registration')}" if seller.get("registration") else "",
    ] if p]
    if extra_contacts:
        meta_left.append(safe_text(" | ".join(extra_contacts)))

    meta_right = [
        f"{labels.get('number', 'No.')}: {doc.get('number') or ''}",
        f"{labels.get('date', 'Date')}: {doc.get('date') or ''}",
    ]
    if trade.get("validUntil"):
        meta_right.append(f"{labels.get('validUntil', 'Valid Until')}: {trade.get('validUntil')}")
    if not is_packing:
        meta_right.append(f"{labels.get('currency', 'Currency')}: {currency}")
    if doc.get("pi") and doc.get("isShipment"):
        meta_right.append(f"PI: {doc.get('pi')}")
    if doc.get("sc") and doc.get("isShipment"):
        meta_right.append(f"SC: {doc.get('sc')}")

    mid_col = 4 if is_packing else 3
    ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=mid_col)
    ws.merge_cells(start_row=row, start_column=mid_col + 1, end_row=row, end_column=num_cols)
    c_left = ws.cell(row, 1, "\n".join(line for line in meta_left if line))
    c_left.font = f_body
    c_left.alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)
    c_right = ws.cell(row, mid_col + 1, safe_text("\n".join(meta_right)))
    c_right.font = f_bold
    c_right.alignment = Alignment(horizontal="right", vertical="top", wrap_text=True)
    ws.row_dimensions[row].height = max(54, 15 * max(len(meta_left), len(meta_right)))

    logo_img = decode_logo(payload.get("logoImg"))
    if logo_img is not None:
        ws.add_image(logo_img, f"{last_col}1")
    row += 1

    # Buyer & Trade Terms block
    buyer_lines = [f"{labels.get('buyer', 'BUYER')}: {buyer.get('name') or ''}"]
    if buyer.get("address"):
        buyer_lines.append(str(buyer.get("address")))
    b_contact = [p for p in [buyer.get("contact"), buyer.get("phone"), buyer.get("email")] if p]
    if b_contact:
        buyer_lines.append(" | ".join(str(p) for p in b_contact))
    if buyer.get("registration"):
        buyer_lines.append(f"{labels.get('registration', 'Tax ID')}: {buyer.get('registration')}")

    trade_lines = []
    for key, fallback in (
        ("incoterm", "Incoterm"),
        ("payment", "Payment"),
        ("paymentMethods", "Payment Methods"),
        ("leadTime", "Lead Time"),
        ("origin", "Origin"),
    ):
        val = trade.get(key)
        if val:
            trade_lines.append(f"{labels.get(key, fallback)}: {val}")
    for key, fallback in (("loadingPlace", "Port of Loading"), ("destination", "Destination")):
        val = shipping.get(key)
        if val:
            trade_lines.append(f"{labels.get(key, fallback)}: {val}")

    ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=mid_col)
    ws.merge_cells(start_row=row, start_column=mid_col + 1, end_row=row, end_column=num_cols)
    c_buyer = ws.cell(row, 1, safe_text("\n".join(buyer_lines)))
    c_buyer.font = f_body
    c_buyer.fill = tint_fill
    c_buyer.alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)
    c_trade = ws.cell(row, mid_col + 1, safe_text("\n".join(trade_lines)))
    c_trade.font = f_body
    c_trade.fill = tint_fill
    c_trade.alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)
    for col_idx in range(1, num_cols + 1):
        ws.cell(row, col_idx).border = box_border
        ws.cell(row, col_idx).fill = tint_fill
    ws.row_dimensions[row].height = max(48, 15 * max(len(buyer_lines), len(trade_lines), 3))
    row += 2

    # Line items header
    if is_packing:
        headers = [
            labels.get("index", "No."),
            labels.get("name", "Description"),
            labels.get("packaging", "Packing"),
            labels.get("quantity", "Qty"),
            labels.get("cartons", "Cartons"),
            labels.get("netWeight", "Net Wt (kg)"),
            labels.get("grossWeight", "Gross Wt (kg)"),
            labels.get("volume", "Volume (m3)"),
        ]
    else:
        headers = [
            labels.get("index", "No."),
            labels.get("name", "Description & Specification"),
            labels.get("model", "Model / Unit"),
            labels.get("quantity", "Qty"),
            f"{labels.get('price', 'Unit Price')} ({currency})",
            f"{labels.get('amount', 'Amount')} ({currency})",
        ]

    for col_idx, heading in enumerate(headers, start=1):
        cell = ws.cell(row, col_idx, safe_text(heading))
        cell.font = f_head
        cell.fill = soft_fill
        cell.border = header_border
        cell.alignment = Alignment(
            horizontal="right" if col_idx >= 4 else ("center" if col_idx == 1 else "left"),
            vertical="center",
            wrap_text=True,
        )
    ws.row_dimensions[row].height = 24
    row += 1

    first_item_row = row
    for idx, item in enumerate(items, start=1):
        desc_parts = [str(item.get("name") or "")]
        if item.get("spec"):
            desc_parts.append(str(item.get("spec")))
        item_extras = item.get("extras") or []
        if item_extras:
            extras_line = " · ".join(f"{e.get('label')}: {e.get('value')}" for e in item_extras if e.get("value"))
            if extras_line:
                desc_parts.append(extras_line)
        desc_text = safe_text("\n".join(p for p in desc_parts if p))

        if is_packing:
            packing = item.get("packing") or {}
            pack_parts = [str(packing.get("packing") or "")]
            if packing.get("size"):
                pack_parts.append(f"{packing.get('size')} cm")
            vals = [
                idx,
                desc_text,
                safe_text("\n".join(p for p in pack_parts if p)),
                parse_number(item.get("quantity")) or 0,
                parse_number(packing.get("cartons")) or 0,
                parse_number(packing.get("netWeight")) or 0,
                parse_number(packing.get("grossWeight")) or 0,
                parse_number(packing.get("volume")) or 0,
            ]
            for col_idx, val in enumerate(vals, start=1):
                c = ws.cell(row, col_idx, val)
                c.font = f_body
                c.border = box_border
                c.alignment = Alignment(
                    horizontal="right" if col_idx >= 4 else ("center" if col_idx == 1 else "left"),
                    vertical="top",
                    wrap_text=True,
                )
                if col_idx == 4:
                    c.number_format = "#,##0.##"
                elif col_idx == 5:
                    c.number_format = "#,##0"
                elif col_idx in (6, 7):
                    c.number_format = "#,##0.00"
                elif col_idx == 8:
                    c.number_format = "#,##0.000"
        else:
            model_parts = [p for p in [item.get("model"), item.get("hsCode"), item.get("unit")] if p]
            raw_price = item.get("price")
            qty_num = parse_number(item.get("quantity"))
            price_num = parse_number(raw_price)
            price_decimals = max(decimals, significant_decimals(raw_price))
            c1 = ws.cell(row, 1, idx)
            c2 = ws.cell(row, 2, desc_text)
            c3 = ws.cell(row, 3, safe_text(" / ".join(str(p) for p in model_parts)))
            c4 = ws.cell(row, 4, qty_num if qty_num is not None else 0)
            c5 = ws.cell(row, 5, price_num if price_num is not None else 0)
            c6 = ws.cell(row, 6, f"=ROUND(D{row}*E{row},{decimals})")

            for col_idx, c in enumerate((c1, c2, c3, c4, c5, c6), start=1):
                c.font = f_bold if col_idx == 6 else f_body
                c.border = box_border
                c.alignment = Alignment(
                    horizontal="right" if col_idx >= 4 else ("center" if col_idx == 1 else "left"),
                    vertical="top",
                    wrap_text=True,
                )
            c4.number_format = "#,##0.##"
            c5.number_format = money_format(currency, price_decimals)
            c6.number_format = cur_fmt

        line_count = max(1, desc_text.count("\n") + 1)
        ws.row_dimensions[row].height = max(22, 15 * line_count + 6)
        row += 1

    last_item_row = max(first_item_row, row - 1)

    # Summary / Totals with real =SUM(...) formulas
    if is_packing and items:
        ws.merge_cells(f"A{row}:C{row}")
        c_lbl = ws.cell(row, 1, safe_text(labels.get("total", "TOTAL")))
        c_lbl.font = f_total
        c_lbl.alignment = Alignment(horizontal="right", vertical="center")
        for col_idx, num_fmt in ((4, "#,##0.##"), (5, "#,##0"), (6, "#,##0.00"), (7, "#,##0.00"), (8, "#,##0.000")):
            col_let = get_column_letter(col_idx)
            c_sum = ws.cell(row, col_idx, f"=SUM({col_let}{first_item_row}:{col_let}{last_item_row})")
            c_sum.font = f_total
            c_sum.number_format = num_fmt
            c_sum.alignment = Alignment(horizontal="right", vertical="center")
        for col_idx in range(1, num_cols + 1):
            ws.cell(row, col_idx).border = total_border
            ws.cell(row, col_idx).fill = soft_fill
        ws.row_dimensions[row].height = 24
        row += 2
    elif not is_packing and not doc.get("hideTotal") and items:
        sub_row = row
        ws.merge_cells(f"A{row}:E{row}")
        c_sub_lbl = ws.cell(row, 1, safe_text(labels.get("subtotal", "Subtotal")))
        c_sub_lbl.font = f_bold
        c_sub_lbl.alignment = Alignment(horizontal="right", vertical="center")
        c_sub_val = ws.cell(row, 6, f"=SUM(F{first_item_row}:F{last_item_row})")
        c_sub_val.font = f_bold
        c_sub_val.number_format = cur_fmt
        c_sub_val.alignment = Alignment(horizontal="right", vertical="center")
        for col_idx in range(1, 7):
            ws.cell(row, col_idx).border = box_border
        ws.row_dimensions[row].height = 21
        row += 1

        # Itemized fees, freight, insurance, and discount (discount stored as negative for clean =SUM)
        fee_items = totals.get("feeItems") or []
        charge_rows = []
        for fee in fee_items:
            amt = parse_number(fee.get("amount"))
            if amt is not None and amt != 0:
                charge_rows.append((str(fee.get("name") or labels.get("fees", "Fee")), amt, False))
        freight_num = parse_number(totals.get("freight"))
        if freight_num:
            charge_rows.append((str(labels.get("freight", "Freight")), freight_num, False))
        insurance_num = parse_number(totals.get("insurance"))
        if insurance_num:
            charge_rows.append((str(labels.get("insurance", "Insurance")), insurance_num, False))
        discount_num = parse_number(totals.get("discount"))
        if discount_num:
            charge_rows.append((str(labels.get("discount", "Discount")), -abs(discount_num), True))

        for label_text, amount_val, is_discount in charge_rows:
            ws.merge_cells(f"A{row}:E{row}")
            c_lbl = ws.cell(row, 1, safe_text(label_text))
            c_lbl.font = f_warn if is_discount else f_body
            c_lbl.alignment = Alignment(horizontal="right", vertical="center")
            c_val = ws.cell(row, 6, amount_val)
            c_val.font = f_warn if is_discount else f_body
            c_val.number_format = cur_fmt
            c_val.alignment = Alignment(horizontal="right", vertical="center")
            for col_idx in range(1, 7):
                ws.cell(row, col_idx).border = box_border
            ws.row_dimensions[row].height = 20
            row += 1

        last_adj_row = row - 1
        ws.merge_cells(f"A{row}:E{row}")
        total_label = str(labels.get("total", "TOTAL"))
        if doc.get("isQuotation") and totals.get("quantitySummary"):
            total_label = f"{total_label} ({totals.get('quantitySummary')})"
        c_tot_lbl = ws.cell(row, 1, safe_text(total_label))
        c_tot_lbl.font = f_total
        c_tot_lbl.alignment = Alignment(horizontal="right", vertical="center")
        c_tot_val = ws.cell(row, 6, f"=SUM(F{sub_row}:F{last_adj_row})")
        c_tot_val.font = f_total
        c_tot_val.number_format = cur_fmt
        c_tot_val.alignment = Alignment(horizontal="right", vertical="center")
        for col_idx in range(1, 7):
            ws.cell(row, col_idx).border = total_border
            ws.cell(row, col_idx).fill = soft_fill
        ws.row_dimensions[row].height = 25
        row += 1

        if totals.get("amountInWords"):
            ws.merge_cells(f"A{row}:{last_col}{row}")
            c_words = ws.cell(row, 1, safe_text(f"{labels.get('amountInWords', 'In Words')}: {totals.get('amountInWords')}"))
            c_words.font = f_muted
            c_words.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
            ws.row_dimensions[row].height = 20
            row += 1
        row += 1

    # Declaration
    if doc.get("declaration"):
        ws.merge_cells(f"A{row}:{last_col}{row}")
        c_decl = ws.cell(row, 1, safe_text(f"{labels.get('declaration', 'DECLARATION')}: {doc.get('declaration')}"))
        c_decl.font = f_body
        c_decl.fill = tint_fill
        c_decl.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
        for col_idx in range(1, num_cols + 1):
            ws.cell(row, col_idx).border = box_border
        ws.row_dimensions[row].height = 28
        row += 2

    # Terms & Conditions
    if terms:
        ws.merge_cells(f"A{row}:{last_col}{row}")
        c_th = ws.cell(row, 1, safe_text(labels.get("terms", "TERMS AND CONDITIONS")))
        c_th.font = f_section
        ws.row_dimensions[row].height = 20
        row += 1
        for idx, term in enumerate(terms, start=1):
            ws.merge_cells(f"A{row}:{last_col}{row}")
            text = f"{idx}. {term.get('text') or ''}"
            c_t = ws.cell(row, 1, safe_text(text))
            c_t.font = f_warn if term.get("important") else f_body
            c_t.alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)
            ws.row_dimensions[row].height = max(18, 15 * (len(text) // 85 + 1))
            row += 1
        row += 1

    # Bank details
    if doc.get("showBank"):
        ws.merge_cells(f"A{row}:{last_col}{row}")
        c_bh = ws.cell(row, 1, safe_text(labels.get("bank", "BANK DETAILS")))
        c_bh.font = f_section
        ws.row_dimensions[row].height = 20
        row += 1
        bank_rows = [
            (labels.get("beneficiary", "Beneficiary"), bank.get("beneficiary")),
            (labels.get("account", "Account No."), bank.get("account")),
            (labels.get("bankName", "Bank Name"), bank.get("bankName") or bank.get("bank")),
            (labels.get("swift", "SWIFT"), bank.get("swift")),
            (labels.get("bankAddress", "Bank Address"), bank.get("bankAddress")),
            (labels.get("beneficiaryAddress", "Beneficiary Address"), bank.get("beneficiaryAddress")),
        ]
        for lbl, val in bank_rows:
            if not val:
                continue
            ws.merge_cells(f"A{row}:B{row}")
            ws.merge_cells(f"C{row}:{last_col}{row}")
            c_k = ws.cell(row, 1, safe_text(lbl))
            c_k.font = f_bold
            c_k.fill = soft_fill
            c_v = ws.cell(row, 3, safe_text(val))
            c_v.font = f_body
            c_v.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
            for col_idx in range(1, num_cols + 1):
                ws.cell(row, col_idx).border = box_border
            ws.row_dimensions[row].height = 20
            row += 1
        row += 1

    # Dual-column signature block
    ws.merge_cells(start_row=row, start_column=1, end_row=row, end_column=mid_col)
    ws.merge_cells(start_row=row, start_column=mid_col + 1, end_row=row, end_column=num_cols)
    c_sig_s = ws.cell(row, 1, safe_text(f"{labels.get('forSeller', 'For Seller')}: {seller.get('name') or ''}\n\n______________________________"))
    c_sig_b = ws.cell(row, mid_col + 1, safe_text(f"{labels.get('forBuyer', 'For Buyer')}: {buyer.get('name') or ''}\n\n______________________________"))
    for c_sig in (c_sig_s, c_sig_b):
        c_sig.font = f_body
        c_sig.alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)
    ws.row_dimensions[row].height = 48

    # Print setup
    ws.page_setup.paperSize = ws.PAPERSIZE_A4
    ws.page_setup.orientation = ws.ORIENTATION_LANDSCAPE if payload.get("orientation") == "landscape" else ws.ORIENTATION_PORTRAIT
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.page_margins.left = 0.4
    ws.page_margins.right = 0.4
    ws.page_margins.top = 0.5
    ws.page_margins.bottom = 0.5

    strip_metadata(wb)
    return wb


def main():
    if len(sys.argv) < 2:
        raise SystemExit("Usage: export_xlsx.py <output.xlsx>")
    payload = json.loads(sys.stdin.read() or "{}")
    wb = build_workbook(payload)
    wb.save(sys.argv[1])


if __name__ == "__main__":
    main()

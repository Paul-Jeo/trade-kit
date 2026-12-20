"""Load, clean and fill a local XLSX print template."""
from copy import copy
from functools import lru_cache
from io import BytesIO
import json
from pathlib import Path
import re
import sys
from zipfile import ZipFile

from openpyxl import load_workbook
from openpyxl.cell.cell import MergedCell
from openpyxl.drawing.image import Image
from openpyxl.formula import Tokenizer
from openpyxl.formula.tokenizer import TokenizerError
from openpyxl.formula.translate import Translator
from openpyxl.utils.cell import get_column_letter, range_boundaries
from PIL import Image as PillowImage, ImageOps

sys.path.insert(0, str(Path(__file__).resolve().parent))
from system_fonts import resolve_font

PLACEHOLDER = re.compile(r"\{\{\s*([a-zA-Z_]\w*(?:\.\w+)*)\s*\}\}")
CELL = re.compile(r"(?P<column>\$?[A-Z]{1,3})(?P<row>\$?\d{1,7})", re.I)
RANGE = re.compile(r"(?:(?P<sheet>'(?:[^']|'')+'|[\w .-]+)!)?(?P<first>[A-Z$]+\$?\d+)(?::(?P<last>[A-Z$]+\$?\d+))?", re.I)
NUMERIC = re.compile(r"-?\d[\d,]*(?:\.\d+)?")
NUMERIC_KEYS = {"index", "quantity", "price", "amount", "wattPrice", "cartons", "perCarton", "netWeight", "grossWeight",
                "volume", "totalCartons", "totalNetWeight", "totalGrossWeight", "totalVolume",
                "subtotal", "discount", "freight", "insurance", "fees", "total"}
MONEY_KEYS = {"item.price", "item.amount", "item.wattPrice",
              *("totals." + name for name in ("subtotal", "discount", "freight", "insurance", "fees", "total"))}
CURRENCY_PREFIX = re.compile(r'^\s*(?:\[[^\]]*\])*\s*(?:'
                             r'"[^"]*(?:[A-Z]{3}|[$€£¥￥₫₹₩₽])[^"]*"\s*|'
                             r'[A-Z]{3}\s*|\\?[$€£¥￥₫₹₩₽]\s*|\[\$[^\]-]+(?:-[^\]]+)?\]\s*)'
                             r'(?=[#0?])', re.I)
FUNCTIONS = {"SUM", "ROUND", "ROUNDUP", "ROUNDDOWN", "MIN", "MAX", "AVERAGE", "SUBTOTAL", "ABS", "COUNT"}


def checked_zip(path, required):
    with ZipFile(path) as archive:
        members = archive.infolist()
        if (required not in archive.namelist() or len(members) > 1000 or
                sum(entry.file_size for entry in members) > 80 * 1024 * 1024 or
                len({entry.filename for entry in members}) != len(members) or
                any(entry.flag_bits & 1 or entry.file_size > 24 * 1024 * 1024 for entry in members)):
            raise ValueError("文件里的内容太多，或文件受到了保护。")


def workbook(path):
    checked_zip(path, "xl/workbook.xml")
    book = load_workbook(path, keep_links=False, rich_text=False)
    if len(book.worksheets) > 12 or book.chartsheets:
        raise ValueError("请保留要做成模板的工作表后再导入。")
    for sheet in book.worksheets:
        if sheet.max_row > 4000 or sheet.max_column > 150 or len(sheet._cells) > 30_000:
            raise ValueError("工作表太大，请只保留单据区域。")
    return book


def safe_formula(value):
    try:
        return all(
            token.type in {"WSPACE", "PAREN", "SEP", "OP_PRE", "OP_IN", "OP_POST"} or
            (token.type == "FUNC" and (token.subtype == "CLOSE" or token.value[:-1].upper() in FUNCTIONS)) or
            (token.type == "OPERAND" and (token.subtype == "NUMBER" or
             (token.subtype == "RANGE" and RANGE.fullmatch(token.value))))
            for token in Tokenizer(value).items
        )
    except (TokenizerError, TypeError, ValueError):
        return False


def safe_picture(data):
    with PillowImage.open(BytesIO(data), formats=["PNG", "JPEG", "WEBP", "GIF"]) as image:
        if image.width * image.height > 16_000_000:
            raise ValueError("图片尺寸太大。")
        corrected = ImageOps.exif_transpose(image)
        corrected.thumbnail((1600, 1600))
        # Re-encode so the workbook carries pixels without the original metadata.
        output = BytesIO()
        corrected.convert("RGBA").save(output, format="PNG")
    return output.getvalue()


def clear_source_images(sheet, item_row=None, extra_rows=()):
    # Preserve the position only. openpyxl rebuilds drawing and media relations
    # from _images and _charts when saving, including for older saved templates.
    existing = {match[1].removesuffix("Img") for cell in sheet._cells.values() if isinstance(cell.value, str)
                for match in PLACEHOLDER.finditer(cell.value)}
    last_item_row = max((item_row, *extra_rows)) if item_row is not None else None
    for drawing in sheet._images:
        start = getattr(drawing.anchor, "_from", None)
        if start is None:
            continue
        row, col = start.row + 1, start.col + 1
        if not (1 <= row <= 4000 and 1 <= col <= 150):
            continue
        if item_row is not None and item_row <= row <= last_item_row:
            continue
        key = "logo" if row < (item_row or 9) else "seal"
        if key in existing:
            continue
        cell = sheet.cell(row, col)
        if isinstance(cell, MergedCell):
            area = next(region for region in sheet.merged_cells.ranges if cell.coordinate in region)
            cell = sheet.cell(area.min_row, area.min_col)
        if cell.value is None:
            cell.value = "{{" + key + "}}"
            existing.add(key)
    sheet._images.clear()


def stripped_workbook(book):
    book.defined_names.clear()
    book.custom_doc_props.props.clear()
    for key in ("title", "subject", "creator", "keywords", "description", "lastModifiedBy", "category", "identifier"):
        setattr(book.properties, key, None)
    for sheet in book.worksheets:
        sheet.defined_names.clear()
        sheet._charts.clear()
        sheet._pivots.clear()
        sheet.tables.clear()
        sheet.conditional_formatting._cf_rules.clear()
        sheet.data_validations.dataValidation.clear()
        for header in ("oddHeader", "oddFooter", "evenHeader", "evenFooter", "firstHeader", "firstFooter"):
            part = getattr(sheet, header)
            for side in ("left", "center", "right"):
                getattr(part, side).text = None
        for cell in sheet._cells.values():
            if cell.has_style or cell.value is not None:
                if cell.hyperlink:
                    cell.hyperlink = None
                if cell.comment:
                    cell.comment = None
                if cell.data_type == "f" and (not isinstance(cell.value, str) or not safe_formula(cell.value)):
                    cell.value = None
    return book


def shifted_range(value, origin, changes, extend_single=False):
    match = RANGE.fullmatch(value)
    if not match:
        return value
    sheet = match["sheet"]
    title = sheet[1:-1].replace("''", "'") if sheet and sheet.startswith("'") else sheet or origin
    if title not in changes:
        return value
    row, extra = changes[title]

    def shift(address, endpoint=False):
        point = CELL.fullmatch(address)
        number = point["row"]
        n = int(number.lstrip("$"))
        moved = n + extra if n > row or (endpoint and n == row) else n
        return f'{point["column"]}{"$" if number.startswith("$") else ""}{moved}'

    first, last = match["first"], match["last"]
    if not last and extend_single and int(CELL.fullmatch(first)["row"].lstrip("$")) == row:
        last = first
    prefix = f"{sheet}!" if sheet else ""
    return prefix + shift(first) + (":" + shift(last, endpoint=True) if last else "")


def shift_formula(value, sheet, changes, from_below):
    tokens = Tokenizer(value).items
    # A one-cell SUM immediately below a one-row prototype should include the inserted rows.
    single_sum = from_below and len(tokens) == 3 and tokens[0].value.upper() == "SUM("
    return "=" + "".join(
        shifted_range(token.value, sheet, changes, single_sum) if token.type == "OPERAND" and token.subtype == "RANGE"
        else token.value for token in tokens
    )


def template_row(sheet):
    rows = {cell.row for cell in sheet._cells.values() if isinstance(cell.value, str) and
            any(key.startswith("item.") for key in PLACEHOLDER.findall(cell.value))}
    if len(rows) > 1:
        raise ValueError("请只保留一行商品样式后再导入。")
    return next(iter(rows), None)


def expand_sheet(sheet, row, extra):
    from openpyxl.worksheet.cell_range import CellRange
    merged = [CellRange(str(region)) for region in sheet.merged_cells.ranges]
    for region in merged:
        if region.min_row < region.max_row and region.min_row <= row <= region.max_row and any(
            isinstance(sheet.cell(row, col).value, str) and "{{item." in sheet.cell(row, col).value
            for col in range(region.min_col, region.max_col + 1)
        ):
            raise ValueError("商品行跨行合并，请改为单行后再导入。")
        sheet.unmerge_cells(str(region))
    sheet.insert_rows(row + 1, extra)
    for number, dimension in sorted(list(sheet.row_dimensions.items()), reverse=True):
        if number > row:
            del sheet.row_dimensions[number]
            dimension.index = number + extra
            sheet.row_dimensions[dimension.index] = dimension
    for index in range(1, extra + 1):
        if row in sheet.row_dimensions:
            dimension = copy(sheet.row_dimensions[row])
            dimension.index = row + index
            sheet.row_dimensions[row + index] = dimension
        for col in range(1, sheet.max_column + 1):
            source, target = sheet.cell(row, col), sheet.cell(row + index, col)
            target._style = copy(source._style)
            target.value = source.value
            target.data_type = source.data_type
    for region in merged:
        if region.min_row > row:
            region.shift(row_shift=extra)
        elif region.min_row < region.max_row and region.max_row >= row:
            region.max_row += extra
        elif region.min_row == row:
            for index in range(1, extra + 1):
                duplicate = CellRange(str(region))
                duplicate.shift(row_shift=index)
                sheet.merge_cells(str(duplicate))
        sheet.merge_cells(str(region))
    for page_break in sheet.row_breaks.brk:
        if page_break.id >= row:
            page_break.id += extra
    if sheet.auto_filter.ref:
        sheet.auto_filter.ref = shifted_range(sheet.auto_filter.ref, sheet.title, {sheet.title: (row, extra)})
    if sheet.print_area:
        sheet.print_area = [shifted_range(str(area), sheet.title, {sheet.title: (row, extra)}).split("!")[-1]
                            for area in sheet._print_area.ranges]
    if sheet.print_title_rows:
        start, end = (int(part.lstrip("$")) for part in sheet.print_title_rows.split(":"))
        sheet.print_title_rows = f"{start + (extra if start > row else 0)}:{end + (extra if end > row else 0)}"


def find_value(data, key):
    for part in key.split("."):
        if isinstance(data, list) and part.isdecimal() and int(part) < len(data):
            data = data[int(part)]
        else:
            data = data.get(part) if isinstance(data, dict) else None
    return data if isinstance(data, (str, int, float)) and not isinstance(data, bool) else ""


def put_picture(sheet, cell, value):
    import base64
    if not isinstance(value, str) or not re.fullmatch(r"data:image/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/]+={0,2}", value, re.I):
        return
    picture = Image(BytesIO(safe_picture(base64.b64decode(value.split(",", 1)[1], validate=True))))
    first, last = cell.column, cell.column
    top, bottom = cell.row, cell.row
    for area in sheet.merged_cells.ranges:
        if cell.coordinate in area:
            first, last, top, bottom = area.min_col, area.max_col, area.min_row, area.max_row
            break
    width = sum((sheet.column_dimensions.get(get_column_letter(col)).width
                 if get_column_letter(col) in sheet.column_dimensions else 9) * 7 for col in range(first, last + 1))
    height = sum(((sheet.row_dimensions.get(row).height if row in sheet.row_dimensions else None) or 15) * 4 / 3
                 for row in range(top, bottom + 1))
    ratio = min(width / picture.width, height / picture.height, 1)
    picture.width, picture.height = picture.width * ratio, picture.height * ratio
    sheet.add_image(picture, cell.coordinate)


@lru_cache(maxsize=2)
def chinese_family(bold):
    from reportlab.pdfbase.ttfonts import TTFont
    path, index = resolve_font('zh_bold' if bold else 'zh')
    face = TTFont('template', str(path), subfontIndex=index).face
    return face.familyName.decode('utf-8') if isinstance(face.familyName, bytes) else face.familyName


def fill(path, output, payload):
    book = stripped_workbook(workbook(path))
    context = payload["context"]
    items = context["items"]
    extra = max(0, len(items) - 1)
    rows = {sheet.title: template_row(sheet) for sheet in book.worksheets}
    changes = {title: (row, extra) for title, row in rows.items() if row is not None and extra}
    accent = payload.get("accent", "#194D85").upper()
    currency_formats = {}
    for sheet in book.worksheets:
        row = rows[sheet.title]
        clear_source_images(sheet, row)
        if sheet.title in changes:
            expand_sheet(sheet, row, extra)
        for cell in list(sheet._cells.values()):
            value = cell.value
            if not isinstance(value, str):
                continue
            if cell.data_type == "f":
                if row is not None and row < cell.row <= row + extra:
                    origin = f"{cell.column_letter}{row}"
                    value = Translator(value, origin=origin).translate_formula(cell.coordinate)
                    # Relative product references already moved with the clone.
                    external_changes = {key: val for key, val in changes.items() if key != sheet.title}
                    cell.value = shift_formula(value, sheet.title, external_changes, False)
                else:
                    cell.value = shift_formula(value, sheet.title, changes, row is not None and cell.row > row + extra)
                continue
            placeholders = list(PLACEHOLDER.finditer(value))
            if re.fullmatch(r"#[0-9A-F]{6}", accent) and accent != "#194D85" and (
                any(match[1] == "doc.title" for match in placeholders) or (row is not None and cell.row == row - 1 and cell.font.bold)
            ):
                font = copy(cell.font)
                font.color = "FF" + accent[1:]
                cell.font = font
            if not placeholders:
                continue
            item = items[cell.row - row] if row is not None and 0 <= cell.row - row < len(items) else {}
            data = {**context, "item": item}
            whole = len(placeholders) == 1 and placeholders[0].group(0) == value
            key = placeholders[0][1]
            if whole and key in {"logo", "logoImg", "seal", "sealImg", "item.imageTag"}:
                images = item.get("imageTag", []) if key == "item.imageTag" else [context.get(key.removesuffix("Img") + "Img", "")]
                if images:
                    put_picture(sheet, cell, images[0])
                cell.value = None
                continue
            result = PLACEHOLDER.sub(lambda match: str(find_value(data, match[1])), value)
            if whole and key.split(".")[-1] in NUMERIC_KEYS and NUMERIC.fullmatch(result):
                numeric = result.replace(",", "")
                if key in MONEY_KEYS:
                    places = context["currencyDigits"]
                    source_format = cell.number_format
                    prefix = f'"{context["totals"]["currency"]}" ' if CURRENCY_PREFIX.match(source_format) else ""
                    cell.number_format = prefix + "#,##0" + ("." + "0" * places if places else "")
                    if prefix:
                        currency_formats[source_format] = cell.number_format
                else:
                    cell.number_format = "General"
                # Excel only stores 15 significant digits. Preserve larger exact values as text.
                if len(numeric.replace(".", "").lstrip("-0")) <= 15:
                    cell.value = float(numeric) if "." in numeric else int(numeric)
                    continue
            if re.search(r"[㐀-鿿]", result) and cell.font.name in (None, "Calibri", "Arial", "Aptos"):
                font = copy(cell.font)
                font.name = chinese_family(font.bold)
                font.scheme = None
                cell.font = font
            cell.value = result
            cell.data_type = "s"
            if "\n" in result or "\r" in result:
                alignment = copy(cell.alignment)
                alignment.wrap_text = True
                alignment.vertical = "top"
                cell.alignment = alignment
                dimension = sheet.row_dimensions[cell.row]
                line_height = max(sheet.sheet_format.defaultRowHeight or 15, (cell.font.sz or 11) * 1.35)
                dimension.height = max(dimension.height or 0, line_height * len(result.splitlines()))
        sheet.page_setup.paperSize = sheet.PAPERSIZE_A4
        sheet.page_setup.orientation = payload["orientation"]
        if sheet.page_setup.fitToWidth is None and sheet.page_setup.scale is None:
            sheet.sheet_properties.pageSetUpPr.fitToPage = True
            sheet.page_setup.fitToWidth, sheet.page_setup.fitToHeight = 1, 0
    # Saving rewrites every imported format, including styles left behind by the filled cells.
    for index, source_format in enumerate(book._number_formats):
        if source_format in currency_formats:
            book._number_formats[index] = currency_formats[source_format]
    book.save(output)


if __name__ == "__main__":
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8')
    fill(Path(sys.argv[1]), Path(sys.argv[2]), json.load(sys.stdin))

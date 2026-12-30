"""Inspect uploaded office files and create blank templates or visual references."""
from contextlib import closing
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import re
import sys
from zipfile import ZipFile, ZIP_DEFLATED


def checked_zip(path, required):
    with ZipFile(path) as archive:
        members = archive.infolist()
        if (required not in archive.namelist() or len(members) > 1000 or
                sum(entry.file_size for entry in members) > 80 * 1024 * 1024 or
                len({entry.filename for entry in members}) != len(members) or
                any(entry.flag_bits & 1 or entry.file_size > 24 * 1024 * 1024 for entry in members)):
            raise ValueError("文件里的内容太多，或文件受到了保护。")


def safe_picture(data):
    from PIL import Image, ImageOps

    with Image.open(BytesIO(data), formats=["PNG", "JPEG", "WEBP", "GIF"]) as image:
        if image.width * image.height > 16_000_000:
            raise ValueError("图片尺寸太大。")
        corrected = ImageOps.exif_transpose(image)
        corrected.thumbnail((1600, 1600))
        output = BytesIO()
        corrected.convert("RGBA").save(output, format="PNG")
    return output.getvalue()


def style_summary(cell):
    fill = cell.fill.fgColor
    return {
        "bold": bool(cell.font.bold),
        "fill": str(fill.value) if cell.fill.patternType else "",
        "border": any(getattr(cell.border, side, None) and getattr(cell.border, side).style
                      for side in ("left", "right", "top", "bottom")),
        "align": cell.alignment.horizontal,
        "numberFormat": cell.number_format,
    }


def inspect_xlsx(source, _work):
    from xlsx_template import workbook

    book = workbook(source)
    sheets, remaining = [], 2400
    for sheet in book.worksheets:
        if sheet.sheet_state != "visible":
            continue
        cells = []
        for cell in sorted(sheet._cells.values(), key=lambda cell: (cell.row, cell.column)):
            if cell.value is None:
                continue
            if remaining == 0:
                break
            cells.append(dict(cell=cell.coordinate, row=cell.row, col=cell.column,
                              text=str(cell.value)[:1000], style=style_summary(cell)))
            remaining -= 1
        sheets.append(dict(name=sheet.title, cells=cells,
                           merges=[str(area) for area in sorted(sheet.merged_cells.ranges, key=str)],
                           widths={col: dimension.width for col, dimension in sheet.column_dimensions.items()}))
    first = next((sheet for sheet in book.worksheets if sheet.sheet_state == "visible"), None)
    return dict(sheets=sheets, truncated=not remaining, orientation=first.page_setup.orientation if first else None)


def blank_xlsx(source, output):
    from openpyxl.utils.cell import coordinate_to_tuple
    from xlsx_template import clear_source_images, stripped_workbook, template_row, workbook

    instructions = json.load(sys.stdin)
    book = stripped_workbook(workbook(source))
    for sheet in list(book.worksheets):
        if sheet.sheet_state != "visible":
            book.remove(sheet)
            continue
        updates = instructions.get(sheet.title, {})
        for cell in sheet._cells.values():
            if cell.value is not None and cell.value not in ("{{logo}}", "{{seal}}", "{{logoImg}}", "{{sealImg}}"):
                cell.value = None
        for address, value in updates.get("cells", {}).items():
            row, col = coordinate_to_tuple(address)
            if row > 4000 or col > 150 or not isinstance(value, str) or len(value) > 500:
                raise ValueError("工作表有无法使用的内容。")
            cell = sheet[address]
            cell.value = value
            cell.data_type = "s"
        removed = updates.get("removeRows", [])
        clear_source_images(sheet, template_row(sheet), removed)
        remove_rows(sheet, removed)
    for index, sheet in enumerate(book.worksheets, 1):
        sheet.title = f"Template {index}"
    book.save(output)
    return {"written": True}


def remove_rows(sheet, rows):
    if not rows:
        return
    from openpyxl.worksheet.cell_range import CellRange

    start, end = min(rows), max(rows)
    if sorted(rows) != list(range(start, end + 1)) or start < 2 or end > sheet.max_row:
        raise ValueError("无法确认商品行的位置。")
    merged = [CellRange(str(area)) for area in sheet.merged_cells.ranges]
    # Do not delete rows shared by a vertically merged product or footer block.
    if any(area.min_row <= end and area.max_row >= start and
           (area.min_row < start or area.max_row > end) for area in merged):
        return
    for area in merged:
        sheet.unmerge_cells(str(area))
    count = end - start + 1
    sheet.delete_rows(start, count)
    for row, dimension in sorted(list(sheet.row_dimensions.items())):
        if row < start:
            continue
        del sheet.row_dimensions[row]
        if row > end:
            dimension.index = row - count
            sheet.row_dimensions[dimension.index] = dimension
    for area in merged:
        if area.min_row > end:
            area.shift(row_shift=-count)
            sheet.merge_cells(str(area))
        elif area.max_row < start:
            sheet.merge_cells(str(area))
    if sheet.print_area:
        areas = []
        for original in sheet._print_area.ranges:
            area = CellRange(str(original))
            first, last = area.min_row, area.max_row
            if first >= start and last <= end:
                continue
            area.min_row = first - count if first > end else min(first, start)
            area.max_row = last - count if last > end else min(last, start - 1)
            areas.append(str(area).split("!")[-1])
        sheet.print_area = areas


def pdf_pages(source, work):
    import pdfplumber
    import pypdfium2 as pdfium

    images = []
    with pdfium.PdfDocument(source) as document:
        for index in range(min(2, len(document))):
            with closing(document[index]) as page:
                width, height = page.get_size()
                if not width or not height:
                    raise ValueError("PDF 页面尺寸无效。")
                with closing(page.render(scale=min(2.2, 2000 / max(width, height)))) as bitmap:
                    target = work / f"source-{index + 1}.png"
                    bitmap.to_pil().save(target)
                    images.append(target.name)
    with pdfplumber.open(source, pages=[1, 2]) as document:
        hints = [{"width": round(page.width), "height": round(page.height), "words": [
            [str(word["text"])[:200], round(word["x0"]), round(word["top"])]
            for word in page.extract_words()[:1400]]} for page in document.pages[:2]]
    if not images:
        raise ValueError("PDF 没有可用的页面。")
    orientation = "landscape" if hints and hints[0]["width"] > hints[0]["height"] else "portrait"
    return dict(images=images, hints=hints, orientation=orientation)


def inspect_docx(source, work):
    from docx import Document
    from lxml import etree

    checked_zip(source, "word/document.xml")
    safe = work / "visual-source.docx"
    wordml = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
    parser = etree.XMLParser(resolve_entities=False, no_network=True)
    with ZipFile(source) as original, ZipFile(safe, "w", ZIP_DEFLATED) as cleaned:
        for name in original.namelist():
            parts = PurePosixPath(name).parts
            if not parts or name.startswith("/") or ".." in parts or "\\" in name:
                raise ValueError("Word 文件结构无效。")
            if any(part.lower() in {"embeddings", "activex", "customxml"} for part in parts) or name.lower().endswith((".bin", ".js", ".html", ".htm", ".mht")):
                continue
            data = original.read(name)
            if name.endswith((".xml", ".rels")):
                if re.search(rb"<!\s*(?:doctype|entity)", data, re.I) or b"\x00" in data[:128]:
                    raise ValueError("Word 文件含有无法读取的内容。")
                if name.endswith(".rels"):
                    root = etree.fromstring(data, parser)
                    for relation in list(root):
                        kind = relation.attrib.get("Type", "").rsplit("/", 1)[-1].lower()
                        if (relation.attrib.get("TargetMode", "").lower() == "external" or
                                re.match(r"(?:[a-z]+:|//|\\\\)", relation.attrib.get("Target", ""), re.I) or
                                kind in {"oleobject", "package", "afchunk", "vbaproject", "control", "attachedtemplate",
                                         "customxml", "customxmlprops"}):
                            root.remove(relation)
                    data = etree.tostring(root, encoding="utf-8", xml_declaration=True)
                elif name.startswith("word/") and re.search(rb"\b(?:instrText|fldSimple|altChunk|object)\b", data):
                    root = etree.fromstring(data, parser)
                    for element in root.iter(wordml + "instrText", wordml + "delInstrText"):
                        element.text = ""
                    for element in root.iter(wordml + "fldSimple"):
                        element.attrib.pop(wordml + "instr", None)
                    for element in list(root.iter(wordml + "altChunk", wordml + "object")):
                        element.getparent().remove(element)
                    data = etree.tostring(root, encoding="utf-8", xml_declaration=True)
            cleaned.writestr(name, data)
    doc = Document(safe)
    paragraphs = [p.text[:1000] for p in doc.paragraphs[:350] if p.text.strip()]
    tables = [[[cell.text[:300] for cell in row.cells[:40]] for row in table.rows[:80]] for table in doc.tables[:12]]
    section = doc.sections[0]
    orientation = "landscape" if section.page_width and section.page_height and section.page_width > section.page_height else "portrait"
    return dict(paragraphs=paragraphs, tables=tables, file=safe.name, orientation=orientation)


def normalize_image(source, work):
    from PIL import Image

    target = work / "source-1.png"
    target.write_bytes(safe_picture(source.read_bytes()))
    with Image.open(target) as normalized:
        orientation = "landscape" if normalized.width > normalized.height else "portrait"
    return dict(images=[target.name], hints=[], orientation=orientation)


if __name__ == "__main__":
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8')
    mode, source, work = sys.argv[1:]
    methods = {"inspect-xlsx": inspect_xlsx, "blank-xlsx": blank_xlsx, "inspect-docx": inspect_docx,
               "inspect-pdf": pdf_pages, "normalize-image": normalize_image}
    print(json.dumps(methods[mode](Path(source), Path(work)), ensure_ascii=False, default=str))

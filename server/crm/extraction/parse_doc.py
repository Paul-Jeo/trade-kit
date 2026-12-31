"""Read a verified attachment from stdin. Never include parser diagnostics in the result."""
import io
import json
import logging
import sys
import warnings
import zipfile
from copy import copy
from xml.parsers import expat


def deny_network(event, args):
    if event.startswith("socket.") or event in ("subprocess.Popen", "os.system"):
        raise PermissionError()


sys.addaudithook(deny_network)
logging.disable(logging.CRITICAL)
warnings.filterwarnings("ignore")
LIMIT = 12_000
MAX_INPUT = 10 * 1024**2
CHUNK = 65536
OFFICE = "application/vnd.openxmlformats-officedocument."
DOCX = OFFICE + "wordprocessingml.document"
XLSX = OFFICE + "spreadsheetml.sheet"


def result(status, reason=None, excerpt="", **metadata):
    return dict(status=status, uncoveredReason=reason, excerpt=excerpt, metadata=metadata)


def text_result(lines, **metadata):
    excerpt = ""
    for line in lines:
        line = line.replace("\0", "").strip()
        if not line:
            continue
        if excerpt:
            line = "\n" + line
        remaining = LIMIT - len(excerpt)
        if len(line) > remaining:
            return result("parsed", "仅提取前 12,000 字", excerpt + line[:remaining], **metadata)
        excerpt += line
    if not excerpt:
        return result("metadata_only", "未找到可提取的文字", **metadata)
    return result("parsed", excerpt=excerpt.strip(), **metadata)


def xml_guard():
    def reject(*args):
        raise ValueError()

    def start(name, attrs):
        if name.split(":")[-1] == "Relationship":
            target = attrs.get("Target", "").strip()
            if attrs.get("TargetMode", "").lower() == "external" or ":" in target or target.startswith(("//", "\\")):
                reject()
        if "macroenabled" in attrs.get("ContentType", "").lower():
            reject()

    parser = expat.ParserCreate()
    parser.StartDoctypeDeclHandler = reject
    parser.StartElementHandler = start
    return parser


def office_guard(stream):
    max_bytes = 32 * 1024**2
    oversized = result("oversized", "压缩包条目数、解压大小或压缩比超限")
    total_bytes = 0
    with zipfile.ZipFile(stream) as archive:
        items = archive.infolist()
        if len(items) > 500:
            return oversized
        if any(i.flag_bits & 1 for i in items):
            return result("encrypted", "文件已加密")
        for header in items:
            if header.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                return result("unsupported", "不支持此压缩方式")
            path = header.filename.lower()
            if path.endswith("vbaproject.bin") or path.startswith("xl/externallinks/"):
                return result("unsupported", "不支持宏或外部链接")
            parser = xml_guard() if path.endswith((".xml", ".rels")) else None
            # ZipExtFile truncates output to file_size, even if the CRC matches only a forged prefix.
            item = copy(header)
            item.file_size = max_bytes + CHUNK + 1
            entry_bytes = 0
            try:
                with archive.open(item) as fp:
                    while chunk := fp.read(CHUNK):
                        entry_bytes += len(chunk)
                        total_bytes += len(chunk)
                        if (total_bytes > max_bytes or entry_bytes > 100 * max(1, item.compress_size)
                                or entry_bytes > header.file_size):
                            return oversized
                        if parser:
                            parser.Parse(chunk, False)
                if entry_bytes != header.file_size:
                    return oversized
                if parser:
                    parser.Parse(b"", True)
            except (ValueError, expat.ExpatError):
                return result("unsupported", "不支持外链、宏、DTD 或无效 XML")


def spreadsheet(stream):
    from openpyxl import load_workbook
    workbook = load_workbook(stream, read_only=True, data_only=True, keep_links=False, keep_vba=False)
    try:
        count = 0
        lines = []
        length = 0
        for sheet in workbook.worksheets:
            if (sheet.max_row or 0) * (sheet.max_column or 0) > 20_000 - count:
                return result("oversized", "工作簿超过 20,000 个单元格")
            sheet.reset_dimensions()
            for row in sheet.iter_rows():
                count += max(1, len(row))
                if count > 20_000:
                    return result("oversized", "工作簿超过 20,000 个单元格")
                for cell in row:
                    if cell.value is not None and length <= LIMIT:
                        line = f"[{sheet.title}!{cell.coordinate}] {cell.value}"
                        lines.append(line)
                        length += len(line)
        return text_result(lines, cells=count)
    finally:
        workbook.close()


def word_lines(stream):
    from docx import Document
    from docx.text.paragraph import Paragraph
    paragraph = table = 0
    for block in Document(stream).iter_inner_content():
        if isinstance(block, Paragraph):
            paragraph += 1
            text = block.text.strip()
            if text:
                yield f"[段落 {paragraph}] {text}"
        else:
            table += 1
            for i, row in enumerate(block.rows, 1):
                cells = [cell.text.strip() for cell in row.cells]
                if any(cells):
                    yield f"[表 {table} 行 {i}] " + " | ".join(cells)


def parse(data, mime):
    if not data:
        return result("failed", "文件为空")
    if len(data) > MAX_INPUT:
        return result("oversized", "文件超过 10 MiB")
    stream = io.BytesIO(data)
    if mime == "application/pdf":
        from pypdf import PdfReader
        pdf = PdfReader(stream)
        if pdf.is_encrypted:
            return result("encrypted", "PDF 已加密")
        pages = len(pdf.pages)
        if pages > 20:
            return result("oversized", "PDF 超过 20 页", pages=pages)
        return text_result((f"[第 {n} 页] {text}" for n, page in enumerate(pdf.pages, 1)
                            if (text := page.extract_text()).strip()), pages=pages)
    if data.startswith(bytes.fromhex("d0cf11e0a1b11ae1")):
        if "EncryptedPackage".encode("utf-16le") in data or "EncryptionInfo".encode("utf-16le") in data:
            return result("encrypted", "Office 文件已加密")
        return result("unsupported", "不支持旧版 Office 文件")
    if mime in (DOCX, XLSX, "application/zip"):
        blocked = office_guard(stream)
        if blocked:
            return blocked
        stream.seek(0)
        if mime == DOCX:
            return text_result(word_lines(stream))
        if mime == XLSX:
            return spreadsheet(stream)
    if mime in ("image/png", "image/jpeg", "image/webp", "image/gif"):
        from PIL import Image
        Image.MAX_IMAGE_PIXELS = 25_000_000
        try:
            with Image.open(stream, formats=["PNG", "JPEG", "WEBP", "GIF"]) as image:
                if image.width * image.height > Image.MAX_IMAGE_PIXELS:
                    raise Image.DecompressionBombError()
                return result("metadata_only", "图片内容未自动识别，可手工记录",
                              width=image.width, height=image.height, format=image.format)
        except Image.DecompressionBombError:
            return result("oversized", "图片超过 2,500 万像素")
    return result("unsupported", "暂不支持此文件格式")


if __name__ in ("__main__", "<run_path>"):
    try:
        data = bytearray()
        while len(data) <= MAX_INPUT and (chunk := sys.stdin.buffer.read(CHUNK)):
            data.extend(chunk)
        output = parse(data, sys.argv[1])
    except ImportError:
        output = result("metadata_only", "解析器暂不可用，请手工记录")
    except Exception:
        output = result("failed", "文件损坏或无法安全解析")
    print(json.dumps(output, ensure_ascii=True))

"""Bounded, in-memory Bot attachment conversion. Run with Python -I -B."""
import base64
import io
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from parse_doc import office_guard, word_lines

LIMIT = 16_384
MAX_BYTES = 16 * 1024**2
MAX_CELLS = 20_000
MAX_SCANS = 3


def excerpt(text, notices, images=None):
    text = text.replace("\0", "").strip()
    if len(text) + (len("，".join(notices)) + 3 if notices else 0) > LIMIT:
        notices.append("摘录限前 16,384 字（含提示）")
    if not text and not images and not notices:
        return {"error": "未找到可读取的内容，请检查文件"}
    result = {}
    if notices:
        result["parseNotice"] = "，".join(notices)
        text = f"【{result['parseNotice']}】\n{text}"
    result["textExcerpt"] = text[:LIMIT]
    if images:
        result["pageImages"] = images
    return result


def jpeg(image, name):
    from PIL import ImageOps
    image.thumbnail((1600, 1600))
    rgb = ImageOps.exif_transpose(image).convert("RGB")
    for quality in (85, 68, 50):
        stream = io.BytesIO()
        rgb.save(stream, format="JPEG", quality=quality)
        if stream.tell() <= 4 * 1024**2:
            data = base64.b64encode(stream.getvalue()).decode("ascii")
            return dict(name=name, size=stream.tell(), mimeType="image/jpeg", dataUrl="data:image/jpeg;base64," + data)
    raise ValueError()


def pdf_content(data):
    from pypdf import PdfReader
    pdf = PdfReader(io.BytesIO(data))
    if pdf.is_encrypted:
        return {"error": "PDF 已加密，请解除密码后上传"}
    count = len(pdf.pages)
    notices = [f"共 {count} 页，已提取前 20 页"] if count > 20 else []
    text = ""
    scans = []
    for index in range(min(count, 20)):
        page = pdf.pages[index]
        try:
            line = page.extract_text().strip()
        except Exception:
            line = ""
        if line and len(text) <= LIMIT:
            text += f"[第 {index + 1} 页] {line[:LIMIT + 1]}\n"
        if len(line) >= 100:
            continue
        try:
            if line and not page.images.keys():
                continue
        except Exception:
            # A broken XObject index can still be rendered by PDFium.
            pass
        scans.append(index)
    images = []
    if scans:
        import pypdfium2
        with pypdfium2.PdfDocument(data) as document:
            for index in scans[:MAX_SCANS]:
                page = document[index]
                try:
                    bitmap = page.render(scale=1600 / max(page.get_size()))
                    try:
                        images.append(jpeg(bitmap.to_pil(), f"page-{index + 1}.jpg"))
                    finally:
                        bitmap.close()
                finally:
                    page.close()
        pages = "、".join(str(i + 1) for i in scans[:MAX_SCANS])
        notices.append(f"第 {pages} 页已转图片（共 {len(images)} 页）")
        if len(scans) > MAX_SCANS:
            notices.append(f"另有 {len(scans) - MAX_SCANS} 页未转图片")
    return excerpt(text, notices, images)


def excel_content(stream):
    from openpyxl import load_workbook
    workbook = load_workbook(stream, read_only=True, data_only=True, keep_links=False)
    count = 0
    text = ""
    try:
        for sheet in workbook.worksheets:
            sheet.reset_dimensions()
            for row in sheet.iter_rows():
                for cell in row or (None,):
                    count += 1
                    if count > MAX_CELLS:
                        return excerpt(text, ["按工作表顺序仅读取前 20,000 个单元格"])
                    if cell is not None and cell.value is not None and len(text) <= LIMIT:
                        text += f"[{sheet.title}!{cell.coordinate}] {cell.value}\n"
        return excerpt(text, [])
    finally:
        workbook.close()


def parse(data, ext):
    if ext in (".doc", ".xls"):
        return {"error": "暂不支持旧版 .doc/.xls，请另存为 .docx/.xlsx 后上传"}
    if len(data) > MAX_BYTES:
        return {"error": "每个附件不能超过 16 MB"}
    if ext == ".pdf":
        return pdf_content(data)
    if ext in (".csv", ".tsv", ".txt"):
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            try:
                text = data.decode("gb18030")
            except UnicodeDecodeError:
                text = data.decode("utf-8", errors="replace")
        return excerpt(text, [])
    stream = io.BytesIO(data)
    if ext in (".docx", ".xlsx"):
        if data.startswith(bytes.fromhex("d0cf11e0a1b11ae1")):
            return {"error": "请解除 Office 文件密码并另存为新版格式后上传"}
        blocked = office_guard(stream)
        if blocked:
            return {"error": blocked["uncoveredReason"] + "，请检查文件后重试"}
        stream.seek(0)
        if ext == ".xlsx":
            return excel_content(stream)
        text = ""
        for line in word_lines(stream):
            text += line + "\n"
            if len(text) > LIMIT:
                break
        return excerpt(text, [])
    from PIL import Image
    if ext in (".heic", ".heif"):
        from pillow_heif import register_heif_opener
        register_heif_opener(decode_threads=1, thumbnails=False, depth_images=False, aux_images=False)
    formats = {".heic": "HEIF", ".heif": "HEIF", ".jpg": "JPEG", ".jpeg": "JPEG", ".png": "PNG", ".webp": "WEBP"}
    with Image.open(stream, formats=[formats[ext]]) as image:
        if image.width * image.height > 50_000_000:
            return {"error": "图片像素过高，请缩小后上传"}
        return jpeg(image, "image.jpg")


if __name__ == "__main__":
    try:
        if sys.platform.startswith("linux"):
            import resource
            # Bound heap and writable private mappings without charging native libraries' address reservations.
            resource.setrlimit(resource.RLIMIT_DATA, (320 * 1024**2, 320 * 1024**2))
        output = parse(sys.stdin.buffer.read(MAX_BYTES + 1), sys.argv[1])
    except ImportError:
        output = {"error": "附件解析暂不可用，请稍后重试"}
    except Exception:
        output = {"error": "文件损坏、加密或格式不符，请检查后重新上传"}
    print(json.dumps(output, ensure_ascii=True))

import base64
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import unittest
import zipfile

from PIL import Image
from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.utils import ImageReader
from docx import Document
from openpyxl import Workbook
import pillow_heif

ROOT = Path(__file__).resolve().parents[1]
PARSER = ROOT / "server" / "crm" / "extraction" / "bot_attachment.py"


def parse(data, ext):
    result = subprocess.run([sys.executable, "-X", "utf8", "-I", "-B", str(PARSER), ext],
                            input=data, stdout=subprocess.PIPE, check=True, timeout=30)
    return json.loads(result.stdout)


def pdf(pages):
    stream = io.BytesIO()
    canvas = Canvas(stream, pagesize=(400, 600))
    for page in pages:
        if page:
            canvas.drawString(30, 500, page)
        else:
            canvas.drawImage(ImageReader(Image.new("RGB", (100, 150), "red")), 0, 0, 400, 600)
        canvas.showPage()
    canvas.save()
    return parse(stream.getvalue(), ".pdf")


class Attachments(unittest.TestCase):
    def check_image(self, image):
        self.assertEqual(image["mimeType"], "image/jpeg")
        self.assertLessEqual(len(image["dataUrl"]), 5_600_000)
        data = base64.b64decode(image["dataUrl"].split(",")[1])
        self.assertEqual(len(data), image["size"])
        self.assertLessEqual(len(data), 4 * 1024**2)
        self.assertLessEqual(max(Image.open(io.BytesIO(data)).size), 1600)

    def test_pdf(self):
        self.assertNotIn("pageImages", pdf(["Invoice"]))
        mixed = pdf(["Invoice", None])
        self.assertIn("Invoice", mixed["textExcerpt"])
        self.check_image(mixed["pageImages"][0])
        scanned = pdf([None] * 7)
        self.assertEqual(len(scanned["pageImages"]), 3)
        self.assertIn("3", scanned["parseNotice"])
        long = pdf([str(n) for n in range(21)])
        self.assertIn("前 20 页", long["parseNotice"])
        self.assertIn("共 21 页", long["textExcerpt"])
        self.assertNotIn("[第 21 页]", long["textExcerpt"])

    def test_read_only_workbooks_reset_dimensions(self):
        # The knowledge base also embeds Python in TypeScript.
        paths = subprocess.check_output(
            ["git", "grep", "-lz", "-F", "load_workbook", "--", "*.py", "*.ts", "*.mjs", "*.js"],
            cwd=ROOT, encoding="utf8",
        )
        for path in paths.rstrip("\0").split("\0"):
            source = (ROOT / path).read_text(encoding="utf8")
            for block in re.split(r"\bload_workbook\s*\(", source)[1:]:
                if re.search(r"\bread_only\s*=\s*True\b", block):
                    before_read = re.split(r"\.(?:iter_rows|values)\b", block, 1)[0]
                    self.assertRegex(before_read, r"\.reset_dimensions\s*\(\s*\)", path)

    def test_excel_stale_dimensions(self):
        workbook = Workbook()
        workbook.active.append(["product", "price"])
        workbook.active.append(["panel", 22])
        source, stale = io.BytesIO(), io.BytesIO()
        workbook.save(source)
        with zipfile.ZipFile(source) as original, zipfile.ZipFile(stale, "w") as changed:
            for entry in original.infolist():
                data = original.read(entry)
                if entry.filename == "xl/worksheets/sheet1.xml":
                    self.assertIn(b'<dimension ref="A1:B2"/>', data)
                    data = data.replace(b'<dimension ref="A1:B2"/>', b'<dimension ref="A1"/>')
                changed.writestr(entry, data)
        text = parse(stale.getvalue(), ".xlsx")["textExcerpt"]
        self.assertIn("[Sheet!B1] price", text)
        self.assertIn("[Sheet!B2] 22", text)

    def test_excel(self):
        workbook = Workbook()
        sheet = workbook.active
        sheet.append(["price", 22])
        stream = io.BytesIO()
        workbook.save(stream)
        self.assertIn("price", parse(stream.getvalue(), ".xlsx")["textExcerpt"])
        sheet["A20001"] = "excluded"
        stream = io.BytesIO()
        workbook.save(stream)
        result = parse(stream.getvalue(), ".xlsx")
        self.assertIn("20,000", result["parseNotice"])
        self.assertNotIn("excluded", result["textExcerpt"])

    def test_office_guard(self):
        for name, data in [("xl/vbaProject.bin", b"macro"), ("word/document.xml", b"<!DOCTYPE doc><doc/>"),
                           ("xl/sheet.xml", b"0" * 50000)]:
            stream = io.BytesIO()
            with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as archive:
                archive.writestr(name, data)
            for ext in (".docx", ".xlsx"):
                self.assertIn("error", parse(stream.getvalue(), ext))
        for ext in (".doc", ".xls"):
            self.assertIn("另存为", parse(b"old", ext)["error"])

    def test_text(self):
        for codec in ("gb18030", "cp1252"):
            result = parse("price,€\npart,42".encode(codec), ".csv")
            self.assertIn("part,42", result["textExcerpt"])
        self.assertIn("€", parse("price,€".encode("gb18030"), ".csv")["textExcerpt"])
        self.assertIn("ABC\t42", parse(b"\xff\nABC\t42", ".tsv")["textExcerpt"])
        for ext, codec in [(".csv", "utf8"), (".csv", "utf-8-sig"), (".tsv", "gbk")]:
            result = parse(("单价\t20\n" * 8000).encode(codec), ext)
            self.assertIn("单价", result["textExcerpt"])
            self.assertLessEqual(len(result["textExcerpt"]), 16384)
            self.assertIn("16,384", result["parseNotice"])
        doc = Document()
        doc.add_paragraph("Invoice")
        doc.add_table(1, 1).cell(0, 0).text = "FOB"
        stream = io.BytesIO()
        doc.save(stream)
        text = parse(stream.getvalue(), ".docx")["textExcerpt"]
        self.assertIn("Invoice", text)
        self.assertIn("FOB", text)

    def test_heic(self):
        stream = io.BytesIO()
        pillow_heif.from_pillow(Image.new("RGB", (1700, 400), "red")).save(stream)
        self.check_image(parse(stream.getvalue(), ".heic"))
        self.check_image(parse(stream.getvalue(), ".heif"))


if __name__ == "__main__":
    unittest.main()

"""Check that ReportLab's RGBA soft mask leaves a line visible below a PNG."""
import io

import pymupdf as fitz
from PIL import Image
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

png = Image.new("RGBA", (40, 40), (255, 0, 0, 0))
png.paste((255, 0, 0, 255), (20, 0, 40, 40))
encoded = io.BytesIO()
png.save(encoded, "PNG")
pdf = io.BytesIO()
canvas = Canvas(pdf, pagesize=(100, 100), invariant=1)
canvas.setLineWidth(4)
canvas.line(10, 50, 90, 50)
canvas.drawImage(ImageReader(encoded), 30, 30, mask="auto")
canvas.save()

with fitz.open(stream=pdf.getvalue(), filetype="pdf") as document:
    pixels = document[0].get_pixmap()
    visible = pixels.pixel(40, 50)
    painted = pixels.pixel(60, 50)
assert visible == (0, 0, 0), visible
assert painted == (255, 0, 0), painted
print(f"Transparent half preserves line {visible}; opaque half paints {painted}.")

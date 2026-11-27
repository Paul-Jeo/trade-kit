"""Generate fictional red ink samples for the seal image tests."""
from pathlib import Path

from PIL import Image, ImageDraw

root = Path(__file__).resolve().parent
for name, paper in [
    ("white.jpg", (255, 255, 255)),
    ("gray.png", (224, 224, 224)),
    ("yellow.png", (240, 230, 210)),
]:
    def ink(alpha):
        return tuple(round(color * (1 - alpha) + pigment * alpha) for color, pigment in zip(paper, (255, 0, 0)))

    image = Image.new("RGB", (64, 64), paper)
    draw = ImageDraw.Draw(image)
    draw.ellipse((12, 12, 51, 51), fill=ink(0.37))
    draw.ellipse((17, 17, 46, 46), fill=(255, 0, 0))
    draw.rectangle((22, 25, 41, 38), fill=ink(0.61))
    if name == "yellow.png":
        image.putpixel((23, 32), (255, 200, 180))
    if name == "white.jpg":
        image.save(root / name, quality=92, subsampling=0)
    else:
        image.save(root / name)

image = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
draw = ImageDraw.Draw(image)
draw.ellipse((12, 12, 51, 51), fill=(255, 245, 245, 96))
draw.ellipse((17, 17, 46, 46), fill=(255, 0, 0, 255))
image.save(root / "transparent.png")

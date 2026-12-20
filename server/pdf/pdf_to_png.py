"""Rasterize a printed template and report preview dimensions."""
import json
from contextlib import closing
from pathlib import Path
import sys

import pypdfium2 as pdfium


def render(target, scale):
    pages = []
    with pdfium.PdfDocument(target) as pdf:
        if not 1 <= len(pdf) <= 100:
            raise ValueError("单据超过 100 页，请拆分后重试。")
        for index in range(len(pdf)):
            with closing(pdf[index]) as page:
                with closing(page.render(scale=scale)) as bitmap:
                    image = bitmap.to_pil()
                    name = f"page-{index + 1}.png"
                    image.save(Path(target).parent / name)
                    pages.append(dict(file=name, width=image.width, height=image.height))
    return dict(pages=pages, pageCount=len(pages))


if __name__ == "__main__":
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8')
    print(json.dumps(render(sys.argv[1], float(sys.argv[2]))))

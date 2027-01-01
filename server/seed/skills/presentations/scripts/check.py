"""Check a .pptx the way a careful person would, and render it so you can look at every slide.

    python3 check.py deck.pptx                 # measure + render contact sheets into deck-check/
    python3 check.py deck.pptx --pages 4,17    # also render these slides large, to look closely
    python3 check.py deck.pptx --no-render     # measure only

What it measures on every slide: text that does not fit its box, shapes that leave the slide, text smaller
than 12 pt, slides with too much text, and slides with text but without speaker notes. Then LibreOffice renders the
deck to PDF and PNG contact sheets (12 slides per sheet). Open every sheet and look: the numbers catch
overflow; only your eyes catch a slide that is dull, crowded, unbalanced or wrong.
"""
from __future__ import annotations

import argparse
import glob
import os
import shutil
import subprocess
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from deck import needed_height  # noqa: E402

from pptx import Presentation  # noqa: E402
from pptx.util import Emu  # noqa: E402

EMU_PER_IN = 914400
SMALL_OK = {"footer", "page", "source", "caption", "note", "kicker", "meta", "minutes-label"}


def frame_paras(shape):
    out = []
    for p in shape.text_frame.paragraphs:
        text = "".join(r.text for r in p.runs)
        size = None
        bold = False
        for r in p.runs:
            if r.font.size:
                size = r.font.size.pt
            bold = bold or bool(r.font.bold)
        size = size or 18
        after = p.space_after.pt if p.space_after is not None else 0
        ppr = p._p.pPr
        indent = int(ppr.get("marL", "0")) / 12700 if ppr is not None else 0
        out.append({"text": text or " ", "size": size, "bold": bold, "after": after, "indent": indent})
    return out


def measure(path: str) -> list[str]:
    prs = Presentation(path)
    sw, sh = prs.slide_width, prs.slide_height
    found = []
    for n, slide in enumerate(prs.slides, 1):
        total_chars = 0
        for shp in slide.shapes:
            if shp.left is not None and shp.width is not None:
                if shp.left < -Emu(10000) or shp.top < -Emu(10000) or shp.left + shp.width > sw + 10000 or shp.top + shp.height > sh + 10000:
                    found.append(f"slide {n}: '{shp.name}' goes beyond the slide edge")
            if not shp.has_text_frame or not shp.text_frame.text.strip():
                continue
            tf = shp.text_frame
            paras = frame_paras(shp)
            total_chars += sum(len(p["text"].replace(" ", "")) for p in paras) if shp.name not in SMALL_OK | {"page", "badge"} else 0
            for p in paras:
                if p["size"] < 12 and p["text"].strip() and shp.name not in SMALL_OK:
                    found.append(f"slide {n}: text at {p['size']:g} pt is too small to read: “{p['text'][:40]}”")
                    break
            ins = lambda v, d: (v if v is not None else d) / 12700  # noqa: E731
            width = shp.width / 12700 - ins(tf.margin_left, 91440) - ins(tf.margin_right, 91440)
            height = shp.height / 12700 - ins(tf.margin_top, 45720) - ins(tf.margin_bottom, 45720)
            need = needed_height(paras, width)
            if tf.word_wrap is not False and need > height * 1.04 + 2:
                found.append(f"slide {n}: text overflows '{shp.name}' (needs {need / 72:.2f} in, box {height / 72:.2f} in): “{tf.text[:50]}”")
        if total_chars > 380:
            found.append(f"slide {n}: {total_chars} letters of text on the slide; move detail to the notes or split it")
        notes = slide.notes_slide.notes_text_frame.text.strip() if slide.has_notes_slide else ""
        if not notes and n > 1 and total_chars > 80:
            found.append(f"slide {n}: no speaker notes")
    return found


def render(path: str, out: str, pages: list[int]) -> list[str]:
    office = shutil.which("soffice") or shutil.which("libreoffice")
    if not office:
        print("LibreOffice is not installed here, so the slides cannot be rendered. Look at them on your computer if you have one.")
        return []
    os.makedirs(out, exist_ok=True)
    profile = tempfile.mkdtemp(prefix="lo-")
    try:
        subprocess.run([office, f"-env:UserInstallation=file://{profile}", "--headless", "--convert-to", "pdf", "--outdir", out, path],
                       check=True, timeout=900, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    finally:
        shutil.rmtree(profile, ignore_errors=True)
    pdf = os.path.join(out, os.path.splitext(os.path.basename(path))[0] + ".pdf")
    for f in glob.glob(os.path.join(out, "thumb-*.png")) + glob.glob(os.path.join(out, "sheet-*.png")) + glob.glob(os.path.join(out, "slide-*.png")):
        os.remove(f)
    subprocess.run(["pdftoppm", "-r", "36", "-png", pdf, os.path.join(out, "thumb")], check=True, timeout=900)
    for p in pages:
        subprocess.run(["pdftoppm", "-r", "110", "-png", "-f", str(p), "-l", str(p), pdf, os.path.join(out, f"slide-{p:03d}")], check=True, timeout=300)
    from PIL import Image, ImageDraw
    thumbs = sorted(glob.glob(os.path.join(out, "thumb-*.png")))
    sheets = []
    for k in range(0, len(thumbs), 12):
        ims = [Image.open(t) for t in thumbs[k:k + 12]]
        w, h = ims[0].size
        sheet = Image.new("RGB", (w * 3 + 40, (h + 24) * 4 + 10), "#D9DCE3")
        draw = ImageDraw.Draw(sheet)
        for i, im in enumerate(ims):
            x, y = 10 + (i % 3) * (w + 10), 10 + (i // 3) * (h + 24)
            draw.text((x, y), f"{k + i + 1}", fill="#1D2433")
            sheet.paste(im, (x, y + 14))
        name = os.path.join(out, f"sheet-{k // 12 + 1:02d}.png")
        sheet.save(name)
        sheets.append(name)
    for t in thumbs:
        os.remove(t)
    print(f"PDF: {pdf}")
    return sheets


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("pptx")
    ap.add_argument("--out", help="folder for the PDF and pictures (default: <deck>-check)")
    ap.add_argument("--pages", default="", help="slides to render large, e.g. 3,7,12")
    ap.add_argument("--no-render", action="store_true")
    a = ap.parse_args()
    out = a.out or os.path.splitext(a.pptx)[0] + "-check"
    found = measure(a.pptx)
    for f in found:
        print("PROBLEM", f)
    print(f"{len(found)} problem(s) measured in {a.pptx}")
    if not a.no_render:
        pages = [int(x) for x in a.pages.split(",") if x.strip()]
        sheets = render(a.pptx, out, pages)
        for s in sheets:
            print("LOOK AT", s)
        for p in pages:
            for f in glob.glob(os.path.join(out, f"slide-{p:03d}*.png")):
                print("LOOK AT", f)
    sys.exit(1 if found else 0)


if __name__ == "__main__":
    main()

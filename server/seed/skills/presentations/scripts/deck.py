"""Slide kit for clear, good-looking 16:9 decks with Thai and English text.

Every text box is measured before it is placed: the kit picks the largest font size that fits, and when
even the smallest allowed size does not fit it records a problem instead of letting the text run out of
its box. Read the problems after building (deck.problems) and shorten the text; do not make the box
smaller or the font tiny.

    import sys; sys.path.insert(0, "<base directory>/scripts")
    from deck import Deck
    d = Deck(accent="1F5FBF", footer="Course name · Place")
    d.title("PLC Control + Smart Maintenance", "Module 1 · Day 1–2", kicker="BOI-STEM++ Reskill")
    d.bullets("Why factories switch to PLCs", ["Change the program, not the wiring", "..."], notes="...")
    d.save("deck.pptx")          # prints problems, if any

Or build a whole deck from an outline file: python3 deck.py outline.json deck.pptx
"""
from __future__ import annotations

import json
import os
import sys
import unicodedata
from functools import lru_cache

from PIL import ImageFont
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE, XL_LEGEND_POSITION
from pptx.enum.shapes import MSO_CONNECTOR, MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR, MSO_AUTO_SIZE, PP_ALIGN
from pptx.oxml.ns import qn
from pptx.util import Emu, Inches, Pt

try:
    from icu import BreakIterator, Locale  # Thai has no spaces between words; ICU knows where lines may break.
except ImportError:  # pragma: no cover
    BreakIterator = None

W, H = 13.333, 7.5
MARGIN = 0.6
LATIN, THAI = "Noto Sans", "Noto Sans Thai"
FONT_DIRS = ["/usr/share/fonts/truetype/noto", "/usr/share/fonts/opentype/noto", os.path.expanduser("~/.fonts")]
FILES = {(LATIN, False): "NotoSans-Regular.ttf", (LATIN, True): "NotoSans-Bold.ttf",
         (THAI, False): "NotoSansThai-Regular.ttf", (THAI, True): "NotoSansThai-Bold.ttf"}
LINE = 1.1  # line spacing set on every paragraph

LABELS = {
    "th": {"activity": "กิจกรรม", "minutes": "นาที", "goal": "เป้าหมาย", "steps": "ขั้นตอน", "output": "ผลงานที่ได้",
           "materials": "สิ่งที่ใช้", "question": "คำถาม", "source": "ที่มา", "agenda": "กำหนดการ", "situation": "สถานการณ์",
           "action": "สิ่งที่ทำ", "result": "ผลลัพธ์", "example": "ตัวอย่างสมมติ", "choices": "กขคงจฉ"},
    "en": {"activity": "Activity", "minutes": "min", "goal": "Goal", "steps": "Steps", "output": "Output",
           "materials": "You need", "question": "Question", "source": "Source", "agenda": "Agenda", "situation": "Situation",
           "action": "What was done", "result": "Result", "example": "Illustrative example", "choices": "ABCDEF"},
}


def rgb(hex_: str) -> RGBColor:
    return RGBColor.from_string(hex_.lstrip("#").upper())


def mix(hex_: str, other: str, t: float) -> str:
    a, b = rgb(hex_), rgb(other)
    return "".join(f"{round(a[i] + (b[i] - a[i]) * t):02X}" for i in range(3))


# ---------------------------------------------------------------- measuring text

@lru_cache(maxsize=None)
def _font(family: str, bold: bool) -> ImageFont.FreeTypeFont | None:
    for d in FONT_DIRS:
        p = os.path.join(d, FILES[(family, bold)])
        if os.path.exists(p):
            return ImageFont.truetype(p, 1000)
    return None


def _is_thai(ch: str) -> bool:
    return "฀" <= ch <= "๿"


def text_width(s: str, size: float, bold: bool = False) -> float:
    """Width in points, measuring Thai letters with the Thai font and the rest with the Latin one."""
    total, run, thai = 0.0, "", None
    for ch in s + "\0":
        t = _is_thai(ch)
        if ch == "\0" or (thai is not None and t != thai):
            f = _font(THAI if thai else LATIN, bold)
            total += (f.getlength(run) if f else len(run) * 550) * size / 1000
            run = ""
        run += ch
        thai = t
    return total


def _pieces(s: str) -> list[str]:
    """Pieces between places where a line may break (after spaces, between Thai words)."""
    if BreakIterator is None:
        out, cur = [], ""
        for ch in s:
            cur += ch
            if ch == " " or _is_thai(ch) and unicodedata.category(ch) == "Lo":
                out.append(cur)
                cur = ""
        return out + ([cur] if cur else [])
    bi = BreakIterator.createLineInstance(Locale("th_TH"))
    bi.setText(s)
    # ICU counts in UTF-16 units; map them back to Python string positions.
    to_py, u = {0: 0}, 0
    for i, ch in enumerate(s):
        u += 2 if ord(ch) > 0xFFFF else 1
        to_py[u] = i + 1
    out, start = [], 0
    for b in bi:
        end = to_py.get(b, len(s))
        if end > start:
            out.append(s[start:end])
            start = end
    return out


def count_lines(s: str, size: float, width: float, bold: bool = False) -> int:
    lines, used = 1, 0.0
    for piece in _pieces(s):
        w = text_width(piece.rstrip(" "), size, bold)
        if used and used + w > width:
            lines += 1
            used = 0.0
        while w > width:  # one word longer than the line
            lines += 1
            w -= width
        used += text_width(piece, size, bold)
    return lines


def line_height(size: float) -> float:
    # Noto Sans Thai is tall (marks above and below); PowerPoint and LibreOffice both use the font's own height.
    return size * 1.37 * LINE


def needed_height(paras: list[dict], width: float) -> float:
    h = 0.0
    for i, p in enumerate(paras):
        w = width - p.get("indent", 0)
        h += count_lines(p["text"], p["size"], w, p.get("bold", False)) * line_height(p["size"])
        if i < len(paras) - 1:
            h += p.get("after", 0)
    return h


# ---------------------------------------------------------------- the deck

class Deck:
    def __init__(self, accent: str = "1F5FBF", ink: str = "1D2433", muted: str = "5B6476", paper: str = "FFFFFF",
                 dark: str = "14213D", footer: str = "", lang: str = "th", min_size: float = 16, number_pages: bool = True):
        self.prs = Presentation()
        self.prs.slide_width, self.prs.slide_height = Inches(W), Inches(H)
        self.accent, self.ink, self.muted, self.paper, self.dark = accent, ink, muted, paper, dark
        self.soft = mix(accent, "FFFFFF", 0.9)
        self.line = mix(ink, "FFFFFF", 0.82)
        self.footer, self.lang, self.min_size, self.number_pages = footer, lang, min_size, number_pages
        self.L = LABELS.get(lang, LABELS["en"])
        self.problems: list[str] = []
        self.layouts: list[str] = []

    # ---------- low-level pieces

    def _slide(self, layout: str, background: str | None = None):
        s = self.prs.slides.add_slide(self.prs.slide_layouts[6])
        self.layouts.append(layout)
        if background:
            s.background.fill.solid()
            s.background.fill.fore_color.rgb = rgb(background)
        return s

    def _no(self) -> int:
        return len(self.prs.slides)

    def _problem(self, msg: str) -> None:
        self.problems.append(f"slide {self._no()} ({self.layouts[-1]}): {msg}")

    @staticmethod
    def _style_run(r, size, bold, color, italic=False):
        f = r.font
        f.size, f.bold, f.italic = Pt(size), bold, italic
        f.color.rgb = rgb(color)
        f.name = LATIN
        rpr = r._r.get_or_add_rPr()
        for tag, face in (("a:ea", LATIN), ("a:cs", THAI)):
            el = rpr.find(qn(tag))
            if el is None:
                el = rpr.makeelement(qn(tag), {})
                rpr.append(el)
            el.set("typeface", face)

    def text(self, slide, x, y, w, h, paras, *, size=20, min_size=None, color=None, bold=False, align="left",
             anchor="top", bullet=None, after=0.35, name="text"):
        """Place paragraphs in a box at the largest size (<= size) that fits; never below min_size.

        paras: a string, or a list of strings / dicts {text, size_ratio, bold, color}.
        """
        min_size = min(min_size or self.min_size, size)
        items = [paras] if isinstance(paras, str) else list(paras)
        items = [p if isinstance(p, dict) else {"text": str(p)} for p in items if p not in (None, "")]
        inset = 0.04
        width = (w - 2 * inset) * 72
        chosen = None
        s = float(size)
        while s >= min_size - 0.01:
            spec = [{"text": p["text"], "size": s * p.get("ratio", 1), "bold": p.get("bold", bold),
                     "indent": (s * 1.1 if bullet else 0), "after": s * after} for p in items]
            if needed_height(spec, width) <= (h - 2 * inset) * 72 + 0.5:
                chosen = s
                break
            s -= 1
        if chosen is None:
            chosen = min_size
            snippet = items[0]["text"][:40] if items else ""
            self._problem(f"text does not fit at {min_size:g} pt, shorten it: “{snippet}…”")
        box = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(w), Inches(h))
        box.name = name
        tf = box.text_frame
        tf.word_wrap = True
        tf.auto_size = MSO_AUTO_SIZE.NONE
        tf.margin_left = tf.margin_right = tf.margin_top = tf.margin_bottom = Inches(inset)
        tf.vertical_anchor = {"top": MSO_ANCHOR.TOP, "middle": MSO_ANCHOR.MIDDLE, "bottom": MSO_ANCHOR.BOTTOM}[anchor]
        for i, p in enumerate(items):
            para = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
            para.alignment = {"left": PP_ALIGN.LEFT, "center": PP_ALIGN.CENTER, "right": PP_ALIGN.RIGHT}[align]
            para.line_spacing = LINE
            psize = chosen * p.get("ratio", 1)
            para.space_after = Pt(psize * after) if i < len(items) - 1 else Pt(0)
            if bullet:
                ppr = para._p.get_or_add_pPr()
                ppr.set("marL", str(Emu(Pt(psize * 1.1))))
                ppr.set("indent", str(-Emu(Pt(psize * 1.1))))
                clr = ppr.makeelement(qn("a:buClr"), {})
                clr.append(clr.makeelement(qn("a:srgbClr"), {"val": self.accent}))
                ppr.append(clr)
                ppr.append(ppr.makeelement(qn("a:buFont"), {"typeface": "Arial"}))
                ppr.append(ppr.makeelement(qn("a:buChar"), {"char": bullet}))
            r = para.add_run()
            r.text = p["text"]
            self._style_run(r, psize, p.get("bold", bold), p.get("color", color or self.ink))
        return box

    def box(self, slide, x, y, w, h, fill, line=None, radius=0.06, shape=MSO_SHAPE.ROUNDED_RECTANGLE):
        sp = slide.shapes.add_shape(shape, Inches(x), Inches(y), Inches(w), Inches(h))
        if shape == MSO_SHAPE.ROUNDED_RECTANGLE:
            sp.adjustments[0] = radius
        style = sp._element.find(qn("p:style"))  # the default style adds a shadow and a theme outline
        if style is not None:
            sp._element.remove(style)
        if fill:
            sp.fill.solid()
            sp.fill.fore_color.rgb = rgb(fill)
        else:
            sp.fill.background()
        if line:
            sp.line.color.rgb = rgb(line)
            sp.line.width = Pt(1)
        else:
            sp.line.fill.background()
        sp.text_frame.text = ""
        return sp

    def badge(self, slide, x, y, d, label, fill=None, color="FFFFFF"):
        c = self.box(slide, x, y, d, d, fill or self.accent, shape=MSO_SHAPE.OVAL)
        self.text(slide, x, y, d, d, str(label), size=d * 30, min_size=8, color=color, bold=True, align="center", anchor="middle", name="badge")
        return c

    def _rule(self, slide, x1, y1, x2, y2, color, width=1.25):
        ln = slide.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, Inches(x1), Inches(y1), Inches(x2), Inches(y2))
        ln.line.color.rgb = rgb(color)
        ln.line.width = Pt(width)
        return ln

    def _chrome(self, slide, title, kicker=None, dark=False):
        """Kicker, headline and footer used by content slides. Returns the y where content starts."""
        ink = "FFFFFF" if dark else self.ink
        if kicker:
            self.text(slide, MARGIN, 0.38, W - 2 * MARGIN, 0.36, kicker, size=13, min_size=11, color=self.accent if not dark else mix(self.accent, "FFFFFF", 0.6), bold=True, name="kicker")
        self.text(slide, MARGIN, 0.72, W - 2 * MARGIN, 1.0, title, size=30, min_size=24, color=ink, bold=True, anchor="top", name="title")
        self._footer(slide, dark)
        return 1.95

    def _footer(self, slide, dark=False):
        col = mix(self.muted, "FFFFFF", 0.25) if not dark else mix(self.dark, "FFFFFF", 0.55)
        if self.footer:
            self.text(slide, MARGIN, H - 0.48, W - 2 * MARGIN - 1, 0.3, self.footer, size=10, min_size=9, color=col, name="footer")
        if self.number_pages:
            self.text(slide, W - MARGIN - 0.8, H - 0.48, 0.8, 0.3, str(self._no()), size=10, min_size=9, color=col, align="right", name="page")

    def notes(self, slide, text):
        if text:
            slide.notes_slide.notes_text_frame.text = text

    # ---------- layouts

    def title(self, title, subtitle="", kicker="", meta="", notes=""):
        """Cover: dark background, big title, one line of what and when."""
        s = self._slide("title", self.dark)
        self.box(s, 0, 0, 0.22, H, self.accent, shape=MSO_SHAPE.RECTANGLE)
        if kicker:
            self.text(s, 1.0, 1.35, 10.5, 0.45, kicker, size=16, min_size=12, color=mix(self.accent, "FFFFFF", 0.55), bold=True, name="kicker")
        self.text(s, 1.0, 1.9, 11.0, 2.6, title, size=54, min_size=36, color="FFFFFF", bold=True, anchor="bottom", name="title")
        if subtitle:
            self.text(s, 1.0, 4.7, 11.0, 1.0, subtitle, size=24, min_size=18, color=mix(self.dark, "FFFFFF", 0.8), name="subtitle")
        if meta:
            self.text(s, 1.0, 6.2, 11.0, 0.5, meta, size=14, min_size=11, color=mix(self.dark, "FFFFFF", 0.6), name="meta")
        self.notes(s, notes)
        return s

    def section(self, title, number="", lead="", notes=""):
        """Divider between parts: number, name of the part, one sentence of what it gives."""
        s = self._slide("section", self.accent)
        if number != "":
            self.text(s, 1.0, 1.4, 3.0, 1.6, str(number), size=96, min_size=60, color=mix(self.accent, "FFFFFF", 0.45), bold=True, name="number")
        self.text(s, 1.0, 3.05, 11.2, 1.7, title, size=44, min_size=30, color="FFFFFF", bold=True, anchor="top", name="title")
        if lead:
            self.text(s, 1.0, 4.95, 10.5, 1.2, lead, size=22, min_size=16, color=mix(self.accent, "FFFFFF", 0.85), name="lead")
        self.notes(s, notes)
        return s

    def statement(self, title="", kicker="", support="", notes="", text=""):
        """One big idea in one sentence (title). Use for the point people must remember."""
        text = title or text
        s = self._slide("statement")
        self.box(s, MARGIN, 2.0, 0.12, 2.6, self.accent, shape=MSO_SHAPE.RECTANGLE)
        if kicker:
            self.text(s, 1.1, 1.45, 11, 0.4, kicker, size=14, min_size=12, color=self.accent, bold=True, name="kicker")
        self.text(s, 1.1, 1.95, 11.2, 2.8, text, size=40, min_size=28, color=self.ink, bold=True, anchor="middle", name="title")
        if support:
            self.text(s, 1.1, 5.0, 11.2, 1.2, support, size=20, min_size=16, color=self.muted, name="support")
        self._footer(s)
        self.notes(s, notes)
        return s

    def bullets(self, title, items, kicker="", takeaway="", notes=""):
        """Up to 5 short points. Write each as a finding, not a topic. Items may be "text" or ("head", "detail")."""
        s = self._slide("bullets")
        y = self._chrome(s, title, kicker)
        if len(items) > 5:
            self._problem(f"{len(items)} points; keep 5 or fewer, or split the slide")
        bottom = H - 0.75 - (1.0 if takeaway else 0)
        paras = []
        for it in items:
            if isinstance(it, (list, tuple)):
                paras.append({"text": f"{it[0]}: {it[1]}" if it[1] else it[0]})
            else:
                paras.append({"text": it})
        self.text(s, MARGIN, y, W - 2 * MARGIN - 0.6, bottom - y, paras, size=24, bullet="•", after=0.55, name="body")
        if takeaway:
            self._takeaway(s, takeaway)
        self.notes(s, notes)
        return s

    def _takeaway(self, s, text):
        self.box(s, MARGIN, H - 1.55, W - 2 * MARGIN, 0.85, self.soft)
        self.box(s, MARGIN, H - 1.55, 0.09, 0.85, self.accent, shape=MSO_SHAPE.RECTANGLE)
        self.text(s, MARGIN + 0.3, H - 1.5, W - 2 * MARGIN - 0.5, 0.75, text, size=18, min_size=14, color=self.ink, bold=True, anchor="middle", name="takeaway")

    def cards(self, title, cards, kicker="", notes="", numbered=False):
        """2–4 side-by-side ideas of equal weight. cards: [("head", "body"), ...]."""
        s = self._slide("cards")
        y = self._chrome(s, title, kicker)
        n = len(cards)
        if not 2 <= n <= 4:
            self._problem(f"{n} cards; use 2 to 4")
        gap = 0.3
        cw = (W - 2 * MARGIN - gap * (n - 1)) / max(n, 1)
        ch = H - 0.8 - y
        for i, c in enumerate(cards):
            head, body = (c[0], c[1]) if isinstance(c, (list, tuple)) else (c, "")
            x = MARGIN + i * (cw + gap)
            self.box(s, x, y, cw, ch, self.soft)
            top = y + 0.35
            if numbered:
                self.badge(s, x + 0.35, top, 0.55, i + 1)
                top += 0.8
            else:
                self.box(s, x + 0.35, top, 0.7, 0.08, self.accent, shape=MSO_SHAPE.RECTANGLE)
                top += 0.3
            self.text(s, x + 0.35, top, cw - 0.7, 1.15, head, size=22, min_size=17, bold=True, name="card-head")
            if body:
                self.text(s, x + 0.35, top + 1.2, cw - 0.7, y + ch - top - 1.45, body, size=18, min_size=14, color=self.muted, name="card-body")
        self.notes(s, notes)
        return s

    def compare(self, title, left, right, kicker="", verdict="", notes=""):
        """Two options side by side. left/right: ("heading", ["point", ...])."""
        s = self._slide("compare")
        y = self._chrome(s, title, kicker)
        bottom = H - 0.8 - (1.0 if verdict else 0)
        cw = (W - 2 * MARGIN - 0.4) / 2
        for i, (head, pts) in enumerate((left, right)):
            x = MARGIN + i * (cw + 0.4)
            fill = self.soft if i else mix(self.ink, "FFFFFF", 0.94)
            self.box(s, x, y, cw, bottom - y, fill)
            self.text(s, x + 0.35, y + 0.3, cw - 0.7, 0.7, head, size=22, min_size=17, bold=True, color=self.accent if i else self.ink, name="col-head")
            self.text(s, x + 0.35, y + 1.05, cw - 0.7, bottom - y - 1.3, pts, size=19, min_size=14, bullet="•", after=0.5, name="col-body")
        if verdict:
            self._takeaway(s, verdict)
        self.notes(s, notes)
        return s

    def process(self, title, steps, kicker="", notes=""):
        """3–6 steps in order. steps: [("head", "short detail"), ...]."""
        s = self._slide("process")
        y = self._chrome(s, title, kicker)
        y += max(0.35, (H - 0.8 - y - 3.6) / 2)  # centre the row in the space below the headline
        n = len(steps)
        if not 3 <= n <= 6:
            self._problem(f"{n} steps; use 3 to 6, or split")
        gap = 0.25
        cw = (W - 2 * MARGIN - gap * (n - 1)) / max(n, 1)
        self._rule(s, MARGIN + cw / 2, y + 0.35, W - MARGIN - cw / 2, y + 0.35, self.line, 2)
        for i, st in enumerate(steps):
            head, body = (st[0], st[1]) if isinstance(st, (list, tuple)) else (st, "")
            x = MARGIN + i * (cw + gap)
            self.badge(s, x + cw / 2 - 0.35, y, 0.7, i + 1)
            self.text(s, x, y + 0.95, cw, 1.1, head, size=21, min_size=15, bold=True, align="center", name="step-head")
            if body:
                self.text(s, x + 0.05, y + 2.1, cw - 0.1, H - 0.85 - (y + 2.1), body, size=17, min_size=13, color=self.muted, align="center", name="step-body")
        self.notes(s, notes)
        return s

    def agenda(self, title, rows, kicker="", notes=""):
        """Timetable. rows: [("08:30–09:00", "What", "detail"), ...]; up to 8 rows."""
        s = self._slide("agenda")
        y = self._chrome(s, title, kicker)
        n = len(rows)
        if n > 8:
            self._problem(f"{n} rows; keep 8 or fewer per slide")
        rh = min(0.62, (H - 0.8 - y) / max(n, 1))
        for i, r in enumerate(rows):
            t, what, detail = (list(r) + ["", ""])[:3]
            yy = y + i * rh
            if r and str(what).strip().lower() in ("break", "พัก", "พักกลางวัน", "พักเบรก", "lunch"):
                self.box(s, MARGIN, yy + 0.04, W - 2 * MARGIN, rh - 0.08, mix(self.ink, "FFFFFF", 0.95))
            self.text(s, MARGIN + 0.1, yy, 2.3, rh, t, size=17, min_size=12, color=self.accent, bold=True, anchor="middle", name="time")
            self.text(s, MARGIN + 2.5, yy, 4.6, rh, what, size=18, min_size=12, bold=True, anchor="middle", name="what")
            self.text(s, MARGIN + 7.2, yy, W - 2 * MARGIN - 7.2, rh, detail, size=15, min_size=11, color=self.muted, anchor="middle", name="detail")
            if i < n - 1:
                self._rule(s, MARGIN, yy + rh, W - MARGIN, yy + rh, self.line, 0.75)
        self.notes(s, notes)
        return s

    def table(self, title, header, rows, kicker="", note="", notes=""):
        """A real table for facts people compare across rows. Up to 7 rows, 5 columns."""
        s = self._slide("table")
        y = self._chrome(s, title, kicker)
        if len(rows) > 7 or len(header) > 5:
            self._problem(f"table {len(rows)}x{len(header)}; keep 7 rows and 5 columns or split")
        bottom = H - 0.8 - (0.5 if note else 0)
        cols = len(header)
        widths = [max(len(str(r[c])) if c < len(r) else 0 for r in [header, *rows]) + 6 for c in range(cols)]
        tw = W - 2 * MARGIN
        widths = [tw * w / sum(widths) for w in widths]
        rh = min(0.75, (bottom - y) / (len(rows) + 1))
        xs = [MARGIN + sum(widths[:c]) for c in range(cols)]
        self.box(s, MARGIN, y, tw, rh, self.accent, radius=0.15)
        for c, hd in enumerate(header):
            self.text(s, xs[c] + 0.12, y, widths[c] - 0.24, rh, hd, size=16, min_size=11, color="FFFFFF", bold=True, anchor="middle", name="th")
        for i, r in enumerate(rows):
            yy = y + (i + 1) * rh
            if i % 2:
                self.box(s, MARGIN, yy, tw, rh, mix(self.ink, "FFFFFF", 0.95), radius=0.1)
            for c in range(cols):
                self.text(s, xs[c] + 0.12, yy, widths[c] - 0.24, rh, str(r[c]) if c < len(r) else "", size=15, min_size=11,
                          bold=(c == 0), anchor="middle", name="td")
        if note:
            self.text(s, MARGIN, bottom + 0.05, tw, 0.4, note, size=12, min_size=10, color=self.muted, name="note")
        self.notes(s, notes)
        return s

    def numbers(self, title, stats, kicker="", notes=""):
        """2–4 figures that matter. stats: [("38%", "what it measures", "source or 'example'"), ...]."""
        s = self._slide("numbers")
        y = self._chrome(s, title, kicker) + 0.3
        n = len(stats)
        cw = (W - 2 * MARGIN) / max(n, 1)
        for i, st in enumerate(stats):
            value, label, src = (list(st) + ["", ""])[:3]
            x = MARGIN + i * cw
            if i:
                self._rule(s, x, y + 0.2, x, y + 3.6, self.line)
            self.text(s, x + 0.3, y, cw - 0.6, 1.6, value, size=66, min_size=36, color=self.accent, bold=True, anchor="bottom", name="value")
            self.text(s, x + 0.3, y + 1.75, cw - 0.6, 1.3, label, size=19, min_size=14, name="label")
            if src:
                self.text(s, x + 0.3, y + 3.15, cw - 0.6, 0.6, f"{self.L['source']}: {src}", size=11, min_size=9, color=self.muted, name="source")
            else:
                self._problem(f"figure “{value}” has no source; give one or mark it as an example")
        self.notes(s, notes)
        return s

    def chart(self, title, categories, series, kind="column", kicker="", source="", takeaway="", notes=""):
        """Native, editable chart. series: {"name": [values...]}; kind: column, bar, line, pie, stacked."""
        s = self._slide("chart")
        y = self._chrome(s, title, kicker)
        bottom = H - 0.8 - (1.0 if takeaway else 0) - (0.4 if source else 0)
        data = CategoryChartData()
        data.categories = list(categories)
        for name, vals in series.items():
            data.add_series(name, list(vals))
        kinds = {"column": XL_CHART_TYPE.COLUMN_CLUSTERED, "bar": XL_CHART_TYPE.BAR_CLUSTERED, "line": XL_CHART_TYPE.LINE_MARKERS,
                 "pie": XL_CHART_TYPE.PIE, "stacked": XL_CHART_TYPE.COLUMN_STACKED}
        gf = s.shapes.add_chart(kinds[kind], Inches(MARGIN), Inches(y), Inches(W - 2 * MARGIN), Inches(bottom - y), data)
        ch = gf.chart
        ch.font.size, ch.font.name = Pt(14), LATIN
        ch.has_legend = len(series) > 1 or kind == "pie"
        if ch.has_legend:
            ch.legend.position, ch.legend.include_in_layout = XL_LEGEND_POSITION.BOTTOM, False
        palette = [self.accent, mix(self.accent, "FFFFFF", 0.5), self.muted, mix(self.ink, "FFFFFF", 0.7)]
        if kind == "pie":
            for i, pt in enumerate(ch.plots[0].series[0].points):
                pt.format.fill.solid()
                pt.format.fill.fore_color.rgb = rgb(palette[i % len(palette)])
        else:
            for i, ser in enumerate(ch.plots[0].series):
                fmt = ser.format
                if kind == "line":
                    fmt.line.color.rgb = rgb(palette[i % len(palette)])
                    fmt.line.width = Pt(3)
                else:
                    fmt.fill.solid()
                    fmt.fill.fore_color.rgb = rgb(palette[i % len(palette)])
            ch.value_axis.has_major_gridlines = True
            ch.value_axis.major_gridlines.format.line.color.rgb = rgb(self.line)
            ch.value_axis.format.line.fill.background()
        if source:
            self.text(s, MARGIN, bottom + 0.02, W - 2 * MARGIN, 0.38, f"{self.L['source']}: {source}", size=12, min_size=10, color=self.muted, name="source")
        else:
            self._problem("chart has no source; give one or mark the data as an example")
        if takeaway:
            self._takeaway(s, takeaway)
        self.notes(s, notes)
        return s

    def case(self, title, situation, action, result, kicker="", source="", notes=""):
        """A short story: situation -> what was done -> result. Mark made-up cases with source="example"."""
        s = self._slide("case")
        y = self._chrome(s, title, kicker)
        parts = [(self.L["situation"], situation), (self.L["action"], action), (self.L["result"], result)]
        cw = (W - 2 * MARGIN - 0.5) / 3
        bottom = H - 0.8 - (0.45 if source else 0)
        for i, (lab, body) in enumerate(parts):
            x = MARGIN + i * (cw + 0.25)
            fill = self.accent if i == 2 else self.soft
            ink = "FFFFFF" if i == 2 else self.ink
            self.box(s, x, y, cw, bottom - y, fill)
            self.text(s, x + 0.35, y + 0.3, cw - 0.7, 0.5, lab, size=16, min_size=13, bold=True, color=mix(self.accent, "FFFFFF", 0.7) if i == 2 else self.accent, name="case-label")
            self.text(s, x + 0.35, y + 0.9, cw - 0.7, bottom - y - 1.2, body, size=20, min_size=14, color=ink, name="case-body")
        if source:
            label = self.L["example"] if source.strip().lower() in ("example", "ตัวอย่าง", "ตัวอย่างสมมติ") else f"{self.L['source']}: {source}"
            self.text(s, MARGIN, bottom + 0.05, W - 2 * MARGIN, 0.38, label, size=12, min_size=10, color=self.muted, name="source")
        else:
            self._problem("case has no source; give one, or source=\"example\" if it is illustrative")
        self.notes(s, notes)
        return s

    def activity(self, title, minutes, goal, steps, output, materials="", kicker="", notes=""):
        """Hands-on exercise: what to do, how long, what people hand in."""
        s = self._slide("activity")
        y = self._chrome(s, title, kicker or self.L["activity"])
        lw = 3.6
        self.box(s, MARGIN, y, lw, H - 0.8 - y, self.accent)
        self.text(s, MARGIN + 0.35, y + 0.3, lw - 0.7, 1.3, str(minutes), size=72, min_size=40, color="FFFFFF", bold=True, name="minutes")
        self.text(s, MARGIN + 0.35, y + 1.6, lw - 0.7, 0.5, self.L["minutes"], size=18, min_size=14, color=mix(self.accent, "FFFFFF", 0.75), bold=True, name="minutes-label")
        self.text(s, MARGIN + 0.35, y + 2.3, lw - 0.7, H - 0.8 - y - 2.6, [{"text": self.L["goal"], "bold": True, "color": mix(self.accent, "FFFFFF", 0.75), "ratio": 0.85}, goal],
                  size=18, min_size=13, color="FFFFFF", after=0.3, name="goal")
        x = MARGIN + lw + 0.45
        rw = W - MARGIN - x
        out_h = 1.05
        if len(steps) > 6:
            self._problem(f"{len(steps)} steps; keep 6 or fewer")
        step_h = (H - 0.8 - y - out_h - 0.3 - (0.45 if materials else 0)) / max(len(steps[:6]), 1)
        for i, st in enumerate(steps[:6]):
            yy = y + i * step_h
            self.badge(s, x, yy + 0.05, 0.45, i + 1)
            self.text(s, x + 0.65, yy, rw - 0.65, step_h, st, size=19, min_size=13, name="step")
        yy = y + len(steps[:6]) * step_h + 0.1
        if materials:
            self.text(s, x, yy, rw, 0.42, f"{self.L['materials']}: {materials}", size=14, min_size=11, color=self.muted, name="materials")
            yy += 0.45
        self.box(s, x, H - 0.8 - out_h, rw, out_h, self.soft)
        self.text(s, x + 0.3, H - 0.8 - out_h + 0.08, rw - 0.6, out_h - 0.16, [{"text": self.L["output"], "bold": True, "color": self.accent, "ratio": 0.8}, output],
                  size=18, min_size=13, after=0.15, name="output")
        self.notes(s, notes)
        return s

    def quiz(self, title="", choices=(), kicker="", answer=None, notes="", question=""):
        """One question (title) with 2–4 choices. answer: index of the right choice; it goes to the notes, not on the slide."""
        question = title or question
        s = self._slide("quiz")
        y = self._chrome(s, question, kicker or self.L["question"])
        n = len(choices)
        cols = 2 if n > 2 else n
        rows_ = (n + cols - 1) // cols
        gap = 0.3
        cw = (W - 2 * MARGIN - gap * (cols - 1)) / cols
        ch = min(1.7, (H - 0.8 - y - gap * (rows_ - 1)) / rows_)
        for i, c in enumerate(choices):
            x = MARGIN + (i % cols) * (cw + gap)
            yy = y + (i // cols) * (ch + gap)
            self.box(s, x, yy, cw, ch, self.soft)
            self.badge(s, x + 0.3, yy + ch / 2 - 0.3, 0.6, self.L["choices"][i])
            self.text(s, x + 1.15, yy + 0.1, cw - 1.4, ch - 0.2, c, size=20, min_size=14, anchor="middle", name="choice")
        if answer is not None:
            notes = (f"{self.L['question']} — {self.L['choices'][answer] if isinstance(answer, int) else answer}\n" + (notes or "")).strip()
        self.notes(s, notes)
        return s

    def image(self, title, path, points=(), caption="", kicker="", side="right", notes=""):
        """A real picture (photo, screenshot, diagram file) with up to 4 short points beside it."""
        s = self._slide("image")
        y = self._chrome(s, title, kicker)
        from PIL import Image as _I
        iw, ih = _I.open(path).size
        bw, bh = (W - 2 * MARGIN) * (0.58 if points else 1), H - 0.85 - y - (0.4 if caption else 0)
        scale = min(bw / iw, bh / ih)
        pw, ph = iw * scale, ih * scale
        px = (W - MARGIN - pw) if (side == "right" and points) else MARGIN
        s.shapes.add_picture(path, Inches(px), Inches(y), Inches(pw), Inches(ph))
        if caption:
            self.text(s, px, y + ph + 0.05, pw, 0.38, caption, size=12, min_size=10, color=self.muted, name="caption")
        if points:
            tx = MARGIN if side == "right" else MARGIN + pw + 0.4
            self.text(s, tx, y, W - 2 * MARGIN - pw - 0.4, bh, list(points), size=20, min_size=14, bullet="•", after=0.6, name="body")
        self.notes(s, notes)
        return s

    def closing(self, title, items=(), kicker="", notes=""):
        """Summary or next steps on a dark slide."""
        s = self._slide("closing", self.dark)
        y = self._chrome(s, title, kicker, dark=True)
        if items:
            self.text(s, MARGIN, y + 0.1, W - 2 * MARGIN - 1, H - 1.0 - y, [{"text": f"✓  {t}"} for t in items], size=24, min_size=16, color="FFFFFF", after=0.6, name="body")
        self.notes(s, notes)
        return s

    # ---------- finishing

    def save(self, path, quiet=False):
        for i, slide in enumerate(self.prs.slides, 1):
            if not slide.has_notes_slide or not slide.notes_slide.notes_text_frame.text.strip():
                if self.layouts[i - 1] not in ("title", "section"):
                    self.problems.append(f"slide {i} ({self.layouts[i - 1]}): no speaker notes")
        run = 1
        for i in range(1, len(self.layouts)):
            run = run + 1 if self.layouts[i] == self.layouts[i - 1] else 1
            if run == 4:
                self.problems.append(f"slides {i - 2}-{i + 1}: four '{self.layouts[i]}' slides in a row; vary the layout to fit the content")
        self.prs.save(path)
        if not quiet:
            print(f"saved {path}: {len(self.prs.slides)} slides")
            for p in self.problems:
                print("PROBLEM", p)
        return self.problems


def build(outline: dict, out: str) -> list[str]:
    """Outline file: {"deck": {accent, footer, lang, ...}, "slides": [{"layout": "bullets", "title": ..., ...}, ...]}"""
    d = Deck(**outline.get("deck", {}))
    for i, sl in enumerate(outline["slides"], 1):
        sl = dict(sl)
        layout = sl.pop("layout")
        fn = getattr(d, layout, None)
        if fn is None or layout.startswith("_") or layout in ("save", "text", "box", "badge", "notes"):
            raise SystemExit(f"slide {i}: unknown layout {layout!r}")
        try:
            fn(**sl)
        except TypeError as e:
            raise SystemExit(f"slide {i} ({layout}): {e}")
    return d.save(out)


if __name__ == "__main__":
    if len(sys.argv) < 3 or not sys.argv[-1].endswith(".pptx"):
        raise SystemExit("usage: python3 deck.py outline.json [more-outline.json ...] deck.pptx")
    outline = {"deck": {}, "slides": []}
    for name in sys.argv[1:-1]:  # several files are joined in the order given
        with open(name, encoding="utf-8") as f:
            part = json.load(f)
        outline["deck"].update(part.get("deck", {}))
        outline["slides"] += part.get("slides", [])
    problems = build(outline, sys.argv[-1])
    sys.exit(1 if problems else 0)

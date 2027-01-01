---
name: presentations
description: >-
  Make slide decks (PowerPoint .pptx) that look professional and say something: training courses, workshops, proposals, reports, pitches. Use whenever you are asked for slides, a deck, a presentation or course material, and when you improve a deck someone else made.
metadata:
  category: Foundations
  foundation: true
  since: 4
---

# Presentations

A good deck is a story the audience can follow and act on, with one idea per slide, made in the order: content, outline, build, look, fix. Never skip "look". You will make mistakes you can only see in the picture.

## 1. Understand the audience before writing a slide

Write down in a few lines: who will sit in the room (their job, what they already know), what they should be able to do afterwards, how long the session is, who presents it, and what material you were given. Read every file and picture you were given. When something important is missing, ask once; otherwise state the assumption in your reply.

For training courses and workshops, also read `references/training-courses.md` in this skill's base directory.

## 2. Write the outline first, as data

Make `outline.json` (format: `references/example-outline.json`). For each slide give:
- **title**: the headline. A full statement of the point, e.g. "A PLC lets you change the process without rewiring", not a topic like "PLC benefits". About 6–12 words.
- **layout**: the one that fits the content (table below), not decoration.
- **content**: short. Slides carry keywords and numbers; sentences go into the notes.
- **notes**: what the presenter says, 3–6 sentences: the explanation, the example, the question to ask the room, the timing.

Read only the titles from top to bottom. They should tell the whole story without the slides. If they do not, fix the outline before you build anything. Cut slides that repeat.

**Write long decks in parts.** One file write or command must stay short: at most about 150 lines. A very long tool call can come out broken and your turn then ends without anything saved. For a long deck write one outline file per part (`outline-01-intro.json`, `outline-02-lesson1.json`, ...), each with only `slides`, and join them when you build: `python3 <base directory>/scripts/deck.py deck.json outline-*.json deck.pptx`, where `deck.json` holds only `{"deck": {...}}`. Build and check each part as soon as it is written.

When asked for a number of slides (for example "at least 100"), reach it with useful slides: examples, exercises, checks, recaps. Never pad with repeated or empty slides.

## 3. Build with the kit

The kit in `scripts/deck.py` measures Thai and English text and chooses a size that fits. It reports what does not fit instead of hiding it:

```
python3 <base directory>/scripts/deck.py outline.json deck.pptx
```

or in Python: `sys.path.insert(0, "<base directory>/scripts"); from deck import Deck`. Every layout has a docstring; read them before you start (`python3 -c "import sys; sys.path.insert(0,'<base directory>/scripts'); import deck; help(deck.Deck)"`).

| Content | Layout |
|---|---|
| cover / part divider | `title`, `section` |
| the one sentence to remember | `statement` |
| up to 5 findings | `bullets` (with an optional `takeaway`) |
| 2–4 ideas of equal weight | `cards` |
| A versus B | `compare` |
| steps in order | `process` |
| timetable | `agenda` |
| facts compared across rows | `table` |
| 2–4 key figures | `numbers` |
| data over time or by group | `chart` (native, editable) |
| a story with a result | `case` |
| hands-on exercise | `activity` |
| check understanding | `quiz` (answer goes to the notes) |
| a real photo, screenshot or diagram file | `image` |
| summary, next steps | `closing` |

Do not use the same layout more than three times in a row. If a slide needs something the kit lacks, add it with python-pptx in the same style: same margins (0.6 in), fonts, colours and footer.

Design rules the kit already follows, and you must keep when you add something: one accent colour plus dark ink and grey; plenty of empty space; left-aligned text; body text 16 pt or larger, headlines 28–32 pt; the same position for the headline on every slide; no shadows, no clip art, no WordArt; text never touches or leaves its box.

Pictures: use the person's own photos, screenshots you take yourself, or charts and diagrams you draw from real data. Do not invent pictures of real products, people or places, and do not take pictures from the web unless their licence allows it; say where each one came from.

## 4. Look at every slide

```
python3 <base directory>/scripts/check.py deck.pptx
```

It measures every text box and renders the deck to a PDF and contact sheets (`deck-check/sheet-*.png`, 12 slides each). Fix every PROBLEM line. Then open **every** sheet image and look at it as the audience will. Ask of each slide:
- Can I get the point in five seconds? Is the headline the point?
- Is anything cut off, overlapping, crowded, too empty, or off-centre?
- Is the language correct and natural (spelling, spacing, consistent terms, no mixed-up languages)?
- Is it the same as the slide before?

To look closer at some slides: `check.py deck.pptx --pages 4,17`. Fix, build again, check again, until there are no problems and nothing you would be embarrassed to present. When you change a deck someone gave you, check it before you start too, so you know what was wrong.

## 5. Words on slides

- Write in the audience's language. Thai: correct spelling, no space before particles, Thai numerals or Arabic numerals consistently (Arabic is the default), one form of each date (e.g. 8–9 ม.ค. 2570). Keep established English technical terms (PLC, HMI, OEE) as they are; do not translate them word by word, and do not write half-Thai half-English sentences.
- One idea per slide. At most 5 bullets of one line each, and at most about 40 words on a slide; the rest goes into the notes.
- Every number has a source on the slide (`source=`), or is clearly marked as an example. Never present a made-up figure, case or quote as real. Never invent statistics to make a slide look convincing.
- Same term for the same thing everywhere. Check names, dates, prices and places against what you were given.

## 6. Deliver

Give the `.pptx` and the PDF from `deck-check/` (the PDF looks the same on every computer). In your reply say in a few lines: what the deck covers, how many slides, which parts are examples or need the presenter's own material, and anything you were not sure of. Do not list every slide.

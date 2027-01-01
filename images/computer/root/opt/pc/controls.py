#!/usr/bin/env python3
"""The controls of the window in front, read from the accessibility bus: name, kind and where its middle is on the
screen. Prints JSON: {"window": title, "app": name, "controls": [[kind, name, x, y], ...]}."""
import json, signal, sys
signal.alarm(4)  # never hold up an action for long
import gi
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi

WANT = {'push button', 'toggle button', 'check box', 'radio button', 'menu item', 'menu', 'check menu item', 'radio menu item',
        'combo box', 'text', 'entry', 'password text', 'spin button', 'slider', 'link', 'page tab', 'list item', 'tree item',
        'table cell', 'icon', 'tool bar', 'split button', 'toggle', 'button', 'tab', 'document text', 'paragraph', 'heading'}
SKIP_NAMELESS = {'tool bar', 'paragraph', 'table cell', 'list item', 'tree item', 'heading'}
S = Atspi.StateType

def states(o):
    try: return o.get_state_set()
    except Exception: return None

def front():
    d = Atspi.get_desktop(0)
    for i in range(d.get_child_count()):
        app = d.get_child_at_index(i)
        if not app: continue
        for j in range(app.get_child_count()):
            w = app.get_child_at_index(j)
            st = w and states(w)
            if st and st.contains(S.ACTIVE): return app, w
    return None, None

def walk(o, out, seen, depth=0):
    if len(out) >= 300 or seen[0] > 4000 or depth > 40: return
    seen[0] += 1
    st = states(o)
    if not st or not st.contains(S.SHOWING): return
    try: role = o.get_role_name()
    except Exception: role = ''
    name = (o.get_name() or '').replace('\n', ' ').strip()[:60]
    if role in WANT and (name or role not in SKIP_NAMELESS):
        try:
            e = o.get_extents(Atspi.CoordType.SCREEN)
            if e.width > 2 and e.height > 2 and e.x + e.width > 0 and e.y + e.height > 0 and e.x < 1280 and e.y < 800:
                out.append([role, name, int(e.x + e.width / 2), int(e.y + e.height / 2)])
        except Exception: pass
    try: n = o.get_child_count()
    except Exception: n = 0
    for i in range(min(n, 400)):
        try: c = o.get_child_at_index(i)
        except Exception: c = None
        if c: walk(c, out, seen, depth + 1)

try:
    app, win = front()
    out = []
    if win: walk(win, out, [0])
    # Buttons, menus and tabs first; cells and list rows after them, a few only. Twins at the same place once.
    rank = lambda c: 2 if c[0] in ('table cell', 'list item', 'tree item', 'paragraph', 'heading') else 1 if c[0] in ('text', 'entry', 'document text', 'combo box', 'spin button') else 0
    kept, cells = [], 0
    for c in sorted(out, key=rank):
        if any(k[1] == c[1] and k[0] == c[0] and abs(k[2] - c[2]) < 8 and abs(k[3] - c[3]) < 8 for k in kept): continue
        if rank(c) == 2:
            cells += 1
            if cells > 15: continue
        kept.append(c)
    print(json.dumps({'window': (win.get_name() if win else '') or '', 'app': (app.get_name() if app else '') or '', 'controls': kept[:70]}, ensure_ascii=False))
except Exception as e:
    print(json.dumps({'error': str(e)[:200], 'controls': []}))

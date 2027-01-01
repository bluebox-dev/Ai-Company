#!/usr/bin/env python3
"""Watch parts of the screen many times a second and press keys the moment a rule comes true: the fast reactions
that a teammate, who sees a picture every few seconds, cannot have. The teammate decides the rules; this only
carries them out. Reads one JSON object from stdin:
  {"seconds": 10, "rules": [{"x","y","w","h", "when": "colour"|"changes", "colour": [r,g,b], "amount": 0.1,
                             "again": 1.0, "steps": [["key","Left"],["wait",0.3],["hold","x",0.5]]}]}
Prints one JSON object when it ends, also when it is told to stop (SIGTERM)."""
import json, signal, subprocess, sys, time

import numpy as np
from PIL import ImageGrab

NEAR = 48      # how far a pixel may be from the colour, per channel, and still count
MOVED = 40     # how much brighter or darker a pixel must be to count as changed

spec = json.load(sys.stdin)
rules = spec.get('rules', [])
seconds = float(spec.get('seconds', 0))
stop = {'why': ''}
signal.signal(signal.SIGTERM, lambda *_: stop.__setitem__('why', 'stopped'))


def grab():
    return np.asarray(ImageGrab.grab().convert('RGB'), dtype=np.int16)


def part(img, r):
    return img[r['y']:r['y'] + r['h'], r['x']:r['x'] + r['w']]


def colours(px):
    """The three most common colours of a region, as [hex, share]."""
    q = (px // 32).reshape(-1, 3)
    keys, counts = np.unique(q[:, 0] * 64 + q[:, 1] * 8 + q[:, 2], return_counts=True)
    out = []
    for i in np.argsort(-counts)[:3]:
        k = int(keys[i]); r, g, b = (k // 64) * 32 + 16, ((k // 8) % 8) * 32 + 16, (k % 8) * 32 + 16
        out.append(['#%02x%02x%02x' % (r, g, b), round(float(counts[i]) / len(q), 2)])
    return out


def measure(r, px, first):
    if r['when'] == 'colour':
        return float((np.abs(px - np.array(r['colour'], dtype=np.int16)).max(axis=2) <= NEAR).mean())
    return float((np.abs(px.sum(axis=2) - first.sum(axis=2)) > MOVED * 3).mean())


def press(steps):
    for s in steps:
        if s[0] == 'wait': time.sleep(s[1])
        elif s[0] == 'hold':
            subprocess.run(['xdotool', 'keydown', '--clearmodifiers', s[1]]); time.sleep(s[2]); subprocess.run(['xdotool', 'keyup', s[1]])
        else: subprocess.run(['xdotool', 'key', '--clearmodifiers', s[1]])


start = grab()
firsts = [part(start, r).copy() for r in rules]
state = [{'fired': [], 'low': 1.0, 'high': 0.0, 'was': False, 'last': -1e9, 'start': colours(f)} for f in firsts]
t0 = time.monotonic(); pictures = 0
img = start
while seconds > 0 and not stop['why']:
    now = time.monotonic() - t0
    if now >= seconds: break
    img = grab(); pictures += 1; now = time.monotonic() - t0
    done = False
    for r, s, f in zip(rules, state, firsts):
        m = measure(r, part(img, r), f)
        s['low'] = min(s['low'], m); s['high'] = max(s['high'], m)
        is_on = m >= r['amount']
        # Fires when it becomes true, and again only after `again` seconds while it stays true. One rule a picture.
        if is_on and not done and (not s['was'] or now - s['last'] >= r['again']) and now - s['last'] >= 0.15:
            press(r['steps']); s['last'] = time.monotonic() - t0; s['fired'].append(round(now, 2)); done = True
        s['was'] = is_on
    time.sleep(0.005)

took = time.monotonic() - t0
print(json.dumps({
    'seconds': round(took, 1), 'rate': round(pictures / took, 1) if took > 0.2 else 0, 'stopped': stop['why'],
    'rules': [{'fired': s['fired'], 'low': round(s['low'], 2) if pictures else None, 'high': round(s['high'], 2) if pictures else None,
               'start': s['start'], 'end': colours(part(img, r))} for r, s in zip(rules, state)],
}))

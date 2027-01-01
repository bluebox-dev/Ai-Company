// Turns the organisation's own character sheet (sheet.jpeg) into one vector file per character, in layers whose
// colours can be changed: background (left open), clothes, hair, skin, details, ink.
//   npm i --no-save sharp @neplex/vectorizer   (in this folder)
//   node trace.mjs [--debug]                   writes ../../web/public/characters/*.svg and preview files
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
const require = createRequire(process.env.TOOLS ? `${process.env.TOOLS}/` : import.meta.url)
const sharp = require('sharp'), { vectorizeSync, ColorMode, Hierarchical, PathSimplifyMode } = require('@neplex/vectorizer')

const HERE = new URL('.', import.meta.url).pathname, OUT = `${HERE}../../web/public/characters`, K = 6, DEBUG = process.argv.includes('--debug')
const A = [343, 503], B = [604, 767]
const SHEET = {
  ceo: [924, 25, 1078, 178], representative: [1161, 25, 1315, 178], chief: [924, 190, 1078, 329],
  researcher: [37, A[0], 199, A[1]], designer: [223, A[0], 385, A[1]], architect: [449, A[0], 611, A[1]], backend: [631, A[0], 793, A[1]], frontend: [813, A[0], 975, A[1]],
  content: [1049, A[0], 1210, A[1]], writer: [1230, A[0], 1391, A[1]], advocate: [1411, A[0], 1572, A[1]], agile: [1618, A[0], 1779, A[1]], people: [1801, A[0], 1962, A[1]],
  analyst: [37, B[0], 199, B[1]], ai: [449, B[0], 615, B[1]], qa: [638, B[0], 804, B[1]], devops: [826, B[0], 992, B[1]], security: [1013, B[0], 1179, B[1]],
  growth: [1198, B[0], 1363, B[1]], success: [1384, B[0], 1551, B[1]], workplace: [1618, B[0], 1779, B[1]], automation: [1801, B[0], 1962, B[1]],
}
// What the program cannot know: the part a region belongs to, by its number on the debug picture.
const FIX = JSON.parse(await import('node:fs').then((f) => (f.existsSync(`${HERE}parts.json`) ? f.readFileSync(`${HERE}parts.json`, 'utf8') : '{}')))

const lab = (r, g, b) => {
  const f = (v) => { v /= 255; return v > 0.04045 ? ((v + 0.055) / 1.055) ** 2.4 : v / 12.92 }, [R, G, B2] = [f(r), f(g), f(b)]
  const h = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)
  const x = h((0.4124 * R + 0.3576 * G + 0.1805 * B2) / 0.95047), y = h(0.2126 * R + 0.7152 * G + 0.0722 * B2), z = h((0.0193 * R + 0.1192 * G + 0.9505 * B2) / 1.08883)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}
const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const hex = (c) => `#${c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`

/** Edges of the rounded tile: where the page's off-white ends. */
async function tile([x0, y0, x1, y1]) {
  const pad = 6, left = x0 - pad, top = y0 - pad, w = x1 - x0 + 2 * pad, h = y1 - y0 + 2 * pad
  const { data } = await sharp(`${HERE}sheet.jpeg`).extract({ left, top, width: w, height: h }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const page = (x, y) => { const i = (y * w + x) * 3; return data[i] > 238 && data[i + 1] > 236 && data[i + 2] > 226 }
  const col = (x) => { let n = 0; for (let y = 40; y < h - 40; y++) n += page(x, y); return n > (h - 80) * 0.5 }, row = (y) => { let n = 0; for (let x = 40; x < w - 40; x++) n += page(x, y); return n > (w - 80) * 0.5 }
  let l = 0, r = w - 1, t = 0, b = h - 1
  while (col(l)) l++; while (col(r)) r--; while (row(t)) t++; while (row(b)) b--
  return { left: left + l + 1, top: top + t + 1, width: r - l - 1, height: b - t - 1 }
}

function trace(mask, w, h, { speckle = 10, corner = 70 } = {}) {
  const img = Buffer.alloc(w * h * 4); for (let i = 0; i < w * h; i++) { const v = mask[i] ? 0 : 255; img[i * 4] = img[i * 4 + 1] = img[i * 4 + 2] = v; img[i * 4 + 3] = 255 }
  return sharp(img, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer().then((png) => {
    const svg = vectorizeSync(png, { colorMode: ColorMode.Binary, hierarchical: Hierarchical.Stacked, filterSpeckle: speckle, colorPrecision: 6, layerDifference: 16, mode: PathSimplifyMode.Spline, cornerThreshold: corner, lengthThreshold: 6, maxIterations: 10, spliceThreshold: 45, pathPrecision: 1 })
    return [...svg.matchAll(/<path d="([^"]+)"[^>]*?(?:transform="translate\(([-\d.]+),([-\d.]+)\)")?\s*\/>/g)].map((m) => ({ d: m[1], x: Number(m[2] ?? 0), y: Number(m[3] ?? 0) }))
  })
}
/** Moves a path by its translate and scales it to the 640 unit picture. */
function place(paths, s, ox = 0, oy = 0) {
  return paths.map(({ d, x, y }) => { let n = 0; return d.replace(/-?\d+(\.\d+)?/g, (v) => { const k = n++ % 2; return String(Math.round((Number(v) + (k ? y : x)) * s + (k ? oy : ox))) }).replace(/\s*([A-Za-z])\s*/g, '$1').replace(/ ?, ?/g, ' ') }).join('')
}

/** Connected areas of one value. */
function pieces(m, w, h, value) {
  const seen = new Uint8Array(m.length), out = []
  for (let s = 0; s < m.length; s++) {
    if (seen[s] || m[s] !== value) continue
    const c = [s]; seen[s] = 1
    for (let k = 0; k < c.length; k++) { const i = c[k], x = i % w; for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < m.length && !seen[j] && m[j] === value) { seen[j] = 1; c.push(j) } }
    out.push(c)
  }
  return out
}
/** Steps to the nearest pixel of the other value, to make an area smaller or larger. */
function steps(m, w, h, value) {
  const d = new Int32Array(m.length).fill(-1), q = []
  for (let i = 0; i < m.length; i++) if (m[i] !== value) { d[i] = 0; q.push(i) }
  for (let k = 0; k < q.length; k++) { const i = q[k], x = i % w, y = (i / w) | 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= w || Y >= h) continue; const j = Y * w + X; if (d[j] < 0) { d[j] = d[i] + 1; q.push(j) } } }
  return d
}
const shrink = (m, w, h, r) => { const d = steps(m, w, h, 1); return m.map((v, i) => (v && (d[i] < 0 || d[i] > r) ? 1 : 0)) }
const grow = (m, w, h, r) => { const d = steps(m, w, h, 0); return m.map((v, i) => (v || (d[i] >= 0 && d[i] <= r) ? 1 : 0)) }

mkdirSync(OUT, { recursive: true })
const index = {}, sheets = []
for (const [name, box] of Object.entries(SHEET)) {
  const t = await tile(box), w = t.width * K, h = t.height * K
  const small = await sharp(`${HERE}sheet.jpeg`).extract(t).removeAlpha().raw().toBuffer()
  const { data } = await sharp(`${HERE}sheet.jpeg`).extract(t).resize(w, h, { kernel: 'lanczos3' }).blur(1.6).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const N = w * h, L = new Float32Array(N), C = new Float32Array(N * 3)
  for (let i = 0; i < N; i++) { const c = lab(data[i * 3], data[i * 3 + 1], data[i * 3 + 2]); L[i] = c[0]; C.set(c, i * 3) }
  // The background's colour: the edge of the tile, half-way up.
  const edge = []; for (let y = Math.round(t.height * 0.15); y < t.height * 0.5; y++) for (const x of [3, 4, t.width - 5, t.width - 4]) { const i = (y * t.width + x) * 3; edge.push([small[i], small[i + 1], small[i + 2]]) }
  const mid = [0, 1, 2].map((k) => edge.map((e) => e[k]).sort((a, b) => a - b)[edge.length >> 1]), bg = lab(...mid)
  const INK = FIX[name]?.ink ?? 34
  const ink = new Uint8Array(N); for (let i = 0; i < N; i++) ink[i] = L[i] < INK ? 1 : 0
  // Grain of the picture inside black areas is not part of the drawing.
  for (const c of pieces(ink, w, h, 0)) if (c.length < 700 && !c.some((i) => L[i] > 58)) for (const i of c) ink[i] = 1
  // Very dark hair and jackets: thicker than a line, so they are areas. Inside them only the truly black is line.
  const BLACK = FIX[name]?.black ?? 13
  const thick = grow(shrink(ink, w, h, 11), w, h, 12).map((v, i) => (v && ink[i] ? 1 : 0)), solids = []
  for (const c of pieces(thick, w, h, 1)) {
    if (c.length < 2500) continue
    const sum = [0, 0, 0], soft = c.filter((i) => L[i] >= BLACK)
    if (soft.length > c.length * 0.45) { for (const i of soft) for (let k = 0; k < 3; k++) sum[k] += data[i * 3 + k] / soft.length }
    // Drawn in plain black: a line is left around it, so that it still has one when its colour changes.
    const at = soft.length > c.length * 0.45 ? c : (() => { const m = new Uint8Array(N); for (const i of c) m[i] = 1; const k = shrink(m, w, h, 8); return c.filter((i) => k[i]) })()
    if (!at.length) continue
    let x = 0, y = 0; for (const i of at) { x += i % w; y += (i / w) | 0 }
    const ring = new Uint8Array(N); for (const i of c) ring[i] = 1
    solids.push({ at, inside: shrink(ring, w, h, 8), plain: at !== c, x: x / at.length, y: y / at.length, n: at.length, tone: at === c ? hex(sum) : '#131313' })
  }
  solids.forEach((c, n) => { c.part = FIX[name]?.solids?.[n] ?? (c.y / h < 0.42 ? 'hair' : 'top') })
  // Flat areas: pixels whose surroundings have the same colour. They are grouped by colour, then joined to regions.
  const flat = new Uint8Array(N)
  for (let y = 3; y < h - 3; y++) for (let x = 3; x < w - 3; x++) { const i = y * w + x; if (ink[i] || L[i] < INK + 4) continue; const c = [C[i * 3], C[i * 3 + 1], C[i * 3 + 2]]; let ok = 1; for (const j of [i - 4, i + 4, i - 4 * w, i + 4 * w]) if (j < 0 || j >= N || far(c, [C[j * 3], C[j * 3 + 1], C[j * 3 + 2]]) > 5) { ok = 0; break } flat[i] = ok }
  const region = new Int32Array(N).fill(-1), regions = [], stack = new Int32Array(N)
  for (let s = 0; s < N; s++) {
    if (!flat[s] || region[s] >= 0) continue
    const id = regions.length, r = { n: 0, sum: [0, 0, 0], rgb: [0, 0, 0], cx: 0, cy: 0, bottom: 0, edge: 0 }; let top = 0; stack[top++] = s; region[s] = id
    while (top) {
      const i = stack[--top], x = i % w, y = (i / w) | 0; r.n++; for (let k = 0; k < 3; k++) { r.sum[k] += C[i * 3 + k]; r.rgb[k] += data[i * 3 + k] } r.cx += x; r.cy += y; if (y > h - 12) r.bottom++; if (x < 12 || x > w - 12 || y < 12) r.edge++
      for (const j of [i - 1, i + 1, i - w, i + w]) if (j >= 0 && j < N && flat[j] && region[j] < 0 && far([C[i * 3], C[i * 3 + 1], C[i * 3 + 2]], [C[j * 3], C[j * 3 + 1], C[j * 3 + 2]]) < 2.2) { region[j] = id; stack[top++] = j }
    }
    for (let k = 0; k < 3; k++) { r.sum[k] /= r.n; r.rgb[k] /= r.n } r.cx /= r.n; r.cy /= r.n; regions.push(r)
  }
  const big = regions.map((r, id) => ({ ...r, id })).filter((r) => r.n > 60)
  for (const r of big) {
    const [Lr, a, b] = r.sum, chroma = Math.hypot(a, b), y = r.cy / h
    const corner = (r.cx < 60 || r.cx > w - 60) && (r.cy < 60 || r.cy > h - 60)
    r.part = corner && r.n < 12000 ? 'bg' : r.edge > 60 && far(r.sum, bg) < 14 && !(r.bottom > 60 && r.edge < 400 && y > 0.7) ? 'bg'
      : far(r.sum, bg) < 5 && y < 0.62 ? 'bg'
      : Lr > 91 && chroma < 7 ? 'skin'
      : Lr > 68 && chroma < 9 && y > 0.52 && y < 0.74 && r.n < 16000 && !r.bottom ? 'shade'
      : Lr > 60 && chroma < 9 && r.n < 900 && y < 0.6 ? 'shade'
      : r.bottom > 20 || y > 0.66 ? 'top' : 'hair'
    // A closed spot in the background's colour low on the figure is a detail of the clothes, not a hole.
    if (r.part === 'bg' && !corner && r.edge < 60 && y > 0.6) r.part = 'item'
  }
  const locks = big.filter((r) => r.part === 'hair').reduce((m, r) => (!m || r.n > m.n ? r : m), null)
  if (locks) for (const r of big) if (r.part === 'shade' && r.cy / h < 0.6 && far(r.sum, locks.sum) < 10) r.part = 'hair'
  const fix = FIX[name]?.parts ?? {}
  big.forEach((r, n) => { r.num = n; if (fix[n]) r.part = fix[n] })
  // Every other pixel takes the part of the nearest region, so colours run on below the ink and leave no gaps.
  const owner = new Int32Array(N).fill(-1), q = new Int32Array(N); let head = 0, tail = 0
  const numOf = new Map(big.map((r) => [r.id, r.num])); for (let i = 0; i < N; i++) if (numOf.has(region[i])) { owner[i] = numOf.get(region[i]); q[tail++] = i }
  while (head < tail) { const i = q[head++], x = i % w; for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < N && owner[j] < 0) { owner[j] = owner[i]; q[tail++] = j } }
  const S = 640 / Math.max(w, h), ox = (640 - w * S) / 2, oy = 640 - h * S
  const mask = (f) => { const m = new Uint8Array(N); for (let i = 0; i < N; i++) m[i] = f(i) ? 1 : 0; return m }
  // The figure itself: everything that is not background, with its ink.
  const body = mask((i) => ink[i] || big[owner[i]]?.part !== 'bg')
  const paint = (part, tone) => `fill="var(--${part},${tone})"`
  const faces = big.filter((r) => r.part === 'skin'), face = faces.length ? faces.reduce((m, r) => (r.n > m.n ? r : m)) : null, skinTone = face && far(face.sum, [100, 0, 0]) > 12 ? hex(face.rgb) : '#fff'
  const layers = [`<path ${paint('skin', skinTone)} d="${place(await trace(body, w, h, { speckle: 14 }), S, ox, oy)}"/>`]
  const tones = {}
  for (const part of ['skin', 'hair', 'top', 'item', 'shade']) {
    const all = big.filter((r) => r.part === part); if (!all.length) continue
    const base = all.reduce((m, r) => (r.n > m.n ? r : m)); if (part !== 'item') tones[part] = part === 'skin' ? skinTone : hex(base.rgb)
    const groups = []
    for (const r of [...all].sort((a, b) => b.n - a.n)) { const g = groups.find((x) => far(x.sum, r.sum) < 7); if (g) g.ids.add(r.num); else groups.push({ sum: r.sum, rgb: r.rgb, ids: new Set([r.num]) }) }
    for (const g of groups) {
      const d = place(await trace(mask((i) => g.ids.has(owner[i])), w, h, { speckle: 8 }), S, ox, oy); if (!d) continue
      const dl = g.sum[0] - base.sum[0]
      if (part === 'skin' && Math.abs(dl) <= 6) continue
      if (part === 'item') layers.push(`<path fill="${hex(g.rgb)}" d="${d}"/>`)
      else if (part === 'shade') layers.push(`<path fill="#000" fill-opacity="${Math.round((1 - g.sum[0] / 100) * 120) / 100}" d="${d}"/>`)
      else layers.push(...(part === 'skin' ? [] : [`<path ${paint(part, tones[part])} d="${d}"/>`]), ...(Math.abs(dl) > 3 ? [`<path fill="${dl > 0 ? '#fff' : '#000'}" fill-opacity="${Math.round(Math.min(0.6, Math.abs(dl) / (dl > 0 ? 70 : 90)) * 100) / 100}" d="${d}"/>`] : []))
    }
  }
  for (const part of ['hair', 'top', 'dark']) {
    const mine = solids.filter((c) => c.part === part); if (!mine.length) continue
    const own = new Uint8Array(N); for (const c of mine) for (const i of c.at) { own[i] = 1; if (c.plain || (L[i] >= BLACK && c.inside[i])) ink[i] = 0 }
    const tone = mine.reduce((m, c) => (c.n > m.n ? c : m)).tone
    if (part !== 'dark') tones[part] ??= tone
    layers.push(`<path fill="${part === 'dark' ? tone : `var(--${part},${tone})`}" d="${place(await trace(grow(own, w, h, 2), w, h, { speckle: 8 }), S, ox, oy)}"/>`)
  }
  layers.push(`<path fill="#131313" d="${place(await trace(ink, w, h, { speckle: 5, corner: 60 }), S, ox, oy)}"/>`)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640"><g id="c">${layers.join('')}</g></svg>\n`
  writeFileSync(`${OUT}/${name}.svg`, svg)
  index[name] = { background: hex(mid), top: tones.top, hair: tones.hair, skin: tones.skin }
  if (DEBUG) {
    const solidAt = new Uint8Array(N); solids.forEach((c, n) => { for (const i of c.at) if (!ink[i]) solidAt[i] = n + 1 }); const SOLID = solids.map((c) => ({ hair: [200, 120, 40], top: [60, 140, 70], dark: [90, 60, 160] })[c.part])
    const colours = { bg: [200, 230, 255], skin: [255, 255, 255], hair: [240, 170, 90], top: [110, 190, 120], shade: [190, 190, 190], item: [230, 110, 170] }, img = Buffer.alloc(N * 3)
    for (let i = 0; i < N; i++) { const c = solidAt[i] ? SOLID[solidAt[i] - 1] : ink[i] ? [0, 0, 0] : colours[big[owner[i]]?.part] ?? [255, 0, 0]; img.set(c, i * 3) }
    const label = `<svg width="${w}" height="${h}">${big.map((r) => `<text x="${r.cx}" y="${r.cy}" font-size="${r.n > 600 ? 26 : 17}" font-family="sans-serif" font-weight="bold" fill="#d00" stroke="#fff" stroke-width="5" paint-order="stroke">${r.num}</text>`).join('')}${solids.map((c, n) => `<text x="${c.x}" y="${c.y}" font-size="30" font-family="sans-serif" font-weight="bold" fill="#ff0">s${n}</text>`).join('')}<text x="10" y="30" font-size="30" font-family="sans-serif" fill="#00f">${name}</text></svg>`
    sheets.push(await sharp(`${HERE}sheet.jpeg`).extract(t).resize(700, 700, { fit: 'contain' }).png().toBuffer(), await sharp(await sharp(img, { raw: { width: w, height: h, channels: 3 } }).composite([{ input: Buffer.from(label) }]).png().toBuffer()).resize(700, 700, { fit: 'contain' }).png().toBuffer())
  }
}
writeFileSync(`${HERE}index.json`, JSON.stringify(index, null, 1))
// The colours each character is drawn in, for the picture editor and for the wallpaper of its computer.
for (const f of ['../../web/src/ui/characters.json', '../../server/seed/characters.json']) writeFileSync(`${HERE}${f}`, JSON.stringify(index, null, 1) + '\n')
console.log(index)
if (DEBUG) {
  const dir = process.env.PREVIEW ?? HERE
  for (let page = 0; page * 8 < sheets.length; page++) { const part = sheets.slice(page * 8, page * 8 + 8); await sharp({ create: { width: 700 * 4, height: 700 * 2, channels: 3, background: '#888' } }).composite(part.map((input, i) => ({ input, left: (i % 4) * 700, top: Math.floor(i / 4) * 700 }))).png().toFile(`${dir}/regions-${page}.png`) }
}

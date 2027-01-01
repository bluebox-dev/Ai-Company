// Shows the teammate's folder to its own browser, on this computer only. It runs with the rights of the teammate's
// commands, so a link in the folder cannot lead the browser to anything those commands cannot read anyway.
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { readdir, realpath, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'

const ROOT = '/work', PORT = 7001
const TYPES = { '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.docx': 'application/octet-stream', '.xlsx': 'application/octet-stream', '.pptx': 'application/octet-stream', '.zip': 'application/zip' }
const TEXT = /^\.(txt|md|csv|tsv|log|py|ts|tsx|jsx|sh|sql|ya?ml|toml|ini|xml|r|java|c|h|cpp|go|rs|rb|php)$/iu
const h = (s) => String(s).replace(/[&<>"']/gu, (c) => `&#${c.charCodeAt(0)};`)
const size = (n) => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${Math.round(n / 1024)} KB` : `${(n / (1 << 20)).toFixed(1)} MB`)

createServer(async (req, res) => {
  const end = (s, text) => { res.writeHead(s, { 'content-type': 'text/plain; charset=utf-8' }); res.end(text) }
  try {
    // Only pages of this server may ask: not a website that guessed the address. A page shown from here runs without
    // an origin (see "sandbox" below), so its pictures, styles and scripts look cross-site too. Those are let through:
    // a page can show them but not read them, whoever it belongs to. The same holds for following a link.
    const part = ['script', 'style', 'image', 'audio', 'video', 'track'].includes(req.headers['sec-fetch-dest']) && req.headers['sec-fetch-mode'] === 'no-cors' && !req.headers.referer
    const link = req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document'
    if (!/^(localhost|127\.0\.0\.1):7001$/u.test(req.headers.host ?? '') || (req.headers['sec-fetch-site'] === 'cross-site' && !part && !link)) return end(403, 'Not for other websites.')
    if (req.method !== 'GET' && req.method !== 'HEAD') return end(405, 'Only reading.')
    const url = new URL(req.url, 'http://x'), path = decodeURIComponent(url.pathname)
    // Words typed into the address bar. Where every public website is open they go to a search engine.
    if (path === '/.search') {
      const words = (url.searchParams.get('q') ?? '').slice(0, 300)
      if (process.env.PC_SITES === 'public') { res.writeHead(302, { location: `https://duckduckgo.com/?q=${encodeURIComponent(words)}` }); return res.end() }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" })
      return res.end(`<!doctype html><meta charset="utf-8"><title>Search</title><style>body{font:16px/1.6 "Noto Sans",sans-serif;color:#1d2129;max-width:620px;margin:90px auto;padding:0 24px}h1{font-size:24px;margin:0 0 12px}b{font-weight:600}</style><h1>No web search in this browser</h1><p>This computer opens only the websites your administrators allow, so “<b>${h(words)}</b>” was not sent anywhere.</p><p>Type the address of a website, such as <b>example.com</b>, or ask the teammate in the conversation: it can search the web with its own tool. To open another website here, ask for it under <b>Websites</b>, below this screen.</p>`)
    }
    let file = await realpath(join(ROOT, path)), s = await stat(file)
    if (file !== ROOT && !file.startsWith(`${ROOT}/`)) return end(404, 'Not in this folder.')
    if (s.isDirectory()) {
      if (!path.endsWith('/')) { res.writeHead(302, { location: `${encodeURI(path)}/` }); return res.end() }
      const index = path === '/' ? null : await stat(join(file, 'index.html')).catch(() => null)
      if (!index?.isFile()) {
        const rows = (await Promise.all((await readdir(file)).filter((n) => !n.startsWith('.')).map(async (n) => ({ n, s: await stat(join(file, n)).catch(() => null) })))).filter((x) => x.s).sort((a, b) => b.s.isDirectory() - a.s.isDirectory() || a.n.localeCompare(b.n))
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'" })
        return res.end(`<!doctype html><meta charset="utf-8"><title>${h(path === '/' ? 'Files' : path.slice(1, -1))}</title><style>body{font:15px/1.5 "Noto Sans",sans-serif;color:#1d2129;margin:32px auto;max-width:860px;padding:0 24px}h1{font-size:22px;font-weight:500}a{color:inherit;text-decoration:none}li a:hover{color:#2f5fe0}ul{list-style:none;padding:0}li{display:flex;gap:16px;padding:9px 6px;border-bottom:1px solid #eceef2}li a{flex:1;overflow-wrap:anywhere}small{color:#79808d}</style><h1>${path === '/' ? 'Files' : `<a href="/">Files</a> / ${h(path.slice(1, -1))}`}</h1><ul>${path === '/' ? '' : '<li><a href="../">Up one folder</a></li>'}${rows.map(({ n, s: x }) => `<li><a href="${encodeURIComponent(n)}${x.isDirectory() ? '/' : ''}">${x.isDirectory() ? '<b>' : ''}${h(n)}${x.isDirectory() ? '</b>' : ''}</a><small>${x.isDirectory() ? 'folder' : size(x.size)}</small></li>`).join('')}</ul>${rows.length ? '' : '<p>This folder is empty.</p>'}`)
      }
      file = join(file, 'index.html'); s = index
    }
    if (!s.isFile()) return end(404, 'Not a file.')
    const ext = extname(file).toLowerCase(), range = /^bytes=(\d+)-(\d*)$/u.exec(req.headers.range ?? '')
    const from = range ? Number(range[1]) : 0, to = range?.[2] ? Math.min(Number(range[2]), s.size - 1) : s.size - 1
    if (range && from >= s.size) { res.writeHead(416, { 'content-range': `bytes */${s.size}` }); return res.end() }
    // A page from the folder may have come from the web. It runs, but cannot read the other files here.
    const page = ['.html', '.htm', '.svg', '.xml', '.xhtml'].includes(ext) ? { 'content-security-policy': 'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads' } : {}
    res.writeHead(range ? 206 : 200, { ...page, 'x-content-type-options': 'nosniff', 'content-type': TYPES[ext] ?? (TEXT.test(ext) || !ext ? 'text/plain; charset=utf-8' : 'application/octet-stream'), 'content-length': Math.max(0, to - from + 1), 'accept-ranges': 'bytes', 'cache-control': 'no-store', ...(range ? { 'content-range': `bytes ${from}-${to}/${s.size}` } : {}) })
    if (req.method === 'HEAD' || s.size === 0) return res.end()
    createReadStream(file, { start: from, end: to }).on('error', () => res.destroy()).pipe(res)
  } catch (e) { if (!res.headersSent) end(e?.code === 'ENOENT' || e?.code === 'ENOTDIR' ? 404 : 500, e?.code === 'ENOENT' ? 'There is no such file.' : 'This file cannot be read.') }
}).listen(PORT, '127.0.0.1')

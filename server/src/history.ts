import { request } from 'node:http'
import { config } from './config.ts'
import { HttpError } from './http.ts'
import { route, runOnVolume, start } from './orchestrator.ts'

export interface SessionMeta { id: string; title: string; events: number; bytes: number; updatedAt: string; file: string }

// Walks $DSH_HOME for session logs (session.v<N>.jsonl, or .jsonl.zstd as dsh writes them). Prints one JSON line per session.
const LIST_SCRIPT = String.raw`
const fs = require('node:fs'), path = require('node:path'), zlib = require('node:zlib');
const LOG = /^session\.v\d+\.jsonl(\.zstd|\.zst)?$/;
function readLog(p) { const b = fs.readFileSync(p); return (/\.zstd?$/.test(p) ? zlib.zstdDecompressSync(b) : b).toString('utf8') }
const root = '/data/dsh-home'; const out = [];
function walk(d, depth) {
  if (depth > 8) return;
  let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
  for (const e of ents) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.cache')) walk(p, depth + 1) }
    else if (LOG.test(e.name)) {
      const st = fs.statSync(p); let title = '', events = 0;
      const text = readLog(p);
      for (const line of text.split('\n')) {
        if (!line) continue; events++;
        if (line.includes('"session/title"')) { try { const j = JSON.parse(line); const d = j.data ?? j.event?.data ?? j; title = d.title ?? d.text ?? title } catch {} }
      }
      out.push({ id: path.basename(path.dirname(p)), title, events, bytes: st.size, updatedAt: st.mtime.toISOString(), file: path.relative(root, p) });
    }
  }
}
walk(root, 0);
for (const s of out) console.log(JSON.stringify(s));
`

export async function listSessions(userId: string): Promise<SessionMeta[]> {
  const raw = await runOnVolume(userId, LIST_SCRIPT)
  return raw.split('\n').filter(Boolean).map((l) => JSON.parse(l) as SessionMeta).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

/** Raw session logs for the training pipeline: one JSON line {id, file, lines[]} per session. */
export async function readRawSessions(userId: string): Promise<{ id: string; file: string; lines: string[] }[]> {
  const script = LIST_SCRIPT.replace('for (const s of out) console.log(JSON.stringify(s));',
    "for (const s of out) console.log(JSON.stringify({ id: s.id, file: s.file, lines: readLog(path.join(root, s.file)).split('\\n').filter(Boolean) }));")
  const raw = await runOnVolume(userId, script, 600_000)
  return raw.split('\n').filter(Boolean).map((l) => JSON.parse(l))
}

/** Readable transcript from dsh's own Markdown export route. Starts the workspace if needed. */
export async function sessionMarkdown(userId: string, sessionId: string): Promise<string> {
  let r = await route(userId)
  if (!r) { await start(userId); r = await route(userId) }
  if (!r) throw new Error('workspace did not start')
  const { ip, secret } = r
  // In the first seconds after a start dsh can accept a request and never answer it: ask again.
  for (let i = 0; ; i++) {
    try { return await fetchMarkdown(ip, secret, sessionId, i < 3 ? 6000 : 60_000) } catch (e) {
      if (i >= 3 || !(e instanceof NoAnswer)) throw e instanceof NoAnswer ? new HttpError(504, 'no_answer', 'The workspace did not answer. Try again in a moment.') : e
      await new Promise((ok) => setTimeout(ok, 1000))
    }
  }
}
class NoAnswer extends Error {}
function fetchMarkdown(ip: string, secret: string, sessionId: string, timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request({ host: ip, port: 3080, method: 'GET', timeout, path: `/api/session.markdown?sessionId=${encodeURIComponent(sessionId)}`,
      headers: { host: config.trustedHost, 'x-dsh-gateway-secret': secret } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        if ((res.statusCode ?? 500) >= 400) reject(new Error(`dsh answered ${res.statusCode}: ${text.slice(0, 200)}`))
        else resolve(text)
      })
    })
    req.on('timeout', () => req.destroy(new NoAnswer()))
    req.on('error', (e) => reject((e as any).code === 'ECONNREFUSED' ? new NoAnswer() : e))
    req.end()
  })
}

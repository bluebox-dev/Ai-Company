// A small Markdown renderer for text that agents and skills produce. It builds React elements, so HTML in
// the text is shown as text, and it links only to http(s) addresses and to files a teammate made (see FileView).
import { Fragment } from 'react'
import { FileLink } from './FileView'

function inline(text: string, key = ''): React.ReactNode[] {
  const out: React.ReactNode[] = []
  const re = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|(?<![\w*])\*([^*\s][^*\n]*?)\*(?!\w)|(?<![\w_])_([^_\s][^_\n]*?)_(?!\w)|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\[([^\]\n]+)\]\((?:<([^>\n]+)>|([^)\s]+))\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/gu
  let at = 0
  for (const m of text.matchAll(re)) {
    if (m.index > at) out.push(text.slice(at, m.index))
    const k = `${key}${m.index}`
    if (m[2] !== undefined) out.push(<code key={k}>{m[2].trim()}</code>)
    else if (m[3] ?? m[4]) out.push(<strong key={k}>{inline((m[3] ?? m[4])!, k)}</strong>)
    else if (m[5] ?? m[6]) out.push(<em key={k}>{inline((m[5] ?? m[6])!, k)}</em>)
    else if (m[8]) out.push(<a key={k} href={m[8]} target="_blank" rel="noopener noreferrer nofollow">{m[7]}</a>)
    // A link to a file a teammate wrote: opened in the page where the page knows whose file it is, otherwise just its name.
    else if (m[9]) { const to = (m[10] ?? m[11])!; out.push(/^[a-z][\w+.-]*:/iu.test(to) && !to.startsWith('file:') || to.startsWith('#') ? <Fragment key={k}>{inline(m[9], k)}</Fragment> : <FileLink key={k} path={to} label={m[9]} />) }
    else out.push(<a key={k} href={m[12]} target="_blank" rel="noopener noreferrer nofollow">{m[12]}</a>)
    at = m.index + m[0].length
  }
  if (at < text.length) out.push(text.slice(at))
  return out
}
const lines = (text: string) => text.split('\n').map((l, i) => <Fragment key={i}>{i > 0 && <br />}{inline(l, `${i}:`)}</Fragment>)
const BULLET = /^(\s*)(?:[-*+]|(\d{1,4})[.)])\s+(.*)$/u

function list(src: string[], key: string): React.ReactNode {
  const base = BULLET.exec(src[0]!)![1]!.length
  const items: { text: string[]; sub: string[] }[] = []
  for (const l of src) {
    const m = BULLET.exec(l)
    if (m && m[1]!.length <= base + 1) items.push({ text: [m[3]!], sub: [] })
    else if (m || items.at(-1)!.sub.length) items.at(-1)!.sub.push(l)
    else items.at(-1)!.text.push(l.trim())
  }
  const children = items.map((it, i) => {
    const task = /^\[([ xX])\]\s+(.*)$/u.exec(it.text[0]!)
    if (task) it.text[0] = task[2]!
    return <li key={i} className={task ? 'task' : undefined}>{task && <input type="checkbox" checked={task[1] !== ' '} readOnly tabIndex={-1} aria-label={task[1] !== ' ' ? 'Done' : 'Not done'} />}{lines(it.text.join('\n'))}{it.sub.length > 0 && BULLET.test(it.sub[0]!) && list(it.sub, `${key}-${i}`)}</li>
  })
  const n = BULLET.exec(src[0]!)![2]
  return n ? <ol key={key} start={Number(n)}>{children}</ol> : <ul key={key}>{children}</ul>
}
const cells = (l: string) => l.trim().replace(/^\||\|$/gu, '').split(/(?<!\\)\|/u).map((c) => c.trim().replace(/\\\|/gu, '|'))

export function Markdown({ text }: { text: string }) {
  const src = text.replace(/\r\n?/gu, '\n').split('\n')
  const out: React.ReactNode[] = []
  for (let i = 0; i < src.length;) {
    const l = src[i]!, k = String(i)
    const fence = /^\s*(`{3,}|~{3,})/u.exec(l)
    if (fence) {
      const body: string[] = []
      for (i++; i < src.length && !src[i]!.trim().startsWith(fence[1]!); i++) body.push(src[i]!)
      i++; out.push(<pre key={k}><code>{body.join('\n')}</code></pre>); continue
    }
    if (!l.trim()) { i++; continue }
    const h = /^(#{1,6})\s+(.*?)\s*#*$/u.exec(l)
    if (h) { const n = Math.min(6, h[1]!.length + 2); const T = `h${n}` as 'h3'; out.push(<T key={k}>{inline(h[2]!)}</T>); i++; continue }
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/u.test(l)) { out.push(<hr key={k} />); i++; continue }
    if (l.includes('|') && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/u.test(src[i + 1] ?? '') && (src[i + 1] ?? '').includes('-')) {
      const head = cells(l), rows: string[][] = []
      const side = cells(src[i + 1]!).map((c) => (/^:-+:$/u.test(c.trim()) ? 'center' : c.trim().endsWith(':') ? 'right' : undefined) as 'right' | 'center' | undefined)
      for (i += 2; i < src.length && src[i]!.includes('|') && src[i]!.trim(); i++) rows.push(cells(src[i]!))
      out.push(<div key={k} className="mdTable"><table><thead><tr>{head.map((c, j) => <th key={j} style={{ textAlign: side[j] }}>{inline(c)}</th>)}</tr></thead><tbody>{rows.map((r, j) => <tr key={j}>{head.map((_, n) => <td key={n} style={{ textAlign: side[n] }}>{inline(r[n] ?? '')}</td>)}</tr>)}</tbody></table></div>); continue
    }
    if (/^\s*>/u.test(l)) {
      const body: string[] = []
      for (; i < src.length && /^\s*>/u.test(src[i]!); i++) body.push(src[i]!.replace(/^\s*>\s?/u, ''))
      out.push(<blockquote key={k}><Markdown text={body.join('\n')} /></blockquote>); continue
    }
    if (BULLET.test(l)) {
      const body: string[] = []
      for (; i < src.length && (BULLET.test(src[i]!) || (/^\s{2,}\S/u.test(src[i]!) && !/^\s*(`{3,}|~{3,})/u.test(src[i]!))); i++) body.push(src[i]!)
      out.push(list(body, k)); continue
    }
    const para: string[] = []
    for (; i < src.length && src[i]!.trim() && !/^\s*(`{3,}|~{3,}|>|#{1,6}\s)/u.test(src[i]!) && !(para.length && BULLET.test(src[i]!)); i++) para.push(src[i]!)
    out.push(<p key={k}>{lines(para.join('\n'))}</p>)
  }
  return <div className="md">{out}</div>
}

// Minimal Anthropic-compatible upstream for the test suites. Never used in production.
// A prompt can script the agent: each [[tool:NAME {json input}]] in the newest user message is asked for in
// turn (one per model request), then the mock answers "DONE " plus the last tool result. [[say:TEXT]] ({{ }} in TEXT stand for [[ ]])
// answers with TEXT, [[slow:MS]] delays, [[tokens:N]] reports N output tokens, [[fail:STATUS]] errors.
// In a project the platform writes the prompts. A goal can carry one script per part the lead plays:
// [[when:plan]]...[[end]], [[when:review1]] for the first check, [[when:review2]] for the one after a round of
// changes. A step runs the script in its own instructions, written <<tool:...>> so that it can sit inside a plan.
// MOCK_THINK=ms: a model that thinks that long first, unless thinking is switched off. MOCK_STREAM=ms: its text comes
// six letters at a time, that far apart. MOCK_ANSWER: what it says without a script.
// GET /last returns the newest message request (headers and body), so tests can check what dsh sent.
import { createServer } from 'node:http'
let last = null
function scene(text) {
  const own = /You have one step in the project[\s\S]*?# Your step:([\s\S]*?)\n\nDone when:/.exec(text)
  if (own) return own[1].replaceAll('<<', '[[').replaceAll('>>', ']]')
  if (!text.includes('[[when:')) return text
  const part = text.includes('Plan it now') ? 'plan' : text.includes('Check the results, then deliver') ? (text.includes('do this 2 more') ? 'review1' : 'review2') : 'none'
  return new RegExp(`\\[\\[when:${part}\\]\\]([\\s\\S]*?)\\[\\[end\\]\\]`).exec(text)?.[1] ?? ''
}
const textOf = (c) => (typeof c === 'string' ? c : (c ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n'))
createServer(async (req, res) => {
  let body = ''
  for await (const c of req) body += c
  const json = (status, v) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)) }
  const path = req.url.split('?')[0]
  if (path === '/last') return json(200, last ?? {})
  if (path.endsWith('/v1/models')) return json(200, { data: [{ id: 'deepseek-flash', type: 'model', display_name: 'DeepSeek-V4.1-Flash' }, { id: 'deepseek-v4-pro', type: 'model', display_name: 'DeepSeek-V4-Pro' }] })
  // Like the organisation's gateway: longer text fails.
  if (path.endsWith('/v1/audio/speech')) { if (String(JSON.parse(body || '{}').input ?? '').length > 110) return json(500, { error: { message: 'upstream error' } }); res.writeHead(200, { 'content-type': 'audio/mpeg' }); return res.end(Buffer.alloc(2000, 7)) }
  if (path.endsWith('/v1/audio/transcriptions')) return json(200, { text: 'MOCK-HEARD' })
  if (!path.endsWith('/v1/messages')) { res.writeHead(404); res.end(); return }
  if (req.headers['x-api-key'] !== 'mock-provider-key') return json(401, { type: 'error', error: { type: 'authentication_error', message: 'bad key' } })
  const payload = JSON.parse(body)
  last = { headers: req.headers, body: payload }
  if (body.includes('[[nopictures]]') && body.includes('"type":"image"')) return json(400, { type: 'error', error: { type: 'invalid_request_error', message: 'โมเดลนี้ไม่รับรูปภาพ' } })
  // The script is in the newest message a person (or the platform) wrote; tool results after it count progress.
  const messages = payload.messages ?? []
  let at = -1
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user' && /\[\[\w+:|SEARCHTEST/.test(textOf(messages[i].content))) { at = i; break }
  const script = at >= 0 ? scene(textOf(messages[at].content)) : ''
  const results = messages.slice(at + 1).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b?.type === 'tool_result')
  const tools = [...script.matchAll(/\[\[tool:([\w-]+)\s+(\{[\s\S]*?\})\]\]/g)]
    // dsh also sends shortened copies of a prompt (for a session title): a cut-off script is no script.
    .flatMap((m) => { try { return [{ name: m[1], input: JSON.parse(m[2]) }] } catch { return [] } })
  if (script.includes('SEARCHTEST')) tools.push({ name: 'web_search', input: { queries: ['node.js lts release'] } })
  const num = (k, d) => Number(new RegExp(`\\[\\[${k}:(\\d+)\\]\\]`).exec(script)?.[1] ?? d)
  const fail = num('fail', 0)
  if (fail) return json(fail, { type: 'error', error: { type: 'api_error', message: 'scripted failure' } })
  await new Promise((r) => setTimeout(r, num('slow', Number(process.env.MOCK_SLOW ?? 0))))
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const ev = (t, d) => res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`)
  ev('message_start', { message: { id: `m${Date.now()}`, type: 'message', role: 'assistant', model: payload.model, content: [], usage: { input_tokens: 120, output_tokens: 1 } } })
  const think = Number(process.env.MOCK_THINK ?? 0), pace = Number(process.env.MOCK_STREAM ?? 0), pause = (ms) => new Promise((r) => setTimeout(r, ms))
  if (think && payload.thinking?.type !== 'disabled') await pause(payload.output_config?.effort === 'low' ? think / 4 : think)
  const next = tools[results.length]
  const offered = next && (payload.tools ?? []).some((t) => t.name === next.name)
  // [[before:TEXT]]: what it says before its first use of a tool.
  const before = next && offered && !results.length ? /\[\[before:([\s\S]*?)\]\]/.exec(script)?.[1] : ''
  if (before) {
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    for (let i = 0; i < before.length; i += 6) { ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: before.slice(i, i + 6) } }); if (pace) await pause(pace) }
    ev('content_block_stop', { index: 0 })
  }
  if (next && offered) {
    const index = before ? 1 : 0
    ev('content_block_start', { index, content_block: { type: 'tool_use', id: `toolu_${Date.now()}`, name: next.name, input: {} } })
    ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(next.input) } })
    ev('content_block_stop', { index })
    ev('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: num('tokens', 7) } })
  } else {
    const result = JSON.stringify(results.at(-1)?.content ?? '')
    const text = next ? `TOOL-NOT-OFFERED ${next.name}; offered: ${(payload.tools ?? []).map((t) => t.name).join(',')}`
      : script.includes('SEARCHTEST') ? `SEARCH-OK ${(result.match(/https?:\/\/[^\s"\\)\]]+/) ?? ['no-url-in-tool-result'])[0]}`
        : /\[\[say:([\s\S]*?)\]\]/.exec(script)?.[1]?.replace(/\{\{/gu, '[[').replace(/\}\}/gu, ']]') ?? (tools.length ? `DONE ${result.slice(0, 1500)}` : process.env.MOCK_ANSWER ?? 'Hello from the mock model.')
    ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    if (pace) for (let i = 0; i < text.length; i += 6) { ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: text.slice(i, i + 6) } }); await pause(pace) }
    else ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })
    ev('content_block_stop', { index: 0 })
    ev('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: num('tokens', 7) } })
  }
  ev('message_stop', {})
  res.end()
}).listen(9000, () => console.log('mock llm on :9000'))

// platform-teammate: the tools an AI teammate has besides dsh's own.
// - `browser` and `computer` act on the teammate's own computer. It is a separate sandbox; this plugin only
//   passes requests to the platform, which applies the rules, runs the action there and keeps the record.
// - `team` shows the teammate's colleagues and lets it propose, plan and review work they do together.
// The plugin is part of each teammate's preset, so `config.agent` says whose computer it is.
export const name = 'platform-teammate'
export const inject = ['tools']

/** What a session waits for, told to platform-agents: 'approval' or 'computer'. */
const HELP = (globalThis[Symbol.for('dsh-platform.help')] ??= new Map())
const base = () => { const b = process.env.DEEPSEEK_BASE_URL; return b ? new URL('/', b).href : undefined }
const sleep = (ms, signal) => new Promise((ok, no) => { const t = setTimeout(ok, ms); signal?.addEventListener('abort', () => { clearTimeout(t); no(signal.reason) }, { once: true }) })

async function post(path, body, signal) {
  const res = await fetch(new URL(path, base()), { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': process.env.DEEPSEEK_API_KEY ?? '' }, body: JSON.stringify(body), signal })
  const j = await res.json().catch(() => null)
  if (!res.ok) throw new Error(j?.message ?? j?.error?.message ?? `The platform answered HTTP ${res.status}.`)
  return j
}

const BROWSER = `Use the websites on your own computer. Pages are returned as text with a ref for every element, such as [ref=e12]; act on an element by its ref, and take refs only from the latest answer.
Actions: open (url, optional new_tab) · read (as: "controls" or "text", offset to read on) · click (ref) · fill (ref, text, optional submit) · select (ref, text: the option's label) · press (text: a key such as Enter or Escape) · scroll (direction, amount) · back · forward · reload · tabs · switch_tab (tab) · close_tab (tab) · upload (ref, path in your folder) · dialog (accept, text) · wait (text to appear, or seconds).
Every action answers with the page as it is afterwards. Add screenshot: true when you need to see the layout. Downloads are saved to downloads/ in your folder. Your own files open as /work/<path>; a web app with modules or stored data needs a server, which you can start on the computer and open as localhost:<port>.`
const COMPUTER = `Use the desktop of your own computer: 1280x800 pixels, with a browser, spreadsheet, document and presentation apps, and your files. Coordinates are pixels of the latest screenshot. Add frames (2 to 4, optional every: seconds apart) to any action that shows the screen to see it a few times in a row, in one picture: for anything that moves, such as games, videos or loading pages.
Actions: screenshot · click (x, y, optional button, clicks) · type (text) · key (keys: a key or combination such as ctrl+s, or a sequence such as "Left Left Up" or "Left 0.5 Up", where a number waits that many seconds; optional hold: seconds to keep each key down) · scroll (direction, amount, optional x, y) · drag (x, y, to_x, to_y) · move (x, y) · open (app: browser, files, spreadsheet, document or presentation; or path: a file in your folder) · windows (optional window: bring the one with this title to the front) · wait (seconds) · watch (rules, seconds up to 30: fast reactions for a screen that does not wait for you. A program on the computer looks at the areas of your rules many times a second and presses the keys of a rule the moment it comes true, then tells you what happened. Each rule: x, y, w, h of an area; when: "colour" with colour #rrggbb, true when at least amount, 0 to 1, of the area has about that colour, or "changes", true when that much of the area looks different from the start; keys as in key; optional again: seconds before it may fire again while still true. The first rule that is true wins. With seconds: 0 it presses nothing and tells you the colours of each area: do that first) · run (command, optional background, seconds: a shell command on this computer, in your folder; commands cannot see the screen or use the browser) · job (job, optional stop: output of a background command) · hand_over (reason: ask the person to do something at the computer, such as signing in; waits until it is done).
For websites prefer the browser tool. Look at the result after each step instead of assuming it worked.`
const TEAM = `Work with the other AI teammates of your person.
Actions: people (who they are and what they are doing) · ask (who, question: ask one colleague and get the answer now; for a question or a small piece of work in their field) · propose (title, goal, summary, steps: suggest a project for several teammates; the person approves it before anything starts) · plan (steps: hand in the plan of the project you lead) · review (verdicts: accept or send back each finished step of the project you lead) · log (text: record a decision in the project and why).
A step has key, title, who (a teammate's name), instructions that stand on their own, done_when, and after (keys of the steps it needs results from).`

const str = (description) => ({ type: 'string', description }), int = (description) => ({ type: 'integer', description }), bool = (description) => ({ type: 'boolean', description })
const schema = (actions, properties) => ({ type: 'object', properties: { action: { type: 'string', enum: actions, description: 'What to do.' }, ...properties }, required: ['action'], additionalProperties: false })
const output = { schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false }, render: (_args, value) => [{ type: 'text', text: value.text }] }

const short = (s, n = 60) => { const t = String(s ?? '').replace(/\s+/gu, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t }
const site = (u) => { try { return new URL(/^[a-z]+:/iu.test(u) ? u : `https://${u}`).host || short(u) } catch { return short(u) } }
function title(tool, a) {
  const w = tool === 'browser'
    ? { open: `Open ${site(a.url ?? '')}`, read: 'Read the page', click: 'Click on the page', fill: 'Fill in a field', select: `Choose ${short(a.text, 40)}`, press: `Press ${short(a.text, 20)}`, scroll: `Scroll ${a.direction ?? 'down'}`, back: 'Go back', forward: 'Go forward', reload: 'Reload the page', tabs: 'Look at the tabs', switch_tab: `Go to tab ${a.tab ?? ''}`, close_tab: 'Close a tab', upload: `Upload ${short(a.path, 40)}`, dialog: a.accept === false ? 'Dismiss a dialog' : 'Accept a dialog', wait: 'Wait for the page' }
    : { screenshot: 'Look at the screen', click: 'Click on the screen', type: 'Type on the keyboard', key: `Press ${short(a.keys, 30)}`, scroll: `Scroll ${a.direction ?? 'down'}`, drag: 'Drag on the screen', move: 'Move the pointer', open: `Open ${short(a.app ?? a.path, 40)}`, windows: a.window ? `Go to ${short(a.window, 40)}` : 'Look at the windows', wait: 'Wait', watch: a.seconds ? 'Watch the screen and react' : 'Measure parts of the screen', run: `Run ${short(a.command, 60)}`, job: a.stop ? 'Stop a background command' : 'Check a background command', hand_over: `Ask for help: ${short(a.reason, 60)}` }
  return w[a.action] ?? `${tool} ${a.action}`
}

export function apply(ctx, config = {}) {
  const agentId = config.agent
  if (!agentId || !base()) return
  const sessionOf = (exec) => String(exec.agent?.session?.id ?? '')

  /** Whether the model in use can look at pictures. Without that, screenshots stay on the computer. */
  async function canSee(exec) {
    const routed = exec.agent?.session.requestHeader()?.config
    const provider = routed?.provider ?? exec.agent?.options.provider, model = routed?.model ?? exec.agent?.options.model
    const llm = ctx.get('llm')
    if (!provider || !model || !llm || !ctx.get('attachments')) return false
    try { return (await llm.resolveModelInfo(provider, model, exec.signal)).inputModalities?.includes('image') ?? false } catch { return false }
  }

  // ---- asking the person ----
  const askPerson = async (exec, question, signal, kind) => {
    const questions = ctx.get('userQuestions')
    if (!questions) throw new Error('Nobody can be asked in this session.')
    const session = sessionOf(exec)
    HELP.set(session, kind)
    try { return (await questions.ask({ agent: exec.agent, signal, questions: [question] })).answers.find((a) => a.id === question.id) } catch (e) {
      if (e?.code === 'DELEGATED_CALLER') throw new Error('Only your main session can ask the person. Report back what you need, so that it can ask.')
      if (e?.code === 'ASK_CANCELLED') return undefined
      throw e
    } finally { HELP.delete(session) }
  }
  /** Waits until the person has handed the computer back, or says here that it is done. */
  async function waitForPerson(exec, reason) {
    const stop = new AbortController(), signal = AbortSignal.any([exec.signal, stop.signal])
    let back = false
    const watch = (async () => {
      let taken = false
      for (;;) {
        await sleep(2000, signal)
        const s = await post('/teammate/computer/state', { agent: agentId, session: sessionOf(exec) }, signal).catch(() => null)
        if (!s) continue
        if (s.control === 'person') taken = true
        else if (taken || !s.asks) { back = true; stop.abort(new Error('handed back')); return }
      }
    })().catch(() => {})
    let answer
    try {
      answer = await askPerson(exec, {
        id: 'hand-over', header: 'Your turn', question: reason,
        detail: 'Open this teammate under My AI team and choose “Take over” on its computer. Hand it back when you are done; the work continues by itself.',
        options: [{ label: 'It is done' }, { label: 'I cannot do this now' }],
      }, signal, 'computer')
    } catch (e) { if (!back) throw e } finally { stop.abort(new Error('done')); await watch }
    exec.signal.throwIfAborted()
    if (back) return 'The person used the computer and handed it back. Look at the screen or read the page to see where things are.'
    const said = answer?.custom?.trim()
    if (answer?.selected?.[0] === 'It is done') return `The person says it is done.${said ? ` They add: ${said}` : ''} Check the screen before you go on.`
    return said ? `The person answered: ${said}` : 'The person cannot do this now. Do what you can without it and say in your answer what is left.'
  }
  async function approveSite(exec, host) {
    const answer = await askPerson(exec, {
      id: 'site', question: `May this teammate click and type on ${host}?`, detail: 'It can already read the site. Allowing lets it press buttons and fill in forms there.',
      options: [{ label: 'Allow for this session' }, { label: 'Do not allow' }, { label: 'Always allow' }, { label: 'Never allow' }],
      intent: { kind: 'approval', approve: 'Allow for this session', reject: 'Do not allow', remember: { approve: 'Always allow', reject: 'Never allow' }, subject: { name: host },
        display: { question: { en: `Click and type on ${host}?` }, detail: { en: 'This teammate can already read the site. Allowing lets it press buttons and fill in forms there.' } } },
    }, exec.signal, 'approval')
    const chosen = answer && !answer.custom?.trim() ? answer.selected[0] : undefined
    if (chosen !== 'Allow for this session' && chosen !== 'Always allow') return answer?.custom?.trim() || ''
    await post('/teammate/computer/allow', { agent: agentId, session: sessionOf(exec), host, always: chosen === 'Always allow' }, exec.signal)
    return true
  }

  // ---- the computer ----
  const pictures = new WeakMap()
  async function act(tool, args, exec) {
    const { action, ...rest } = args
    if (tool === 'computer' && action === 'hand_over') {
      const reason = String(rest.reason ?? '').trim()
      if (reason.length < 3) throw new Error('Say what the person should do, for example: "Sign in to the booking site".')
      await post('/teammate/computer/ask', { agent: agentId, session: sessionOf(exec), reason: reason.slice(0, 300) }, exec.signal)
      return { text: await waitForPerson(exec, reason.slice(0, 300)) }
    }
    const image = await canSee(exec)
    for (let i = 0; i < 4; i++) {
      const r = await post('/teammate/computer', { agent: agentId, session: sessionOf(exec), tool, action, args: rest, image }, exec.signal)
      if (r.held) { const said = await waitForPerson(exec, 'You are using this teammate’s computer. Hand it back when you are done.'); if (i < 3 && /handed it back|is done/u.test(said)) continue; throw new Error(said) }
      if (r.needsApproval) {
        const ok = await approveSite(exec, r.needsApproval)
        if (ok === true) continue
        throw new Error(`The person did not allow acting on ${r.needsApproval}${ok ? `: ${ok}` : '.'} You can still read it. Do not try another way to do the same thing there.`)
      }
      const place = [r.title && `Page: ${r.title}`, r.url && r.url !== 'about:blank' && `Address: ${r.url}`, tool === 'computer' && r.window && `Window in front: ${r.window}`].filter(Boolean).join('\n')
      if (!r.ok) throw new Error([r.message, place].filter(Boolean).join('\n'))
      const blocked = r.blocked?.length && r.sites !== 'public' ? `Parts of this page did not load, because these sites are not open to this computer: ${r.blocked.slice(0, 8).join(', ')}${r.blocked.length > 8 ? '…' : ''}.` : ''
      const blind = tool === 'computer' && !r.image && ['screenshot', 'click', 'type', 'key', 'scroll', 'drag', 'open'].includes(action) && !image ? 'The model you run on cannot look at pictures, so there is no screenshot. Use the browser tool, the actions windows and run, or your file tools.' : ''
      const value = { text: [r.summary && `${r.summary}.`, place, blocked, blind, r.text].filter(Boolean).join('\n') }
      if (r.image) {
        try { const [ref] = await ctx.get('attachments').saveImages([{ data: Buffer.from(r.image, 'base64'), mediaType: r.mediaType }]); pictures.set(exec, { text: value.text, ref }) } catch (e) { value.text += `\n(The screenshot could not be attached: ${e.message})` }
      }
      return value
    }
    throw new Error('The computer is still in use. Go on with something else and try again later.')
  }
  const tool = (toolName, description, parameters) => ({
    name: toolName, description, parameters, output, host: 'independent',
    execute: (args, exec) => act(toolName, args && typeof args === 'object' ? args : {}, exec),
    projectContent(exec, result) {
      const p = pictures.get(exec)
      if (!p) return undefined
      pictures.delete(exec)
      if (result.isError || result.value?.text !== p.text) return undefined
      return [{ type: 'text', text: p.text }, { type: 'image', attachment: p.ref }]
    },
    presentCall: (args) => (args && typeof args === 'object' ? { card: 'generic', title: title(toolName, args), kind: ['open', 'read', 'screenshot', 'tabs', 'windows'].includes(args.action) ? 'read' : 'execute' } : undefined),
  })

  if (config.computer) {
    ctx.tools.register(tool('browser', BROWSER, schema(['open', 'read', 'click', 'fill', 'select', 'press', 'scroll', 'back', 'forward', 'reload', 'tabs', 'switch_tab', 'close_tab', 'upload', 'dialog', 'wait'], {
      url: str('open: the address, or /work/<path> for a file of yours.'), new_tab: bool('open: in a new tab.'), ref: str('The element to act on, such as e12.'), text: str('fill: the text. select: the option. press: the key. wait: text to wait for. dialog: the answer.'),
      submit: bool('fill: press Enter afterwards.'), as: { type: 'string', enum: ['controls', 'text'], description: 'read: the page with its controls (default), or only its running text.' }, offset: int('read: start at this character.'),
      direction: { type: 'string', enum: ['up', 'down'] }, amount: int('scroll: how many screens.'), tab: int('The number of the tab.'), path: str('upload: a file in your folder.'), accept: bool('dialog: accept (default) or dismiss.'), button: { type: 'string', enum: ['left', 'right', 'middle'] }, double: bool('click: twice.'), seconds: int('wait: how long at most.'), screenshot: bool('Also show the screen.'),
    })))
    ctx.tools.register(tool('computer', COMPUTER, schema(['screenshot', 'click', 'type', 'key', 'scroll', 'drag', 'move', 'open', 'windows', 'wait', 'watch', 'run', 'job', 'hand_over'], {
      rules: { type: 'array', description: 'watch: up to 8 rules.', items: { type: 'object', properties: { x: int('Left edge of the area.'), y: int('Top edge.'), w: int('Width.'), h: int('Height.'), when: { type: 'string', enum: ['colour', 'changes'] }, colour: str('#rrggbb, for when: colour.'), amount: { type: 'number', description: 'Share of the area, 0 to 1 (default 0.1 for colour, 0.2 for changes).' }, keys: str('What to press, as in key.'), hold: { type: 'number', description: 'Seconds to keep each key down.' }, again: { type: 'number', description: 'Seconds before it may fire again while still true (default 1).' } }, required: ['x', 'y', 'w', 'h', 'when'], additionalProperties: false } },
      x: int('Pixels from the left.'), y: int('Pixels from the top.'), to_x: int('drag: end.'), to_y: int('drag: end.'), button: { type: 'string', enum: ['left', 'right', 'middle'] }, clicks: int('click: 1 to 3.'), text: str('type: the text.'), keys: str('key: a key or a combination, such as Return or ctrl+shift+s; or several, separated by spaces, pressed one after another, with numbers as pauses in seconds, such as "Left 0.5 Up".'), hold: { type: 'number', description: 'key: seconds to keep each key down, up to 5.' }, frames: int('How many views of the screen, 2 to 4, a moment apart, in one picture.'), every: { type: 'number', description: 'frames: seconds between them, 0.1 to 1 (default 0.2).' },
      direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] }, amount: int('scroll: steps of the wheel.'), app: str('open: browser, files, spreadsheet, document, presentation, or the id of an installed program.'), path: str('open: a file in your folder.'), window: str('windows: part of a title.'),
      command: str('run: the shell command.'), background: bool('run: do not wait for it to end.'), seconds: int('wait, run, watch: how long at most.'), job: str('job: its id.'), stop: bool('job: stop it.'), reason: str('hand_over: what the person should do, in one sentence.'),
    })))
  }

  if (config.team) {
    const step = { type: 'object', properties: { key: str('Short name, such as market-data.'), title: str('What the step is, in a few words.'), who: str('The name of the teammate.'), instructions: str('Everything the teammate needs to know.'), done_when: str('How to tell that the result is good.'), after: { type: 'array', items: { type: 'string' }, description: 'Keys of the steps it builds on.' } }, required: ['key', 'title', 'who', 'instructions', 'done_when'], additionalProperties: false }
    ctx.tools.register({
      name: 'team', description: TEAM, output, host: 'independent',
      parameters: schema(['people', 'ask', 'propose', 'plan', 'review', 'log'], {
        who: str('ask: the name of the colleague.'), question: str('ask: what you need, with everything they have to know; they do not see your conversation.'),
        title: str('propose: the name of the project.'), goal: str('propose: what there is at the end, for whom, and what good looks like.'), summary: str('propose: the approach in a few sentences.'), steps: { type: 'array', items: step, description: 'propose, plan: the steps.' },
        verdicts: { type: 'array', description: 'review: one for every step.', items: { type: 'object', properties: { step: str('The key of the step.'), verdict: { type: 'string', enum: ['accept', 'redo'] }, note: str('What you checked, or exactly what has to change.') }, required: ['step', 'verdict'], additionalProperties: false } }, text: str('log: the decision and why.'),
      }),
      async execute(args, exec) { const { action, ...rest } = args; return { text: (await post('/teammate/team', { agent: agentId, session: sessionOf(exec), action: String(action), args: rest }, exec.signal)).text } },
      presentCall: (a) => ({ card: 'generic', title: { people: 'Look at the team', ask: `Ask ${short(a?.who, 30)}: ${short(a?.question)}`, propose: `Propose a project: ${short(a?.title)}`, plan: 'Hand in the plan', review: 'Review the steps', log: `Decision: ${short(a?.text)}` }[a?.action] ?? 'Team', kind: 'other' }),
    })
  }
}

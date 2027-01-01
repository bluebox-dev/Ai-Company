// Starts a teammate's computer and keeps its parts apart. Three accounts share the files in /work and nothing else:
//   desk  10002  the screen, the browser with its sign-ins, and agent.mjs, which the platform talks to
//   work  10001  shell commands and everything they start; owner of the files in /work
//   apps  10003  the office apps: they may draw on the screen, but cannot read the browser's profile. They have a
//                group of their own too, so that commands cannot talk to a running office app
// So a command can neither move the mouse, nor read a cookie, nor learn the secret that controls this computer.
// This program runs as root only to start processes under those accounts (SETUID, SETGID, KILL; nothing else).
import { spawn } from 'node:child_process'
import { closeSync, fstatSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs'
import { randomBytes } from 'node:crypto'

const GROUP = 10001, WORK = 10001, DESK = 10002, APPS = 10003, DIR = '/work'
process.umask(0o002) // what one account saves in /work, the others can change
const secret = process.env.PC_SECRET ?? '', proxy = process.env.PC_PROXY ?? ''
if (secret.length < 16) { console.error('PC_SECRET is missing'); process.exit(1) }
const common = { PATH: `${process.env.PATH}:/opt/programs/bin`, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' }
const web = proxy ? { http_proxy: proxy, https_proxy: proxy, HTTP_PROXY: proxy, HTTPS_PROXY: proxy, no_proxy: 'localhost,127.0.0.1', NO_PROXY: 'localhost,127.0.0.1' } : {}
const A11Y = 'unix:path=/tmp/a11y/bus'
// The computer's sound: one sound server with a speaker that goes nowhere; the person hears it on their screen.
const SOUND = { PULSE_SERVER: 'unix:/tmp/sound/native' }
const env = {
  [WORK]: { ...common, ...web, ...SOUND, HOME: '/profile/shell', USER: 'teammate', SHELL: '/bin/bash' },
  // Programs report their buttons to the accessibility bus (Qt and Chromium-based programs only when told to).
  [APPS]: { ...common, ...web, ...SOUND, USER: 'apps', DISPLAY: ':1', AT_SPI_BUS_ADDRESS: A11Y, QT_LINUX_ACCESSIBILITY_ALWAYS_ON: '1', QT_ACCESSIBILITY: '1', ACCESSIBILITY_ENABLED: '1' },
  [DESK]: { ...common, ...SOUND, HOME: '/profile/home', USER: 'desk', NODE_ENV: 'production', AT_SPI_BUS_ADDRESS: A11Y, ...Object.fromEntries(Object.entries(process.env).filter(([k]) => /^PC_(NAME|ROLE|COLOR|PROXY|SHELL)$/u.test(k))) },
}
// The folder is entered after the account has changed: root has no special rights to files here.
const IN = ['-c', `cd ${DIR} 2>/dev/null || cd /; exec "$@"`, 'sh']
const start = (uid, cmd, args, o = {}) => (uid === APPS
  ? spawn('setpriv', ['--reuid', String(APPS), '--regid', String(APPS), '--groups', String(GROUP), '--', 'sh', ...IN, cmd, ...args], { env: env[uid], cwd: '/', ...o })
  : spawn('sh', [...IN, cmd, ...args], { uid, gid: GROUP, env: env[uid], cwd: '/', ...o }))
/** Runs a small program to its end. */
const once = (uid, cmd, args, { input, stdout = 'pipe' } = {}) => new Promise((ok, no) => {
  const p = start(uid, cmd, args, { stdio: [input === undefined ? 'ignore' : 'pipe', stdout, 'pipe'] }); let out = '', err = ''
  p.stdout?.on('data', (d) => { out = (out + d).slice(0, 100_000) }); p.stderr.on('data', (d) => { err = (err + d).slice(0, 2000) })
  p.on('error', no); p.on('close', (c) => (c === 0 ? ok(out) : no(new Error(err.trim().slice(0, 300) || `${cmd} ended with ${c}`)))); if (input !== undefined) p.stdin.end(input)
})
const stop = (p, signal) => { try { process.kill(-p.pid, signal) } catch { /* already gone */ } }

// ---- commands of the teammate ----
const jobs = new Map()
let numbered = 0
const tail = (s, n) => (s.length > n ? `[… the first ${s.length - n} characters are left out]\n${s.slice(-n)}` : s)
async function run({ command, seconds, background }) {
  const p = start(WORK, 'bash', ['-lc', command], { stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  const job = { p, out: '', code: null }, add = (d) => { job.out = (job.out + d).slice(-60_000) }
  p.stdout.on('data', add); p.stderr.on('data', add)
  const done = new Promise((r) => { p.on('close', (c, s) => { job.code = c ?? `stopped by ${s}`; r(true) }); p.on('error', (e) => { job.out += e.message; job.code = 127; r(true) }) })
  if (background) {
    const id = `job-${++numbered}`; jobs.set(id, job)
    for (const [k, j] of jobs) if (jobs.size > 40 && j.code !== null) jobs.delete(k)
    await Promise.race([done, new Promise((r) => setTimeout(r, 1500))])
    return { id, code: job.code, out: tail(job.out, 8000) }
  }
  let timer
  const inTime = await Promise.race([done, new Promise((r) => { timer = setTimeout(() => r(false), seconds * 1000) })])
  clearTimeout(timer)
  if (!inTime) { stop(p, 'SIGTERM'); setTimeout(() => stop(p, 'SIGKILL'), 2000) }
  return { code: job.code, late: !inTime, out: tail(job.out, 20_000) }
}

// ---- what agent.mjs may ask for ----
let offices = 0
const OPS = {
  run,
  async job({ job, stop: end }) {
    const j = jobs.get(job)
    if (!j) return { unknown: true, known: [...jobs.keys()] }
    if (end && j.code === null) { stop(j.p, 'SIGTERM'); await new Promise((r) => setTimeout(r, 400)); if (j.code === null) stop(j.p, 'SIGKILL') }
    return { code: j.code, out: tail(j.out, 12_000) }
  },
  /**
   * Opens an office app or the text editor. Each start gets fresh settings: whatever somebody saved among the old
   * ones with "Save as" must not decide what the next start runs.
   */
  async app({ program, args }) {
    const home = `/tmp/apps/${randomBytes(6).toString('hex')}`
    await once(APPS, 'mkdir', ['-m', '700', home])
    const go = (cmd, more, closed, extra = {}) => { const p = start(APPS, cmd, [...more, ...args], { stdio: 'ignore', detached: true, env: { ...env[APPS], HOME: home, ...extra } }); p.on('error', (e) => console.error(program, e.message)); p.on('close', closed); p.unref() }
    // A program the administrators installed. Its place comes from their list, which nobody here can change.
    if (program.startsWith('own:')) {
      const p = JSON.parse(readFileSync('/opt/programs/index.json', 'utf8')).find((x) => x.id === program.slice(4))
      if (!p) throw new Error('unknown program')
      // Electron programs cannot use Chromium's own sandbox inside this computer; an administrator may let them run
      // without it (the computer itself stays a sandbox). Read at each start, so the choice applies at once.
      let loose = false
      try { loose = JSON.parse(readFileSync('/opt/programs/settings.json', 'utf8')).electronNoSandbox === true } catch { /* not allowed */ }
      return go(`/opt/programs/${p.id}/${p.command}`, [], () => {}, loose ? { ELECTRON_DISABLE_SANDBOX: '1' } : {})
    }
    if (program === 'mousepad') return go('mousepad', [], () => {})
    if (program !== 'soffice') throw new Error('unknown program')
    if (!offices) await once(APPS, 'rm', ['-rf', '/tmp/apps/office'])
    // Without its starter script, so that the app cannot restart itself. Only right after making new settings it asks for that once.
    const since = Date.now(); let again = true
    const office = () => { offices++; go('/usr/lib/libreoffice/program/soffice.bin', ['-env:UserInstallation=file:///tmp/apps/office'], (code) => { offices--; if (again && [79, 81].includes(code) && Date.now() - since < 20_000) { again = false; office() } }) }
    office()
  },
  /** The real place of a file in /work, opened up for the other two accounts. */
  async file({ path }) {
    const real = (await once(WORK, 'realpath', ['-e', '--', path])).replace(/\n$/u, '')
    if (real !== DIR && !real.startsWith(`${DIR}/`)) throw new Error('outside')
    await once(WORK, 'sh', ['-c', 'chmod a+rx,g+ws /work; if [ -d "$1" ]; then chmod g+rwxs -- "$1"; else chmod g+rw -- "$1"; chmod g+rwxs -- "$(dirname -- "$1")"; fi', 'sh', real]).catch(() => {})
    return real
  },
  /** A copy for an upload. It is read with the rights of the teammate's commands, so a link cannot lead elsewhere. */
  async copyOut({ path, name }) {
    const dir = `/tmp/in/${randomBytes(6).toString('hex')}`; mkdirSync(dir, { recursive: true, mode: 0o755 })
    const fd = openSync(`${dir}/${name}`, 'wx', 0o644)
    try { await once(WORK, 'head', ['-c', String(200 << 20), '--', path], { stdout: fd }); if (fstatSync(fd).size >= 200 << 20) { rmSync(dir, { recursive: true, force: true }); throw new Error('Files up to 200 MB can be uploaded.') } } finally { closeSync(fd) }
    setTimeout(() => rmSync(dir, { recursive: true, force: true }), 600_000).unref()
    return `${dir}/${name}`
  },
  /** A finished download: from the browser into downloads/, under a name that is still free. */
  async copyIn({ from, name }) {
    return (await once(WORK, 'bash', ['-c', 'set -e; mkdir -p /work/downloads; n=$2; b=${n%.*}; e=${n#"$b"}; [ -n "$b" ] || { b=$n; e=; }; i=2; while [ -e "/work/downloads/$n" ] || [ -L "/work/downloads/$n" ]; do n="$b-$i$e"; i=$((i+1)); done; cp -- "$1" "/work/downloads/$n"; printf %s "/work/downloads/$n"', 'bash', from, name]))
  },
}

// ---- start ----
mkdirSync('/tmp/in', { mode: 0o755 }) // before any command could make it its own
await once(APPS, 'mkdir', ['-m', '700', '/tmp/apps'])
// New files in a folder with the group bit belong to the shared group, whichever account saves them.
await once(WORK, 'sh', ['-c', "chmod a+rx,g+ws /work; find /work -maxdepth 4 -name '.~lock.*#' -delete"]).catch((e) => console.error('folder', e.message))
const files = () => { const p = start(WORK, 'node', ['/opt/pc/files.mjs'], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...env[WORK], PC_SITES: process.env.PC_SITES ?? 'listed' } }); p.on('error', (e) => console.error('files', e.message)); p.on('close', () => setTimeout(files, 1000)) }
files()
// The accessibility bus and its registry run as the screen's account; the bus lets only desk and apps in.
const keepA11y = (cmd) => { const p = spawn('sh', ['-c', cmd], { uid: DESK, gid: GROUP, env: { ...env[DESK], DISPLAY: ':1', XAUTHORITY: '/tmp/pc/xauth' }, stdio: ['ignore', 'ignore', 'inherit'] }); p.on('error', (e) => console.error('a11y', e.message)); p.on('exit', () => setTimeout(() => keepA11y(cmd), 3000)) }
keepA11y('umask 0; mkdir -p -m 711 /tmp/a11y; rm -f /tmp/a11y/bus; exec dbus-daemon --config-file=/opt/pc/a11y-bus.conf --nofork')
setTimeout(() => keepA11y('exec /usr/libexec/at-spi2-registryd'), 1500)
// The sound server runs as the screen's account; the folder of its socket lets only the computer's own accounts in.
const keepSound = () => {
  const p = spawn('sh', ['-c', 'umask 007; mkdir -p -m 750 /tmp/sound /tmp/sound/rt; rm -f /tmp/sound/native; exec pulseaudio -n --daemonize=no --exit-idle-time=-1 --use-pid-file=no --system=no --disable-shm=yes --realtime=no --high-priority=no --log-target=stderr --log-level=error -L "module-null-sink sink_name=out rate=48000 sink_properties=device.description=Speakers" -L "module-native-protocol-unix socket=/tmp/sound/native auth-anonymous=1" -L module-always-sink'],
    { uid: DESK, gid: GROUP, env: { ...env[DESK], XDG_RUNTIME_DIR: '/tmp/sound/rt' }, stdio: ['ignore', 'ignore', 'inherit'] })
  p.on('error', (e) => console.error('sound', e.message)); p.on('exit', () => setTimeout(keepSound, 3000))
}
keepSound()
const agent = spawn('node', ['/opt/pc/agent.mjs'], { uid: DESK, gid: GROUP, env: env[DESK], cwd: '/', stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
agent.on('message', async (m) => {
  const answer = (x) => { if (agent.connected) agent.send(x) }
  try { if (!Object.hasOwn(OPS, m.op)) throw new Error('unknown request'); answer({ id: m.id, value: await OPS[m.op](m) }) } catch (e) { answer({ id: m.id, error: String(e?.message ?? e).slice(0, 300) }) }
})
agent.on('exit', (code) => process.exit(code ?? 1))
agent.send({ secret })
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { try { agent.kill('SIGTERM') } catch { /* already gone */ } setTimeout(() => process.exit(0), 7000).unref() })

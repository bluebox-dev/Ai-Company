// Programs an administrator puts on the computers of AI teammates. A package is unpacked inside a sandbox of its own,
// never on the platform, and every computer sees the result read-only under /opt/programs.
import { createWriteStream } from 'node:fs'
import { mkdir, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { config } from './config.ts'
import { q } from './db.ts'
import { HttpError } from './http.ts'
import { docker } from './orchestrator.ts'

export const PROGRAMS_DIR = `${config.dataDir}/programs`
const LIMIT = 1024 * 1024 * 1024
export interface Program { id: string; name: string; description: string; command: string; icon: string; size: string; enabled: boolean; uploaded_by: string; created_at: string }
export const programs = () => q<Program>('SELECT * FROM programs ORDER BY name')

/** What computers read: the programs that are on, with the place of each command, and a folder of commands for the shell. */
export async function writeIndex(): Promise<void> {
  // How computers start these programs, decided by an administrator (Admin → Computers → Programs).
  const { getSettings } = await import('./settings.ts')
  const s = await getSettings()
  await mkdir(PROGRAMS_DIR, { recursive: true, mode: 0o755 })
  const st = `${PROGRAMS_DIR}/.settings-${randomUUID()}`
  await writeFile(st, JSON.stringify({ electronNoSandbox: s.electronNoSandbox }), { mode: 0o644 }); await rename(st, `${PROGRAMS_DIR}/settings.json`)
  await mkdir(PROGRAMS_DIR, { recursive: true, mode: 0o755 })
  const on = (await programs()).filter((p) => p.enabled)
  const bin = `${PROGRAMS_DIR}/.bin-${randomUUID()}`
  await mkdir(bin, { mode: 0o755 })
  for (const p of on) await symlink(`../${p.id}/${p.command}`, `${bin}/${p.id}`)
  await rm(`${PROGRAMS_DIR}/bin`, { recursive: true, force: true }); await rename(bin, `${PROGRAMS_DIR}/bin`)
  const tmp = `${PROGRAMS_DIR}/.index-${randomUUID()}`
  await writeFile(tmp, JSON.stringify(on.map((p) => ({ id: p.id, name: p.name, description: p.description, command: p.command, icon: p.icon }))), { mode: 0o644 }); await rename(tmp, `${PROGRAMS_DIR}/index.json`)
}

// Runs in the sandbox, as nobody, without a network: unpacks /in/package into /out and says what can be started.
const UNPACK = String.raw`
set -e; mkdir /out/p; cd /out/p; f=/in/package
case "$(head -c 8 $f | od -An -tx1 | tr -d ' \n')" in
  213c617263683e*) dpkg-deb -x $f . ;;
  1f8b*) tar xzf $f --no-same-owner --no-same-permissions ;;
  fd377a585a00*) python3 -c "
import tarfile,sys,os
t=tarfile.open(sys.argv[1])
for m in t.getmembers():
    n=os.path.normpath(m.name)
    if n.startswith(('/','..')) or not (m.isfile() or m.isdir() or m.issym() or m.islnk()): continue
    if (m.issym() or m.islnk()) and (os.path.isabs(m.linkname) or os.path.normpath(os.path.join(os.path.dirname(n) if m.issym() else '',m.linkname)).startswith('..')): continue
    t.extract(m,'.')
" $f ;;
  504b0304*) unzip -q $f ;;
  7f454c46*) cp $f /tmp/app; chmod +x /tmp/app; if (cd /tmp && ./app --appimage-extract >/dev/null 2>&1); then cp -a /tmp/squashfs-root/. .; else cp $f program; chmod +x program; fi ;;
  2321*) cp $f program; chmod +x program ;;
  *) echo "unknown" >&2; exit 3 ;;
esac
chmod -R u+rwX,go+rX . ; rm -rf ./proc ./dev
python3 - <<'PY'
import json,os,re
cmds=[];desk=[];size=0
for d,_,fs in os.walk('.'):
    for n in fs:
        p=os.path.join(d,n)[2:]
        if os.path.islink(p): continue
        size+=os.path.getsize(p)
        if n.endswith('.desktop'):
            t=open(p,errors='replace').read(); g=lambda k:(re.search(r'^'+k+r'=(.*)$',t,re.M) or [None,''])[1].strip()
            desk.append(dict(name=g('Name'),exec=g('Exec').split(' ')[0].strip('"'),icon=g('Icon'),comment=g('Comment')))
        elif os.access(p,os.X_OK):
            h=open(p,'rb').read(4)
            if h==b'\x7fELF' and not re.search(r'\.so(\.|$)',n) or h[:2]==b'#!': cmds.append(p)
icons=[]
for d,_,fs in os.walk('.'):
    for n in fs:
        if n.endswith(('.png','.svg')) and ('icon' in d.lower() or 'pixmaps' in d or d=='.'): icons.append(os.path.join(d,n)[2:])
cmds.sort(key=lambda p:(p.count('/'),len(p)))
print(json.dumps(dict(commands=cmds[:200],desktop=desk[:20],icons=sorted(icons)[:400],size=size)))
PY`

export interface Found { commands: string[]; desktop: { name: string; exec: string; icon: string; comment: string }[]; icons: string[]; size: number }
/** Takes an upload and unpacks it. Nothing is installed before the administrator has named it. */
export async function receiveProgram(req: IncomingMessage): Promise<{ upload: string; found: Found; suggestion: { name: string; description: string; command: string; icon: string } }> {
  if (!config.computerImage) throw new HttpError(409, 'no_computers', 'Teammate computers are not installed on this platform.')
  const upload = randomUUID(), dir = `${PROGRAMS_DIR}/.new-${upload}`
  await mkdir(`${dir}/in`, { recursive: true, mode: 0o755 }); await mkdir(`${dir}/out`, { mode: 0o777 })
  const fail = async (status: number, code: string, message: string): Promise<never> => { await rm(dir, { recursive: true, force: true }); throw new HttpError(status, code, message) }
  let n = 0
  try {
    await pipeline(req, async function* (src: AsyncIterable<Buffer>) { for await (const c of src) { n += c.length; if (n > LIMIT) throw new HttpError(413, 'too_large', 'A program may have at most 1 GB.'); yield c } }, createWriteStream(`${dir}/in/package`, { mode: 0o644 }))
  } catch (e) { req.resume(); return fail(e instanceof HttpError ? e.status : 400, 'upload', e instanceof HttpError ? e.message : 'The upload broke off. Try again.') }
  if (!n) return fail(400, 'empty', 'That file is empty.')
  return unpack(upload, dir, fail)
}

/** Unpacks `${dir}/in/package` in a sandbox without a network and says what it holds. */
async function unpack(upload: string, dir: string, fail: (status: number, code: string, message: string) => Promise<never>): Promise<{ upload: string; found: Found; suggestion: { name: string; description: string; command: string; icon: string } }> {
  const { chmod } = await import('node:fs/promises'); await chmod(`${dir}/out`, 0o777)
  const box = await docker.createContainer({ Image: config.computerImage, Entrypoint: ['sh', '-c', UNPACK], Cmd: [], User: '65534:65534', WorkingDir: '/out', Env: ['HOME=/tmp'], Labels: { 'dsh-platform.role': 'helper' },
    HostConfig: { Runtime: config.userRuntime || undefined, Binds: [`${dir}/in:/in:ro`, `${dir}/out:/out`], Tmpfs: { '/tmp': 'mode=1777,size=3g,exec' }, NetworkMode: 'none', Memory: 4 * 1024 ** 3, PidsLimit: 256, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges'], ReadonlyRootfs: true } })
  let code = 1, out = ''
  try {
    await box.start()
    let late: ReturnType<typeof setTimeout>
    code = await Promise.race([box.wait().then((r: any) => r.StatusCode as number), new Promise<number>((ok) => { late = setTimeout(() => ok(124), 300_000) })]).finally(() => clearTimeout(late))
    const buf = (await box.logs({ stdout: true, stderr: false })) as unknown as Buffer
    for (let i = 0; i + 8 <= buf.length;) { const len = buf.readUInt32BE(i + 4); out += buf.subarray(i + 8, i + 8 + len).toString('utf8'); i += 8 + len }
  } finally { await box.remove({ force: true }).catch(() => {}) }
  if (code !== 0) return fail(400, 'bad_package', code === 3 ? 'This kind of file cannot be unpacked. Use .deb, .AppImage, .tar.gz, .tar.xz or .zip, made for Linux on Intel or AMD (x86_64).' : 'The package could not be unpacked. It may be damaged, or made for another system.')
  const found = JSON.parse(out.trim().split('\n').at(-1)!) as Found
  await rm(`${dir}/in`, { recursive: true, force: true })
  if (!found.commands.length) return fail(400, 'no_program', 'There is no program for Linux in this package.')
  const d = found.desktop.find((x) => x.name) ?? null, base = d?.exec.split('/').at(-1) ?? ''
  const command = found.commands.find((c) => c.split('/').at(-1) === base) ?? found.commands.find((c) => c === 'AppRun') ?? found.commands[0]!
  const icon = [...found.icons].filter((i) => d?.icon && i.split('/').at(-1)!.startsWith(d.icon)).sort((a, b) => rank(b) - rank(a))[0] ?? found.icons.find((i) => /(128|256)/u.test(i)) ?? ''
  return { upload, found, suggestion: { name: (d?.name ?? command.split('/').at(-1)!).slice(0, 60), description: (d?.comment ?? '').slice(0, 200), command, icon } }
}
const rank = (p: string) => (/128x128|256x256/u.test(p) ? 3 : p.endsWith('.svg') ? 2 : 1)

export async function installProgram(by: string, b: { upload: string; id: string; name: string; description: string; command: string; icon: string }): Promise<void> {
  const from = `${PROGRAMS_DIR}/.new-${b.upload}/out/p`, to = `${PROGRAMS_DIR}/${b.id}`
  const inside = async (p: string) => { const s = await stat(`${from}/${p}`).catch(() => null); if (!s?.isFile() || p.split('/').includes('..') || p.startsWith('/')) throw new HttpError(400, 'bad_path', 'Choose a file of the package.') }
  if (!(await stat(from).catch(() => null))) throw new HttpError(410, 'gone', 'The upload is gone. Send the file again.')
  await inside(b.command); if (b.icon) await inside(b.icon)
  if ((await q('SELECT 1 FROM programs WHERE id = $1', [b.id])).length) {
    // A newer version takes the place of the old one; computers that are on keep what they have open.
    await rename(to, `${PROGRAMS_DIR}/.old-${randomUUID()}`).catch(() => {})
  }
  await rename(from, to)
  const size = (await sizeOf(to))
  await q(`INSERT INTO programs(id, name, description, command, icon, size, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT (id) DO UPDATE SET name = $2, description = $3, command = $4, icon = $5, size = $6, uploaded_by = $7, created_at = now(), enabled = true`, [b.id, b.name, b.description, b.command, b.icon, size, by])
  await writeIndex(); await tidyPrograms()
}
async function sizeOf(dir: string): Promise<number> {
  let n = 0
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) if (e.isFile()) n += (await stat(`${e.parentPath}/${e.name}`).catch(() => null))?.size ?? 0
  return n
}
export async function removeProgram(id: string): Promise<void> { await q('DELETE FROM programs WHERE id = $1', [id]); await writeIndex(); await rm(`${PROGRAMS_DIR}/${id}`, { recursive: true, force: true }) }
/** Uploads nobody finished, and versions that were replaced. */
export async function tidyPrograms(): Promise<void> {
  for (const n of await readdir(PROGRAMS_DIR).catch(() => [])) {
    if (!/^\.(new|old|bin|index|settings)-/u.test(n)) continue
    const s = await stat(`${PROGRAMS_DIR}/${n}`).catch(() => null)
    if (n.startsWith('.old-') || (s && Date.now() - s.mtimeMs > 6 * 3_600_000)) await rm(`${PROGRAMS_DIR}/${n}`, { recursive: true, force: true })
  }
}


// ---- programs from the catalog: fetched from the maker's site, checked, unpacked like an upload ----
export interface Job { id: string; state: 'fetching' | 'unpacking' | 'done' | 'failed'; got: number; total: number; version: string; error: string; at: number }
const jobs = new Map<string, Job>()
export const catalogJobs = () => [...jobs.values()].filter((j) => j.state === 'fetching' || j.state === 'unpacking' || Date.now() - j.at < 10 * 60_000)

/** Starts installing a catalog program; answers at once, and the work goes on. */
export function installFromCatalog(id: string, by: string): Job {
  const running = jobs.get(id)
  if (running && (running.state === 'fetching' || running.state === 'unpacking')) return running
  const job: Job = { id, state: 'fetching', got: 0, total: 0, version: '', error: '', at: Date.now() }
  jobs.set(id, job)
  void (async () => {
    const { programById } = await import('./program-catalog.ts')
    const { safeFetch } = await import('./connections.ts')
    const { createHash } = await import('node:crypto')
    const p = programById(id)
    if (!p) throw new Error('Unknown program.')
    if (!config.computerImage) throw new Error('Teammate computers are not installed on this platform.')
    const r = await p.resolve()
    job.version = r.version
    const upload = randomUUID(), dir = `${PROGRAMS_DIR}/.new-${upload}`
    await mkdir(`${dir}/in`, { recursive: true, mode: 0o755 }); await mkdir(`${dir}/out`, { mode: 0o777 })
    const fail = async (_s: number, _c: string, message: string): Promise<never> => { await rm(dir, { recursive: true, force: true }); throw new Error(message) }
    const res = await safeFetch(r.url, { signal: AbortSignal.timeout(30 * 60_000) })
    if (!res.ok || !res.body) return fail(502, 'download', `The download answered ${res.status}.`)
    job.total = Number(res.headers.get('content-length') ?? 0)
    const hash = createHash('sha256')
    try {
      await pipeline(res.body as any, async function* (src: AsyncIterable<Uint8Array>) { for await (const c of src) { job.got += c.length; if (job.got > LIMIT) throw new Error('A program may have at most 1 GB.'); hash.update(c); yield c } }, createWriteStream(`${dir}/in/package`))
    } catch (e: any) { return fail(502, 'download', `The download broke off: ${String(e?.message ?? e).slice(0, 120)}`) }
    // Installed only if it is exactly the file the maker published.
    if (hash.digest('hex') !== r.sha256) return fail(502, 'checksum', 'The downloaded file does not match the checksum its maker publishes, so it was not installed.')
    job.state = 'unpacking'
    const got = await unpack(upload, dir, fail)
    // A program's own name beats a helper found first (Thunderbird ships an updater beside it).
    const own = got.found.commands.find((c) => c.split('/').at(-1)!.toLowerCase() === p.id)
    const command = got.suggestion.command.split('/').at(-1)!.toLowerCase() === p.id || !own ? got.suggestion.command : own
    await installProgram(by, { upload: got.upload, id: p.id, name: p.name, description: p.description, command, icon: got.suggestion.icon })
    await q('UPDATE programs SET version = $2, catalog = true WHERE id = $1', [p.id, r.version])
    job.state = 'done'; job.at = Date.now()
    const { syncWorkspaces } = await import('./agents.ts')
    await syncWorkspaces((await q("SELECT DISTINCT user_id FROM agents WHERE status = 'active'")).map((x) => x.user_id))
  })().catch((e: any) => { job.state = 'failed'; job.error = String(e?.message ?? e).slice(0, 300); job.at = Date.now() })
  return job
}

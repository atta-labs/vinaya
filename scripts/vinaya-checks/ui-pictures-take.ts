#!/usr/bin/env bun
/**
 * Takes, or accepts, the pictures `atta-labs/ui-pictures` asks of a vibe ship.
 *
 *   bun scripts/vinaya-checks/ui-pictures-take.ts <address>...   four pictures of each address of a local server
 *   bun scripts/vinaya-checks/ui-pictures-take.ts                the addresses this branch took last, again
 *   bun scripts/vinaya-checks/ui-pictures-take.ts --screen "<name>" --light-phone <file> --light-desktop <file>
 *       --dark-phone <file> --dark-desktop <file>                 four pictures you took yourself
 *
 * The server must run from this worktree. The pictures stay in git's shared
 * folder, and folders older than fourteen days are removed on each run.
 * `CHROME` names the browser when it is not where this looks.
 */

import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { constants as osConstants, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  allRecords,
  git,
  HAND_OVER_COMMAND,
  type InterfaceState,
  interfaceState,
  LOOK_LIST,
  pictureStore,
  readRecord,
  repositoryTop,
  type Screen,
  type Shot,
  SHOTS,
  TAKE_COMMAND
} from './ui-pictures'

const COOKIES = ['vinaya-brain-color-scheme', 'vinaya-color-scheme']
const SIZES = {
  phone: { width: 390, height: 844, scale: 2, touch: true },
  desktop: { width: 1440, height: 900, scale: 1, touch: false }
}
const HIGHEST = 8000
const KEPT_MS = 14 * 24 * 60 * 60 * 1000

export type Visit = {
  url: string
  scheme: 'light' | 'dark'
  width: number
  height: number
  scale: number
  touch: boolean
}
/**
 * What the browser saw: the page's status, the address it ended at, its root's `data-theme`, whether it was still
 * loading, and the picture.
 */
export type Pictured = { status: number; url: string; theme: string | null; busy: boolean; png: Uint8Array }
export type Browser = { picture: (visit: Visit) => Promise<Pictured>; close: () => Promise<void> }

export type TakeDeps = {
  cwd: string
  openBrowser: () => Promise<Browser>
  /** The working folder of each process listening on `port`, or `null` when `lsof` is missing. */
  listenerFolders: (port: number) => string[] | null
  out: (line: string) => void
  now: () => number
}

class Refusal extends Error {}

type Request =
  | { kind: 'addresses'; addresses: string[] }
  | { kind: 'hand-over'; screen: string; files: Record<Shot, string> }

function parse(argv: readonly string[]): Request {
  if (!argv.some((arg) => arg.startsWith('--'))) return { kind: 'addresses', addresses: [...argv] }
  const flags = new Map<string, string>()
  const known = ['screen', ...SHOTS].map((name) => `--${name}`)
  for (let i = 0; i < argv.length; i += 2) {
    const [flag = '', value] = [argv[i], argv[i + 1]]
    if (!known.includes(flag) || !value || value.startsWith('--')) {
      throw new Refusal(`Unreadable argument "${flag}". The hand-over form is: ${HAND_OVER_COMMAND}`)
    }
    flags.set(flag.slice(2), value)
  }
  const absent = ['screen', ...SHOTS].filter((name) => !flags.get(name))
  if (absent.length > 0) {
    throw new Refusal(`Missing ${absent.map((name) => `--${name}`).join(', ')}. All four pictures are required.`)
  }
  return {
    kind: 'hand-over',
    screen: flags.get('screen') as string,
    files: Object.fromEntries(SHOTS.map((shot) => [shot, flags.get(shot) as string])) as Record<Shot, string>
  }
}

function localAddress(text: string): URL {
  let url: URL | null = null
  try {
    url = new URL(text)
  } catch {
    // refused below
  }
  if (url?.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname)) {
    throw new Refusal(`${text}: only http addresses on localhost or 127.0.0.1 are pictured.`)
  }
  return url
}

const within = (folder: string, root: string) => folder === root || folder.startsWith(`${root}/`)

function real(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

function requireServerOfThisWorktree(deps: TakeDeps, top: string, url: URL): void {
  const folders = deps.listenerFolders(Number(url.port || 80))
  if (folders === null) {
    deps.out(`lsof is missing, so the folder of the server at ${url.host} could not be checked.`)
    return
  }
  if (folders.length === 0) throw new Refusal(`${url.href}: no process you can see listens there; start the server.`)
  const here = real(top)
  const nested = git(top, ['worktree', 'list', '--porcelain', '-z'])
    .split('\0')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => real(line.slice('worktree '.length)))
    .filter((path) => path !== here && within(path, here))
  for (const folder of folders.map(real)) {
    if (!within(folder, here) || nested.some((other) => within(folder, other))) {
      throw new Refusal(`${url.href}: its server runs from ${folder || 'an unreadable folder'}, not from ${here}.`)
    }
  }
}

const samePlace = (url: URL) => `${url.origin}${url.pathname.replace(/(?<=.)\/$/, '')}`

type Taken = { screen: string; address?: string; pictures: Record<Shot, { bytes: Uint8Array; extension: string }> }

async function takeAddresses(deps: TakeDeps, urls: readonly URL[]): Promise<Taken[]> {
  const browser = await deps.openBrowser()
  const taken: Taken[] = []
  const handOver = `For a screen this cannot reach, hand the pictures over: ${HAND_OVER_COMMAND}`
  try {
    for (const url of urls) {
      const pictures = {} as Taken['pictures']
      for (const shot of SHOTS) {
        const [scheme, size] = shot.split('-') as ['light' | 'dark', keyof typeof SIZES]
        let seen: Pictured
        try {
          seen = await browser.picture({ url: url.href, scheme, ...SIZES[size] })
        } catch (error) {
          throw new Refusal(`${url.href}: the page did not answer: ${(error as Error).message}`)
        }
        if (seen.status < 200 || seen.status >= 300) {
          throw new Refusal(`${url.href}: the page answered ${seen.status}. ${handOver}`)
        }
        if (samePlace(new URL(seen.url)) !== samePlace(url)) {
          throw new Refusal(`${url.href}: the page leads elsewhere, to ${seen.url}. ${handOver}`)
        }
        if (seen.theme !== scheme) {
          throw new Refusal(
            `${url.href}: asked for the ${scheme} scheme, the page's data-theme is ${seen.theme ?? 'absent'}. ${handOver}`
          )
        }
        if (seen.busy) {
          throw new Refusal(
            `${url.href}: the page still shows that it is loading (an element marked aria-busy="true"), so its data may be missing. ${handOver}`
          )
        }
        pictures[shot] = { bytes: seen.png, extension: 'png' }
      }
      taken.push({ screen: `${url.host}${url.pathname}${url.search}`, address: url.href, pictures })
    }
  } finally {
    await browser.close()
  }
  return taken
}

/** The kind of a picture by its first bytes, or `null`. */
export function pictureKind(bytes: Uint8Array): 'png' | 'jpg' | 'webp' | null {
  const starts = (at: number, expected: number[]) => expected.every((byte, i) => bytes[at + i] === byte)
  if (starts(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png'
  if (starts(0, [0xff, 0xd8, 0xff])) return 'jpg'
  if (starts(0, [0x52, 0x49, 0x46, 0x46]) && starts(8, [0x57, 0x45, 0x42, 0x50])) return 'webp'
  return null
}

function handedOver(deps: TakeDeps, top: string, state: InterfaceState, screen: string, files: Record<Shot, string>) {
  const newest = Math.max(
    0,
    ...state.files.filter((file) => file.hash !== null).map((file) => statSync(join(top, file.path)).mtimeMs)
  )
  const seen = new Map<string, string>()
  const pictures = {} as Taken['pictures']
  for (const shot of SHOTS) {
    const path = resolve(deps.cwd, files[shot])
    let bytes: Buffer
    let modified: number
    try {
      bytes = readFileSync(path)
      modified = statSync(path).mtimeMs
    } catch {
      throw new Refusal(`--${shot}: ${path} cannot be read.`)
    }
    const extension = pictureKind(bytes)
    if (extension === null) throw new Refusal(`--${shot}: ${path} is not a png, jpg or webp picture.`)
    if (modified <= newest) {
      throw new Refusal(`--${shot}: ${path} is older than the newest changed interface file; take it again.`)
    }
    const digest = createHash('sha256').update(bytes).digest('hex')
    const twin = seen.get(digest)
    if (twin) throw new Refusal(`--${shot}: ${path} has the same content as --${twin}.`)
    seen.set(digest, shot)
    pictures[shot] = { bytes, extension }
  }
  return [{ screen, pictures }] satisfies Taken[]
}

function prune(store: string, now: number): void {
  if (!existsSync(store)) return
  for (const name of readdirSync(store)) {
    const folder = join(store, name)
    if (now - statSync(folder).mtimeMs > KEPT_MS) rmSync(folder, { recursive: true, force: true })
  }
}

/** The addresses the newest record of `branch` that took any by address holds. */
function earlierAddresses(store: string, branch: string | null): string[] {
  const newest = allRecords(store)
    .filter((record) => record.branch === branch && record.screens.some((screen) => screen.address))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
  return newest?.screens.flatMap((screen) => screen.address ?? []) ?? []
}

function save(folder: string, branch: string | null, now: number, taken: readonly Taken[]): string[] {
  mkdirSync(folder, { recursive: true })
  const screens = new Map<string, Screen>((readRecord(folder)?.screens ?? []).map((screen) => [screen.name, screen]))
  const written: string[] = []
  for (const { screen, address, pictures } of taken) {
    const slug = screen.replace(/[^a-zA-Z0-9]+/g, '-').slice(0, 60)
    const id = createHash('sha256').update(screen).digest('hex').slice(0, 8)
    const files = {} as Record<Shot, string>
    for (const shot of SHOTS) {
      files[shot] = `${slug}-${id}-${shot}.${pictures[shot].extension}`
      writeFileSync(join(folder, files[shot]), pictures[shot].bytes)
      written.push(join(folder, files[shot]))
    }
    screens.set(screen, { name: screen, ...(address ? { address } : {}), files })
  }
  const record = { branch, updatedAt: new Date(now).toISOString(), screens: [...screens.values()] }
  const part = join(folder, '.record.json.part')
  writeFileSync(part, `${JSON.stringify(record, null, 2)}\n`)
  renameSync(part, join(folder, 'record.json'))
  return written
}

async function take(argv: readonly string[], deps: TakeDeps): Promise<void> {
  const request = parse(argv)
  const top = repositoryTop(deps.cwd)
  const store = pictureStore(top)
  let branch: string | null = null
  try {
    branch = git(top, ['symbolic-ref', '--short', '-q', 'HEAD']).trim()
  } catch {
    // a detached checkout has no branch
  }
  const addresses = request.kind === 'addresses' ? request.addresses : []
  if (request.kind === 'addresses' && addresses.length === 0) addresses.push(...earlierAddresses(store, branch))
  prune(store, deps.now())

  const state = interfaceState(top)
  if (state.files.length === 0) {
    deps.out('No interface file differs from the default branch: the check asks for no pictures.')
    return
  }

  let taken: Taken[]
  if (request.kind === 'hand-over') taken = handedOver(deps, top, state, request.screen, request.files)
  else {
    if (addresses.length === 0) {
      throw new Refusal(`This branch took no screen by address yet. Name one: ${TAKE_COMMAND}`)
    }
    const urls = addresses.map(localAddress)
    for (const url of urls) requireServerOfThisWorktree(deps, top, url)
    taken = await takeAddresses(deps, urls)
  }

  if (interfaceState(top).fingerprint !== state.fingerprint) {
    throw new Refusal('An interface file changed while the pictures were taken; nothing was kept. Run again.')
  }
  const written = save(join(store, state.fingerprint), branch, deps.now(), taken)

  deps.out('Changed interface files:')
  for (const file of state.files) deps.out(`  ${file.path}${file.hash === null ? ' (deleted)' : ''}`)
  deps.out('Pictures:')
  for (const path of written) deps.out(`  ${path}`)
  deps.out(
    `Look at each. They do not show the keyboard, reduced motion, or states such as empty or failed: see ${LOOK_LIST}.`
  )
}

/** Runs the command and returns its exit status. */
export async function runTake(argv: readonly string[], deps: TakeDeps): Promise<number> {
  try {
    await take(argv, deps)
    return 0
  } catch (error) {
    deps.out(error instanceof Refusal ? `Refused. ${error.message}` : `Failed: ${(error as Error).message}`)
    return 1
  }
}

export function lsofFolders(port: number): string[] | null {
  const lsof = (args: string[]) => spawnSync('lsof', args, { encoding: 'utf8' })
  const listening = lsof(['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'])
  if ((listening.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return null
  const values = (out: string | null, field: string) =>
    (out ?? '')
      .split('\n')
      .filter((line) => line.startsWith(field))
      .map((line) => line.slice(1))
  return values(listening.stdout, 'p').map(
    (pid) => values(lsof(['-a', '-p', pid, '-d', 'cwd', '-Fn']).stdout, 'n')[0] ?? ''
  )
}

function chromeProgram(): string {
  const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  if (process.env.CHROME) return process.env.CHROME
  if (existsSync(mac)) return mac
  return Bun.which('google-chrome') ?? Bun.which('chromium') ?? 'google-chrome'
}

type Message = {
  id?: number
  method?: string
  params?: { type?: string; frameId?: string; response?: { status: number } }
  result?: Record<string, unknown>
  error?: { message: string }
}

const SCROLL = `(async () => {
  const wait = (ms) => new Promise((done) => setTimeout(done, ms))
  await document.fonts.ready
  for (let y = 0; y < Math.min(document.documentElement.scrollHeight, ${HIGHEST}); y += innerHeight) {
    scrollTo({ top: y, behavior: 'instant' })
    await wait(150)
  }
  scrollTo({ top: 0, behavior: 'instant' })
  await wait(600)
})()`

// `checkVisibility` takes no options: the shared loading element starts transparent, and it counts from the start.
const BUSY = `[...document.querySelectorAll('[aria-busy="true"]')].some((element) => element.checkVisibility())`
const BUSY_LIMIT_MS = 60_000
const LOOK_EVERY_MS = 250
/** One free look is not enough: a page can end one read and start the next a moment later. */
const FREE_LOOKS = 3

export type Clock = { now: () => number; sleep: (ms: number) => Promise<unknown> }

/**
 * Waits until three looks in a row find the page free, and returns `false`; returns `true` when the page is busy
 * after `limit`. It watches the busy mark alone, since a page that updates by itself never goes quiet.
 */
export async function waitWhileBusy(look: () => Promise<boolean>, clock: Clock, limit: number): Promise<boolean> {
  const until = clock.now() + limit
  let free = 0
  for (;;) {
    const busy = await look()
    free = busy ? 0 : free + 1
    if (free === FREE_LOOKS) return false
    if (busy && clock.now() >= until) return true
    await clock.sleep(LOOK_EVERY_MS)
  }
}

/** A headless Chrome of its own, told what to do over its debugging port. */
export async function openChrome(busyLimit = BUSY_LIMIT_MS): Promise<Browser> {
  const program = chromeProgram()
  const profile = mkdtempSync(join(tmpdir(), 'vinaya-pictures-chrome-'))
  const child = spawn(
    program,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank'
    ],
    { stdio: ['ignore', 'ignore', 'pipe'], detached: true }
  )
  let wrote = ''
  child.stderr?.on('data', (chunk) => {
    wrote = `${wrote}${chunk}`.slice(-4000)
  })
  let ended = false
  const exited = new Promise<void>((done) => {
    const end = () => {
      ended = true
      done()
    }
    child.once('exit', end)
    child.once('error', (error) => {
      wrote = `${wrote}${error.message}`
      end()
    })
  })
  // The whole process group, so the browser's helpers go with it.
  const kill = (signal: NodeJS.Signals) => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, signal)
    } catch {
      // already gone
    }
  }
  const discard = () => rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  const abandon = () => {
    kill('SIGKILL')
    discard()
  }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  const interrupted = (signal: NodeJS.Signals) => {
    abandon()
    process.exit(128 + (osConstants.signals[signal] ?? 0))
  }
  for (const signal of signals) process.on(signal, interrupted)
  process.on('exit', abandon)
  let socket: WebSocket | null = null
  const close = async () => {
    socket?.close()
    kill('SIGTERM')
    // A timer that is cleared, so the command does not stay alive after the browser has gone.
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      exited,
      new Promise((done) => {
        timer = setTimeout(done, 5000)
      })
    ])
    clearTimeout(timer)
    kill('SIGKILL')
    child.stderr?.destroy()
    discard()
    for (const signal of signals) process.removeListener(signal, interrupted)
    process.removeListener('exit', abandon)
  }

  try {
    const portFile = join(profile, 'DevToolsActivePort')
    const deadline = Date.now() + 30_000
    let address: string | undefined
    while (!address && !ended && Date.now() < deadline) {
      await Bun.sleep(100)
      if (!existsSync(portFile)) continue
      const port = readFileSync(portFile, 'utf8').split('\n')[0]
      const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then(
        (answer) => answer.json() as Promise<{ type: string; webSocketDebuggerUrl: string }[]>,
        () => []
      )
      address = pages.find((page) => page.type === 'page')?.webSocketDebuggerUrl
    }
    if (!address) throw new Error(`no browser at ${program}. Set CHROME to one. It wrote:\n${wrote}`)

    const opened = new WebSocket(address)
    socket = opened
    await new Promise<void>((done, fail) => {
      opened.addEventListener('open', () => done(), { once: true })
      opened.addEventListener('error', () => fail(new Error('the browser refused the connection')), { once: true })
    })
    const waiting = new Map<number, (message: Message) => void>()
    let documents: { frameId?: string; status: number }[] = []
    opened.addEventListener('message', ({ data }) => {
      const message = JSON.parse(String(data)) as Message
      if (message.id !== undefined) waiting.get(message.id)?.(message)
      const { type, frameId, response } = message.params ?? {}
      if (message.method === 'Network.responseReceived' && type === 'Document' && response) {
        documents.push({ frameId, status: response.status })
      }
    })
    let id = 0
    const send = (method: string, params: object = {}) =>
      new Promise<Record<string, unknown>>((done, fail) => {
        const mine = ++id
        const timer = setTimeout(() => fail(new Error(`the browser gave no answer to ${method}`)), 60_000)
        waiting.set(mine, (message) => {
          clearTimeout(timer)
          waiting.delete(mine)
          if (message.error) fail(new Error(`${method}: ${message.error.message}`))
          else done(message.result ?? {})
        })
        opened.send(JSON.stringify({ id: mine, method, params }))
      })
    const evaluate = async (expression: string) => {
      const answer = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (answer.exceptionDetails) throw new Error('a script failed on the page')
      return (answer.result as { value?: unknown }).value
    }
    await send('Page.enable')
    await send('Network.enable')

    const picture = async ({ url, scheme, width, height, scale, touch }: Visit): Promise<Pictured> => {
      await send('Page.navigate', { url: 'about:blank' })
      await send('Network.clearBrowserCookies')
      for (const name of COOKIES) await send('Network.setCookie', { name, value: scheme, url })
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] })
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: touch })
      await send('Emulation.setTouchEmulationEnabled', { enabled: touch, ...(touch ? { maxTouchPoints: 5 } : {}) })
      documents = []
      const navigation = await send('Page.navigate', { url })
      if (navigation.errorText) throw new Error(String(navigation.errorText))
      const status = () => documents.findLast((one) => one.frameId === navigation.frameId)?.status
      const until = Date.now() + 30_000
      for (;;) {
        const loaded = await evaluate(`location.href !== 'about:blank' && document.readyState === 'complete'`).catch(
          () => false
        )
        if (loaded && status() !== undefined) break
        if (Date.now() > until) throw new Error('the page did not finish loading in 30 seconds')
        await Bun.sleep(250)
      }
      const look = async () => (await evaluate(BUSY)) === true
      // Before the scroll, because the page grows when its data arrives.
      const clock = { now: () => Date.now(), sleep: (ms: number) => Bun.sleep(ms) }
      const gaveUp = await waitWhileBusy(look, clock, busyLimit)
      await evaluate(SCROLL)
      const at = (await evaluate('location.href')) as string
      const theme = (await evaluate('document.documentElement.dataset.theme ?? null')) as string | null
      const metrics = await send('Page.getLayoutMetrics')
      const content = (metrics.cssContentSize as { height: number }).height
      // Scrolling can start another read, so one more look right before the picture.
      const busy = gaveUp || (await look())
      const shot = await send('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width, height: Math.min(HIGHEST, Math.max(height, Math.ceil(content))), scale: 1 }
      })
      return { status: status() as number, url: at, theme, busy, png: Buffer.from(String(shot.data), 'base64') }
    }
    return { picture, close }
  } catch (error) {
    await close()
    throw error
  }
}

if (import.meta.main) {
  process.exitCode = await runTake(process.argv.slice(2), {
    cwd: process.cwd(),
    openBrowser: () => openChrome(),
    listenerFolders: lsofFolders,
    out: (line) => console.log(line),
    now: () => Date.now()
  })
}

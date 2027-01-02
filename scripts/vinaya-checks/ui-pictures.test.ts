import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { HAND_OVER_COMMAND, interfaceState, isInterfaceFile, pictureStore, type Shot, SHOTS } from './ui-pictures'
import {
  openChrome,
  pictureKind,
  type Browser,
  type Pictured,
  runTake,
  type TakeDeps,
  type Visit,
  waitWhileBusy
} from './ui-pictures-take'

const CHECK = join(import.meta.dir, 'ui-pictures.ts')
const REPO_ROOT = join(import.meta.dir, '..', '..')
const SCREEN = 'apps/vinaya-portal/src/app/(site)/[slug]/page.tsx'
const ADDRESS = 'http://localhost:3107/harness'
const DAY = 24 * 60 * 60 * 1000

const roots: string[] = []
const savedEnv: Record<string, string | undefined> = {}

beforeAll(() => {
  const dir = scratch()
  writeFileSync(join(dir, 'config'), '[user]\n\tname = Test\n\temail = test@example.com\n')
  const set = { GIT_CONFIG_GLOBAL: join(dir, 'config'), GIT_CONFIG_NOSYSTEM: '1', BASE_SHA: '' }
  for (const [key, value] of Object.entries(set)) {
    savedEnv[key] = process.env[key]
    process.env[key] = value
  }
})
afterAll(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function scratch(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ui-pictures-')))
  roots.push(root)
  return root
}

function git(root: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function write(root: string, file: string, body: string | Uint8Array): void {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), body)
}

function commit(root: string, message: string): void {
  git(root, 'add', '-A')
  git(root, 'commit', '--allow-empty', '-qm', message)
}

/** A repository with `main` and a branch whose one commit changes a screen. */
function repo(): string {
  const root = scratch()
  git(root, 'init', '-q', '-b', 'main')
  write(root, SCREEN, 'export const page = 1\n')
  commit(root, 'base')
  git(root, 'checkout', '-qb', 'feature')
  write(root, SCREEN, 'export const page = 2\n')
  commit(root, 'Feat(site): change the screen')
  return root
}

/** The check as the runner starts it. */
function check(root: string, signal: string | null = '1') {
  const env: NodeJS.ProcessEnv = { ...process.env, VINAYA_VIBE_SHIP: signal ?? undefined }
  if (signal === null) delete env.VINAYA_VIBE_SHIP
  const result = spawnSync('bun', [CHECK], { cwd: root, encoding: 'utf8', env })
  const message = result.stderr ? (JSON.parse(result.stderr.trim()) as { message: string }).message : ''
  return { status: result.status, message }
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const png = (tail: string) => Buffer.concat([Buffer.from(PNG), Buffer.from(tail)])

type Seen = (visit: Visit) => Partial<Pictured>

function stand(root: string, seen: Seen = () => ({}), extra: Partial<TakeDeps> = {}) {
  const lines: string[] = []
  const visits: Visit[] = []
  let closed = 0
  const browser: Browser = {
    picture: async (visit) => {
      visits.push(visit)
      return {
        status: 200,
        url: visit.url,
        theme: visit.scheme,
        busy: false,
        png: png(`${visit.url} ${visit.scheme} ${visit.width}`),
        ...seen(visit)
      }
    },
    close: async () => {
      closed += 1
    }
  }
  const deps: TakeDeps = {
    cwd: root,
    openBrowser: async () => browser,
    listenerFolders: () => [join(root, 'apps/vinaya-portal')],
    out: (line) => lines.push(line),
    now: () => Date.now(),
    ...extra
  }
  return { deps, lines, visits, closed: () => closed, text: () => lines.join('\n') }
}

const store = (root: string) => pictureStore(root)
const folder = (root: string) => join(store(root), interfaceState(root).fingerprint)

/** Four picture files outside the repository, newer than the changed files. */
function handOver(root: string, bodies: Partial<Record<Shot, Uint8Array>> = {}, age = 60_000) {
  const dir = scratch()
  const args = ['--screen', 'the sign-in dialog']
  const paths = {} as Record<Shot, string>
  for (const shot of SHOTS) {
    paths[shot] = join(dir, `${shot}.png`)
    writeFileSync(paths[shot], bodies[shot] ?? png(shot))
    const time = new Date(Date.now() + age)
    utimesSync(paths[shot], time, time)
    args.push(`--${shot}`, paths[shot])
  }
  return { args, paths, root }
}

describe('what counts as interface', () => {
  test('keeps the screens and their assets, and leaves out tests, fixtures, text and server code', () => {
    for (const path of [
      SCREEN,
      'apps/vinaya-brain/src/ui/styles/site.css',
      'apps/vinaya-portal/public/hero.webp',
      'packages/ui/src/lib/math.ts'
    ]) {
      expect(isInterfaceFile(path)).toBe(true)
    }
    for (const path of [
      'apps/vinaya-portal/src/app/api/route.ts',
      'apps/vinaya-portal/src/content/page.md',
      'apps/vinaya-portal/src/app/page.test.tsx',
      'apps/vinaya-portal/src/process/fixtures/a.svg',
      'apps/vinaya-brain/src/testing/render.tsx',
      'apps/vinaya-portal/scripts/x.js',
      'packages/cms/src/a.tsx'
    ]) {
      expect(isInterfaceFile(path)).toBe(false)
    }
  })
})

describe('the check', () => {
  test('refuses a changed screen with no pictures and with three of four, and passes with four', async () => {
    const root = repo()
    const none = check(root)
    expect(none.status).toBe(1)
    expect(none.message).toContain(SCREEN)
    expect(none.message).toContain('no screen has pictures')
    expect(none.message).toContain('bun scripts/vinaya-checks/ui-pictures-take.ts <address>...')
    expect(none.message).toContain('Look at it rendered')

    expect(await runTake([ADDRESS], stand(root).deps)).toBe(0)
    expect(check(root).status).toBe(0)
    const dark = readdirSync(folder(root)).find((name) => name.endsWith('dark-desktop.png')) as string
    rmSync(join(folder(root), dark))
    const three = check(root)
    expect(three.status).toBe(1)
    expect(three.message).toContain('lacks dark-desktop')

    writeFileSync(join(folder(root), dark), '')
    expect(check(root).status).toBe(1)
  })

  test('is silent without the signal, and passes a branch that changes no interface file', () => {
    const root = repo()
    expect(check(root, null).status).toBe(0)
    expect(check(root, '0').status).toBe(0)
    git(root, 'checkout', '-q', 'main')
    git(root, 'checkout', '-qb', 'docs')
    write(root, 'README.md', 'text\n')
    commit(root, 'Docs: text')
    expect(check(root).status).toBe(0)
  })

  test('counts an uncommitted, an untracked and a deleted interface file', () => {
    const root = repo()
    write(root, 'packages/ui/src/new.ts', 'export {}\n')
    rmSync(join(root, SCREEN))
    const { message } = check(root)
    expect(message).toContain('- packages/ui/src/new.ts')
    expect(message).toContain(`- ${SCREEN} (deleted)`)
  })

  test('pictures taken before the commit pass from a detached worktree of it, until a screen changes again', async () => {
    const root = repo()
    write(root, SCREEN, 'export const page = 3\n')
    expect(await runTake([ADDRESS], stand(root).deps)).toBe(0)
    commit(root, 'Feat(site): change it again')
    const throwaway = join(scratch(), 'checkout')
    git(root, 'worktree', 'add', '-q', '--detach', throwaway, 'HEAD')
    expect(check(throwaway).status).toBe(0)
    expect(git(root, 'status', '--porcelain')).toBe('')

    write(root, 'apps/vinaya-portal/src/app/page.test.tsx', 'test\n')
    commit(root, 'Test(site): a test')
    expect(check(root).status).toBe(0)
    write(root, SCREEN, 'export const page = 4\n')
    expect(check(root).status).toBe(1)
  })

  test('the written reason passes, an empty one is refused, and a later screen edit ends it', () => {
    const root = repo()
    commit(root, 'Docs: nothing to see\n\nUI-Pictures: none,')
    const empty = check(root)
    expect(empty.status).toBe(1)
    expect(empty.message).toContain('with no reason')

    commit(root, 'Refactor(site): rename\n\nUI-Pictures: none, only a name changed')
    expect(check(root).status).toBe(0)
    write(root, 'notes.md', 'later\n')
    commit(root, 'Docs: notes')
    expect(check(root).status).toBe(0)

    write(root, SCREEN, 'export const page = 9\n')
    commit(root, 'Feat(site): something to see')
    const later = check(root)
    expect(later.status).toBe(1)
    expect(later.message).toContain('no longer counts')
  })

  test('the registered entry, started by the check runner with the signal, refuses the branch', () => {
    const root = repo()
    const config = JSON.parse(readFileSync(join(REPO_ROOT, 'vinaya.config.json'), 'utf8')) as {
      checks: Record<string, unknown>
    }
    const name = 'atta-labs/ui-pictures'
    write(root, 'vinaya.config.json', JSON.stringify({ checks: { [name]: config.checks[name] } }))
    mkdirSync(join(root, 'scripts/vinaya-checks'), { recursive: true })
    symlinkSync(CHECK, join(root, 'scripts/vinaya-checks/ui-pictures.ts'))
    const runner = join(REPO_ROOT, 'harness/processes/vinaya-strict/checks/check.ts')
    const run = (env: NodeJS.ProcessEnv) =>
      spawnSync('bun', [runner, name], { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } })
    const refused = run({ VINAYA_VIBE_SHIP: '1' })
    expect(`${refused.stdout}${refused.stderr}`).toContain('no screen has its four pictures')
    expect(refused.status).toBe(1)
    expect(run({ VINAYA_VIBE_SHIP: '' }).status).toBe(0)
  }, 60_000)
})

describe('taking the pictures', () => {
  test('takes four of each address, prints every path and the changed files, and keeps them out of the worktree', async () => {
    const root = repo()
    const s = stand(root)
    expect(await runTake([ADDRESS], s.deps)).toBe(0)
    expect(s.visits.map((v) => [v.scheme, v.width, v.height, v.scale, v.touch])).toEqual([
      ['light', 390, 844, 2, true],
      ['light', 1440, 900, 1, false],
      ['dark', 390, 844, 2, true],
      ['dark', 1440, 900, 1, false]
    ])
    expect(s.closed()).toBe(1)
    const pictures = readdirSync(folder(root)).filter((name) => name.endsWith('.png'))
    expect(pictures).toHaveLength(4)
    for (const picture of pictures) expect(s.text()).toContain(join(folder(root), picture))
    expect(s.text()).toContain(SCREEN)
    expect(s.text()).toContain('reduced motion')
    expect(folder(root).startsWith(join(root, '.git', 'vinaya-pictures'))).toBe(true)
  })

  const refusals: [string, Seen, Partial<TakeDeps> | ((root: string) => Partial<TakeDeps>), string][] = [
    ['the server runs from another folder', () => ({}), { listenerFolders: () => ['/elsewhere'] }, 'not from'],
    [
      'the server runs from a worktree nested below',
      () => ({}),
      (root) => {
        const nested = join(root, '.worktrees', 'other')
        git(root, 'worktree', 'add', '-q', '--detach', nested, 'main')
        return { listenerFolders: () => [nested] }
      },
      'not from'
    ],
    ['nothing listens', () => ({}), { listenerFolders: () => [] }, 'no process you can see listens'],
    [
      'the page does not answer',
      () => {
        throw new Error('net::ERR_EMPTY_RESPONSE')
      },
      {},
      'did not answer'
    ],
    ['the page answers with an error', () => ({ status: 500 }), {}, 'answered 500'],
    ['the page leads elsewhere', () => ({ url: 'http://localhost:3107/sign-in' }), {}, 'leads elsewhere'],
    ['the page stays light', () => ({ theme: 'light' }), {}, 'data-theme is light']
  ]
  for (const [name, seen, extra, words] of refusals) {
    test(`refuses when ${name}, keeping nothing`, async () => {
      const root = repo()
      const s = stand(root, seen, typeof extra === 'function' ? extra(root) : extra)
      expect(await runTake([ADDRESS], s.deps)).toBe(1)
      expect(s.text()).toContain(words)
      expect(existsSync(folder(root))).toBe(false)
    })
  }

  test('refuses a page still busy at one of the four pictures, naming the hand-over form', async () => {
    const root = repo()
    const s = stand(root, (visit) => ({ busy: visit.scheme === 'dark' && visit.width === 390 }))
    expect(await runTake([ADDRESS], s.deps)).toBe(1)
    expect(s.text()).toContain('still shows that it is loading')
    expect(s.text()).toContain(HAND_OVER_COMMAND)
    expect(existsSync(folder(root))).toBe(false)
  })

  test('refuses an address that is not a local http one', async () => {
    const root = repo()
    for (const address of ['https://localhost:3107/', 'http://example.com/', 'harness']) {
      const s = stand(root)
      expect(await runTake([address], s.deps)).toBe(1)
      expect(s.text()).toContain('only http addresses on localhost or 127.0.0.1')
      expect(s.visits).toHaveLength(0)
    }
  })

  test('says so when lsof is missing, and goes on', async () => {
    const root = repo()
    const s = stand(root, () => ({}), { listenerFolders: () => null })
    expect(await runTake([ADDRESS], s.deps)).toBe(0)
    expect(s.text()).toContain('could not be checked')
  })

  test('refuses when an interface file changes while it works', async () => {
    const root = repo()
    const s = stand(root, () => {
      write(root, SCREEN, 'export const page = 7\n')
      return {}
    })
    expect(await runTake([ADDRESS], s.deps)).toBe(1)
    expect(s.text()).toContain('changed while the pictures were taken')
    expect(existsSync(store(root))).toBe(false)
  })

  test('with no address repeats the screens this branch took by address, and removes old folders', async () => {
    const root = repo()
    const first = stand(root)
    expect(await runTake([], first.deps)).toBe(1)
    expect(first.text()).toContain('took no screen by address yet')

    expect(await runTake([ADDRESS, 'http://127.0.0.1:3107/brain'], stand(root).deps)).toBe(0)
    const earlier = folder(root)
    const old = join(store(root), 'old')
    mkdirSync(old)
    const then = new Date(Date.now() - 15 * DAY)
    utimesSync(old, then, then)
    const recent = join(store(root), 'recent')
    mkdirSync(recent)

    write(root, SCREEN, 'export const page = 5\n')
    const again = stand(root)
    expect(await runTake([], again.deps)).toBe(0)
    expect([...new Set(again.visits.map((v) => v.url))]).toEqual([ADDRESS, 'http://127.0.0.1:3107/brain'])
    expect(existsSync(old)).toBe(false)
    expect(existsSync(recent)).toBe(true)
    expect(existsSync(earlier)).toBe(true)
    expect(check(root).status).toBe(0)
  })
})

describe('handed-over pictures', () => {
  test('four files pass the check and are copied', async () => {
    const root = repo()
    const { args } = handOver(root)
    const s = stand(root)
    expect(await runTake(args, s.deps)).toBe(0)
    expect(readdirSync(folder(root)).filter((name) => name.endsWith('.png'))).toHaveLength(4)
    expect(check(root).status).toBe(0)
  })

  test('a missing, old, repeated or non-picture file is refused', async () => {
    const root = repo()
    const refuses = async (args: string[], words: string) => {
      const s = stand(root)
      expect(await runTake(args, s.deps)).toBe(1)
      expect(s.text()).toContain(words)
      expect(existsSync(folder(root))).toBe(false)
    }
    await refuses(handOver(root).args.slice(0, -2), 'Missing --dark-desktop')
    const gone = handOver(root)
    rmSync(gone.paths['light-desktop'])
    await refuses(gone.args, 'cannot be read')
    await refuses(handOver(root, {}, -DAY).args, 'older than the newest changed interface file')
    await refuses(handOver(root, { 'dark-phone': png('light-phone') }).args, 'same content as --light-phone')
    await refuses(handOver(root, { 'dark-phone': Buffer.from('plain text') }).args, 'not a png, jpg or webp')
  })

  test('knows a png, a jpg and a webp by their first bytes', () => {
    expect(pictureKind(png('x'))).toBe('png')
    expect(pictureKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpg')
    expect(pictureKind(Buffer.from('RIFF1234WEBPVP8 '))).toBe('webp')
    expect(pictureKind(Buffer.from('RIFF1234WAVE'))).toBeNull()
  })
})

describe('waiting for the data', () => {
  /** Runs the wait over planted looks, the last one repeating, on a clock that only the sleeps move. */
  async function wait(looks: boolean[], limit = 60_000) {
    let time = 0
    let looked = 0
    const gaveUp = await waitWhileBusy(
      async () => looks[Math.min(looked++, looks.length - 1)] as boolean,
      {
        now: () => time,
        sleep: async (ms) => {
          time += ms
        }
      },
      limit
    )
    return { gaveUp, looked, time }
  }

  test('ends after three free looks, in less than a second', async () => {
    expect(await wait([false])).toEqual({ gaveUp: false, looked: 3, time: 500 })
  })

  test('goes on through a busy page, and counts three again when busy returns', async () => {
    expect(await wait([true, true, true, false])).toEqual({ gaveUp: false, looked: 6, time: 1250 })
    expect(await wait([true, false, false, true, false])).toEqual({ gaveUp: false, looked: 7, time: 1500 })
  })

  test('gives up on a page still busy after sixty seconds, and not on one freed just before', async () => {
    expect(await wait([true])).toEqual({ gaveUp: true, looked: 241, time: 60_000 })
    const freed = [...Array<boolean>(239).fill(true), false]
    expect(await wait(freed)).toEqual({ gaveUp: false, looked: 242, time: 60_250 })
  })
})

/** Serves one page, themed by the cookie, and runs the command on it with the real Chrome. */
async function takeWithChrome(body: string, busyLimit?: number) {
  const root = repo()
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) => {
      const scheme = /vinaya-color-scheme=(light|dark)/.exec(request.headers.get('cookie') ?? '')?.[1] ?? 'none'
      return new Response(`<!doctype html><html data-theme="${scheme}">${body}</html>`, {
        headers: { 'content-type': 'text/html' }
      })
    }
  })
  const s = stand(root, () => ({}), { openBrowser: () => openChrome(busyLimit), listenerFolders: () => [root] })
  try {
    const status = await runTake([`http://127.0.0.1:${server.port}/`], s.deps)
    return { root, status, text: s.text() }
  } finally {
    server.stop(true)
  }
}

/** The height in pixels of each picture kept: a png holds it at byte 20. */
const heights = (root: string) =>
  Object.fromEntries(
    SHOTS.map((shot) => {
      const name = readdirSync(folder(root)).find((file) => file.endsWith(`${shot}.png`)) as string
      return [shot, readFileSync(join(folder(root), name)).readUInt32BE(20)]
    })
  )

// Transparent, as the shared loading element is in its first moment.
const LOADING = '<div id="loading" aria-busy="true" style="opacity:0">loading</div>'

// A sandboxed Developer cannot start a browser, so the real one runs in CI alone.
test.skipIf(!process.env.CI)(
  'the real Chrome waits for the content that replaces a busy element, and pictures it',
  async () => {
    const script = `<script>setTimeout(() => {
      document.getElementById('loading').remove()
      document.body.insertAdjacentHTML('beforeend', '<div style="height:6000px">data</div>')
    }, 2000)</script>`
    const { root, status, text } = await takeWithChrome(`<body>${LOADING}${script}</body>`)
    if (status !== 0) console.error(text)
    expect(status).toBe(0)
    const tall = heights(root)
    // Two pixels per point on a phone, one on a desktop.
    expect([tall['light-phone'] >= 12_000, tall['dark-desktop'] >= 6000]).toEqual([true, true])
  },
  120_000
)

test.skipIf(!process.env.CI)(
  'the real Chrome refuses a page that never drops its busy element, keeping nothing',
  async () => {
    const { root, status, text } = await takeWithChrome(`<body>${LOADING}</body>`, 2000)
    expect(status).toBe(1)
    expect(text).toContain('still shows that it is loading')
    expect(text).toContain(HAND_OVER_COMMAND)
    expect(existsSync(folder(root))).toBe(false)
  },
  120_000
)

// A sandboxed Developer cannot start a browser, so the real one runs in CI alone.
test.skipIf(!process.env.CI)(
  'the real Chrome pictures a local page in both schemes, the scheme read from the cookie',
  async () => {
    const root = repo()
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: (request) => {
        const scheme = /vinaya-color-scheme=(light|dark)/.exec(request.headers.get('cookie') ?? '')?.[1] ?? 'none'
        return new Response(
          `<!doctype html><html data-theme="${scheme}"><body style="height:2000px">page</body></html>`,
          {
            headers: { 'content-type': 'text/html' }
          }
        )
      }
    })
    const s = stand(root, () => ({}), { openBrowser: openChrome, listenerFolders: () => [root] })
    try {
      const status = await runTake([`http://127.0.0.1:${server.port}/`], s.deps)
      if (status !== 0) console.error(s.text())
      expect(status).toBe(0)
    } finally {
      server.stop(true)
    }
    const pictures = readdirSync(folder(root)).filter((name) => name.endsWith('.png'))
    expect(pictures).toHaveLength(4)
    const phone = readFileSync(join(folder(root), pictures.find((n) => n.endsWith('light-phone.png')) as string))
    // A png holds its width and height at bytes 16 and 20: two pixels per point, the whole page.
    expect([phone.readUInt32BE(16), phone.readUInt32BE(20) >= 4000]).toEqual([780, true])
  },
  120_000
)

import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fetchIssueBodyAndComments } from '@harness/workflow/thinking/planner/tools/planner-operations'
import { resolveBriefHashForPr } from '@harness/workflow/loops/dev-review/bin/review-post'
import {
  FORGE_READ_CEILING_BYTES,
  ForgeReadOversizeError,
  type ForgeRunner,
  isForgeReadOversize,
  readIssueBody,
  readIssueComments,
  runBoundedAsync,
  timedGhRunner
} from '@harness/kernel/adapters/code-host/github/forge-read'
import { fetchIssueComments } from '@harness/workflow/tools/task-contract/dispatch-task'
import { fetchFrozenBrief, resolveIssueObjectives } from '@harness/workflow/loops/dev-review/driver/developer-dispatch'
import { fetchForgeIssueContext } from '@harness/workflow/tools/task-contract/forge/forge-write'

const COUNT = 250
const BODY_BYTES = 5 * 1024
// 250 comments of 5 KiB: 1.25 MiB of comment text, three REST pages.
const comments = Array.from({ length: COUNT }, (_, i) => ({
  body: `c${i}:`.padEnd(BODY_BYTES, 'x'),
  html_url: `https://example.test/issues/7#issuecomment-${i + 1}`,
  created_at: '2026-10-18T09:00:00Z',
  user: { login: 'someone' }
}))

let dir: string
let savedPath: string | undefined

const FAKE_GH = `#!/usr/bin/env bun
import { readFileSync, writeFileSync } from 'node:fs'
const a = process.argv.slice(2)
const dir = process.env.FAKE_GH_DIR
if (a[0] === 'async-hang') {
  writeFileSync(dir + '/child-pid', String(process.pid))
  setInterval(() => {}, 1000)
} else if (a[0] === 'async-output') {
  process.stdout.write('x'.repeat(Number(a[1])))
} else if (a[0] === 'api' && a[1].endsWith('/contents/vinaya.config.json')) {
  // The default branch's configuration, naming the Principals.
  process.stdout.write(${JSON.stringify(Buffer.from(JSON.stringify({ principals: ['daniboomerang'] })).toString('base64'))})
} else if (a[0] === 'api' && /^repos\\/[^/]+\\/[^/]+\\/issues\\/7$/.test(a[1])) {
  // The Issue itself, as the tracker reads it.
  process.stdout.write(JSON.stringify({
    number: 7, title: 't', body: 'issue body', state: 'open', labels: [],
    html_url: 'https://example.test/issues/7', created_at: '2026-10-18T09:00:00Z', updated_at: '2026-10-18T09:00:00Z'
  }))
} else if (a[0] === 'api') {
  const page = Number(/[?&]page=(\\d+)/.exec(a[1])[1])
  const all = JSON.parse(readFileSync(dir + '/comments.json', 'utf8'))
  if (process.env.FAKE_GH_HUGE) process.stdout.write('[' + '"' + 'y'.repeat(Number(process.env.FAKE_GH_HUGE)) + '"]')
  else process.stdout.write(JSON.stringify(all.slice((page - 1) * 100, page * 100)))
} else if (a[0] === 'pr') {
  process.stdout.write('Closes #7')
} else {
  const json = a[a.indexOf('--json') + 1]
  const out = { number: 7, body: 'issue body', title: 't', labels: [] }
  process.stdout.write(JSON.stringify(Object.fromEntries(json.split(',').map((k) => [k, out[k]]))))
  if (a.includes('--jq')) process.exit(0)
}
`

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'forge-read-'))
  writeFileSync(join(dir, 'comments.json'), JSON.stringify(comments))
  writeFileSync(join(dir, 'gh'), FAKE_GH)
  chmodSync(join(dir, 'gh'), 0o755)
  savedPath = process.env.PATH
  process.env.PATH = `${dir}:${savedPath}`
  process.env.FAKE_GH_DIR = dir
})

afterAll(() => {
  process.env.PATH = savedPath
  process.env.FAKE_GH_DIR = undefined
  rmSync(dir, { recursive: true, force: true })
})

// The gate reads the repository `gh` acts on; the stand-in commands here answer for this one.
const savedGhRepo = process.env.GH_REPO
beforeAll(() => {
  process.env.GH_REPO = 'o/r'
})
afterAll(() => {
  if (savedGhRepo === undefined) delete process.env.GH_REPO
  else process.env.GH_REPO = savedGhRepo
})

describe('the async gh runner', () => {
  it('kills a real child when its request times out', async () => {
    // Long enough for the fake `gh` to start and write its pid on a loaded machine.
    const run = timedGhRunner(3000)
    await expect(run(['async-hang'], 1024)).rejects.toThrow('timed out after 3000 ms')
    const pid = Number(readFileSync(join(dir, 'child-pid'), 'utf8'))
    // The timeout rejects immediately and the runtime reaps the killed child asynchronously.
    let alive = true
    for (let attempt = 0; alive && attempt < 25; attempt++) {
      await Bun.sleep(20)
      try {
        process.kill(pid, 0)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err
        alive = false
      }
    }
    expect(alive).toBe(false)
  })

  it('maps the async child buffer error to the shared read-ceiling error', async () => {
    await expect(
      runBoundedAsync(timedGhRunner(2000), ['async-output', '4096'], 'test output', FORGE_READ_CEILING_BYTES - 10)
    ).rejects.toBeInstanceOf(ForgeReadOversizeError)
  })
})

describe('the async reader and response headers', () => {
  const headers = 'HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n'
  const read = (body: string) =>
    runBoundedAsync(() => headers + body, ['api', 'x', '--include'], 'test output', FORGE_READ_CEILING_BYTES - 10)

  it('counts the body against the ceiling and not the headers', async () => {
    expect(await read('x'.repeat(10))).toBe(headers + 'x'.repeat(10))
    await expect(read('x'.repeat(11))).rejects.toMatchObject({ observedBytes: FORGE_READ_CEILING_BYTES + 1 })
  })
})

describe('readIssueComments', () => {
  it('pages through more than 1 MiB of comments, every one in order exactly once', () => {
    const pages: string[] = []
    const runner: ForgeRunner = (args) => {
      pages.push(args[1] as string)
      const page = Number(/[?&]page=(\d+)/.exec(args[1] as string)?.[1])
      return JSON.stringify(comments.slice((page - 1) * 100, page * 100))
    }
    const got = readIssueComments(7, 'Issue #7', runner)
    expect(pages).toHaveLength(3)
    expect(got.map((c) => c.body.slice(0, c.body.indexOf(':')))).toEqual(comments.map((_, i) => `c${i}`))
    expect(got[0]).toEqual({
      body: comments[0]?.body ?? '',
      url: 'https://example.test/issues/7#issuecomment-1',
      author: { login: 'someone' }
    })
  })

  it('asks for one more page when the last page is exactly full, and stops on the empty one', () => {
    const exact = comments.slice(0, 100)
    const runner: ForgeRunner = (args) => (/[?&]page=1\b/.test(args[1] as string) ? JSON.stringify(exact) : '[]')
    expect(readIssueComments(7, 'Issue #7', runner)).toHaveLength(100)
  })

  it('refuses with a typed error naming the subject, the ceiling and the observed size', () => {
    const runner: ForgeRunner = () => 'x'.repeat(FORGE_READ_CEILING_BYTES + 1)
    let caught: unknown
    try {
      readIssueComments(7, 'Issue #7', runner)
    } catch (err) {
      caught = err
    }
    expect(isForgeReadOversize(caught)).toBe(true)
    const e = caught as ForgeReadOversizeError
    expect(e.subject).toBe('Issue #7')
    expect(e.ceilingBytes).toBe(FORGE_READ_CEILING_BYTES)
    expect(e.observedBytes).toBe(FORGE_READ_CEILING_BYTES + 1)
    expect(e.message).toMatch(/Issue #?7/)
    expect(e.message).toContain(String(FORGE_READ_CEILING_BYTES))
  })

  it('counts the pages together against the one ceiling', () => {
    const page = JSON.stringify(Array.from({ length: 100 }, () => ({ body: 'z'.repeat(1024 * 1024) })))
    const runner: ForgeRunner = () => page
    expect(() => readIssueComments(7, 'Issue #7', runner)).toThrow(ForgeReadOversizeError)
  })

  it('turns a spawn buffer overflow into the typed refusal', () => {
    const runner: ForgeRunner = () => {
      throw Object.assign(new Error('spawnSync gh ENOBUFS'), { code: 'ENOBUFS' })
    }
    expect(() => readIssueComments(7, 'Issue #7', runner)).toThrow(ForgeReadOversizeError)
    expect(() => readIssueBody(7, 'Issue #7', runner)).toThrow(ForgeReadOversizeError)
  })

  it('passes any other gh failure through unchanged', () => {
    const runner: ForgeRunner = () => {
      throw new Error('HTTP 404 Not Found')
    }
    expect(() => readIssueComments(7, 'Issue #7', runner)).toThrow('HTTP 404 Not Found')
  })
})

describe('callers over 1 MiB of comments', () => {
  it('forge-write context (issue write and edit gate)', async () => {
    const ctx = await fetchForgeIssueContext('7', 'retry')
    expect(ctx.body).toBe('issue body')
    expect(ctx.comments).toHaveLength(COUNT)
  })

  it('dispatch lookup for an existing brief', async () => {
    expect(await fetchIssueComments(7)).toHaveLength(COUNT)
  })

  it('developer dispatch: frozen brief and objectives readers reach the no-brief refusal, not a buffer error', async () => {
    await expect(fetchFrozenBrief(7)).rejects.toThrow('carries no principal-authored, frozen')
    await expect(resolveIssueObjectives(7)).rejects.toThrow('carries no principal-authored, frozen')
  })

  it('review publication binding the frozen brief', () => {
    expect(resolveBriefHashForPr('9', [])).toBeNull()
  })

  it('objectives reader', async () => {
    const got = await fetchIssueBodyAndComments('7')
    expect(got.number).toBe(7)
    expect(got.comments).toHaveLength(COUNT)
  })

  it('body reader', () => {
    expect(readIssueBody(7)).toBe('issue body')
  })
})

describe('callers over the ceiling', () => {
  it('end in the same typed refusal text, never a raw buffer error', async () => {
    process.env.FAKE_GH_HUGE = String(FORGE_READ_CEILING_BYTES + 1024)
    try {
      for (const read of [
        () => fetchForgeIssueContext('7', 'retry'),
        () => fetchIssueComments(7),
        () => fetchFrozenBrief(7),
        () => resolveIssueObjectives(7),
        () => fetchIssueBodyAndComments('7'),
        () => resolveBriefHashForPr('9', [])
      ]) {
        let message = ''
        const realErr = process.stderr.write.bind(process.stderr)
        const realOut = process.stdout.write.bind(process.stdout)
        const seen: string[] = []
        process.stderr.write = ((s: string) => (seen.push(String(s)), true)) as typeof process.stderr.write
        process.stdout.write = ((s: string) => (seen.push(String(s)), true)) as typeof process.stdout.write
        const realExit = process.exit
        process.exit = (() => {
          throw new Error('exit')
        }) as typeof process.exit
        try {
          await read()
        } catch (err) {
          message = (err as Error).message
        } finally {
          process.exit = realExit
          process.stderr.write = realErr
          process.stdout.write = realOut
        }
        const text = `${message}\n${seen.join('\n')}`
        expect(text).toContain('read ceiling')
        expect(text).toMatch(/Issue #?7/)
        expect(text).not.toContain('ENOBUFS')
      }
    } finally {
      process.env.FAKE_GH_HUGE = undefined
    }
  })
})

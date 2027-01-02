import { afterEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readDefaultBranchFile, readDefaultBranchFileAsync } from './default-branch-copy'
import { answer, defaultBranchWorld, encode, fingerprint, REPO } from './default-branch-copy-world'

const FILE = 'vinaya.config.json'
const HELD = '{"name":"held"}\n'
const NEWER = '{"name":"newer"}\n'
const ENDPOINT = `repos/${REPO}/contents/${FILE}`
const PLAIN = `api ${ENDPOINT} --jq .content`
const conditional = (content: string) => `api ${ENDPOINT} --include -H If-None-Match: "${fingerprint(content)}"`

let world: ReturnType<typeof defaultBranchWorld> | undefined

afterEach(() => {
  world?.cleanup()
  world = undefined
})

const open = (options: { originHead?: boolean; content?: string } = {}) => {
  world = defaultBranchWorld({ content: HELD, ...options })
  return world
}

const decoded = (base64: string) => Buffer.from(base64, 'base64').toString('utf-8')

const readers = [
  ['synchronous', async () => readDefaultBranchFile(REPO, FILE)],
  ['asynchronous', () => readDefaultBranchFileAsync(REPO, FILE)]
] as const

type Failure = Error & { stderr?: string; code?: unknown; status?: unknown }

const failureOf = async (read: () => unknown): Promise<Failure> => {
  try {
    await read()
  } catch (error) {
    return error as Failure
  }
  throw new Error('the read did not fail')
}

/** The plain request on its own, as the reader made it before it asked about a copy. */
const plainRequest = () =>
  execFileSync('gh', ['api', ENDPOINT, '--jq', '.content'], {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env
  })

describe.each(readers)('the %s read of the default branch', (_name, read) => {
  test('a 304 with the same ETag returns the local content after one call', async () => {
    const at = open()
    expect(await read()).toBe(encode(HELD))
    expect(at.calls()).toEqual([conditional(HELD)])
  })

  test('a 304 with a weak form of the same ETag counts', async () => {
    const at = open()
    at.script(answer('304 Not Modified', [`Etag: W/"${fingerprint(HELD)}"`]), { out: 'unused' })
    expect(await read()).toBe(encode(HELD))
    expect(at.calls()).toHaveLength(1)
  })

  test('without origin/HEAD the file in the checkout root is the copy', async () => {
    const at = open({ originHead: false })
    mkdirSync(join(at.root, 'nested'))
    process.chdir(join(at.root, 'nested'))
    expect(await read()).toBe(encode(HELD))
    expect(at.calls()).toEqual([conditional(HELD)])
  })

  for (const [label, given] of [
    ['a 304 with another ETag', answer('304 Not Modified', [`Etag: "${fingerprint(NEWER)}"`])],
    ['a 304 without an ETag', answer('304 Not Modified')],
    [
      'a 200 naming the same ETag on a failed client',
      { ...answer('200 OK', [`Etag: "${fingerprint(HELD)}"`]), code: 1 }
    ],
    ['a broken answer', { out: 'unexpected end of JSON input', code: 1 }],
    ['a 200 with a broken body', answer('200 OK', [], '{"content":')]
  ] as const) {
    test(`${label} does not use the copy`, async () => {
      const at = open()
      at.script(given, { out: `${encode(NEWER)}\n` })
      expect(decoded(await read())).toBe(NEWER)
      expect(at.calls()).toEqual([conditional(HELD), PLAIN])
    })
  }

  test('a 200 with other content is that content, without a second request', async () => {
    const at = open()
    at.serve(NEWER)
    expect(decoded(await read())).toBe(NEWER)
    expect(at.calls()).toEqual([conditional(HELD)])
  })

  test('a copy altered after the last fetch has another fingerprint, so the forge sends its own file', async () => {
    const at = open({ originHead: false })
    writeFileSync(join(at.root, FILE), '{"name":"altered"}\n')
    at.serve(HELD)
    expect(decoded(await read())).toBe(HELD)
    expect(at.calls()).toEqual([conditional('{"name":"altered"}\n')])
  })

  test('no copy makes the plain request alone', async () => {
    const at = open({ originHead: false })
    rmSync(join(at.root, FILE))
    expect(decoded(await read())).toBe(HELD)
    expect(at.calls()).toEqual([PLAIN])
  })

  test("another repository's folder is no copy", async () => {
    const at = open()
    at.git('remote', 'set-url', 'origin', 'https://github.com/other/repo.git')
    expect(decoded(await read())).toBe(HELD)
    expect(at.calls()).toEqual([PLAIN])
  })

  test('a folder without git is no copy', async () => {
    const at = open()
    rmSync(join(at.root, '.git'), { recursive: true, force: true })
    expect(decoded(await read())).toBe(HELD)
    expect(at.calls()).toEqual([PLAIN])
  })

  for (const [label, stderr] of [
    ['a missing file', 'gh: Not Found (HTTP 404)'],
    ['no network', 'error connecting to api.github.com'],
    ['a used-up limit', 'gh: API rate limit exceeded for user ID 1. (HTTP 403)']
  ] as const) {
    test(`${label} fails as the plain request does`, async () => {
      const at = open()
      at.script({ out: '', code: 1 }, { out: '', err: `${stderr}\n`, code: 1 })
      const expected = await failureOf(plainRequest)
      const got = await failureOf(read)
      expect(got.message.trim()).toBe(expected.message.trim())
      expect(got.stderr).toBe(expected.stderr)
    })
  }

  test('a client that is not there fails as a client that could not be started', async () => {
    open()
    process.env.PATH = '/nonexistent-dir-for-this-test'
    expect((await failureOf(read)).code).toBe('ENOENT')
  })
})

describe('the limits of a read', () => {
  const hang = (at: ReturnType<typeof defaultBranchWorld>) => {
    writeFileSync(join(at.bin, 'gh'), `#!/bin/sh\necho "$*" >> '${join(at.base, 'gh.log')}'\nexec sleep 20\n`)
    chmodSync(join(at.bin, 'gh'), 0o755)
  }

  test("the synchronous read's time limit covers both requests together", async () => {
    const at = open()
    hang(at)
    const started = Date.now()
    const error = await failureOf(() => readDefaultBranchFile(REPO, FILE, { timeout: 1_000 }))
    expect(error.message).toContain('ETIMEDOUT')
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(at.calls()).toHaveLength(1)
  })

  test('an aborted asynchronous read kills its request and starts no other', async () => {
    const at = open()
    hang(at)
    const abort = new AbortController()
    setTimeout(() => abort.abort(), 1_000)
    await failureOf(() => readDefaultBranchFileAsync(REPO, FILE, { signal: abort.signal }))
    expect(at.calls()).toHaveLength(1)
  })
})

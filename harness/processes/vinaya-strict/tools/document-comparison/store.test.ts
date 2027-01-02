import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ApprovedPlan } from '../plan-draft/store'
import { compareDocument, type ComparisonRequest } from './compare'
import { COMPARISONS_FOLDER, createComparison, readComparison } from './store'

let base = ''
let repo = ''
let commit = ''
beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'document-comparison-store-'))
  repo = join(base, 'repo')
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      { encoding: 'utf8' }
    ).trim()
  execFileSync('git', ['init', '-q', repo])
  writeFileSync(join(repo, 'greet.ts'), 'export const greet = "hello"\n')
  git('add', '.')
  git('commit', '-q', '-m', 'init')
  commit = git('rev-parse', 'HEAD')
})
afterAll(() => rmSync(base, { recursive: true, force: true }))

const kept: ApprovedPlan = {
  schemaVersion: 1,
  tranche: 'greetings',
  fingerprint: `sha256:${'b'.repeat(64)}`,
  keptAt: '2027-01-01T00:00:00.000Z',
  document: 'Add a greeting.\n',
  scope: [{ item: 'A greeting', disposition: { kind: 'delivered', task: 1 } }],
  tasks: [{ number: 1, title: 'Greet', issue: 5 }]
}

const answer = (path: string) => ({
  comparison: {
    schemaVersion: 1,
    items: [
      {
        item: 'I1',
        answer: 'built-not-in-spec',
        code: { path, lineStart: 1, lineEnd: 1, shows: 'The greeting.' },
        spec: null,
        decision: null,
        reason: null
      }
    ],
    falseSentences: [],
    extraItems: []
  }
})

/** A stand-in provider that prints `lines`; with none it is a stream that stops before any result. */
function standIn(lines: object[], before: () => void = () => {}) {
  return ((_command: string, _args: readonly string[]) => {
    before()
    const stdout: Array<(chunk: string) => void> = []
    const close: Array<(code: number | null) => void> = []
    let started = false
    const start = () => {
      if (started) return
      started = true
      setTimeout(() => {
        for (const line of lines) for (const listener of stdout) listener(`${JSON.stringify(line)}\n`)
        for (const listener of close) listener(0)
      }, 0)
    }
    return {
      stdin: { write: () => {}, end: start },
      stdout: { on: (_event: string, listener: (chunk: string) => void) => void stdout.push(listener) },
      stderr: { on: () => {} },
      on: (event: string, listener: (code: number | null) => void) => {
        if (event === 'close') close.push(listener)
        start()
      },
      kill: () => {
        for (const listener of close) listener(null)
      }
    }
  }) as never
}

const success = (path: string) => ({
  type: 'result',
  subtype: 'success',
  session_id: 's',
  structured_output: answer(path)
})

const request = (runtime: string, over: Partial<ComparisonRequest> = {}): ComparisonRequest => ({
  kept,
  decisions: { read: true, decisions: [] },
  repoRoot: repo,
  commit,
  runtimeDir: join(base, runtime),
  scratchParent: base,
  agent: 'claude-code',
  model: 'some-model',
  timeoutMs: 20_000,
  now: () => new Date('2027-01-02T03:04:05.000Z'),
  ...over
})

const files = (runtime: string) => readdirSync(join(base, runtime, COMPARISONS_FOLDER))

describe('the kept result', () => {
  test('a complete result holds its fingerprint, commit, date, agent and model, for its owner only', async () => {
    const { result, file } = await compareDocument(request('complete'), standIn([success('greet.ts')]))
    expect(readComparison(join(base, 'complete'), result.id)).toEqual(result)
    expect(result).toMatchObject({
      status: 'complete',
      fingerprint: kept.fingerprint,
      commit,
      date: '2027-01-02T03:04:05.000Z',
      agent: 'claude-code',
      model: 'some-model',
      items: [{ id: 'I1', item: 'A greeting' }]
    })
    expect(statSync(file).mode & 0o077).toBe(0)
    expect(files('complete')).toEqual([`${result.id}.json`])
  })

  test.each([
    ['a session cut off', [{ type: 'system', session_id: 's' }], 'missing'],
    ['a session that fails', [{ type: 'result', subtype: 'error_during_execution', is_error: true }], 'provider_error'],
    ['a refused answer', [success('none.ts')], 'unverified']
  ])('%s is kept as unfinished with the reason', async (name, lines, reason) => {
    const { result } = await compareDocument(request(name), standIn(lines))
    const stored = readComparison(join(base, name), result.id)
    expect(stored).toMatchObject({ status: 'unfinished', reason, commit, fingerprint: kept.fingerprint })
    expect(stored.status === 'unfinished' && stored.detail).toBeTruthy()
    expect(stored).not.toHaveProperty('answers')
  })

  test('a comparison whose process dies during the session is already kept as unfinished', async () => {
    const seen: unknown[] = []
    await compareDocument(
      request('killed'),
      standIn([success('greet.ts')], () => {
        const [name] = files('killed')
        seen.push(JSON.parse(readFileSync(join(base, 'killed', COMPARISONS_FOLDER, name as string), 'utf8')))
      })
    )
    expect(seen).toMatchObject([{ status: 'unfinished', reason: 'cut_off' }])
  })

  test('a second comparison leaves the first file as it was', async () => {
    const first = await compareDocument(request('twice'), standIn([success('greet.ts')]))
    const before = readFileSync(first.file, 'utf8')
    const second = await compareDocument(request('twice'), standIn([success('none.ts')]))
    expect(second.file).not.toBe(first.file)
    expect(readFileSync(first.file, 'utf8')).toBe(before)
    expect(files('twice')).toHaveLength(2)
    expect(() => createComparison(join(base, 'twice'), second.result)).toThrow()
  })
})

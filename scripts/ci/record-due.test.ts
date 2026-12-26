/**
 * The recording decision, run as the workflow runs it: a real `bun scripts/ci/record-due.ts` process inside a small
 * throwaway git repository.
 */
import { afterAll, describe, expect, it } from 'bun:test'
import { readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixtureDir } from '../../harness/kernel/conformance/unit/test-temp-fixture.js'
import { spawnSyncBudgeted, stripVinayaEnv } from '../../harness/kernel/conformance/unit/process-fixture.js'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'record-due.ts')
const ZERO = '0'.repeat(40)
const UNKNOWN = 'a'.repeat(40)

const dirs: string[] = []
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

// A hook that runs this suite exports `GIT_DIR` and its siblings, which would point every git here at that repository.
const env: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(stripVinayaEnv()).filter(([key]) => !key.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t'
}

function run(cwd: string, command: string, args: string[]) {
  return spawnSyncBudgeted(command, args, { cwd, encoding: 'utf8', env })
}

function git(cwd: string, ...args: string[]): string {
  const done = run(cwd, 'git', args)
  if (done.status !== 0) throw new Error(`git ${args.join(' ')}: ${done.stderr}`)
  return done.stdout.trim()
}

function folder(): string {
  const dir = fixtureDir('record-due-')
  dirs.push(dir)
  return dir
}

function commit(dir: string): string {
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'c')
  return git(dir, 'rev-parse', 'HEAD')
}

/** A merge commit on `main` that brings in a branch of `commits` commits. */
function merge(dir: string, commits = 1): string {
  git(dir, 'checkout', '-q', '-b', 'topic')
  for (let i = 0; i < commits; i++) commit(dir)
  git(dir, 'checkout', '-q', 'main')
  git(dir, 'merge', '-q', '--no-ff', '-m', 'm', 'topic')
  git(dir, 'branch', '-q', '-D', 'topic')
  return git(dir, 'rev-parse', 'HEAD')
}

/** A repository whose `main` holds one commit, then `merges` more made by `add`; every tip in order. */
function history(merges: number, add: (dir: string) => string = commit): { dir: string; tips: string[] } {
  const dir = folder()
  git(dir, 'init', '-q', '-b', 'main')
  const tips = [commit(dir)]
  for (let i = 0; i < merges; i++) tips.push(add(dir))
  return { dir, tips }
}

function decide(cwd: string, before: string | undefined, after: string): { status: number; due: string } {
  const output = join(folder(), 'output')
  const args = [SCRIPT, '--after', after, '--github-output', output]
  if (before !== undefined) args.push('--before', before)
  const done = run(cwd, 'bun', args)
  return { status: done.status, due: readFileSync(output, 'utf8').trim() }
}

const RECORDS = { status: 0, due: 'record_due=true' }
const SKIPS = { status: 0, due: 'record_due=false' }

/** The decision of each push of one commit on the first-parent line, in order. */
const eachPush = (dir: string, tips: string[]) =>
  tips.slice(1).map((after, i) => decide(dir, tips[i] as string, after).due)

describe('which push records its test reads', () => {
  it('records exactly one of three merge commits in a row', () => {
    const { dir, tips } = history(3, merge)
    expect(eachPush(dir, tips).sort()).toEqual([SKIPS.due, SKIPS.due, RECORDS.due])
  })

  it('records exactly one of three squashed commits in a row', () => {
    const { dir, tips } = history(3)
    expect(eachPush(dir, tips).sort()).toEqual([SKIPS.due, SKIPS.due, RECORDS.due])
  })

  it('does not count the commits inside a merged branch', () => {
    const { dir, tips } = history(3, (d) => merge(d, 4))
    // Counts 2, 3 and 4 on the first-parent line: only the push that reaches 3 records.
    expect(eachPush(dir, tips)).toEqual([SKIPS.due, RECORDS.due, SKIPS.due])
  })

  it('records a push of two merges once when one of them reaches the multiple', () => {
    const { dir, tips } = history(4)
    // Counts 1 to 3, then 3 to 5: the next push starts past the multiple.
    expect(decide(dir, tips[0] as string, tips[2] as string)).toEqual(RECORDS)
    expect(decide(dir, tips[2] as string, tips[4] as string)).toEqual(SKIPS)
  })

  it('records a push of four merges', () => {
    const { dir, tips } = history(4)
    expect(decide(dir, tips[0] as string, tips[4] as string)).toEqual(RECORDS)
  })

  it('records when the earlier commit is all zeros', () => {
    const { dir, tips } = history(3)
    expect(decide(dir, ZERO, tips[3] as string)).toEqual(RECORDS)
  })

  it('records when the earlier commit is unknown to the clone', () => {
    const { dir, tips } = history(3)
    expect(decide(dir, UNKNOWN, tips[3] as string)).toEqual(RECORDS)
  })

  it('records when the earlier commit is missing', () => {
    const { dir, tips } = history(3)
    expect(decide(dir, undefined, tips[3] as string)).toEqual(RECORDS)
    expect(decide(dir, '', tips[3] as string)).toEqual(RECORDS)
  })

  it('records when the clone is shallow', () => {
    const { dir } = history(4)
    const clone = join(folder(), 'clone')
    git(dir, 'clone', '-q', '--depth', '2', `file://${dir}`, clone)
    expect(decide(clone, git(clone, 'rev-parse', 'HEAD~1'), git(clone, 'rev-parse', 'HEAD'))).toEqual(RECORDS)
  })

  it('records and ends with zero when the history cannot be read', () => {
    expect(decide(folder(), UNKNOWN, UNKNOWN)).toEqual(RECORDS)
  })
})

/**
 * The chain on this repository's own history: five real changes, each replayed as a new commit on top of the commit
 * the committed read record was taken at (`fixtures/read-record-350fe961d.json.gz`, the default branch's
 * `Record test reads (Linux)` artifact of that commit), through `loadSelectionInputs` and `selectTests` with the
 * Linux platform. Each case pins the selected set (`fixtures/real-replay-pins.json.gz`, whose lists name the folders of the recorded commit, some of which have since moved), pins the static selection's
 * count of the same change, and gets the same set from the local push caller and the CI caller.
 *
 * Every one of the five changes is an ancestor of the record's commit, so its diff is already part of that commit.
 * A replay therefore changes the same lines back: each changed file's diff applied in reverse, or — when later
 * commits moved those lines — the file as it was before the change; a file the record's commit no longer holds
 * cannot be changed there and is left out.
 *
 * Each pin also keeps `before`: the list from when only an entry that could decide its test counted. A list only grows
 * from it, and only by tests with no entry or with an incomplete entry that lists a changed file.
 *
 * The recorded set is not asserted to be smaller than the static one: the record also finds the tests that read a
 * changed file through other files, which static selection misses, so it may select more, and that set is the
 * correct one. The static count is pinned only to show the difference.
 */
import { describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { indexRecordedTest, plannedTests, type ReadRecord, recordReach, selectTests } from '@attalabs/test-selection'
import { loadSelectionInputs } from './repository-selection.js'

const REPO_ROOT = join(import.meta.dir, '../..')
const RECORD = JSON.parse(
  gunzipSync(readFileSync(join(import.meta.dir, 'fixtures/read-record-350fe961d.json.gz'))).toString('utf8')
) as ReadRecord
const PINS = JSON.parse(
  gunzipSync(readFileSync(join(import.meta.dir, 'fixtures/real-replay-pins.json.gz'))).toString('utf8')
) as Record<string, { selected: string[]; staticCount: number; before: string[] }>
const CHANGES = ['ccaf6e717', 'c943bc67f', '30fb6efbc', '4044a489f', '3aca29afb'] as const
const reach = () => ({ record: RECORD, reason: 'the committed default-branch record of 350fe961d' })

function cleanEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {} as NodeJS.ProcessEnv
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith('GIT_')) env[key] = value
  return { ...env, ...extra }
}

/** The replay of `change` on top of the record's commit, as a new unreferenced commit with a fixed identity and date. */
function replayCommit(change: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-replay-'))
  const env = cleanEnv({
    GIT_INDEX_FILE: join(dir, 'index'),
    GIT_AUTHOR_NAME: 'replay',
    GIT_AUTHOR_EMAIL: 'replay@localhost',
    GIT_COMMITTER_NAME: 'replay',
    GIT_COMMITTER_EMAIL: 'replay@localhost',
    GIT_AUTHOR_DATE: '2026-11-08T00:00:00Z',
    GIT_COMMITTER_DATE: '2026-11-08T00:00:00Z'
  })
  const git = (args: string[], input?: string) =>
    execFileSync('git', args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env,
      input,
      stdio: ['pipe', 'pipe', 'ignore'],
      maxBuffer: 1 << 30
    }).trim()
  try {
    git(['read-tree', RECORD.commit])
    const paths = git(['diff', '--name-only', '--no-renames', `${change}^`, change])
      .split('\n')
      .filter(Boolean)
    for (const path of paths) {
      if (git(['ls-tree', RECORD.commit, '--', path]) === '') continue
      const diff = git(['diff', '--binary', '--no-renames', `${change}^`, change, '--', path])
      try {
        git(['apply', '--cached', '-R'], `${diff}\n`)
      } catch {
        const before = /^(\d+) blob ([0-9a-f]+)\t/.exec(git(['ls-tree', `${change}^`, '--', path]))
        if (before) git(['update-index', '--add', '--cacheinfo', `${before[1]},${before[2]},${path}`])
        else git(['update-index', '--force-remove', '--', path])
      }
    }
    return git(['commit-tree', git(['write-tree']), '-p', RECORD.commit, '-m', `replay ${change}`])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The push caller's planned tests, from a checkout of `head` whose remote base is the record's commit. */
function pushPlanned(head: string): string[] {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'vinaya-replay-push-')))
  const worktree = join(dir, 'checkout')
  const git = (cwd: string, args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv(), maxBuffer: 1 << 30 }).trim()
  git(REPO_ROOT, ['worktree', 'add', '--detach', '--quiet', worktree, head])
  try {
    return plannedTests(
      selectTests(
        loadSelectionInputs({ repoRoot: worktree, caller: 'push', base: RECORD.commit, reach, platform: 'linux' })
      )
    )
  } finally {
    git(REPO_ROOT, ['worktree', 'remove', '--force', worktree])
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('five real changes replayed onto the record’s commit', () => {
  it('the record fixture is the Linux record of its commit', () => {
    expect(RECORD.platform).toBe('linux')
    expect(RECORD.commit).toBe('350fe961d679d9c30d2b7434d281047b03a45fc5')
    expect(Object.keys(RECORD.tests).length).toBeGreaterThan(500)
    expect(Object.keys(PINS).sort()).toEqual([...CHANGES].sort())
  })

  // The fixture is compressed, so no text scan reads it: this is its only check that it holds the recorder's
  // output — test ids, paths and markers — and nothing else.
  it('the record fixture holds only the recorder’s fields, and only paths in them', () => {
    expect(Object.keys(RECORD).sort()).toEqual(['commit', 'platform', 'schema', 'schemaVersion', 'tests'])
    const fields = new Set(['reads', 'listed', 'fallback', 'gitReaders', 'branchesOnPlatform'])
    const secretShape =
      /ghp_|gho_|ghs_|github_pat_|xox[abpr]-|AKIA[0-9A-Z]{12}|sk-[A-Za-z0-9]{16}|-----BEGIN|eyJ[A-Za-z0-9_-]{10}/
    const strange: string[] = []
    for (const [id, test] of Object.entries(RECORD.tests)) {
      if (!/^[\w@.\-/+[\]()]+\.test\.tsx?$/.test(id)) strange.push(id)
      for (const [field, value] of Object.entries(test)) {
        if (!fields.has(field)) strange.push(`${id}: field ${field}`)
        else if (field === 'fallback') {
          if (value !== 'git-read') strange.push(`${id}: fallback ${String(value)}`)
        } else if (field === 'branchesOnPlatform') {
          if (value !== true) strange.push(`${id}: branchesOnPlatform ${String(value)}`)
        } else if (!Array.isArray(value)) strange.push(`${id}: ${field} is not a list`)
        else
          for (const item of value as unknown[])
            if (
              typeof item !== 'string' ||
              secretShape.test(item) ||
              (field === 'gitReaders'
                ? !/^(\/usr\/lib\/git-core\/)?git[ -]/.test(item) && item !== 'the test process'
                : item.length > 400)
            )
              strange.push(`${id}: ${field} ${String(item).slice(0, 80)}`)
      }
    }
    expect(strange).toEqual([])
  })

  it('keeps every test from before and allows additions with no entry or an incomplete entry that lists a changed file', () => {
    let additions = 0
    for (const change of CHANGES) {
      const pin = PINS[change] as { selected: string[]; before: string[] }
      expect(pin.before.filter((test) => !pin.selected.includes(test))).toEqual([])
      const changed = execFileSync(
        'git',
        ['diff', '--name-status', '--no-renames', RECORD.commit, replayCommit(change)],
        { cwd: REPO_ROOT, encoding: 'utf8', env: cleanEnv() }
      )
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [status, path] = line.split('\t') as [string, string]
          return {
            path,
            status: status === 'A' ? ('added' as const) : status === 'D' ? ('deleted' as const) : ('modified' as const)
          }
        })
      // The record's commit is the comparison base, so no entry is outdated here.
      const unexplained = pin.selected
        .filter((test) => !pin.before.includes(test))
        .filter((test) => {
          additions += 1
          const entry = RECORD.tests[test]
          if (!entry) return false
          if (!entry.fallback) return true
          const index = indexRecordedTest(entry)
          return !changed.some((path) => recordReach(index, path) !== null)
        })
      expect(unexplained).toEqual([])
    }
    expect(additions).toBeGreaterThan(0)
  }, 120_000)

  for (const change of CHANGES)
    it(`${change}: the pinned set, from the CI caller and the push caller alike`, () => {
      const head = replayCommit(change)
      const input = loadSelectionInputs({
        repoRoot: REPO_ROOT,
        caller: 'ci',
        base: RECORD.commit,
        head,
        reach,
        platform: 'linux'
      })
      const selected = plannedTests(selectTests(input))
      const pin = PINS[change] as { selected: string[]; staticCount: number }
      expect(selected).toEqual(pin.selected)
      // The static selection of the same change: what the plan would be with no record.
      expect(plannedTests(selectTests({ ...input, records: null })).length).toBe(pin.staticCount)
      expect(pushPlanned(head)).toEqual(selected)
    }, 120_000)
})

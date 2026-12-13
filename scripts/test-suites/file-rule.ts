/**
 * The file-level test rule for a required pull-request run of an Engine task branch. After the scheduled runners
 * ran, every failing test file is judged with the round classifier (`classifyRoundTestFailure`) the Engine's ready
 * gate uses: a file the change adds or modifies blocks; up to five isolated head attempts and one run at the base
 * commit decide whether any other file is flaky, pre-existing or blocking. Every run is the scheduler's own
 * (`runGroups`) over that file's own group, so a rerun has the runner, folder, configuration and environment of the
 * original one. A file with no verdict (an unreadable base, a lockfile that differs, a file absent at the base, a
 * group that did not report) is blocking, never green.
 *
 * Nothing here decides the other gates: it rules failing test files only, and its caller keeps every runner problem,
 * unreported file and non-test gate red.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { NativeGroup } from '@attalabs/test-selection'
import type {
  RecordedRoundTestFailure,
  RoundTestAttempt,
  RoundTestClassification
} from '../../harness/processes/vinaya-strict/executing/actions.js'

/** The dependency lockfiles whose difference between the base and the tested head means installed packages differ. */
const LOCKFILES = ['bun.lock', 'bun.lockb', 'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml']

/** One failing test file of a required run: the group that ran it and the cases its report named failing. */
export interface CiFileFailure {
  group: NativeGroup
  test: string
  names: string[]
}

/** The rule's ruling for one failing file, with the reruns behind it. */
export interface CiFileRuling {
  test: string
  classification: RoundTestClassification
  reason: string
  record: RecordedRoundTestFailure
}

/** One isolated rerun of a file's own group under `root`: the run's verdict as an attempt. */
export type RerunFile = (root: string, group: NativeGroup, test: string) => Promise<RoundTestAttempt>

/** The git and install steps the rule takes, replaceable by a test. */
export interface RuleEnvironment {
  git: (args: readonly string[], cwd: string) => { status: number | null; stdout: string }
  /** Installs the base worktree's dependencies from its own frozen lockfile; true when they installed. */
  install: (root: string) => boolean
  /** Whether a path exists (the file under the base worktree); the filesystem's own when absent. */
  exists?: (path: string) => boolean
}

export const defaultRuleEnvironment: RuleEnvironment = {
  git: (args, cwd) => {
    const run = spawnSync('git', [...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    return { status: run.status, stdout: run.stdout ?? '' }
  },
  install: (root) => spawnSync('bun', ['install', '--frozen-lockfile', '--silent'], { cwd: root }).status === 0
}

/**
 * Rules each failing file. `head` is the exact tested commit (the checkout's own), `base` the pull request's base
 * commit; both must be commits the checkout holds. Never throws: a step that cannot finish leaves its files blocking
 * with the reason.
 */
export async function ruleFailingFiles(input: {
  repoRoot: string
  head: string
  base: string
  failures: readonly CiFileFailure[]
  rerun: RerunFile
  classify: (
    failure: RecordedRoundTestFailure,
    baseCommit: string | undefined
  ) => { classification: RoundTestClassification; reason: string }
  headAttempts: number
  env?: RuleEnvironment
}): Promise<CiFileRuling[]> {
  const env = input.env ?? defaultRuleEnvironment
  const records = new Map<string, RecordedRoundTestFailure>()
  const baseOf = (failure: CiFileFailure) => {
    const found: RecordedRoundTestFailure = records.get(failure.test) ?? {
      test: failure.test,
      location: failure.test,
      excerpt: '',
      directory: failure.group.cwd,
      names: failure.names
    }
    records.set(failure.test, found)
    return found
  }
  const none = (detail: string): RoundTestAttempt => ({ outcome: 'none', detail })
  const finish = (baseCommit: string | undefined): CiFileRuling[] =>
    input.failures.map((failure) => {
      const record = baseOf(failure)
      return { test: failure.test, record, ...input.classify(record, baseCommit) }
    })
  const everyBase = (detail: string) => {
    for (const failure of input.failures) {
      const record = baseOf(failure)
      if (record.atBase === undefined && record.changed !== true) record.atBase = none(detail)
    }
  }
  const resolved = (ref: string): string | null => {
    const read = env.git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], input.repoRoot)
    const commit = read.stdout.trim()
    return read.status === 0 && /^[0-9a-f]{40,64}$/.test(commit) ? commit : null
  }
  const head = resolved(input.head)
  const base = resolved(input.base)
  if (head === null || head !== resolved('HEAD')) {
    everyBase('the tested head is not the checkout')
    return finish(undefined)
  }
  if (base === null) {
    everyBase('the base commit is not in the checkout')
    return finish(undefined)
  }
  const changedRead = env.git(['diff', '--name-only', '--no-renames', '-z', base, head], input.repoRoot)
  if (changedRead.status !== 0) {
    everyBase('the files the change touched could not be read')
    return finish(base)
  }
  const changed = new Set(changedRead.stdout.split('\0').filter((path) => path !== ''))
  for (const failure of input.failures) if (changed.has(failure.test)) baseOf(failure).changed = true
  const unchanged = input.failures.filter((failure) => baseOf(failure).changed !== true)
  for (const failure of unchanged) {
    const attempts: RoundTestAttempt[] = []
    for (let attempt = 1; attempt <= input.headAttempts; attempt++) {
      const run = await input.rerun(input.repoRoot, failure.group, failure.test)
      attempts.push(run)
      if (run.outcome !== 'passed') break
    }
    baseOf(failure).atHead = { attempts }
  }
  if (unchanged.length === 0) return finish(base)
  const lockfiles = env.git(['diff', '--quiet', base, head, '--', ...LOCKFILES], input.repoRoot)
  if (lockfiles.status !== 0) {
    everyBase(
      lockfiles.status === 1
        ? 'the dependency lockfile differs between the base and the head'
        : 'the base and head lockfiles could not be compared'
    )
    return finish(base)
  }
  const scratch = mkdtempSync(join(tmpdir(), 'vinaya-file-rule-'))
  const worktree = join(scratch, 'base')
  let added = false
  try {
    const add = env.git(
      ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--detach', '--quiet', worktree, base],
      input.repoRoot
    )
    added = add.status === 0 || existsSync(worktree)
    if (add.status !== 0) {
      everyBase('the base worktree could not be set up')
      return finish(base)
    }
    if (!env.install(worktree)) {
      everyBase("the base worktree's dependencies could not be installed")
      return finish(base)
    }
    for (const failure of unchanged) {
      baseOf(failure).atBase = (env.exists ?? existsSync)(join(worktree, failure.test))
        ? await input.rerun(worktree, failure.group, failure.test)
        : none('the file is absent at the base')
    }
    return finish(base)
  } catch (error) {
    everyBase(`the base run could not complete: ${error instanceof Error ? error.message : String(error)}`)
    return finish(base)
  } finally {
    if (added || existsSync(worktree)) {
      const removed = env.git(['worktree', 'remove', '--force', worktree], input.repoRoot)
      if (removed.status !== 0) env.git(['worktree', 'prune'], input.repoRoot)
    }
    rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * `vinaya vibe check` — every fast failure of a branch, in one run.
 *
 * The command commits the worktree's content to a private commit object, built
 * with a temporary index file named in the environment of its git calls and
 * then `write-tree` and `commit-tree`: tracked changes and untracked files git
 * does not ignore, never a submodule's content. Nothing in the person's
 * worktree changes — no file, index entry, branch or commit. With `committed`
 * it judges the last commit alone, and tells the registered checks so by setting
 * `VINAYA_VIBE_SHIP=1` for them.
 *
 * That commit is checked out in a throwaway detached worktree with its own
 * install, never a link to the person's dependencies: a linked workspace
 * package resolves back into the person's worktree. There, three steps run,
 * each to its end, so a failing step never hides a later one:
 *
 * 1. lint — Biome over the files changed since the default branch;
 * 2. checks — the registered checks, `--all --local`, read from the check
 *    program's own JSON output; a check that needs an open pull request skips
 *    itself and is reported as skipped;
 * 3. typecheck — `turbo typecheck --affected`, measured from the same base.
 *
 * A repository without Biome or Turbo has that step reported as skipped. No
 * test runs: the tests run in CI. The throwaway worktree is removed on every
 * exit, a signal included, and no branch is left behind.
 */

import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { constants as osConstants, tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveRemoteDefaultBranch } from '@harness/workflow/tools/task-contract/brief-assembly.js'
import { programFile } from '@harness/workflow/tools/programs.js'

export type ProgramRun = { status: number; stdout: string; stderr: string }

export type StepName = 'install' | 'lint' | 'checks' | 'typecheck'
export type StepStatus = 'pass' | 'fail' | 'skipped'

export type StepReport = {
  name: StepName
  status: StepStatus
  /** Measured wall time of the step, in milliseconds. */
  ms: number
  /** Each finding of the step, read from its program's own output. */
  findings: string[]
  /** Why the step did not run, when it was skipped. */
  note?: string
  /** The registered checks that skipped themselves, each with its reason. */
  skippedChecks?: string[]
}

export type VibeCheckReport = {
  ok: boolean
  /** The commit judged: the private commit, or the last commit with `committed`. */
  commit: string
  committed: boolean
  /** The commit the change is measured from, or `null` when no default branch could be read. */
  base: string | null
  /** The uncommitted files the private commit included, repository-relative. */
  included: string[]
  steps: StepReport[]
  totalMs: number
}

export type VibeCheckInput = {
  cwd: string
  /** Judge the last commit alone, leaving every uncommitted file out. */
  committed?: boolean
}

export type VibeCheckDeps = {
  /** The default branch's commit the change is measured from, or `null`. */
  defaultBranchCommit: (cwd: string) => string | null
  /** Runs one program in `cwd` with `env`, to its end. */
  run: (command: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv) => Promise<ProgramRun>
  /** The registered-check program for a checkout: its own source when it carries one, else the installed one. */
  checkProgram: (checkout: string) => string
  now: () => number
  /** Subscribes `handler` to the interrupting signals, returning the call that unsubscribes it. */
  onSignal: (handler: (signal: NodeJS.Signals) => void) => () => void
  /** Ends the process on `signal`, once the throwaway worktree is removed. */
  exitOnSignal: (signal: NodeJS.Signals) => void
}

/**
 * The git variables that name a repository, an index or an object store. Any of them, inherited from a calling
 * hook, would override the discovery each git call here makes from its own folder.
 */
const GIT_LOCATION = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
  'GIT_PREFIX',
  'GIT_NAMESPACE'
]

/** The environment of this module's own git calls: the location variables removed, then `extra` set. */
function gitEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of GIT_LOCATION) delete env[key]
  return { ...env, ...extra }
}

/** Tells a registered check that the run judges the last commit alone, as every vibe ship does. */
const VIBE_SHIP_SIGNAL = 'VINAYA_VIBE_SHIP'

/**
 * The environment of a step's program: every `GIT_*` variable removed, as the push hook does before its tests, and
 * an inherited vibe ship signal removed, so only this run's own choice reaches a check.
 */
function stepEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
  delete env[VIBE_SHIP_SIGNAL]
  return { ...env, ...extra }
}

function git(cwd: string, args: readonly string[], extra: NodeJS.ProcessEnv = {}, input?: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: gitEnv(extra),
    maxBuffer: 64 * 1024 * 1024,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    ...(input === undefined ? {} : { input })
  }).trim()
}

function tryGit(cwd: string, args: readonly string[]): string | null {
  try {
    return git(cwd, args)
  } catch {
    return null
  }
}

const zList = (out: string): string[] => out.split('\0').filter(Boolean)

const running = new Set<ChildProcess>()

/**
 * Starts one program and collects its output, never throwing: a program that cannot start reports status 1. It
 * starts the same `bun` and repository tools the ship module's own helper does, through `node:child_process` as
 * that helper does, never Bun-only code; it spawns asynchronously so the signal handler can stop a running step.
 */
function runProgram(
  command: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv
): Promise<ProgramRun> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    running.add(child)
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', (error) => {
      running.delete(child)
      resolve({ status: 1, stdout, stderr: `${stderr}${error.message}` })
    })
    child.on('close', (code) => {
      running.delete(child)
      resolve({ status: code ?? 1, stdout, stderr })
    })
  })
}

/** The remote default branch's tip, fetched when this clone lacks it, else a local `origin/HEAD` or `origin/main`. */
function liveDefaultBranchCommit(cwd: string): string | null {
  const remote = resolveRemoteDefaultBranch(cwd)
  if (remote) {
    if (tryGit(cwd, ['cat-file', '-e', `${remote.sha}^{commit}`]) === null) {
      tryGit(cwd, ['fetch', '--no-tags', 'origin', remote.branch])
    }
    if (tryGit(cwd, ['cat-file', '-e', `${remote.sha}^{commit}`]) !== null) return remote.sha
  }
  for (const ref of ['origin/HEAD', 'origin/main']) {
    const sha = tryGit(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
    if (sha) return sha
  }
  return null
}

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

const CHECK_SOURCE = 'harness/processes/vinaya-strict/checks/check.ts'

export const LIVE_VIBE_CHECK: VibeCheckDeps = {
  defaultBranchCommit: liveDefaultBranchCommit,
  run: runProgram,
  // A checkout that carries the check program's source judges itself with its own checks, as its push hook does.
  checkProgram: (checkout) =>
    existsSync(join(checkout, CHECK_SOURCE)) ? join(checkout, CHECK_SOURCE) : programFile('check'),
  now: () => performance.now(),
  onSignal: (handler) => {
    for (const signal of SIGNALS) process.on(signal, handler)
    return () => {
      for (const signal of SIGNALS) process.removeListener(signal, handler)
    }
  },
  // With no other listener left, re-raising the signal ends the process the way the signal itself would. A caller
  // that listens for it too would keep the process alive, so then it exits with the signal's conventional status.
  exitOnSignal: (signal) => {
    if (process.listenerCount(signal) === 0) process.kill(process.pid, signal)
    else process.exit(128 + (osConstants.signals[signal] ?? 0))
  }
}

/**
 * The uncommitted files a private commit carries, repository-relative: tracked
 * files that differ from the last commit, deleted ones included, and untracked
 * files git does not ignore. A submodule stays at its committed state, and an
 * untracked nested repository is left out.
 */
export function uncommittedFiles(top: string): string[] {
  const tracked = zList(git(top, ['diff', '--name-only', '-z', '--no-renames', '--ignore-submodules=all', 'HEAD']))
  const untracked = zList(git(top, ['ls-files', '-z', '--others', '--exclude-standard'])).filter(
    (path) => !path.endsWith('/')
  )
  return [...new Set([...tracked, ...untracked])].sort()
}

/**
 * The private commit of the worktree's content: the last commit's tree with
 * every uncommitted file applied, built in a temporary index file so the
 * person's own index is never read or written. With no uncommitted file it is
 * the last commit itself.
 */
export function privateCommit(top: string, files: readonly string[]): string {
  const head = git(top, ['rev-parse', 'HEAD'])
  if (files.length === 0) return head
  const scratch = mkdtempSync(join(tmpdir(), 'vinaya-vibe-check-index-'))
  try {
    const index = { GIT_INDEX_FILE: join(scratch, 'index') }
    git(top, ['read-tree', 'HEAD'], index)
    git(top, ['update-index', '--add', '--remove', '-z', '--stdin'], index, `${files.join('\0')}\0`)
    const tree = git(top, ['write-tree'], index)
    const identity = {
      GIT_AUTHOR_NAME: 'vinaya vibe check',
      GIT_AUTHOR_EMAIL: 'vibe-check@vinaya.invalid',
      GIT_COMMITTER_NAME: 'vinaya vibe check',
      GIT_COMMITTER_EMAIL: 'vibe-check@vinaya.invalid'
    }
    return git(
      top,
      ['commit-tree', '--no-gpg-sign', tree, '-p', head, '-m', 'vinaya vibe check: the worktree as it stands'],
      identity
    )
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

type Throwaway = { path: string; remove: () => void }

/**
 * Adds a detached throwaway worktree at `commit`, with git hooks off, and
 * removes it on every exit: `remove()` on the ordinary path, and a signal
 * handler that stops the running programs, removes it and ends the process.
 */
function addThrowaway(deps: VibeCheckDeps, top: string, commit: string): Throwaway {
  const root = mkdtempSync(join(tmpdir(), 'vinaya-vibe-check-'))
  const path = join(root, 'checkout')
  let removed = false
  let unsubscribe = () => {}
  const remove = () => {
    if (removed) return
    removed = true
    unsubscribe()
    tryGit(top, ['worktree', 'remove', '--force', path])
    rmSync(root, { recursive: true, force: true })
    tryGit(top, ['worktree', 'prune'])
  }
  unsubscribe = deps.onSignal((signal) => {
    for (const child of running) child.kill(signal)
    remove()
    deps.exitOnSignal(signal)
  })
  try {
    git(top, ['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--detach', path, commit])
  } catch (error) {
    remove()
    throw error
  }
  return { path, remove }
}

function outputOf(result: ProgramRun): string {
  return `${result.stdout}\n${result.stderr}`.trim()
}

async function timed(deps: VibeCheckDeps, name: StepName, work: () => Promise<Omit<StepReport, 'name' | 'ms'>>) {
  const started = deps.now()
  const step = await work()
  return { name, ms: Math.round(deps.now() - started), ...step } satisfies StepReport
}

type CheckOutcome = {
  name: string
  status: string
  skipReason?: string
  errors?: { severity?: string; message?: string }[]
}

/** The findings and the self-skipped checks of a `--json` check run, or `null` when its output is not that envelope. */
export function readCheckOutcomes(stdout: string): { findings: string[]; skipped: string[] } | null {
  let outcomes: CheckOutcome[]
  try {
    const parsed = JSON.parse(stdout) as { data?: { checks?: CheckOutcome[] } }
    if (!Array.isArray(parsed.data?.checks)) return null
    outcomes = parsed.data.checks
  } catch {
    return null
  }
  const findings: string[] = []
  const skipped: string[] = []
  for (const outcome of outcomes) {
    if (outcome.status === 'skipped') {
      skipped.push(outcome.skipReason ? `${outcome.name} (${outcome.skipReason})` : outcome.name)
      continue
    }
    if (outcome.status === 'pass') continue
    const errors = (outcome.errors ?? []).filter((e) => e.severity !== 'warning')
    if (errors.length === 0) findings.push(`${outcome.name}: ${outcome.status}`)
    for (const error of errors) findings.push(`${outcome.name}: ${error.message ?? outcome.status}`)
  }
  return { findings, skipped }
}

/** The type errors of a Turbo type check's output, else its last lines. */
function typeFindings(output: string): string[] {
  const lines = output.split('\n')
  const errors = [...new Set(lines.filter((line) => /error TS\d+/.test(line)).map((line) => line.trim()))]
  return errors.length > 0 ? errors : [lines.slice(-40).join('\n').trim()].filter(Boolean)
}

async function runSteps(
  deps: VibeCheckDeps,
  checkout: string,
  base: string | null,
  commit: string,
  branch: string | null,
  committed: boolean
): Promise<StepReport[]> {
  const env = stepEnv(branch ? { BRANCH: branch } : {})
  const bin = (tool: string) => join(checkout, 'node_modules', '.bin', tool)
  const steps: StepReport[] = []

  steps.push(
    await timed(deps, 'install', async () => {
      if (!existsSync(join(checkout, 'package.json'))) {
        return { status: 'skipped', findings: [], note: 'the repository has no package.json' }
      }
      const install = await deps.run('bun', ['install', '--frozen-lockfile'], checkout, env)
      return install.status === 0 ? { status: 'pass', findings: [] } : { status: 'fail', findings: [outputOf(install)] }
    })
  )

  steps.push(
    await timed(deps, 'lint', async () => {
      if (!existsSync(bin('biome'))) return { status: 'skipped', findings: [], note: 'the repository has no Biome' }
      if (base === null) {
        return { status: 'skipped', findings: [], note: 'no default branch could be read to measure the change from' }
      }
      const changed = zList(git(checkout, ['diff', '--name-only', '-z', '--diff-filter=ACMR', base, commit]))
      if (changed.length === 0) return { status: 'pass', findings: [], note: 'no changed file' }
      const lint = await deps.run(bin('biome'), ['check', '--no-errors-on-unmatched', '--', ...changed], checkout, env)
      return lint.status === 0 ? { status: 'pass', findings: [] } : { status: 'fail', findings: [outputOf(lint)] }
    })
  )

  steps.push(
    await timed(deps, 'checks', async () => {
      const program = deps.checkProgram(checkout)
      // Only the checks step, and only for the last commit alone, carries the signal.
      const checksEnv = committed ? { ...env, [VIBE_SHIP_SIGNAL]: '1' } : env
      const checks = await deps.run('bun', [program, '--all', '--local', '--json'], checkout, checksEnv)
      const read = readCheckOutcomes(checks.stdout)
      if (read === null) return { status: 'fail', findings: [outputOf(checks)] }
      const failed = checks.status !== 0
      if (failed && read.findings.length === 0) read.findings.push(outputOf(checks))
      return { status: failed ? 'fail' : 'pass', findings: read.findings, skippedChecks: read.skipped }
    })
  )

  steps.push(
    await timed(deps, 'typecheck', async () => {
      if (!existsSync(bin('turbo')) || !existsSync(join(checkout, 'turbo.json'))) {
        return { status: 'skipped', findings: [], note: 'the repository has no Turbo type check' }
      }
      const scm = base === null ? {} : { TURBO_SCM_BASE: base, TURBO_SCM_HEAD: commit }
      const types = await deps.run(bin('turbo'), ['typecheck', '--affected'], checkout, {
        ...env,
        ...scm,
        TURBO_TELEMETRY_DISABLED: '1'
      })
      return types.status === 0
        ? { status: 'pass', findings: [] }
        : { status: 'fail', findings: typeFindings(outputOf(types)) }
    })
  )
  return steps
}

/** Runs the check on the worktree at `input.cwd` and returns every step's findings and time. */
export async function runVibeCheck(
  input: VibeCheckInput,
  deps: VibeCheckDeps = LIVE_VIBE_CHECK
): Promise<VibeCheckReport> {
  const started = deps.now()
  const top = git(input.cwd, ['rev-parse', '--show-toplevel'])
  if (tryGit(top, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']) === null) {
    throw new Error('The repository has no commit yet: commit once, then run `vinaya vibe check`.')
  }
  const committed = input.committed === true
  const included = committed ? [] : uncommittedFiles(top)
  const commit = privateCommit(top, included)
  const defaultTip = deps.defaultBranchCommit(top)
  const base = defaultTip === null ? null : tryGit(top, ['merge-base', defaultTip, commit])
  const branch = tryGit(top, ['symbolic-ref', '--short', '-q', 'HEAD'])
  const throwaway = addThrowaway(deps, top, commit)
  let steps: StepReport[]
  try {
    steps = await runSteps(deps, throwaway.path, base, commit, branch, committed)
  } finally {
    throwaway.remove()
  }
  return {
    ok: steps.every((step) => step.status !== 'fail'),
    commit,
    committed,
    base,
    included,
    steps,
    totalMs: Math.round(deps.now() - started)
  }
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`

/** The report as the lines the command prints. */
export function formatVibeCheck(report: VibeCheckReport): string {
  const lines: string[] = []
  const short = report.commit.slice(0, 12)
  if (report.committed) lines.push(`vinaya vibe check: judged the last commit ${short} alone.`)
  else if (report.included.length === 0) lines.push(`vinaya vibe check: judged ${short}; no uncommitted file.`)
  else {
    lines.push(
      `vinaya vibe check: judged a private commit ${short} with ${report.included.length} uncommitted file(s):`
    )
    for (const file of report.included) lines.push(`  + ${file}`)
  }
  for (const step of report.steps) {
    const mark = step.status === 'pass' ? '✓' : step.status === 'fail' ? '✗' : '·'
    const note = step.note ? ` — ${step.note}` : ''
    lines.push(`${mark} ${step.name}: ${step.status} (${seconds(step.ms)})${note}`)
    for (const finding of step.findings) {
      for (const line of finding.split('\n')) lines.push(`    ${line}`)
    }
    if (step.skippedChecks && step.skippedChecks.length > 0) {
      lines.push(`    skipped, not passed: ${step.skippedChecks.join(', ')}`)
    }
  }
  const failed = report.steps.filter((step) => step.status === 'fail').map((step) => step.name)
  lines.push(
    failed.length === 0
      ? `No step failed, in ${seconds(report.totalMs)}.`
      : `Failed: ${failed.join(', ')}, in ${seconds(report.totalMs)}.`
  )
  lines.push('No test ran: the tests run in CI.')
  return lines.join('\n')
}

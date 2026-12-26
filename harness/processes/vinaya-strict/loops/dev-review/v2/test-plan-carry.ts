import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { isAbsolute, join, normalize } from 'node:path'
import { buildCheckEnv } from '@harness/kernel/gates/checks/runner'
import { extractFencedBlocks } from '@harness/workflow/tools/task-contract/brief-validation'
import { locateTestPlanSection } from '@harness/workflow/tools/task-contract/test-plan-section'

/**
 * A Test Plan command's pass carried from an earlier head of the same branch to a later one.
 *
 * The ready push reuses a command's pass only at the exact head and tree it ran on, so every Developer fix re-ran
 * every Test Plan command, even one whose tests the fix cannot reach. A pass carries forward only when all of these
 * hold:
 * - the command is a plain `bun test` over named files or folders (optionally after one `cd <folder> &&`);
 * - the earlier head is an ancestor of the new one;
 * - the repository's own test selection, walking the full import closure from the earlier head to the new one,
 *   names no test under the command's files and falls back to no "run everything" scope.
 * Anything else runs the command again.
 */

/** The test files or folders a Test Plan command runs, repository-relative, or `null` when its shape is not one. */
export function testPlanTargets(command: string, repoRoot: string): string[] | null {
  const parts = command.split('&&').map((part) => part.trim())
  if (parts.length > 2) return null
  let folder = ''
  if (parts.length === 2) {
    const cd = /^cd\s+(\S+)$/.exec(parts[0] as string)
    if (!cd) return null
    folder = cd[1] as string
  }
  const tokens = (parts[parts.length - 1] as string).split(/\s+/)
  if (tokens[0] !== 'bun' || tokens[1] !== 'test') return null
  if (/[|;<>$`*?]/.test(command)) return null
  const targets: string[] = []
  for (const token of tokens.slice(2)) {
    if (token.startsWith('-')) continue
    const path = normalize(join(folder, token))
    if (isAbsolute(path) || path.startsWith('..') || !existsSync(join(repoRoot, path))) return null
    targets.push(path.replace(/\/$/, ''))
  }
  return targets.length > 0 ? targets.sort() : null
}

/** What the repository's selection said about the change from the earlier head to the new one. */
export type CarrySelection = { tests: string[]; fallbacks: string[] }

/** Whether a pass of a command over `targets` still stands after a change whose selection is `selection`. */
export function passCarries(targets: readonly string[], selection: CarrySelection | null): boolean {
  if (selection === null || selection.fallbacks.length > 0) return false
  return !selection.tests.some((test) => targets.some((target) => test === target || test.startsWith(`${target}/`)))
}

/** The cache key of a command's most recent pass on any head of this worktree. */
export function carryKey(command: string, repoRoot: string): string {
  return `carry:${createHash('sha256').update(`${repoRoot}\n${command}`).digest('hex')}`
}

/**
 * The repository's selection for `base`..`head`, through its own command line, walking the full import closure. The
 * program is the branch's own, so it gets the short environment of a Test Plan command, never this process's.
 */
export function repositorySelectionBetween(repoRoot: string, base: string, head: string): CarrySelection | null {
  const script = join(repoRoot, 'scripts', 'test-suites', 'repository-selection.ts')
  if (!existsSync(script)) return null
  try {
    const out = execFileSync('bun', [script, '--base', base, '--head', head], {
      cwd: repoRoot,
      env: buildCheckEnv(undefined),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
      timeout: 120_000
    })
    const plan = JSON.parse(out) as {
      required?: { test: string }[]
      fallbacks?: { id: string; tests?: string[] }[]
    }
    return {
      tests: (plan.required ?? []).map((r) => r.test),
      fallbacks: (plan.fallbacks ?? []).filter((f) => (f.tests ?? []).length > 0).map((f) => f.id)
    }
  } catch {
    return null
  }
}

/** Whether `ancestor` is an ancestor of `head` in this repository. */
export function isAncestorCommit(repoRoot: string, ancestor: string, head: string): boolean {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', ancestor, head], { cwd: repoRoot, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/** One Test Plan line that runs a single named test: `bun test <file> -t '<name>'`. */
export type NamedTestLine = { command: string; file: string; name: string }

const NAMED_TEST_LINE = /^bun test (\S+) -t (?:'([^']+)'|"([^"]+)")$/

/**
 * The named-test lines of a frozen brief's Test Plan: each line of its first fenced block, with the trailing
 * `→ <observable>` dropped, that is exactly `bun test <file> -t '<name>'` with a repository-relative file. A line
 * of any other shape (more flags, several files, a shell operator, a path outside the repository) is not one.
 */
export function namedTestLines(brief: string): NamedTestLine[] {
  const located = locateTestPlanSection(brief)
  if (!located.found) return []
  const first = extractFencedBlocks(located.section)[0]
  if (!first) return []
  const lines: NamedTestLine[] = []
  for (const raw of first.content.split('\n')) {
    const arrow = raw.indexOf('→')
    const command = (arrow === -1 ? raw : raw.slice(0, arrow)).trim()
    const match = NAMED_TEST_LINE.exec(command)
    if (!match) continue
    const file = match[1] as string
    const name = (match[2] ?? match[3]) as string
    if (isAbsolute(file) || normalize(file).startsWith('..') || /[|;<>$`*?&]/.test(file)) continue
    lines.push({ command, file, name })
  }
  return lines
}

/** What one named-test run reported: Bun's exit status and its combined output. */
export type NamedTestRun = { status: number | null; output: string }

/**
 * Whether a named test is missing. It is when its file is absent, or when Bun itself reports that the name matched
 * no test. A matching test that fails is present: pass or fail belongs to the round tests.
 */
export function isMissingNamedTest(fileExists: boolean, run: NamedTestRun | null): boolean {
  if (!fileExists) return true
  return run !== null && /matched 0 tests/.test(run.output)
}

/** Runs one named test in `cwd` with no shell and a Test Plan command's short environment, for at most `timeoutMs`. */
export function runNamedTest(input: { cwd: string; file: string; name: string; timeoutMs: number }): NamedTestRun {
  try {
    const out = spawnSync('bun', ['test', input.file, '-t', input.name], {
      cwd: input.cwd,
      env: buildCheckEnv(undefined),
      encoding: 'utf8',
      timeout: input.timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return { status: out.status, output: `${out.stdout ?? ''}${out.stderr ?? ''}` }
  } catch (error) {
    return { status: null, output: String(error) }
  }
}

/** The named tests of `brief`'s Test Plan that the candidate in `cwd` does not hold, in the brief's order. */
export function missingNamedTests(
  brief: string,
  cwd: string,
  run: (input: { cwd: string; file: string; name: string; timeoutMs: number }) => NamedTestRun,
  timeoutMs: number
): NamedTestLine[] {
  return namedTestLines(brief).filter((line) => {
    const exists = existsSync(join(cwd, line.file))
    return isMissingNamedTest(exists, exists ? run({ cwd, file: line.file, name: line.name, timeoutMs }) : null)
  })
}

/** A command's last recorded pass: the head it ran on and its output. */
export type CarriedRecord = { head?: string; output: string }

/**
 * The pass of `command` carried to `head` from the last head it passed on, or `null` when it must run again. `select`
 * and `ancestor` default to the repository's own selection and git; a test hands in its own.
 */
export function carriedPass(input: {
  command: string
  repoRoot: string
  head: string
  record: CarriedRecord | undefined
  select?: (base: string, head: string) => CarrySelection | null
  ancestor?: (ancestor: string, head: string) => boolean
}): { output: string; from: string } | null {
  const earlier = input.record?.head
  if (!input.record || !earlier || earlier === input.head) return null
  const targets = testPlanTargets(input.command, input.repoRoot)
  if (!targets) return null
  const ancestor = input.ancestor ?? ((a, h) => isAncestorCommit(input.repoRoot, a, h))
  if (!ancestor(earlier, input.head)) return null
  const select = input.select ?? ((b, h) => repositorySelectionBetween(input.repoRoot, b, h))
  if (!passCarries(targets, select(earlier, input.head))) return null
  return {
    output: input.record.output,
    from: `the pass at \`${earlier.slice(0, 12)}\`, whose tests nothing changed since then reaches`
  }
}

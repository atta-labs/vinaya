#!/usr/bin/env bun
/**
 * The selection safety check: the permanent measurement that a test selection kept the tests a change needs.
 *
 * For each of the last N changes merged to the default branch (the first-parent commits of the checked-out branch;
 * the change is the commit against its first parent), the check
 *
 * 1. computes the selection CI made for the change — `ciSelection` from the change's base and head with the nearest
 *    read record, the rule-based selection and not the base guard's run-everything fallback;
 * 2. breaks the change on purpose with `scripts/ci/mutate-changes.ts` in a worktree of its own, installs and builds
 *    there (a file of the change whose broken code stops the build is written back as the head holds it), and runs every test of the inventory (Bun and Vitest alike, every placement) through the scheduler at its
 *    default concurrency — everything except the package-compatibility suite, which selection never skips and which
 *    so can never show a miss. Every runner has a name of its own, its part of the schedule included. A runner that
 *    ends without a trustworthy report does not stop the measurement: its tests count as failed for step 3;
 * 3. takes every test that failed on the mutated tree and was not in the selection, reruns it alone on the mutated
 *    tree and, when it still fails, alone on a second worktree of the change's own unmutated head — never the job's
 *    main checkout — and applies {@link judgeMisses}: a selection miss is a test that fails alone on the mutated tree
 *    and passes alone on the unmutated head. A test that does not fail again alone was flaky; one that also fails on
 *    the unmutated head was already broken. Neither is a miss. A test whose runner, alone on the mutated tree, again
 *    leaves no trustworthy report fails there; on the unmutated head such a runner leaves the change unmeasured.
 *
 * The command reports UNMEASURED when there is nothing to break, no reachable read record, or a failed step such
 * as a refused mutation or an interrupted runner on the unmutated head. For a failed command it includes the tail of both output
 * streams, with workflow command markers escaped in the log. It exits 1 for any selection miss, 2 if
 * measurement was blocked and there were no misses, or 0 if every change was measured without a miss or had
 * nothing to break. A MISS names the change, each missed test and the mutated line its failure message names
 * (`mutate-changes: <path>:<line> <function>`, read from the
 * runner's own report) or, when the report names none, the mutated functions in the files the test read; and for each
 * change it prints how many tests the selection held against how many the suite holds.
 *
 *   bun scripts/ci/safety-check.ts [--count <n>] [--only <index>] [--summary <file>]
 *
 * `--count` is how many changes back from HEAD (ten by default); `--only` measures one of them, by its position
 * (0 is the newest), which is how the nightly workflow runs one job per change.
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { type NativeGroup, plannedTests, type ReadRecord } from '@attalabs/test-selection'
import { readTestInventory, type InventoryView } from '../test-suites/inventory-check.ts'
import { nearestReachableRecord } from '../test-suites/read-records.ts'
import {
  buildTestSchedule,
  ciScheduleInput,
  GROUP_TIME_LIMIT_MS,
  readShardLists,
  runGroups,
  type RunResult,
  startRunner,
  testConcurrency
} from '../test-suites/schedule.ts'
import { ciSelection } from './impact-plan.ts'
import type { MutationReport } from './mutate-changes.ts'

/** The suite kind selection never skips: it has no miss to show. */
const SKIPPED_KIND = 'compatibility'

/** How many changes back from HEAD a run measures when `--count` is absent. */
export const DEFAULT_CHANGE_COUNT = 10

// ── The miss rules ─────────────────────────────────────────────────────────

export type TreeName = 'mutated' | 'head'

/** Why a failure outside the selection is, or is not, a selection miss. */
export type Verdict = 'miss' | 'not-reproduced' | 'already-failing'

export type Judgement = { test: string; verdict: Verdict }

/**
 * The miss rules. Of the tests that failed on the mutated tree, those the selection did not hold are rerun alone on
 * the mutated tree; one that does not fail again was flaky (`not-reproduced`). The ones that do are rerun alone on the
 * unmutated head; one that fails there too was already broken (`already-failing`). Only a test that fails alone on
 * the mutated tree and passes alone on the unmutated head is a `miss`. A failure inside the selection is never judged:
 * the selection kept that test. `failAlone` runs the given tests each alone on a tree and returns those that fail.
 */
export async function judgeMisses(input: {
  failed: readonly string[]
  selected: ReadonlySet<string>
  failAlone: (tree: TreeName, tests: string[]) => Promise<ReadonlySet<string>>
}): Promise<Judgement[]> {
  const outside = [...new Set(input.failed)].filter((test) => !input.selected.has(test)).sort()
  if (outside.length === 0) return []
  const reproduced = await input.failAlone('mutated', outside)
  const candidates = outside.filter((test) => reproduced.has(test))
  const brokenOnHead = candidates.length > 0 ? await input.failAlone('head', candidates) : new Set<string>()
  return outside.map((test) => ({
    test,
    verdict: !reproduced.has(test) ? 'not-reproduced' : brokenOnHead.has(test) ? 'already-failing' : 'miss'
  }))
}

type Unmeasured = { kind: 'no-mutation' | 'no-record' | 'failed-step'; reason: string }

/** Distinguishes a change with nothing to break from a measurement blocked before the tests could run. */
export function unmeasuredChange(input: {
  record: ReadRecord | null
  recordNote: string
  mutation: Pick<MutationReport, 'mutated' | 'unparsed'>
}): Unmeasured | null {
  if (input.mutation.unparsed.length > 0) {
    const errors = input.mutation.unparsed.map(({ file, error }) => `${file}: ${error}`).join('\n')
    return { kind: 'failed-step', reason: `the mutation tool could not parse its changes:\n${errors}` }
  }
  if (input.mutation.mutated.length === 0) {
    return {
      kind: 'no-mutation',
      reason: 'the mutation tool changed no function (nothing in the change is TypeScript code a test can run)'
    }
  }
  if (input.record === null) return { kind: 'no-record', reason: `no read record is reachable (${input.recordNote})` }
  return null
}

const MUTATION_TEXT = /mutate-changes: (\S+?):(\d+) ([^\n"]*)/g

function xmlText(text: string): string {
  return text
    .replace(/&#10;/g, '\n')
    .replace(/&#13;/g, '\r')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** The mutation texts (`<path>:<line> <function>`) a runner's report text carries, in order, each once. */
export function mutationTexts(report: string): string[] {
  const found: string[] = []
  for (const match of xmlText(report).matchAll(MUTATION_TEXT)) {
    const text = `${match[1]}:${match[2]} ${(match[3] as string).trim()}`
    if (!found.includes(text)) found.push(text)
  }
  return found
}

/**
 * What a miss names: the mutation lines its failure message carries, otherwise the mutated functions in the files
 * the test read (every mutated function when no record of the test says what it read).
 */
export function missEvidence(input: {
  messages: string | undefined
  reads: readonly string[] | undefined
  mutation: Pick<MutationReport, 'mutated'>
}): string {
  const lines = input.messages ? mutationTexts(input.messages) : []
  if (lines.length > 0) return lines.join('; ')
  const read = new Set(input.reads ?? [])
  const files = input.mutation.mutated.filter((m) => input.reads === undefined || read.has(m.file))
  const named = files.flatMap((m) => m.functions.map((f) => `${m.file}:${f.line} ${f.name}`))
  return named.length > 0
    ? `no mutation line in its report; mutated functions in files it read: ${named.join('; ')}`
    : 'no mutation line in its report, and it read no mutated file'
}

// ── Reports ────────────────────────────────────────────────────────────────

/**
 * The part of a Bun JUnit report that belongs to one test file: each top-level `<testsuite>` whose opening tag names
 * the file. A report with no such suite gives the whole text only when `alone` (the group holds just that file),
 * otherwise nothing, so another test's failure text is never attributed to this one.
 */
export function junitSuiteOf(xml: string, test: string, alone: boolean): string {
  const own: string[] = []
  let depth = 0
  let start = -1
  let keep = false
  for (const tag of xml.matchAll(/<(\/?)(testsuites|testsuite)\b([^>]*?)(\/?)>/g)) {
    const [whole, closing, name, attrs, selfClosing] = tag as unknown as [string, string, string, string, string]
    if (name === 'testsuites') continue
    const at = tag.index as number
    if (closing) {
      depth--
      if (depth === 0 && keep) own.push(xml.slice(start, at + whole.length))
      continue
    }
    if (depth === 0) {
      const file = /\bfile="([^"]*)"/.exec(attrs)?.[1] ?? /\bname="([^"]*)"/.exec(attrs)?.[1] ?? ''
      const path = xmlText(file)
      keep = path === test || path.endsWith(`/${test}`)
      start = at
      if (keep && selfClosing) own.push(whole)
    }
    if (!selfClosing) depth++
  }
  if (own.length > 0) return own.join('\n')
  return alone ? xml : ''
}

/** The failure text each file's Vitest JSON report carries, by file path relative to `root`. */
export function vitestFailureTexts(json: string, root: string): Map<string, string> {
  const out = new Map<string, string>()
  try {
    const report = JSON.parse(json) as {
      testResults?: { name?: string; message?: string; assertionResults?: { failureMessages?: string[] }[] }[]
    }
    for (const file of report.testResults ?? []) {
      if (typeof file.name !== 'string') continue
      const text = [file.message ?? '', ...(file.assertionResults ?? []).flatMap((a) => a.failureMessages ?? [])].join(
        '\n'
      )
      if (text.trim()) out.set(relative(root, file.name), text)
    }
  } catch {}
  return out
}

// ── The change ─────────────────────────────────────────────────────────────

export type ChangeResult = {
  head: string
  subject: string
  selected: number
  total: number
  /** `null` when measured. */
  unmeasured: Unmeasured | null
  misses: { test: string; evidence: string }[]
  /** Failures outside the selection that were not misses, with why. */
  notMisses: Judgement[]
  /** Files of the change left unbroken because the build runs their broken code. */
  unbroken: string[]
}

/** Read-record lookup keeps its own environment. Measurement subprocesses receive no forge tokens. */
function measurementEnv(): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(out)) if (key.startsWith('GIT_')) delete out[key]
  delete out.GH_TOKEN
  delete out.GITHUB_TOKEN
  return out
}

const COMMAND_TAIL_CHARS = 4096

/** A failed step: the message holds the tail of each stream, `output` both streams whole. */
export class CommandFailed extends Error {
  constructor(
    message: string,
    readonly output: string
  ) {
    super(message)
  }
}

/** Runs one step, retaining the tail of each stream independently if it fails. */
export function run(cwd: string, command: string, args: string[]): string {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', env: measurementEnv(), maxBuffer: 1 << 30 })
  if (result.status !== 0) {
    const failure = result.error?.message ?? (result.signal ? `signal ${result.signal}` : `exit ${result.status}`)
    const details = [`${[command, ...args].join(' ')} failed (${failure})`]
    for (const [stream, output] of [
      ['stdout', result.stdout],
      ['stderr', result.stderr]
    ]) {
      const tail = output?.trimEnd().slice(-COMMAND_TAIL_CHARS)
      if (tail) details.push(`${stream} tail:\n${tail}`)
    }
    throw new CommandFailed(details.join('\n'), `${result.stdout ?? ''}\n${result.stderr ?? ''}`)
  }
  return result.stdout
}

const say = (line: string) => process.stderr.write(`safety-check: ${line}\n`)

/**
 * The tree's schedule groups for `tests` (every test of the view that is not skipped when absent). The schedule makes
 * its group names per placement, and one run here holds every placement, so each name gets its placement in front.
 */
export function groupsFor(root: string, view: InventoryView, tests?: readonly string[]): NativeGroup[] {
  const pool = view.tests.filter((t) => t.kind !== SKIPPED_KIND && (tests === undefined || tests.includes(t.id)))
  const input = ciScheduleInput(
    { ...view, tests: pool } as InventoryView,
    tests === undefined
      ? { scope: 'all', reason: 'the safety check runs every test' }
      : { scope: 'selected', selected: [...tests], changed: [], native: [], wholeSuites: [] }
  )
  const schedule = buildTestSchedule({ view, shardLists: readShardLists(root, view), ...input })
  if (schedule.problems.length > 0)
    throw new Error(`the schedule is not sound: ${schedule.problems.map((p) => `${p.code} ${p.path}`).join('; ')}`)
  return Object.entries(schedule.placements).flatMap(([placement, groups]) =>
    (groups ?? []).map((group) => ({ ...group, id: `${placement}/${group.id}` }))
  )
}

type Failures = {
  /** Every test of a failed runner the report names, and every test of a runner in `untrusted`. */
  failed: string[]
  messages: Map<string, string>
  /** The runners that left no trustworthy report, by name, each with why. Empty on the unmutated head. */
  untrusted: Map<string, string[]>
}

/** A test verdict requires a runner that finished and left a trustworthy account of the run. */
export function assertRunnerReports(result: Pick<RunResult, 'problems' | 'outcomes'>): void {
  const details = result.problems.map(({ path, detail }) => `${path}: ${detail}`)
  const groupsWithProblems = new Set(result.problems.map(({ group }) => group))
  for (const outcome of result.outcomes ?? []) {
    if (!outcome.trusted && !groupsWithProblems.has(outcome.group))
      details.push(`${outcome.group}: the runner did not leave a trustworthy report`)
  }
  if (details.length > 0) throw new Error(`test runners did not complete measurement:\n${details.join('\n')}`)
}

/**
 * The scheduled runners that did not finish with a trustworthy report, by name, each with why. Throws when the names of
 * the run cannot be trusted: a problem of a runner nobody scheduled, or more than one report under one name.
 */
export function untrustedRunners(
  result: Pick<RunResult, 'problems' | 'outcomes'>,
  scheduled: ReadonlySet<string>
): Map<string, string[]> {
  const untrusted = new Map<string, string[]>()
  const refused: string[] = []
  for (const { code, group, path, detail } of result.problems) {
    const line = `${path}: ${detail}`
    if (group === undefined || !scheduled.has(group) || (code === 'duplicate' && path === group)) refused.push(line)
    else untrusted.set(group, [...(untrusted.get(group) ?? []), path === group ? detail : line])
  }
  for (const { group, trusted } of result.outcomes ?? []) {
    if (!trusted && !untrusted.has(group)) untrusted.set(group, ['the runner did not leave a trustworthy report'])
  }
  if (refused.length > 0) throw new Error(`test runners did not complete measurement:\n${refused.join('\n')}`)
  return untrusted
}

/**
 * Runs `groups` in `root`, keeping each failing test and the report text that names why. A runner without a trustworthy
 * report blocks the measurement on the unmutated head; on the mutated tree its tests count as failing.
 */
async function runAndCollect(
  root: string,
  tree: TreeName,
  groups: NativeGroup[],
  concurrency: number
): Promise<Failures> {
  const messages = new Map<string, string>()
  const result = await runGroups(root, groups, {
    // The runners execute merged-commit code: they get no forge token, which only the record fetch needs.
    env: measurementEnv(),
    log: () => {},
    groupTimeLimitMs: GROUP_TIME_LIMIT_MS,
    concurrency,
    onReport: (group, xml) => {
      for (const test of group.tests) {
        const own = junitSuiteOf(xml, test, group.tests.length === 1)
        if (own) messages.set(test, `${messages.get(test) ?? ''}\n${own}`)
      }
    },
    // A Vitest report is JSON in a file the command names; it is read when the runner has exited, before the
    // scheduler removes it.
    spawn: async (command, options) => {
      const exit = await startRunner(command, options)
      const out = command.find((arg) => arg.startsWith('--outputFile.json='))
      if (out) {
        try {
          for (const [file, text] of vitestFailureTexts(
            readFileSync(out.slice('--outputFile.json='.length), 'utf8'),
            root
          ))
            messages.set(file, `${messages.get(file) ?? ''}\n${text}`)
        } catch {}
      }
      return exit
    }
  })
  let untrusted = new Map<string, string[]>()
  if (tree === 'head') assertRunnerReports(result)
  else untrusted = untrustedRunners(result, new Set(groups.map((g) => g.id)))
  const byId = new Map(groups.map((g) => [g.id, g]))
  const failed = result.failedRunners.flatMap((id) => {
    const named = result.failedTests[id]
    return named === 'all' || named === undefined ? (byId.get(id)?.tests ?? []) : named
  })
  for (const id of untrusted.keys()) failed.push(...(byId.get(id)?.tests ?? []))
  return { failed: [...new Set(failed)].sort(), messages, untrusted }
}

/** Adds a detached worktree of `commit` at `dir`. */
function checkout(repoRoot: string, dir: string, commit: string): void {
  run(repoRoot, 'git', ['worktree', 'add', '--detach', dir, commit])
}

/** Installs the worktree's dependencies and builds the CLI, as the CI build job does for the `build`-placement tests. */
function installAndBuild(dir: string): void {
  run(dir, 'bun', ['install', '--frozen-lockfile'])
  run(dir, 'bun', ['run', '--cwd', 'apps/cli', 'build'])
}

/**
 * The file of `broken` whose mutation text the output of a failed build carries, the last one when it carries more, or
 * `null`. A line of source the runtime quotes (`throw "mutate-changes: …`) is not a thrown text.
 */
export function stoppingFile(output: string, broken: readonly string[]): string | null {
  let found: { file: string; at: number } | null = null
  for (const match of output.matchAll(/(?<!throw ")mutate-changes: ([^\n"]+?):\d+ /g)) {
    const file = match[1] as string
    if (broken.includes(file)) found = { file, at: match.index as number }
  }
  return found?.file ?? null
}

/** Where a measurement reads the selection and a tree's test inventory. */
export type MeasureSources = {
  select: (
    repoRoot: string,
    base: string,
    head: string
  ) => {
    selected: ReadonlySet<string>
    tests: InventoryView['tests']
    record: ReadRecord | null
    recordNote: string
  }
  inventory: (root: string) => InventoryView
}

const REPOSITORY_SOURCES: MeasureSources = {
  select: (repoRoot, base, head) => {
    const selection = ciSelection(repoRoot, base, head, (root, commit) => nearestReachableRecord(root, commit))
    return {
      selected: new Set(plannedTests(selection.plan)),
      tests: selection.view.tests,
      record: selection.records?.record ?? null,
      recordNote: selection.recordNote
    }
  },
  inventory: (root) => readTestInventory(root).head
}

/** Measures one change. Never throws: a change that cannot be measured is returned as unmeasured with why. */
export async function measureChange(
  repoRoot: string,
  head: string,
  sources: MeasureSources = REPOSITORY_SOURCES
): Promise<ChangeResult> {
  const result: ChangeResult = {
    head,
    subject: '',
    selected: 0,
    total: 0,
    unmeasured: null,
    misses: [],
    notMisses: [],
    unbroken: []
  }
  let scratch: string | undefined
  const trees: string[] = []
  try {
    result.subject = run(repoRoot, 'git', ['log', '-1', '--format=%s', head]).trim()
    const base = run(repoRoot, 'git', ['rev-parse', '--verify', `${head}^1`]).trim()
    const selection = sources.select(repoRoot, base, head)
    const { selected, record } = selection
    const total = selection.tests.filter((t) => t.kind !== SKIPPED_KIND)
    result.selected = total.filter((t) => selected.has(t.id)).length
    result.total = total.length

    // The mutation runs on the fresh checkout, before the install: the tool refuses a worktree that differs from the
    // head, and installing and building change no tracked file, but this keeps the order its contract states.
    const directory = mkdtempSync(join(tmpdir(), 'selection-safety-'))
    scratch = directory
    const mutatedDir = join(directory, 'mutated')
    say(`${head.slice(0, 12)}: mutating`)
    checkout(repoRoot, mutatedDir, head)
    trees.push(mutatedDir)
    const mutation = JSON.parse(
      run(repoRoot, 'bun', ['scripts/ci/mutate-changes.ts', '--base', base, '--head', head, '--worktree', mutatedDir])
    ) as MutationReport
    result.unmeasured = unmeasuredChange({ record, recordNote: selection.recordNote, mutation })
    if (result.unmeasured !== null) return result

    // A build that runs the broken code of a file stops there. That file is written back as the head holds it and the
    // build runs again: once per broken file at most, since each leaves the list.
    let broken = mutation.mutated
    for (;;) {
      try {
        installAndBuild(mutatedDir)
        break
      } catch (error) {
        const file =
          error instanceof CommandFailed
            ? stoppingFile(
                error.output,
                broken.map((m) => m.file)
              )
            : null
        if (file === null) throw error
        say(logLine(`${head.slice(0, 12)}: the build runs the broken code of ${file}; leaving it unbroken`))
        writeFileSync(join(mutatedDir, file), run(repoRoot, 'git', ['show', `${head}:${file}`]))
        broken = broken.filter((m) => m.file !== file)
        result.unbroken.push(file)
        if (broken.length === 0) {
          result.unmeasured = {
            kind: 'no-mutation',
            reason: 'nothing to break: the build runs the broken code of every file the mutation tool changed'
          }
          return result
        }
      }
    }
    const view = sources.inventory(mutatedDir)
    say(`${head.slice(0, 12)}: running ${result.total} test(s) on the mutated tree (${result.selected} selected)`)
    const full = await runAndCollect(mutatedDir, 'mutated', groupsFor(mutatedDir, view), testConcurrency())
    for (const [runner, why] of full.untrusted) say(logLine(`${head.slice(0, 12)}: ${runner}: ${why.join('; ')}`))
    say(
      `${head.slice(0, 12)}: ${full.failed.length} test(s) failed on the mutated tree or had a runner without a ` +
        `trustworthy report (${full.untrusted.size} such runner(s))`
    )

    let headDir: string | null = null
    const failAlone = async (tree: TreeName, tests: string[]): Promise<ReadonlySet<string>> => {
      let root = mutatedDir
      if (tree === 'head') {
        if (headDir === null) {
          headDir = join(directory, 'head')
          checkout(repoRoot, headDir, head)
          trees.push(headDir)
          installAndBuild(headDir)
        }
        root = headDir
      }
      const failing = new Set<string>()
      const why =
        tree === 'mutated'
          ? 'left out by the selection, failed or without a trustworthy report in the full run'
          : 'they failed alone on the mutated tree'
      say(`${head.slice(0, 12)}: running ${tests.length} test(s) alone on the ${tree} tree: ${why}`)
      // One test per runner start, one runner at a time: each is alone.
      for (const test of tests) {
        const alone = await runAndCollect(root, tree, groupsFor(root, view, [test]), 1)
        if (!alone.failed.includes(test)) continue
        failing.add(test)
        // The full run's runner may have left no report to name the mutated line.
        const message = alone.messages.get(test)
        if (tree === 'mutated' && message) full.messages.set(test, `${full.messages.get(test) ?? ''}\n${message}`)
      }
      return failing
    }
    const judged = await judgeMisses({ failed: full.failed, selected, failAlone })
    for (const { test, verdict } of judged) {
      if (verdict !== 'miss') {
        result.notMisses.push({ test, verdict })
        continue
      }
      result.misses.push({
        test,
        evidence: missEvidence({
          messages: full.messages.get(test),
          reads: record?.tests[test]?.reads,
          mutation: { mutated: broken }
        })
      })
    }
    return result
  } catch (error) {
    result.unmeasured = {
      kind: 'failed-step',
      reason: `the check itself failed: ${error instanceof Error ? error.message : String(error)}`
    }
    return result
  } finally {
    for (const tree of trees)
      spawnSync('git', ['worktree', 'remove', '--force', tree], { cwd: repoRoot, env: measurementEnv() })
    if (scratch !== undefined) {
      spawnSync('git', ['worktree', 'prune'], { cwd: repoRoot, env: measurementEnv() })
      rmSync(scratch, { recursive: true, force: true })
    }
  }
}

// ── The report ─────────────────────────────────────────────────────────────

/** The report lines of one measured or unmeasured change. */
export function reportLines(result: ChangeResult): string[] {
  const name = [result.head.slice(0, 12), result.subject].filter(Boolean).join(' ')
  const counts = `selected ${result.selected} of ${result.total} tests`
  const unbroken =
    result.unbroken.length > 0 ? `; left unbroken, the build runs their broken code: ${result.unbroken.join(', ')}` : ''
  if (result.unmeasured !== null) {
    const [reason, ...details] = result.unmeasured.reason.split('\n')
    return [`UNMEASURED ${name} — ${counts}; ${reason}${unbroken}`, ...details.map((line) => `  ${line}`)]
  }
  if (result.misses.length === 0)
    return [
      `ok ${name} — ${counts}; no selection miss` +
        (result.notMisses.length > 0 ? ` (${result.notMisses.length} failure(s) outside it were not misses)` : '') +
        unbroken
    ]
  return [
    `MISS ${name} — ${counts}; ${result.misses.length} test(s) the selection left out fail on the mutated change${unbroken}`,
    ...result.misses.map((m) => `  ${m.test}: ${m.evidence}`)
  ]
}

/** A miss takes precedence when another change in the same run was unmeasured. */
export function exitStatus(results: readonly ChangeResult[]): 0 | 1 | 2 {
  if (results.some((result) => result.misses.length > 0)) return 1
  if (results.some(({ unmeasured }) => unmeasured !== null && unmeasured.kind !== 'no-mutation')) return 2
  return 0
}

/** Keep diagnostics inert in the Actions log, including the legacy command syntax. */
export function logLine(line: string): string {
  return line.replaceAll('\r', '\\r').replaceAll('\n', '\\n').replaceAll('::', ':\\x3a').replaceAll('##[', '#\\x23[')
}

/** Indent the entire report as Markdown code so child output cannot introduce markup. */
export function summaryBlock(lines: readonly string[]): string {
  return `\n${lines.map((line) => `    ${logLine(line)}`).join('\n')}\n\n`
}

function parseArgs(argv: readonly string[]): { count: number; only: number | null; summary: string | null } | null {
  const value = (flag: string) => {
    const at = argv.indexOf(flag)
    return at >= 0 ? argv[at + 1] : undefined
  }
  const count = value('--count') === undefined ? DEFAULT_CHANGE_COUNT : Number(value('--count'))
  const only = value('--only') === undefined ? null : Number(value('--only'))
  if (!Number.isInteger(count) || count < 1) return null
  if (only !== null && (!Number.isInteger(only) || only < 0 || only >= count)) return null
  return { count, only, summary: value('--summary') ?? null }
}

async function main(argv: readonly string[]): Promise<number> {
  const options = parseArgs(argv)
  if (options === null) {
    process.stderr.write('usage: safety-check.ts [--count <n>] [--only <index>] [--summary <file>]\n')
    return 2
  }
  const results: ChangeResult[] = []
  try {
    const repoRoot = run(process.cwd(), 'git', ['rev-parse', '--show-toplevel']).trim()
    const commits = run(repoRoot, 'git', ['rev-list', '--first-parent', `--max-count=${options.count}`, 'HEAD'])
      .split('\n')
      .filter(Boolean)
    const chosen = options.only === null ? commits : commits.slice(options.only, options.only + 1)
    if (chosen.length === 0) throw new Error('no commit found for the requested change')
    for (const head of chosen) {
      const result = await measureChange(repoRoot, head)
      results.push(result)
      const lines = reportLines(result)
      for (const line of lines) process.stdout.write(`${logLine(line)}\n`)
      if (options.summary) appendFileSync(options.summary, summaryBlock(lines))
    }
  } catch (error) {
    const [reason, ...details] = (error instanceof Error ? error.message : String(error)).split('\n')
    const lines = [`UNMEASURED run — ${reason}`, ...details.map((line) => `  ${line}`)].map(logLine)
    process.stdout.write(`${lines.join('\n')}\n`)
    return exitStatus(results) === 1 ? 1 : 2
  }
  return exitStatus(results)
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2))

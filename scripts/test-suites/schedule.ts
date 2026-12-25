#!/usr/bin/env bun
/**
 * This repository's CI test schedule: where each selected test runs, and the
 * run of one place's groups with a check of what each runner executed.
 *
 * {@link buildTestSchedule} takes the validated inventory view
 * (`readTestInventory` in `inventory-check.ts`) and an explicit set of
 * selected test identities, groups them with the selection library's
 * `groupNativeTests` — one group per test file ({@link FILES_PER_RUNNER}),
 * with its suite's own runner, working directory, configuration, preload and
 * environment — and places each group in one of the workflow's existing jobs
 * (`.github/workflows/ci.yml`):
 *
 * - `build` — a root suite's test: the repository suite, which the build
 *   job's unconditional inventory step runs, and the package-compatibility
 *   suite, which its unconditional compatibility step runs. No later job
 *   runs them again; they stay in the schedule's accounting all the same.
 * - `shard-<n>` — a Bun test of an owner the shard jobs run
 *   ({@link SHARD_OWNERS}). A CLI
 *   test keeps the shard its list (`apps/cli/tests/ci-shards/shard-<n>.txt`)
 *   names; every other one, sorted by identity, goes to the least-populated
 *   shard, ties to the lowest number. The count is files, never a duration.
 * - `shared` — a Vitest suite, or a Bun suite of any other owner: the
 *   shared-packages job.
 *
 * Location is decided by owner and runner, never by folder, so a suite moved
 * to another folder keeps its place. Nothing here selects: the CI adapter's
 * selection (`harness/processes/vinaya-strict/integration/ci-test-selection.ts --decision`) decides
 * which tests a pull request needs, and a push to the default branch passes
 * `--full`.
 *
 *   bun scripts/test-suites/schedule.ts --dry-run --full
 *     prints every scheduled test once, with its place, runner and working directory.
 *   bun scripts/test-suites/schedule.ts --run --placement <build|shard-N|shared> (--full [--reason <text>] | --decision <file>)
 *     runs that place's files, each in a runner process of its own under a
 *     per-file time limit ({@link GROUP_TIME_LIMIT_MS}), as many at once as
 *     `VINAYA_TEST_CONCURRENCY` says ({@link testConcurrency}; four at a
 *     time when it is unset, one after another at one), and fails when a runner fails, is
 *     interrupted, leaves no readable report, or reports a file it was not
 *     given or misses one it was.
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, posix } from 'node:path'
import {
  CI_SHARD_COUNT,
  CI_SHARD_LIST_OWNER,
  shardFileRelPath
} from '../../harness/processes/vinaya-strict/checks/ci-shard-membership.js'
import type { CiDecision } from '../../harness/processes/vinaya-strict/integration/ci-test-selection.js'
import {
  DEFAULT_CONFIGURATION,
  type ExecutionFacts,
  groupNativeTests,
  isReadRecord,
  type NativeGroup,
  type NativeProblem,
  type NativeTestRequest,
  validateExecutedIdentities,
  type WholeSuiteRequest
} from '@attalabs/test-selection'
import { testGroupEndLine, testGroupStartLine } from '../../harness/kernel/gates/ring0-hooks/pre-push/push-progress.js'
import { JUNIT_REPORT_ENV, junitRunConfig } from '../../harness/kernel/gates/ring0-hooks/pre-push/junit-store.js'
import {
  type FailedCase,
  MAX_RECORDED_CASE_ERROR_CHARS,
  MAX_RECORDED_FAILED_CASES
} from '../../harness/kernel/gates/ring0-hooks/pre-push/pre-push-failed-tests.js'
import { sanitizeForgeText } from '../../harness/processes/vinaya-strict/loops/dev-review/run-control/pr-facts.js'
import {
  createTestTempRun,
  removeTestTempRun,
  TEST_TEMP_ROOT_ENV,
  type TestTempRun
} from '../../harness/kernel/conformance/unit/test-temp.js'
import { resolveRealDeveloperDir } from '../../harness/kernel/isolation/confinement.js'
import { ROUND_TEST_FILE_CONCURRENCY } from '../../harness/processes/vinaya-strict/loops/dev-review/v2/round-test-lock.js'
import type { RoundTestAttempt } from '../../harness/processes/vinaya-strict/executing/actions.js'
import { type CiFileRuling, type RuleEnvironment, type RerunFile, ruleFailingFiles } from './file-rule.js'
import { passEntriesOfRun } from './repository-selection.js'
import { type InventoryView, readTestInventory, type TestIdentity } from './inventory-check.js'

export type Placement = 'build' | 'shared' | `shard-${number}`

/**
 * The most test files one scheduled runner start serves: one. The CI schedule and both local-run paths form their
 * groups with it, so a file that crashes, hangs or is stopped costs only its own result, while each group keeps its
 * suite's runner, working directory, configuration, environment and preload under a unique `#<k>of<n>` id.
 */
export const FILES_PER_RUNNER = 1

/**
 * The owners whose Bun tests the shard jobs run, by package name — so a
 * suite moved to another folder keeps its place: the CLI, whose files the
 * shard lists name (`CI_SHARD_LIST_OWNER`), the kernel and the process.
 */
export const SHARD_OWNERS: readonly string[] = [CI_SHARD_LIST_OWNER, '@attalabs/harness', '@attalabs/process-vinaya']

export type ScheduleEntry = { test: string; configuration: string; placement: Placement }

export type TestSchedule = {
  schema: 'vinaya.test-schedule'
  schemaVersion: 1
  /** Why this schedule runs everything, or `null` for a selected run. */
  reason: string | null
  shardCount: number
  /**
   * Each place's groups, in the order the grouping forms them. The command line lists and runs each place's groups
   * in {@link largestFilesFirst} order.
   */
  placements: Partial<Record<Placement, NativeGroup[]>>
  /** Every scheduled test under every configuration, once each, with its place. */
  accounting: ScheduleEntry[]
  /** The shard every shard-run test of the inventory belongs to — selected or not, so a selection never moves one. */
  assignments: Record<string, number>
  problems: NativeProblem[]
}

export type BuildTestScheduleInput = {
  view: InventoryView
  /** The selected tests: explicit identities, each with an optional configuration name. */
  selected: readonly NativeTestRequest[]
  /** Suites to run whole, each with its reason; their identities are expected executions. */
  wholeSuites?: readonly WholeSuiteRequest[]
  /** The shard lists, 1..n, each a list of paths relative to the listed owner's working directory. */
  shardLists: readonly (readonly string[])[]
  reason?: string | null
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

function isShardRun(identity: Pick<TestIdentity, 'owner' | 'runner' | 'kind'>): boolean {
  return identity.kind === 'workspace' && identity.runner === 'bun' && SHARD_OWNERS.includes(identity.owner)
}

/**
 * The shard of every shard-run test in the view: a listed CLI test keeps its
 * listed shard; every other one, sorted by identity, joins the shard with the
 * fewest files so far, the lowest number on a tie. A listed path that is not
 * a test of the listed owner, or one listed twice, is a problem.
 */
/** The summed size in bytes of a group's test files in the checkout; a file the checkout does not hold counts as zero. */
function groupFileBytes(repoRoot: string, group: NativeGroup): number {
  return group.tests.reduce(
    (sum, test) => sum + (statSync(join(repoRoot, test), { throwIfNoEntry: false })?.size ?? 0),
    0
  )
}

/**
 * The same groups, ordered by the summed size of their test files in the checkout, largest first, and groups of
 * equal size by their first test's path, then by id. Runners start in this order, so the longest files start first
 * and no long file runs alone at the end while the other runners are idle. The sizes are read when the plan is made;
 * a file the checkout does not hold counts as size zero and its group stays. No group is dropped, repeated or
 * changed, and no size or order is stored for a later run.
 */
export function largestFilesFirst(repoRoot: string, groups: readonly NativeGroup[]): NativeGroup[] {
  const sized = groups.map((group) => ({ group, bytes: groupFileBytes(repoRoot, group) }))
  sized.sort(
    (a, b) =>
      b.bytes - a.bytes || compare(a.group.tests[0] ?? '', b.group.tests[0] ?? '') || compare(a.group.id, b.group.id)
  )
  return sized.map((entry) => entry.group)
}

export function assignShards(
  view: InventoryView,
  shardLists: readonly (readonly string[])[]
): { assignments: Record<string, number>; problems: NativeProblem[] } {
  const problems: NativeProblem[] = []
  const listedSuite = view.suites.find((s) => s.owner === CI_SHARD_LIST_OWNER)
  const shardRun = view.tests.filter(isShardRun)
  const known = new Set(shardRun.map((t) => t.id))
  const assignments: Record<string, number> = {}
  const counts = shardLists.map(() => 0)
  shardLists.forEach((list, index) => {
    for (const entry of list) {
      const id = listedSuite && listedSuite.cwd !== '.' ? `${listedSuite.cwd}/${entry}` : entry
      if (!known.has(id) || view.tests.find((t) => t.id === id)?.owner !== CI_SHARD_LIST_OWNER) {
        problems.push({
          code: 'extra',
          path: id,
          detail: `listed in shard ${index + 1} but not a test of ${CI_SHARD_LIST_OWNER}`
        })
        continue
      }
      if (assignments[id] !== undefined) {
        problems.push({ code: 'duplicate', path: id, detail: `listed in shards ${assignments[id]} and ${index + 1}` })
        continue
      }
      assignments[id] = index + 1
      counts[index] = (counts[index] as number) + 1
    }
  })
  for (const identity of [...shardRun].sort((a, b) => compare(a.id, b.id))) {
    if (assignments[identity.id] !== undefined) continue
    let best = 0
    for (let i = 1; i < counts.length; i++) if ((counts[i] as number) < (counts[best] as number)) best = i
    assignments[identity.id] = best + 1
    counts[best] = (counts[best] as number) + 1
  }
  return { assignments, problems }
}

/**
 * The CI schedule for an explicit set of selected tests: grouped by the
 * selection library, each group placed once — a repository-owned group in
 * `build`, a shard-run group split across the shards by
 * {@link assignShards}, everything else in `shared`. Grouping never drops a
 * test; placement only says where it runs.
 */
export function buildTestSchedule(input: BuildTestScheduleInput): TestSchedule {
  const { view } = input
  const { assignments, problems } = assignShards(view, input.shardLists)
  const known = new Set(view.tests.map((t) => t.id))
  // A test the view does not hold has no owner-decided place: reported, never defaulted to a shard.
  const held = (identity: TestIdentity): boolean => {
    if (known.has(identity.id)) return true
    problems.push({ code: 'extra', path: identity.id, detail: 'selected but not a test the inventory holds' })
    return false
  }
  const placeOf = (identity: TestIdentity): Placement => {
    if (identity.kind !== 'workspace') return 'build'
    if (isShardRun(identity)) return `shard-${assignments[identity.id] as number}`
    return 'shared'
  }
  const requests = new Map<Placement, NativeTestRequest[]>()
  const wholes = new Map<Placement, WholeSuiteRequest[]>()
  const push = <T>(map: Map<Placement, T[]>, place: Placement, value: T) =>
    map.set(place, [...(map.get(place) ?? []), value])
  for (const request of input.selected) if (held(request)) push(requests, placeOf(request), request)
  for (const whole of input.wholeSuites ?? []) {
    const shardRun = whole.identities.filter((identity) => isShardRun(identity) && held(identity))
    // Bun takes exact file arguments, so a shard-run suite is never run whole: it is split like any selection.
    for (const identity of shardRun)
      push(requests, placeOf(identity), { ...identity, configuration: whole.configuration ?? DEFAULT_CONFIGURATION })
    const rest = whole.identities.filter((identity) => !isShardRun(identity) && held(identity))
    if (rest.length > 0) push(wholes, placeOf(rest[0] as TestIdentity), { ...whole, identities: rest })
  }

  const order = (place: Placement) =>
    place === 'build' ? 0 : place === 'shared' ? CI_SHARD_COUNT + 1 : Number(place.slice('shard-'.length))
  const places = [...new Set<Placement>([...requests.keys(), ...wholes.keys()])].sort((a, b) => order(a) - order(b))
  const placements: Partial<Record<Placement, NativeGroup[]>> = {}
  const accounting: ScheduleEntry[] = []
  for (const place of places) {
    const grouping = groupNativeTests({
      tests: requests.get(place) ?? [],
      wholeSuites: wholes.get(place) ?? [],
      universe: view.tests,
      maxFilesPerGroup: FILES_PER_RUNNER
    })
    problems.push(...grouping.problems)
    if (grouping.groups.length === 0) continue
    placements[place] = grouping.groups
    for (const group of grouping.groups)
      for (const test of group.tests) accounting.push({ test, configuration: group.configuration, placement: place })
  }
  accounting.sort((a, b) => compare(a.test, b.test) || compare(a.configuration, b.configuration))
  return {
    schema: 'vinaya.test-schedule',
    schemaVersion: 1,
    reason: input.reason ?? null,
    shardCount: input.shardLists.length,
    placements,
    accounting,
    assignments,
    problems
  }
}

/**
 * The schedule check: every expected test under every expected configuration
 * is placed exactly once, and nothing else is.
 */
export function checkSchedule(schedule: TestSchedule, expected: readonly NativeTestRequest[]): NativeProblem[] {
  const problems: NativeProblem[] = [...schedule.problems]
  const key = (test: string, configuration: string) => `${test}@${configuration}`
  const placed = new Map<string, number>()
  for (const entry of schedule.accounting)
    placed.set(key(entry.test, entry.configuration), (placed.get(key(entry.test, entry.configuration)) ?? 0) + 1)
  const wanted = new Set<string>()
  for (const r of expected) {
    const k = key(r.id, r.configuration ?? DEFAULT_CONFIGURATION)
    if (wanted.has(k)) problems.push({ code: 'duplicate', path: k, detail: 'expected twice' })
    wanted.add(k)
  }
  for (const [k, count] of placed) {
    if (!wanted.has(k)) problems.push({ code: 'extra', path: k, detail: 'scheduled but not expected' })
    else if (count > 1) problems.push({ code: 'duplicate', path: k, detail: `scheduled ${count} times` })
  }
  for (const k of [...wanted].sort())
    if (!placed.has(k)) problems.push({ code: 'missing', path: k, detail: 'expected but not scheduled' })
  return problems
}

// ── This repository's inputs ───────────────────────────────────────────────

/** The shard lists as committed, read from the listed owner's working directory. */
export function readShardLists(repoRoot: string, view: InventoryView): string[][] {
  const suite = view.suites.find((s) => s.owner === CI_SHARD_LIST_OWNER)
  if (!suite) return Array.from({ length: CI_SHARD_COUNT }, () => [])
  return Array.from({ length: CI_SHARD_COUNT }, (_, i) =>
    readFileSync(join(repoRoot, suite.cwd, shardFileRelPath(i + 1)), 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  )
}

/**
 * What a CI run schedules: every test under a run-everything decision — a
 * Vitest suite as one whole run, since its runner starts once per suite — and
 * otherwise exactly the selection's planned tests, the suites it runs whole as
 * whole-suite runs. A selected path the inventory does not know runs
 * everything, with that reason. No selection rule lives here.
 */
export function ciScheduleInput(
  view: InventoryView,
  decision: CiDecision
): { selected: NativeTestRequest[]; wholeSuites: WholeSuiteRequest[]; reason: string | null } {
  const everything = (reason: string) => {
    const whole: WholeSuiteRequest[] = view.suites.flatMap((suite) =>
      suite.runner === 'vitest'
        ? [
            {
              suite: suite.id,
              reason: `every test runs: ${reason}`,
              identities: view.tests.filter((t) => t.suite === suite.id)
            }
          ]
        : []
    )
    const wholeIds = new Set(whole.flatMap((w) => w.identities.map((t) => t.id)))
    return { selected: view.tests.filter((t) => !wholeIds.has(t.id)), wholeSuites: whole, reason }
  }
  if (decision.scope === 'all') return everything(decision.reason)
  const byId = new Map(view.tests.map((t) => [t.id, t]))
  const ids = [...new Set([...decision.selected, ...(decision.native ?? [])])].sort()
  const unknown = ids.find((id) => !byId.has(id))
  if (unknown) return everything(`the selection names ${unknown}, which the test inventory does not hold`)
  const planned = new Set(ids)
  const whole: WholeSuiteRequest[] = (decision.wholeSuites ?? []).flatMap((w) => {
    const identities = w.tests.filter((id) => planned.has(id)).map((id) => byId.get(id) as TestIdentity)
    return identities.length === 0 ? [] : [{ suite: w.suite, reason: w.reason, identities }]
  })
  const wholeIds = new Set(whole.flatMap((w) => w.identities.map((t) => t.id)))
  const selected = ids.filter((id) => !wholeIds.has(id)).map((id) => byId.get(id) as TestIdentity)
  return { selected, wholeSuites: whole, reason: null }
}

// ── Running one place ──────────────────────────────────────────────────────

/** Decodes the five XML entities Bun's JUnit writer escapes. */
function xmlText(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/**
 * The files a Bun JUnit report says executed: the `file` of each top-level
 * `<testsuite>` — one per test file — as written, repeats kept. `null` when
 * the text is not a Bun JUnit report.
 */
export function bunJunitFiles(xml: string): string[] | null {
  if (!/<testsuites\b/.test(xml)) return null
  const files: string[] = []
  let depth = 0
  for (const tag of xml.matchAll(/<(\/?)(testsuites|testsuite)\b([^>]*?)(\/?)>/g)) {
    const [, closing, name, attrs, selfClosing] = tag as unknown as [string, string, string, string, string]
    if (name === 'testsuites') continue
    if (closing) {
      depth--
      continue
    }
    if (depth === 0) {
      const file = /\bfile="([^"]*)"/.exec(attrs)?.[1]
      if (file !== undefined) files.push(xmlText(file))
    }
    if (!selfClosing) depth++
  }
  return depth === 0 ? files : null
}

/**
 * The files a Bun JUnit report says failed: the `file` of each top-level
 * `<testsuite>` whose `failures` or `errors` count is above zero, as written.
 * `null` when the text is not a Bun JUnit report.
 */
export function bunJunitFailedFiles(xml: string): string[] | null {
  const failures = bunJunitFailures(xml)
  return failures === null ? null : failures.files.filter((entry) => entry.count > 0).map((entry) => entry.file)
}

/** `failures` plus `errors` of a JUnit tag's attributes; an attribute the tag omits counts as zero. */
function failureCount(attrs: string): number {
  const count = (attr: string) => Number(new RegExp(`\\b${attr}="(\\d+)"`).exec(attrs)?.[1] ?? 0)
  return count('failures') + count('errors')
}

/**
 * A Bun JUnit report's failure totals: the `<testsuites>` element's own `failures` plus `errors`, and each top-level
 * `<testsuite>`'s file, as written, with its own. `null` when the text is not a Bun JUnit report.
 */
export function bunJunitFailures(xml: string): { total: number; files: { file: string; count: number }[] } | null {
  if (!/<testsuites\b/.test(xml)) return null
  const files: { file: string; count: number }[] = []
  let total = 0
  let depth = 0
  for (const tag of xml.matchAll(/<(\/?)(testsuites|testsuite)\b([^>]*?)(\/?)>/g)) {
    const [, closing, name, attrs, selfClosing] = tag as unknown as [string, string, string, string, string]
    if (name === 'testsuites') {
      if (!closing) total = failureCount(attrs)
      continue
    }
    if (closing) {
      depth--
      continue
    }
    if (depth === 0) {
      const file = /\bfile="([^"]*)"/.exec(attrs)?.[1]
      if (file !== undefined) files.push({ file: xmlText(file), count: failureCount(attrs) })
    }
    if (!selfClosing) depth++
  }
  return depth === 0 ? { total, files } : null
}

/**
 * A Vitest JSON report's failure totals: its failed suite and test counts (zero when omitted), its `success`, and each
 * failed file, as written, with its own failed test count. `null` when the text is not one.
 */
export function vitestJsonFailures(text: string): {
  failedSuites: number
  failedTests: number
  success: unknown
  files: { file: string; failedTests: number }[]
} | null {
  try {
    const report = JSON.parse(text) as {
      numFailedTestSuites?: unknown
      numFailedTests?: unknown
      success?: unknown
      testResults?: { name?: unknown; status?: unknown; assertionResults?: { status?: unknown }[] }[]
    }
    if (!Array.isArray(report.testResults)) return null
    const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
    return {
      failedSuites: number(report.numFailedTestSuites),
      failedTests: number(report.numFailedTests),
      success: report.success,
      files: report.testResults
        .filter((r) => r.status === 'failed' && typeof r.name === 'string')
        .map((r) => ({
          file: r.name as string,
          failedTests: Array.isArray(r.assertionResults)
            ? r.assertionResults.filter((a) => a?.status === 'failed').length
            : 0
        }))
    }
  } catch {
    return null
  }
}

/** The files a Vitest JSON report says failed, as written; `null` when the text is not one. */
export function vitestJsonFailedFiles(text: string): string[] | null {
  try {
    const report = JSON.parse(text) as { testResults?: { name?: unknown; status?: unknown }[] }
    if (!Array.isArray(report.testResults)) return null
    return report.testResults
      .filter((r) => r.status === 'failed' && typeof r.name === 'string')
      .map((r) => r.name as string)
  } catch {
    return null
  }
}

/** A JUnit attribute or body text as it was before the writer escaped it: numeric references, line breaks included. */
function xmlDecoded(text: string): string {
  const point = (code: number): string =>
    Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  return xmlText(
    text
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => point(Number.parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, digits: string) => point(Number(digits)))
  )
}

/** The name of a failure that belongs to no test case: the placeholder Bun gives a failing hook. */
const UNNAMED_CASE = '(unnamed)'

/**
 * The failing cases a Bun JUnit report holds, in report order: each `<testcase>` with a `<failure>` or `<error>`,
 * under the `file` of its top-level `<testsuite>`, as written. A case's name is its own with its enclosing blocks
 * before it, outermost first, joined as Bun prints them; a failing hook is the case `(unnamed)`. Its error is the
 * element's text, which starts with the error and holds the stack, or, for an empty element (a case that timed out),
 * its type and message. Attribute and body text are read unescaped. None when the text is not a Bun JUnit report.
 */
export function bunJunitFailingCases(xml: string): { file: string; name: string; error: string }[] {
  if (!/<testsuites\b/.test(xml)) return []
  const found: { file: string; name: string; error: string }[] = []
  const attr = (attrs: string, name: string): string | undefined => {
    const value = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs)?.[1]
    return value === undefined ? undefined : xmlDecoded(value)
  }
  // The suites the reader is inside: the file's own first, then each enclosing block.
  const suites: { name: string; file: string | undefined }[] = []
  let current: { name: string; taken: boolean } | null = null
  const token =
    /<(\/?)(testsuite|testcase)\b([^>]*?)(\/?)>|<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:failure|error)>)/g
  for (const match of xml.matchAll(token)) {
    const [, closing, element, attrs = '', selfClosing, failure, failureAttrs = '', body] = match
    if (failure !== undefined) {
      const file = suites[0]?.file
      if (current === null || current.taken || file === undefined) continue
      current.taken = true
      const text = body === undefined ? '' : xmlDecoded(body).trim()
      const typed = [attr(failureAttrs, 'type'), attr(failureAttrs, 'message')].filter(
        (part): part is string => part !== undefined && part !== ''
      )
      const name = [...suites.slice(1).map((suite) => suite.name), current.name].join(' > ')
      found.push({ file, name, error: text !== '' ? text : typed.join(': ') })
      continue
    }
    if (element === 'testsuite') {
      if (closing) suites.pop()
      else if (!selfClosing) suites.push({ name: attr(attrs, 'name') ?? '', file: attr(attrs, 'file') })
      continue
    }
    if (closing) current = null
    else current = selfClosing ? null : { name: attr(attrs, 'name') ?? UNNAMED_CASE, taken: false }
  }
  return found
}

/**
 * The failing cases a Vitest JSON report holds, in report order, under each failed file's name as written: every
 * failed assertion by its full name with its failure messages, and, for a failed file that names no failed assertion
 * (it did not load), the file's own message as the case `(unnamed)`. A failed file with neither gives nothing. None
 * when the text is not a Vitest JSON report.
 */
export function vitestJsonFailingCases(text: string): { file: string; name: string; error: string }[] {
  let report: { testResults?: unknown }
  try {
    report = JSON.parse(text) as { testResults?: unknown }
  } catch {
    return []
  }
  if (report === null || typeof report !== 'object' || !Array.isArray(report.testResults)) return []
  const found: { file: string; name: string; error: string }[] = []
  for (const result of report.testResults as {
    name?: unknown
    status?: unknown
    message?: unknown
    assertionResults?: unknown
  }[]) {
    if (result?.status !== 'failed' || typeof result.name !== 'string') continue
    const assertions = (Array.isArray(result.assertionResults) ? result.assertionResults : []) as {
      status?: unknown
      fullName?: unknown
      title?: unknown
      failureMessages?: unknown
    }[]
    const failed = assertions.filter((assertion) => assertion?.status === 'failed')
    for (const assertion of failed) {
      const named = [assertion.fullName, assertion.title].find(
        (value): value is string => typeof value === 'string' && value.trim() !== ''
      )
      const messages = Array.isArray(assertion.failureMessages)
        ? assertion.failureMessages.filter((message): message is string => typeof message === 'string')
        : []
      found.push({ file: result.name, name: named?.trim() ?? UNNAMED_CASE, error: messages.join('\n').trim() })
    }
    if (failed.length === 0 && typeof result.message === 'string' && result.message.trim() !== '')
      found.push({ file: result.name, name: UNNAMED_CASE, error: result.message.trim() })
  }
  return found
}

/**
 * The failing cases of one file as a recorded result keeps them. Each name and each error is untrusted test output:
 * it passes whole through the forge-text sanitizer and is cut only afterwards, so a secret the cut would split is
 * redacted first. At most ten cases are kept, each error at most 1,200 characters; the cases left out are counted,
 * on top of `omitted`, the count an earlier bounding already left out.
 */
export function boundedFailedCases(
  cases: readonly FailedCase[],
  omitted = 0
): { cases: FailedCase[]; omitted?: number } {
  const kept = cases.slice(0, MAX_RECORDED_FAILED_CASES).map((entry) => ({
    name: sanitizeForgeText(entry.name, 200),
    error: sanitizeForgeText(entry.error, MAX_RECORDED_CASE_ERROR_CHARS)
  }))
  const left = Math.max(0, omitted) + Math.max(0, cases.length - MAX_RECORDED_FAILED_CASES)
  return { cases: kept, ...(left > 0 ? { omitted: left } : {}) }
}

/**
 * The files a Bun JUnit report names, as the execution check reads them.
 * Bun writes each entry's `file` relative to the process's working directory
 * at the moment it writes it, and starts a new top-level suite for the same
 * file once a test changes directory — so one file can appear twice, the
 * second time relative to wherever the test moved (the repository root, or an
 * absolute path). Each relative entry is matched to a scheduled test of the
 * group read from the group's folder, from the repository root, or as the
 * tail of a path that climbed out of either; one that matches none is kept as
 * written, and the check refuses it as extra. Entries naming the same file
 * within this one report are one execution; a second runner start of the
 * group is still a second report, which the check refuses.
 */
export function bunReportedFiles(
  group: NativeGroup,
  written: readonly string[] | null,
  repoRoot: string
): string[] | null {
  if (written === null) return null
  const resolved = written.map((entry) => {
    const slashed = entry.replace(/\\/g, '/')
    if (slashed.startsWith('/') || /^[A-Za-z]:\//.test(slashed)) return slashed
    const fromCwd = posix.normalize(group.cwd === '.' ? slashed : `${group.cwd}/${slashed}`)
    const fromRoot = posix.normalize(slashed)
    const climbed = fromRoot.replace(/^(\.\.\/)+/, '')
    const match = group.tests.find(
      (id) => id === fromCwd || id === fromRoot || climbed === id || climbed.endsWith(`/${id}`)
    )
    return match ? join(repoRoot, match) : slashed
  })
  return [...new Set(resolved)]
}

/** The files a Vitest JSON report says executed, as written; `null` when the text is not one. */
export function vitestJsonFiles(text: string): string[] | null {
  try {
    const report = JSON.parse(text) as { testResults?: { name?: unknown }[] }
    if (!Array.isArray(report.testResults)) return null
    const names = report.testResults.map((r) => r.name)
    return names.every((n): n is string => typeof n === 'string') ? names : null
  } catch {
    return null
  }
}

/**
 * The command and environment that start one group's runner in `cwd`, its report written to `report`. A Bun run gets
 * its own copy of the folder's configuration naming `report` (`junitRunConfig`), so runs started together in one
 * folder never share a report; without one it falls back to the shared link the preload points at `report`.
 */
export function runnerLaunch(
  group: NativeGroup,
  report: string,
  cwd: string
): { command: string[]; env: Record<string, string> } {
  const command = runnerCommand(group, report)
  const own = group.runner === 'bun' ? junitRunConfig(cwd, report) : null
  if (!own) return { command, env: { [JUNIT_REPORT_ENV]: report } }
  return { command: [command[0] as string, ...own.args, ...command.slice(1)], env: own.env }
}

/** The command that starts one group's runner, with its own report written to `report`. */
export function runnerCommand(group: NativeGroup, report: string): string[] {
  if (group.runner === 'bun') {
    const timeout = group.environment.timeoutMs
    return [
      'bun',
      'test',
      ...(typeof timeout === 'number' ? [`--timeout=${timeout}`] : []),
      ...(group.environment.isolate === true ? ['--isolate'] : []),
      '--reporter=junit',
      `--reporter-outfile=${report}`,
      ...group.args
    ]
  }
  return [
    // The installed, lockfile-pinned Vitest only: a folder that cannot resolve one fails, never downloads one.
    'bunx',
    '--no-install',
    'vitest',
    'run',
    '--reporter=default',
    '--reporter=json',
    `--outputFile.json=${report}`,
    ...group.exclude.flatMap((path) => ['--exclude', path]),
    ...group.args
  ]
}

export type RunResult = {
  failedRunners: string[]
  problems: NativeProblem[]
  executions: ExecutionFacts[]
  /**
   * For each failed runner, the repository-relative tests its report says
   * failed — or `'all'` when it names none (a crash, an error outside a file,
   * no readable report), so a failure is never read as nothing failing.
   */
  failedTests: Record<string, string[] | 'all'>
  /** What each group that ended proved, in run order; a group with none proved nothing. */
  outcomes?: GroupOutcome[]
  /** Groups whose runner failed naming files and then passed on one more run, with those files; none hidden. */
  passedOnRetry?: { group: string; failed: string[] }[]
}

/**
 * What one runner group proved. A test is confirmed only when the group's report lists it as executed once, does not
 * name it failing, and the runner is trusted: it exited zero, or it exited non-zero, named at least one failing file,
 * and its report's own failure totals are fully accounted for by the files it named. Every other scheduled test of
 * the group is an obligation: all of them for an untrusted runner, a runner that left no readable report, or a report
 * with an extra or duplicate execution; for a trusted one, its named failing tests and each scheduled file its report
 * does not list.
 */
export type GroupOutcome = {
  group: string
  /** Repository-relative scheduled tests the report lists as executed once. */
  executed: string[]
  /** Repository-relative scheduled tests the report names failing. */
  failed: string[]
  /** Repository-relative scheduled tests a readable report does not list. */
  unreported: string[]
  trusted: boolean
  confirmed: string[]
  obligations: string[]
  /**
   * For each scheduled test the report names failing with at least one failing case, those cases and each one's own
   * error, sanitized and bounded ({@link boundedFailedCases}). Absent when the report named no failing case.
   */
  failures?: GroupFailure[]
}

/** One failing scheduled test of a group, repository-relative, with the failing cases its runner's report holds. */
export type GroupFailure = { test: string; cases: FailedCase[]; omitted?: number }

/** What one runner start left: its exit, and its report's text, when it left one. */
export type GroupRun = { status: number | null; signal: string | null; report: string | null }

/** What one group's run confirms, and what stays an obligation, under {@link GroupOutcome}'s rule. */
export function groupOutcomeOf(
  group: NativeGroup,
  run: GroupRun,
  repoRoot: string,
  roots: readonly string[]
): GroupOutcome {
  const untrusted = (
    executed: string[] = [],
    failed: string[] = [],
    unreported: string[] = [],
    failures: GroupFailure[] = []
  ): GroupOutcome => ({
    group: group.id,
    executed,
    failed,
    unreported,
    trusted: false,
    confirmed: [],
    obligations: [...group.tests],
    ...(failures.length > 0 ? { failures } : {})
  })
  if (run.signal || run.report === null) return untrusted()
  const text = run.report
  const files = group.runner === 'bun' ? bunReportedFiles(group, bunJunitFiles(text), repoRoot) : vitestJsonFiles(text)
  if (files === null) return untrusted()
  const validation = validateExecutedIdentities([group], [{ group: group.id, outcome: 'completed', files }], { roots })
  const suffix = `@${group.configuration}`
  const executed = validation.executed.map((id) => (id.endsWith(suffix) ? id.slice(0, -suffix.length) : id))
  const unreported = validation.problems.filter((p) => p.code === 'missing').map((p) => p.path)
  const irregular = validation.problems.some((p) => p.code !== 'missing')

  // Every failing entry, mapped to the group's own test; an entry that maps to none is a failure no file accounts for.
  const failures =
    group.runner === 'bun'
      ? (bunJunitFailures(text)?.files ?? []).filter((e) => e.count > 0).map((e) => ({ file: e.file, count: e.count }))
      : (vitestJsonFailures(text)?.files ?? []).map((e) => ({ file: e.file, count: e.failedTests }))
  const mapped = failures.map((e) => ({ ...e, id: scheduledTestOf(group, e.file, repoRoot) }))
  const failed = [...new Set(mapped.flatMap((e) => (e.id === null ? [] : [e.id])))].sort()
  // Each failing file's cases and their own errors, from the same report text; a file with no case read has none.
  const casesOf = new Map<string, FailedCase[]>()
  for (const entry of group.runner === 'bun' ? bunJunitFailingCases(text) : vitestJsonFailingCases(text)) {
    const id = scheduledTestOf(group, entry.file, repoRoot)
    if (id === null || !failed.includes(id)) continue
    casesOf.set(id, [...(casesOf.get(id) ?? []), { name: entry.name, error: entry.error }])
  }
  const failingCases: GroupFailure[] = failed.flatMap((test) => {
    const cases = casesOf.get(test)
    return cases === undefined ? [] : [{ test, ...boundedFailedCases(cases) }]
  })
  if (irregular) return untrusted(executed, failed, unreported, failingCases)

  let trusted = run.status === 0
  if (!trusted && failed.length > 0 && mapped.every((e) => e.id !== null)) {
    if (group.runner === 'bun') {
      const totals = bunJunitFailures(text)
      trusted = totals !== null && totals.total <= mapped.reduce((n, e) => n + e.count, 0)
    } else {
      const totals = vitestJsonFailures(text)
      trusted =
        totals !== null &&
        totals.success !== true &&
        totals.failedSuites <= mapped.length &&
        totals.failedTests <= mapped.reduce((n, e) => n + e.count, 0)
    }
  }
  // Under `--isolate` every file runs in its own context, so an error a file throws outside its tests (Bun's "unhandled
  // error between tests") cannot come from another file: Bun drops that file from the report and exits non-zero. When
  // the report names no failure and the only gap is files it does not list, the listed passes stand and only the
  // unlisted files stay obligations. Without `--isolate` such an error may come from any file, so the group stays
  // untrusted.
  if (
    !trusted &&
    group.runner === 'bun' &&
    group.environment.isolate === true &&
    failures.length === 0 &&
    unreported.length > 0 &&
    bunJunitFailures(text)?.total === 0
  )
    trusted = true
  if (!trusted) return untrusted(executed, failed, unreported, failingCases)
  const unconfirmed = new Set([...failed, ...unreported])
  const confirmed = executed.filter((id) => !unconfirmed.has(id))
  const kept = new Set(confirmed)
  return {
    group: group.id,
    executed,
    failed,
    unreported,
    trusted: true,
    confirmed,
    obligations: group.tests.filter((id) => !kept.has(id)),
    ...(failingCases.length > 0 ? { failures: failingCases } : {})
  }
}

/** The group's own test a report entry names, repository-relative, or `null`. */
function scheduledTestOf(group: NativeGroup, written: string, repoRoot: string): string | null {
  const resolved = bunReportedFiles(group, [written], repoRoot)?.[0] ?? written
  const slashed = resolved.replace(/\\/g, '/')
  const roots = [repoRoot, realpathSync(repoRoot)].map((root) => `${root.replace(/\\/g, '/').replace(/\/+$/, '')}/`)
  const root = roots.find((r) => slashed.startsWith(r))
  const id = root
    ? slashed.slice(root.length)
    : posix.normalize(group.cwd === '.' ? slashed : `${group.cwd}/${slashed}`)
  return group.tests.includes(id) ? id : null
}

/**
 * The longest one runner start may take before it is stopped and run once more, on CI, a local push and a review
 * round alike. Every scheduled runner serves one file ({@link FILES_PER_RUNNER}), so this is a per-file limit: the
 * slowest file takes about eight and a half minutes on a quiet machine and files run two to three times slower
 * under load.
 */
export const GROUP_TIME_LIMIT_MS = 15 * 60_000

/**
 * The setting that decides how many one-file runners the scheduler keeps running at once — on CI, a local push, a
 * review round and the exact receipt command alike. A positive integer; four when unset; one runs one runner after
 * another. A review round sets it itself, to the N its round-test slot counts.
 */
export const TEST_CONCURRENCY_ENV = 'VINAYA_TEST_CONCURRENCY'

/**
 * How many runners run at once when {@link TEST_CONCURRENCY_ENV} is unset: four, the same N the review round passes
 * and its round-test slot rule counts (the round-test lock's `ROUND_TEST_FILE_CONCURRENCY`), so the two cannot drift.
 */
export const DEFAULT_TEST_CONCURRENCY = ROUND_TEST_FILE_CONCURRENCY

/**
 * The number of runners to keep running at once, read from {@link TEST_CONCURRENCY_ENV}: its value as a positive
 * integer written in plain decimal digits, or {@link DEFAULT_TEST_CONCURRENCY} when it is unset. Any other value —
 * empty, zero, negative, fractional, padded or not a number — throws an error naming the setting, so a run refuses
 * rather than guessing.
 */
export function testConcurrency(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const raw = env[TEST_CONCURRENCY_ENV]
  if (raw === undefined) return DEFAULT_TEST_CONCURRENCY
  const value = Number(raw)
  if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(value))
    throw new Error(
      `${TEST_CONCURRENCY_ENV} must be a positive integer (the most test runners running at once), and it is ${JSON.stringify(raw)}`
    )
  return value
}

/**
 * The runners' `PATH` with the real `git` ahead of macOS's `/usr/bin/git`. That file is Apple's `xcrun` wrapper: it
 * finds and starts the real program on every call, several times the cost of `git` itself, and the suites start `git`
 * thousands of times. The developer tools folder goes right before the first `/usr/bin` entry, so every entry already
 * ahead of it keeps winning. The path is returned as it came when it names no `/usr/bin`, already names the folder
 * ahead of it, or there is no developer folder, as on Linux.
 */
export function realGitPath(path: string | undefined, developerDir: string | null): string | undefined {
  if (path === undefined || developerDir === null) return path
  const entries = path.split(delimiter)
  const wrapper = entries.indexOf('/usr/bin')
  const tools = join(developerDir, 'usr', 'bin')
  if (wrapper === -1 || entries.slice(0, wrapper).includes(tools)) return path
  return [...entries.slice(0, wrapper), tools, ...entries.slice(wrapper)].join(delimiter)
}

/** The repository id a scheduler's own test-temp run root is filed under: the id this repository's fixtures use. */
export const SCHEDULE_TEST_TEMP_REPO_ID = 'vinaya'

/**
 * The test-temp root a run hands its runners: the caller's own `VINAYA_TEST_TMP` when the environment sets one (kept,
 * and never removed here), otherwise a fresh owned run directory under the test-temp module's disk-backed default
 * base (`createTestTempRun`, which falls back to the OS temp directory when that base is read-only). Every fixture
 * directory and abandoned-run sweep of the run's tests then lives inside it, so two runs on one machine never see
 * each other's directories; a root left by a killed scheduler carries its owner marker, and a later sweep removes it.
 */
export function runTestTempRoot(
  env: NodeJS.ProcessEnv,
  create: () => TestTempRun = () => createTestTempRun(SCHEDULE_TEST_TEMP_REPO_ID)
): { root: string; created: TestTempRun | null } {
  const set = env[TEST_TEMP_ROOT_ENV]
  if (set !== undefined && set !== '') return { root: set, created: null }
  const created = create()
  return { root: created.dir, created }
}

/** Removes a run root this run created, reporting each directory it could not remove. */
function releaseTestTempRoot(run: TestTempRun, log: (line: string) => void): void {
  for (const { dir, error } of removeTestTempRun(run).failed)
    log(`vinaya schedule: could not remove the run's test-temp root ${dir}: ${error}`)
}

/** The file-level data file, repository-relative: its `outside-call` list names the tests that may reach the real `gh`. */
export const FILE_LEVEL_TESTS_PATH = posix.join('scripts', 'test-suites', 'file-level-tests.json')

/** The `gh` stand-in a scheduled runner finds first on its `PATH`: the one beside this module. */
export const GH_GUARD_SOURCE = join(import.meta.dirname, 'gh-guard', 'gh')

/**
 * The tests on the `outside-call` list of the file-level data file: the ones that still run with the real `gh`. A
 * repository with no data file, or no such list, has none.
 */
export function outsideCallTests(repoRoot: string): Set<string> {
  const file = join(repoRoot, FILE_LEVEL_TESTS_PATH)
  if (!existsSync(file)) return new Set()
  const lists = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, string> | undefined>
  return new Set(Object.keys(lists['outside-call'] ?? {}))
}

/**
 * Puts a copy of the `gh` stand-in in `dir` and returns `dir`, or `null` when the repository has no stand-in. The
 * copy records its calls in the `calls` file beside it.
 */
function placeGhGuard(dir: string): string | null {
  const source = GH_GUARD_SOURCE
  if (!existsSync(source)) return null
  mkdirSync(dir, { recursive: true })
  const target = join(dir, 'gh')
  copyFileSync(source, target)
  chmodSync(target, 0o755)
  return dir
}

/** The calls a stand-in directory recorded, one line of arguments each; none when it recorded nothing. */
function ghCallsOf(guardDir: string | null): string[] {
  if (guardDir === null) return []
  try {
    return readFileSync(join(guardDir, 'calls'), 'utf8')
      .split('\n')
      .filter((line) => line !== '')
  } catch {
    return []
  }
}

/** How one runner start ended: its exit, whether its time limit stopped it, and its output when it was captured. */
export type RunnerExit = {
  status: number | null
  signal: string | null
  /** The runner was stopped at its time limit rather than ending by itself. */
  timedOut: boolean
  /** The runner's stdout and stderr, in the order they arrived, when captured; `null` when they streamed. */
  output: string | null
}

/**
 * Starts one runner and resolves when it ends. With `capture`, its stdout and stderr are collected, never written;
 * without, they stream to this process's own. With `timeLimitMs`, the runner is killed (`SIGKILL`) once that long
 * has passed. A runner that cannot be started resolves with no status and no signal, as a failed runner.
 */
export type RunnerStart = (
  command: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; capture: boolean; timeLimitMs?: number }
) => Promise<RunnerExit>

/**
 * How long a captured runner's output pipes may stay open after the runner itself exited. A child the runner left
 * behind can hold them open with no end; past this bound the scheduler stops reading them.
 */
export const OUTPUT_DRAIN_MS = 2_000

/**
 * The scheduler's own {@link RunnerStart}: one child process with its own time-limit timer. It ends when the runner
 * process exits — never when its output pipes close, which a child the runner left behind can hold open — and reads
 * captured output for at most {@link OUTPUT_DRAIN_MS} after that exit.
 */
export const startRunner: RunnerStart = (command, options) =>
  new Promise<RunnerExit>((resolve) => {
    const chunks: Buffer[] = []
    let timedOut = false
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let drain: ReturnType<typeof setTimeout> | undefined
    const settle = (status: number | null, signal: string | null) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      if (drain !== undefined) clearTimeout(drain)
      child?.stdout?.destroy()
      child?.stderr?.destroy()
      resolve({ status, signal, timedOut, output: options.capture ? Buffer.concat(chunks).toString('utf8') : null })
    }
    let child: ChildProcess | undefined
    try {
      child = spawn(command[0] as string, command.slice(1), {
        cwd: options.cwd,
        env: options.env,
        stdio: options.capture ? ['inherit', 'pipe', 'pipe'] : 'inherit'
      })
    } catch {
      settle(null, null)
      return
    }
    const started = child
    if (options.timeLimitMs !== undefined)
      timer = setTimeout(() => {
        timedOut = true
        started.kill('SIGKILL')
      }, options.timeLimitMs)
    started.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk))
    started.stderr?.on('data', (chunk: Buffer) => chunks.push(chunk))
    started.on('error', () => settle(null, null))
    // The runner's own exit ends it; its time limit stops with it. Captured output is read until the pipes close or
    // the drain bound passes, whichever is first.
    let exit: { code: number | null; signal: string | null } | null = null
    started.on('exit', (code, signal) => {
      exit = { code, signal }
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      if (!options.capture) return settle(code, signal)
      drain = setTimeout(() => settle(code, signal), OUTPUT_DRAIN_MS)
    })
    started.on('close', (code, signal) => settle(exit?.code ?? code, exit?.signal ?? signal))
  })

/**
 * Runs `groups`, each in its own working directory under its own runner, and checks every runner executed exactly
 * its files. Up to `concurrency` runners (one when absent) run at once, started in plan order; at one, each starts
 * only when the one before it ended. The environment is this process's unless `env` names one. Every runner gets the
 * run's own test-temp root ({@link runTestTempRoot}): the environment's `VINAYA_TEST_TMP` when set, otherwise one this
 * run creates and removes once every runner has ended. If a group throws, no further group starts, and the run waits
 * for the runners already running before it removes its folders and throws that error. Each runner writes its
 * own report (Bun's JUnit, Vitest's JSON) into a temporary folder removed when the run ends, under a file name of its
 * own, so runners running together never share a report; the report names the files it executed and the ones that
 * failed. With `announce`, each group's scheduled files are printed as it starts and its report's executed and failing
 * files once it ends (`push-progress.ts`'s group lines), so a progress reader counts only those files. At a
 * concurrency of one a runner's output streams as it comes; above one it is captured and written whole once the
 * runner ends, in one block with that runner's own lines — its start line first and its end line last — so the lines
 * of runners running together never interleave. `onGroupEnd` hears what each group proved, right after its report is
 * read, in the order the groups end. The result lists every group in plan order, whatever order they ended in.
 */
export async function runGroups(
  repoRoot: string,
  groups: readonly NativeGroup[],
  options: {
    log?: (line: string) => void
    /** Starts one runner; the scheduler's own {@link startRunner} when absent. */
    spawn?: RunnerStart
    env?: NodeJS.ProcessEnv
    announce?: boolean
    onGroupEnd?: (outcome: GroupOutcome, index: number) => void
    /** Hears each Bun group's readable JUnit report, as written, right after it is read. */
    onReport?: (group: NativeGroup, xml: string) => void
    /** How long one runner may take before it is stopped and run once more; none when absent. */
    groupTimeLimitMs?: number
    /**
     * Start no later group once a group's runner did not exit zero (failed, signaled or interrupted); off when
     * absent. Groups already running when one fails still finish and are judged.
     */
    stopAfterFailedGroup?: boolean
    /** The most runners running at once, a positive integer ({@link testConcurrency}); one when absent. */
    concurrency?: number
    /** Creates the run's own test-temp root when the environment sets none; the test-temp module's run by default. */
    createTestTempRoot?: () => TestTempRun
    /**
     * The tests that run with the real `gh`; the `outside-call` list of the file-level data file when absent. Every
     * other group's runner finds the `gh` stand-in first on its `PATH`, and a group whose runner recorded a call
     * fails, whatever its own outcome.
     */
    outsideCall?: ReadonlySet<string>
  } = {}
): Promise<RunResult> {
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`))
  const start = options.spawn ?? startRunner
  // Absent, one: every run of the setting passes the value `testConcurrency` read, four when it is unset.
  const concurrency = options.concurrency ?? 1
  if (!Number.isSafeInteger(concurrency) || concurrency < 1)
    throw new Error(`runGroups: the concurrency must be a positive integer, and it is ${concurrency}`)
  const capture = concurrency > 1
  const baseEnv = options.env ?? process.env
  const testTemp = runTestTempRoot(baseEnv, options.createTestTempRoot)
  const path = realGitPath(baseEnv.PATH, resolveRealDeveloperDir())
  const runnerEnv: NodeJS.ProcessEnv = {
    ...baseEnv,
    ...(path !== undefined ? { PATH: path } : {}),
    [TEST_TEMP_ROOT_ENV]: testTemp.root
  }
  let dir: string
  try {
    dir = mkdtempSync(join(tmpdir(), 'vinaya-schedule-'))
  } catch (error) {
    if (testTemp.created) releaseTestTempRoot(testTemp.created, log)
    throw error
  }
  const outsideCall = options.outsideCall ?? outsideCallTests(repoRoot)
  const roots = [...new Set([repoRoot, realpathSync(repoRoot)])]
  // Each group's facts, kept by its plan index, so the result reads the same whatever order the groups ended in.
  const executionAt = new Map<number, ExecutionFacts>()
  const failedAt = new Map<number, string[] | 'all'>()
  const outcomeAt = new Map<number, GroupOutcome>()
  // Groups that failed on a first run and passed on the retry, by plan index, with the files the first run named.
  const passedOnRetryAt = new Map<number, string[]>()
  const limit = options.groupTimeLimitMs
  let stopped = false
  let next = 0

  const runOne = async (group: NativeGroup, index: number): Promise<void> => {
    // Above one runner at a time, every line of this group waits here and is written as one block when it ends.
    const block: string[] = []
    const emit = (line: string) => {
      if (capture) block.push(line)
      else log(line)
    }
    const keep = (exit: RunnerExit) => {
      if (exit.output) block.push(exit.output.replace(/\n$/, ''))
    }
    try {
      const report = join(dir, `${index}.${group.runner === 'bun' ? 'xml' : 'json'}`)
      // A Bun run gets its own copy of its folder's configuration naming this report. Where none can be made, the run
      // still names this report of its own (`--reporter-outfile`), never one another runner writes.
      const { command, env: reportEnv } = runnerLaunch(group, report, join(repoRoot, group.cwd))
      emit(
        `vinaya schedule: ${group.id} — ${group.owner}, ${group.runner} in ${group.cwd}, ${group.tests.length} file(s)`
      )
      if (options.announce)
        emit(testGroupStartLine({ group: group.id, runner: group.runner, cwd: group.cwd, tests: group.tests }))
      // A group with a test off the outside-call list gets the `gh` stand-in first on its `PATH`, in a directory of its
      // own, so its calls are the group's alone. Prepended, never replacing the path: tests find `bun`, `git` and their
      // own fakes through it, and a test's own fake `gh` put earlier still wins.
      const listedCount = group.tests.filter((test) => outsideCall.has(test)).length
      if (listedCount > 0 && listedCount < group.tests.length)
        throw new Error(
          `runGroups: ${group.id} mixes files on the outside-call list with files off it; a runner holds one kind`
        )
      const guardDir = listedCount === group.tests.length ? null : placeGhGuard(join(dir, 'gh-guard', String(index)))
      const guardedPath =
        guardDir === null
          ? {}
          : { PATH: [guardDir, runnerEnv.PATH].filter((p) => p !== undefined && p !== '').join(delimiter) }
      const launch = () =>
        start(command, {
          cwd: join(repoRoot, group.cwd),
          capture,
          ...(limit !== undefined ? { timeLimitMs: limit } : {}),
          // Bun writes the report its configuration names even when `--reporter-outfile` names another: the run's own
          // configuration names this report, or the test preload points the shared path at it (`junit-store.ts`).
          env: { ...runnerEnv, ...guardedPath, ...reportEnv }
        })
      let run = await launch()
      keep(run)
      let stoppedAtLimit = false
      // A runner stopped at the limit is started once more: a test whose synchronous child never returns freezes its
      // whole runner, and the freeze is intermittent. A second stop fails the group as interrupted.
      if (run.timedOut) {
        stoppedAtLimit = true
        emit(
          `vinaya schedule: ${group.id} stopped after ${Math.round((limit ?? 0) / 60_000)} min with no end; running it once more`
        )
        rmSync(report, { force: true })
        run = await launch()
        keep(run)
      }
      // A runner that exited non-zero with a readable report naming a failing file is started once more, under the
      // same environment, folder and limits. Not retried: a stop at the limit (it has its own rerun), a signal, a report
      // that cannot be read or names no failing file, and a group that reached the real GitHub CLI. The group passes
      // only when the second run exits zero and its report names exactly the group's files as executed, none failing;
      // otherwise the second run's report decides it. The first run's output stays in the captured block.
      if (!stoppedAtLimit && run.status !== 0 && !run.signal && !run.timedOut && ghCallsOf(guardDir).length === 0) {
        let firstText: string | null = null
        try {
          firstText = readFileSync(report, 'utf8')
        } catch {
          firstText = null
        }
        const first =
          firstText === null
            ? null
            : groupOutcomeOf(group, { status: run.status, signal: null, report: firstText }, repoRoot, roots)
        if (first !== null && first.failed.length > 0) {
          emit(`vinaya schedule: ${group.id} failed for ${first.failed.join(', ')}; running it once more, alone`)
          rmSync(report, { force: true })
          run = await launch()
          keep(run)
          if (run.status === 0 && !run.signal && !run.timedOut && ghCallsOf(guardDir).length === 0) {
            let secondText: string | null = null
            try {
              secondText = readFileSync(report, 'utf8')
            } catch {
              secondText = null
            }
            const second =
              secondText === null
                ? null
                : groupOutcomeOf(group, { status: 0, signal: null, report: secondText }, repoRoot, roots)
            if (
              second !== null &&
              second.trusted &&
              second.failed.length === 0 &&
              second.unreported.length === 0 &&
              [...second.executed].sort().join('\n') === [...group.tests].sort().join('\n')
            ) {
              passedOnRetryAt.set(index, first.failed)
              emit(`vinaya schedule: ${group.id} passed on retry; it failed first for ${first.failed.join(', ')}`)
            }
          }
        }
      }
      // Calls the stand-in recorded, whatever the group's own outcome: a test that tolerates a failing `gh` still fails.
      const ghCalls = ghCallsOf(guardDir)
      if (ghCalls.length > 0)
        emit(
          `vinaya schedule: ${group.tests.join(', ')} reached the real GitHub CLI ${ghCalls.length} time(s) and is not on the outside-call list of ${FILE_LEVEL_TESTS_PATH}: ${ghCalls.map((call) => `gh ${call}`).join('; ')}`
        )
      const ended = (groupRun: GroupRun) => {
        const judged = groupOutcomeOf(group, groupRun, repoRoot, roots)
        const outcome: GroupOutcome =
          ghCalls.length === 0
            ? judged
            : {
                ...judged,
                failed: [...group.tests].sort(),
                trusted: false,
                confirmed: [],
                obligations: [...group.tests]
              }
        outcomeAt.set(index, outcome)
        if (options.announce)
          emit(testGroupEndLine({ group: group.id, executed: outcome.executed, failed: outcome.failed }))
        options.onGroupEnd?.(outcome, index)
      }
      if (run.signal) {
        executionAt.set(index, { group: group.id, outcome: 'signaled', detail: run.signal, files: [] })
        failedAt.set(index, 'all')
        ended({ status: run.status, signal: run.signal, report: null })
        if (options.stopAfterFailedGroup) stopped = true
        return
      }
      let text: string | null = null
      try {
        text = readFileSync(report, 'utf8')
      } catch {
        text = null
      }
      if (text !== null && group.runner === 'bun') options.onReport?.(group, text)
      ended({ status: run.status, signal: null, report: text })
      const files =
        text === null
          ? null
          : group.runner === 'bun'
            ? bunReportedFiles(group, bunJunitFiles(text), repoRoot)
            : vitestJsonFiles(text)
      if (run.status !== 0) {
        const written =
          text === null ? null : group.runner === 'bun' ? bunJunitFailedFiles(text) : vitestJsonFailedFiles(text)
        const named = (written ?? [])
          .map((entry) => scheduledTestOf(group, entry, repoRoot))
          .filter((id): id is string => id !== null)
        failedAt.set(index, named.length > 0 ? [...new Set(named)].sort() : 'all')
        if (options.stopAfterFailedGroup) stopped = true
      }
      if (ghCalls.length > 0 && run.status === 0) {
        failedAt.set(index, [...group.tests].sort())
        if (options.stopAfterFailedGroup) stopped = true
      }
      executionAt.set(
        index,
        files === null
          ? { group: group.id, outcome: 'unreadable', detail: `no readable ${group.runner} report`, files: [] }
          : { group: group.id, outcome: 'completed', files }
      )
    } finally {
      if (capture && block.length > 0) log(block.join('\n'))
    }
  }

  // Each worker takes the next group in plan order, so the groups started always form a prefix of the plan. Once a
  // failure stops the run no worker starts another group, and the groups already running finish and are judged.
  // A group that throws (its runner could not be launched, or a hook threw) starts nothing further either.
  let thrown = false
  const worker = async (): Promise<void> => {
    while (!stopped && !thrown && next < groups.length) {
      const index = next++
      try {
        await runOne(groups[index] as NativeGroup, index)
      } catch (error) {
        thrown = true
        throw error
      }
    }
  }
  try {
    // Every worker settles before the shared report folder and the test-temp root are removed, so a runner still
    // running when another throws never writes into a removed folder; the first error is then thrown.
    const settled = await Promise.allSettled(
      Array.from({ length: Math.min(concurrency, groups.length) }, () => worker())
    )
    const failure = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected')
    if (failure) throw failure.reason
  } finally {
    rmSync(dir, { recursive: true, force: true })
    // Only a root this run created, and only after every runner has ended; a caller's own root stays theirs.
    if (testTemp.created) releaseTestTempRoot(testTemp.created, log)
  }
  const inOrder = <T>(facts: Map<number, T>): [number, T][] => [...facts].sort((a, b) => a[0] - b[0])
  const executions = inOrder(executionAt).map(([, facts]) => facts)
  const failedRunners: string[] = []
  const failedTests: Record<string, string[] | 'all'> = {}
  for (const [index, tests] of inOrder(failedAt)) {
    const id = (groups[index] as NativeGroup).id
    failedRunners.push(id)
    failedTests[id] = tests
  }
  const outcomes = inOrder(outcomeAt).map(([, outcome]) => outcome)
  // A stopped run judges only the groups that started: a group that never started is not a missing execution.
  const judged = stopped ? groups.slice(0, next) : groups
  const { problems } = validateExecutedIdentities(judged, executions, { roots })
  const passedOnRetry = inOrder(passedOnRetryAt).map(([index, failed]) => ({
    group: (groups[index] as NativeGroup).id,
    failed
  }))
  return { failedRunners, problems, executions, failedTests, outcomes, passedOnRetry }
}

/** The test cases a Bun JUnit report says failed: each `<testcase>` holding a `<failure>` or `<error>`, by name, sorted. */
export function bunJunitFailedCases(xml: string): string[] {
  const names = new Set<string>()
  for (const found of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    if (found[2] === undefined || !/<(?:failure|error)\b/.test(found[2])) continue
    const name = /\bname="([^"]*)"/.exec(found[1] ?? '')?.[1]
    if (name !== undefined) names.add(xmlText(name))
  }
  return [...names].sort()
}

/** What the file-level rule made of a required run's failures. */
export type ScheduledRuling =
  | { applies: false; reason: string }
  | { applies: true; rulings: CiFileRuling[]; blocking: string[] }

/**
 * Applies the file-level test rule to the failures of one `runGroups` result. It applies only when the runners
 * executed exactly their scheduled files (no problem) and every failed runner is a trusted Bun runner that named the
 * failing files: a crash, a missing or untrusted report, an unnamed failure or a non-Bun runner stays red without
 * a rerun. `reports` holds each group's last JUnit report by group id. The default `rerun` runs the file's own
 * group again, alone, through {@link runGroups}; a group that failed first and passed on its own retry counts as
 * failed, never as the green attempt.
 */
export async function ruleScheduledFailures(input: {
  repoRoot: string
  groups: readonly NativeGroup[]
  result: RunResult
  reports: ReadonlyMap<string, string>
  head: string
  base: string
  rerun?: RerunFile
  env?: RuleEnvironment
}): Promise<ScheduledRuling> {
  const { result } = input
  if (result.failedRunners.length === 0) return { applies: false, reason: 'no runner failed' }
  if (result.problems.length > 0)
    return { applies: false, reason: 'the runners did not execute exactly the scheduled files' }
  const failures = []
  for (const id of result.failedRunners) {
    const group = input.groups.find((candidate) => candidate.id === id)
    const named = result.failedTests[id]
    const outcome = result.outcomes?.find((candidate) => candidate.group === id)
    if (group === undefined || group.runner !== 'bun' || named === undefined || named === 'all' || !outcome?.trusted)
      return { applies: false, reason: `the runner ${id} did not name its failing files in a trusted report` }
    const xml = input.reports.get(id)
    if (xml === undefined) return { applies: false, reason: `the runner ${id} left no readable report` }
    for (const test of named) failures.push({ group, test, names: bunJunitFailedCases(xml) })
  }
  const { classifyRoundTestFailure, ROUND_TEST_HEAD_ATTEMPTS } = await import(
    '../../harness/processes/vinaya-strict/executing/actions.js'
  )
  const rerun: RerunFile =
    input.rerun ??
    (async (root, group, test): Promise<RoundTestAttempt> => {
      let report: string | undefined
      const run = await runGroups(root, [group], {
        groupTimeLimitMs: GROUP_TIME_LIMIT_MS,
        concurrency: 1,
        log: () => {},
        onReport: (_group, xml) => {
          report = xml
        }
      })
      const outcome = run.outcomes?.[0]
      if (run.problems.length > 0)
        return { outcome: 'none', detail: 'the rerun did not execute exactly the scheduled file' }
      if (run.failedRunners.length === 0 && (run.passedOnRetry ?? []).length === 0 && outcome?.trusted === true)
        return { outcome: 'passed' }
      if ((run.passedOnRetry ?? []).length > 0) return { outcome: 'failed', failedNames: [] }
      const failed = run.failedTests[group.id]
      if (outcome?.trusted === true && Array.isArray(failed) && failed.includes(test))
        return { outcome: 'failed', failedNames: report === undefined ? [] : bunJunitFailedCases(report) }
      return { outcome: 'none', detail: 'the rerun ended without a trusted report naming the failing file' }
    })
  const rulings = await ruleFailingFiles({
    repoRoot: input.repoRoot,
    head: input.head,
    base: input.base,
    failures,
    rerun,
    classify: classifyRoundTestFailure,
    headAttempts: ROUND_TEST_HEAD_ATTEMPTS,
    ...(input.env ? { env: input.env } : {})
  })
  return {
    applies: true,
    rulings,
    blocking: rulings.filter((ruling) => ruling.classification === 'blocking').map((ruling) => ruling.test)
  }
}

// ── Command line ───────────────────────────────────────────────────────────

function argValue(argv: readonly string[], flag: string): string | undefined {
  const at = argv.indexOf(flag)
  return at >= 0 ? argv[at + 1] : undefined
}

function repositoryRoot(): string {
  return spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).stdout.trim()
}

async function main(argv: readonly string[]): Promise<number> {
  // The step summary file the workflow names (`--summary "$GITHUB_STEP_SUMMARY"`); none outside CI.
  const summaryFile = argValue(argv, '--summary')
  const summary = (lines: readonly string[]): void => {
    if (summaryFile) writeFileSync(summaryFile, `${lines.join('\n')}\n`, { flag: 'a' })
  }
  const repoRoot = repositoryRoot()
  const full = argv.includes('--full')
  const decisionPath = argValue(argv, '--decision')
  if (!full && !decisionPath) {
    process.stderr.write(
      'usage: schedule.ts (--dry-run | --json | --run --placement <build|shard-N|shared> [--summary <file>] [--pass-entries <file> [--record <file>] [--approved-head <sha>]]) (--full [--reason <text>] | --decision <file>)\n'
    )
    return 2
  }
  const view = readTestInventory(repoRoot).head
  const decision: CiDecision = full
    ? { scope: 'all', reason: argValue(argv, '--reason') ?? 'every test was asked for' }
    : (JSON.parse(readFileSync(decisionPath as string, 'utf8')) as CiDecision)
  const input = ciScheduleInput(view, decision)
  const schedule = buildTestSchedule({ view, shardLists: readShardLists(repoRoot, view), ...input })
  const expected = [
    ...input.selected,
    ...input.wholeSuites.flatMap((w) => w.identities.map((t) => ({ ...t, configuration: w.configuration })))
  ]
  const problems = checkSchedule(schedule, expected)
  for (const p of problems) process.stderr.write(`vinaya schedule: ${p.code} ${p.path}: ${p.detail}\n`)
  if (problems.length > 0) return 1
  for (const [place, groups] of Object.entries(schedule.placements))
    schedule.placements[place as Placement] = largestFilesFirst(repoRoot, groups ?? [])

  if (argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(schedule, null, 2)}\n`)
    return 0
  }
  if (argv.includes('--dry-run')) {
    for (const [place, groups] of Object.entries(schedule.placements))
      for (const group of groups ?? [])
        for (const test of group.tests)
          process.stdout.write(`${place}\t${group.runner}\t${group.cwd}\t${group.configuration}\t${test}\n`)
    const counts = Object.entries(schedule.placements).map(
      ([place, groups]) => `${place} ${(groups ?? []).reduce((n, g) => n + g.tests.length, 0)}`
    )
    process.stderr.write(
      `vinaya schedule: ${schedule.accounting.length} test(s) scheduled once each — ${counts.join(', ')}` +
        `${schedule.reason ? `; everything: ${schedule.reason}` : ''}\n`
    )
    return 0
  }

  const placement = argValue(argv, '--placement') as Placement | undefined
  if (!argv.includes('--run') || !placement) {
    process.stderr.write('schedule.ts --run needs --placement build, shard-<n> or shared\n')
    return 2
  }
  let concurrency: number
  try {
    concurrency = testConcurrency()
  } catch (error) {
    process.stderr.write(`vinaya schedule: refused — ${error instanceof Error ? error.message : String(error)}\n`)
    return 2
  }
  // The build placement runs the selected repository tests only: the package-compatibility suite has its own step.
  const repository = new Set(view.tests.filter((t) => t.kind === 'repository').map((t) => t.id))
  const groups =
    placement === 'build'
      ? (schedule.placements.build ?? []).filter((g) => g.tests.every((test) => repository.has(test)))
      : (schedule.placements[placement] ?? [])
  const why = schedule.reason ? `everything: ${schedule.reason}` : 'the tests the selection picked'
  process.stderr.write(`vinaya schedule: ${placement} runs ${why}\n`)
  if (groups.length === 0) {
    const line = `No test in ${placement} is selected for this pull request; no test ran.`
    process.stdout.write(`${line}\n`)
    summary([line])
    return 0
  }
  summary([
    `### ${placement}: ${why}`,
    ...groups.map(
      (g) =>
        `- ${g.owner} (${g.runner}, in \`${g.cwd}\`): ${g.tests.length} file(s)${g.scope === 'suite' ? ` — whole suite: ${g.reason}` : ''}`
    )
  ])
  // Each Bun group's report, kept as the pass entries a later run of the same pull request reuses.
  const reports: { cwd: string; xml: string }[] = []
  const reportOf = new Map<string, string>()
  const result = await runGroups(repoRoot, groups, {
    groupTimeLimitMs: GROUP_TIME_LIMIT_MS,
    concurrency,
    onReport: (group, xml) => {
      reports.push({ cwd: group.cwd, xml })
      reportOf.set(group.id, xml)
    }
  })
  const passesFile = argValue(argv, '--pass-entries')
  if (passesFile) {
    const recordFile = argValue(argv, '--record')
    const parsed =
      recordFile && existsSync(recordFile) ? (JSON.parse(readFileSync(recordFile, 'utf8')) as unknown) : null
    const entries = passEntriesOfRun({
      repoRoot,
      view,
      reports,
      record: isReadRecord(parsed) ? parsed : null,
      source: `ci ${placement}`,
      approvedHead: argValue(argv, '--approved-head')
    })
    mkdirSync(dirname(passesFile), { recursive: true })
    writeFileSync(passesFile, `${JSON.stringify({ version: 1, entries })}\n`)
    process.stderr.write(`vinaya schedule: kept ${entries.length} pass entr(ies) in ${passesFile}\n`)
  }
  for (const p of result.problems)
    process.stderr.write(`vinaya schedule: ${p.code} ${p.path}${p.group ? ` (${p.group})` : ''}: ${p.detail}\n`)
  if (result.failedRunners.length > 0)
    process.stderr.write(`vinaya schedule: the runner failed for ${result.failedRunners.join(', ')}\n`)
  for (const retried of result.passedOnRetry ?? []) {
    const line = `Passed on retry: ${retried.group}; it failed first for ${retried.failed.join(', ')}.`
    process.stderr.write(`vinaya schedule: ${line}\n`)
    summary([line])
  }
  if (result.problems.length > 0)
    summary([`The runners did not execute exactly the scheduled files: ${result.problems.length} problem(s).`])
  // The file-level test rule: only a run the workflow's trusted control gave the pull request's base commit.
  const ruleBase = argValue(argv, '--file-rule-base')
  if (ruleBase && result.failedRunners.length > 0) {
    const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).stdout.trim()
    const approved = argValue(argv, '--approved-head')
    const ruled = await ruleScheduledFailures({ repoRoot, groups, result, reports: reportOf, head, base: ruleBase })
    if (!ruled.applies) {
      const line = `The file-level test rule does not apply: ${ruled.reason}; the failure stands.`
      process.stderr.write(`vinaya schedule: ${line}\n`)
      summary([line])
      return 1
    }
    const lines = ruled.rulings.map((ruling) => `- ${ruling.test}: ${ruling.classification} (${ruling.reason})`)
    const header = `File-level test rule at tested ${head.slice(0, 12)}${approved ? ` (pull request head ${approved.slice(0, 12)})` : ''}, base ${ruleBase.slice(0, 12)}:`
    process.stderr.write(`vinaya schedule: ${header}\n${lines.join('\n')}\n`)
    summary([header, ...lines])
    return ruled.blocking.length > 0 ? 1 : 0
  }
  return result.failedRunners.length > 0 || result.problems.length > 0 ? 1 : 0
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2))

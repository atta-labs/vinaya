/**
 * The CI plan (`scripts/ci/impact-plan.ts`) and its base guard
 * (`scripts/ci/base-guard.ts`), on real commits of this repository: the plan
 * takes its tests from the same shared selection a local push uses, keeps the
 * always-run list and every mandatory duty as stated additions, records the
 * approved head apart from the tested tree, checks its schedule whole, and
 * runs everything whenever the guard, read from the base, says so or says
 * nothing. Fixture changes are committed into the object store as commits no
 * branch names (`scripts/ci/replay.ts`); the checkout is never touched.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { plannedTests, type SelectionPlan } from '@attalabs/test-selection'
import { SUITE_INPUTS } from '../../harness/processes/vinaya-strict/integration/isolation/sandbox-conformance/command-sources.js'
import { spawnSyncBudgeted, stripVinayaEnv } from '../../harness/kernel/conformance/unit/process-fixture.js'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
// These plans are the static selection's: no workflow artifact is fetched for the base commit. The switch is put
// back once this file ends: Bun runs a group's files in one process, and a later file must not inherit it.
const previousReadRecord = process.env.VINAYA_READ_RECORD
process.env.VINAYA_READ_RECORD = 'off'
afterAll(() => {
  if (previousReadRecord === undefined) delete process.env.VINAYA_READ_RECORD
  else process.env.VINAYA_READ_RECORD = previousReadRecord
})

// The repository's CI scripts sit outside this package's type program, so they load by path, never by a
// static import; the inventory declares them as this test's code input.
const load = async (path: string): Promise<any> => import(join(REPO_ROOT, path))
type Guard = { verdict: 'plan' | 'full'; reason: string; guarded: string[] }
type JobDecision = { required: boolean; reason: string }
type PlannedRun = { test: string; why: string[] }
type CiPlan = {
  identity: string
  scope: string
  reason: string | null
  approvedHead: string
  testedTree: string
  valid: boolean
  changed: string[]
  tests: PlannedRun[]
  unselected: { suite: string; reason: string }[]
  decision: unknown
  jobs: { 'sandbox-conformance': JobDecision; 'sandbox-conformance-macos': JobDecision } & Record<string, JobDecision>
  obligations: { id: string }[]
}
type TreeReader = { revision: string; list(): string[]; read(path: string): string | null }
type Problems = { problems: { code: string }[] }
const { guardedClosure, guardRepository, guardVerdict, relativeSpecifiers } = (await load(
  'scripts/ci/base-guard.ts'
)) as {
  guardedClosure: (
    read: (path: string) => string | null,
    entrypoints?: readonly string[]
  ) => { files: string[]; unresolved: string[] }
  guardRepository: (root: string, base: string, head: string) => Guard
  guardVerdict: (changed: string[], read: (path: string) => string | null) => Guard
  relativeSpecifiers: (text: string) => string[]
}
const { GOVERNANCE_OBLIGATIONS } = (await load('scripts/ci/governance-obligations.ts')) as {
  GOVERNANCE_OBLIGATIONS: { id: string; job: string; step?: string; when: string }[]
}
const { buildCiPlan, ciSelection, githubOutputs, readGuard, SANDBOX_SUITE_TEST, sandboxSuiteTest, scheduleCheck } =
  (await load('scripts/ci/impact-plan.ts')) as {
    buildCiPlan: (input: Record<string, unknown>) => CiPlan
    ciSelection: (root: string, base: string, head: string) => { plan: SelectionPlan }
    githubOutputs: (plan: CiPlan) => string
    readGuard: (path: string | undefined) => Guard | null
    SANDBOX_SUITE_TEST: string
    sandboxSuiteTest: (tree: TreeReader) => string
    scheduleCheck: (tree: TreeReader, view: unknown, decision: unknown) => Problems
  }
const { syntheticCommit } = (await load('scripts/ci/replay.ts')) as {
  syntheticCommit: (root: string, base: string, changes: Record<string, unknown>) => string
}
const { readTestInventory, revisionReader } = (await load('scripts/test-suites/inventory-check.ts')) as {
  readTestInventory: (root: string, options: { head: string }) => { head: unknown }
  revisionReader: (root: string, revision: string) => TreeReader
}
const { repositorySelection } = (await load('scripts/test-suites/repository-selection.ts')) as {
  repositorySelection: (root: string, options: Record<string, unknown>) => SelectionPlan
}
/** A commit every full clone of the default branch holds: the base every fixture change applies to. */
const BASE = (
  JSON.parse(readFileSync(join(REPO_ROOT, 'scripts/ci/fixtures/ci-impact/replay.json'), 'utf8')) as { base: string }
).base
const PLAN = { verdict: 'plan' as const, reason: 'the fixture plans past the guard', guarded: [] }
/** A module that appends straight to a log outbox file. */
const OUTBOX_WRITER = [
  "import { appendFileSync } from 'node:fs'",
  '',
  'export function write(outbox: string, line: string): void {',
  "  appendFileSync(outbox, line + '\\n')",
  '}',
  ''
].join('\n')

const at = (base: string) => {
  const tree = revisionReader(REPO_ROOT, base)
  return (path: string) => (tree.list().includes(path) ? tree.read(path) : null)
}

describe('the base guard', () => {
  it('imports nothing but the runtime, so it can run from the base commit alone', () => {
    const text = readFileSync(join(REPO_ROOT, 'scripts/ci/base-guard.ts'), 'utf8')
    const specifiers = [...text.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1] as string)
    expect(specifiers.length).toBeGreaterThan(0)
    for (const specifier of specifiers) expect(specifier.startsWith('node:')).toBe(true)
    expect(relativeSpecifiers(text)).toEqual([])
  })

  it('keeps the exports the test reads and reads an aliased specifier from a base commit that declares the table', () => {
    for (const name of [relativeSpecifiers, guardedClosure, guardVerdict, guardRepository])
      expect(typeof name).toBe('function')
    const config = JSON.stringify({ compilerOptions: { paths: { '@k/*': ['../../kernel/*'], '@x': ['../x.ts'] } } })
    const tree: Record<string, string> = {
      'scripts/ci/base-guard.ts': "import { a } from '@k/a.js'\n// import { z } from '@k/commented.js'\n",
      'kernel/a.ts': "export { b } from '@k/b.js'\n"
    }
    const reader = (declared: boolean, files: Record<string, string>) => (path: string) =>
      path === 'packages/typescript-config/base.json' ? (declared ? config : null) : (files[path] ?? null)
    const entry = ['scripts/ci/base-guard.ts']
    // The alias reaches a file only an alias names, and what that file re-exports through an alias too.
    const withB = { ...tree, 'kernel/b.ts': 'export const b = 1\n' }
    expect(guardedClosure(reader(true, withB), entry).files).toEqual([
      'kernel/a.ts',
      'kernel/b.ts',
      'scripts/ci/base-guard.ts'
    ])
    expect(guardVerdict(['kernel/b.ts'], reader(true, withB)).verdict).toBe('full')
    // An alias that names no file the base holds is reported, never dropped.
    expect(guardedClosure(reader(true, tree), entry).unresolved).toEqual(['kernel/a.ts → kernel/b.js'])
    // A base with no table, or one that does not parse, reads exactly as before.
    expect(guardedClosure(reader(false, withB), entry)).toEqual({ files: ['scripts/ci/base-guard.ts'], unresolved: [] })
    expect(
      guardedClosure((p) => (p === 'packages/typescript-config/base.json' ? '{ nope' : (withB[p] ?? null)), entry).files
    ).toEqual(['scripts/ci/base-guard.ts'])
  })

  it('runs as a copy outside the checkout and answers for the change it is given', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-base-guard-'))
    try {
      copyFileSync(join(REPO_ROOT, 'scripts/ci/base-guard.ts'), join(dir, 'base-guard.ts'))
      const run = (head: string) =>
        // As the workflow runs it: from its own folder, the repository named.
        spawnSyncBudgeted('bun', ['./base-guard.ts', '--repo', REPO_ROOT, '--base', BASE, '--head', head], {
          cwd: dir,
          encoding: 'utf8',
          env: stripVinayaEnv()
        })
      const same = run(BASE)
      expect(same.status).toBe(0)
      expect(JSON.parse(same.stdout)).toMatchObject({ verdict: 'plan' })
      const workflow = run(syntheticCommit(REPO_ROOT, BASE, { '.github/workflows/ci.yml': { append: '# guard' } }))
      expect(JSON.parse(workflow.stdout)).toMatchObject({ verdict: 'full', guarded: ['.github/workflows/ci.yml'] })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it("guards the planner's whole closure at the base, every planning folder and every runner and manifest input", () => {
    const read = at(BASE)
    const { files, unresolved } = guardedClosure(read)
    expect(unresolved).toEqual([])
    // The selection library's whole runtime and type closure, not only its entrypoint.
    for (const file of [
      'apps/cli/src/lib/verification/selector.ts',
      'apps/cli/src/lib/verification/types.ts',
      'apps/cli/src/lib/ts-module-graph.ts',
      'scripts/test-suites/repository-selection.ts',
      'scripts/test-suites/schedule.ts'
    ])
      expect(files).toContain(file)
    for (const path of [
      'scripts/ci/impact-plan.ts',
      'scripts/ci/base-guard.ts',
      'scripts/ci/governance-obligations.ts',
      'packages/test-selection/README.md',
      'apps/cli/src/lib/verification/selector.ts',
      'scripts/test-suites/inventory.json',
      'apps/cli/tests/ci-shards/shard-3.txt',
      '.github/workflows/ci.yml',
      '.github/workflows/sandbox-conformance-macos.yml',
      'packages/ui/package.json',
      'packages/ui/vitest.config.ts',
      'harness/processes/vinaya-strict/bunfig.toml',
      'apps/cli/tsconfig.json',
      'bun.lock',
      'turbo.json',
      'biome.json',
      'vinaya.config.json'
    ])
      expect(guardVerdict([path], read)).toMatchObject({ verdict: 'full', guarded: [path] })
    for (const path of [
      'harness/processes/vinaya-strict/integration/push-progress-observer.ts',
      'README.md',
      'harness/processes/vinaya-strict/doctrine/roles/developer.md'
    ])
      expect(guardVerdict([path], read).verdict).toBe('plan')
  })

  it('runs everything when the closure cannot be read whole, ignoring imports a comment only quotes', () => {
    const tree: Record<string, string> = {
      'scripts/ci/impact-plan.ts': "// from './quoted.js'\nimport { a } from './missing.js'\n"
    }
    const read = (path: string) => tree[path] ?? null
    expect(guardVerdict(['README.md'], read)).toMatchObject({ verdict: 'full' })
    tree['scripts/ci/missing.ts'] = 'export const a = 1\n'
    expect(guardVerdict(['README.md'], read).verdict).toBe('plan')
    expect(guardVerdict(['scripts/ci/missing.ts'], read).verdict).toBe('full')
  })

  it('reads an unreadable revision as a reason to run everything', () => {
    expect(guardRepository(REPO_ROOT, 'f'.repeat(40), BASE)).toMatchObject({ verdict: 'full' })
  })
})

describe('small review rounds', () => {
  const CONFIG = 'vinaya.config.json'
  /** The base commit as it is, so every planner import resolves, with its configuration replaced. */
  const baseWith = (config: string) => {
    const read = at(BASE)
    return (path: string) => (path === CONFIG ? config : read(path))
  }
  const committed = () => JSON.parse(at(BASE)(CONFIG) as string) as { prePush?: Record<string, unknown> }
  const withRoundTests = () => {
    const config = committed()
    return JSON.stringify({ ...config, prePush: { ...config.prePush, roundTests: 'change' } })
  }

  it('runs every test while the base has the setting, and the reason names it', () => {
    const verdict = guardVerdict(['README.md'], baseWith(withRoundTests()))
    expect(verdict).toMatchObject({ verdict: 'full', guarded: [] })
    expect(verdict.reason).toContain('prePush.roundTests')
  })

  it('plans the same change when the base does not have the setting', () => {
    expect(guardedClosure(at(BASE)).unresolved).toEqual([])
    expect(guardVerdict(['README.md'], baseWith(JSON.stringify(committed()))).verdict).toBe('plan')
  })

  it('runs everything when the base holds a configuration that does not parse', () => {
    const verdict = guardVerdict(['README.md'], baseWith('{ nope'))
    expect(verdict.verdict).toBe('full')
    expect(verdict.reason).toContain(CONFIG)
  })
})

describe('the CI plan', () => {
  let writer: string
  let tested: string
  let plan: CiPlan
  let merged: CiPlan

  beforeAll(() => {
    // A new module that appends to the log outbox, imported by no test.
    writer = syntheticCommit(REPO_ROOT, BASE, { 'apps/cli/src/lib/plan-outbox-writer.ts': { content: OUTBOX_WRITER } })
    // The tree CI tests: the same change merged with a base that moved on.
    tested = syntheticCommit(REPO_ROOT, BASE, {
      'apps/cli/src/lib/plan-outbox-writer.ts': { content: OUTBOX_WRITER },
      'README.md': { append: 'the base moved on' }
    })
    plan = buildCiPlan({
      repoRoot: REPO_ROOT,
      event: 'pull_request',
      base: BASE,
      approvedHead: writer,
      testedTree: writer,
      guard: PLAN
    })
    merged = buildCiPlan({
      repoRoot: REPO_ROOT,
      event: 'pull_request',
      base: BASE,
      approvedHead: writer,
      testedTree: tested,
      guard: PLAN
    })
  }, 120_000)

  it('records the approved head and the tested tree apart, and both are part of its identity', () => {
    expect(merged.approvedHead).toBe(writer)
    expect(merged.testedTree).toBe(tested)
    expect(merged.approvedHead).not.toBe(merged.testedTree)
    expect(merged.identity).not.toBe(plan.identity)
    expect(merged.changed).toContain('README.md')
    expect(plan.valid).toBe(true)
    expect(merged.valid).toBe(true)
  })

  it('a new outbox writer no test imports still runs the outbox scanner, kept by the always-run list', () => {
    const scanner = plan.tests.find((t) => t.test.endsWith('/log-callers.test.ts'))
    expect(scanner).toBeDefined()
    expect(scanner?.why.some((w) => w.startsWith('obligation pre-push-always-run:'))).toBe(true)
  })

  it('takes its tests from the one shared selection: local and CI get the same plan for the same inputs', () => {
    const local = repositorySelection(REPO_ROOT, { base: BASE, head: writer })
    const ci = ciSelection(REPO_ROOT, BASE, writer).plan
    expect(ci.required).toEqual(local.required)
    expect(ci.fallbacks).toEqual(local.fallbacks)
    expect(ci.obligations).toEqual(local.obligations)
    expect(ci.identity).toBe(local.identity)
    // Every caller adds the same stated obligations, never folded into what the change requires.
    const added = [...new Set(ci.obligations.map((o) => o.obligation))].sort()
    expect(added).toEqual(['pre-push-always-run'])
  }, 60_000)

  it('covers the local push: every test the local plan names runs in CI', () => {
    const local = repositorySelection(REPO_ROOT, { base: BASE, head: writer })
    const ran = new Set(plan.tests.map((t) => t.test))
    expect(plannedTests(local).filter((test) => !ran.has(test))).toEqual([])
  }, 60_000)

  it('explains what it runs and what it does not', () => {
    expect(plan.tests.every((t) => t.why.length > 0)).toBe(true)
    expect(plan.unselected.length).toBeGreaterThan(0)
    expect(plan.unselected.every((u) => u.reason.length > 0)).toBe(true)
    for (const [job, decision] of Object.entries(plan.jobs)) expect(decision.reason.length, job).toBeGreaterThan(0)
    expect(plan.obligations.map((o) => o.id)).toEqual(
      GOVERNANCE_OBLIGATIONS.filter((o) => o.when === 'every-run').map((o) => o.id)
    )
  })

  it('starts the Linux sandbox suite only when the change reaches it through its SUITE_INPUTS or its imports', () => {
    // The suite is the one the planned tree's inventory names: at the replay base it sits where it sat then.
    const atBase = sandboxSuiteTest(revisionReader(REPO_ROOT, BASE))
    expect(atBase).not.toBe(SANDBOX_SUITE_TEST)
    expect(atBase).toMatch(/\/sandbox-conformance\.test\.ts$/)
    expect(sandboxSuiteTest(revisionReader(REPO_ROOT, 'HEAD'))).toBe(SANDBOX_SUITE_TEST)
    expect(plan.jobs['sandbox-conformance'].required).toBe(plan.tests.some((t) => t.test === atBase))
    // A path the suite's own list names, read from the list itself, that the replay base also holds.
    const input = SUITE_INPUTS.find((path) => path === '.github/workflows/ci.yml')
    expect(input).toBeDefined()
    const reached = buildCiPlan({
      repoRoot: REPO_ROOT,
      event: 'pull_request',
      base: BASE,
      approvedHead: syntheticCommit(REPO_ROOT, BASE, { [input as string]: { append: '# a sandbox input' } }),
      testedTree: syntheticCommit(REPO_ROOT, BASE, { [input as string]: { append: '# a sandbox input' } }),
      guard: PLAN
    })
    expect(reached.jobs['sandbox-conformance'].required).toBe(true)
    expect(reached.jobs['sandbox-conformance-macos'].required).toBe(false)
  }, 60_000)

  it('runs everything, with its reason, without a guard verdict, against a full verdict, and on every push', () => {
    const none = buildCiPlan({
      repoRoot: REPO_ROOT,
      event: 'pull_request',
      base: BASE,
      approvedHead: writer,
      testedTree: writer
    })
    expect(none).toMatchObject({
      scope: 'full',
      reason: 'the base guard: no base guard verdict was given',
      valid: true
    })
    expect(none.decision).toEqual({ scope: 'all', reason: 'the base guard: no base guard verdict was given' })
    expect(none.jobs['sandbox-conformance'].required).toBe(true)
    const push = buildCiPlan({
      repoRoot: REPO_ROOT,
      event: 'push',
      base: BASE,
      approvedHead: writer,
      testedTree: writer,
      guard: PLAN
    })
    expect(push).toMatchObject({ scope: 'full', reason: 'a push to the default branch runs every job and every test' })
    expect(push.obligations.map((o) => o.id)).toContain('selector-oracle')
    const unknown = buildCiPlan({
      repoRoot: REPO_ROOT,
      event: 'pull_request',
      base: 'f'.repeat(40),
      approvedHead: writer,
      testedTree: writer,
      guard: PLAN,
      fetch: () => {
        throw new Error('not in this checkout')
      }
    })
    expect(unknown.scope).toBe('full')
    expect(unknown.reason).toContain('the comparison revisions could not be resolved')
  }, 60_000)

  it('reads an absent, unreadable or malformed guard verdict as none', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vinaya-guard-file-'))
    try {
      expect(readGuard(undefined)).toBeNull()
      expect(readGuard(join(dir, 'absent.json'))).toBeNull()
      writeFileSync(join(dir, 'bad.json'), '{"verdict":"skip"}')
      expect(readGuard(join(dir, 'bad.json'))).toBeNull()
      writeFileSync(join(dir, 'ok.json'), '{"verdict":"plan","reason":"r","guarded":[]}')
      expect(readGuard(join(dir, 'ok.json'))).toEqual({ verdict: 'plan', reason: 'r', guarded: [] })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('is invalid when the schedule doubles or invents a test', () => {
    const view = readTestInventory(REPO_ROOT, { head: BASE }).head
    const real = revisionReader(REPO_ROOT, BASE)
    const shard = (n: number) => `apps/cli/tests/ci-shards/shard-${n}.txt`
    const listed = (real.read(shard(2)) ?? '').split('\n').filter(Boolean)
    const tree = (overrides: Record<string, string>): TreeReader => ({
      revision: BASE,
      list: () => real.list(),
      read: (path) => overrides[path] ?? real.read(path)
    })
    expect(scheduleCheck(real, view, { scope: 'all', reason: 'every test' }).problems).toEqual([])
    const doubled = scheduleCheck(tree({ [shard(1)]: `${real.read(shard(1))}${listed[0]}\n` }), view, {
      scope: 'all',
      reason: 'every test'
    })
    expect(doubled.problems.map((p) => p.code)).toContain('duplicate')
    const invented = scheduleCheck(tree({ [shard(1)]: `${real.read(shard(1))}tests/never.test.ts\n` }), view, {
      scope: 'all',
      reason: 'every test'
    })
    expect(invented.problems.map((p) => p.code)).toContain('extra')
  })
})

describe('the workflow the plan drives', () => {
  type Job = {
    name?: string
    needs?: string | string[]
    if?: string
    steps?: { name?: string; if?: string; run?: string; env?: Record<string, string> }[]
    outputs?: Record<string, string>
  }
  const workflow = parse(readFileSync(join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8')) as {
    jobs: Record<string, Job>
  }

  it('keeps the job names and build-only dependencies the loop reader keys on, and adds no planning job', () => {
    expect(Object.keys(workflow.jobs).sort()).toEqual(
      [
        'aggregate',
        'build',
        'record-reads',
        'record-reads-merge',
        'sandbox-conformance',
        'test-cli',
        'test-cli-config-anchor',
        'test-repository',
        'test-shared-packages',
        'test-types-packages'
      ].sort()
    )
    // Nothing but the merge, the required check included, waits for the read recorder's shards or their merge.
    expect(workflow.jobs['record-reads-merge']?.needs).toBe('record-reads')
    for (const [id, job] of Object.entries(workflow.jobs)) {
      if (id !== 'record-reads-merge') expect([job.needs ?? []].flat()).not.toContain('record-reads')
      expect([job.needs ?? []].flat()).not.toContain('record-reads-merge')
    }
    expect(workflow.jobs.build?.name).toBe('Build, lint & typecheck')
    expect(workflow.jobs.build?.needs).toBeUndefined()
    for (const job of [
      'test-repository',
      'test-types-packages',
      'test-cli',
      'test-shared-packages',
      'test-cli-config-anchor',
      'sandbox-conformance'
    ])
      expect(workflow.jobs[job]?.needs).toBe('build')
    expect(workflow.jobs['sandbox-conformance']?.name).toBe('Sandbox conformance (Linux)')
    expect(workflow.jobs.aggregate?.name).toBe('Vinaya CI')
  })

  it('runs both recording jobs on a push to the default branch only, the first when the build job says it is due', () => {
    const onDefaultBranch =
      "github.event_name == 'push' && github.ref == format('refs/heads/{0}', github.event.repository.default_branch)"
    // Anything but `false` records, so a decision that gave no answer records.
    expect(workflow.jobs['record-reads']?.if).toBe(`${onDefaultBranch} && needs.build.outputs.record_due != 'false'`)
    expect(workflow.jobs['record-reads']?.needs).toBe('build')
    expect(workflow.jobs['record-reads-merge']?.if).toBe(onDefaultBranch)
    expect(workflow.jobs['record-reads-merge']?.needs).toBe('record-reads')
  })

  it('decides in one build step that cannot fail its job', () => {
    const steps = (workflow.jobs.build?.steps ?? []) as Record<string, unknown>[]
    const deciding = steps.filter((step) => String(step.run).includes('scripts/ci/record-due.ts'))
    expect(deciding).toHaveLength(1)
    expect(deciding[0]).toMatchObject({
      id: 'record-due',
      if: "github.event_name == 'push'",
      'continue-on-error': true,
      env: { BEFORE_SHA: '${{ github.event.before }}', AFTER_SHA: '${{ github.sha }}' }
    })
    expect(workflow.jobs.build?.outputs?.record_due).toBe('${{ steps.record-due.outputs.record_due }}')
  })

  it('lets no condition but the recorder’s read the answer', () => {
    for (const [id, job] of Object.entries(workflow.jobs)) {
      if (id === 'record-reads') continue
      for (const condition of [job.if, ...(job.steps ?? []).map((step) => step.if)])
        expect(condition ?? '').not.toContain('record_due')
    }
  })

  it('the merge job restores the last record by its prefix, hands it to the merge and saves the new one under its commit', () => {
    type Step = { uses?: string; run?: string; with?: Record<string, string> }
    const merge = workflow.jobs['record-reads-merge'] as unknown as {
      permissions: Record<string, string>
      steps: Step[]
    }
    const at = (match: (step: Step) => boolean) => {
      const index = merge.steps.findIndex(match)
      expect(index).toBeGreaterThanOrEqual(0)
      return index
    }
    const restore = at((s) => s.uses === 'actions/cache/restore@v4')
    const merged = at((s) => s.run?.includes('record-reads.ts --merge') === true)
    const save = at((s) => s.uses === 'actions/cache/save@v4')
    expect([restore, merged, save]).toEqual([restore, merged, save].sort((a, b) => a - b))
    const restored = merge.steps[restore]?.with as Record<string, string>
    const saved = merge.steps[save]?.with as Record<string, string>
    expect(restored.key).toBe('read-record-${{ github.sha }}')
    expect(restored['restore-keys']?.trim()).toBe('read-record-')
    expect(saved.key).toBe(restored.key as string)
    // A cache entry is found again only under the same path: the new record is copied there before it is saved.
    expect(saved.path).toBe(restored.path as string)
    const onRunner = restored.path?.replace('${{ runner.temp }}', '$RUNNER_TEMP') as string
    expect(merge.steps[merged]?.run).toContain(`--earlier "${onRunner}"`)
    expect(merge.steps[merged]?.run).toContain(`cp "$RUNNER_TEMP/read-record/read-record.json" "${onRunner}"`)
  })

  it('the merge job’s permissions are only contents: read', () => {
    const merge = workflow.jobs['record-reads-merge'] as unknown as { permissions: Record<string, string> }
    expect(merge.permissions).toEqual({ contents: 'read' })
  })

  it('the moved steps run beside the shards, and the first job keeps only what the others wait for', () => {
    const names = (job: string) => (workflow.jobs[job]?.steps ?? []).map((s) => s.name)
    const moved = {
      'test-repository': ['Check the test inventory and run the repository suite'],
      'test-types-packages': ['Typecheck', 'Check every published package against its compatibility snapshot']
    }
    for (const [job, steps] of Object.entries(moved)) {
      expect(workflow.jobs[job]?.needs).toBe('build')
      expect(workflow.jobs[job]?.if).toBeUndefined()
      for (const step of steps) {
        expect(names(job)).toContain(step)
        expect(names('build')).not.toContain(step)
      }
    }
    expect(workflow.jobs['test-repository']?.name).toBe('Test (repository suite)')
    expect(workflow.jobs['test-types-packages']?.name).toBe('Test (types and packages)')
    for (const kept of [
      "Build this pull request's CI plan",
      'Lint and format',
      'Build the Vinaya CLI',
      'vinaya doctor — managed files match their generator',
      'Test the architecture ratchet against the base'
    ])
      expect(names('build')).toContain(kept)
  })

  it("the typecheck job takes the plan's packages, and refuses a plan for another tree", () => {
    const plan = buildCiPlan({
      repoRoot: REPO_ROOT,
      event: 'pull_request',
      base: BASE,
      approvedHead: BASE,
      testedTree: BASE,
      guard: PLAN
    })
    const step = workflow.jobs['test-types-packages']?.steps?.find((s) => s.name === 'Typecheck')
    expect(step?.if).toBeUndefined()
    // Each value reaches the shell through the environment, from the plan step's own output.
    const wired = {
      CI_PLAN_TESTED: 'plan_tested',
      TYPECHECK_SCOPE: 'typecheck_scope',
      TYPECHECK_PACKAGES: 'typecheck_packages'
    }
    for (const [variable, output] of Object.entries(wired)) {
      expect(step?.env?.[variable]).toBe(`\${{ needs.build.outputs.${output} }}`)
      expect(workflow.jobs.build?.outputs?.[output]).toBe(`\${{ steps.plan.outputs.${output} }}`)
    }
    expect(step?.run).not.toContain('${{')

    const run = (scope: string, items: string[], tree = plan.testedTree) => {
      const written = githubOutputs({
        ...plan,
        steps: { ...(plan as any).steps, typecheck: { scope, items, reason: 'fixture' } }
      } as CiPlan)
      const output = (key: string) => new RegExp(`^${key}<<(\\S+)\n([\\s\\S]*?)\n\\1$`, 'm').exec(written)?.[2] ?? ''
      const dir = mkdtempSync(join(tmpdir(), 'typecheck-step-'))
      try {
        const calls = join(dir, 'calls')
        writeFileSync(calls, '')
        writeFileSync(join(dir, 'bunx'), '#!/bin/sh\necho "$*" >> "$CALLS"\n', { mode: 0o755 })
        writeFileSync(join(dir, 'git'), '#!/bin/sh\necho "$CHECKED_OUT"\n', { mode: 0o755 })
        const env: Record<string, string> = {
          ...(stripVinayaEnv() as Record<string, string>),
          PATH: `${dir}:/usr/bin:/bin`,
          CALLS: calls,
          CHECKED_OUT: plan.testedTree,
          CI_PLAN_TESTED: tree,
          TYPECHECK_SCOPE: output('typecheck_scope'),
          TYPECHECK_PACKAGES: output('typecheck_packages')
        }
        const result = spawnSyncBudgeted('bash', ['-e', '-c', step?.run ?? 'exit 99'], {
          cwd: dir,
          encoding: 'utf8',
          env
        })
        return { status: result.status, calls: readFileSync(calls, 'utf8') }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }

    expect(run('some', ['@scope/one', '@scope/two'])).toEqual({
      status: 0,
      calls: 'turbo typecheck --filter=@scope/one --filter=@scope/two\n'
    })
    expect(run('all', [])).toEqual({ status: 0, calls: 'turbo typecheck\n' })
    expect(run('skip', [])).toEqual({ status: 0, calls: '' })
    for (const scope of ['some', 'all', 'skip']) {
      expect(run(scope, ['@scope/one'], 'f'.repeat(40))).toEqual({ status: 1, calls: '' })
      expect(run(scope, ['@scope/one'], '')).toEqual({ status: 1, calls: '' })
    }
  }, 60_000)

  it('names every governance step the plan records, and runs the one sandbox test the plan decides on', () => {
    const steps = Object.entries(workflow.jobs).flatMap(([job, j]) => (j.steps ?? []).map((s) => `${job}:${s.name}`))
    for (const o of GOVERNANCE_OBLIGATIONS.filter((x) => x.step)) expect(steps).toContain(`${o.job}:${o.step}`)
    const sandbox = workflow.jobs['sandbox-conformance']?.steps?.find(
      (s) => s.name === 'Run the suite under both sandboxes'
    )
    expect(sandbox?.run).toContain(SANDBOX_SUITE_TEST.replace('harness/processes/vinaya-strict/', ''))
  })

  it('every plan output a job reads is one the plan step writes', () => {
    const plan = buildCiPlan({
      repoRoot: REPO_ROOT,
      event: 'pull_request',
      base: BASE,
      approvedHead: BASE,
      testedTree: BASE,
      guard: PLAN
    })
    const written = new Set([...githubOutputs(plan).matchAll(/^([a-z_]+)<</gm)].map((m) => m[1] as string))
    const text = readFileSync(join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8')
    for (const m of text.matchAll(/steps\.plan\.outputs\.([a-z_]+)/g))
      expect(written.has(m[1] as string), m[1]).toBe(true)
    const exported = new Set(Object.keys(workflow.jobs.build?.outputs ?? {}))
    for (const m of text.matchAll(/needs\.build\.outputs\.([a-z_]+)/g))
      expect(exported.has(m[1] as string), m[1]).toBe(true)
  }, 60_000)
})

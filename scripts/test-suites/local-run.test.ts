/**
 * The repository's native local push adapter (`scripts/test-suites/local-run.ts`): the plan a push freezes from the
 * shared selector, its run once per native runner group, and the head-bound result, records and receipt the run
 * leaves. The runner groups below start real Bun processes; the plan and the verdicts are checked on fixtures.
 */
import { describe, expect, it } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  completionOf,
  frozenPlanRunOptions,
  parseRunArgs,
  LOCAL_GROUP_FILE_CAP,
  LOCAL_RUN_EXECUTION,
  type LocalRunOutcome,
  localNativePlan,
  nativeContext,
  parseSelectArgs,
  recordLocalRun,
  runFrozenPlan
} from './local-run'
import { FILES_PER_RUNNER, GROUP_TIME_LIMIT_MS, type GroupOutcome, type RunResult, runGroups } from './schedule'
import { branchSideBase } from './repository-selection'
import { runEnvironment } from '../../harness/kernel/gates/ring0-hooks/pre-push/junit-store'
import { groupNativeTests, leftOutByBranchSide } from '@attalabs/test-selection'
import {
  computeVerificationContext,
  FAILED_TESTS_RECORD,
  type FailedTestsRecord,
  LAST_PUSH_RESULT,
  type NativeSelection,
  readJsonUnderGit,
  readLastPushResult,
  SELECTION_NOTE,
  type SelectionNote,
  writeJsonUnderGit
} from '../../harness/kernel/gates/ring0-hooks/pre-push/pre-push-failed-tests'
import {
  lookupGreenRun,
  type TestRunCacheRecord
} from '../../harness/processes/vinaya-strict/tools/pr-report/pr-report-engine'
import {
  nativeRunCommand,
  parseNativeRunCommand,
  REPOSITORY_LOCAL_RUN
} from '../../harness/kernel/gates/ring0-hooks/pre-push/pre-push-test-runner'
import type { InventoryView, NativeGroup, SelectionPlan, TestIdentity } from '@attalabs/test-selection'
import { stripVinayaEnv } from '../../harness/kernel/conformance/unit/process-fixture'
import { fixtureDir } from '../../harness/kernel/conformance/unit/test-temp-fixture'

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const identity = (id: string, suite: string, over: Partial<TestIdentity> = {}): TestIdentity => ({
  id,
  suite,
  owner: suite === 'cli' ? '@attalabs/vinaya' : suite === 'api-core' ? '@attalabs/api-core' : '@vinaya/portal',
  kind: 'workspace',
  runner: suite === 'api-core' ? 'vitest' : 'bun',
  cwd: suite === 'cli' ? 'apps/cli' : suite === 'api-core' ? 'packages/api-core' : 'apps/vinaya-portal',
  preload: null,
  environment: suite === 'cli' ? { timeoutMs: 30000 } : {},
  ...over
})

const TESTS = [
  identity('apps/cli/tests/a.test.ts', 'cli'),
  identity('apps/cli/tests/b.test.ts', 'cli'),
  identity('apps/cli/tests/failed.test.ts', 'cli'),
  identity('packages/api-core/src/x.test.ts', 'api-core'),
  identity('packages/api-core/src/y.test.ts', 'api-core'),
  identity('apps/vinaya-portal/src/p.test.ts', 'portal')
]

const suite = (id: string, owner: string, dir: string, runner: 'bun' | 'vitest') => ({
  id,
  owner,
  kind: 'workspace' as const,
  dir,
  cwd: dir,
  runner,
  preload: null,
  environment: {},
  configFiles: [],
  include: [],
  exclude: []
})

const VIEW = {
  revision: 'h'.repeat(40),
  contextIdentity: 'inventory-context',
  suites: [
    suite('cli', '@attalabs/vinaya', 'apps/cli', 'bun'),
    suite('api-core', '@attalabs/api-core', 'packages/api-core', 'vitest'),
    suite('portal', '@vinaya/portal', 'apps/vinaya-portal', 'bun')
  ],
  tests: TESTS
} as unknown as InventoryView

const plan = (over: Partial<SelectionPlan> = {}): SelectionPlan =>
  ({
    identity: 'plan',
    changes: [],
    required: [],
    fallbacks: [],
    obligations: [],
    records: { commit: null, recorded: [], fallbacks: [] },
    removedTests: [],
    wholeSuites: [],
    leftOut: [],
    reused: [],
    ...over
  }) as unknown as SelectionPlan

/** The obligation the selection adds for a failed test of the last refused run. */
const failedRerun = (test: string) => ({
  test,
  suite: 'cli',
  runner: 'bun' as const,
  obligation: 'failed-test-rerun',
  kind: 'policy' as const,
  reason: 'the last refused run on this branch failed it or did not confirm it'
})

const required = (test: string) => ({ test, suite: 'cli', runner: 'bun' as const, reasons: [] })

describe('the plan a push freezes', () => {
  it('runs each planned test and each unresolved failed test once, each file in a runner start of its own', () => {
    const local = localNativePlan({
      plan: plan({
        required: [required('apps/cli/tests/a.test.ts')],
        obligations: [failedRerun('apps/cli/tests/failed.test.ts'), failedRerun('apps/cli/tests/a.test.ts')]
      }),
      view: VIEW
    })
    expect(local.problems).toEqual([])
    expect(local.groups.map((g) => [g.id, g.scope, g.tests, g.args])).toEqual([
      ['cli@default#1of2', 'files', ['apps/cli/tests/a.test.ts'], ['./tests/a.test.ts']],
      ['cli@default#2of2', 'files', ['apps/cli/tests/failed.test.ts'], ['./tests/failed.test.ts']]
    ])
    // Each one-file group keeps its suite's runner, folder, configuration, environment and preload.
    for (const g of local.groups)
      expect([g.runner, g.cwd, g.configuration, g.environment, g.preload]).toEqual([
        'bun',
        'apps/cli',
        'default',
        { timeoutMs: 30000 },
        null
      ])
    expect(local.identities).toEqual(['apps/cli/tests/a.test.ts@default', 'apps/cli/tests/failed.test.ts@default'])
  })

  it('a selected Vitest suite without a whole-suite owner runs only its planned files', () => {
    const local = localNativePlan({
      plan: plan({ required: [{ ...required('packages/api-core/src/x.test.ts'), suite: 'api-core' }] }),
      view: VIEW
    })
    expect(local.groups.map((g) => [g.id, g.scope, g.tests])).toEqual([
      ['api-core@default', 'files', ['packages/api-core/src/x.test.ts']]
    ])
    expect(local.expanded).toEqual([])
  })

  it('a suite the plan runs whole is one whole-suite runner start', () => {
    const local = localNativePlan({
      plan: plan({
        changes: [{ path: 'apps/vinaya-portal/src/page.tsx', status: 'modified', accountedBy: [] }],
        wholeSuites: [{ suite: 'portal', reason: 'not modeled', tests: ['apps/vinaya-portal/src/p.test.ts'] }]
      }),
      view: VIEW
    })
    expect(local.groups.map((g) => [g.id, g.scope])).toEqual([['portal@default', 'suite']])
  })

  it('an empty plan starts nothing, and a removed test is never run', () => {
    expect(localNativePlan({ plan: plan(), view: VIEW })).toMatchObject({ groups: [], identities: [] })
    expect(
      localNativePlan({
        plan: plan({ required: [required('apps/cli/tests/a.test.ts')], removedTests: ['apps/cli/tests/a.test.ts'] }),
        view: VIEW
      }).groups
    ).toEqual([])
  })

  it('a planned test the head inventory does not hold is a problem, never dropped', () => {
    const local = localNativePlan({
      plan: plan({ required: [required('apps/cli/tests/gone.test.ts')] }),
      view: VIEW
    })
    expect(local.problems).toEqual([expect.objectContaining({ code: 'missing', path: 'apps/cli/tests/gone.test.ts' })])
  })
})

describe('the plan a push freezes from a branch-side set', () => {
  const MAIN_ONLY = 'apps/cli/src/main-only.ts'
  const BRANCH = 'apps/cli/src/branch.ts'
  const changes = [MAIN_ONLY, BRANCH, 'apps/cli/src/other-main.ts'].map((path) => ({
    path,
    status: 'modified' as const,
    accountedBy: []
  }))
  const because = (test: string, ...vias: string[]) => ({
    ...required(test),
    reasons: vias.map((via) => ({
      kind: 'direct-dependency' as const,
      detail: 'imports the changed file',
      via,
      revision: 'head' as const
    }))
  })

  it('leaves out a test every reason of which names a path only the default branch changed, and keeps the rest', () => {
    const p = plan({
      changes,
      required: [
        because('apps/cli/tests/a.test.ts', MAIN_ONLY),
        because('apps/cli/tests/b.test.ts', BRANCH),
        because('apps/cli/tests/failed.test.ts', MAIN_ONLY, BRANCH)
      ]
    })
    expect(leftOutByBranchSide(p, [BRANCH], () => [])).toEqual(['apps/cli/tests/a.test.ts'])
  })

  it('a reason naming no single changed path — a folder, an installed package, a glob — keeps its test', () => {
    for (const via of ['apps/cli/src', 'typescript', 'apps/cli/tests/**/*.test.ts'])
      expect(
        leftOutByBranchSide(
          plan({ changes, required: [because('apps/cli/tests/a.test.ts', MAIN_ONLY, via)] }),
          [BRANCH],
          () => []
        )
      ).toEqual([])
  })

  it('a fallback scope over default-branch paths only is left out; the plan’s own duties always stay', () => {
    const p = plan({
      changes,
      fallbacks: [
        { id: 'unknown:apps/cli', reason: 'unmodeled', paths: [MAIN_ONLY], tests: ['apps/cli/tests/b.test.ts'] }
      ],
      obligations: [
        {
          test: 'apps/cli/tests/a.test.ts',
          suite: 'cli',
          runner: 'bun',
          obligation: 'duty',
          kind: 'policy',
          reason: 'always'
        }
      ],
      required: [because('apps/cli/tests/a.test.ts', MAIN_ONLY)]
    })
    expect(leftOutByBranchSide(p, [BRANCH], () => [])).toEqual(['apps/cli/tests/b.test.ts'])
  })

  it('a test the selector credited to a default-branch path stays only when the branch-side comparison selects it too', () => {
    // The selector names only the first change a test's import walk reaches; the comparison whose every changed path
    // is in the branch-side set finds the branch-side path behind the test, and selects nothing a default-branch
    // path alone reaches.
    const p = plan({
      changes,
      required: [
        because('apps/cli/tests/a.test.ts', MAIN_ONLY),
        because('apps/cli/tests/b.test.ts', 'apps/cli/src/other-main.ts')
      ]
    })
    expect(leftOutByBranchSide(p, [BRANCH], () => ['apps/cli/tests/a.test.ts'])).toEqual(['apps/cli/tests/b.test.ts'])
    let asked = 0
    leftOutByBranchSide(plan({ changes, required: [because('apps/cli/tests/a.test.ts', BRANCH)] }), [BRANCH], () => {
      asked++
      return []
    })
    expect(asked).toBe(0)
  })

  it('the branch-side comparison base differs from the head in exactly the branch-side paths (real git repository)', () => {
    const dir = fixtureDir('vinaya-branch-side-base-')
    const env = stripVinayaEnv({ ...process.env })
    for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env }).trim()
    const put = (files: Record<string, string>, message: string) => {
      for (const [file, content] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, file)), { recursive: true })
        writeFileSync(join(dir, file), content)
      }
      git('add', '-A')
      git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', message)
      return git('rev-parse', 'HEAD')
    }
    git('init', '-q', '-b', 'main')
    put({ 'shared.txt': 'one\ntwo\nthree\n', 'gone.txt': 'gone\n' }, 'base')
    git('checkout', '-q', '-b', 'task/x/1')
    // A branch change already proven at the recorded head: never part of the branch-side comparison.
    put({ 'early.txt': 'early\n', 'shared.txt': 'ONE\ntwo\nthree\n' }, 'early branch work')
    const recordHead = git('rev-parse', 'HEAD')
    git('checkout', '-q', 'main')
    put({ 'shared.txt': 'one\ntwo\nTHREE\n', 'main-only.txt': 'main\n' }, 'default-branch work')
    git('checkout', '-q', 'task/x/1')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-ff', '--no-edit', 'main')
    git('rm', '-q', 'gone.txt')
    const head = put({ 'late.txt': 'late\n' }, 'late branch work')
    const sides = ['gone.txt', 'late.txt', 'shared.txt']
    const sideBase = branchSideBase(dir, recordHead, head, sides)
    expect(sideBase).not.toBeNull()
    expect(
      git('diff', '--name-only', sideBase as string, head)
        .split('\n')
        .sort()
    ).toEqual(sides)
    expect(git('show', `${sideBase}:shared.txt`)).toBe('ONE\ntwo\nthree')
    expect(branchSideBase(dir, 'no-such-commit', head, sides)).toBeNull()
  })

  it('an empty branch-side set still runs every obligation, and the plan counts what it left out', () => {
    const p = plan({
      changes,
      required: [because('apps/cli/tests/a.test.ts', MAIN_ONLY), because('apps/cli/tests/failed.test.ts', MAIN_ONLY)]
    })
    expect(leftOutByBranchSide(p, [], () => [])).toEqual(['apps/cli/tests/a.test.ts', 'apps/cli/tests/failed.test.ts'])
    // The failed test is an obligation of the selection: never left out.
    const withDuty = { ...p, obligations: [failedRerun('apps/cli/tests/failed.test.ts')] }
    const leftOut = leftOutByBranchSide(withDuty, [], () => [])
    expect(leftOut).toEqual(['apps/cli/tests/a.test.ts'])
    const local = localNativePlan({ plan: { ...withDuty, leftOut }, view: VIEW })
    expect(local.identities).toEqual(['apps/cli/tests/failed.test.ts@default'])
  })

  it('a whole-suite expansion runs as before, its left-out tests inside it', () => {
    const p = plan({
      changes: [{ path: 'apps/vinaya-portal/src/page.tsx', status: 'modified', accountedBy: [] }],
      required: [{ ...because('apps/vinaya-portal/src/p.test.ts', 'apps/vinaya-portal/src/page.tsx'), suite: 'portal' }]
    })
    const whole = {
      ...p,
      wholeSuites: [{ suite: 'portal', reason: 'not modeled', tests: ['apps/vinaya-portal/src/p.test.ts'] }]
    }
    const leftOut = leftOutByBranchSide(whole, [], () => [])
    expect(leftOut).toEqual([])
    const local = localNativePlan({ plan: { ...whole, leftOut }, view: VIEW })
    expect(local.groups.map((g) => [g.id, g.scope])).toEqual([['portal@default', 'suite']])
  })
})

describe('a plan of many files, one file per runner start', () => {
  const files = Array.from({ length: 300 }, (_, i) => `apps/cli/tests/t${String(i).padStart(3, '0')}.test.ts`)
  const view = { ...VIEW, tests: files.map((f) => identity(f, 'cli')) } as unknown as InventoryView
  const local = () => localNativePlan({ plan: plan({ required: files.map((f) => required(f)) }), view })

  it('holds 300 files in 300 one-file groups with unique ids, every file once, under the unchanged execution version', () => {
    const { groups, identities, problems } = local()
    expect(problems).toEqual([])
    expect(LOCAL_GROUP_FILE_CAP).toBe(FILES_PER_RUNNER)
    expect(LOCAL_GROUP_FILE_CAP).toBe(1)
    expect(LOCAL_RUN_EXECUTION).toBe('native-local-run@1')
    expect(groups).toHaveLength(300)
    expect(groups.every((g) => g.tests.length === 1)).toBe(true)
    expect(new Set(groups.map((g) => g.id)).size).toBe(300)
    expect(groups[0]?.id).toBe('cli@default#1of300')
    expect(groups.flatMap((g) => g.tests)).toEqual(files)
    expect(identities).toEqual(files.map((f) => `${f}@default`))
  })

  it('writes one checkpoint record per finished file and counts every file executed', async () => {
    const { groups, identities } = local()
    const native = nativeOf(groups)
    const written: unknown[] = []
    const outcome = await runFrozenPlan('/repo', native, {
      run: (gs, onGroupEnd) => {
        const executions = gs.map((g) => ({
          group: g.id,
          outcome: 'completed' as const,
          files: g.tests.map((t) => t.slice('apps/cli/'.length))
        }))
        for (const g of gs) onGroupEnd({ ...groupOutcome(g), confirmed: [...g.tests.map((t) => `${t}@default`)] })
        return ran({ executions })
      },
      state: () => 'same',
      context: () => native.context,
      roots: ['/repo'],
      groupRecord: {
        head: 'h'.repeat(40),
        branch: 'task/x/1',
        treeClean: true,
        runStartedAt: new Date(0),
        write: (r: unknown) => void written.push(r)
      } as never
    })
    expect(written).toHaveLength(300)
    expect(outcome.completion.executed).toEqual(identities)
    expect(outcome.passed).toBe(true)
  })
})

// ── The verdict of a run ─────────────────────────────────────────────────────

const GROUP: NativeGroup = {
  id: 'cli@default',
  suite: 'cli',
  owner: '@attalabs/vinaya',
  kind: 'workspace',
  runner: 'bun',
  cwd: 'apps/cli',
  preload: null,
  environment: {},
  configuration: 'default',
  scope: 'files',
  reason: null,
  tests: ['apps/cli/tests/a.test.ts', 'apps/cli/tests/b.test.ts'],
  args: ['./tests/a.test.ts', './tests/b.test.ts'],
  exclude: []
}

const nativeOf = (groups: NativeGroup[], context = 'ctx'): NativeSelection => ({
  version: 1,
  base: 'm'.repeat(40),
  baseKind: 'merge-base',
  plan: 'plan',
  inventory: 'inventory-context',
  context,
  identities: groups.flatMap((g) => g.tests.map((t) => `${t}@${g.configuration}`)).sort(),
  obligations: [],
  groups,
  expanded: [],
  command: groups.length > 0 ? nativeRunCommand('c'.repeat(64), ['x@default']) : null
})

const ran = (over: Partial<RunResult> = {}): RunResult => ({
  failedRunners: [],
  problems: [],
  executions: [{ group: 'cli@default', outcome: 'completed', files: ['tests/a.test.ts', 'tests/b.test.ts'] }],
  failedTests: {},
  ...over
})

const verdict = async (
  result: RunResult | null,
  over: { state?: () => string | null; context?: () => string | null } = {}
) => {
  let calls = 0
  const outcome = await runFrozenPlan('/repo', nativeOf(result === null ? [] : [GROUP]), {
    run: () => {
      calls++
      return result as RunResult
    },
    state: over.state ?? (() => 'same'),
    context: over.context ?? (() => 'ctx'),
    roots: ['/repo']
  })
  return { outcome, calls }
}

describe('the verdict of a native run', () => {
  it('a complete green run of exactly the plan passes', async () => {
    const { outcome } = await verdict(ran())
    expect(outcome).toMatchObject({ passed: true, failed: [], drift: null })
    expect(outcome.completion.executed).toEqual([
      'apps/cli/tests/a.test.ts@default',
      'apps/cli/tests/b.test.ts@default'
    ])
  })

  it('an empty plan starts no runner and passes', async () => {
    const { outcome, calls } = await verdict(null)
    expect(calls).toBe(0)
    expect(outcome.passed).toBe(true)
  })

  it('a failing runner names its failing tests', async () => {
    const { outcome } = await verdict(
      ran({ failedRunners: ['cli@default'], failedTests: { 'cli@default': ['apps/cli/tests/b.test.ts'] } })
    )
    expect(outcome).toMatchObject({ passed: false, failed: ['apps/cli/tests/b.test.ts'] })
  })

  it.each([
    [
      'a missing file',
      ran({ executions: [{ group: 'cli@default', outcome: 'completed', files: ['tests/a.test.ts'] }] })
    ],
    [
      'an extra file',
      ran({
        executions: [
          {
            group: 'cli@default',
            outcome: 'completed',
            files: ['tests/a.test.ts', 'tests/b.test.ts', 'tests/c.test.ts']
          }
        ]
      })
    ],
    [
      'a file run twice',
      ran({
        executions: [
          {
            group: 'cli@default',
            outcome: 'completed',
            files: ['tests/a.test.ts', 'tests/b.test.ts', 'tests/b.test.ts']
          }
        ]
      })
    ],
    ['an unreadable report', ran({ executions: [{ group: 'cli@default', outcome: 'unreadable', files: [] }] })],
    [
      'an interrupted runner',
      ran({ executions: [{ group: 'cli@default', outcome: 'signaled', detail: 'SIGTERM', files: [] }] })
    ],
    ['no report at all', ran({ executions: [] })]
  ])('%s never establishes a pass, whatever the exit status', async (_name, result) => {
    const problems = completionOf([GROUP], result, ['/repo']).problems
    expect(problems.length).toBeGreaterThan(0)
    const { outcome } = await verdict(result)
    expect(outcome.passed).toBe(false)
    expect(outcome.failed).toBe('all')
  })

  it('a head or tree that moved during the run, or a changed context, proves nothing', async () => {
    let state = 0
    expect((await verdict(ran(), { state: () => `s${state++}` })).outcome).toMatchObject({
      passed: false,
      drift: expect.stringContaining('tracked tree')
    })
    let context = 0
    expect((await verdict(ran(), { context: () => (context++ === 0 ? 'ctx' : 'other') })).outcome).toMatchObject({
      passed: false,
      drift: expect.stringContaining('verification context')
    })
    expect((await verdict(ran(), { context: () => null })).outcome.passed).toBe(false)
  })
})

// ── What a failed run confirms, group by group ───────────────────────────────

const VT_GROUP: NativeGroup = {
  ...GROUP,
  id: 'api-core@default',
  suite: 'api-core',
  owner: '@attalabs/api-core',
  runner: 'vitest',
  cwd: 'packages/api-core',
  tests: ['packages/api-core/src/x.test.ts', 'packages/api-core/src/y.test.ts'],
  args: ['src/x.test.ts', 'src/y.test.ts']
}

const groupOutcome = (group: NativeGroup, over: Partial<GroupOutcome> = {}): GroupOutcome => ({
  group: group.id,
  executed: [...group.tests],
  failed: [],
  unreported: [],
  trusted: true,
  confirmed: [...group.tests],
  obligations: [],
  ...over
})

describe('what a failed native run confirms', () => {
  const A = 'apps/cli/tests/a.test.ts'
  const B = 'apps/cli/tests/b.test.ts'
  const [X, Y] = VT_GROUP.tests as [string, string]
  const cliFailedB = groupOutcome(GROUP, { failed: [B], confirmed: [A], obligations: [B] })
  const vtUntrusted = groupOutcome(VT_GROUP, { trusted: false, confirmed: [], obligations: [X, Y] })
  const result = (outcomes: GroupOutcome[]): RunResult => ({
    failedRunners: outcomes.filter((o) => o.obligations.length > 0).map((o) => o.group),
    problems: [],
    executions: [
      { group: GROUP.id, outcome: 'completed', files: ['tests/a.test.ts', 'tests/b.test.ts'] },
      { group: VT_GROUP.id, outcome: 'completed', files: ['src/x.test.ts', 'src/y.test.ts'] }
    ],
    failedTests: {},
    outcomes
  })
  type Writes = { records: FailedTestsRecord[]; snapshots: FailedTestsRecord[][] }
  const run = async (
    outcomes: GroupOutcome[],
    over: {
      state?: () => string | null
      context?: () => string | null
      treeClean?: boolean | null
      runResult?: RunResult
    } = {}
  ) => {
    const writes: Writes = { records: [], snapshots: [] }
    const outcome = await runFrozenPlan('/repo', nativeOf([GROUP, VT_GROUP]), {
      run: (_groups, onGroupEnd) => {
        for (const ended of outcomes) {
          onGroupEnd(ended)
          writes.snapshots.push([...writes.records])
        }
        return over.runResult ?? result(outcomes)
      },
      state: over.state ?? (() => 'same'),
      context: over.context ?? (() => 'ctx'),
      roots: ['/repo'],
      now: () => new Date('2026-11-01T00:00:00.000Z'),
      groupRecord: {
        head: 'h'.repeat(40),
        branch: 'task/x/1',
        runStartedAt: '2026-11-01T00:00:00.000Z',
        treeClean: over.treeClean === undefined ? true : over.treeClean,
        write: (record) => writes.records.push(record)
      }
    })
    return { outcome, writes }
  }

  it('one untrusted runner costs only its own tests; a trusted one keeps only its named failure', async () => {
    const { outcome } = await run([cliFailedB, vtUntrusted])
    expect(outcome).toMatchObject({ passed: false, failed: [B], unreported: [], unconfirmed: [B, X, Y] })
  })

  it('a runner that names no file yields only its own tests', async () => {
    const cliUntrusted = groupOutcome(GROUP, { trusted: false, confirmed: [], obligations: [A, B] })
    expect((await run([cliUntrusted, groupOutcome(VT_GROUP)])).outcome).toMatchObject({
      failed: 'all',
      unconfirmed: [A, B]
    })
  })

  it('named failures and unreported files are named apart, and only they stay unconfirmed', async () => {
    const vtMissingY = groupOutcome(VT_GROUP, { executed: [X], unreported: [Y], confirmed: [X], obligations: [Y] })
    expect((await run([cliFailedB, vtMissingY])).outcome).toMatchObject({
      failed: [B, Y],
      unreported: [Y],
      unconfirmed: [B, Y]
    })
  })

  it('after each finished group a record bound to this run holds the finished obligations and every unfinished test', async () => {
    const { writes } = await run([cliFailedB, vtUntrusted])
    // A stop after the first group would find exactly this record.
    expect(writes.snapshots[0]).toEqual([
      {
        version: 1,
        head: 'h'.repeat(40),
        branch: 'task/x/1',
        failed: [
          '/repo/apps/cli/tests/b.test.ts',
          '/repo/packages/api-core/src/x.test.ts',
          '/repo/packages/api-core/src/y.test.ts'
        ],
        recordedAt: '2026-11-01T00:00:00.000Z',
        selectionCompleted: true,
        context: 'ctx',
        confirmed: ['apps/cli/tests/a.test.ts'],
        failedHoldsUnconfirmed: true,
        unreported: [],
        runStartedAt: '2026-11-01T00:00:00.000Z'
      }
    ])
    expect(writes.records).toHaveLength(2)
  })

  it('a group that leaves nothing confirmed so far writes no record, so an earlier one stays', async () => {
    const cliUntrusted = groupOutcome(GROUP, { trusted: false, confirmed: [], obligations: [A, B] })
    expect((await run([cliUntrusted, vtUntrusted])).writes.records).toEqual([])
  })

  it('no record is written per group when the tracked tree was not clean at the start', async () => {
    for (const treeClean of [false, null])
      expect((await run([cliFailedB, vtUntrusted], { treeClean })).writes.records).toEqual([])
  })

  it('a state or context that moved during the run writes, at the next group, a record that confirms nothing, then stops', async () => {
    for (const over of [
      {
        state: (() => {
          let reads = 0
          return () => (reads++ === 0 ? 'same' : 'moved')
        })()
      },
      {
        context: (() => {
          let reads = 0
          return () => (reads++ === 0 ? 'ctx' : 'other')
        })()
      }
    ]) {
      const { outcome, writes } = await run([cliFailedB, groupOutcome(VT_GROUP)], over)
      expect(writes.records).toEqual([
        expect.objectContaining({
          selectionCompleted: false,
          failed: [
            '/repo/apps/cli/tests/a.test.ts',
            '/repo/apps/cli/tests/b.test.ts',
            '/repo/packages/api-core/src/x.test.ts',
            '/repo/packages/api-core/src/y.test.ts'
          ]
        })
      ])
      expect(writes.records[0]?.failedHoldsUnconfirmed).toBeUndefined()
      expect(outcome.drift).not.toBeNull()
    }
  })
})

// ── Real runner starts ───────────────────────────────────────────────────────

describe('real native runner starts', () => {
  function suiteDir(files: Record<string, string>): string {
    const dir = realpathSync(fixtureDir('local-run-native-'))
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
    return dir
  }
  const pass = `import { test } from 'bun:test'\ntest('ok', () => {})\n`
  const fail = `import { expect, test } from 'bun:test'\ntest('bad', () => expect(1).toBe(2))\n`
  const group = (tests: string[], environment: NativeGroup['environment'] = {}): NativeGroup => ({
    ...GROUP,
    cwd: '.',
    environment,
    tests,
    args: tests.map((t) => `./${t}`)
  })

  it('every scheduled file executes once and the report confirms exactly those identities', async () => {
    const dir = suiteDir({ 'a.test.ts': pass, 'b.test.ts': pass })
    const g = group(['a.test.ts', 'b.test.ts'])
    const result = await runGroups(dir, [g], { log: () => {} })
    expect(result.failedRunners).toEqual([])
    expect(completionOf([g], result, [dir])).toMatchObject({
      completed: true,
      executed: ['a.test.ts@default', 'b.test.ts@default'],
      problems: []
    })
  })

  it('a failing file is named, and a file over its own timeout fails rather than reading green', async () => {
    const slow = `import { test } from 'bun:test'\ntest('slow', async () => { await new Promise((r) => setTimeout(r, 2000)) })\n`
    const dir = suiteDir({ 'a.test.ts': pass, 'b.test.ts': fail, 'c.test.ts': slow })
    const g = group(['a.test.ts', 'b.test.ts', 'c.test.ts'], { timeoutMs: 200 })
    const result = await runGroups(dir, [g], { log: () => {} })
    expect(result.failedRunners).toEqual(['cli@default'])
    expect(result.failedTests['cli@default']).toEqual(['b.test.ts', 'c.test.ts'])
  })

  it('a runner killed mid-run is interrupted: no executed identity, no pass', async () => {
    const dir = suiteDir({
      'a.test.ts': `import { test } from 'bun:test'\ntest('die', () => { process.kill(process.pid, 'SIGKILL') })\n`
    })
    const g = group(['a.test.ts'])
    const result = await runGroups(dir, [g], { log: () => {} })
    expect(result.executions[0]?.outcome).toBe('signaled')
    expect(result.failedTests['cli@default']).toBe('all')
    const completion = completionOf([g], result, [dir])
    expect(completion.completed).toBe(false)
    expect(completion.executed).toEqual([])
  })

  it('a file that crashes or exits early costs only itself: each finished file rewrites the record, the rest stay confirmed', async () => {
    const dir = suiteDir({
      'a.test.ts': pass,
      'b.test.ts': `import { test } from 'bun:test'\ntest('crash', () => { process.kill(process.pid, 'SIGKILL') })\n`,
      'c.test.ts': `import { test } from 'bun:test'\ntest('leaves', () => { process.exit(0) })\n`,
      'd.test.ts': pass
    })
    const tests = ['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts'].map((id) => ({
      id,
      suite: 'cli',
      owner: '@attalabs/vinaya',
      kind: 'workspace' as const,
      runner: 'bun' as const,
      cwd: '.',
      preload: null,
      environment: {},
      configuration: 'default'
    }))
    // The plan is formed the way a push forms it: one file per group.
    const { groups, problems } = groupNativeTests({ tests, universe: tests, maxFilesPerGroup: LOCAL_GROUP_FILE_CAP })
    expect(problems).toEqual([])
    expect(groups.map((g) => g.tests)).toEqual([['a.test.ts'], ['b.test.ts'], ['c.test.ts'], ['d.test.ts']])
    const native = nativeOf(groups)
    const runPlan = async (allGroups: boolean, concurrency?: number) => {
      const records: FailedTestsRecord[] = []
      const outcome = await runFrozenPlan(dir, native, {
        allGroups,
        ...(concurrency !== undefined ? { concurrency } : {}),
        state: () => 'same',
        context: () => 'ctx',
        roots: [dir],
        groupRecord: {
          head: 'h'.repeat(40),
          branch: 'task/x/1',
          runStartedAt: '2026-11-01T00:00:00.000Z',
          treeClean: true,
          write: (record) => records.push(record)
        },
        runGroups: (root, gs, options) => runGroups(root, gs, { ...options, log: () => {}, announce: false })
      })
      return { outcome, records }
    }
    const abs = (...ids: string[]) => ids.map((id) => join(dir, id))

    // A review round at one file after another runs every file: the record is rewritten as each one ends, and every one
    // keeps `a` confirmed.
    const round = await runPlan(true, 1)
    expect(round.records).toHaveLength(4)
    expect(round.records.map((r) => r.confirmed)).toEqual([
      ['a.test.ts'],
      ['a.test.ts'],
      ['a.test.ts'],
      ['a.test.ts', 'd.test.ts']
    ])
    expect(round.records.at(-1)?.failed).toEqual(abs('b.test.ts', 'c.test.ts'))
    expect(round.outcome).toMatchObject({ passed: false, unconfirmed: ['b.test.ts', 'c.test.ts'] })

    // A push stops after its first failing runner, now one file: the crash leaves `a` confirmed and the rest owed.
    const push = await runPlan(false, 1)
    expect(push.records).toHaveLength(2)
    expect(push.records.at(-1)?.confirmed).toEqual(['a.test.ts'])
    expect(push.records.at(-1)?.failed).toEqual(abs('b.test.ts', 'c.test.ts', 'd.test.ts'))
    expect(push.outcome).toMatchObject({ passed: false, stopped: { tests: 2, groups: 2 } })

    // At the default, four files at once: the record is rewritten as each file ends, in whatever order they end, and the
    // round reaches the same verdict and the same final record as one file after another.
    const together = await runPlan(true)
    const verdictOf = (outcome: typeof round.outcome) => {
      const { reports, ...rest } = outcome
      return { ...rest, reports: (reports ?? []).length }
    }
    expect(verdictOf(together.outcome)).toEqual(verdictOf(round.outcome))
    expect(together.records.length).toBeGreaterThan(0)
    expect(together.records.length).toBeLessThanOrEqual(4)
    for (const record of together.records)
      expect(['a.test.ts', 'd.test.ts']).toEqual(expect.arrayContaining(record.confirmed ?? []))
    const last = together.records.at(-1)
    expect([last?.confirmed, last?.failed, last?.unreported]).toEqual([
      ['a.test.ts', 'd.test.ts'],
      abs('b.test.ts', 'c.test.ts'),
      round.records.at(-1)?.unreported
    ])
  }, 180_000)

  it('a runner never sees the git variables of the hook that started it', async () => {
    const probe = join(fixtureDir('local-run-env-'), 'env.json')
    const dir = suiteDir({
      'a.test.ts': `import { test } from 'bun:test'\nimport { writeFileSync } from 'node:fs'\ntest('env', () => writeFileSync(${JSON.stringify(probe)}, JSON.stringify(Object.keys(process.env).filter((k) => k.startsWith('GIT_')))))\n`
    })
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_DIR: '/nowhere', GIT_CONFIG_KEY_0: 'x' }
    const cleaned: NodeJS.ProcessEnv = {}
    for (const [key, value] of Object.entries(env)) if (!key.startsWith('GIT_')) cleaned[key] = value
    await runGroups(dir, [group(['a.test.ts'])], { log: () => {}, env: cleaned })
    expect(JSON.parse(readFileSync(probe, 'utf8'))).toEqual([])
  })
})

// ── What a run records ───────────────────────────────────────────────────────

describe('what a native run records', () => {
  const memoryCache = () => {
    const store = new Map<string, TestRunCacheRecord>()
    return {
      get: (key: string) => store.get(key),
      set: (key: string, record: TestRunCacheRecord) => void store.set(key, record)
    }
  }
  function repo(): { dir: string; head: string } {
    const dir = realpathSync(fixtureDir('local-run-record-'))
    const env = { ...process.env }
    for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, env, stdio: 'ignore' })
    writeFileSync(join(dir, 'a.test.ts'), 'x\n')
    git('init', '-q', '-b', 'task/x/1')
    git('add', '.')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base')
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8', env }).trim()
    return { dir, head }
  }
  const frozen = (dir: string, head: string, identities: string[]): SelectionNote => {
    const context = nativeContext(
      computeVerificationContext(dir, runEnvironment())?.digest ?? null,
      'inventory-context'
    ) as string
    const groups = identities.length > 0 ? [{ ...GROUP, cwd: '.', tests: ['a.test.ts'], args: ['./a.test.ts'] }] : []
    return {
      version: 1,
      mode: 'full',
      head,
      fullCount: identities.length,
      selected: identities.map(() => join(dir, 'a.test.ts')),
      context,
      native: {
        ...nativeOf(groups, context),
        identities,
        command: identities.length > 0 ? nativeRunCommand(context, identities) : null
      }
    }
  }
  const green = (identities: string[]): LocalRunOutcome => ({
    passed: true,
    failed: [],
    drift: null,
    completion: { version: 1, completed: true, executed: identities, failedRunners: [], problems: [] }
  })

  it('a complete green run leaves the passing record, the head-bound result and a receipt under its own context', async () => {
    const { dir, head } = repo()
    const note = frozen(dir, head, ['a.test.ts@default'])
    const cache = memoryCache()
    const { receipt } = await recordLocalRun({
      repoRoot: dir,
      note,
      outcome: green(['a.test.ts@default']),
      log: ' 1 pass',
      elapsedSeconds: 1,
      mode: 'ready',
      cache
    })
    expect(receipt).toBe(true)
    expect(JSON.parse(readJsonUnderGit(dir, FAILED_TESTS_RECORD) as string)).toMatchObject({
      version: 2,
      kind: 'passed',
      head,
      context: note.native?.context
    })
    expect(JSON.parse(readJsonUnderGit(dir, LAST_PUSH_RESULT) as string)).toMatchObject({
      head,
      mode: 'ready',
      outcome: 'passed',
      selectionCompleted: true,
      native: { completed: true, executed: ['a.test.ts@default'] }
    })
    const reused = await lookupGreenRun(note.native?.command as string, dir, cache)
    expect(reused?.output).toBe(' 1 pass')
  })

  it('the last-push result carries the failing cases, sanitized and bounded', async () => {
    // What the scheduler hands on: a group outcome's failing cases reach the run's outcome as they are.
    const reported = [{ test: 'apps/cli/tests/b.test.ts', cases: [{ name: 'b > breaks', error: 'Error: no' }] }]
    const { outcome: ranOutcome } = await verdict(
      ran({
        failedRunners: ['cli@default'],
        failedTests: { 'cli@default': ['apps/cli/tests/b.test.ts'] },
        outcomes: [
          {
            group: 'cli@default',
            executed: ['apps/cli/tests/a.test.ts', 'apps/cli/tests/b.test.ts'],
            failed: ['apps/cli/tests/b.test.ts'],
            unreported: [],
            trusted: true,
            confirmed: ['apps/cli/tests/a.test.ts'],
            obligations: ['apps/cli/tests/b.test.ts'],
            failures: reported
          }
        ]
      })
    )
    expect(ranOutcome.failures).toEqual(reported)
    expect((await verdict(ran())).outcome).not.toHaveProperty('failures')

    const { dir, head } = repo()
    const note = frozen(dir, head, ['a.test.ts@default'])
    // A key the redaction knows only at its full length, written so that a cut at the error's limit would split it.
    const key = ['sk', 'ant', 'a'.repeat(30)].join('-')
    const long = `Error: ${'x'.repeat(1178)} ${key} and the rest`
    expect(long.indexOf(key)).toBeLessThan(1200)
    expect(long.indexOf(key) + key.length).toBeGreaterThan(1200)
    const cases = [
      { name: 'outer > leaks a key', error: long },
      ...Array.from({ length: 10 }, (_, index) => ({ name: `outer > case ${index + 2}`, error: `Error: ${index + 2}` }))
    ]
    const refused: LocalRunOutcome = {
      passed: false,
      failed: ['a.test.ts'],
      failures: [
        { test: 'a.test.ts', cases, omitted: 2 },
        { test: 'empty.test.ts', cases: [] }
      ],
      drift: null,
      completion: {
        version: 1,
        completed: true,
        executed: ['a.test.ts@default'],
        failedRunners: ['cli@default'],
        problems: []
      }
    }
    await recordLocalRun({ repoRoot: dir, note, outcome: refused, log: ' 1 fail', elapsedSeconds: 1, mode: 'ready' })
    const recorded = readLastPushResult(dir)
    expect(recorded?.outcome).toBe('failed')
    expect(recorded?.failures?.map((failure) => failure.file)).toEqual([join(dir, 'a.test.ts')])
    const kept = recorded?.failures?.[0]
    // Ten cases are kept and the eleventh is counted, on top of the two the scheduler had already left out.
    expect(kept?.cases.map((entry) => entry.name)).toEqual(cases.slice(0, 10).map((entry) => entry.name))
    expect(kept?.omitted).toBe(3)
    // The error went through the sanitizer whole, then was cut: no part of the key is left.
    const error = kept?.cases[0]?.error ?? ''
    expect(error.startsWith('Error: xxxx')).toBe(true)
    expect(error.length).toBeLessThanOrEqual(1201)
    expect(error).not.toContain('sk-ant')
    expect(error).toContain('<redacted')
    expect(kept?.cases[1]).toEqual({ name: 'outer > case 2', error: 'Error: 2' })

    // A run that passed carries none, whatever its outcome held.
    await recordLocalRun({
      repoRoot: dir,
      note,
      outcome: { ...green(['a.test.ts@default']), failures: refused.failures },
      log: ' 1 pass',
      elapsedSeconds: 1,
      mode: 'ready',
      cache: memoryCache()
    })
    const passed = readLastPushResult(dir)
    expect(passed?.outcome).toBe('passed')
    expect(passed).not.toHaveProperty('failures')
  })

  it('a refused run leaves its failed record under its context, and no receipt', async () => {
    const { dir, head } = repo()
    const note = frozen(dir, head, ['a.test.ts@default'])
    const cache = memoryCache()
    const { receipt } = await recordLocalRun({
      repoRoot: dir,
      note,
      outcome: {
        passed: false,
        failed: ['a.test.ts'],
        drift: null,
        completion: {
          version: 1,
          completed: true,
          executed: ['a.test.ts@default'],
          failedRunners: ['cli@default'],
          problems: []
        }
      },
      log: ' 1 fail',
      elapsedSeconds: 1,
      mode: 'default',
      cache
    })
    expect(receipt).toBe(false)
    expect(JSON.parse(readJsonUnderGit(dir, FAILED_TESTS_RECORD) as string)).toMatchObject({
      version: 1,
      head,
      failed: [join(dir, 'a.test.ts')],
      selectionCompleted: true,
      context: note.native?.context
    })
    expect(await lookupGreenRun(note.native?.command as string, dir, cache)).toBeNull()
  })

  it('a push stops after the first failing group; a review round runs every group; both under the per-file limit', () => {
    expect(frozenPlanRunOptions({ allGroups: false })).toEqual({
      stopAfterFailedGroup: true,
      groupTimeLimitMs: GROUP_TIME_LIMIT_MS,
      concurrency: 4
    })
    expect(frozenPlanRunOptions({ allGroups: true, concurrency: 1 })).toEqual({
      stopAfterFailedGroup: false,
      groupTimeLimitMs: GROUP_TIME_LIMIT_MS,
      concurrency: 1
    })
    expect(GROUP_TIME_LIMIT_MS).toBe(15 * 60_000)
  })

  it('both local-run paths refuse a concurrency setting that is not a positive integer, naming it, before anything runs', () => {
    const dir = realpathSync(fixtureDir('local-run-concurrency-'))
    const context = 'c'.repeat(64)
    for (const value of ['0', '-2', '1.5', 'four', ''])
      for (const args of [
        ['run', '--log', '/dev/null'],
        ['exact', '--context', context, '--', 'a.test.ts@default']
      ]) {
        const run = spawnSync('bun', [join(import.meta.dir, 'local-run.ts'), ...args], {
          cwd: dir,
          env: { ...stripVinayaEnv(process.env), VINAYA_TEST_CONCURRENCY: value },
          encoding: 'utf8',
          timeout: 60_000,
          killSignal: 'SIGKILL'
        })
        expect(run.status).toBe(1)
        expect(`${run.stdout}${run.stderr}`).toContain(
          `VINAYA_TEST_CONCURRENCY must be a positive integer (the most test runners running at once), and it is ${JSON.stringify(value)}`
        )
      }
  }, 120_000)

  it('`run --all-groups` reaches the scheduler as no stop after a failing group; plain `run` stops', async () => {
    expect(parseRunArgs(['run', '--log', '/c'])).toEqual({ log: '/c', allGroups: false })
    expect(parseRunArgs(['run', '--all-groups', '--log', '/c'])).toEqual({ log: '/c', allGroups: true })
    const { dir, head } = repo()
    const note = frozen(dir, head, ['a.test.ts@default'])
    const group: NativeGroup = { ...GROUP, cwd: '.', tests: ['a.test.ts'], args: ['./a.test.ts'] }
    const native = { ...nativeOf([group], note.context), identities: ['a.test.ts@default'] }
    const seen: (boolean | undefined)[] = []
    const limits: (number | undefined)[] = []
    const concurrencies: (number | undefined)[] = []
    for (const allGroups of [false, true]) {
      await runFrozenPlan(dir, native, {
        allGroups: parseRunArgs(allGroups ? ['run', '--all-groups'] : ['run']).allGroups,
        ...(allGroups ? { concurrency: 3 } : {}),
        runGroups: (_root, groups, options) => {
          seen.push(options?.stopAfterFailedGroup)
          limits.push(options?.groupTimeLimitMs)
          concurrencies.push(options?.concurrency)
          return {
            failedRunners: [],
            problems: [],
            executions: groups.map((g) => ({ group: g.id, outcome: 'completed' as const, files: g.tests })),
            failedTests: {},
            outcomes: []
          }
        },
        state: () => 'same',
        context: () => note.context,
        roots: [dir]
      })
    }
    expect(seen).toEqual([true, false])
    // The push and the review round both reach the scheduler with the per-file limit.
    expect(limits).toEqual([GROUP_TIME_LIMIT_MS, GROUP_TIME_LIMIT_MS])
    // The setting's number reaches the scheduler; without one, the default of four runners at once.
    expect(concurrencies).toEqual([4, 3])
  })

  it('a run stopped after its first failing group credits no unrun test and names only the failing one', async () => {
    const { dir, head } = repo()
    const note = frozen(dir, head, ['a.test.ts@default', 'b.test.ts@default'])
    const first: NativeGroup = { ...GROUP, cwd: '.', tests: ['a.test.ts'], args: ['./a.test.ts'] }
    const second: NativeGroup = { ...first, id: 'second@default', tests: ['b.test.ts'], args: ['./b.test.ts'] }
    const native = {
      ...nativeOf([first, second], note.context),
      identities: ['a.test.ts@default', 'b.test.ts@default']
    }
    const stoppedNote: SelectionNote = { ...note, native }
    const startedGroups: string[] = []
    const outcome = await runFrozenPlan(dir, native, {
      run: (groups, onGroupEnd) => {
        startedGroups.push((groups[0] as NativeGroup).id)
        const ended = groupOutcome(first, { failed: ['a.test.ts'], confirmed: [], obligations: ['a.test.ts'] })
        onGroupEnd(ended)
        return {
          failedRunners: [first.id],
          problems: [],
          executions: [{ group: first.id, outcome: 'completed', files: ['a.test.ts'] }],
          failedTests: { [first.id]: ['a.test.ts'] },
          outcomes: [ended]
        }
      },
      state: () => 'same',
      context: () => note.context,
      roots: [dir]
    })
    expect(outcome).toMatchObject({ passed: false, failed: ['a.test.ts'], stopped: { tests: 1, groups: 1 } })
    expect(outcome.completion.problems).toEqual([])
    const cache = memoryCache()
    const { receipt } = await recordLocalRun({
      repoRoot: dir,
      note: stoppedNote,
      outcome,
      log: ' 1 fail',
      elapsedSeconds: 1,
      mode: 'default',
      cache
    })
    expect(receipt).toBe(false)
    const record = JSON.parse(readJsonUnderGit(dir, FAILED_TESTS_RECORD) as string)
    expect(record).toMatchObject({ version: 1, failedHoldsUnconfirmed: true, confirmed: [] })
    expect(record.kind).toBeUndefined()
    expect([...record.failed].sort()).toEqual([join(dir, 'a.test.ts'), join(dir, 'b.test.ts')])
    const last = JSON.parse(readJsonUnderGit(dir, LAST_PUSH_RESULT) as string)
    expect(last).toMatchObject({ outcome: 'failed', selectionCompleted: false, failed: [join(dir, 'a.test.ts')] })
    expect(await lookupGreenRun(native.command as string, dir, cache)).toBeNull()
  })

  it('a green run on an uncommitted tree leaves no passing record; drift leaves no proof at all', async () => {
    const { dir, head } = repo()
    writeFileSync(join(dir, 'a.test.ts'), 'edited\n')
    await recordLocalRun({
      repoRoot: dir,
      note: frozen(dir, head, ['a.test.ts@default']),
      outcome: green(['a.test.ts@default']),
      log: '',
      elapsedSeconds: 1,
      mode: 'ready',
      cache: memoryCache()
    })
    expect(readJsonUnderGit(dir, FAILED_TESTS_RECORD)).toBeNull()
    const cache = memoryCache()
    const note = frozen(dir, head, ['a.test.ts@default'])
    const { receipt } = await recordLocalRun({
      repoRoot: dir,
      note,
      outcome: {
        ...green(['a.test.ts@default']),
        passed: false,
        drift: 'the head or the tracked tree changed during the run'
      },
      log: '',
      elapsedSeconds: 1,
      mode: 'ready',
      cache
    })
    expect(receipt).toBe(false)
    expect(JSON.parse(readJsonUnderGit(dir, LAST_PUSH_RESULT) as string)).toMatchObject({
      outcome: 'failed',
      selectionCompleted: false
    })
  })

  /** A two-file plan in the fixture repository, so a run can confirm one file and not the other. */
  const twoFiles = (dir: string, head: string): SelectionNote => {
    const note = frozen(dir, head, ['a.test.ts@default', 'b.test.ts@default'])
    const groups = [{ ...GROUP, cwd: '.', tests: ['a.test.ts', 'b.test.ts'], args: ['./a.test.ts', './b.test.ts'] }]
    return { ...note, native: { ...(note.native as NativeSelection), groups } }
  }
  const failedRun = (over: Partial<LocalRunOutcome>): LocalRunOutcome => ({
    passed: false,
    failed: ['a.test.ts'],
    drift: null,
    completion: {
      version: 1,
      completed: true,
      executed: ['a.test.ts@default', 'b.test.ts@default'],
      failedRunners: ['cli@default'],
      problems: []
    },
    ...over
  })
  const record = (dir: string) => JSON.parse(readJsonUnderGit(dir, FAILED_TESTS_RECORD) as string)

  it('a refused run leaves exactly what it did not confirm, marked so, with its unreported files apart', async () => {
    const { dir, head } = repo()
    const note = twoFiles(dir, head)
    await recordLocalRun({
      repoRoot: dir,
      note,
      outcome: failedRun({ failed: ['b.test.ts'], unreported: ['b.test.ts'], unconfirmed: ['b.test.ts'] }),
      log: '',
      elapsedSeconds: 1,
      mode: 'ready',
      cache: memoryCache(),
      runStartedAt: '2026-11-01T00:00:00.000Z'
    })
    expect(record(dir)).toMatchObject({
      head,
      failed: [join(dir, 'b.test.ts')],
      selectionCompleted: true,
      failedHoldsUnconfirmed: true,
      unreported: [join(dir, 'b.test.ts')],
      runStartedAt: '2026-11-01T00:00:00.000Z',
      context: note.native?.context
    })
    expect(JSON.parse(readJsonUnderGit(dir, LAST_PUSH_RESULT) as string)).toMatchObject({
      outcome: 'failed',
      failed: [join(dir, 'b.test.ts')],
      unreported: [join(dir, 'b.test.ts')]
    })
  })

  it('a run in which nothing was confirmed leaves every test of its plan as an incomplete selection', async () => {
    const { dir, head } = repo()
    await recordLocalRun({
      repoRoot: dir,
      note: twoFiles(dir, head),
      outcome: failedRun({ failed: 'all', unconfirmed: ['a.test.ts', 'b.test.ts'] }),
      log: '',
      elapsedSeconds: 1,
      mode: 'ready',
      cache: memoryCache()
    })
    expect(record(dir)).toMatchObject({
      failed: [join(dir, 'a.test.ts'), join(dir, 'b.test.ts')],
      selectionCompleted: false
    })
    expect(record(dir).failedHoldsUnconfirmed).toBeUndefined()
  })

  it('a drifted run, with or without failures, leaves every test of its plan as an incomplete selection', async () => {
    for (const failed of [['a.test.ts'], []]) {
      const { dir, head } = repo()
      writeJsonUnderGit(dir, FAILED_TESTS_RECORD, {
        version: 1,
        head,
        branch: 'task/x/1',
        failed: ['x'],
        recordedAt: 'now'
      })
      await recordLocalRun({
        repoRoot: dir,
        note: twoFiles(dir, head),
        outcome: failedRun({
          failed,
          unconfirmed: failed,
          drift: 'the head or the tracked tree changed during the run'
        }),
        log: '',
        elapsedSeconds: 1,
        mode: 'ready',
        cache: memoryCache()
      })
      expect(record(dir)).toEqual({
        version: 1,
        head,
        branch: 'task/x/1',
        failed: [join(dir, 'a.test.ts'), join(dir, 'b.test.ts')],
        recordedAt: expect.any(String),
        selectionCompleted: false,
        context: expect.any(String)
      })
    }
  })

  it('a green run that leaves no passing record removes the record this very run wrote after a group', async () => {
    const { dir, head } = repo()
    writeFileSync(join(dir, 'a.test.ts'), 'edited\n')
    const runStartedAt = '2026-11-01T00:00:00.000Z'
    writeJsonUnderGit(dir, FAILED_TESTS_RECORD, {
      version: 1,
      head,
      branch: 'task/x/1',
      failed: [join(dir, 'a.test.ts')],
      recordedAt: runStartedAt,
      selectionCompleted: true,
      failedHoldsUnconfirmed: true,
      runStartedAt
    })
    await recordLocalRun({
      repoRoot: dir,
      note: frozen(dir, head, ['a.test.ts@default']),
      outcome: green(['a.test.ts@default']),
      log: '',
      elapsedSeconds: 1,
      mode: 'ready',
      cache: memoryCache(),
      runStartedAt
    })
    expect(readJsonUnderGit(dir, FAILED_TESTS_RECORD)).toBeNull()
  })

  it('a zero selection clears a stale refusal and records no command', async () => {
    const { dir, head } = repo()
    writeJsonUnderGit(dir, FAILED_TESTS_RECORD, {
      version: 1,
      head,
      branch: 'task/x/1',
      failed: ['x'],
      recordedAt: 'now'
    })
    const { receipt } = await recordLocalRun({
      repoRoot: dir,
      note: frozen(dir, head, []),
      outcome: green([]),
      log: '',
      elapsedSeconds: 0,
      mode: 'default',
      cache: memoryCache()
    })
    expect(receipt).toBe(false)
    expect(readJsonUnderGit(dir, FAILED_TESTS_RECORD)).toBeNull()
  })
})

describe('the generated hook hands every test-running push to the adapter', () => {
  it('after the deferral decision, with the git variables removed first, and its verdict is the run step’s exit', () => {
    const hook = readFileSync(join(REPO_ROOT, '.vinaya', 'hooks', 'pre-push'), 'utf8')
    const deferral = hook.indexOf('if [ "$VINAYA_READY_TESTS" = "deferred" ]')
    const native = hook.indexOf(`if [ -f ${REPOSITORY_LOCAL_RUN} ]`)
    const unset = hook.indexOf('unset', native)
    const select = hook.indexOf(`bun ${REPOSITORY_LOCAL_RUN} select`)
    const run = hook.indexOf(`bun ${REPOSITORY_LOCAL_RUN} run --log`)
    expect(deferral).toBeGreaterThan(0)
    expect(native).toBeGreaterThan(deferral)
    expect(unset).toBeGreaterThan(native)
    expect(select).toBeGreaterThan(unset)
    expect(run).toBeGreaterThan(select)
    expect(hook.slice(run, hook.indexOf('\nfi\n', run))).toContain('exit "$VINAYA_TEST_STATUS"')
  })
})

// ── A review round's plan ────────────────────────────────────────────────────

describe("a review round's plan", () => {
  const APP = 'packages/app'
  const T = {
    changed: `${APP}/tests/changed.test.ts`,
    beside: `${APP}/src/thing.test.ts`,
    always: 'scripts/check.test.ts',
    listed: `${APP}/tests/listed.test.ts`,
    unpicked: `${APP}/tests/unpicked.test.ts`,
    named: `${APP}/tests/named.test.ts`,
    importer: `${APP}/tests/importer.test.ts`
  }
  const KEPT = [T.beside, T.changed, T.listed, T.named, T.always].sort()
  const passing = (imports: string, used = 'true') =>
    `import { test } from 'bun:test'\n${imports}test('passes', () => void ${used})\n`

  /** A small repository whose branch changes three sources and one test. */
  function smallRepository() {
    const base = fixtureDir('local-run-round-')
    const dir = join(realpathSync(base), 'repo')
    mkdirSync(dir, { recursive: true })
    const env = stripVinayaEnv(process.env)
    for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
    for (const key of ['BASE_SHA', 'PR_BODY', 'BRANCH', 'CI']) delete env[key]
    env.VINAYA_RUNTIME_DIR = join(base, 'runtime')
    env.VINAYA_REPO = `round-fixture-${process.pid}/repo`
    env.VINAYA_READ_RECORD = 'off'
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, env, encoding: 'utf8' })
    const put = (files: Record<string, string>) => {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true })
        writeFileSync(join(dir, path), text)
      }
    }
    const inventory = {
      schema: 'vinaya.test-inventory',
      schemaVersion: 1,
      declarationVersion: 1,
      suites: [
        { id: 'app', owner: '@fx/app', kind: 'workspace', dir: APP, runner: 'bun', preload: null },
        {
          id: 'repository',
          owner: 'repository',
          kind: 'repository',
          dir: '.',
          runner: 'bun',
          preload: null,
          tests: [T.always]
        }
      ],
      typeInputs: [{ path: 'packages/core', role: 'the library the app tests import' }],
      exclusions: [],
      inputs: [],
      providers: [],
      policies: [
        {
          id: 'pre-push-always-run',
          kind: 'always-run',
          inputs: ['vinaya.config.json#prePush.alwaysRun'],
          duty: 'the listed test runs on every change',
          source: 'vinaya.config.json'
        }
      ],
      unknowns: []
    }
    const add = "import { add } from '../../core/src/add.ts'\n"
    put({
      'package.json': '{ "name": "round", "private": true, "workspaces": ["packages/*"] }\n',
      'packages/core/package.json': '{ "name": "@fx/core" }\n',
      'packages/core/src/add.ts': 'export const add = (a: number, b: number) => a + b\n',
      [`${APP}/package.json`]: '{ "name": "@fx/app", "scripts": { "test": "bun test" } }\n',
      [`${APP}/src/thing.ts`]: 'export const thing = 1\n',
      [T.beside]: passing("import { thing } from './thing.ts'\n", 'thing'),
      [T.changed]: passing(''),
      [T.always]: passing(''),
      [T.listed]: passing(add, 'add'),
      [T.unpicked]: passing(''),
      [T.named]: passing(''),
      [T.importer]: passing(add, 'add'),
      'scripts/test-suites/inventory.json': `${JSON.stringify(inventory, null, 2)}\n`,
      'scripts/test-suites/file-level-tests.json': `${JSON.stringify({
        'review-round': { [T.listed]: 'a rule', [T.unpicked]: 'a rule' }
      })}\n`,
      'vinaya.config.json': `{ "prePush": { "alwaysRun": ["${T.always}"] } }\n`
    })
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    git('commit', '-q', '-m', 'base')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    git('checkout', '-q', '-b', 'task/x/1')
    put({
      'packages/core/src/add.ts': 'export const add = (a: number, b: number) => b + a\n',
      [`${APP}/src/thing.ts`]: 'export const thing = 2\n',
      [T.changed]: `${passing('')}// changed\n`
    })
    git('commit', '-q', '-am', 'head')
    const script = join(REPO_ROOT, REPOSITORY_LOCAL_RUN)
    const cli = (...args: string[]) => {
      const run = spawnSync('bun', [script, ...args], {
        cwd: dir,
        env,
        encoding: 'utf8',
        timeout: 120_000,
        killSignal: 'SIGKILL'
      })
      return { status: run.status, out: `${run.stdout}${run.stderr}` }
    }
    const note = () => JSON.parse(readJsonUnderGit(dir, SELECTION_NOTE) as string) as SelectionNote
    /** Freezes a plan and returns its note and its repository-relative tests. */
    const select = (...args: string[]) => {
      const run = cli('select', ...args)
      expect(run.out).not.toContain('refused')
      expect(run.status).toBe(0)
      const frozen = note()
      return { note: frozen, tests: frozen.selected.map((file) => file.slice(dir.length + 1)).sort(), out: run.out }
    }
    return { dir, cli, select, git, put }
  }

  it('keeps the changed test, the test beside a changed file, the every-push test, the picked rule test and a named file', () => {
    const { select } = smallRepository()
    const round = select('--review-round', '--named', T.named)
    expect(round.tests).toEqual(KEPT)
    expect(round.note.native?.command).toBeNull()
    expect(round.out).toContain("a review round's plan")
  }, 120_000)

  it('leaves out and counts a test that only imports the changed file, and adds no listed test the selection did not pick', () => {
    const { select } = smallRepository()
    const round = select('--review-round', '--named', T.named)
    expect(round.tests).not.toContain(T.importer)
    expect(round.tests).not.toContain(T.unpicked)
    expect(round.note.reviewRound).toEqual({ leftOut: 1 })
  }, 120_000)

  it('without the option the plan is today’s, with no round mark', () => {
    const { select } = smallRepository()
    const whole = select()
    expect(whole.tests).toEqual([T.beside, T.changed, T.importer, T.listed, T.always].sort())
    expect(whole.note).not.toHaveProperty('reviewRound')
    expect(whole.note.native?.command).not.toBeNull()
  }, 120_000)

  it('after a green round a whole selection still picks the test left out; the files that passed are reused', () => {
    const { dir, cli, select } = smallRepository()
    select('--review-round', '--named', T.named)
    const run = cli('run', '--all-groups', '--log', '/dev/null')
    expect(run.out).toContain('all green')
    expect(run.status).toBe(0)
    expect(readLastPushResult(dir)).toMatchObject({ outcome: 'passed', selection: { reviewRound: { leftOut: 1 } } })
    // No record a later selection starts from, and no command a receipt could be filed under.
    expect(readJsonUnderGit(dir, FAILED_TESTS_RECORD)).toBeNull()
    expect(readLastPushResult(dir)?.selection?.native?.command).toBeNull()
    const whole = select()
    expect(whole.tests).toEqual([T.importer])
    expect(whole.out).toContain('compared with merge-base')
    expect(whole.out).toContain(`reusing ${T.changed}`)
  }, 240_000)

  it('compares with the merge base whatever an earlier run left, and a failed round leaves that record as it was', () => {
    const { dir, cli, select, git, put } = smallRepository()
    select()
    expect(cli('run', '--log', '/dev/null').status).toBe(0)
    const record = readJsonUnderGit(dir, FAILED_TESTS_RECORD)
    expect(record).toContain('"passed"')
    put({ [T.changed]: `import { test } from 'bun:test'\ntest('fails', () => { throw new Error('no') })\n` })
    git('commit', '-q', '-am', 'break')
    const round = select('--review-round')
    expect(round.out).toContain('compared with merge-base')
    expect(round.tests).toContain(T.beside)
    expect(cli('run', '--all-groups', '--log', '/dev/null').status).toBe(1)
    expect(readJsonUnderGit(dir, FAILED_TESTS_RECORD)).toBe(record)
    expect(readLastPushResult(dir)?.outcome).toBe('failed')
  }, 240_000)

  it('refuses a named path that is no test of the inventory, and a name without the round', () => {
    const { cli } = smallRepository()
    const run = cli('select', '--review-round', '--named', `${APP}/src/thing.ts`)
    expect(run.status).toBe(1)
    expect(run.out).toContain(`${APP}/src/thing.ts: not a test file`)
    expect(parseSelectArgs(['--named', T.named])).toBeNull()
    expect(parseSelectArgs(['--review-round', '--named'])).toBeNull()
    expect(parseSelectArgs(['--review-round', '--named', 'a', '--named', 'b'])).toEqual({
      reviewRound: { named: ['a', 'b'] }
    })
  }, 120_000)
})

// ── The real adapter on a fixture clone ──────────────────────────────────────

describe('the real adapter, select then run, on a fixture clone of this head', () => {
  // Hermetic: a caller's git, Vinaya, push-mode or pull-request variables (a driver runs this file with its own)
  // never reach the fixture's pushes or the tests they run, and the pushes keep their logs, receipts and records in
  // the fixture's own runtime directory, never the machine's real one.
  let runtimeDir = ''
  const env = (): NodeJS.ProcessEnv => {
    const out = stripVinayaEnv(process.env)
    for (const key of Object.keys(out)) if (key.startsWith('GIT_')) delete out[key]
    for (const key of ['BASE_SHA', 'PR_BODY', 'BRANCH', 'CI']) delete out[key]
    if (runtimeDir) out.VINAYA_RUNTIME_DIR = runtimeDir
    // The clone has no forge remote, so without a name of its own its tests would watch the machine-wide
    // "unresolved" runtime directory, which any other process may write to; this name is the fixture's alone.
    out.VINAYA_REPO = `native-fixture-${process.pid}/repo`
    // One file after another: the refused push below stops at its failing file before the next one starts, which only
    // a run of one runner at a time guarantees (at the default of four both files start together).
    out.VINAYA_TEST_CONCURRENCY = '1'
    return out
  }
  // A test the shared selector always plans, so every push here runs the same small native group.
  const BOUNDARY = 'apps/cli/tests/import-boundary.test.ts'
  // The other file a failing push here plans: the push stops at the failing file before this one starts.
  const PACKAGE_COMPAT = 'scripts/package-compat/package-compat.test.ts'
  const FAILURE =
    "import { test as injectedTest } from 'bun:test'\ninjectedTest('injected failure', () => { throw new Error('injected') })\n"
  /** The size of a file in the clone, in bytes. */
  const sizeIn = (dir: string, file: string) => statSync(join(dir, file)).size
  /**
   * The injected failure, with a filler comment long enough that the failing file is the larger one of the push: its
   * runner then starts first, and the push stops before the other file starts. The length comes from the files in the
   * clone, so an edit to either file keeps the order.
   */
  const injectedFor = (dir: string) => {
    const filler = Math.max(0, sizeIn(dir, PACKAGE_COMPAT) - sizeIn(dir, BOUNDARY) - FAILURE.length + 1)
    return `${FAILURE}// ${'x'.repeat(filler)}\n`
  }
  /** The frozen plan's groups are in order of the summed size of their files in the clone, largest first, ties by path. */
  const expectLargestFirst = (dir: string, groups: readonly NativeGroup[]) => {
    const sized = groups.map((group) => ({
      path: group.tests[0] ?? '',
      bytes: group.tests.reduce((sum, test) => sum + sizeIn(dir, test), 0)
    }))
    for (let i = 1; i < sized.length; i++) {
      const [before, after] = [sized[i - 1], sized[i]] as [(typeof sized)[number], (typeof sized)[number]]
      expect(before.bytes > after.bytes || (before.bytes === after.bytes && before.path <= after.path)).toBe(true)
    }
  }

  const transcript: string[] = []
  function clone() {
    const base = fixtureDir('native-adapter-')
    const dir = join(base, 'repo')
    runtimeDir = join(base, 'runtime')
    mkdirSync(runtimeDir, { recursive: true })
    execFileSync('git', ['clone', '-q', '--no-hardlinks', REPO_ROOT, dir], { env: env(), stdio: 'ignore' })
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        cwd: dir,
        env: env(),
        encoding: 'utf8'
      }).trim()
    // The clone's pushes need no always-run list: it would run in every one of them and leave the scenario's own test
    // a small part of each run. Emptied in the base commit, so the comparison never sees the configuration change.
    const configPath = join(dir, 'vinaya.config.json')
    const config = JSON.parse(readFileSync(configPath, 'utf8')) as { prePush?: { alwaysRun?: string[] } }
    if (config.prePush?.alwaysRun?.length) {
      config.prePush.alwaysRun = []
      writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`)
    }
    // For the same reason, no push here owes the build job's repository suite: that suite holds this scenario's own
    // file, so each push in the clone would start the scenario again. The package-compatibility suite stays an
    // obligation, the second runner group a failing push stops before.
    const inventoryPath = join(dir, 'scripts/test-suites/inventory.json')
    const inventory = JSON.parse(readFileSync(inventoryPath, 'utf8')) as { policies: { id: string }[] }
    inventory.policies = inventory.policies.filter((policy) => policy.id !== 'inventory-gate')
    writeFileSync(inventoryPath, `${JSON.stringify(inventory, null, 2)}\n`)
    git('commit', '-qam', 'fixture: no always-run tests, no repository-suite obligation')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    git('checkout', '-q', '-b', 'task/x/1')
    // The clone shares this checkout's installed dependencies.
    for (const pkg of ['.', 'apps/cli', 'packages/sources', 'harness/processes/vinaya-strict']) {
      const from = join(REPO_ROOT, pkg, 'node_modules')
      if (existsSync(from) && !existsSync(join(dir, pkg, 'node_modules')))
        symlinkSync(from, join(dir, pkg, 'node_modules'))
    }
    const step = (sub: 'select' | 'run') => {
      const args =
        sub === 'select' ? [REPOSITORY_LOCAL_RUN, 'select'] : [REPOSITORY_LOCAL_RUN, 'run', '--log', '/dev/null']
      const run = spawnSync('bun', args, {
        cwd: dir,
        env: env(),
        encoding: 'utf8',
        timeout: 240_000,
        killSignal: 'SIGKILL'
      })
      const out = `${run.stdout}${run.stderr}`
      // Every step's output is kept, so a failing assertion names what the adapter printed.
      transcript.push(`$ local-run ${sub} → ${run.status ?? run.signal}\n${out.slice(-4000)}`)
      return { status: run.status ?? -1, out }
    }
    return { dir, git, step }
  }
  const json = (dir: string, file: string) =>
    JSON.parse(readJsonUnderGit(dir, file) as string) as Record<string, unknown> & {
      native?: { executed: string[] }
      selection?: { native?: NativeSelection }
    }

  it('initial green, unchanged head, refused failure and its repair: each push runs exactly its frozen native plan and records it', () => {
    try {
      publications()
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}\n\n${transcript.join('\n\n')}`)
    }
  }, 600_000)

  function publications() {
    const { dir, git, step } = clone()
    // Initial: compared with the merge base; every planned identity executed once; a passing record.
    appendFileSync(join(dir, BOUNDARY), '// initial\n')
    git('commit', '-qam', 'initial')
    const select = step('select')
    expect(select.status).toBe(0)
    expect(select.out).toContain('compared with merge-base')
    expect(select.out.split('\n').some((line) => line.endsWith(`/${BOUNDARY}`))).toBe(true)
    expect(step('run').status).toBe(0)
    const green = json(dir, LAST_PUSH_RESULT)
    expect(green).toMatchObject({ outcome: 'passed', selectionCompleted: true, native: { completed: true } })
    const plan = green.selection?.native as NativeSelection
    expect([...(green.native?.executed ?? [])].sort()).toEqual([...plan.identities].sort())
    expectLargestFirst(dir, plan.groups)
    expect(parseNativeRunCommand(plan.command as string)?.identities).toEqual(plan.identities)
    expect(json(dir, FAILED_TESTS_RECORD)).toMatchObject({ kind: 'passed', head: git('rev-parse', 'HEAD') })

    // Unchanged head: builds on the pass; only the mandatory tests remain, each run once.
    expect(step('select').out).toContain('compared with since-green')
    expect(step('run').status).toBe(0)
    const again = json(dir, LAST_PUSH_RESULT)
    const mandatory = again.selection?.native as NativeSelection
    expect(mandatory.baseKind).toBe('since-green')
    expect([...(again.native?.executed ?? [])].sort()).toEqual([...mandatory.identities].sort())
    expectLargestFirst(dir, mandatory.groups)

    // A failure: refused, the failing file named and kept as the next push's obligation.
    const injected = injectedFor(dir)
    appendFileSync(join(dir, BOUNDARY), injected)
    expect(sizeIn(dir, BOUNDARY)).toBeGreaterThan(sizeIn(dir, PACKAGE_COMPAT))
    git('commit', '-qam', 'break')
    expect(step('select').status).toBe(0)
    const refused = step('run')
    expect(refused.status).toBe(1)
    expect(refused.out).toContain(`failing: ${BOUNDARY}`)
    // The push stopped at the failing group: the unrun test stays an obligation but is never named as failing.
    expect(refused.out).toContain('not run; the next push runs them')
    expect(json(dir, FAILED_TESTS_RECORD)).toMatchObject({
      failed: [
        expect.stringMatching(/\/apps\/cli\/tests\/import-boundary\.test\.ts$/),
        expect.stringMatching(/\/scripts\/package-compat\/package-compat\.test\.ts$/)
      ],
      failedHoldsUnconfirmed: true,
      confirmed: [],
      selectionCompleted: true
    })
    const stopped = json(dir, LAST_PUSH_RESULT)
    expect(stopped).toMatchObject({
      failed: [expect.stringMatching(/\/apps\/cli\/tests\/import-boundary\.test\.ts$/)]
    })
    // The frozen plan starts with the largest file, the failing one; the smaller file comes after it, never started.
    const stoppedPlan = stopped.selection?.native as NativeSelection
    expectLargestFirst(dir, stoppedPlan.groups)
    const order = stoppedPlan.groups.flatMap((g) => g.tests)
    expect(order[0]).toBe(BOUNDARY)
    expect(order.indexOf(PACKAGE_COMPAT)).toBeGreaterThan(0)

    // The repair: compared with the refused head, the failed test re-run as an obligation, green again.
    writeFileSync(join(dir, BOUNDARY), readFileSync(join(dir, BOUNDARY), 'utf8').replace(injected, ''))
    git('commit', '-qam', 'repair')
    const repair = step('select')
    expect(repair.out).toContain('compared with rerun')
    expect(repair.out).toContain(`re-running unresolved failed test ${BOUNDARY}`)
    expect(step('run').status).toBe(0)
    expect(json(dir, LAST_PUSH_RESULT)).toMatchObject({ outcome: 'passed', native: { completed: true } })
  }
})

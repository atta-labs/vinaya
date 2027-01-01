import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { publicationReadyPolicies } from '@harness/workflow/bin/run-engine'
import { recordedRoundTests, type TaskInput } from '@harness/workflow/executing/actions'
import { readPreReviewTests } from '../driver/reviewer-dispatch'
import { liveV2Functions, stagedPullRequestStore } from './flow-v2-live'
import { isRoundTestsTrial, reviewOrderOf, ROUND_TESTS_TRIAL_ENV } from './review-order'
import { type RoundTestsResult, runLocalChecks, runRoundTestsStep, type V2Functions } from './v2-actions'
import { runV2, type Scenario, setUpWorld, tearDownWorld } from './v2-world'

// Which order a round takes: its small selection of tests before the reviewers, or beside them. The steps run over a
// small repository with stand-ins for the checks and the test run; the end-to-end cases run the real Flow.

beforeAll(setUpWorld)
afterAll(tearDownWorld)

const git = (cwd: string, ...args: string[]) => {
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd,
    env,
    encoding: 'utf8'
  }).trim()
}

const commit = (dir: string, files: Record<string, string>) => {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(file)), { recursive: true })
    writeFileSync(join(dir, file), content)
  }
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'files')
  return git(dir, 'rev-parse', 'HEAD')
}

const failed = (head: string, extra: Record<string, unknown> = {}): RoundTestsResult => ({
  head,
  outcome: 'failed',
  firstFailure: { test: 'a.test.ts', location: 'a.test.ts:12', excerpt: 'error: expected 1 to be 2', ...extra },
  wallMs: 5
})
const passed = (head: string): RoundTestsResult => ({ head, outcome: 'passed', wallMs: 1 })

/** A task over a fresh repository whose `origin/main` is its first commit, with stand-ins for the run. */
function world(
  options: {
    surface?: string
    branchFiles?: Record<string, string>
    mainFiles?: Record<string, string>
    ran?: (head: string) => RoundTestsResult
    functions?: Partial<V2Functions>
  } = {}
) {
  const dir = fixtureDir('review-order-')
  git(dir, 'init', '-q')
  commit(dir, { 'a.ts': 'export const a = 1\n', ...options.mainFiles })
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  const head = commit(dir, options.branchFiles ?? { 'b.ts': 'export const b = 1\n' })
  const runs: string[] = []
  const logs: string[] = []
  let rulingResumed = false
  const task = {
    worktreePath: dir,
    runtimeDir: fixtureDir('review-order-runtime-'),
    issueNumber: 3,
    branch: 'task/x/3',
    reviewRound: () => 1,
    bound: { protectedChangeRefusal: async () => null },
    frozenBrief: () => `**Surface in:** \`${options.surface ?? 'src'}\`\n`,
    v2: {
      roundTestsSetting: () => 'change' as const,
      ...options.functions,
      stagedPullRequest: () => null,
      runLocalChecks: () => ({ passed: true, output: 'checks green' }),
      takeRulingResume: () => {
        const owed = rulingResumed
        rulingResumed = false
        return owed
      },
      log: (line: string) => logs.push(line),
      runRoundTests: ({ head: asked }: { head: string }) => {
        runs.push(asked)
        return options.ran?.(asked) ?? passed(asked)
      }
    } satisfies Partial<V2Functions>
  } as unknown as TaskInput
  const dispatched = (at: string) => ({
    'dispatch-reviewers': {
      stdout: JSON.stringify({ round: 1, attempt: 1, inputs: { manifest: { headSha: at } } })
    }
  })
  return {
    dir,
    head,
    task,
    runs,
    logs,
    checks: () => runLocalChecks(task, { results: {} } as never),
    beside: async (at: string = head) => {
      const out = await runRoundTestsStep(task, { results: dispatched(at) } as never)
      return recordedRoundTests({ 'run-round-tests': { stdout: out.stdout } } as never)
    },
    resume: () => {
      rulingResumed = true
    }
  }
}

/** The end-to-end world's brief names no Surface; a task that may take the new order names one. */
const inSurface: Scenario['setUp'] = (world) => {
  world.briefNote = '\n**Surface in:** `sample.ts`\n'
}

describe('small tests before the reviewers', () => {
  test('a blocking red test makes the local checks red, with the test’s name and output', async () => {
    const w = world({ ran: (head) => failed(head) })
    const out = await w.checks()
    expect(out.exitCode).toBe(1)
    expect(out.stdout).toContain('a.test.ts:12')
    expect(out.stdout).toContain('expected 1 to be 2')
    expect(out.stdout).toContain('before any reviewer started')
    expect(out.stdout).not.toContain('both reviewers judged')
    expect(out.stdout).not.toContain('T1')
    expect(readPreReviewTests(w.task.runtimeDir, 3)).toBeNull()
  })

  test('a long red result is shortened so the whole of it reaches the Developer', async () => {
    const long = 'error: a long line of output\n'.repeat(200)
    const other = (n: number) => ({ test: `t${n}.test.ts`, location: `t${n}.test.ts:1`, excerpt: long })
    const w = world({
      ran: (head) => ({
        ...failed(head, { excerpt: long }),
        otherFailures: Array.from({ length: 30 }, (_, n) => other(n))
      })
    })
    const out = await w.checks()
    expect(out.stdout.length).toBeLessThanOrEqual(4000)
    expect(out.stdout).toContain('a.test.ts:12')
  })

  test('a red head goes back to the Developer and no reviewer is started for it', async () => {
    const red: string[] = []
    const observed = await runV2('claude', {
      roundTestsSetting: () => 'change',
      setUp: inSurface,
      roundTests: (call, head) => {
        if (call > 1) return passed(head)
        red.push(head)
        return failed(head)
      }
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(2)
    expect(observed.spawns['code-reviewer']).toBe(1)
    const dispatched = observed.steps
      .filter((step) => step.node === 'dispatch-reviewers')
      .map((step) => JSON.parse(step.stdout).inputs.manifest.headSha)
    expect(dispatched).toHaveLength(1)
    expect(dispatched).not.toContain(red[0])
    expect(observed.prompts.developer[1]).toContain('a.test.ts:12')
    expect(observed.prompts.developer[1]).toContain('expected 1 to be 2')
  })

  test('a passing run lets the reviewers start, and the head is run once', async () => {
    const observed = await runV2('claude', {
      roundTestsSetting: () => 'change',
      setUp: inSurface,
      roundTests: (_call, head) => passed(head)
    })
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns['code-reviewer']).toBe(1)
    expect(observed.world.roundTestRuns).toHaveLength(1)
    for (const role of ['code-reviewer', 'security-reviewer'] as const)
      expect(observed.prompts[role][0]).toContain('## Round tests')
  })

  test('long failing case names leave the opening and the first failure in the text', async () => {
    const names = Array.from({ length: 20 }, (_, n) => `case ${n} ${'x'.repeat(190)}`)
    const file = (test: string) => ({
      test,
      location: `${test}:1`,
      excerpt: 'error: it broke',
      names,
      atHead: { attempts: [{ outcome: 'failed' as const, failedNames: names }] },
      atBase: { outcome: 'passed' as const }
    })
    const w = world({
      ran: (head) => ({
        head,
        outcome: 'failed',
        firstFailure: file('first.test.ts'),
        otherFailures: [file('second.test.ts')],
        wallMs: 1
      })
    })
    const out = await w.checks()
    expect(out.stdout.length).toBeLessThanOrEqual(4000)
    expect(out.stdout.startsWith("The round's small selection")).toBe(true)
    expect(out.stdout).toContain('first.test.ts:1')
    expect(out.stdout).toContain('error: it broke')
  })
})

describe('a small test that does not block', () => {
  const base = 'b'.repeat(40)
  const passedAttempts = Array.from({ length: 5 }, () => ({ outcome: 'passed' as const }))
  const cases: Array<[string, (head: string) => RoundTestsResult, string]> = [
    [
      'could not run',
      (head) => ({ head, outcome: 'unavailable', detail: 'no runner here', wallMs: 1 }),
      'no runner here'
    ],
    [
      'fails on the base commit too',
      (head) => ({
        ...failed(head, { names: ['x'], atBase: { outcome: 'failed', failedNames: ['x'] } }),
        baseCommit: base
      }),
      'pre-existing'
    ],
    [
      'is flaky',
      (head) => ({
        ...failed(head, {
          names: ['x'],
          changed: false,
          atHead: { attempts: passedAttempts },
          atBase: { outcome: 'passed' }
        }),
        baseCommit: base
      }),
      'flaky'
    ],
    [
      'is slow on this computer',
      (head) => ({
        ...failed(head, { names: ['x'], budgetKilled: ['x'], changed: false }),
        baseCommit: base
      }),
      'environment'
    ]
  ]

  for (const [what, ran, named] of cases)
    test(`a selection that ${what} lets the round go on and the reviewers are told`, async () => {
      const w = world({ ran })
      expect((await w.checks()).exitCode).toBe(0)
      const kept = readPreReviewTests(w.task.runtimeDir, 3)
      expect(kept?.head).toBe(w.head)
      const told = kept?.section
      expect(told).toContain('## Round tests')
      expect(told).toContain(named)
    })
})

describe('one small run for a head', () => {
  test('the step beside the reviewers uses the recorded result and starts no test', async () => {
    const w = world()
    await w.checks()
    expect((await w.beside())?.result.outcome).toBe('passed')
    expect(w.runs).toEqual([w.head])
  })

  test('for another head the recorded result is not used', async () => {
    const w = world()
    await w.checks()
    const other = commit(w.dir, { 'c.ts': 'export const c = 1\n' })
    await w.beside(other)
    expect(w.runs).toEqual([w.head, other])
  })

  test('after a new ruling the tests run again', async () => {
    const w = world()
    await w.checks()
    w.resume()
    await w.beside()
    expect(w.runs).toEqual([w.head, w.head])
  })

  test('local checks run again on the same head keep a passed result, and run a red one again', async () => {
    const green = world()
    await green.checks()
    await green.checks()
    expect(green.runs).toHaveLength(1)
    const red = world({ ran: (head) => failed(head) })
    await red.checks()
    await red.checks()
    expect(red.runs).toHaveLength(2)
  })
})

describe('tasks that keep the old order', () => {
  const kept = async (options: Parameters<typeof world>[0], reason: string) => {
    const w = world(options)
    expect((await w.checks()).exitCode).toBe(0)
    expect(w.runs).toEqual([])
    expect(w.logs.join('\n')).toContain('beside the reviewers')
    expect(w.logs.join('\n')).toContain(reason)
  }

  test('a Surface that covers a path in .github', async () => {
    for (const surface of ['.github', '.github/**', './.github/workflows/new.yml', '**', '.'])
      await kept({ surface }, 'Surface covers a path in .github')
  })

  test('a brief with no Surface line', async () => {
    const w = world()
    w.task.frozenBrief = async () => '## Objectives'
    expect(await reviewOrderOf(w.task, w.head)).toMatchObject({ order: 'beside' })
    expect((await reviewOrderOf(w.task, w.head)).reason).toContain('Surface could not be read')
  })

  test('a branch that changes a path in .github', async () => {
    await kept({ branchFiles: { '.github/workflows/ci.yml': 'on: push\n' } }, 'the branch changes .github/workflows')
  })

  test('no setting', async () => {
    await kept({ functions: { roundTestsSetting: () => 'selection' } }, 'does not set prePush.roundTests')
  })

  test('a setting that cannot be read', async () => {
    const roundTestsSetting = () => {
      throw new Error('the default branch is gone')
    }
    await kept({ functions: { roundTestsSetting } }, 'could not be read: the default branch is gone')
  })

  test('changed files that cannot be read', async () => {
    const w = world()
    git(w.dir, 'update-ref', '-d', 'refs/remotes/origin/main')
    expect((await reviewOrderOf(w.task, w.head)).order).toBe('beside')
  })

  test('a plain task with the setting gets the new order', async () => {
    const w = world({ surface: 'src/**', mainFiles: { '.github/workflows/ci.yml': 'on: push\n' } })
    expect((await reviewOrderOf(w.task, w.head)).order).toBe('tests-first')
  })
})

describe('trial of one task', () => {
  const unset = () => Buffer.from(JSON.stringify({})).toString('base64')

  /** The task's order under the functions a real run is built from, with no setting on the default branch. */
  function trialRun(value: string) {
    const policies = publicationReadyPolicies('o/r', unset, { task: 3, env: { [ROUND_TESTS_TRIAL_ENV]: value } })
    const functions = liveV2Functions({
      worktreePath: fixtureDir('review-order-live-'),
      branch: 'task/x/3',
      store: stagedPullRequestStore(fixtureDir('review-order-store-')),
      findOpenPullRequest: () => null,
      remoteHead: () => null,
      openWithDeveloperTool: async () => ({ ok: false, error: {} }) as never,
      roundTestsSetting: policies.roundTestsSetting,
      roundTestsTrial: policies.roundTestsTrial,
      progress: null
    })
    return world({
      functions: { roundTestsSetting: functions.roundTestsSetting, roundTestsTrial: functions.roundTestsTrial }
    })
  }

  test('the variable holding this task’s number gives the new order, and the log says trial', async () => {
    const w = trialRun('3')
    await w.checks()
    expect(w.runs).toEqual([w.head])
    expect(w.logs.join('\n')).toContain('before the reviewers: trial of this task')
  })

  test('another task’s number changes nothing', async () => {
    const w = trialRun('4')
    await w.checks()
    expect(w.runs).toEqual([])
    expect(w.logs.join('\n')).not.toContain('trial')
  })

  test('a value that is no number changes nothing', async () => {
    for (const value of ['yes', '3x', '', '3.0'])
      expect(isRoundTestsTrial(3, { [ROUND_TESTS_TRIAL_ENV]: value })).toBe(false)
    const w = trialRun('yes')
    await w.checks()
    expect(w.runs).toEqual([])
  })

  test('the environment prepared for an agent does not hold the variable', async () => {
    const environments: Array<Record<string, string | undefined>> = []
    const before = process.env[ROUND_TESTS_TRIAL_ENV]
    process.env[ROUND_TESTS_TRIAL_ENV] = '7'
    try {
      const scenario: Scenario = { onLaunchEnv: (env) => environments.push(env) }
      await runV2('claude', scenario)
    } finally {
      if (before === undefined) delete process.env[ROUND_TESTS_TRIAL_ENV]
      else process.env[ROUND_TESTS_TRIAL_ENV] = before
    }
    expect(environments.length).toBeGreaterThanOrEqual(3)
    for (const env of environments) expect(Object.keys(env)).not.toContain(ROUND_TESTS_TRIAL_ENV)
  })
})

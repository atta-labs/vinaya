import { describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { publicationReadyPolicies } from '@harness/workflow/bin/run-engine'
import { renderRoundTestsSection, type RecordedRoundTests, type TaskInput } from '@harness/workflow/executing/actions'
import { extractFailureExcerpt, renderFailureExcerpt } from '../run-control/pr-facts'
import { liveV2Functions, smallRoundWords, stagedPullRequestStore } from './flow-v2-live'
import { type RoundTestsResult, runRoundTestsStep, type V2Functions } from './v2-actions'

// Which test files a review round names to its smaller plan, and what its result says. The step runs over a small
// repository with stand-ins for the run itself, so no test run starts.

const SUBFOLDER_TEST = 'harness/processes/vinaya-strict/integration/test-selector-oracle.test.ts'
const TRACKED = [
  SUBFOLDER_TEST,
  'packages/a/unit/same.test.ts',
  'packages/b/unit/same.test.ts',
  'packages/a/xunit/same.test.ts',
  'packages/a/src/plan.test.ts',
  'packages/a/src/plan-component.test.tsx',
  'packages/a/src/second.test.ts',
  'packages/a/src/notes.ts'
]

const git = (cwd: string, ...args: string[]) => {
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, env, encoding: 'utf8' })
}

const repository = () => {
  const dir = fixtureDir('round-choice-')
  git(dir, 'init', '-q')
  for (const file of TRACKED) {
    mkdirSync(join(dir, dirname(file)), { recursive: true })
    writeFileSync(join(dir, file), '// test\n')
  }
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'files')
  return dir
}

const brief = (...lines: string[]) => ['## 9. Test Plan', '', '```', ...lines, '```', ''].join('\n')

/** The results a red required check leaves: its send-back, quoting the job log as the driver reads it. */
const redCheck = (...logLines: string[]) => {
  const raw = logLines.map((line) => `2026-01-01T00:00:00.0000000Z ${line}`).join('\n')
  const detail = `The required check is red.\n\n${renderFailureExcerpt('test', 1, extractFailureExcerpt(raw))}`
  return {
    'read-ci-once': {
      kind: 'mechanical',
      exitCode: 1,
      stdout: JSON.stringify({ seq: 3, sendBack: { kind: 'ci-red', headBefore: 'h', detail } })
    }
  }
}

const failing = (file: string) => [`##[group]${file}:`, '(fail) it breaks [1.00ms]', 'error: no']

type Call = { named: readonly string[] } | undefined

/** Runs the step with stand-ins and returns what each run was asked for, the log and the recorded result. */
async function step(input: {
  brief?: string
  results?: object
  setting?: V2Functions['roundTestsSetting']
  functions?: Partial<V2Functions>
  ran?: (call: Call) => Omit<RoundTestsResult, 'head' | 'wallMs'>
}) {
  const dir = repository()
  const calls: Call[] = []
  const logs: string[] = []
  const task = {
    worktreePath: dir,
    runtimeDir: fixtureDir('round-choice-runtime-'),
    issueNumber: 1,
    reviewRound: () => 2,
    ...(input.brief !== undefined ? { frozenBrief: () => input.brief as string } : {}),
    v2: {
      ...(input.functions ?? { roundTestsSetting: input.setting ?? (() => 'change' as const) }),
      log: (line: string) => logs.push(line),
      runRoundTests: ({ head, reviewRound }) => {
        calls.push(reviewRound)
        return { head, wallMs: 1, ...(input.ran?.(reviewRound) ?? { outcome: 'passed' }) }
      }
    } satisfies Partial<V2Functions>
  } as unknown as TaskInput
  const out = await runRoundTestsStep(task, { results: input.results ?? {} } as never)
  return { calls, logs, recorded: JSON.parse(out.stdout) as RecordedRoundTests }
}

const namedBy = async (input: Parameters<typeof step>[0]) => [...((await step(input)).calls[0]?.named ?? [])].sort()

describe('the files a round is told to run', () => {
  test('the brief’s Test Plan files that exist are passed on and a missing one is not', async () => {
    const plan = brief(
      'bun test -t "a name of x.test.ts" ./packages/a/src/plan.test.ts → 1 pass',
      'cd packages/a && bun test src/plan-component.test.tsx src/missing.test.ts → 0 fail'
    )
    expect(await namedBy({ brief: plan })).toEqual([
      'packages/a/src/plan-component.test.tsx',
      'packages/a/src/plan.test.ts'
    ])
  })

  test('a group header relative to a package folder gives the repository path', async () => {
    const results = redCheck(...failing('integration/test-selector-oracle.test.ts'))
    expect(await namedBy({ results })).toEqual([SUBFOLDER_TEST])
  })

  test('two failed files are both passed on', async () => {
    const results = redCheck(...failing('src/plan.test.ts'), '', '', '', '', '', ...failing('src/second.test.ts'))
    expect(await namedBy({ results })).toEqual(['packages/a/src/plan.test.ts', 'packages/a/src/second.test.ts'])
  })

  test('a header that fits two tracked files passes both, and never a name that only ends the same', async () => {
    const results = redCheck(...failing('unit/same.test.ts'))
    expect(await namedBy({ results })).toEqual(['packages/a/unit/same.test.ts', 'packages/b/unit/same.test.ts'])
  })

  test('the scheduler’s real GitHub CLI line gives its file, and the line naming runner groups gives none', async () => {
    const results = redCheck(
      'vinaya schedule: packages/a/src/second.test.ts reached the real GitHub CLI 1 time(s) and is not on the outside-call list: gh api',
      'vinaya schedule: the runner failed for packages/a/src/plan.test.ts'
    )
    expect(await namedBy({ results })).toEqual(['packages/a/src/second.test.ts'])
  })

  test('a path outside the worktree and a path that is no test file are dropped', async () => {
    const results = redCheck(
      ...failing('/packages/a/src/plan.test.ts'),
      ...failing('../a/src/plan.test.ts'),
      ...failing('src/notes.ts')
    )
    const plan = brief('bun test ../outside/plan.test.ts /packages/a/src/plan.test.ts packages/a/src/notes.ts')
    expect(await namedBy({ brief: plan, results })).toEqual([])
  })

  test('a refused named file is asked once more without names, and logged', async () => {
    const { calls, logs, recorded } = await step({
      results: redCheck(...failing('src/plan.test.ts')),
      ran: (call) =>
        call && call.named.length > 0
          ? { outcome: 'unavailable', detail: 'not in the inventory', namedRefused: true }
          : { outcome: 'passed' }
    })
    expect(calls).toEqual([{ named: ['packages/a/src/plan.test.ts'] }, { named: [] }])
    expect(logs.filter((line) => line.includes('asking once more without them'))).toHaveLength(1)
    expect(recorded.result.outcome).toBe('passed')
  })

  test('with neither source nothing is passed, and without the setting nothing is asked', async () => {
    expect((await step({})).calls).toEqual([{ named: [] }])
    expect(
      (await step({ brief: brief('bun test packages/a/src/plan.test.ts'), setting: () => 'selection' })).calls
    ).toEqual([undefined])
  })
})

describe('the small round named to the next reviewers', () => {
  const words = smallRoundWords(1234, 5678, true)
  const long = 'and much more about what failed '.repeat(40)

  for (const outcome of ['passed', 'failed'] as const)
    test(`a ${outcome} small round prints its counts and the required check`, async () => {
      expect(words.length).toBeLessThan(200)
      const { recorded } = await step({
        ran: () => ({
          outcome,
          detail: `${words}; ${long}`,
          ...(outcome === 'failed'
            ? { firstFailure: { test: 'a.test.ts', location: 'a.test.ts:1', excerpt: long } }
            : {})
        })
      })
      const section = renderRoundTestsSection(recorded)
      expect(section).toContain('1234 test file(s) ran, 5678 left out')
      expect(section).toContain('the required check runs every test')
    })
})

describe('the round tests setting', () => {
  test('a real run’s functions carry the trusted reader, and the round asks for the smaller plan', async () => {
    const config = {
      prePush: {
        readyTests: { mode: 'ci', workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' },
        roundTests: 'change'
      }
    }
    const { roundTestsSetting } = publicationReadyPolicies('o/r', () =>
      Buffer.from(JSON.stringify(config)).toString('base64')
    )
    const dir = repository()
    const functions = liveV2Functions({
      worktreePath: dir,
      branch: 'task/x/1',
      store: stagedPullRequestStore(fixtureDir('round-choice-store-')),
      findOpenPullRequest: () => null,
      remoteHead: () => null,
      openWithDeveloperTool: async () => ({ ok: false, error: {} }) as never,
      roundTestsSetting,
      progress: null
    })
    expect(functions.roundTestsSetting?.()).toBe('change')
    const { calls } = await step({ functions: { roundTestsSetting: functions.roundTestsSetting } })
    expect(calls).toEqual([{ named: [] }])
  })
})

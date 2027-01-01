import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { progressLine } from '@harness/kernel/gates/ring0-hooks/pre-push/push-progress'
import { recordedRoundTests, type TaskInput } from '@harness/workflow/executing/actions'
import { BASE, fakeDeps, makeWorld } from '@harness/workflow/tests/live-developer-context-world'
import {
  createLivePublicationState,
  openDraftPullRequest,
  writeDraftPullRequestBody
} from '../actions/live-developer-context'
import { MAX_FAILURE_EXCERPT_CHARS, readFailedCheckExcerpt } from '../run-control/pr-facts'
import type { RequiredCiRead, RequiredCiView } from './ci-recovery'
import { draftRerunsOf, promoteDraft, readHeadWorkflows } from './early-draft'
import { runRoundTestsStep, type V2Functions } from './v2-actions'
import { records, runV2, type Scenario, setUpWorld, tearDownWorld, type World } from './v2-world'

// The draft pull request beside the reviewers, and the required check the round's test step waits for on it. The
// steps run over a small repository with stand-ins for the forge; the end-to-end cases run the real Flow.

beforeAll(setUpWorld)
afterAll(tearDownWorld)

const git = (cwd: string, ...args: string[]) => {
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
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

const REQUIRED = { workflow: '.github/workflows/ci.yml', check: 'Vinaya CI' }
const SAFE_WORKFLOW = [
  'on:',
  '  pull_request:',
  'permissions:',
  '  contents: read',
  'jobs:',
  '  test:',
  '    runs-on: ubuntu-latest',
  '    steps:',
  '      - run: echo ok',
  ''
].join('\n')

const green = (head: string): RequiredCiRead => ({
  state: 'green',
  identity: { head, ...REQUIRED, runId: 1, runAttempt: 1, checkRunId: 2, url: null }
})
const job = (id: number, name: string) => ({
  job: name,
  jobId: id,
  url: `https://github.com/o/r/actions/runs/9/job/${id}`,
  step: 'Run',
  kind: 'code' as const
})
const red = (attempt: number, ...names: string[]): RequiredCiRead => ({
  state: 'red',
  runId: 9,
  runAttempt: attempt,
  runUrl: 'https://github.com/o/r/actions/runs/9',
  failures: (names.length > 0 ? names : ['test-cli']).map((name, index) => job(11 + index, name))
})
const noRun: RequiredCiRead = { state: 'pending', detail: 'no .github/workflows/ci.yml run exists for the head yet' }

type Options = {
  reads?: Array<RequiredCiRead | ((head: string) => RequiredCiRead)>
  /** What each read lets the wait observe; default nothing. */
  view?: RequiredCiView
  staged?: { title: string; body: string } | null
  setting?: 'change' | 'selection'
  workflows?: ReturnType<NonNullable<V2Functions['readHeadWorkflows']>>
  remote?: string
  open?: Awaited<ReturnType<NonNullable<V2Functions['openDraftPullRequest']>>>
  rerun?: (runId: number) => void
  functions?: Partial<V2Functions>
}

/** A task in the order that runs tests first, over a fresh repository, with stand-ins for the forge. */
function world(options: Options = {}) {
  const dir = fixtureDir('early-draft-')
  git(dir, 'init', '-q')
  commit(dir, { 'a.ts': 'export const a = 1\n' })
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  const head = commit(dir, { 'src/b.ts': 'export const b = 1\n' })
  const runtimeDir = fixtureDir('early-draft-runtime-')
  const logs: string[] = []
  const events: string[] = []
  const opened: Array<{ title: string; body: string }> = []
  const asked: Array<{ head: string; workflow: string; check: string }> = []
  const reruns: number[] = []
  const bodyRuns: string[] = []
  let draft: { number: number } | null = null
  let reads = 0
  let clock = 0
  const fns = {
    roundTestsSetting: () => options.setting ?? ('change' as const),
    requiredCiPolicy: () => REQUIRED,
    stagedPullRequest: () =>
      options.staged === undefined ? { title: 'The title', body: 'The saved body' } : options.staged,
    readHeadWorkflows: () =>
      options.workflows === undefined
        ? { differing: [], files: [{ path: REQUIRED.workflow, text: SAFE_WORKFLOW }] }
        : options.workflows,
    findDraftPullRequest: () => draft,
    openDraftPullRequest: async (staged: { title: string; body: string }) => {
      events.push('open')
      opened.push(staged)
      const result = options.open ?? { ok: true as const, pr: 70 }
      if (result.ok) draft = { number: result.pr }
      return result
    },
    readRequiredCi: (request, observe) => {
      asked.push({ head: request.head, workflow: request.workflow, check: request.check })
      if (options.view) observe?.(options.view)
      const all = options.reads ?? [green]
      const entry = all[Math.min(reads++, all.length - 1)] as (typeof all)[number]
      return typeof entry === 'function' ? entry(request.head) : entry
    },
    readCheckExcerpt: (jobId: number) => `(fail) case of job ${jobId}\nerror: expected 1 to be 2`,
    wallNow: () => clock,
    log: (line: string) => logs.push(line),
    takeRulingResume: () => false,
    runRoundTests: ({ head: at }: { head: string }) => {
      bodyRuns.push(at)
      return { head: at, outcome: 'passed' as const, wallMs: 1 }
    },
    ...options.functions
  } satisfies Partial<V2Functions>
  const makeTask = () =>
    ({
      worktreePath: dir,
      runtimeDir,
      issueNumber: 3,
      branch: 'task/x/3',
      reviewRound: () => 1,
      frozenBrief: () => '**Surface in:** `src`\n',
      remoteHead: () => options.remote ?? head,
      gatePoll: {
        gatePollMaxAttempts: 4,
        gatePollIntervalMs: 0,
        sleep: async () => {
          clock += 4 * 60_000
        }
      },
      bound: { rerunFailedWorkflowJobs: options.rerun ?? ((runId: number) => void reruns.push(runId)) },
      v2: fns
    }) as unknown as TaskInput
  let task = makeTask()
  const results = (at: string, round: number) => ({
    'dispatch-reviewers': {
      stdout: JSON.stringify({ round, attempt: 1, inputs: { manifest: { headSha: at } } })
    }
  })
  return {
    head,
    logs,
    events,
    opened,
    asked,
    reruns,
    bodyRuns,
    restart: () => {
      task = makeTask()
    },
    task: () => task,
    run: async (round = 1) => {
      const out = await runRoundTestsStep(task, { results: results(head, round) } as never)
      return recordedRoundTests({ 'run-round-tests': { stdout: out.stdout } } as never)!.result
    }
  }
}

describe('a draft beside the reviewers', () => {
  test('draft beside the reviewers: the reviewers start without waiting for the draft', async () => {
    const order: string[] = []
    let bothLaunched = () => {}
    const launched = new Promise<void>((resolve) => {
      bothLaunched = resolve
    })
    const e = endToEnd([green], {
      reviewer: (role) => {
        order.push(role)
        if (order.filter((entry) => entry.endsWith('reviewer')).length === 2) bothLaunched()
        return 'approve'
      }
    })
    const wired = e.scenario.v2!
    e.scenario.v2 = (w) => ({
      ...wired(w),
      findDraftPullRequest: () => {
        order.push('forge read')
        return null
      },
      // The opening does not return until both reviewers run: a step that held them back would never finish.
      openDraftPullRequest: async () => {
        await launched
        return { ok: true, pr: 70 }
      }
    })
    const observed = await runV2('claude', e.scenario)
    expect(observed.outcome).toBe('completed')
    expect(order.filter((entry) => entry.endsWith('reviewer'))).toHaveLength(2)
    expect(order[0]).not.toBe('forge read')
  })

  test('draft beside the reviewers: one draft is opened with the saved title and body', async () => {
    const w = world()
    expect((await w.run()).outcome).toBe('passed')
    expect(w.opened).toEqual([{ title: 'The title', body: 'The saved body' }])
    expect(w.bodyRuns).toEqual([])
  })

  test('draft beside the reviewers: a second round and a restarted run keep the open draft', async () => {
    const w = world()
    await w.run(1)
    await w.run(2)
    w.restart()
    await w.run(3)
    expect(w.opened).toHaveLength(1)
    expect(w.logs.join('\n')).toContain('#70 is already open and is kept')
  })

  test('draft beside the reviewers: with another commit on the branch nothing is opened', async () => {
    const w = world({ remote: 'a'.repeat(40) })
    const result = await w.run()
    expect(result.outcome).toBe('unavailable')
    expect(w.opened).toEqual([])
    expect(w.asked).toEqual([])
  })

  test('draft beside the reviewers: the wait names the head under review and ignores a run of another head', async () => {
    const w = world({ reads: [green('b'.repeat(40))] })
    const result = await w.run()
    expect(result.outcome).toBe('timed_out')
    expect(w.asked.length).toBeGreaterThan(1)
    for (const request of w.asked) expect(request).toEqual({ head: w.head, ...REQUIRED })
  })
})

/** The end-to-end world with a draft wired: the task takes the new order and the forge holds one draft. */
function endToEnd(reads: Scenario['requiredCi'], extra: Scenario = {}) {
  const marks: string[] = []
  let draft = false
  let at = 0
  const scenario: Scenario = {
    setUp: (w) => {
      w.briefNote = '\n**Surface in:** `sample.ts`\n'
    },
    roundTestsSetting: () => 'change',
    roundTests: (_call, head) => ({ head, outcome: 'passed', wallMs: 1 }),
    v2: (w: World) => ({
      requiredCiPolicy: () => REQUIRED,
      readHeadWorkflows: () => ({ differing: [], files: [] }),
      findDraftPullRequest: () => (draft ? { number: 70 } : null),
      openDraftPullRequest: async () => {
        draft = true
        marks.push('open')
        return { ok: true, pr: 70 }
      },
      writeDraftBody: async (_pr, body) => {
        marks.push('body')
        w.body = body
      },
      markPullRequestReady: () => {
        marks.push(`ready after ${w.verdictHeads.length} publications`)
        draft = false
        w.prOpen = true
      },
      readRequiredCi: ({ head }) => {
        const all = reads ?? [green]
        const entry = all[Math.min(at++, all.length - 1)] as NonNullable<Scenario['requiredCi']>[number]
        return typeof entry === 'function' ? entry(head) : entry
      },
      readCheckExcerpt: (jobId) => `(fail) case of job ${jobId}`
    }),
    ...extra
  }
  return { scenario, marks }
}

describe('one repair for findings and tests', () => {
  test('one repair for findings and tests: a red check and a reviewer finding reach one Developer text', async () => {
    const e = endToEnd([red(2), green], {
      reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
    })
    const observed = await runV2('claude', e.scenario)
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(2)
    const prompt = observed.prompts.developer[1] ?? ''
    expect(prompt).toContain('T1')
    expect(prompt).toContain('(fail) case of job 11')
    const handoff = observed.steps.find((step) => step.node === 'build-revision-handoff')
    const ids = (JSON.parse(handoff?.stdout ?? '[]') as Array<{ id: string }>).map((finding) => finding.id)
    expect(ids).toContain('R1-CR-T1')
    expect(ids).toContain('R1-CR-1')
  })

  test('one repair for findings and tests: two approvals and a red check ask the Developer for a repair', async () => {
    const observed = await runV2('claude', endToEnd([red(2), green]).scenario)
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(2)
    expect(observed.prompts.developer[1] ?? '').toContain('(fail) case of job 11')
  })

  test('one repair for findings and tests: a green check is recorded as the round’s passed tests', async () => {
    const observed = await runV2('claude', endToEnd([green]).scenario)
    expect(observed.spawns.developer).toBe(1)
    const [recorded] = records(observed, 'run-round-tests')
    expect(recorded?.result.outcome).toBe('passed')
    expect(recorded?.result.detail).toContain('passed on the draft #70')
  })
})

describe('one rerun before the Developer', () => {
  for (const name of ['Sandbox conformance (Linux)', 'test-cli (1)']) {
    test(`one rerun before the Developer: a failed ${name} is run again once, and a green second run counts`, async () => {
      const w = world({ reads: [red(1, name), red(1, name), green] })
      expect((await w.run()).outcome).toBe('passed')
      expect(w.reruns).toEqual([9])
    })
  }

  test('one rerun before the Developer: a failure that comes back goes to the Developer', async () => {
    const w = world({ reads: [red(1, 'test-cli'), red(2, 'test-cli')] })
    const result = await w.run()
    expect(result.outcome).toBe('failed')
    expect(result.firstFailure?.test).toBe('test-cli')
    expect(result.firstFailure?.excerpt).toContain('(fail) case of job 11')
    expect(w.reruns).toEqual([9])
  })

  test('one rerun before the Developer: a rerun the code host keeps refusing still sends the failure on', async () => {
    let asks = 0
    const w = world({
      reads: [red(1, 'test-cli')],
      rerun: () => {
        asks += 1
        throw new Error('HTTP 403')
      }
    })
    const result = await w.run()
    expect(result.outcome).toBe('failed')
    expect(result.firstFailure?.excerpt).toContain('refused to run it again')
    expect(asks).toBe(3)
  })

  test('one rerun before the Developer: the heading never cuts the failed step’s last lines', async () => {
    const refusal = 'src/b.ts imports a folder it may not import'
    const stop = '##[error]Process completed with exit code 1.'
    // One log with failures that fill the excerpt, and one that names none, whose lines fill it too.
    const logs = [
      [...Array.from({ length: 200 }, (_, i) => `error: earlier message ${i} ${'x'.repeat(100)}`), refusal, stop],
      [...Array.from({ length: 39 }, (_, i) => `output ${i} ${'x'.repeat(200)}`), refusal, stop]
    ]
    // Each excerpt keeps its own last line: the truncation mark of the first, the stop line of the second.
    for (const [index, log] of logs.entries()) {
      const w = world({
        reads: [red(1), red(2)],
        functions: { readCheckExcerpt: (jobId, max) => readFailedCheckExcerpt(jobId, max, () => log.join('\n')) }
      })
      const excerpt = (await w.run()).firstFailure?.excerpt ?? ''
      expect(excerpt).toContain("The required check's job on GitHub failed")
      expect(excerpt).toContain(refusal)
      expect(excerpt.endsWith(index === 0 ? 'further failure lines omitted]' : stop)).toBe(true)
      expect(excerpt.length).toBeLessThanOrEqual(MAX_FAILURE_EXCERPT_CHARS)
    }
  })

  test('one rerun before the Developer: a request recorded but never sent is asked again after a restart', async () => {
    let stop = true
    const sent: number[] = []
    const w = world({
      reads: [red(1), red(1), green],
      rerun: (runId) => {
        if (stop) throw new Error('the driver stopped')
        sent.push(runId)
      }
    })
    // The file as a driver stopped between the record and the request leaves it.
    mkdirSync(join(w.task().runtimeDir, 'engine-runs', '3'), { recursive: true })
    writeFileSync(
      join(w.task().runtimeDir, 'engine-runs', '3', 'draft-reruns.json'),
      JSON.stringify([{ head: w.head, check: 'Vinaya CI', runId: 9, attemptBefore: 1, unsent: true }])
    )
    stop = false
    expect((await w.run()).outcome).toBe('passed')
    expect(sent).toEqual([9])
    expect(draftRerunsOf(w.task())).toHaveLength(1)
    expect(draftRerunsOf(w.task())[0]?.unsent).toBeUndefined()
  })

  test('one rerun before the Developer: a restarted run asks no second rerun on that head', async () => {
    const w = world({ reads: [red(1), red(2)] })
    await w.run(1)
    w.restart()
    expect((await w.run(2)).outcome).toBe('failed')
    expect(w.reruns).toEqual([9])
    // The record the end step reads holds the request.
    expect(draftRerunsOf(w.task()).map((intent) => intent.head)).toEqual([w.head])
  })

  test('one rerun before the Developer: the end step asks no second rerun on a head the draft wait reran', async () => {
    // The wait sees red, then green after its one rerun; the end step then finds the same head red again.
    const e = endToEnd([red(1), green, red(2), green], { ciPolls: 3 })
    const observed = await runV2('claude', {
      ...e.scenario,
      readyTests: { mode: 'ci', ...REQUIRED }
    })
    // The one rerun is the draft wait's; the end step's red sends the Developer to work instead.
    expect(observed.world.reruns).toEqual([9])
    expect(observed.spawns.developer).toBe(2)
  })
})

describe('rounds without a draft', () => {
  const without = async (options: Options, reason: string) => {
    const w = world(options)
    expect((await w.run()).outcome).toBe('passed')
    expect(w.opened).toEqual([])
    expect(w.asked).toEqual([])
    expect(w.bodyRuns).toEqual([w.head])
    expect(w.logs.join('\n')).toContain(reason)
  }

  test('rounds without a draft: a task on today’s order', () =>
    without({ setting: 'selection' }, "the task keeps today's order"))

  test('rounds without a draft: no title and body saved', () =>
    without({ staged: null }, 'no title and body are saved'))

  test('rounds without a draft: a workflow file that differs from the default branch’s', () =>
    without(
      { workflows: { differing: ['.github/workflows/ci.yml'], files: [] } },
      "differ from the default branch's: .github/workflows/ci.yml"
    ))

  test('rounds without a draft: a job the workflow judgement names', () =>
    without(
      {
        workflows: {
          differing: [],
          files: [{ path: '.github/workflows/x.yml', text: SAFE_WORKFLOW.replace('contents: read', 'contents: write') }]
        }
      },
      '.github/workflows/x.yml'
    ))

  test('rounds without a draft: equal and safe workflow files open one', async () => {
    const w = world()
    await w.run()
    expect(w.opened).toHaveLength(1)
  })

  test('rounds without a draft: the workflow files are compared by what git holds at each revision', () => {
    const dir = fixtureDir('early-draft-workflows-')
    git(dir, 'init', '-q')
    const base = commit(dir, { '.github/workflows/ci.yml': SAFE_WORKFLOW })
    const same = commit(dir, { 'a.ts': 'x\n' })
    expect(readHeadWorkflows(dir, same, base)).toEqual({
      differing: [],
      files: [{ path: '.github/workflows/ci.yml', text: SAFE_WORKFLOW }]
    })
    rmSync(join(dir, '.github/workflows/ci.yml'))
    const changed = commit(dir, { '.github/workflows/other.yml': SAFE_WORKFLOW })
    expect(readHeadWorkflows(dir, changed, base)?.differing).toEqual([
      '.github/workflows/ci.yml',
      '.github/workflows/other.yml'
    ])
    expect(readHeadWorkflows(dir, 'f'.repeat(40), base)).toBeNull()
  })
})

describe('draft trouble never counts as green', () => {
  const stillBuilding: RequiredCiView = {
    run: { id: 9, status: 'in_progress', conclusion: null, run_attempt: 1 } as never,
    jobs: []
  }
  const trouble = async (options: Options, outcome: 'unavailable' | 'timed_out') => {
    const w = world(options)
    const result = await w.run()
    expect(result.outcome).toBe(outcome)
    expect(w.bodyRuns).toEqual([])
    return result
  }

  test('draft trouble never counts as green: the draft cannot be opened', () =>
    trouble({ open: { ok: false, reason: 'refused' } }, 'unavailable'))

  test('draft trouble never counts as green: the check cannot be read', () =>
    trouble({ reads: [{ state: 'unreadable', detail: 'HTTP 502' }] }, 'unavailable'))

  test('draft trouble never counts as green: the check never starts', async () => {
    const result = await trouble({ reads: [noRun] }, 'timed_out')
    expect(result.detail).toContain('did not start')
  })

  test('draft trouble never counts as green: the check never ends', async () => {
    const result = await trouble(
      { reads: [{ state: 'pending', detail: 'run 9 is in_progress' }], view: stillBuilding },
      'timed_out'
    )
    expect(result.detail).toContain('did not finish')
  })

  test('draft trouble never counts as green: the round is decided by its reviews and the required check still decides', async () => {
    const e = endToEnd([{ state: 'unreadable', detail: 'HTTP 502' }, green], {
      readyTests: { mode: 'ci', ...REQUIRED }
    })
    const observed = await runV2('claude', e.scenario)
    expect(observed.spawns.developer).toBe(1)
    expect(records(observed, 'run-round-tests')[0]?.result.outcome).toBe('unavailable')
    expect(observed.outcome).toBe('completed')
    expect(observed.world.verdictHeads).toHaveLength(1)
  })
})

describe('a draft made ready', () => {
  test('a draft made ready: nothing is marked ready after one approval', async () => {
    const e = endToEnd([green], {
      reviewer: (role) => (role === 'code-reviewer' ? 'request-changes' : 'approve'),
      policy: { maxRounds: 1 }
    })
    await runV2('claude', e.scenario)
    expect(e.marks).toEqual(['open'])
  })

  test('a draft made ready: after both approvals the body is written and then the draft marked ready', async () => {
    const e = endToEnd([green])
    const observed = await runV2('claude', e.scenario)
    expect(observed.outcome).toBe('completed')
    expect(e.marks.slice(0, 2)).toEqual(['open', 'body'])
    expect(e.marks[2]).toStartWith('ready')
    expect(e.marks).toHaveLength(3)
    expect(observed.world.prsOpened).toBe(0)
  })

  test('a draft made ready: the end takes the green run already there', async () => {
    const reruns: string[] = []
    const e = endToEnd([green], { readyTests: { mode: 'ci', ...REQUIRED }, rerun: () => void reruns.push('rerun') })
    const observed = await runV2('claude', e.scenario)
    expect(observed.outcome).toBe('completed')
    expect(reruns).toEqual([])
    expect(observed.world.verdictHeads).toHaveLength(1)
  })

  test('a draft made ready: a changed head waits for that head’s run', async () => {
    const asked: string[] = []
    let first: string | null = null
    let endReads = 0
    let ready = false
    const e = endToEnd([green], {
      readyTests: { mode: 'ci', ...REQUIRED },
      ciPolls: 3,
      reviewer: (role, attempt) => (role === 'code-reviewer' && attempt === 1 ? 'request-changes' : 'approve')
    })
    const wired = e.scenario.v2!
    e.scenario.v2 = (w) => {
      const fns = wired(w)
      return {
        ...fns,
        markPullRequestReady: (pr) => {
          ready = true
          fns.markPullRequestReady!(pr)
        },
        readRequiredCi: ({ head }) => {
          asked.push(head)
          first ??= head
          if (head === first) return green(head)
          // The changed head: its draft wait cannot read the check, and its run is still going at the end.
          if (!ready) return { state: 'unreadable', detail: 'HTTP 502' }
          return ++endReads === 1 ? { state: 'pending', detail: 'run 2 is in_progress' } : green(head)
        }
      }
    }
    const observed = await runV2('claude', e.scenario)
    expect(observed.outcome).toBe('completed')
    expect(observed.world.remote).not.toBe(first!)
    expect(endReads).toBe(2)
    expect(asked.slice(-2)).toEqual([observed.world.remote, observed.world.remote])
  })

  test('a draft made ready: a required check skipped for the draft is waited for at the end, not failed', async () => {
    const asked: boolean[] = []
    let reads = 0
    const observed = await runV2('claude', {
      readyTests: { mode: 'ci', ...REQUIRED },
      ciPolls: 3,
      v2: () => ({
        skippedForDraft: () => {
          asked.push(true)
          return true
        },
        readRequiredCi: ({ head }, observe) => {
          if (++reads > 1) return green(head)
          observe?.({
            run: { id: 9, created_at: null } as never,
            jobs: [{ id: 11, conclusion: 'skipped', started_at: null } as never]
          })
          return red(1, 'Vinaya CI')
        }
      })
    })
    expect(asked).toEqual([true])
    expect(observed.outcome).toBe('completed')
    expect(observed.spawns.developer).toBe(1)
    expect(observed.world.reruns).toEqual([])
  })

  test('a draft made ready: a ready mark the code host refuses pauses, sending no Developer turn', async () => {
    const e = endToEnd([green])
    const wired = e.scenario.v2!
    let asks = 0
    e.scenario.v2 = (w) => ({
      ...wired(w),
      markPullRequestReady: () => {
        asks += 1
        throw new Error('HTTP 502')
      }
    })
    const observed = await runV2('claude', e.scenario)
    expect(observed.outcome).toBe('pause:infrastructure')
    expect(asks).toBe(2)
    expect(observed.spawns.developer).toBe(1)
  })

  test('a draft made ready: the draft wait polls again while the head has no run yet', async () => {
    const w = world({ reads: [noRun, green] })
    expect((await w.run()).outcome).toBe('passed')
    expect(w.asked.map((request) => request.head)).toEqual([w.head, w.head])
  })

  test('a draft made ready: a draft that cannot be made ready is refused, never published', async () => {
    const marked: number[] = []
    const result = await promoteDraft(
      {
        writeDraftBody: async () => {
          throw new Error('the forge refused the body write')
        },
        markPullRequestReady: (pr: number) => void marked.push(pr)
      } as unknown as V2Functions,
      70,
      { title: 't', body: 'b' }
    )
    expect(result).toMatchObject({ ok: false })
    expect(marked).toEqual([])
  })
})

describe('the draft wait says what it waits for', () => {
  const at = (second: number) => new Date(Date.parse('2026-10-29T10:00:00Z') + second * 1000).toISOString()
  const opening = 'CI progress: waiting for Vinaya CI on draft pull request #70'
  const pending: RequiredCiRead = { state: 'pending', detail: 'run 9 is in_progress' }

  /** What a read saw of the head's run: one finished build and one test job, running or failed. */
  const view = (head: string, status = 'in_progress', tests = 'in_progress'): RequiredCiView => ({
    run: { id: 9, head_sha: head, status, conclusion: null, run_attempt: 2 } as never,
    jobs: [
      {
        id: 1,
        run_id: 9,
        head_sha: head,
        name: 'build',
        status: 'completed',
        conclusion: 'success',
        started_at: at(0),
        completed_at: at(5)
      },
      {
        id: 11,
        run_id: 9,
        head_sha: head,
        name: 'test-cli',
        status: tests,
        conclusion: tests === 'completed' ? 'failure' : null
      }
    ] as never
  })

  type Poll = { read: (head: string) => RequiredCiRead; see: (head: string) => RequiredCiView }
  const running: Poll = { read: () => pending, see: (head) => view(head) }
  const passed: Poll = { read: green, see: (head) => view(head) }
  const stillRed: Poll = { read: () => red(2), see: (head) => view(head, 'in_progress', 'completed') }
  const endedRed: Poll = { read: () => red(2), see: (head) => view(head, 'completed', 'completed') }

  /** A world whose reads go through `polls`, with the progress writer and its timer captured. */
  function spoken(polls: Poll[], options: { throwing?: boolean; cancel?: AbortController } = {}) {
    const lines: string[] = []
    const timer = { ticks: [] as (() => void)[], ended: 0, every: 0 }
    let reads = 0
    const w = world({
      functions: {
        readRequiredCi: (request, observe) => {
          const poll = polls[Math.min(reads++, polls.length - 1)] as Poll
          observe?.(poll.see(request.head))
          options.cancel?.abort()
          return poll.read(request.head)
        },
        readCheckExcerpt: () => 'tests/lib/a.test.ts:\n(fail) a breaks [2.00ms]\n',
        progressMoment: (moment) => {
          if (options.throwing) throw new Error('the driver log is unwritable')
          lines.push(progressLine(moment) ?? '')
        },
        progressEvery: (fn: () => void, ms: number) => {
          timer.ticks.push(fn)
          timer.every = ms
          return () => {
            timer.ended += 1
          }
        }
      }
    })
    return { w, lines, timer, reads: () => reads }
  }

  test('one opening line, one line for each finished job and a line on each tick of the 60-second timer', async () => {
    const s = spoken([running, passed])
    s.w.task().gatePoll!.sleep = async () => {
      s.timer.ticks[0]?.()
      s.timer.ticks[0]?.()
    }
    expect((await s.w.run()).outcome).toBe('passed')
    const tick = 'CI progress: 1/2 jobs done, 0 failing, 0 ms elapsed, running: test-cli'
    expect(s.timer.every).toBe(60_000)
    expect(s.lines).toEqual([opening, 'CI progress: build ✓, 5.0 s', tick, tick])
  })

  const failedLine = 'CI progress: test-cli ✗, duration unknown'

  test('a failed job that goes to the Developer has its line written once, with its first failing test', async () => {
    const s = spoken([endedRed])
    expect((await s.w.run()).outcome).toBe('failed')
    expect(s.lines.slice(2)).toEqual([
      'CI progress: first red job: test-cli',
      `${failedLine} — first failing test: tests/lib/a.test.ts: a breaks`
    ])
  })

  test('a job that fails while the run goes on is written at that poll, and never a second time', async () => {
    const s = spoken([stillRed, endedRed])
    let atSleep: string[] = []
    s.w.task().gatePoll!.sleep = async () => {
      atSleep = [...s.lines]
    }
    expect((await s.w.run()).outcome).toBe('failed')
    expect(atSleep).toContain(failedLine)
    expect(s.lines.filter((line) => line.startsWith(failedLine))).toHaveLength(1)
    expect(s.lines.filter((line) => line.includes('first red job'))).toHaveLength(1)
  })

  test('a throwing writer changes neither the result nor the number of reads', async () => {
    for (const polls of [
      [running, passed],
      [stillRed, endedRed]
    ]) {
      const quiet = spoken(polls)
      const throwing = spoken(polls, { throwing: true })
      const expected = await quiet.w.run()
      const result = await throwing.w.run()
      expect(result.outcome).toBe(expected.outcome)
      expect(throwing.reads()).toBe(quiet.reads())
    }
  })

  for (const ending of [
    { name: 'a pass', poll: passed, outcome: 'passed' },
    { name: 'a failure', poll: endedRed, outcome: 'failed' },
    { name: 'a time limit', poll: running, outcome: 'timed_out' }
  ] as const) {
    test(`the timer is ended after ${ending.name}`, async () => {
      const s = spoken([ending.poll])
      expect((await s.w.run()).outcome).toBe(ending.outcome)
      expect(s.timer.ticks).toHaveLength(1)
      expect(s.timer.ended).toBe(1)
      expect(s.lines[0]).toBe(opening)
    })
  }

  test('the timer is ended after a cancelled wait', async () => {
    const cancel = new AbortController()
    const s = spoken([running], { cancel })
    const run = runRoundTestsStep(s.w.task(), {
      signal: cancel.signal,
      results: {
        'dispatch-reviewers': {
          stdout: JSON.stringify({ round: 1, attempt: 1, inputs: { manifest: { headSha: s.w.head } } })
        }
      }
    } as never)
    await expect(run).rejects.toThrow('cancelled')
    expect(s.timer.ended).toBe(1)
  })
})

describe('a pull request published from text saved before the summary layout', () => {
  const OLD = { title: 'Feat(sample): Do the thing', body: 'Closes #3\n\n## Decisions\n- keep the list' }
  const OPENING = 'This change covers keep the list saved.\n\n# Details for the agents\n\nCloses #3'

  for (const agent of ['claude', 'codex'] as const)
    test(`the early draft and the final text both start with the summary (${agent})`, async () => {
      const forge = makeWorld()
      const runtimeRoot = fixtureDir('early-draft-summary-')
      const scope = {
        d: fakeDeps(forge),
        task: 3,
        branch: 'task/x/3',
        repo: null,
        worktree: runtimeRoot,
        runtimeRoot,
        loopLogPath: join(runtimeRoot, 'loop.log'),
        state: createLivePublicationState(BASE)
      }
      let marked = 0
      const publication = {
        openDraftPullRequest: (staged: { title: string; body: string }) =>
          openDraftPullRequest(scope, { ...staged, round: 1, agent }),
        writeDraftBody: (pr: number, body: string, title: string) => writeDraftPullRequestBody(scope, pr, body, title),
        markPullRequestReady: () => void marked++
      } satisfies Partial<V2Functions>
      const w = world({ staged: OLD, functions: publication })
      expect((await w.run()).outcome).toBe('passed')
      expect(forge.opened).toHaveLength(1)
      expect(forge.opened[0]!.body.startsWith(OPENING)).toBe(true)
      expect(forge.opened[0]!.body).toContain('## Decisions\n- keep the list')

      expect(await promoteDraft(publication as unknown as V2Functions, 7, OLD)).toEqual({ ok: true, pr: 7 })
      expect(marked).toBe(1)
      expect(forge.prBody.startsWith(OPENING)).toBe(true)
      expect(forge.prBody.split('# Details for the agents')).toHaveLength(2)
    })

  test('an unreadable task writes nothing, early or final', async () => {
    const forge = makeWorld()
    const runtimeRoot = fixtureDir('early-draft-summary-')
    const scope = {
      d: {
        ...fakeDeps(forge),
        readLinkedTask: async () => {
          throw new Error('the tracker did not answer')
        }
      },
      task: 3,
      branch: 'task/x/3',
      repo: null,
      worktree: runtimeRoot,
      runtimeRoot,
      loopLogPath: join(runtimeRoot, 'loop.log'),
      state: createLivePublicationState(BASE)
    }
    const opened = await openDraftPullRequest(scope, { ...OLD, round: 1, agent: 'claude' })
    expect(opened).toMatchObject({ ok: false, reason: expect.stringContaining('the linked task could not be read') })
    await expect(writeDraftPullRequestBody(scope, 7, OLD.body, OLD.title)).rejects.toThrow('Try the same write again')
    expect(forge.opened).toEqual([])
    expect(forge.bodyWrites).toEqual([])
  })
})

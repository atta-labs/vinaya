// A run is recorded before its first try, each try ends as its own files say,
// and fixed rules decide whether the run counts. No model and no container:
// the job folders and results are written by hand in Harbor's and the
// whole-loop runner's shapes, and the checkout is a throwaway repository.
import { afterEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type EvalRunDeps, evalRunCommand, modelName } from './eval-run'

const MODEL = 'claude-sonnet-5-6'
const SECRET = 'zebra-secret-word'

const scratch: string[] = []
afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true })
})

function write(path: string, content: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content))
}

function git(root: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  const ran = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd: root,
    env,
    encoding: 'utf8'
  })
  if (ran.status !== 0) throw new Error(ran.stderr)
  return ran.stdout.trim()
}

const BLOCKED_SET = {
  id: 'basics',
  public: true,
  scoring: 'blocked',
  cases: [
    { id: 'code-logic', kind: 'planted', note: 'ignored' },
    { id: 'code-clean', kind: 'clean' }
  ]
}
const PASSED_SET = { id: 'tasks', public: true, scoring: 'passed', cases: [{ id: 'pr-1', kind: 'task' }] }

interface World {
  root: string
  checkout: string
  folder: string
  set: string
  handOver: string
  archive: string
  commit: string
  deps: EvalRunDeps
  /** When the record is written. */
  recordedAt: number
}

/** A checkout, a set file, and a run folder holding the archive of the checkout's commit. */
function world(set: object = BLOCKED_SET, folderName = 'run-folder'): World {
  const root = mkdtempSync(join(tmpdir(), 'eval-run-'))
  scratch.push(root)
  const checkout = join(root, 'checkout')
  write(join(checkout, 'file.txt'), 'one')
  git(checkout, 'init', '--quiet')
  git(checkout, 'add', '.')
  git(checkout, 'commit', '--quiet', '-m', 'one')
  const folder = join(root, folderName)
  const archive = join(folder, 'vinaya.tar')
  mkdirSync(folder)
  git(checkout, 'archive', '--format=tar', `--output=${archive}`, 'HEAD')
  const setPath = join(root, 'set.json')
  write(setPath, set)
  // The record is written after the archive, and every try after the record.
  const recordedAt = Date.now() + 10_000
  return {
    root,
    checkout,
    folder,
    set: setPath,
    handOver: join(root, 'hand-over'),
    archive,
    commit: git(checkout, 'rev-parse', 'HEAD'),
    deps: { checkoutRoot: checkout, now: () => recordedAt },
    recordedAt
  }
}

function start(w: World, extra: string[] = [], over: Record<string, string> = {}): number {
  const values = { folder: w.folder, set: w.set, id: 'run-1', model: MODEL, tries: '1', ...over }
  const argv = Object.entries(values).flatMap(([name, value]) => [`--${name}`, value])
  return evalRunCommand(['start', ...argv, ...extra], w.deps)
}

const finish = (w: World) =>
  evalRunCommand(['finish', '--folder', w.folder, '--set', w.set, '--hand-over', w.handOver], w.deps)

const later = (w: World, seconds = 60) => new Date(w.recordedAt + seconds * 1000).toISOString()

interface TrySpec {
  task: string
  name?: string
  model?: string
  startedAt?: string
  exception?: string
  result?: false
  reward?: 0 | 1
  verdict?: string
  verdicts?: object
  timedOut?: boolean
  stream?: unknown[]
}

const RESULT_LINE = (output: number) => ({
  type: 'result',
  is_error: false,
  modelUsage: { [MODEL]: { outputTokens: output - 1 }, summary: { outputTokens: 1 } }
})
const LIMIT_LINES = [
  { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', isUsingOverage: false } },
  { type: 'result', is_error: true, result: 'limit' }
]

/** Writes a Harbor job: its lock file and one folder for each try. */
function job(w: World, tries: TrySpec[], options: { name?: string; archive?: string } = {}): string {
  const directory = join(w.folder, 'harbor', options.name ?? 'job-1')
  const agent = (model: string) => ({
    name: 'vinaya_harbor_agent:VinayaAgent',
    model_name: model,
    kwargs: { archive: options.archive ?? w.archive }
  })
  write(join(directory, 'lock.json'), {
    created_at: later(w, 30),
    trials: tries.map((t) => ({ task: { name: t.task }, agent: agent(t.model ?? MODEL) }))
  })
  tries.forEach((t, index) => {
    const path = join(directory, t.name ?? `${t.task}__${index}`)
    write(join(path, 'lock.json'), { task: { name: t.task }, agent: agent(t.model ?? MODEL) })
    if (t.result !== false)
      write(join(path, 'result.json'), {
        task_name: t.task,
        started_at: t.startedAt ?? later(w),
        exception_info: t.exception ? { exception_type: t.exception, exception_message: SECRET } : null
      })
    const stream = t.stream ?? [{ type: 'assistant', text: SECRET }, RESULT_LINE(100)]
    write(join(path, 'agent', 'vinaya-trial.txt'), stream.map((line) => JSON.stringify(line)).join('\n'))
    write(join(path, 'agent', 'vinaya-usage.json'), { timedOut: t.timedOut ?? false, outputTokens: 5 })
    write(join(path, 'agent', 'vinaya-trial-record.json'), { answer: SECRET })
    const reward = t.reward ?? 1
    write(join(path, 'verifier', 'grades.json'), {
      reward,
      reason: null,
      verdicts: t.verdicts ?? { grader: { verdict: t.verdict ?? (reward ? 'pass' : 'fail'), reason: SECRET } }
    })
  })
  return directory
}

const BOTH = [{ task: 'code-logic' }, { task: 'code-clean' }]

function wholeLoop(w: World, over: Record<string, unknown> = {}, file = 'pr-1.json'): void {
  write(join(w.folder, 'whole-loop', file), {
    schemaVersion: 2,
    caseId: 'pr-1',
    split: 'development',
    model: MODEL,
    checkout: { commit: w.commit, changed: false },
    startedAt: later(w),
    ending: 'finished',
    passed: true,
    verdicts: { grader: { verdict: 'pass' } },
    tokens: { input: 1, output: 40 },
    testsLeftOut: [{ path: `${SECRET}/a.test.ts`, name: SECRET }],
    ...over
  })
}

const handed = (w: World) => JSON.parse(readFileSync(join(w.handOver, 'run-1.json'), 'utf8'))
const log = (w: World) => readFileSync(join(w.folder, 'log'), 'utf8')
const lastReason = (w: World) => log(w).trimEnd().split('\n').at(-1) as string

function expectLocal(w: World, reason: string): void {
  expect(finish(w)).toBe(3)
  expect(lastReason(w)).toContain(`local: ${reason}`)
  expect(existsSync(join(w.handOver, 'run-1.json'))).toBe(false)
}

describe('a run is recorded before its first try', () => {
  const record = (w: World) => JSON.parse(readFileSync(join(w.folder, 'run'), 'utf8'))
  const refused = (w: World, code: number) => {
    expect(code).toBe(2)
    expect(existsSync(join(w.folder, 'run'))).toBe(false)
  }

  it('holds the set, the model, the commit, the time and the planned tries of the whole set', () => {
    const w = world()
    expect(start(w, [], { tries: '3' })).toBe(0)
    expect(record(w)).toMatchObject({
      id: 'run-1',
      set: 'basics',
      model: MODEL,
      commit: w.commit,
      startedAt: new Date(w.recordedAt).toISOString(),
      repeats: false,
      cases: [
        { id: 'code-logic', tries: 3 },
        { id: 'code-clean', tries: 3 }
      ]
    })
  })

  it('plans only the named cases', () => {
    const w = world()
    expect(start(w, ['--case', 'code-clean', '--repeats'])).toBe(0)
    expect(record(w).cases).toEqual([{ id: 'code-clean', kind: 'clean', tries: 1 }])
    expect(record(w).repeats).toBe(true)
  })

  it('refuses a set that is not public', () => {
    const w = world({ ...BLOCKED_SET, public: false })
    refused(w, start(w))
  })

  it('refuses a set scored by named bugs, and one with no cases of its own', () => {
    const named = world({ ...BLOCKED_SET, scoring: 'named' })
    refused(named, start(named))
    const borrowed = world({ id: 'other', public: true, scoring: 'blocked', sameCasesAs: 'basics' })
    refused(borrowed, start(borrowed))
  })

  it('refuses a Codex model and an alias', () => {
    const w = world()
    refused(w, start(w, [], { model: 'gpt-5.4-codex' }))
    refused(w, start(w, [], { model: 'sonnet' }))
    expect(modelName(MODEL)).toBe('Claude Sonnet 5.6')
  })

  it('refuses a checkout with an uncommitted file', () => {
    const w = world()
    write(join(w.checkout, 'new.txt'), 'two')
    refused(w, start(w))
  })

  it('refuses a case the set does not have', () => {
    const w = world()
    refused(w, start(w, ['--case', 'code-other']))
  })

  it('refuses a second start in the folder and leaves the first record as it was', () => {
    const w = world()
    expect(start(w)).toBe(0)
    const first = readFileSync(join(w.folder, 'run'), 'utf8')
    expect(start(w, [], { id: 'run-2', tries: '5' })).toBe(2)
    expect(readFileSync(join(w.folder, 'run'), 'utf8')).toBe(first)
  })
})

describe('a try ends as its files say', () => {
  /** A one-case run of `code-logic` with these tries. */
  function logic(tries: TrySpec[]): World {
    const w = world()
    start(w, ['--case', 'code-logic'])
    job(
      w,
      tries.map((t, index) => ({ ...t, name: `try-${index}` }))
    )
    return w
  }
  const counts = (w: World) => {
    expect(finish(w)).toBe(0)
    return handed(w).cases['code-logic']
  }
  const finished = { task: 'code-logic' }

  it('reads a try a usage limit stopped as cut off, though its reward is 0', () => {
    const w = logic([{ task: 'code-logic', stream: LIMIT_LINES, reward: 0 }, finished])
    expect(counts(w)).toEqual({ tries: 1, blocked: 1, unfinished: 0, cutOff: 1 })
  })

  it('reads a try with no result file, and a cancelled one, as cut off', () => {
    const w = logic([
      { task: 'code-logic', result: false },
      { task: 'code-logic', exception: 'CancelledError' },
      finished
    ])
    expect(counts(w)).toEqual({ tries: 1, blocked: 1, unfinished: 0, cutOff: 2 })
  })

  it('reads the usage file and the agent time limit as out of time', () => {
    const w = world()
    start(w, ['--case', 'code-logic'], { tries: '2' })
    job(w, [
      { task: 'code-logic', timedOut: true },
      { task: 'code-logic', exception: 'AgentTimeoutError' }
    ])
    expect(counts(w)).toEqual({ tries: 0, blocked: 0, unfinished: 0, outOfTime: 2 })
  })

  it('reads a failed try as finished', () => {
    expect(counts(logic([{ task: 'code-logic', reward: 0 }]))).toEqual({ tries: 1, blocked: 0, unfinished: 0 })
  })

  for (const [what, spec] of [
    ['an unknown exception', { exception: 'AgentAuthenticationError' }],
    ['a refused grade', { verdicts: {}, reward: 0 }],
    ['an unknown verdict', { verdict: 'unknown', reward: 0 }]
  ] as const) {
    it(`keeps a run with ${what} local, naming the try`, () => {
      expectLocal(logic([{ task: 'code-logic', ...spec }]), 'the try harbor/job-1/try-0 shows no ending')
    })
  }

  for (const [ending, expected] of [
    ['finished', { tries: 1, passed: 1, unfinished: 0 }],
    ['cutOff', { tries: 1, passed: 1, unfinished: 0, cutOff: 1 }],
    ['outOfTime', { tries: 0, passed: 0, unfinished: 0, outOfTime: 1 }],
    ['unfinished', { tries: 1, passed: 1, unfinished: 1 }]
  ] as const) {
    it(`reads a whole-loop result that says ${ending}`, () => {
      const w = world(PASSED_SET)
      start(w)
      const unfinished =
        ending === 'unfinished' ? { checkout: { commit: w.commit, changed: null }, verdicts: undefined } : {}
      wholeLoop(w, { ending, ...unfinished })
      // Neither a cut-off nor an unfinished try takes a planned place.
      if (ending === 'cutOff' || ending === 'unfinished') wholeLoop(w, {}, 'again.json')
      expect(finish(w)).toBe(0)
      expect(handed(w).cases['pr-1']).toEqual(expected)
    })
  }
})

describe('a run counts by fixed rules', () => {
  function started(tries: TrySpec[] = BOTH): World {
    const w = world()
    start(w)
    job(w, tries)
    return w
  }

  it('counts a run with failed tries', () => {
    const w = started([
      { task: 'code-logic', reward: 0 },
      { task: 'code-clean', reward: 0 }
    ])
    expect(finish(w)).toBe(0)
    expect(lastReason(w)).toEndWith(' counted')
  })

  it('counts a cut-off try followed by a finished one', () => {
    const w = started()
    job(w, [{ task: 'code-logic', exception: 'CancelledError' }], { name: 'job-0' })
    expect(finish(w)).toBe(0)
    expect(handed(w).cases['code-logic']).toMatchObject({ tries: 1, cutOff: 1 })
  })

  it('keeps one valid try too few local', () => {
    expectLocal(started([{ task: 'code-logic' }]), 'the case code-clean has 0 tries that count, not the planned 1')
  })

  it('keeps one try too many local', () => {
    expectLocal(
      started([...BOTH, { task: 'code-clean' }]),
      'the case code-clean has 2 tries that count, not the planned 1'
    )
  })

  it('keeps a try of a case that was not planned local', () => {
    expectLocal(
      started([...BOTH, { task: 'code-other', name: 'x' }]),
      'the try harbor/job-1/x is of a case that was not planned'
    )
  })

  it('keeps a job with a try folder removed local', () => {
    const w = started()
    rmSync(join(w.folder, 'harbor', 'job-1', 'code-clean__1'), { recursive: true })
    expectLocal(w, 'the job harbor/job-1 has not the try folders its lock file lists')
  })

  it('keeps a try older than the record local', () => {
    const w = world()
    start(w)
    job(w, [{ task: 'code-logic', name: 'old', startedAt: later(w, -60) }, { task: 'code-clean' }])
    expectLocal(w, 'the try harbor/job-1/old started before the run was recorded')
  })

  it('keeps another model local', () => {
    expectLocal(
      started([{ task: 'code-logic', model: 'claude-opus-5-5' }, { task: 'code-clean' }]),
      'the job harbor/job-1 names another model'
    )
  })

  it('keeps an archive of another commit local', () => {
    const w = started()
    write(join(w.checkout, 'file.txt'), 'two')
    git(w.checkout, 'commit', '--quiet', '-am', 'two')
    git(w.checkout, 'archive', '--format=tar', `--output=${w.archive}`, 'HEAD')
    expectLocal(w, 'the archive of the job harbor/job-1 is not of the recorded commit')
  })

  it('keeps a missing archive local', () => {
    const w = started()
    rmSync(w.archive)
    expectLocal(w, 'the archive of the job harbor/job-1 is missing')
  })

  it('keeps an archive outside the folder local', () => {
    const w = world()
    start(w)
    const outside = join(w.root, 'vinaya.tar')
    write(outside, readFileSync(w.archive, 'utf8'))
    job(w, BOTH, { archive: outside })
    expectLocal(w, "the archive of the job harbor/job-1 lies outside the run's folder")
  })

  it('keeps an archive rewritten after a try started local', () => {
    const w = started()
    const after = new Date(w.recordedAt + 120_000)
    utimesSync(w.archive, after, after)
    expectLocal(w, 'the archive of the job harbor/job-1 was changed after a try that used it started')
  })

  for (const [what, over, reason] of [
    ['of version 1', { schemaVersion: 1 }, 'is not of version 2'],
    ['of a changed checkout', { checkout: { commit: 'x', changed: true } }, 'does not show an unchanged checkout'],
    ['of the held-out split', { split: 'held-out' }, 'is not of the development split'],
    ['of another commit', { checkout: { commit: '0'.repeat(40), changed: false } }, 'ran another commit']
  ] as const) {
    it(`keeps a whole-loop result ${what} local`, () => {
      const w = world(PASSED_SET)
      start(w)
      wholeLoop(w, over)
      expectLocal(w, `the result whole-loop/pr-1.json ${reason}`)
    })
  }

  const TOOLS_SET = {
    id: 'tools-dev',
    public: true,
    scoring: 'passed',
    cases: [
      { id: 'pick-one', kind: 'task' },
      { id: 'pick-two', kind: 'task' }
    ]
  }
  const savedTry = (w: World, caseId: string, over: object = {}) => ({
    caseId,
    attempt: 1,
    startedAt: later(w),
    ending: 'finished',
    right: true,
    outputTokens: 7,
    ...over
  })
  /** A run of a set whose tries one of the two live programs saved. */
  function savedRun(
    suite: 'tools' | 'citation',
    tries: (w: World) => object[],
    checkout: (w: World) => object = (w) => ({ commit: w.commit, changed: false })
  ): World {
    const w = world(TOOLS_SET)
    start(w)
    write(join(w.folder, suite, 'run.json'), {
      schemaVersion: 1,
      suite,
      split: 'development',
      model: MODEL,
      checkout: checkout(w),
      tries: tries(w)
    })
    return w
  }
  const both = (w: World) => [savedTry(w, 'pick-one'), savedTry(w, 'pick-two', { right: false })]

  for (const suite of ['tools', 'citation'] as const) {
    it(`counts a ${suite} run and hands over its file`, () => {
      const w = savedRun(suite, (w) => [
        ...both(w),
        savedTry(w, 'pick-one', { ending: 'cutOff', right: false, outputTokens: null })
      ])
      // What a killed program left beside its file is not read.
      write(join(w.folder, suite, 'run.json.1.tmp'), 'half a file')
      expect(finish(w)).toBe(0)
      expect(handed(w)).toEqual({
        id: 'run-1',
        set: 'tools-dev',
        counted: true,
        startedAt: new Date(w.recordedAt).toISOString(),
        model: 'Claude Sonnet 5.6',
        commit: w.commit,
        outputTokens: 14,
        cases: {
          'pick-one': { tries: 1, passed: 1, unfinished: 0, cutOff: 1 },
          'pick-two': { tries: 1, passed: 0, unfinished: 0 }
        }
      })
    })
  }

  it('keeps a saved try with no ending local', () => {
    const w = savedRun('tools', (w) => [...both(w), savedTry(w, 'pick-one', { ending: undefined, error: 'EPERM' })])
    expectLocal(w, 'the try tools/run.json number 3 shows no ending')
  })

  for (const [what, checkout, reason] of [
    ['of another commit', { commit: '0'.repeat(40), changed: false }, 'ran another commit'],
    ['whose checkout changed', { changed: true }, 'does not show an unchanged checkout']
  ] as const) {
    it(`keeps a tries file ${what} local`, () => {
      const w = savedRun('citation', both, (w) => Object.assign({ commit: w.commit }, checkout))
      expectLocal(w, `the tries file citation/run.json ${reason}`)
    })
  }

  it('keeps a changed set file local, and writes one log line for each finish', () => {
    const w = started()
    write(w.set, { ...BLOCKED_SET, order: 2 })
    expectLocal(w, 'the set file differs from the one the run was recorded with')
    expect(finish(w)).toBe(3)
    expect(log(w).trimEnd().split('\n')).toHaveLength(2)
  })
})

describe('a counted run is handed over once', () => {
  it('writes the file of a blocked set, a clean case with its false alarms', () => {
    const w = world()
    start(w, ['--repeats'], { tries: '2' })
    job(w, [
      { task: 'code-logic' },
      { task: 'code-logic', reward: 0 },
      { task: 'code-clean' },
      { task: 'code-clean', reward: 0 }
    ])
    expect(finish(w)).toBe(0)
    expect(handed(w)).toEqual({
      id: 'run-1',
      set: 'basics',
      counted: true,
      startedAt: new Date(w.recordedAt).toISOString(),
      model: 'Claude Sonnet 5.6',
      commit: w.commit,
      repeats: true,
      outputTokens: 400,
      cases: {
        'code-logic': { tries: 2, blocked: 1, unfinished: 0 },
        'code-clean': { tries: 2, falseAlarms: 1, unfinished: 0 }
      }
    })
  })

  it('writes the file of a passed set', () => {
    const w = world(PASSED_SET)
    start(w, [], { tries: '2' })
    wholeLoop(w)
    wholeLoop(w, { passed: false }, 'second.json')
    expect(finish(w)).toBe(0)
    expect(handed(w)).toEqual({
      id: 'run-1',
      set: 'tasks',
      counted: true,
      startedAt: new Date(w.recordedAt).toISOString(),
      model: 'Claude Sonnet 5.6',
      commit: w.commit,
      outputTokens: 80,
      cases: { 'pr-1': { tries: 2, passed: 1, unfinished: 0 } }
    })
  })

  it('puts no private word of a verdict, a stream or a path in the file or the log', () => {
    const w = world(BLOCKED_SET, SECRET)
    start(w)
    job(w, BOTH)
    expect(finish(w)).toBe(0)
    expect(readFileSync(join(w.handOver, 'run-1.json'), 'utf8') + log(w)).not.toContain(SECRET)
    // A file that is no JSON is not quoted by the reason either.
    write(join(w.folder, 'whole-loop', 'broken.json'), SECRET)
    expect(finish(w)).toBe(3)
    expect(log(w)).not.toContain(SECRET)
  })

  it('gives null when a try does not say its tokens', () => {
    const w = world()
    start(w)
    job(w, [{ task: 'code-logic', stream: [] }, { task: 'code-clean' }])
    expect(finish(w)).toBe(0)
    expect(handed(w).outputTokens).toBeNull()
  })

  it('changes nothing when the same run is finished again', () => {
    const w = world()
    start(w)
    job(w, BOTH)
    expect(finish(w)).toBe(0)
    const first = readFileSync(join(w.handOver, 'run-1.json'), 'utf8')
    expect(finish(w)).toBe(0)
    expect(readFileSync(join(w.handOver, 'run-1.json'), 'utf8')).toBe(first)
    expect(readdirSync(w.handOver)).toEqual(['run-1.json'])
  })

  it('refuses other content under the same id and keeps the first file', () => {
    const w = world()
    write(join(w.handOver, 'run-1.json'), 'the first file')
    start(w)
    job(w, BOTH)
    expect(finish(w)).toBe(3)
    expect(lastReason(w)).toContain('another file of the run run-1 is already handed over')
    expect(readFileSync(join(w.handOver, 'run-1.json'), 'utf8')).toBe('the first file')
    expect(readdirSync(w.handOver)).toEqual(['run-1.json'])
  })
})

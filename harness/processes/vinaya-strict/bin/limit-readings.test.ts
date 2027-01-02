/**
 * The limit readings of a task run: what is saved for each agent, where, and that no reading changes the run.
 * Every folder, clock and process here is a stand-in: nothing reaches the real runtime folder or a Codex program.
 */
import { describe, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import {
  type CodexProcess,
  LIMIT_REASONS,
  readCodexLimits,
  type StartCodex
} from '@harness/kernel/adapters/agents/subscription-limits'
import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { loadProcess } from '@harness/kernel/dev-process-socket/loader/load-process'
import { loopLogPathFor } from '@harness/kernel/log/client/loop-log'
import type { ActionRegistry } from '@harness/kernel/loops/runtimes/engine/run-process'
import { createRunControl, type SpawnedProcessLike, type SpawnFn } from '@attalabs/vinaya-engine'
import {
  classifyDeveloperOutput,
  classifyGateResult,
  classifyReviewerOutputs,
  dispatchReviewers,
  type TaskInput
} from '../executing/actions'
import { recordedHandoff } from '../tests/handoff-fakes'
import { PASSING_FORGE_GATES } from '../tests/round-fakes'
import {
  computerKey,
  createLimitReadings,
  LIMIT_READINGS_DIRNAME,
  type LimitReadingsOptions,
  liveLimitReadings,
  RUN_LIMIT_REASONS,
  type SavedLimitReading
} from './limit-readings'
import { type EngineRunOptions, runEngine } from './run-engine'

const MARK = 'MARKED-VALUE-7f3a'

const limitLine = (utilization = 0.42): string =>
  JSON.stringify({
    type: 'rate_limit_event',
    rate_limit_info: { status: 'allowed', rateLimitType: 'seven_day', utilization, resetsAt: 1_900_000_000 },
    session_id: 'session-1'
  })

interface FakeAgent extends SpawnedProcessLike {
  write: (chunk: string) => void
  close: (code: number | null) => void
  received: string
}

function fakeAgent(): FakeAgent {
  const out = new EventEmitter()
  const ends = new EventEmitter()
  const agent = {
    received: '',
    stdin: { write: () => {}, end: () => {} },
    stdout: { on: (event: string, listener: (chunk: string) => void) => void out.on(event, listener) },
    stderr: { on: () => {} },
    on: (event: string, listener: (value: unknown) => void) => void ends.on(event, listener),
    kill: () => {},
    write: (chunk: string) => void out.emit('data', chunk),
    close: (code: number | null) => void ends.emit('close', code)
  } as unknown as FakeAgent
  agent.stdout?.on('data', (chunk) => {
    agent.received += String(chunk)
  })
  return agent
}

const savedIn = (runtimeDir: string): SavedLimitReading[] => {
  const folder = join(runtimeDir, LIMIT_READINGS_DIRNAME)
  return readdirSync(folder).flatMap((name) =>
    readFileSync(join(folder, name), 'utf8')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as SavedLimitReading)
  )
}

/** Readings over stand-in agents, each launched under the seat and round it is given. */
function harness(extra: Partial<LimitReadingsOptions> = {}, runtimeDir = fixtureDir('limits-runtime-')) {
  const log: string[] = []
  const keyPath = join(fixtureDir('limits-home-'), 'limit-readings.key')
  const readings = createLimitReadings({
    options: { keyPath, clock: () => new Date('2030-01-02T03:04:05.000Z'), ...extra },
    runtimeDir,
    task: 12,
    run: 'run-a',
    log: (line) => log.push(line)
  })
  const launch = (seat = 'developer', round = 1): FakeAgent => {
    const agent = fakeAgent()
    const spawn: SpawnFn = () => agent
    readings.watch(spawn, () => ({ seat, round }))('agent', [], { cwd: '.', env: {} })
    return agent
  }
  return { readings, launch, log, keyPath, runtimeDir }
}

/** A Codex program that answers, or stays silent; `kill` is counted and ends it. */
function standInCodex(answers: boolean) {
  const programs: Array<{ killed: boolean }> = []
  const start: StartCodex = () => {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const events = new EventEmitter()
    const program = { killed: false }
    programs.push(program)
    let asked = ''
    stdin.on('data', (chunk) => {
      asked += String(chunk)
      if (!answers) return
      if (asked.includes('account/rateLimits/read')) {
        const rateLimits = { primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1_900_000_000 } }
        stdout.write(`${JSON.stringify({ id: 2, result: { rateLimits } })}\n`)
      } else stdout.write(`${JSON.stringify({ id: 1, result: {} })}\n`)
    })
    return {
      stdin,
      stdout,
      on: (event, listener) => events.on(event, listener),
      kill: () => {
        program.killed = true
        events.emit('close')
      }
    } satisfies CodexProcess
  }
  return { start, programs }
}

const until = async (condition: () => boolean): Promise<void> => {
  for (let tries = 0; !condition(); tries += 1) {
    if (tries > 500) throw new Error('the condition never held')
    await new Promise((done) => setTimeout(done, 2))
  }
}

const labelled = (saved: SavedLimitReading[]) =>
  saved.map(({ task, run, round, seat, moment, known }) => ({ task, run, round, seat, moment, known }))

describe('the limit lines of Claude Code (O1)', () => {
  const line = (seat: string, round: number) => ({
    task: 12,
    run: 'run-a',
    round,
    seat,
    moment: 'line' as const,
    known: true
  })

  test('two lines in one output, and a line in two pieces, are each saved once', () => {
    const { launch, runtimeDir } = harness()
    const agent = launch('developer', 2)
    const second = limitLine(0.5)
    agent.write(`${limitLine(0.1)}\nplain text\n${second.slice(0, 20)}`)
    agent.write(`${second.slice(20)}\n`)
    agent.close(0)
    const saved = savedIn(runtimeDir)
    expect(labelled(saved)).toEqual([line('developer', 2), line('developer', 2)])
    expect(saved.map((each) => each.known && each.reading.windows[0]?.usedPercent)).toEqual([10, 50])
  })

  test('a line after two megabytes of other text is saved, and the output is untouched', () => {
    const { launch, runtimeDir, log } = harness()
    const agent = launch('code-reviewer', 1)
    const long = 'x'.repeat(2 * 1024 * 1024)
    const output = `${long}\n${'short\n'.repeat(1000)}${limitLine()}\n`
    for (let at = 0; at < output.length; at += 65_536) agent.write(output.slice(at, at + 65_536))
    agent.close(0)
    expect(labelled(savedIn(runtimeDir))).toEqual([line('code-reviewer', 1)])
    expect(agent.received).toBe(output)
    expect(log).toEqual([])
  })

  test('an agent ended by a signal, its last line with no line break or arriving after the end', () => {
    const { readings, launch, runtimeDir } = harness()
    const stopped = launch('security', 3)
    stopped.write(limitLine())
    stopped.close(null)
    const late = launch('developer', 1)
    late.write(limitLine().slice(0, 30))
    late.close(null)
    late.write(limitLine().slice(30))
    readings.close()
    expect(labelled(savedIn(runtimeDir))).toEqual([line('security', 3), line('developer', 1)])
  })

  test('a line that only mentions limit lines is no reading and no failure', () => {
    const { launch, runtimeDir, log } = harness()
    const agent = launch()
    agent.write(`{"type":"assistant","text":"a rate_limit_event line"}\nthe rate_limit_event name\n${limitLine()}\n`)
    agent.close(0)
    expect(savedIn(runtimeDir)).toHaveLength(1)
    expect(log).toEqual([])
  })
})

describe('the question to Codex (O2)', () => {
  const codexOf = (start: StartCodex) => ({ codex: { start, ask: readCodexLimits } })

  test('it is asked at the start and at the end of an agent', async () => {
    const codex = standInCodex(true)
    const { launch, runtimeDir } = harness(codexOf(codex.start))
    const agent = launch('developer', 1)
    await until(() => codex.programs[0]?.killed === true)
    agent.close(0)
    await until(() => codex.programs[1]?.killed === true)
    const saved = savedIn(runtimeDir)
    expect(saved.map((each) => [each.moment, each.known])).toEqual([
      ['start', true],
      ['end', true]
    ])
  })

  test('agents start and end with no answer, share one question, and none is left running', async () => {
    const codex = standInCodex(false)
    const { readings, launch, runtimeDir, log } = harness(codexOf(codex.start))
    const first = launch('code-reviewer', 1)
    const second = launch('security', 1)
    let ended = false
    first.on('close', () => {
      ended = true
    })
    await until(() => codex.programs.length === 1)
    first.close(0)
    expect(ended).toBe(true)
    second.close(0)
    readings.close()
    expect(codex.programs).toEqual([{ killed: true }])
    const saved = savedIn(runtimeDir)
    expect(saved).toHaveLength(4)
    for (const each of saved) expect(each).toMatchObject({ known: false, reason: RUN_LIMIT_REASONS.stopped })
    expect(log).toEqual([`a limit reading failed: ${RUN_LIMIT_REASONS.stopped}`])
  })

  test('an agent that ends after the run closed its readings starts no program', async () => {
    const codex = standInCodex(true)
    const { readings, launch, runtimeDir } = harness(codexOf(codex.start))
    const agent = launch()
    await until(() => codex.programs[0]?.killed === true)
    readings.close()
    agent.close(null)
    await new Promise((done) => setTimeout(done, 5))
    expect(codex.programs).toHaveLength(1)
    expect(savedIn(runtimeDir).map((each) => [each.moment, each.known])).toEqual([
      ['start', true],
      ['end', false]
    ])
  })
})

describe('a reading that cannot be made or saved (O3)', () => {
  const output = `${limitLine()}\n{"type":"result"}\n`

  test('a folder that cannot be written leaves the agent as it was and says so once', () => {
    const blocked = join(fixtureDir('limits-blocked-'), 'a-file')
    writeFileSync(blocked, '')
    const { launch, log } = harness({}, blocked)
    const agent = launch()
    let exit: number | null | undefined
    agent.on('close', (code) => {
      exit = code
    })
    agent.write(output)
    agent.write(output)
    agent.close(3)
    expect([exit, agent.received]).toEqual([3, output + output])
    expect(log).toEqual([`a limit reading failed: ${RUN_LIMIT_REASONS.notSaved}`])
  })

  test('a broken line is saved as not known, with one log line without a percentage', () => {
    const { launch, runtimeDir, log } = harness()
    const agent = launch()
    agent.write(`${limitLine().slice(0, 60)}\n${limitLine().slice(0, 60)}\n`)
    agent.close(0)
    const saved = savedIn(runtimeDir)
    expect(saved).toHaveLength(2)
    expect(saved[0]).toMatchObject({ known: false, reason: LIMIT_REASONS.claudeNotJson })
    expect(log).toEqual([`a limit reading failed: ${LIMIT_REASONS.claudeNotJson}`])
    expect(log.join()).not.toMatch(/%|\d/)
  })

  test('a failed question is saved as not known with the reason of the reader', async () => {
    const { launch, runtimeDir, log } = harness({
      codex: {
        start: () => {
          throw new Error(MARK)
        },
        ask: readCodexLimits
      }
    })
    const agent = launch()
    await until(() => log.length > 0)
    agent.close(0)
    await until(() => savedIn(runtimeDir).length === 2)
    for (const each of savedIn(runtimeDir))
      expect(each).toMatchObject({ known: false, reason: LIMIT_REASONS.codexNotStarted })
    expect(log).toEqual([`a limit reading failed: ${LIMIT_REASONS.codexNotStarted}`])
  })

  test('a reader that throws while the agent writes reaches nothing', () => {
    const { launch, runtimeDir, log } = harness({
      readClaudeLine: () => {
        throw new Error(MARK)
      }
    })
    const agent = launch()
    expect(() => agent.write(output)).not.toThrow()
    agent.close(0)
    expect(agent.received).toBe(output)
    expect(savedIn(runtimeDir)[0]).toMatchObject({ known: false, reason: RUN_LIMIT_REASONS.notMade })
    expect(log.join()).not.toContain(MARK)
  })

  test('a question rejected after the agent has ended reaches nothing', async () => {
    const rejections: Array<(reason: Error) => void> = []
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    const { launch, runtimeDir, log } = harness({
      codex: {
        start: standInCodex(false).start,
        ask: () => new Promise((_, reject) => rejections.push(reject))
      }
    })
    const agent = launch()
    await until(() => rejections.length === 1)
    agent.close(0)
    rejections[0]!(new Error(MARK))
    await until(() => log.length > 0)
    await new Promise((done) => setTimeout(done, 5))
    process.off('unhandledRejection', onUnhandled)
    expect(unhandled).toEqual([])
    expect(log).toEqual([`a limit reading failed: ${RUN_LIMIT_REASONS.notMade}`])
    expect(savedIn(runtimeDir)).toHaveLength(2)
  })

  test('a key that is no key is a failed reading', () => {
    const { launch, runtimeDir, keyPath } = harness()
    writeFileSync(keyPath, 'cut')
    launch().write(output)
    expect(savedIn(runtimeDir)[0]).toMatchObject({ known: false, reason: RUN_LIMIT_REASONS.noKey })
  })
})

describe('where the readings are (O4)', () => {
  const mode = (path: string) => statSync(path).mode & 0o777

  test('the folder and the file are in the runtime folder, and only their owner reads them and the key', () => {
    const { launch, runtimeDir, keyPath } = harness()
    const folder = join(runtimeDir, LIMIT_READINGS_DIRNAME)
    mkdirSync(folder, { mode: 0o755 })
    launch().write(`${limitLine()}\n`)
    expect(mode(folder)).toBe(0o700)
    expect(readdirSync(folder)).toEqual(['12-run-a.jsonl'])
    expect(mode(join(folder, '12-run-a.jsonl'))).toBe(0o600)
    expect(mode(keyPath)).toBe(0o600)
  })

  test('runs that make the key together end with the same key', async () => {
    const home = fixtureDir('limits-key-')
    const keyPath = join(home, 'limit-readings.key')
    const script = join(home, 'make-key.ts')
    writeFileSync(
      script,
      `import { computerKey } from ${JSON.stringify(join(import.meta.dir, 'limit-readings.ts'))}\n` +
        `process.stdout.write(computerKey(${JSON.stringify(keyPath)}))\n`
    )
    const keys = await Promise.all(
      Array.from({ length: 4 }, () =>
        new Response(Bun.spawn([process.execPath, script], { cwd: repositoryRoot() }).stdout).text()
      )
    )
    expect(keys[0]).toMatch(/^[0-9a-f]{64}$/)
    expect(new Set([...keys, computerKey(keyPath)]).size).toBe(1)
    expect(readdirSync(home).sort()).toEqual(['limit-readings.key', 'make-key.ts'])
  })
})

describe('the options of a live run (O2)', () => {
  test('the question is there for Codex and not for Claude Code, and building them starts no program', () => {
    const home = fixtureDir('limits-live-')
    expect(liveLimitReadings('codex', home).codex?.ask).toBe(readCodexLimits)
    expect(liveLimitReadings('claude', home)).toEqual({ keyPath: join(home, 'limit-readings.key') })
    expect(readdirSync(home)).toEqual([])
  })

  test('the live run is given them', () => {
    const source = readFileSync(join(import.meta.dir, 'run-engine.ts'), 'utf8')
    const live = source.slice(
      source.indexOf('async function runLive('),
      source.indexOf('interface ShadowEngineRunOptions')
    )
    expect(live).toContain('limitReadings: liveLimitReadings(args.agent),')
  })
})

// --- the Engine itself ---------------------------------------------------------

const loaded = loadProcess(resolve(import.meta.dir, '..'), { flow: 'v1' })
// A function, not a constant: this file lists only the temporary folders it makes, never the repository's.
const repositoryRoot = (): string => resolve(import.meta.dir, '../../../..')

const review = (role: string) =>
  JSON.stringify({
    reviewResult: {
      schemaVersion: 1,
      role,
      status: 'completed',
      headSha: 'abc',
      manifestDigest: 'd',
      summary: 'fine',
      findings: [],
      objectiveResults: []
    }
  })

const AGENT_LINES: Record<string, string[]> = {
  developer: ['{"type":"result"}'],
  'code-reviewer': [review('code-reviewer')],
  'security-reviewer': [review('security-reviewer')]
}

/** Stands in for a recorder: every member is callable, and every call is kept. */
function standInRecorder(calls: unknown[]): never {
  const member: unknown = new Proxy(() => {}, {
    get: (_target, name) => (name === 'then' || name === 'toJSON' ? undefined : member),
    apply: (_target, _this, args) => {
      calls.push(args)
      return member
    }
  })
  return member as never
}

function engineRun(agent: 'claude' | 'codex', extraLines: string[] = []) {
  const runtimeDir = fixtureDir('limits-engine-')
  const control = createRunControl()
  /** What the run gave the Log, and what it gave the code host. */
  const toLog: unknown[] = []
  const handoff = recordedHandoff()
  const actions: ActionRegistry = Object.fromEntries(
    [
      'vinaya.prepare-run',
      'vinaya.reconcile-external-state',
      'vinaya.prepare-sources',
      'vinaya.choose-start',
      'vinaya.validate-developer-output',
      'vinaya.classify-developer-output',
      'harness.run-gates',
      ...Object.keys(PASSING_FORGE_GATES),
      'vinaya.assess-gate',
      'vinaya.classify-gate-result',
      'vinaya.run-security-scan',
      'vinaya.dispatch-reviewers',
      'vinaya.validate-reviewer-outputs',
      'vinaya.classify-reviewer-outputs',
      'vinaya.assess-round',
      'vinaya.build-revision-handoff',
      'vinaya.run-live-checks',
      'vinaya.classify-live-result',
      'harness.publish'
    ].map((name) => [
      name,
      async (context) => {
        if (name === 'vinaya.classify-gate-result') return classifyGateResult(context)
        if (name === 'vinaya.classify-developer-output') return classifyDeveloperOutput(context)
        if (name === 'vinaya.classify-reviewer-outputs') return classifyReviewerOutputs(context)
        if (name === 'vinaya.dispatch-reviewers') return dispatchReviewers()
        return { exitCode: 0 }
      }
    ])
  )
  const options: EngineRunOptions = {
    args: { task: 7, agent, dryRun: false },
    process: loaded,
    repoRoot: repositoryRoot(),
    runtimeDir,
    loopId: 'loop-under-test',
    taskInput: {
      inputVersions: () => ({ briefHash: null, objectivesVersion: null, rulingOrdinal: 0, policyDigest: 'test' })
    } as unknown as TaskInput,
    handoffDeps: handoff.deps,
    actions,
    heldPullRequestConflicts: async () => false,
    sink: { log: (event: unknown) => void toLog.push(event), drain: async () => {} },
    turnRecorder: standInRecorder(toLog),
    startHost: async () => ({ close: async () => {} }),
    devToolsContext: {} as never,
    control,
    out: () => {},
    spawnFn: (_command, args, spawnOptions) => {
      const settings = args[args.indexOf('--settings') + 1] ?? ''
      const role =
        agent === 'codex' ? basename(spawnOptions?.env?.CODEX_HOME ?? '') : (settings.split('/').at(-2) ?? '')
      const child = fakeAgent()
      child.stdin!.end = () => {
        setTimeout(() => {
          for (const line of [...extraLines, ...(AGENT_LINES[role] ?? [])]) child.write(`${line}\n`)
          child.close(0)
        }, 0)
      }
      return child
    }
  }
  const run = async () => {
    // A Codex launch copies the person's login into the agent's folder: this one is made up.
    const login = fixtureDir('limits-codex-login-')
    writeFileSync(join(login, 'auth.json'), '{}')
    const saved = process.env.CODEX_HOME
    process.env.CODEX_HOME = login
    const result = await runEngine(options).finally(() => {
      if (saved === undefined) delete process.env.CODEX_HOME
      else process.env.CODEX_HOME = saved
    })
    const log = readFileSync(loopLogPathFor(null, 7, runtimeDir), 'utf8')
    return {
      exitCode: result.exitCode,
      outcome: result.outcome?.reason,
      failures: log.split('\n').filter((line) => line.includes('a limit reading failed'))
    }
  }
  return { options, run, runtimeDir, outside: () => JSON.stringify([toLog, handoff.logged, handoff.calls]) }
}

describe('a run of the Engine (O1, O2, O3, O4)', () => {
  const seats = ['code-reviewer', 'developer', 'security']
  const seatsOf = (saved: SavedLimitReading[]) => [...new Set(saved.map((each) => each.seat))].sort()
  const keyPath = () => join(fixtureDir('limits-engine-home-'), 'limit-readings.key')

  test('a run given no readings saves none', async () => {
    const engine = engineRun('claude', [limitLine()])
    await engine.run()
    expect(readdirSync(engine.runtimeDir)).not.toContain(LIMIT_READINGS_DIRNAME)
  })

  for (const agent of ['claude', 'codex'] as const) {
    const lines = agent === 'claude' ? [limitLine()] : []
    const reading = (start: StartCodex): LimitReadingsOptions => ({
      keyPath: keyPath(),
      ...(agent === 'codex' ? { codex: { start, ask: readCodexLimits } } : {})
    })

    test(`${agent}: every seat leaves a reading with its task, run, round and seat, and none leaves the computer`, async () => {
      const engine = engineRun(agent, lines)
      engine.options.limitReadings = reading(standInCodex(true).start)
      const result = await engine.run()
      expect(result.failures.filter((line) => !line.includes(RUN_LIMIT_REASONS.stopped))).toEqual([])
      const saved = savedIn(engine.runtimeDir)
      expect(seatsOf(saved)).toEqual(seats)
      for (const each of saved) expect(each).toMatchObject({ task: 7, run: 'loop-under-test', round: 1 })
      expect(saved.some((each) => each.known)).toBe(true)
      expect(engine.outside()).not.toMatch(/usedPercent|rate_limit|seven_day|five_hour/)
    })

    test(`${agent}: a failed reading leaves one line in the log of the run and the same result`, async () => {
      // A limit line of a shape the reader does not know: the run itself reads it as one more line.
      const lines = agent === 'claude' ? ['{"type":"rate_limit_event"}'] : []
      const without = await engineRun(agent, lines).run()
      const engine = engineRun(agent, lines)
      engine.options.limitReadings = reading(() => {
        throw new Error(MARK)
      })
      const result = await engine.run()
      expect([result.exitCode, result.outcome]).toEqual([without.exitCode, without.outcome])
      expect(result.failures).toHaveLength(1)
      expect(result.failures[0]).not.toContain(MARK)
    })
  }

  test('codex: a question open when the run ends is stopped and saved as not known', async () => {
    const codex = standInCodex(false)
    const engine = engineRun('codex')
    engine.options.limitReadings = { keyPath: keyPath(), codex: { start: codex.start, ask: readCodexLimits } }
    const result = await engine.run()
    expect(result.failures).toHaveLength(1)
    expect(codex.programs).toEqual([{ killed: true }])
    const saved = savedIn(engine.runtimeDir)
    expect(saved).toHaveLength(6)
    for (const each of saved) expect(each).toMatchObject({ known: false, reason: RUN_LIMIT_REASONS.stopped })
  })
})

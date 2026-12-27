import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E, SPAN_NAMES as S } from '@attalabs/vinaya-log-sdk/catalogue'
import type { OtelRecord } from '@attalabs/vinaya-log-sdk/reader'
import { type ExamKey, parseKey, replayFindings, scoreReplay, zonedTime } from './exam'
import { freezeSet, scoreSet } from './exam-run'
import { stretchesOf } from '../statistics/summary'

/** An invented set: five runs on one day, `hour` counted from its first midnight in UTC. */
const DAY = Date.parse('2026-01-05T00:00:00.000Z')
const ns = (hour: number): string => String(BigInt(DAY + hour * 3_600_000) * 1_000_000n)

function record(
  run: number,
  hour: number,
  name: string,
  attributes: OtelRecord['attributes'] = {},
  extra: Partial<OtelRecord> = {}
): OtelRecord {
  return {
    kind: 'event',
    traceId: `trace-${run}`,
    spanId: `span-${run}`,
    parentSpanId: null,
    name,
    startTime: null,
    time: ns(hour),
    attributes,
    resource: {},
    seq: null,
    writerId: 'writer',
    eventId: `${run}-${hour}-${name}`,
    provenance: 'governed',
    source: 'invented',
    ...extra
  }
}

const started = (run: number): OtelRecord =>
  record(
    run,
    1,
    E.runStarted,
    { [A.runId]: `run-${run}`, [A.workRef]: `task-${run}`, [A.runRounds]: run === 5 ? 9 : 1 },
    { kind: 'started' }
  )

const notPassed = (run: number, hour: number, check: string): OtelRecord =>
  record(run, hour, E.checkNotPassed, { [A.checkName]: check, [A.result]: 'fail' })

const paused = (run: number, hour: number): OtelRecord =>
  record(
    run,
    hour,
    E.pauseStarted,
    { [A.pauseWhy]: 'gate', [A.pauseCause]: 'red-check' },
    { kind: 'started', spanId: `pause-${run}` }
  )

/** Run 5 reaches nine rounds, so its task is over the round threshold once the run has ended. */
const ended = (run: number): OtelRecord =>
  record(
    run,
    2,
    S.run,
    { [A.runId]: `run-${run}`, [A.workRef]: `task-${run}`, [A.runRounds]: run === 5 ? 9 : 1 },
    { kind: 'span', startTime: ns(1) }
  )

const RUNS: OtelRecord[][] = [
  // `lint` reaches the threshold of three at hour 14, `types` (which no problem expects) at hour 3.
  [started(1), notPassed(1, 3, 'lint'), notPassed(1, 3.1, 'types'), notPassed(1, 3.2, 'types'), ended(1)],
  [started(2), notPassed(2, 8, 'lint'), notPassed(2, 3.3, 'types'), paused(2, 4), ended(2)],
  [started(3), notPassed(3, 14, 'lint'), paused(3, 9), ended(3)],
  [started(4), paused(4, 20), ended(4)],
  [started(5), ended(5)]
]

const problem = (id: string, tasks: string[], candidateFindings: string[], extra: object = {}) => ({
  id,
  from: '2026-01-05 03:00',
  timezone: 'Europe/Madrid',
  tasks,
  candidateFindings,
  ...extra
})

const LINT = 'check-not-passing:lint'
const PAUSE = 'pause:gate:red-check'

const KEY: ExamKey = {
  problems: [
    problem('lint-fails', ['task-1'], [LINT, PAUSE], { causeFindings: [LINT] }),
    problem('stuck', ['task-4'], [PAUSE], { causeFindings: ['pause:gate:other'] }),
    problem('unseen', ['task-1'], [PAUSE]),
    problem('slow', ['task-5'], ['task-over-threshold:task-5'])
  ]
}

describe('the score of a replay', () => {
  const score = scoreReplay(RUNS, KEY)
  const of = (id: string) => score.problems.find((p) => p.id === id)

  test('one problem is caught, one vague and one missed, each noticed one with its delay in hours', () => {
    // 03:00 in Madrid is 02:00 UTC. The third `lint` failure is at 14:00 and the third pause at 20:00, so the first
    // moments that hold them are 18:00 and, after the 20:00 pause, midnight.
    expect(of('lint-fails')).toEqual({
      id: 'lint-fails',
      result: 'caught',
      causeNamed: true,
      delayHours: 16,
      noticedBy: [LINT]
    })
    expect(of('stuck')).toMatchObject({ result: 'vague', delayHours: 22, noticedBy: [PAUSE] })
    expect(of('unseen')).toMatchObject({ result: 'missed', delayHours: null, noticedBy: [] })
    expect(score.counts).toMatchObject({ problems: 4, noticed: 2, caught: 1, vague: 1, missed: 2, causeNamed: 1 })
  })

  test('the findings no problem expects are counted', () => {
    expect(score.unexpectedFindings).toEqual(['check-not-passing:types', 'stop-time:red-check'])
    expect(score.counts.unexpectedFindings).toBe(2)
  })

  test('a cause is named only by a noticing finding the key lists for it', () => {
    expect(of('stuck')?.causeNamed).toBe(false)
    const { causeFindings: _, ...without } = KEY.problems[0] as ExamKey['problems'][number]
    expect(scoreReplay(RUNS, { problems: [without] }).problems[0]?.causeNamed).toBe(false)
  })

  test('a slow-task finding notices nothing', () => {
    const last = replayFindings(RUNS, [DAY + 24 * 3_600_000])[0]
    expect(last?.findings.find((f) => f.key === 'task-over-threshold:task-5')?.tasks).toEqual(['task-5'])
    expect(of('slow')).toMatchObject({ result: 'missed', noticedBy: [] })
  })

  test('a record written after a moment changes nothing at that moment', () => {
    const moments = [6, 12].map((hour) => DAY + hour * 3_600_000)
    const later = [...RUNS, [started(6), notPassed(6, 12.5, 'lint')]].map((run, i) =>
      i === 0 ? [...run, notPassed(1, 13, 'lint'), notPassed(1, 13.5, 'lint')] : run
    )
    // The sixth run starts early, so only what it wrote later may differ.
    const before = replayFindings([...RUNS, [started(6)]], moments)
    expect(replayFindings(later, moments)).toEqual(before)
    expect(before[1]?.findings.some((f) => f.key === LINT)).toBe(false)
  })

  test('tool calls and step starts are left out of a replay', () => {
    const noisy = RUNS.map((run, i) => [
      ...run,
      record(i + 1, 40, `${S.step} Bash`, {}, { kind: 'span', startTime: ns(39) }),
      record(i + 1, 40, E.stepStarted, {}, { kind: 'started' })
    ])
    expect(scoreReplay(noisy, KEY)).toEqual(score)
  })

  test('a start time is read in its own time zone, summer time included', () => {
    expect(zonedTime('2026-07-05T03:00', 'Europe/Madrid')).toBe(Date.parse('2026-07-05T01:00:00Z'))
    expect(zonedTime('2026-01-05 03:00:30', 'America/New_York')).toBe(Date.parse('2026-01-05T08:00:30Z'))
    expect(zonedTime('2026-02-30 03:00', 'UTC')).toBeNull()
    expect(zonedTime('2026-01-05 03:00', 'Nowhere/City')).toBeNull()
  })
})

describe('a replay keeps the stretches of the whole records', () => {
  const alive = (hour: number) => record(1, hour, E.alive)
  const step = (hour: number) => record(1, hour, E.stepStarted, {}, { kind: 'started' })
  const call = (hour: number) => record(1, hour, `${S.step} Bash`, {}, { kind: 'span', startTime: ns(hour) })
  /** Signs of life at 01:06 and 01:18; between them, twelve minutes, only what a replay leaves out. */
  const base = [started(1), alive(1.1), alive(1.3)]
  const busy = [...base, step(1.14), call(1.18), step(1.22), call(1.26)]
  const at = (run: OtelRecord[], hour: number) => replayFindings([run], [DAY + hour * 3_600_000])[0]?.findings ?? []
  const stood = (run: OtelRecord[], hour: number) => at(run, hour).find((f) => f.kind === 'stood-still')

  test('a run at work that wrote only step starts and tool calls gives no stretch and no finding', () => {
    expect(stretchesOf(busy)).toEqual({ known: true, value: [] })
    expect(stood(busy, 6)).toBeUndefined()
  })

  test('the same run without them gives both', () => {
    const found = stretchesOf(base)
    expect(found.known && found.value.length).toBe(1)
    expect(stood(base, 6)).toMatchObject({ key: 'stood-still:alone', count: 1, loss: { knownMinutes: 12 } })
  })

  test('a step written after a moment does not count at that moment', () => {
    const later = [started(1), alive(1.1), alive(5.9), step(6.05), step(6.2), call(5.95)]
    const before = [started(1), alive(1.1), alive(5.9), call(5.95)]
    expect(at(later, 6)).toEqual(at(before, 6))
    expect(stood(later, 6)).toBeDefined()
    // A step inside the silence, written after the moment, leaves the stretch as it was at the moment.
    const gap = [started(1), alive(1.1), step(7), alive(8)]
    expect(stood([...gap, alive(5)], 6)?.loss?.knownMinutes).toBeCloseTo(234, 5)
  })
})

describe('a frozen set', () => {
  const folders: string[] = []
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
  })

  /** A folder of records and a key file holding private fields. */
  function input(problems: readonly object[] = KEY.problems) {
    const root = mkdtempSync(join(tmpdir(), 'exam-'))
    folders.push(root)
    const records = join(root, 'input')
    mkdirSync(records)
    RUNS.forEach((run, i) => {
      writeFileSync(join(records, `run-${i + 1}.json`), JSON.stringify(run))
    })
    const key = join(records, 'key.json')
    const withPrivate = problems.map((p) => ({ ...p, title: 'PRIVATE words' }))
    writeFileSync(key, JSON.stringify({ problems: withPrivate, notes: 'PRIVATE notes' }))
    return { root, records, key }
  }

  function frozen() {
    const from = input()
    const out = join(from.root, 'set')
    return { ...from, out, ...freezeSet({ records: from.records, key: from.key, out }) }
  }

  test('the same input frozen twice gives one fingerprint, and its score names it and the commit', () => {
    const first = frozen()
    const second = join(first.root, 'again')
    expect(freezeSet({ records: first.records, key: first.key, out: second }).fingerprint).toBe(first.fingerprint)
    expect(first.runs).toBe(5)

    const out = join(first.root, 'score.json')
    const score = scoreSet({ set: first.out, out })
    expect(score.fingerprint).toBe(first.fingerprint)
    expect(score.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual(score)
    expect(scoreSet({ set: second, out: join(first.root, 'other.json') })).toEqual(score)
  })

  test('a private field of the key is not in the set', () => {
    const { out } = frozen()
    const kept = readFileSync(join(out, 'key.json'), 'utf8')
    expect(kept).not.toContain('PRIVATE')
    expect(parseKey(kept, 'key.json')).toEqual(KEY)
    expect(existsSync(join(out, 'records', 'key.json'))).toBe(false)
  })

  test('a changed byte and an added file are each refused by name, and nothing is scored', () => {
    const changed = frozen()
    appendFileSync(join(changed.out, 'records', 'run-3.json'), ' ')
    const out = join(changed.root, 'score.json')
    expect(() => scoreSet({ set: changed.out, out })).toThrow('records/run-3.json does not match its digest')
    expect(existsSync(out)).toBe(false)

    const added = frozen()
    writeFileSync(join(added.out, 'records', 'run-9.json'), '[]')
    expect(() => scoreSet({ set: added.out, out: join(added.root, 'score.json') })).toThrow('records/run-9.json')
  })

  test.each([
    ['tasks', 'problem stuck names no task'],
    ['from', 'problem stuck names no start time']
  ])('a key without %s is refused by name', (missing, message) => {
    const { root, records, key } = input([{ ...KEY.problems[1], [missing]: undefined }])
    const out = join(root, 'set')
    expect(() => freezeSet({ records, key, out })).toThrow(message)
    expect(existsSync(out)).toBe(false)
  })

  test('a target inside a Git working tree is refused', () => {
    const { root, records, key, out } = frozen()
    const tree = join(root, 'tree')
    mkdirSync(join(tree, '.git'), { recursive: true })
    const inside = join(tree, 'deeper', 'set')
    expect(() => freezeSet({ records, key, out: inside })).toThrow('inside the Git working tree')
    expect(() => scoreSet({ set: out, out: join(tree, 'score.json') })).toThrow('inside the Git working tree')
    expect(existsSync(join(tree, 'deeper'))).toBe(false)
    expect(existsSync(join(tree, 'score.json'))).toBe(false)
  })

  test('the start file freezes and scores, and exits 1 on a refusal', () => {
    const { root, records, key } = input()
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [join(import.meta.dir, 'exam-run.ts'), ...args], { encoding: 'utf8' })
    const set = join(root, 'set')
    expect(run('freeze', '--records', records, '--key', key, '--out', set).status).toBe(0)
    const scored = run('score', '--set', set, '--out', join(root, 'score.json'))
    expect(JSON.parse(scored.stdout).counts.caught).toBe(1)
    const again = run('freeze', '--records', records, '--key', key, '--out', set)
    expect(again.status).toBe(1)
    expect(again.stderr).toContain('already exists')
  })
})

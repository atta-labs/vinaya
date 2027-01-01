import { afterAll, describe, expect, setSystemTime, test } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from '@attalabs/vinaya-log-sdk/writer'
import { traceIdFor } from '@attalabs/vinaya-log-sdk/ids'
import { collectSummaries, readRunRecords } from './collect'
import { createStatisticsStore } from './store'
import type { RunSummary } from './summary'
import {
  ACTIVE_MS,
  asyncGh,
  decideSweep,
  ghSweepForge,
  type OpenRun,
  newerRun,
  openRunOf,
  QUIET_MS,
  type SweepForge,
  sweepOpenRuns
} from './sweep'

const root = mkdtempSync(join(tmpdir(), 'statistics-sweep-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const NOW = Date.parse('2026-12-08T00:00:00Z')
const DAY = 24 * 60 * 60 * 1000

const run = (over: Partial<OpenRun> = {}): OpenRun => ({
  runId: 'r1',
  workRef: '2587',
  lastAt: NOW - 2 * DAY,
  pullRequest: null,
  pullRequestState: null,
  paused: false,
  exited: true,
  ...over
})

/** A forge that reads every Issue open unless told otherwise; `unread` makes every read fail. */
const forge = (
  pr: Record<number, 'open' | 'merged' | 'closed'> = {},
  issues: Record<string, 'open' | 'closed'> = {},
  unread = false
) =>
  ({
    pullRequest: (n: number) => (unread ? null : (pr[n] ?? 'open')),
    issue: (ref: string) => (unread ? null : (issues[ref] ?? 'open'))
  }) satisfies SweepForge

describe('the sweep rules', () => {
  test('a pull request the run recorded merged closes it ready, even paused', async () => {
    expect(
      await decideSweep(run({ pullRequestState: 'merged', paused: true }), { newer: null, forge: forge(), now: NOW })
    ).toEqual({ close: true, outcome: 'ready', rule: 'pull request merged' })
  })

  test('the forge is asked when the run recorded its pull request open', async () => {
    const decision = await decideSweep(run({ pullRequest: 2603, pullRequestState: 'open', paused: true }), {
      newer: null,
      forge: forge({ 2603: 'merged' }),
      now: NOW
    })
    expect(decision).toEqual({ close: true, outcome: 'ready', rule: 'pull request merged' })
    const closed = await decideSweep(run({ pullRequest: 2603 }), {
      newer: null,
      forge: forge({ 2603: 'closed' }),
      now: NOW
    })
    expect(closed).toEqual({ close: true, outcome: 'stopped', rule: 'pull request closed' })
  })

  test('a later run of the same work closes a paused run as continued', async () => {
    expect(await decideSweep(run({ paused: true }), { newer: 'r2', forge: forge(), now: NOW })).toEqual({
      close: true,
      outcome: 'stopped',
      rule: 'continued as run r2'
    })
  })

  test('a closed Issue closes the run stopped', async () => {
    expect(
      await decideSweep(run({ paused: true }), { newer: null, forge: forge({}, { 2587: 'closed' }), now: NOW })
    ).toEqual({ close: true, outcome: 'stopped', rule: 'issue closed' })
  })

  test('a paused run waiting for a ruling stays open, however long', async () => {
    const decision = await decideSweep(run({ paused: true, lastAt: NOW - 30 * DAY }), {
      newer: null,
      forge: forge(),
      now: NOW
    })
    expect(decision).toEqual({ close: false, why: 'paused, waiting for a ruling' })
  })

  test('an exited run quiet for seven days closes stopped; quiet less stays', async () => {
    expect(await decideSweep(run({ lastAt: NOW - QUIET_MS }), { newer: null, forge: forge(), now: NOW })).toEqual({
      close: true,
      outcome: 'stopped',
      rule: 'quiet for seven days after it exited'
    })
    expect(
      (await decideSweep(run({ lastAt: NOW - QUIET_MS + 1 }), { newer: null, forge: forge(), now: NOW })).close
    ).toBe(false)
  })

  test('a forge that cannot be read leaves the run open, never closed by a later rule', async () => {
    const quiet = { newer: null, forge: forge({}, {}, true), now: NOW }
    expect(
      await decideSweep(run({ pullRequest: 2244, pullRequestState: 'open', lastAt: NOW - QUIET_MS }), quiet)
    ).toEqual({
      close: false,
      why: 'its pull request could not be read from the forge'
    })
    expect(await decideSweep(run({ lastAt: NOW - QUIET_MS }), quiet)).toEqual({
      close: false,
      why: 'its Issue could not be read from the forge'
    })
  })

  test('a run active in the last hour closes only when a new run of its task starts in its place', async () => {
    const recent = run({ paused: true, lastAt: NOW - 60_000 })
    expect(await decideSweep(recent, { newer: 'r2', forge: forge(), now: NOW, replacing: true })).toEqual({
      close: true,
      outcome: 'stopped',
      rule: 'continued as run r2'
    })
  })

  test('a run active in the last hour is never closed, whatever else holds', async () => {
    const decision = await decideSweep(run({ pullRequestState: 'merged', lastAt: NOW - ACTIVE_MS + 1 }), {
      newer: 'r2',
      forge: forge(),
      now: NOW
    })
    expect(decision).toEqual({ close: false, why: 'active in the last hour' })
  })
})

describe('sweeping a local copy', () => {
  /** A runtime folder whose local copy holds runs written through the real Log handle. */
  function place() {
    const runtimeDir = mkdtempSync(join(root, 'runtime-'))
    const open = (runId: string) =>
      connect({ runId, repository: 'acme/widgets', repoRoot: '/nonexistent-sweep-root', runtimeDir })
    const folder = () => {
      const logs = join(runtimeDir, 'logs')
      return join(logs, readdirSync(logs)[0] as string)
    }
    return { open, folder, storeDir: join(runtimeDir, 'statistics') }
  }

  test('closes a run replaced by a later one, writes once, and leaves a paused one', async () => {
    const p = place()
    const t = (days: number) => new Date(NOW - days * DAY)
    const old = p.open('old-run')
    old.run.started({ process: 'vinaya', work: { ref: '7' }, startTime: t(5) })
    old.round.started({ number: 2, startTime: t(5) })
    old.run.paused({ round: 2, why: 'round_limit', startTime: t(4) })
    old.run.exited({ kind: 'paused' })
    await old.shutdown()
    const later = p.open('later-run')
    later.run.started({ process: 'vinaya', work: { ref: '7' }, startTime: t(3) })
    later.run.ended({ outcome: 'ready', endTime: t(3) })
    await later.shutdown()
    const waiting = p.open('waiting-run')
    waiting.run.started({ process: 'vinaya', work: { ref: '8' }, startTime: t(5) })
    waiting.run.paused({ why: 'escalation', startTime: t(4) })
    waiting.run.exited({ kind: 'paused' })
    await waiting.shutdown()

    await collectSummaries({ folder: p.folder(), storeDir: p.storeDir })
    const options = {
      storeDir: p.storeDir,
      folder: p.folder(),
      forge: forge(),
      open: (runId: string) => p.open(runId),
      // The exits are stamped with the real clock: the sweep runs two days later.
      now: () => Date.now() + 2 * DAY
    }
    const report = await sweepOpenRuns(options)
    expect(report.failed).toEqual([])
    expect(report.closed).toEqual([
      { runId: 'old-run', workRef: '7', outcome: 'stopped', rule: 'continued as run later-run' }
    ])
    expect(report.left).toEqual([{ runId: 'waiting-run', why: 'paused, waiting for a ruling' }])

    await collectSummaries({ folder: p.folder(), storeDir: p.storeDir })
    const summary = await createStatisticsStore(p.storeDir).get(traceIdFor('old-run'))
    expect(summary?.finished).toBe(true)
    expect(summary?.outcome).toEqual({ known: true, value: 'stopped' })
    expect(summary?.sweptBecause).toBe('continued as run later-run')
    const real = await createStatisticsStore(p.storeDir).get(traceIdFor('later-run'))
    expect(real?.sweptBecause).toBeUndefined()
    expect(summary?.pauses).toBe(1)
    expect(summary?.waitedMs.known).toBe(true)

    // A second sweep finds the run ended and writes nothing more.
    const again = await sweepOpenRuns(options)
    expect(again.closed).toEqual([])
  })

  test('at task start only the earlier runs of that work close, continued as the current run', async () => {
    const p = place()
    for (const [runId, ref] of [
      ['first', '9'],
      ['other', '10']
    ] as const) {
      const h = p.open(runId)
      h.run.started({ process: 'vinaya', work: { ref }, startTime: new Date(NOW - 2 * DAY) })
      h.run.paused({ why: 'escalation', startTime: new Date(NOW - 2 * DAY) })
      h.run.exited({ kind: 'paused' })
      await h.shutdown()
    }
    await collectSummaries({ folder: p.folder(), storeDir: p.storeDir })
    const report = await sweepOpenRuns({
      storeDir: p.storeDir,
      folder: p.folder(),
      forge: forge(),
      open: (runId: string) => p.open(runId),
      now: () => Date.now() + 2 * DAY,
      only: { workRef: '9', current: 'second' }
    })
    expect(report.closed).toEqual([
      { runId: 'first', workRef: '9', outcome: 'stopped', rule: 'continued as run second' }
    ])
    expect(report.left).toEqual([])
  })

  test('the spared run is never closed, even when a rule would close it', async () => {
    const p = place()
    for (const runId of ['mine', 'theirs']) {
      const h = p.open(runId)
      h.run.started({
        process: 'vinaya',
        work: { ref: runId === 'mine' ? '9' : '10' },
        startTime: new Date(NOW - 2 * DAY)
      })
      h.run.paused({ why: 'escalation', startTime: new Date(NOW - 2 * DAY) })
      h.run.exited({ kind: 'paused' })
      await h.shutdown()
    }
    await collectSummaries({ folder: p.folder(), storeDir: p.storeDir })
    const report = await sweepOpenRuns({
      storeDir: p.storeDir,
      folder: p.folder(),
      forge: forge({}, { '9': 'closed', '10': 'closed' }),
      open: (runId: string) => p.open(runId),
      now: () => Date.now() + 2 * DAY,
      spare: 'mine'
    })
    expect(report.closed.map((c) => c.runId)).toEqual(['theirs'])
  })
})

describe('the sweep forge and tracker', () => {
  test('reads pull requests through gh and task states through the tracker', async () => {
    const calls: string[][] = []
    const tasks: string[] = []
    const gh = (args: readonly string[]) => {
      calls.push([...args])
      return '{"state":"MERGED"}'
    }
    const f = ghSweepForge(gh, 'acme/widgets', async (number) => {
      tasks.push(number)
      return { state: number === '34' ? 'closed' : 'open' }
    })
    expect(await f.pullRequest(12)).toBe('merged')
    expect(await f.issue('#034')).toBe('closed')
    expect(await f.issue('35')).toBe('open')
    expect(await f.issue('feature/x')).toBeNull()
    expect(tasks).toEqual(['34', '35'])
    expect(calls).toEqual([['pr', 'view', '12', '--repo', 'acme/widgets', '--json', 'state']])
    expect(await ghSweepForge(() => undefined, 'acme/widgets').pullRequest(1)).toBeNull()
  })

  test('leaves a run open on a rejected tracker read, then closes it when a later read reports closed', async () => {
    let available = false
    const forge = ghSweepForge(
      () => undefined,
      'acme/widgets',
      async () => {
        if (!available) throw new Error('tracker unavailable')
        return { state: 'closed' }
      }
    )
    const open = run({ lastAt: NOW - 8 * DAY })
    const context = { newer: null, forge, now: NOW }
    expect(await decideSweep(open, context)).toEqual({
      close: false,
      why: 'its Issue could not be read from the forge'
    })
    available = true
    expect(await decideSweep(open, context)).toEqual({ close: true, outcome: 'stopped', rule: 'issue closed' })
  })

  test('cancels a hanging tracker read and leaves the run open', async () => {
    let signal: AbortSignal | undefined
    const forge = ghSweepForge(
      () => undefined,
      'acme/widgets',
      async (_number, abort) => {
        signal = abort
        return new Promise(() => {})
      },
      20
    )
    expect(await decideSweep(run({ lastAt: NOW - 8 * DAY }), { newer: null, forge, now: NOW })).toEqual({
      close: false,
      why: 'its Issue could not be read from the forge'
    })
    expect(signal?.aborted).toBe(true)
  })
})

describe('the open run its records describe', () => {
  test('its last record leaves out a writer that wrote only forge facts', () => {
    const traceId = traceIdFor('run-x')
    const record = (name: string, kind: 'started' | 'event', seconds: number, writerId: string) =>
      ({
        kind,
        traceId,
        spanId: 'a'.repeat(16),
        parentSpanId: null,
        name,
        startTime: null,
        time: (BigInt(seconds) * 1_000_000_000n).toString(),
        attributes: {},
        resource: {},
        seq: null,
        writerId,
        eventId: null,
        provenance: 'governed',
        source: 'test'
      }) as const
    const records = [
      record('vinaya.run.started', 'started', 100, 'runner'),
      record('vinaya.run.exited', 'event', 200, 'runner'),
      record('vinaya.change.merged', 'event', 150, 'sync'),
      record('vinaya.checks.not_passed', 'event', 9_000, 'sync'),
      record('vinaya.run.stop_rule_met', 'event', 9_000, 'sync')
    ]
    const summary = {
      runId: { known: true, value: 'run-x' },
      traceId,
      workRef: { known: true, value: '1' },
      pullRequestNumber: { known: false, reason: 'none' },
      pullRequestState: { known: true, value: 'merged' }
    } as unknown as RunSummary
    expect(openRunOf(records, summary)?.lastAt).toBe(200_000)
  })
  test("only an Issue number ties two runs: a later plan's Task 3 does not continue an earlier plan's Task 3", () => {
    const run = (runId: string, workRef: string, processName: string, startedAt: string) =>
      ({
        runId: { known: true, value: runId },
        workRef: { known: true, value: workRef },
        processName: { known: true, value: processName },
        startedAt: { known: true, value: startedAt }
      }) as unknown as RunSummary
    const planA = run('plan-a', 'Task 3', 'superpowers', '2026-12-01T00:00:00Z')
    const planB = run('plan-b', 'Task 3', 'superpowers', '2026-12-02T00:00:00Z')
    expect(newerRun(planA, [planA, planB])).toBeNull()
    const first = run('first', '2587', 'vinaya', '2026-12-01T00:00:00Z')
    const second = run('second', '2587', 'vinaya', '2026-12-02T00:00:00Z')
    expect(newerRun(first, [first, second])).toBe('second')
  })
  test('the live forge reader never blocks: timers run while a read is pending, and a failed read is undefined', async () => {
    const slow = asyncGh(process.execPath, [
      '-e',
      'setTimeout(() => process.stdout.write(JSON.stringify({ state: "MERGED" })), 300)'
    ])
    let ticks = 0
    const timer = setInterval(() => {
      ticks += 1
    }, 20)
    const read = ghSweepForge(slow, 'acme/widgets').pullRequest(12)
    expect(ticks).toBe(0)
    expect(await read).toBe('merged')
    clearInterval(timer)
    expect(ticks).toBeGreaterThan(3)
    expect(await asyncGh(process.execPath, ['-e', 'process.exit(1)'])(['pr', 'view'])).toBeUndefined()
  })
})

describe('a record of the Advisor on a dead run', () => {
  test.each(['another writer', "the run's own writer"])(
    'written two days later by %s, it moves neither the last record nor the end the sweep writes',
    async (who) => {
      const runtimeDir = mkdtempSync(join(root, 'runtime-'))
      const open = (runId: string) =>
        connect({ runId, repository: 'acme/widgets', repoRoot: '/nonexistent-sweep-root', runtimeDir })
      const folder = () => {
        const logs = join(runtimeDir, 'logs')
        return join(logs, readdirSync(logs)[0] as string)
      }
      const storeDir = join(runtimeDir, 'statistics')
      const dead = open('dead-run')
      dead.run.started({ process: 'vinaya', work: { ref: '7' } })
      dead.run.exited({ kind: 'paused' })
      await dead.flush()
      const diedAt = Date.now()

      await collectSummaries({ folder: folder(), storeDir })
      const summary = await createStatisticsStore(storeDir).get(traceIdFor('dead-run'))
      const before = await readRunRecords({ folder: folder() }, 'dead-run')
      const lastAt = openRunOf(before, summary as RunSummary)?.lastAt as number

      // The record is stamped with the clock: move the clock two days on for its write.
      setSystemTime(new Date(diedAt + 2 * DAY))
      try {
        const late = who === 'another writer' ? open('dead-run') : dead
        late.advice.decided({ issue: 7, round: 1, key: 'k', adviceId: 'a-1', decision: 'accepted', by: 'Ada' })
        await late.flush()
      } finally {
        setSystemTime()
      }
      const after = await readRunRecords({ folder: folder() }, 'dead-run')
      expect(after.length).toBe(before.length + 1)
      expect(openRunOf(after, summary as RunSummary)?.lastAt).toBe(lastAt)

      // Half an hour after the late record, the run is not active, and it closes where it died.
      const report = await sweepOpenRuns({
        storeDir,
        folder: folder(),
        forge: forge({}, { 7: 'closed' }),
        open: (runId: string) => open(runId),
        now: () => diedAt + 2 * DAY + ACTIVE_MS / 2
      })
      expect(report.closed).toEqual([{ runId: 'dead-run', workRef: '7', outcome: 'stopped', rule: 'issue closed' }])
      await collectSummaries({ folder: folder(), storeDir })
      const closed = await createStatisticsStore(storeDir).get(traceIdFor('dead-run'))
      expect(closed?.endedAt).toEqual({ known: true, value: new Date(lastAt).toISOString() })
    }
  )
})

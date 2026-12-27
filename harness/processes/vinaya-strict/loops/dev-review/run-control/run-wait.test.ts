import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  liveRoomWait,
  readRunWait,
  type RoomGate,
  RUN_WAIT_REWRITE_MS,
  runWaitPath,
  runWaitWriter,
  waitForRoomToStart
} from './run-wait'
import { readEngineRun } from './task-run-engine'
import { renderTaskStatusTable, runWaitNote, type TaskStatusRow } from './task-status'

const GIB = 1024 ** 3
const TASK = 7
const SHORT = { reason: 'memory' as const, availableBytes: GIB, neededBytes: 2 * GIB }
const START = Date.parse('2026-09-01T10:00:00.000Z')

describe('a run that waits', () => {
  test('writes its reason, its start, both numbers and its process id, in the control directory', () => {
    const root = fixtureDir('run-wait-')
    runWaitWriter({ root, task: TASK, now: () => START, pid: 42 }).note(SHORT)
    expect(runWaitPath(root, TASK)).toEndWith('/7/control/run-wait.json')
    expect(readRunWait(root, TASK)).toEqual({ schemaVersion: 1, ...SHORT, since: '2026-09-01T10:00:00.000Z', pid: 42 })
  })

  test('writes its record again at most once a minute, keeping the start', () => {
    const root = fixtureDir('run-wait-')
    let at = START
    const writer = runWaitWriter({ root, task: TASK, now: () => at })
    writer.note(SHORT)
    at += RUN_WAIT_REWRITE_MS - 1
    writer.note({ ...SHORT, availableBytes: 0 })
    expect(readRunWait(root, TASK)).toMatchObject({ availableBytes: GIB })
    at += 1
    writer.note({ ...SHORT, availableBytes: 0 })
    expect(readRunWait(root, TASK)).toMatchObject({ availableBytes: 0, since: '2026-09-01T10:00:00.000Z' })
  })

  test('removes its record when the wait ends', () => {
    const root = fixtureDir('run-wait-')
    const writer = runWaitWriter({ root, task: TASK })
    writer.note(SHORT)
    writer.clear()
    expect(existsSync(runWaitPath(root, TASK))).toBe(false)
  })

  test('a record that cannot be written or read throws nothing', () => {
    const root = fixtureDir('run-wait-')
    // A folder where the record belongs refuses both.
    mkdirSync(runWaitPath(root, TASK), { recursive: true })
    const writer = runWaitWriter({ root, task: TASK })
    expect(() => writer.note(SHORT)).not.toThrow()
    expect(readRunWait(root, TASK)).toBeNull()
    expect(() => writer.clear()).not.toThrow()
  })

  test('an unreadable record reads as none', () => {
    const root = fixtureDir('run-wait-')
    mkdirSync(dirname(runWaitPath(root, TASK)), { recursive: true })
    for (const text of ['{', 'null', '{"schemaVersion":2}']) {
      writeFileSync(runWaitPath(root, TASK), text)
      expect(readRunWait(root, TASK)).toBeNull()
    }
    expect(readFileSync(runWaitPath(root, TASK), 'utf8')).toBe('{"schemaVersion":2}')
  })

  test('a record whose start is not a time as written reads as none', () => {
    const root = fixtureDir('run-wait-')
    mkdirSync(dirname(runWaitPath(root, TASK)), { recursive: true })
    const record = { schemaVersion: 1, ...SHORT, pid: 42 }
    for (const since of ['now', '2026-09-01', '\u001b[2J2026-09-01T10:00:00.000Z']) {
      writeFileSync(runWaitPath(root, TASK), JSON.stringify({ ...record, since }))
      expect(readRunWait(root, TASK)).toBeNull()
    }
  })
})

describe('a start that waits for room', () => {
  const GB = 1_000_000_000

  /** A gate short of one amount until `give` is called; `looked` runs at each sleep. */
  function gate(short: 'disk' | 'memory', looked: () => void): RoomGate {
    let enough = false
    return {
      say: () => {},
      readers: () => ({
        disk: () => ({ free: { bytes: short === 'disk' && !enough ? GB : 100 * GB, folder: '/repo' }, unread: [] }),
        memory: async () => ({ availableBytes: short === 'memory' && !enough ? GB : 30 * GIB, totalBytes: 36 * GIB })
      }),
      sleep: async () => {
        looked()
        enough = true
      }
    }
  }

  const paused = { kind: 'paused' as const, reason: 'escalation' as const, round: 1 }
  // A start and a resume of a paused task wait through the same gate; a start typed at a terminal may read not started.
  for (const [which, state, short, words] of [
    ['start', { kind: 'not_started' as const }, 'disk', 'disk space: 1 GB available at /repo, 5 GB needed'],
    ['start', { kind: 'not_started' as const }, 'memory', 'memory: 1 GB available, 6.1 GB needed'],
    ['resume', paused, 'disk', 'disk space: 1 GB available at /repo, 5 GB needed'],
    ['resume', paused, 'memory', 'memory: 1 GB available, 6.1 GB needed']
  ] as const) {
    test(`shows a waiting ${which} in status for too little ${short}, with no claim and no lock`, async () => {
      const root = fixtureDir('room-wait-')
      let note = ''
      const waited = await waitForRoomToStart({
        root,
        task: TASK,
        repoRoot: '/repo',
        gate: gate(short, () => {
          note = runWaitNote({ state, engine: readEngineRun(TASK, root) })
        })
      })
      expect(waited).toBe(true)
      expect(note).toContain('waiting for room since ')
      expect(note).toContain(words)
      expect(note).toContain(`process ${process.pid}`)
      expect(existsSync(runWaitPath(root, TASK))).toBe(false)
    })
  }

  test('keeps the waiting process in the rendered status row, however long the folder', () => {
    const folder = `/srv/${'deep/'.repeat(40)}repo`
    const row = {
      tranche: 'plan',
      id: '1',
      issue: TASK,
      pr: null,
      state: { kind: 'paused', reason: 'escalation', round: 1 },
      pauseDisposition: 'ruled',
      round: null,
      phase: null,
      recordedPhase: null,
      minutesInPhase: null,
      phaseIsCurrent: null,
      lastConfidence: null,
      lastConfidenceUnread: false,
      phaseHistory: null,
      prFacts: null,
      runner: 'vinaya-engine',
      engine: {
        runDirectory: '/r',
        checkpoint: true,
        lock: null,
        wait: {
          schemaVersion: 1,
          reason: 'room',
          since: '2026-09-01T10:00:00.000Z',
          short: [
            { amount: 'disk', availableBytes: GB, neededBytes: 5 * GB, folder },
            { amount: 'memory', availableBytes: GB, neededBytes: 6 * GB }
          ],
          pid: 4242,
          childStartedAt: null,
          childCommand: null
        }
      }
    } satisfies TaskStatusRow
    const table = renderTaskStatusTable([row], { now: () => new Date(START), host: () => 'host' }).join('\n')
    expect(table).toContain(folder)
    expect(table).toContain('process 4242 (end it to stop the wait) · Engine run')
  })

  test('a stop that arrives while the room is read ends the wait, though there is room now', async () => {
    const root = fixtureDir('room-wait-')
    let stop = (): void => {}
    let looks = 0
    const said: string[] = []
    const waiting = waitForRoomToStart({
      root,
      task: TASK,
      repoRoot: '/repo',
      gate: {
        say: (line) => said.push(line),
        onStop: (handler) => {
          stop = handler
          return () => {}
        },
        sleep: async () => {},
        readers: () => ({
          disk: () => ({ free: { bytes: 100 * GB, folder: '/repo' }, unread: [] }),
          memory: async () => {
            looks += 1
            if (looks === 2) stop()
            return { availableBytes: looks === 1 ? GB : 30 * GIB, totalBytes: 36 * GIB }
          }
        })
      }
    })
    await expect(waiting).rejects.toThrow('the wait of task 7 for room was stopped')
    expect(said.join('\n')).not.toContain('goes on')
    expect(existsSync(runWaitPath(root, TASK))).toBe(false)
  })

  test('a record whose process is gone, or is another one now, shows nothing', () => {
    const root = fixtureDir('room-wait-')
    mkdirSync(dirname(runWaitPath(root, TASK)), { recursive: true })
    const record = {
      schemaVersion: 1,
      reason: 'room',
      since: '2026-09-01T10:00:00.000Z',
      short: [{ amount: 'memory', availableBytes: 1, neededBytes: 2 }],
      childCommand: null
    }
    for (const [pid, childStartedAt] of [
      [999_999_999, null],
      [process.pid, 'Mon Jan  1 00:00:00 2001']
    ] as const) {
      writeFileSync(runWaitPath(root, TASK), JSON.stringify({ ...record, pid, childStartedAt }))
      expect(liveRoomWait(root, TASK)).toBeNull()
      expect(readEngineRun(TASK, root).wait).toBeUndefined()
    }
  })

  test("leaves the wait of a round's tests as it was: it counts only with the lock", () => {
    const root = fixtureDir('room-wait-')
    runWaitWriter({ root, task: TASK }).note(SHORT)
    expect(readEngineRun(TASK, root).wait).toBeUndefined()
    expect(liveRoomWait(root, TASK)).toBeNull()
  })
})

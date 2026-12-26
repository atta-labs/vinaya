import { fixtureDir } from '@harness/kernel/conformance/unit/test-temp-fixture'
import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { readRunWait, RUN_WAIT_REWRITE_MS, runWaitPath, runWaitWriter } from './run-wait'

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
    expect(readRunWait(root, TASK)?.availableBytes).toBe(GIB)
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

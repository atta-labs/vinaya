import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFolderSource, createReader, type OtelRecord, repoSegment } from '@attalabs/vinaya-log-sdk'
import { collectSummaries, listRunIds } from '@harness/kernel/telemetry/statistics/collect.ts'
import { createStatisticsStore, statisticsStoreDir } from '@harness/kernel/telemetry/statistics/store.ts'
import type { RunSummary } from '@harness/kernel/telemetry/statistics/summary.ts'
import type { StatisticsProcess } from '@vinaya/statistics'
import { emptyPicture } from '@harness/workflow/tools/mission-control/picture.ts'
import { reduceRecord, tick } from '@harness/workflow/tools/mission-control/reading.ts'
import { presentStatisticsDetail, presentStatisticsPicture, type StatisticsReadSources } from '../statistics/present.ts'
import { DEMO_REPOSITORY, startDemoPlay, writeDemoHistory } from './demo-log.ts'

const NOW = Date.UTC(2026, 11, 9, 8, 0, 0)

const made: string[] = []
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function runtimeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vinaya-demo-log-test-'))
  made.push(dir)
  return dir
}

const folderOf = (dir: string): string => join(dir, 'logs', repoSegment(DEMO_REPOSITORY))

const READ: StatisticsReadSources = {
  repositoryOf: () => DEMO_REPOSITORY,
  sources: [{ name: 'Demo Log', reached: true, detail: 'the demo folder' }]
}

async function summariesOf(dir: string): Promise<RunSummary[]> {
  const storeDir = statisticsStoreDir(dir)
  await collectSummaries({ folder: folderOf(dir), storeDir })
  const store = createStatisticsStore(storeDir)
  const summaries: RunSummary[] = []
  for (const traceId of await store.traceIds()) {
    const summary = await store.get(traceId)
    if (summary !== null) summaries.push(summary)
  }
  return summaries
}

async function recordsOf(folder: string): Promise<OtelRecord[]> {
  const records: OtelRecord[] = []
  for (const runId of await listRunIds(folder)) {
    const update = await createReader(createFolderSource({ folder, runId })).readAll()
    records.push(...update.records)
  }
  return records
}

describe('the demo history', () => {
  test('is read by the real collector and presented as answers for every process', async () => {
    const dir = runtimeDir()
    await writeDemoHistory({ runtimeDir: dir, now: NOW })
    const summaries = await summariesOf(dir)
    expect(summaries.length).toBe(24)
    expect(summaries.every((s) => s.finished)).toBe(true)

    const known: Record<string, string[]> = {}
    const unknown: Record<string, string[]> = {}
    for (const process of ['vinaya-strict', 'superpowers', 'gsd'] as StatisticsProcess[]) {
      const filters = { repository: DEMO_REPOSITORY, period: '30d' as const, process }
      const picture = presentStatisticsPicture(summaries, filters, NOW, READ)
      expect(picture.kind).toBe('answers')
      if (picture.kind !== 'answers') continue
      expect(picture.coverage.used).toBeGreaterThan(0)
      expect(picture.processRuns?.[process]).toBe(picture.coverage.used)
      expect(picture.answers.length).toBe(12)
      known[process] = picture.answers.filter((a) => a.figure !== null).map((a) => a.number)
      unknown[process] = picture.answers.filter((a) => a.figure === null).map((a) => a.number)
      for (const answer of picture.answers) {
        const detail = presentStatisticsDetail(answer.id, summaries, filters, NOW, READ)
        expect(detail).not.toBeNull()
      }
    }
    // Every answer but the Advisor's is known for vinaya-strict. The hooks that record Superpowers and GSD runs see no local checks,
    // no CI result, no change size and no stated confidence, so those answers stay unknown; a run that stopped on no
    // repeated finding is a known 0.
    const HOOK_KNOWN = ['Q1', 'Q2', 'Q3', 'Q4', 'Q8', 'Q9']
    expect(known).toEqual({
      'vinaya-strict': ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'Q8', 'Q9', 'Q10', 'Q11'],
      superpowers: HOOK_KNOWN,
      gsd: HOOK_KNOWN
    })

    const strict = presentStatisticsPicture(
      summaries,
      { repository: DEMO_REPOSITORY, period: '30d', process: 'vinaya-strict' },
      NOW,
      READ
    )
    if (strict.kind !== 'answers') throw new Error('vinaya-strict has no answers')
    expect(strict.processRuns).toEqual({ 'vinaya-strict': 12, superpowers: 4, gsd: 4 })
    // The demo records a CI result with its commit, so every other answer is known.
    // The demo Log holds no record of the Advisor: its question says none was recorded.
    expect(unknown['vinaya-strict']).toEqual(['Q12'])
    const advisor = strict.answers.find((a) => a.id === 'advisor')
    expect([advisor?.figureLabel, advisor?.bars]).toEqual(['no question to the Advisor was recorded', []])

    const all = presentStatisticsPicture(
      summaries,
      { repository: DEMO_REPOSITORY, period: '90d', process: 'vinaya-strict' },
      NOW,
      READ
    )
    expect(all.kind === 'answers' && all.coverage.used).toBe(14)
  })

  test('writes the same runs at the same times for the same moment', async () => {
    const one = runtimeDir()
    const two = runtimeDir()
    await writeDemoHistory({ runtimeDir: one, now: NOW })
    await writeDemoHistory({ runtimeDir: two, now: NOW })
    const times = (records: OtelRecord[]) => records.map((r) => `${r.name} ${r.startTime ?? ''} ${r.time}`).sort()
    expect(times(await recordsOf(folderOf(one)))).toEqual(times(await recordsOf(folderOf(two))))
  })
})

describe('the demo play', () => {
  test('shows a waiting task with a checked answer beside one whose answer was held back', async () => {
    const dir = runtimeDir()
    let now = NOW
    const play = startDemoPlay({ runtimeDir: dir, clock: () => now, tickMs: 5 })
    try {
      for (let i = 0; i < 90; i += 1) {
        now += 1_000
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
    } finally {
      play.stop()
    }
    await new Promise((resolve) => setTimeout(resolve, 20))

    const records = (await recordsOf(folderOf(dir))).sort((a, b) =>
      BigInt(a.time) === BigInt(b.time) ? 0 : BigInt(a.time) < BigInt(b.time) ? -1 : 1
    )
    let picture = tick(emptyPicture(), NOW).picture
    let showedBoth = false
    for (const [i, record] of records.entries()) {
      picture = reduceRecord(picture, { position: i + 1, receivedAt: Number(BigInt(record.time) / 1_000_000n), record })
      const waiting = picture.tasks.filter((task) => task.state === 'needs_you')
      const answerOf = (outcome: string) =>
        waiting.find((task) =>
          task.rounds.some((round) =>
            round.advice?.some(
              (entry) =>
                entry.open && entry.asked && entry.advisor.outcome === 'ruling' && entry.checker.outcome === outcome
            )
          )
        )
      const ready = answerOf('holds')
      const held = answerOf('not_proven')
      if (ready && held && ready.task !== held.task) showedBoth = true
    }
    expect(showedBoth).toBe(true)
  })

  test('says why a task waits in plain words, with no code name in what a task shows', async () => {
    const dir = runtimeDir()
    let now = NOW
    const play = startDemoPlay({ runtimeDir: dir, clock: () => now, tickMs: 5 })
    try {
      for (let i = 0; i < 90; i += 1) {
        now += 1_000
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
    } finally {
      play.stop()
    }
    await new Promise((resolve) => setTimeout(resolve, 20))

    const records = (await recordsOf(folderOf(dir))).sort((a, b) => (BigInt(a.time) < BigInt(b.time) ? -1 : 1))
    const codeName = /developer_turn_|\b(authority|product|strategy|handoff)\.$/
    let picture = tick(emptyPicture(), NOW).picture
    let waited = 0
    records.forEach((record, i) => {
      picture = reduceRecord(picture, { position: i + 1, receivedAt: Number(BigInt(record.time) / 1_000_000n), record })
      for (const task of picture.tasks) {
        if (task.state === 'needs_you') waited += 1
        expect(['authority', 'product', 'strategy', 'handoff']).not.toContain(task.reason as string)
        for (const text of [task.reason ?? '', task.nowLine, ...task.feed.map((line) => line.text)]) {
          expect(text).not.toMatch(codeName)
        }
      }
    })
    expect(waited).toBeGreaterThan(0)
  })

  test('writes runs Mission Control reads as moving tasks', async () => {
    const dir = runtimeDir()
    let now = NOW
    const play = startDemoPlay({ runtimeDir: dir, clock: () => now, tickMs: 5 })
    // Ten simulated minutes, a second at a time, each advance given to the timer.
    for (let i = 0; i < 600; i += 1) {
      now += 1_000
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
    play.stop()
    await new Promise((resolve) => setTimeout(resolve, 20))

    const folder = folderOf(dir)
    expect(readdirSync(folder).length).toBeGreaterThan(0)
    const records = (await recordsOf(folder)).sort((a, b) => (BigInt(a.time) < BigInt(b.time) ? -1 : 1))
    let picture = tick(emptyPicture(), now).picture
    let neededAPerson = false
    records.forEach((record, i) => {
      picture = reduceRecord(picture, { position: i + 1, receivedAt: Number(BigInt(record.time) / 1_000_000n), record })
      if (picture.tasks.some((t) => t.state === 'needs_you')) neededAPerson = true
    })
    picture = tick(picture, now).picture
    const tasks = picture.tasks
    expect(tasks.length).toBeGreaterThanOrEqual(1)
    const seated = tasks.filter((t) => t.rounds.some((r) => r.seats.length > 0))
    expect(seated.length).toBeGreaterThanOrEqual(1)
    expect(tasks.some((t) => t.feed.length > 0 && t.terminal.length > 0)).toBe(true)
    expect(tasks.some((t) => t.state === 'running')).toBe(true)
    expect(tasks.some((t) => t.state === 'merged')).toBe(true)
    expect(neededAPerson).toBe(true)
    // Each lane reuses its own three tasks, so the board stays bounded however long the play runs.
    expect(tasks.length).toBeLessThanOrEqual(12)
  })
})

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { repoSegment } from '@attalabs/vinaya-log-sdk'
import { collectSummaries } from '@harness/kernel/telemetry/statistics/collect.ts'
import { createStatisticsStore, statisticsStoreDir } from '@harness/kernel/telemetry/statistics/store.ts'
import type { RunSummary } from '@harness/kernel/telemetry/statistics/summary.ts'
import {
  MOCK_REPOSITORY,
  MOCK_RUNS,
  type MockFinding,
  type MockReviewer,
  type MockRound,
  type MockRun,
  mockVariety
} from '@vinaya/mission-control'
import {
  STATISTICS_ANSWER_IDS,
  STATISTICS_PERIODS,
  STATISTICS_PROCESSES,
  type StatisticsPicture
} from '@vinaya/statistics'
import { type DemoRun, writeRun } from './demo-log.ts'
import {
  presentStatisticsDetail,
  presentStatisticsPicture,
  type StatisticsReadSources
} from '../src/server/statistics/present.ts'

/**
 * The demo's Statistics, worked out by the real Statistics code from a made-up Log. The Log holds the runs the Mission
 * Control mock plays (`@vinaya/mission-control`'s `MOCK_RUNS`), as today's, and weeks of finished runs before them told
 * by the same kind of script. Every record is written by the Log SDK's own writer; the harness's collector reads the
 * folder, and the Brain's translation answers the questions, all but whether the Advisor helps: this made-up Log was taken
 * before that question and holds no record for it. Nothing here counts, rounds or names a figure.
 *
 * It writes `packages/statistics/src/demo-answers.json`, which `@vinaya/statistics` serves to a landing page. Run it
 * again, from this app's folder, whenever the mock's runs change: `bun scripts/demo-statistics.ts [out]`.
 */

const OUT = process.argv[2] ?? join(import.meta.dir, '../../../packages/statistics/src/demo-answers.json')

/** The moment the demo is read at: fixed, so the same runs always give the same file. */
const NOW = Date.UTC(2026, 11, 22, 16, 0, 0)
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/** How many of the runs behind each key an opened answer keeps. */
const RUNS_KEPT = 5

// ---------------------------------------------------------------------------
// The weeks before today: finished runs, told by the same kind of script as the mock's own

const FILES = [
  'apps/api/src/auth/session-store.ts',
  'apps/api/src/keys/read-key.ts',
  'apps/api/src/limits/window.ts',
  'apps/api/src/lists/cursor.ts',
  'apps/log-server/src/intake.ts',
  'apps/log-server/src/sweep.ts',
  'apps/brain/src/search/query.ts',
  'apps/web/src/settings/members.tsx',
  'packages/billing/src/invoice.ts',
  'packages/billing/src/ledger.ts',
  'packages/billing/src/proration.ts',
  'packages/email/src/receipt.tsx',
  'packages/log/src/sender.ts',
  'packages/ui/src/table/sort.ts',
  'packages/webhooks/src/deliver.ts',
  'packages/webhooks/src/queue.ts'
] as const

const CHECKS = ['unit tests', 'unit tests', 'unit tests', 'type check', 'type check', 'lint', 'doc coverage'] as const

/** Each developer model's share of the work, and how often a round of its goes back for changes. */
const MODELS = [
  { model: 'claude-sonnet-5-5', upTo: 0.46, sentBack: 0.42 },
  { model: 'claude-opus-5-5', upTo: 0.76, sentBack: 0.3 },
  { model: 'gpt-6.1-terra', upTo: 1, sentBack: 0.47 }
] as const

const at = <Item>(items: readonly Item[], share: number): Item => items[Math.floor(share * items.length)] as Item

/** The share of runs that never go green and stop themselves at the round limit. */
const STOPS = 0.11

/** One finished run of the weeks before, varied by its number alone. */
function pastRun(task: number): MockRun {
  const vary = (n: number, purpose: number) => mockVariety(task, n, purpose)
  const { model, sentBack } = MODELS.find(({ upTo }) => vary(0, 20) < upTo) ?? MODELS[0]
  const fate = vary(0, 21)
  // Large changes go back more often than small ones.
  const size = vary(0, 22)
  const filesIn = size < 0.62 ? 1 + Math.floor(vary(0, 23) * 3) : size < 0.86 ? 4 + Math.floor(vary(0, 23) * 5) : 11
  const back = sentBack + (filesIn > 3 ? 0.12 : 0) + (filesIn > 10 ? 0.2 : 0)
  const roundLimit = 6
  const file = (n: number, i: number) => at(FILES, vary(n, 30 + i))
  const finding = (n: number, seat: MockReviewer, severity: MockFinding[0]): MockFinding => [
    severity,
    `${file(n, seat === 'security' ? 1 : 0)}:${8 + Math.floor(vary(n, 41) * 180)}`,
    'found in review'
  ]
  const rounds: MockRound[] = []
  let green = false
  while (!green) {
    const n = rounds.length + 1
    const stops = fate < STOPS && n === roundLimit
    green = fate >= STOPS && (vary(n, 24) >= back * 0.86 ** (n - 1) || n === roundLimit)
    const bySecurity = vary(n, 25) < 0.22
    const serious = vary(n, 26) < 0.12 ? 'critical' : 'major'
    rounds.push({
      files: Array.from({ length: n === 1 ? filesIn : Math.max(1, Math.ceil(filesIn / 2)) }, (_, i) => file(n, i)),
      ...(vary(n, 27) < 0.05 ? {} : { confidence: Math.round(green ? 74 + 23 * vary(n, 28) : 56 + 32 * vary(n, 28)) }),
      ...(vary(n, 29) < 0.3 ? { fails: [at(CHECKS, vary(n, 42)), 'the check reported errors'] as const } : {}),
      code: green
        ? vary(n, 43) < 0.4
          ? [finding(n, 'code-reviewer', 'nit')]
          : []
        : bySecurity
          ? [finding(n, 'code-reviewer', 'minor')]
          : [
              finding(n, 'code-reviewer', serious),
              ...(vary(n, 44) < 0.5 ? [finding(n, 'code-reviewer', 'minor')] : [])
            ],
      security: !green && bySecurity ? [finding(n, 'security', serious)] : [],
      // Now and then a round that would have gone back waits for a person's ruling first.
      ...(!green && !stops && vary(n, 45) < 0.12
        ? { ruling: { by: 'code-reviewer', ask: '', decision: '', waits: 120 + 900 * vary(n, 46) } as const }
        : {})
    })
    if (stops) break
  }
  return {
    task,
    title: `Task ${task}`,
    milestone: '',
    group: '',
    model,
    machine: 'linux',
    sources: [],
    test: `${file(1, 0).replace(/\.\w+$/, '')}.test.ts`,
    roundLimit,
    // From as quick as the mock's own runs to four times as slow.
    pace: 1.1 + 3.4 * vary(0, 47) ** 1.5,
    rounds,
    end: green ? { merged: 600 + 9_000 * vary(0, 48) } : 'stopped'
  }
}

const VERSIONS = [
  { version: '0.49.2', daysAgo: 9 },
  { version: '0.48.0', daysAgo: 24 },
  { version: '0.47.1', daysAgo: 41 },
  { version: '0.46.0', daysAgo: Number.POSITIVE_INFINITY }
] as const

const versionOn = (daysAgo: number): string => (VERSIONS.find((each) => daysAgo < each.daysAgo) ?? VERSIONS[3]).version

/** A run's start on the day it ran, inside working hours, busier in the middle of the week. */
function history(): DemoRun[] {
  const runs: DemoRun[] = []
  let task = 2580
  for (let day = 1; day <= 84; day += 1) {
    const weekday = new Date(NOW - day * DAY).getUTCDay()
    // Fewer runs the further back, as a team's use grows; a few at the weekend.
    const busy = weekday === 0 || weekday === 6 ? 0.3 : 1
    const count = Math.round(busy * (8 - day / 15) * (0.7 + 0.6 * mockVariety(day, weekday, 60)))
    for (let i = 0; i < count; i += 1) {
      task -= 1
      const startedAt = NOW - day * DAY - Math.round((9 * 60 * (i + mockVariety(task, 0, 61))) / count) * MINUTE
      const later = mockVariety(task, 0, 62)
      runs.push({
        run: pastRun(task),
        process: 'vinaya-strict',
        version: versionOn(day),
        startedAt,
        returns: mockVariety(task, 0, 65) < 0.16,
        ...(later < 0.02 ? { after: 'reverted' } : later < 0.032 ? { after: 'incident' } : {})
      })
    }
    // The other two workflows the Log records, through their agents' hooks.
    if (weekday !== 0 && weekday !== 6 && mockVariety(day, 0, 63) < 0.85)
      runs.push({
        run: pastRun(4_000 + day),
        process: 'superpowers',
        version: day < 30 ? '5.1.0' : '5.0.2',
        startedAt: NOW - day * DAY - 200 * MINUTE
      })
    if (weekday !== 0 && weekday !== 6 && mockVariety(day, 0, 64) < 0.6)
      runs.push({
        run: pastRun(5_000 + day),
        process: 'gsd',
        version: day < 45 ? '1.9.4' : '1.8.0',
        startedAt: NOW - day * DAY - 330 * MINUTE
      })
  }
  return runs
}

/** The mock's own runs, as today's: one started every ten minutes or so, the last long enough ago to have finished. */
function today(): DemoRun[] {
  return MOCK_RUNS.map((run, i) => ({
    run,
    process: 'vinaya-strict',
    version: VERSIONS[0].version,
    startedAt: NOW - (MOCK_RUNS.length - i + 5) * 11 * MINUTE
  }))
}

// ---------------------------------------------------------------------------
// Reading the Log back, as the Brain's Statistics service does

async function summariesOf(runtimeDir: string): Promise<RunSummary[]> {
  const storeDir = statisticsStoreDir(runtimeDir)
  await collectSummaries({ folder: join(runtimeDir, 'logs', repoSegment(MOCK_REPOSITORY)), storeDir })
  const store = createStatisticsStore(storeDir)
  const summaries: RunSummary[] = []
  for (const traceId of await store.traceIds()) {
    const summary = await store.get(traceId)
    if (summary !== null) summaries.push(summary)
  }
  return summaries
}

const READ: StatisticsReadSources = {
  repositoryOf: () => MOCK_REPOSITORY,
  sources: [{ name: 'Demo Log', reached: true, detail: 'the demo folder' }],
  leaveOut: ['advisor']
}

/** The picture without the filters it was asked under, which the reader adds back. */
function withoutFilters({ filters: _, ...picture }: StatisticsPicture): Omit<StatisticsPicture, 'filters'> {
  return picture
}

async function main(): Promise<void> {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'vinaya-demo-statistics-'))
  try {
    // A folder with no settings files, outside the Log folder, for the writer's repository root.
    const repoRoot = join(runtimeDir, 'repository')
    mkdirSync(repoRoot, { recursive: true })
    const runs = [...history(), ...today()].sort((a, b) => b.startedAt - a.startedAt)
    // An opened answer lists its runs by their ids, so the newest run takes the first one, and the runs an answer
    // keeps are the ones the board plays.
    for (const [nth, demo] of runs.entries()) {
      const runId = `demo-${String(nth).padStart(4, '0')}-${demo.run.task}`
      await writeRun(demo, { runId, runtimeDir, repoRoot, until: NOW })
    }
    const summaries = await summariesOf(runtimeDir)

    const repository = MOCK_REPOSITORY
    const pictures = Object.fromEntries(
      STATISTICS_PERIODS.flatMap((period) =>
        STATISTICS_PROCESSES.map((process) => [
          `${period}|${process}`,
          withoutFilters(presentStatisticsPicture(summaries, { repository, period, process }, NOW, READ))
        ])
      )
    )
    const details = Object.fromEntries(
      STATISTICS_ANSWER_IDS.filter((id) => !READ.leaveOut?.includes(id)).map((id) => {
        const filters = { repository, period: '30d', process: 'vinaya-strict' } as const
        const detail = presentStatisticsDetail(id, summaries, filters, NOW, READ)
        if (detail === null) throw new Error(`no answer to ${id}`)
        return [id, { ...detail, rows: detail.rows.map((row) => ({ ...row, runs: row.runs.slice(0, RUNS_KEPT) })) }]
      })
    )
    await Bun.write(OUT, `${JSON.stringify({ pictures, details }, null, 2)}\n`)
    await Bun.$`bunx biome format --write ${OUT}`.quiet()
    console.info(`${runs.length} runs written, ${summaries.length} read; ${OUT}`)
  } finally {
    rmSync(runtimeDir, { recursive: true, force: true })
  }
}

await main()

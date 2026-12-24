import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, type LogHandle, repoSegment, type SpanParent } from '@attalabs/vinaya-log-sdk'
import { collectSummaries } from '@harness/kernel/telemetry/statistics/collect.ts'
import { createStatisticsStore, statisticsStoreDir } from '@harness/kernel/telemetry/statistics/store.ts'
import type { RunSummary } from '@harness/kernel/telemetry/statistics/summary.ts'
import {
  MOCK_REPOSITORY,
  MOCK_RUNS,
  mockBlocks,
  type MockFinding,
  mockPullRequest,
  type MockReviewer,
  type MockRound,
  type MockRun,
  type MockSeat,
  mockTimes,
  mockTokens,
  mockVariety
} from '@vinaya/mission-control'
import {
  STATISTICS_ANSWER_IDS,
  STATISTICS_PERIODS,
  STATISTICS_PROCESSES,
  type StatisticsPicture,
  type StatisticsProcess
} from '@vinaya/statistics'
import {
  presentStatisticsDetail,
  presentStatisticsPicture,
  type StatisticsReadSources
} from '../src/server/statistics/present.ts'

/**
 * The demo's Statistics, worked out by the real Statistics code from a made-up Log. The Log holds the runs the Mission
 * Control mock plays (`@vinaya/mission-control`'s `MOCK_RUNS`), as today's, and weeks of finished runs before them told
 * by the same kind of script. Every record is written by the Log SDK's own writer; the harness's collector reads the
 * folder, and Studio's translation answers the eleven questions. Nothing here counts, rounds or names a figure.
 *
 * It writes `packages/statistics/src/demo-answers.json`, which `@vinaya/statistics` serves to a landing page. Run it
 * again, from this app's folder, whenever the mock's runs change: `bun scripts/demo-statistics.ts`.
 */

const OUT = join(import.meta.dir, '../../../packages/statistics/src/demo-answers.json')

/** The moment the demo is read at: fixed, so the same runs always give the same file. */
const NOW = Date.UTC(2026, 11, 22, 16, 0, 0)
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/** How many of the runs behind each key an opened answer keeps. */
const RUNS_KEPT = 5

type DemoRun = {
  run: MockRun
  process: StatisticsProcess
  version: string
  startedAt: number
  /** Whether a finding the developer marked fixed comes back in the next round. */
  returns?: boolean
  /** What happened to the merged change later. */
  after?: 'reverted' | 'incident'
}

// ---------------------------------------------------------------------------
// The weeks before today: finished runs, told by the same kind of script as the mock's own

const FILES = [
  'apps/api/src/auth/session-store.ts',
  'apps/api/src/keys/read-key.ts',
  'apps/api/src/limits/window.ts',
  'apps/api/src/lists/cursor.ts',
  'apps/log-server/src/intake.ts',
  'apps/log-server/src/sweep.ts',
  'apps/studio/src/search/query.ts',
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
// Writing a run through the Log SDK

/** The seats' names in each workflow, and the model each reviewer runs on. */
const SEATS: Record<StatisticsProcess, Partial<Record<MockSeat, string>>> = {
  'vinaya-strict': { developer: 'developer', 'code-reviewer': 'code-reviewer', security: 'security' },
  superpowers: { developer: 'implementer', 'code-reviewer': 'task-reviewer' },
  gsd: { developer: 'gsd-executor', 'code-reviewer': 'gsd-verifier' }
}

const REVIEW_MODELS = ['claude-opus-5-5', 'gpt-6.1-terra', 'claude-sonnet-5-5', 'gpt-6.2-sol'] as const

/** The model a seat of a run works with. A reviewer never runs on the developer's own, nor on the other reviewer's. */
function modelOf(run: MockRun, seat: MockSeat): string {
  if (seat === 'developer') return run.model
  const others = REVIEW_MODELS.filter((model) => model !== run.model)
  const first = Math.floor(mockVariety(run.task, 0, 66) * others.length)
  return others[(first + (seat === 'security' ? 1 : 0)) % others.length] as string
}

const CHECK_VERSIONS: Record<string, string> = {
  'unit tests': '1.9.2',
  'type check': '1.4.0',
  lint: '2.1.3',
  'doc coverage': '0.7.0'
}
const CHECKS_RUN = 14

/** The dollars a million input, output and cached tokens cost, for the estimated cost a turn records. */
const PRICES: Record<string, readonly [number, number, number]> = {
  'claude-opus-5-5': [5, 25, 0.5],
  'claude-sonnet-5-5': [3, 15, 0.3]
}

/** What the run writes, each at its moment (ms), in order. */
type Write = { at: number; write: (log: LogHandle, now: number) => void }

function writesOf({ run, process, version, startedAt, returns, after }: DemoRun): Write[] {
  const times = mockTimes(run)
  const names = SEATS[process]
  const strict = process === 'vinaya-strict'
  const writes: Write[] = []
  const on = (second: number, write: Write['write']) =>
    writes.push({ at: Math.round(startedAt + second * 1_000), write })
  const agents = new Map<string, SpanParent>()

  const send = (log: LogHandle, seat: MockSeat, n: number, now: number) => {
    const name = names[seat]
    if (!name) return
    const model = modelOf(run, seat)
    const claude = model.startsWith('claude')
    agents.set(
      `${seat}:${n}`,
      log.agent.sent({
        seat: name,
        model,
        provider: claude ? 'anthropic' : 'openai',
        codingAgent: claude ? 'claude-code' : 'codex',
        effort: 'medium',
        round: n,
        key: `agent:${name}:${n}`,
        startTime: now
      })
    )
  }
  const back = (log: LogHandle, seat: MockSeat, round: MockRound, n: number, outcome: string, now: number) => {
    const agent = agents.get(`${seat}:${n}`)
    if (!agent) return
    const { input, output, cached } = mockTokens(run, round, n, seat)
    const price = PRICES[modelOf(run, seat)]
    const cost = price ? (input * price[0] + output * price[1] + cached * price[2]) / 1_000_000 : null
    log.usage.recorded({
      agent,
      inputTokens: input,
      outputTokens: output,
      cacheReadInputTokens: cached,
      ...(cost === null
        ? { costUnknownReason: 'no_price' }
        : { cost: { amount: Math.round(cost * 100) / 100, kind: 'estimated' } })
    })
    if (strict && seat === 'developer' && round.confidence !== undefined)
      log.agent.confidenceStated({
        agent,
        confidence: round.confidence,
        reason: round.confidence >= 80 ? 'objectives met and tests cover the change' : 'one edge case is untested',
        afterExtraTurn: false
      })
    log.agent.returned({ agent, outcome, responseModel: modelOf(run, seat), endTime: now })
  }

  on(0, (log, now) =>
    log.run.started({
      process: strict ? 'vinaya' : process,
      processVersion: version,
      work: { title: run.title },
      ...(strict ? { roundLimit: run.roundLimit } : {}),
      seats: Object.entries(names).map(([seat, name]) => ({ seat: name, model: modelOf(run, seat as MockSeat) })),
      startTime: now
    })
  )

  const idsOf = (n: number, findings: readonly MockFinding[]) => findings.map((_, i) => `F-${run.task}-${n}-${i + 1}`)
  let open: string[] = []
  let cameBack = false
  for (const { n, round, ...when } of times.rounds) {
    const silent = times.silentFrom !== null && n === times.rounds.length
    const reported = (['code-reviewer', 'security'] as const).flatMap((seat) =>
      names[seat]
        ? ((seat === 'security' ? round.security : round.code) ?? []).map((finding) => ({ seat, finding }))
        : []
    )
    const findings = reported.map(({ finding }) => finding)
    const ids = idsOf(n, findings)
    // A finding that comes back keeps the identity it had.
    const first = findings.findIndex(mockBlocks)
    const again = returns && first >= 0 ? open[0] : undefined
    if (again) ids[first] = again
    if (again) cameBack = true
    on(when.from, (log, now) => {
      log.round.started({ number: n, key: `round:${n}`, startTime: now })
      if (strict) log.run.stageChanged({ to: 'develop', round: n })
    })
    on(when.sent, (log, now) => send(log, 'developer', n, now))
    for (const [i, step] of when.steps.entries()) {
      if (step.kind === 'reporting' || !names[step.seat]) continue
      let span: SpanParent | undefined
      on(step.from, (log, now) => {
        const parent = agents.get(`${step.seat}:${n}`)
        if (parent)
          span = log.agent.stepStarted({
            tool: step.kind === 'reading' ? 'Read' : step.kind === 'editing' ? 'Edit' : 'Bash',
            kind: step.kind,
            target: step.target,
            callId: `call-${n}-${i + 1}`,
            parent,
            startTime: now
          })
      })
      on(step.to, (log, now) => {
        if (span) log.agent.stepEnded(span, { endTime: now, ...(step.failed ? { exitCode: 1 } : {}) })
      })
    }
    // A run gone silent writes nothing more: no push, no end.
    if (silent) return writes.sort((a, b) => a.at - b.at)

    if (strict)
      // The local checks: one run that failed before the fix, when one did, and the run that passed after the push.
      for (const [index, [to, failed]] of [
        ...(when.failedAt === null ? [] : [[when.failedAt, round.fails?.[0]] as const]),
        [when.checked, undefined] as const
      ].entries()) {
        const from = failed ? to - 14 * run.pace : when.pushed
        on(to, (log, now) => {
          log.checks.ran({
            where: 'local',
            ran: CHECKS_RUN,
            passed: CHECKS_RUN - (failed ? 1 : 0),
            failed: failed ? 1 : 0,
            skipped: 0,
            failedNames: failed ? [failed] : [],
            startTime: Math.round(startedAt + from * 1_000) + index,
            endTime: now
          })
          if (failed)
            log.checks.notPassed({
              name: failed,
              version: CHECK_VERSIONS[failed] ?? '1.0.0',
              result: 'failed',
              reason: round.fails?.[1] ?? 'the check reported errors'
            })
          log.checks.read({ round: n, green: !failed })
          if (!failed)
            log.phase.ended({
              phase: 'local checks',
              startTime: startedAt + Math.round(when.pushed * 1_000),
              endTime: now
            })
        })
      }
    on(when.pushed, (log, now) => {
      back(log, 'developer', round, n, 'round pushed', now)
      if (strict)
        log.phase.ended({ phase: 'developer', startTime: startedAt + Math.round(when.sent * 1_000), endTime: now })
    })
    if (n === 1 && strict)
      on(when.checked + 1, (log) => {
        const change = String(mockPullRequest(run))
        log.change.opened({ change, link: `https://github.com/${MOCK_REPOSITORY}/pull/${change}` })
      })
    on(when.reviewFrom, (log, now) => {
      if (strict) log.run.stageChanged({ to: 'review', round: n })
      send(log, 'code-reviewer', n, now)
      send(log, 'security', n, now)
    })
    on(when.codeTo, (log, now) => back(log, 'code-reviewer', round, n, 'verdict', now))
    on(when.securityTo, (log, now) => back(log, 'security', round, n, 'verdict', now))
    const earlier = open
    const blocking = ids.filter((_, i) => mockBlocks(findings[i] as MockFinding))
    open = blocking
    on(when.to - 1, (log) => {
      const reviewers = (['code-reviewer', 'security'] as const).filter((seat) => names[seat])
      log.review.verdicts({
        seats: reviewers.map((seat) => ({
          seat: names[seat] as string,
          verdict: reported.some((each) => each.seat === seat && mockBlocks(each.finding))
            ? 'changes_requested'
            : 'approve'
        })),
        blockingCount: blocking.length,
        findings: reported.map(({ seat, finding }, i) => ({
          id: ids[i] as string,
          severity: finding[0].toUpperCase(),
          place: finding[1],
          blocking: mockBlocks(finding),
          seat: names[seat] as string
        }))
      })
      if (strict && n > 1)
        log.review.findingsCompared({
          open: blocking,
          resolved: earlier.filter((id) => id !== again),
          new: ids.filter((id) => id !== again),
          recurring: again ? [again] : []
        })
    })
    on(when.to, (log, now) => {
      if (strict)
        log.phase.ended({ phase: 'review', startTime: startedAt + Math.round(when.reviewFrom * 1_000), endTime: now })
      const files = new Set(round.files).size
      log.round.ended({
        ...(strict
          ? {
              filesChanged: round.files.length,
              linesAdded: files * (14 + Math.floor(40 * mockVariety(run.task, n, 50))),
              linesRemoved: files * (3 + Math.floor(16 * mockVariety(run.task, n, 51)))
            }
          : {}),
        outcome: when.outcome === 'escalated' ? 'changes_requested' : when.outcome,
        endTime: now
      })
    })
    if (when.resumedAt !== null) {
      const person = round.ruling !== undefined
      on(when.to + 1, (log, now) =>
        log.run.paused({ round: n, why: person ? 'escalation' : 'stale_driver', startTime: now })
      )
      on(when.resumedAt, (log, now) => log.run.resumed({ by: person ? 'person' : 'run', round: n, endTime: now }))
    }
  }

  const green = times.readyAt !== null
  const end = times.readyAt ?? times.stoppedAt ?? times.to
  on(end, (log, now) => {
    log.run.stopRuleMet({ rule: green ? 'approved' : cameBack ? 'same_finding' : 'round_limit' })
    log.run.ended({
      rounds: times.rounds.length,
      totalMs: now - startedAt,
      ...(green ? { timeToGreenMs: now - startedAt } : {}),
      ...(strict ? { filesChanged: new Set(times.rounds.flatMap(({ round }) => round.files)).size } : {}),
      outcome: green ? 'ready' : 'stopped'
    })
    if (strict) log.run.exited({ kind: 'finished', code: 0 })
  })
  if (times.mergedAt !== null && strict) {
    on(times.mergedAt, (log, now) => log.change.merged({ when: now, by: 'maintainer' }))
    if (after === 'reverted')
      on(times.mergedAt + 90_000, (log, now) => log.change.reverted({ when: now, reason: 'regressed in production' }))
    if (after === 'incident')
      on(times.mergedAt + 60_000, (log, now) => log.change.incident({ when: now, severity: 'minor' }))
  }
  return writes.sort((a, b) => a.at - b.at)
}

/**
 * Runs `write` with the wall clock reading `at`: the handle stamps most events with the wall clock, so a run of a past
 * day reads that day only when the clock does too. The writing is synchronous, so nothing else runs meanwhile.
 */
function writingAt(at: number, write: () => void): void {
  const wall = Date.now
  Date.now = () => at
  try {
    write()
  } finally {
    Date.now = wall
  }
}

/**
 * Writes one run into the folder, up to the moment the demo is read at. An opened answer lists its runs by their ids, so
 * the newest run (`nth` 0) takes the first one, and the runs it keeps are the ones the board plays.
 */
async function writeRun(demo: DemoRun, nth: number, runtimeDir: string, repoRoot: string): Promise<void> {
  const strict = demo.process === 'vinaya-strict'
  const cursor = { at: demo.startedAt }
  const log = connect({
    runId: `demo-${String(nth).padStart(4, '0')}-${demo.run.task}`,
    repository: MOCK_REPOSITORY,
    runtimeDir,
    repoRoot,
    workRef: strict ? String(demo.run.task) : `${demo.process === 'gsd' ? 'Phase' : 'Task'} ${demo.run.task % 1_000}`,
    processName: strict ? 'vinaya' : demo.process,
    serviceVersion: demo.version,
    provenance: strict ? 'governed' : 'reported',
    identity: {
      runnerName: strict ? 'vinaya' : 'claude-code',
      flowId: demo.process,
      flowVersion: demo.version,
      ci: false
    },
    timers: { now: () => cursor.at, setTimeout: () => undefined, clearTimeout: () => {} }
  })
  for (const { at: moment, write } of writesOf(demo)) {
    if (moment > NOW) break
    cursor.at = moment
    writingAt(moment, () => write(log, moment))
  }
  await log.shutdown()
}

// ---------------------------------------------------------------------------
// Reading the Log back, as Studio's Statistics service does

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
  sources: [{ name: 'Demo Log', reached: true, detail: 'the demo folder' }]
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
    for (const [nth, demo] of runs.entries()) await writeRun(demo, nth, runtimeDir, repoRoot)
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
      STATISTICS_ANSWER_IDS.map((id) => {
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

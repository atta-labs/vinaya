import { connect, type LogHandle, type SpanParent } from '@attalabs/vinaya-log-sdk'
import {
  MOCK_REPOSITORY,
  mockBlocks,
  type MockFinding,
  mockPullRequest,
  type MockRound,
  type MockRun,
  type MockSeat,
  mockTimes,
  mockTokens,
  mockVariety
} from '@vinaya/mission-control'
import type { StatisticsProcess } from '@vinaya/statistics'

/**
 * The demo's Log writer: one made-up run's script, written record by record through the Log SDK's own writer. Both demo
 * scripts use it, so the board's demo and Statistics' demo read the same records.
 */

export type DemoRun = {
  run: MockRun
  process: StatisticsProcess
  version: string
  startedAt: number
  /** Whether a finding the developer marked fixed comes back in the next round. */
  returns?: boolean
  /** What happened to the merged change later. */
  after?: 'reverted' | 'incident'
  /** The releases that ran it, where the reader of the Log is to show them. */
  ran?: { runnerVersion: string; cliVersion: string; flowId: string }
}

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

/** A script's step kinds as an agent's hooks name them in the Log, where the two differ. */
const STEP_KINDS: Record<string, string> = {
  'running tests': 'running_tests',
  'type-checking': 'type_checking',
  'running git': 'git'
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
    if (round.uncounted !== seat)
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
      work: {
        title: run.title,
        ...(strict
          ? {
              tracker: 'github',
              url: `https://github.com/${MOCK_REPOSITORY}/issues/${run.task}`,
              group: run.group,
              milestone: run.milestone,
              sources: [...run.sources]
            }
          : {})
      },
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
            kind: STEP_KINDS[step.kind] ?? step.kind,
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
    // The pull request's own checks, green on each push the local checks passed.
    if (strict) on(when.checked + 2, (log, now) => log.checks.ci({ result: 'green', endTime: now }))
    if (n === 1 && strict)
      on(when.checked + 1, (log) => {
        const change = String(mockPullRequest(run))
        const commit = run.task.toString(16).padStart(40, 'c')
        log.change.opened({ change, commit, link: `https://github.com/${MOCK_REPOSITORY}/pull/${change}` })
        // Now and then a CI check fails and then passes on the same commit, with nothing pushed in between.
        const flaky = mockVariety(run.task, 1, 52)
        if (flaky < 0.1) {
          const name = flaky < 0.06 ? 'Build, lint & typecheck' : 'Sandbox conformance (Linux)'
          log.checks.ci({ result: 'red', failing: [name] })
          log.checks.notPassed({ name, result: 'failed' })
        }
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
          // A reviewer that asks a person a question does not approve.
          verdict:
            round.ruling?.by === seat
              ? 'escalate'
              : reported.some((each) => each.seat === seat && mockBlocks(each.finding))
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
          recurring: again ? [again] : [],
          openIds: blocking,
          carriedIds: again ? [again] : [],
          newIds: ids.filter((id) => id !== again),
          resolvedIds: earlier.filter((id) => id !== again),
          reopenedIds: []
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
        outcome: when.outcome,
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
    // A run that stopped itself parks for a person; an approved one is over.
    if (strict) log.run.exited(green ? { kind: 'finished', code: 0 } : { kind: 'paused', code: 0 })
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
export function writingAt(at: number, write: () => void): void {
  const wall = Date.now
  Date.now = () => at
  try {
    write()
  } finally {
    Date.now = wall
  }
}

/**
 * Writes one run into the folder, under the id given, as far as `until` (ms).
 */
export async function writeRun(
  demo: DemoRun,
  { runId, runtimeDir, repoRoot, until }: { runId: string; runtimeDir: string; repoRoot: string; until: number }
): Promise<void> {
  const strict = demo.process === 'vinaya-strict'
  const cursor = { at: demo.startedAt }
  const log = connect({
    runId,
    repository: MOCK_REPOSITORY,
    runtimeDir,
    repoRoot,
    workRef: strict ? String(demo.run.task) : `${demo.process === 'gsd' ? 'Phase' : 'Task'} ${demo.run.task % 1_000}`,
    processName: strict ? 'vinaya' : demo.process,
    serviceVersion: demo.version,
    provenance: strict ? 'governed' : 'reported',
    identity: {
      runnerName: strict ? 'vinaya' : 'claude-code',
      ...demo.ran,
      flowId: demo.process,
      flowVersion: demo.version,
      ci: false
    },
    timers: { now: () => cursor.at, setTimeout: () => undefined, clearTimeout: () => {} }
  })
  for (const { at: moment, write } of writesOf(demo)) {
    if (moment > until) break
    cursor.at = moment
    writingAt(moment, () => write(log, moment))
  }
  await log.shutdown()
}

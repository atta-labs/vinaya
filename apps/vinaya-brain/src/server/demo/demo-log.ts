import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { connect, type LogHandle, type SpanParent } from '@attalabs/vinaya-log-sdk'

/**
 * The demo Log: the one made-up thing behind the Brain's demo pages. Every record here is written by the Log SDK's own
 * writer (`connect`) through its typed handle, into a local-copy folder, exactly as a real run writes; everything that
 * reads it afterwards (the Statistics collector and summaries, Mission Control's reading) is the real code a real
 * repository's Log goes through. Nothing here builds a record by hand.
 *
 * Two writers share one folder: `writeDemoHistory` writes finished runs over the last ninety days, and
 * `startDemoPlay` keeps a few tasks running, step by step on a timer.
 */

/** The demo repository, `owner/repo`; its local copy is `<runtimeDir>/logs/vinaya-demo-acme-shop`. */
export const DEMO_REPOSITORY = 'vinaya-demo/acme-shop'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

type Process = 'vinaya-strict' | 'superpowers' | 'gsd'
type Ending = 'green' | 'escalated' | 'paused' | 'stopped'

type Seat = { seat: string; model: string; provider: string; codingAgent: string }

const seat = (name: string, model: string): Seat => ({
  seat: name,
  model,
  provider: model.startsWith('gpt') ? 'openai' : 'anthropic',
  codingAgent: model.startsWith('gpt') ? 'codex' : 'claude-code'
})

/** Dollars per million input and output tokens, for the estimated cost a turn records. */
const PRICES: Record<string, { input: number; output: number }> = {
  'claude-opus-4-5': { input: 5, output: 25 },
  'claude-sonnet-4-5': { input: 3, output: 15 },
  'claude-haiku-4-5': { input: 1, output: 5 },
  'gpt-5-codex': { input: 1.25, output: 10 }
}

// ---------------------------------------------------------------------------
// A deterministic source of variety

/** A small seeded generator, so the same seed always writes the same Log. */
function seeded(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

type Rng = () => number
const between = (rng: Rng, low: number, high: number): number => Math.round(low + rng() * (high - low))
const pick = <T>(rng: Rng, items: readonly T[]): T => items[Math.floor(rng() * items.length)] as T

// ---------------------------------------------------------------------------
// A run's plan: what happened in it, decided before anything is written

type Finding = { id: string; severity: string; place: string; blocking: boolean; seat: string }
type Usage = { input: number; output: number; cache: number; cost: number | null; unknown?: string }
type Turn = { seat: Seat; ms: number; usage: Usage }
type Step = { tool: string; kind: string; target: string; ms: number; linesAdded?: number; linesRemoved?: number }

type RoundPlan = {
  developer: Turn
  steps: Step[]
  confidence: number | null
  extraTurn: boolean
  checks: { ran: number; skipped: number; failed: string[]; ms: number } | null
  /** A wait inside the round, after the developer's turn: on a person when `person`. */
  pause: { why: string; ms: number; person: boolean; check?: 'holds' | 'not_proven' } | null
  reviewers: (Turn & { verdict: string })[]
  findings: Finding[]
  compared: {
    open: string[]
    resolved: string[]
    new: string[]
    recurring: string[]
    openIds: string[]
    carriedIds: string[]
    newIds: string[]
    resolvedIds: string[]
    reopenedIds: string[]
  } | null
  files: number | null
  linesAdded: number | null
  linesRemoved: number | null
  outcome: string
}

type RunPlan = {
  runId: string
  process: Process
  version: string
  ref: string
  title: string
  seats: Seat[]
  rounds: RoundPlan[]
  ending: Ending
  /** The pull request a green vinaya-strict run opens. */
  pr: number | null
  /** What happened after the run, measured from its end: a merge, a close, a revert, an incident. */
  after: { kind: 'merged' | 'closed' | 'reverted' | 'incident'; ms: number }[]
}

const CHECK_NAMES = [
  'vinaya/typecheck',
  'vinaya/biome',
  'vinaya/unit-tests',
  'vinaya/doc-coverage',
  'atta-labs/ui-rules'
] as const

const CHECK_VERSIONS: Record<string, string> = {
  'vinaya/typecheck': '1.4.0',
  'vinaya/biome': '2.1.3',
  'vinaya/unit-tests': '1.9.2',
  'vinaya/doc-coverage': '0.7.0',
  'atta-labs/ui-rules': '1.2.1'
}

const FILES = [
  'src/cart/total.ts',
  'src/cart/discounts.ts',
  'src/checkout/address-form.tsx',
  'src/checkout/payment-step.tsx',
  'src/catalog/search.ts',
  'src/catalog/filters.ts',
  'src/orders/refunds.ts',
  'src/auth/session.ts',
  'src/inventory/stock.ts',
  'src/emails/receipt.tsx'
]

function usageOf(rng: Rng, model: string, scale: number, unknown?: string): Usage {
  if (unknown !== undefined) return { input: 0, output: 0, cache: 0, cost: null, unknown }
  const input = between(rng, 30_000, 160_000) * scale
  const output = between(rng, 2_500, 18_000) * scale
  const cache = between(rng, 120_000, 900_000) * scale
  const price = PRICES[model]
  const cost =
    price === undefined
      ? null
      : Math.round(((input + cache * 0.1) * price.input + output * price.output) / 10_000) / 100
  return { input, output, cache, cost }
}

function stepsOf(rng: Rng, focus: string): Step[] {
  return [
    { tool: 'Read', kind: 'reading', target: focus, ms: between(rng, 20_000, 60_000) },
    { tool: 'Grep', kind: 'searching', target: 'src', ms: between(rng, 10_000, 30_000) },
    {
      tool: 'Edit',
      kind: 'editing',
      target: focus,
      ms: between(rng, 60_000, 240_000),
      linesAdded: between(rng, 6, 60),
      linesRemoved: between(rng, 0, 25)
    },
    { tool: 'Bash', kind: 'running tests', target: `bun test ${focus.replace(/\.tsx?$/, '.test.ts')}`, ms: 90_000 }
  ]
}

type VinayaShape = {
  process: 'vinaya-strict'
  version: string
  daysAgo: number
  task: number
  title: string
  rounds: number
  ending: Ending
  /** Files the last round changed. */
  files: number
  developer: Seat
  reviewers: Seat[]
  after?: 'reverted' | 'incident'
}

/** A vinaya-strict run: a developer turn, local checks and every reviewer, round after round. */
function planVinaya(shape: VinayaShape, runId: string, rng: Rng): RunPlan {
  const rounds: RoundPlan[] = []
  let open: Finding[] = []
  const focus = pick(rng, FILES)
  for (let n = 1; n <= shape.rounds; n += 1) {
    const last = n === shape.rounds
    const passes = last && (shape.ending === 'green' || shape.ending === 'paused')
    const recurring = shape.ending === 'stopped' && n > 1 ? open.filter((f) => f.blocking).slice(0, 1) : []
    const fresh: Finding[] =
      passes || recurring.length > 0
        ? []
        : Array.from({ length: between(rng, 1, 3) }, (_, i) => {
            const by = pick(rng, shape.reviewers).seat
            const severity = pick(rng, ['BLOCKER', 'MAJOR', 'MAJOR', 'MINOR'])
            return {
              id: `F-${shape.task}-${n}-${i + 1}`,
              severity,
              place: `${pick(rng, FILES)}:${between(rng, 8, 240)}`,
              blocking: severity !== 'MINOR',
              seat: by
            }
          })
    const nit: Finding[] =
      passes && rng() < 0.4
        ? [
            {
              id: `F-${shape.task}-${n}-nit`,
              severity: 'MINOR',
              place: `${focus}:${between(rng, 8, 120)}`,
              blocking: false,
              seat: pick(rng, shape.reviewers).seat
            }
          ]
        : []
    const findings = [...recurring, ...fresh, ...nit]
    const escalates = last && shape.ending === 'escalated'
    const reviewers = shape.reviewers.map((reviewer) => {
      const mine = findings.filter((f) => f.seat === reviewer.seat && f.blocking)
      const verdict =
        escalates && reviewer.seat === 'security'
          ? 'changes_requested'
          : mine.length > 0 || (recurring.length > 0 && recurring[0]?.seat === reviewer.seat)
            ? 'changes_requested'
            : 'approve'
      return {
        seat: reviewer,
        ms: between(rng, 3 * MINUTE, 9 * MINUTE),
        usage: usageOf(rng, reviewer.model, 1),
        verdict
      }
    })
    const failing = !passes && rng() < 0.6 ? [pick(rng, CHECK_NAMES)] : []
    const files = last ? shape.files : between(rng, 1, Math.max(2, shape.files + 2))
    rounds.push({
      developer: {
        seat: shape.developer,
        ms: between(rng, 6 * MINUTE, 22 * MINUTE),
        usage: usageOf(rng, shape.developer.model, n === 1 ? 2 : 1)
      },
      steps: stepsOf(rng, focus),
      // Round one states no confidence now and then: an honest gap in the comparison.
      confidence: n === 1 && rng() < 0.3 ? null : passes ? between(rng, 78, 96) : between(rng, 52, 88),
      extraTurn: n > 1 && rng() < 0.25,
      checks: { ran: 14, skipped: 1, failed: failing, ms: between(rng, 40_000, 180_000) },
      pause:
        shape.ending === 'paused' && last
          ? { why: 'developer_turn_needs_ruling', ms: between(rng, 4 * HOUR, 9 * HOUR), person: true }
          : null,
      reviewers: shape.ending === 'paused' && last ? [] : reviewers,
      findings: shape.ending === 'paused' && last ? [] : findings,
      compared:
        n === 1 || (shape.ending === 'paused' && last)
          ? null
          : {
              open: findings.filter((f) => f.blocking).map((f) => f.id),
              resolved: open.filter((f) => !recurring.includes(f)).map((f) => f.id),
              new: fresh.map((f) => f.id),
              recurring: recurring.map((f) => f.id),
              openIds: findings.filter((f) => f.blocking).map((f) => f.id),
              carriedIds: recurring.filter((f) => f.blocking).map((f) => f.id),
              newIds: fresh.filter((f) => f.blocking).map((f) => f.id),
              resolvedIds: open.filter((f) => f.blocking && !recurring.includes(f)).map((f) => f.id),
              reopenedIds: []
            },
      files,
      linesAdded: files * between(rng, 8, 40),
      linesRemoved: files * between(rng, 1, 15),
      outcome: passes ? 'green' : escalates ? 'escalated' : 'changes_requested'
    })
    open = findings.filter((f) => f.blocking)
  }
  const after: RunPlan['after'] = []
  if (shape.ending === 'green') {
    after.push({ kind: 'merged', ms: between(rng, 20 * MINUTE, 5 * HOUR) })
    if (shape.after === 'reverted') after.push({ kind: 'reverted', ms: 2 * DAY })
    if (shape.after === 'incident') after.push({ kind: 'incident', ms: 30 * HOUR })
  }
  // A finished run that did not merge is closed a day later, so the board keeps only the tasks the play is running.
  if (shape.ending !== 'green') after.push({ kind: 'closed', ms: DAY })
  return {
    runId,
    process: 'vinaya-strict',
    version: shape.version,
    ref: String(shape.task),
    title: shape.title,
    seats: [shape.developer, ...shape.reviewers],
    rounds,
    ending: shape.ending,
    pr: shape.ending === 'green' ? shape.task + 600 : null,
    after
  }
}

type HookShape = {
  process: 'superpowers' | 'gsd'
  version: string
  daysAgo: number
  ref: string
  title: string
  rounds: number
  ending: 'green' | 'escalated'
  implementer: Seat
  reviewer: Seat
  /** Why the reviewer's usage was not reported, when it was not. */
  usageUnknown?: string
}

/**
 * A run a coding agent's hooks record for Superpowers or GSD: the hooks see each agent and each verdict, never local
 * checks, a stated confidence or the size of a change, so those read unknown for these processes.
 */
function planHook(shape: HookShape, runId: string, rng: Rng): RunPlan {
  const rounds: RoundPlan[] = []
  for (let n = 1; n <= shape.rounds; n += 1) {
    const last = n === shape.rounds
    const approve = last && shape.ending === 'green'
    const reviewerSeat =
      shape.process === 'superpowers' && n > 1 ? { ...shape.reviewer, seat: 're-reviewer' } : shape.reviewer
    const severities = approve ? (rng() < 0.3 ? ['Minor'] : []) : [pick(rng, ['Critical', 'Important']), 'Minor']
    const findings = severities.map((severity, i) => ({
      id: String(i + 1),
      severity,
      place: '',
      blocking: severity !== 'Minor',
      seat: reviewerSeat.seat
    }))
    rounds.push({
      developer: {
        seat: shape.implementer,
        ms: between(rng, 8 * MINUTE, 30 * MINUTE),
        usage: usageOf(rng, shape.implementer.model, n === 1 ? 2 : 1)
      },
      steps: stepsOf(rng, pick(rng, FILES)),
      confidence: null,
      extraTurn: false,
      checks: null,
      pause: null,
      reviewers: [
        {
          seat: reviewerSeat,
          ms: between(rng, 3 * MINUTE, 10 * MINUTE),
          usage: usageOf(rng, reviewerSeat.model, 1, shape.usageUnknown),
          verdict: approve ? 'approve' : 'changes_requested'
        }
      ],
      findings,
      compared: null,
      files: null,
      linesAdded: null,
      linesRemoved: null,
      outcome: approve ? 'green' : last ? 'escalated' : 'changes_requested'
    })
  }
  return {
    runId,
    process: shape.process,
    version: shape.version,
    ref: shape.ref,
    title: shape.title,
    seats: [shape.implementer, shape.reviewer],
    rounds,
    ending: shape.ending,
    pr: null,
    after: []
  }
}

// ---------------------------------------------------------------------------
// A plan as beats: each beat writes through the handle at one moment, then the run waits before the next

type Beat = { write: (log: LogHandle, now: number) => void; waitMs: number }

/**
 * The run's beats, each wait the plan's own duration. A live run (the play) moves `PLAY_SCALE` times as fast and has its
 * person answer a pause; a history run's pause is left waiting until the run's own end closes it.
 */
function beatsOf(plan: RunPlan, live = false): Beat[] {
  const scale = live ? PLAY_SCALE : 1
  const beats: Beat[] = []
  const wait = (ms: number): number => Math.max(1, Math.round(ms * scale))
  const beat = (waitMs: number, write: Beat['write']): void => {
    beats.push({ write, waitMs: wait(waitMs) })
  }
  const vinaya = plan.process === 'vinaya-strict'
  const stage = (log: LogHandle, to: string, round: number): void => {
    if (vinaya) log.run.stageChanged({ to, round })
  }
  let runStart = 0

  beat(20_000, (log, now) => {
    runStart = now
    log.run.started({
      process: plan.process,
      processVersion: plan.version,
      work: { title: plan.title },
      ...(vinaya ? { roundLimit: 4 } : {}),
      seats: plan.seats.map((s) => ({ seat: s.seat, model: s.model })),
      startTime: now
    })
  })

  plan.rounds.forEach((round, index) => {
    const n = index + 1
    const agents = new Map<string, SpanParent>()
    const steps: SpanParent[] = []
    let turnStart = 0
    beat(5_000, (log, now) => {
      log.round.started({ number: n, key: `round:${n}`, startTime: now })
      stage(log, 'develop', n)
    })
    beat(15_000, (log, now) => {
      turnStart = now
      agents.set(
        'developer',
        log.agent.sent({
          seat: round.developer.seat.seat,
          model: round.developer.seat.model,
          provider: round.developer.seat.provider,
          codingAgent: round.developer.seat.codingAgent,
          effort: 'high',
          round: n,
          key: `agent:${round.developer.seat.seat}:${n}`,
          startTime: now
        })
      )
    })
    round.steps.forEach((step, i) => {
      beat(step.ms, (log, now) => {
        steps[i] = log.agent.stepStarted({
          tool: step.tool,
          kind: step.kind,
          target: step.target,
          callId: `call-${n}-${i + 1}`,
          ...(step.linesAdded === undefined ? {} : { linesAdded: step.linesAdded }),
          ...(step.linesRemoved === undefined ? {} : { linesRemoved: step.linesRemoved }),
          parent: agents.get('developer') as SpanParent,
          startTime: now
        })
      })
      beat(4_000, (log, now) => {
        log.agent.stepEnded(steps[i] as SpanParent, {
          endTime: now,
          ...(step.kind === 'running tests' ? { exitCode: 0 } : {})
        })
      })
    })
    beat(Math.max(10_000, round.developer.ms - round.steps.reduce((s, x) => s + x.ms, 0)), () => {})
    beat(5_000, (log, now) => {
      const developer = agents.get('developer') as SpanParent
      recordUsage(log, developer, round.developer.usage)
      if (round.confidence !== null)
        log.agent.confidenceStated({
          agent: developer,
          confidence: round.confidence,
          reason: round.confidence >= 80 ? 'objectives met and tests cover the change' : 'one edge case is untested',
          afterExtraTurn: round.extraTurn
        })
      log.agent.returned({
        agent: developer,
        outcome: 'round pushed',
        responseModel: round.developer.seat.model,
        endTime: now
      })
      log.phase.ended({ phase: 'developer', startTime: turnStart, endTime: now })
    })

    const checks = round.checks
    if (checks !== null) {
      let checksStart = 0
      beat(checks.ms, (log, now) => {
        checksStart = now
        stage(log, 'local_checks', n)
      })
      beat(5_000, (log, now) => {
        log.checks.ran({
          where: 'local',
          ran: checks.ran,
          passed: checks.ran - checks.skipped - checks.failed.length,
          failed: checks.failed.length,
          skipped: checks.skipped,
          failedNames: checks.failed,
          startTime: checksStart,
          endTime: now
        })
        for (const name of checks.failed)
          log.checks.notPassed({
            name,
            version: CHECK_VERSIONS[name] as string,
            result: 'failed',
            reason: 'the check reported errors'
          })
        log.checks.read({ round: n, green: checks.failed.length === 0 })
        log.phase.ended({ phase: 'local checks', startTime: checksStart, endTime: now })
      })
    }

    const pause = round.pause
    if (pause !== null) {
      let asked: SpanParent | undefined
      let advisorStartedAt = 0
      let checkStartedAt = 0
      const key = `question:round:${n}`
      const advice = { key, issue: Number(plan.ref), round: n, adviceId: `advice:round:${n}` }
      beat(pause.check ? 45_000 : pause.ms, (log, now) => {
        stage(log, 'paused_principal', n)
        log.run.paused({ round: n, why: pause.why, startTime: now })
        if (pause.person)
          asked = log.person.asked({
            kind: 'authority',
            key,
            why: pause.why,
            decision: 'ruling',
            howToAnswer: `vinaya pr rule ${plan.ref} --kind <kind> --file <ruling.md>`,
            startTime: now
          })
        if (pause.check) {
          advisorStartedAt = now
          log.advice.asked(advice)
        }
      })
      const outcome = pause.check
      if (outcome) {
        beat(40_000, (log, now) => {
          checkStartedAt = now
          log.advice.answered({
            ...advice,
            outcome: 'ruling',
            agent: 'claude-code',
            model: SONNET,
            durationMs: now - advisorStartedAt,
            inputTokens: 2800,
            outputTokens: 320,
            cacheReadInputTokens: 0
          })
        })
        beat(pause.ms, (log, now) =>
          log.advice.checked({
            ...advice,
            outcome,
            agent: 'codex',
            model: CODEX,
            durationMs: now - checkStartedAt,
            inputTokens: 1900,
            outputTokens: 190,
            cacheReadInputTokens: 0
          })
        )
      }
      if (live)
        beat(10_000, (log, now) => {
          if (outcome)
            log.advice.decided({
              ...advice,
              decision: outcome === 'holds' ? 'accepted' : 'other_ruling',
              by: 'principal'
            })
          if (asked !== undefined)
            log.person.answered({
              kind: 'authority',
              spanId: asked.spanId,
              answer: 'go_on',
              by: 'principal',
              endTime: now
            })
          log.run.resumed({ by: 'person', round: n, endTime: now })
          stage(log, 'develop', n)
        })
    }

    if (round.reviewers.length > 0) {
      let reviewStart = 0
      beat(5_000, (log, now) => {
        reviewStart = now
        stage(log, 'review', n)
        for (const reviewer of round.reviewers)
          agents.set(
            reviewer.seat.seat,
            log.agent.sent({
              seat: reviewer.seat.seat,
              model: reviewer.seat.model,
              provider: reviewer.seat.provider,
              codingAgent: reviewer.seat.codingAgent,
              effort: 'medium',
              round: n,
              key: `agent:${reviewer.seat.seat}:${n}`,
              startTime: now
            })
          )
      })
      const ordered = [...round.reviewers].sort((a, b) => a.ms - b.ms)
      ordered.forEach((reviewer, i) => {
        const previous = i === 0 ? 0 : (ordered[i - 1] as Turn).ms
        beat(reviewer.ms - previous, () => {})
        beat(2_000, (log, now) => {
          const ref = agents.get(reviewer.seat.seat) as SpanParent
          recordUsage(log, ref, reviewer.usage)
          log.agent.returned({ agent: ref, outcome: 'verdict', responseModel: reviewer.seat.model, endTime: now })
        })
      })
      beat(5_000, (log, now) => {
        log.review.verdicts({
          seats: round.reviewers.map((r) => ({ seat: r.seat.seat, verdict: r.verdict })),
          blockingCount: round.findings.filter((f) => f.blocking).length,
          findings: round.findings
        })
        if (round.compared !== null) log.review.findingsCompared(round.compared)
        log.phase.ended({ phase: 'review', startTime: reviewStart, endTime: now })
      })
    }

    const closes = round.reviewers.length > 0
    if (closes)
      beat(10_000, (log, now) => {
        log.round.ended({
          ...(round.files === null ? {} : { filesChanged: round.files }),
          ...(round.linesAdded === null ? {} : { linesAdded: round.linesAdded }),
          ...(round.linesRemoved === null ? {} : { linesRemoved: round.linesRemoved }),
          outcome: round.outcome,
          endTime: now
        })
      })
  })

  const rounds = plan.rounds.length
  const files = plan.rounds.reduce((s, r) => s + (r.files ?? 0), 0)
  if (plan.ending === 'green' && vinaya && plan.pr !== null) {
    const pr = plan.pr
    beat(60_000, (log) => {
      log.run.stageChanged({ to: 'ready_push', round: rounds })
      log.change.saved({ branch: `task/${plan.ref}`, commit: commitOf(plan.runId) })
      log.change.pushed({ result: 'passed', picked: 38, failed: 0, ms: 52_000 })
    })
    let ciStart = 0
    beat(4 * MINUTE, (log, now) => {
      ciStart = now
      log.run.stageChanged({ to: 'pr_opened', round: rounds })
      log.change.opened({
        change: String(pr),
        commit: commitOf(plan.runId),
        link: `https://github.com/${DEMO_REPOSITORY}/pull/${pr}`
      })
      // Now and then a CI check fails and then passes on the same commit, with nothing pushed in between.
      if (pr % 4 === 0) {
        log.checks.ci({ result: 'red', failing: ['Build, lint & typecheck'] })
        log.checks.notPassed({ name: 'Build, lint & typecheck', result: 'failed' })
      }
      log.run.stageChanged({ to: 'required_ci', round: rounds })
    })
    beat(5_000, (log, now) => {
      log.checks.ci({ result: 'green', failing: [], waitMs: now - ciStart, startTime: ciStart, endTime: now })
    })
  }
  beat(5_000, (log, now) => {
    if (plan.ending === 'green') log.run.stopRuleMet({ rule: 'approved' })
    if (plan.ending === 'escalated') log.run.stopRuleMet({ rule: 'escalated' })
    if (plan.ending === 'stopped') log.run.stopRuleMet({ rule: 'same_finding' })
    log.run.ended({
      rounds,
      totalMs: now - runStart,
      ...(plan.ending === 'green' ? { timeToGreenMs: now - runStart } : {}),
      ...(vinaya ? { filesChanged: files } : {}),
      outcome: plan.ending === 'green' ? 'ready' : 'stopped'
    })
    if (vinaya && plan.ending !== 'paused') log.run.exited({ kind: 'finished', code: 0 })
  })
  for (const next of plan.after) {
    beat(next.ms, (log, now) => {
      if (next.kind === 'merged') log.change.merged({ when: now, by: 'maintainer' })
      if (next.kind === 'closed') log.change.closed({ when: now, by: 'maintainer' })
      if (next.kind === 'reverted')
        log.change.reverted({ when: now, reason: 'checkout totals regressed in production' })
      if (next.kind === 'incident') log.change.incident({ when: now, severity: 'minor' })
    })
  }
  return beats
}

function recordUsage(log: LogHandle, agent: SpanParent, usage: Usage): void {
  if (usage.unknown !== undefined) {
    log.usage.recorded({ agent, unknownReason: usage.unknown })
    return
  }
  log.usage.recorded({
    agent,
    inputTokens: usage.input,
    outputTokens: usage.output,
    cacheReadInputTokens: usage.cache,
    ...(usage.cost === null ? { costUnknownReason: 'no_price' } : { cost: { amount: usage.cost, kind: 'estimated' } })
  })
}

function commitOf(runId: string): string {
  let hash = 0
  for (const c of runId) hash = (Math.imul(hash, 31) + c.charCodeAt(0)) >>> 0
  return hash.toString(16).padStart(8, '0').repeat(5)
}

// ---------------------------------------------------------------------------
// Writing at a moment

/**
 * Runs `write` with the wall clock reading `at`. The handle takes span times from its callers, but stamps most events
 * with the wall clock: a run written for a past day reads that day only when the clock does too. The writing is
 * synchronous, so no other code runs while the clock is held.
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

/** A folder with no settings files, outside the Log folder, for the writer's repository root. */
function emptyRepositoryRoot(runtimeDir: string): string {
  const root = join(runtimeDir, 'repository')
  mkdirSync(root, { recursive: true })
  return root
}

function connectDemo(plan: RunPlan, runtimeDir: string, now: () => number, live: boolean): LogHandle {
  return connect({
    runId: plan.runId,
    repository: DEMO_REPOSITORY,
    runtimeDir,
    repoRoot: emptyRepositoryRoot(runtimeDir),
    workRef: plan.ref,
    processName: plan.process === 'vinaya-strict' ? 'vinaya' : plan.process,
    serviceVersion: plan.version,
    provenance: plan.process === 'vinaya-strict' ? 'governed' : 'reported',
    identity: {
      runnerName: plan.process === 'vinaya-strict' ? 'vinaya' : 'claude-code',
      flowId: plan.process,
      flowVersion: plan.version,
      ci: false
    },
    timers: live
      ? {
          now,
          setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
          clearTimeout: (timer) => globalThis.clearTimeout(timer as ReturnType<typeof globalThis.setTimeout>)
        }
      : { now, setTimeout: () => undefined, clearTimeout: () => {} }
  })
}

// ---------------------------------------------------------------------------
// The history: finished runs over the last ninety days

const OPUS = 'claude-opus-4-5'
const SONNET = 'claude-sonnet-4-5'
const HAIKU = 'claude-haiku-4-5'
const CODEX = 'gpt-5-codex'

const strict = (
  daysAgo: number,
  task: number,
  title: string,
  rounds: number,
  ending: Ending,
  files: number,
  developer: string,
  version = '0.43.1',
  after?: VinayaShape['after']
): VinayaShape => ({
  process: 'vinaya-strict',
  version,
  daysAgo,
  task,
  title,
  rounds,
  ending,
  files,
  developer: seat('developer', developer),
  reviewers: [seat('code-reviewer', developer === CODEX ? SONNET : CODEX), seat('security', OPUS)],
  ...(after === undefined ? {} : { after })
})

const HISTORY: readonly (VinayaShape | HookShape)[] = [
  strict(0.6, 1488, 'Cart total rounds half-cents up', 1, 'green', 2, SONNET),
  strict(1.4, 1486, 'Discount codes stack past the cap', 2, 'green', 3, OPUS),
  strict(2.3, 1483, 'Address form loses the postcode on back', 1, 'green', 1, SONNET),
  strict(3.8, 1479, 'Search ignores accented product names', 2, 'green', 3, CODEX),
  strict(5.1, 1477, 'Refund email shows the wrong currency', 3, 'green', 2, HAIKU, '0.43.1', 'reverted'),
  strict(6.9, 1474, 'Stock count goes negative on double checkout', 2, 'escalated', 4, OPUS),
  strict(8.2, 1471, 'Session expires during payment', 1, 'green', 2, SONNET, '0.42.0'),
  strict(10.5, 1468, 'Filters reset when paging the catalog', 2, 'green', 6, OPUS, '0.42.0', 'incident'),
  strict(13.7, 1462, 'Receipt template breaks on long names', 2, 'paused', 3, CODEX, '0.42.0'),
  strict(16.4, 1459, 'Gift cards apply after tax', 1, 'green', 1, HAIKU, '0.42.0'),
  strict(21.9, 1453, 'Payment step double-submits on slow networks', 3, 'stopped', 5, SONNET, '0.42.0'),
  strict(26.3, 1448, 'Inventory sync drops variants', 2, 'green', 9, OPUS, '0.42.0'),
  strict(44.0, 1421, 'Order history paginates twice', 2, 'green', 3, SONNET, '0.40.2'),
  strict(79.5, 1390, 'Checkout button stays disabled', 1, 'green', 2, OPUS, '0.40.2'),
  {
    process: 'superpowers',
    version: '5.1.0',
    daysAgo: 2.9,
    ref: 'Task 4',
    title: 'Wishlist sharing link',
    rounds: 1,
    ending: 'green',
    implementer: seat('implementer', SONNET),
    reviewer: seat('task-reviewer', OPUS)
  },
  {
    process: 'superpowers',
    version: '5.1.0',
    daysAgo: 7.6,
    ref: 'Task 2',
    title: 'Wishlist storage',
    rounds: 2,
    ending: 'green',
    implementer: seat('implementer', SONNET),
    reviewer: seat('task-reviewer', OPUS)
  },
  {
    process: 'superpowers',
    version: '5.0.2',
    daysAgo: 12.2,
    ref: 'Task 7',
    title: 'Product reviews moderation queue',
    rounds: 2,
    ending: 'escalated',
    implementer: seat('implementer', HAIKU),
    reviewer: seat('task-reviewer', SONNET)
  },
  {
    process: 'superpowers',
    version: '5.0.2',
    daysAgo: 19.4,
    ref: 'Task 1',
    title: 'Reviews data model',
    rounds: 1,
    ending: 'green',
    implementer: seat('implementer', OPUS),
    reviewer: seat('task-reviewer', SONNET)
  },
  {
    process: 'superpowers',
    version: '4.9.0',
    daysAgo: 61.0,
    ref: 'Task 3',
    title: 'Newsletter opt-in',
    rounds: 1,
    ending: 'green',
    implementer: seat('implementer', SONNET),
    reviewer: seat('task-reviewer', SONNET)
  },
  {
    process: 'gsd',
    version: '1.9.4',
    daysAgo: 4.4,
    ref: 'Phase 3',
    title: 'Loyalty points ledger',
    rounds: 2,
    ending: 'green',
    implementer: seat('gsd-executor', OPUS),
    reviewer: seat('gsd-verifier', CODEX),
    usageUnknown: 'no_usage_reported'
  },
  {
    process: 'gsd',
    version: '1.9.4',
    daysAgo: 9.8,
    ref: 'Phase 2',
    title: 'Loyalty tiers',
    rounds: 1,
    ending: 'green',
    implementer: seat('gsd-executor', SONNET),
    reviewer: seat('gsd-verifier', SONNET)
  },
  {
    process: 'gsd',
    version: '1.9.1',
    daysAgo: 17.3,
    ref: 'Phase 1',
    title: 'Loyalty sign-up',
    rounds: 3,
    ending: 'escalated',
    implementer: seat('gsd-executor', CODEX),
    reviewer: seat('gsd-verifier', SONNET),
    usageUnknown: 'no_usage_reported'
  },
  {
    process: 'gsd',
    version: '1.9.1',
    daysAgo: 24.6,
    ref: 'Phase 4',
    title: 'Points expiry job',
    rounds: 2,
    ending: 'green',
    implementer: seat('gsd-executor', SONNET),
    reviewer: seat('gsd-verifier', OPUS)
  },
  {
    process: 'gsd',
    version: '1.8.0',
    daysAgo: 73.2,
    ref: 'Phase 0',
    title: 'Loyalty discovery',
    rounds: 1,
    ending: 'green',
    implementer: seat('gsd-executor', SONNET),
    reviewer: seat('gsd-verifier', SONNET)
  }
]

/** The history's runs, each with its plan and the moment it started. */
function demoHistoryPlans(now: number): { plan: RunPlan; startedAt: number }[] {
  return HISTORY.map((shape, i) => {
    const rng = seeded(7919 * (i + 1))
    const runId = `demo-history-${String(i + 1).padStart(2, '0')}`
    const plan = shape.process === 'vinaya-strict' ? planVinaya(shape, runId, rng) : planHook(shape, runId, rng)
    return { plan, startedAt: now - Math.round(shape.daysAgo * DAY) }
  })
}

/**
 * Writes the demo Log's finished runs into `runtimeDir`'s local copy: vinaya-strict, Superpowers and GSD runs over the
 * last ninety days, every one through `connect` and the handle, every time derived from `now`. An event the run would
 * write after `now` (a merge days later) is left out.
 */
export async function writeDemoHistory(options: { runtimeDir: string; now: number }): Promise<void> {
  for (const { plan, startedAt } of demoHistoryPlans(options.now)) {
    const cursor = { at: startedAt }
    const log = connectDemo(plan, options.runtimeDir, () => cursor.at, false)
    for (const beat of beatsOf(plan)) {
      if (cursor.at >= options.now) break
      writingAt(cursor.at, () => beat.write(log, cursor.at))
      cursor.at += beat.waitMs
    }
    await log.shutdown()
  }
}

// ---------------------------------------------------------------------------
// The play: a few tasks always running

/** How much faster than the history's own durations the play moves: a twenty-minute turn takes thirty seconds. */
const PLAY_SCALE = 1 / 40

const PLAY_TASKS: readonly { task: number; title: string }[] = [
  { task: 1501, title: 'Saved carts survive sign-in' },
  { task: 1502, title: 'Shipping estimate for remote postcodes' },
  { task: 1503, title: 'Coupon field rejects lowercase codes' },
  { task: 1504, title: 'Out-of-stock badge lags the inventory' },
  { task: 1505, title: 'Order confirmation page flickers' },
  { task: 1506, title: 'Catalog sort by rating ties' },
  { task: 1507, title: 'Returns window counts weekends' },
  { task: 1508, title: 'Guest checkout keeps an empty account' },
  { task: 1509, title: 'Price filter rounds the upper bound down' },
  { task: 1510, title: 'Tax line missing on split shipments' },
  { task: 1511, title: 'Recently viewed shows deleted products' },
  { task: 1512, title: 'Payment retry loses the basket note' }
]

/** Each lane's shape of run: two rounds green, two runs with a pause, and a run that stops itself. */
const LANES: readonly { rounds: number; ending: Ending; developer: string; files: number }[] = [
  { rounds: 2, ending: 'green', developer: SONNET, files: 3 },
  { rounds: 2, ending: 'green', developer: OPUS, files: 2 },
  { rounds: 1, ending: 'green', developer: CODEX, files: 1 },
  { rounds: 3, ending: 'stopped', developer: SONNET, files: 4 }
]

/** Each lane reuses its own three tasks in turn, so the board holds a fixed number of tasks however long it runs. */
const TASKS_PER_LANE = 3

type Lane = { log: LogHandle; beats: Beat[]; next: number; dueAt: number; done: boolean }

function playPlan(laneIndex: number, cycle: number, started: number): RunPlan {
  const lane = LANES[laneIndex % LANES.length] as (typeof LANES)[number]
  const task = PLAY_TASKS[(laneIndex * TASKS_PER_LANE + (cycle % TASKS_PER_LANE)) % PLAY_TASKS.length] as {
    task: number
    title: string
  }
  const rng = seeded((started % 2_147_483_647) + laneIndex)
  const runId = `demo-play-${task.task}-${started.toString(36)}`
  const shape = strict(0, task.task, task.title, lane.rounds, lane.ending, lane.files, lane.developer)
  const plan = planVinaya(shape, runId, rng)
  if (laneIndex === 1 || laneIndex === 2) {
    // Two pauses wait for a person after the check, one with a usable answer and one with the answer held back.
    const first = plan.rounds[0]
    if (first !== undefined)
      first.pause = {
        why: 'developer_turn_needs_ruling',
        ms: 30 * MINUTE,
        person: true,
        check: laneIndex === 1 ? 'holds' : 'not_proven'
      }
  }
  // A green play run is merged soon after; a run that stopped itself is closed by a person.
  plan.after = plan.ending === 'green' ? [{ kind: 'merged', ms: 25 * MINUTE }] : [{ kind: 'closed', ms: 25 * MINUTE }]
  return plan
}

/**
 * Keeps four tasks running in `runtimeDir`'s local copy, each a run written through `connect` that moves on beat by
 * beat as `clock` passes; a lane whose run is over starts its next run, so the board always moves. The lanes start
 * at different places in their runs. `stop` ends the timer and flushes every handle; runs still open stay open.
 */
export function startDemoPlay(options: { runtimeDir: string; clock: () => number; tickMs?: number }): {
  stop(): void
} {
  const { runtimeDir, clock } = options
  const cycles = LANES.map(() => 0)

  const open = (laneIndex: number): Lane => {
    const started = clock()
    const plan = playPlan(laneIndex, cycles[laneIndex] as number, started)
    cycles[laneIndex] = (cycles[laneIndex] as number) + 1
    const log = connectDemo(plan, runtimeDir, clock, true)
    return { log, beats: beatsOf(plan, true), next: 0, dueAt: started, done: false }
  }

  const advance = (lane: Lane, now: number): void => {
    while (!lane.done && lane.dueAt <= now) {
      const beat = lane.beats[lane.next]
      if (beat === undefined) {
        lane.done = true
        break
      }
      writingAt(now, () => beat.write(lane.log, now))
      lane.next += 1
      lane.dueAt = now + beat.waitMs
    }
  }

  const lanes = LANES.map((_, i) => open(i))
  // Each lane starts a different number of beats in, written now, so the board opens with tasks at different stages.
  lanes.forEach((lane, i) => {
    const now = clock()
    // Leave the advice sessions to play at their own pace, even on the lane that opens closest to its pause.
    const ahead = i === 2 ? 15 : i * 9
    for (let k = 0; k < ahead && lane.next < lane.beats.length; k += 1) {
      const beat = lane.beats[lane.next] as Beat
      writingAt(now, () => beat.write(lane.log, now))
      lane.next += 1
    }
  })

  const tick = (): void => {
    const now = clock()
    lanes.forEach((lane, i) => {
      advance(lane, now)
      if (lane.done) {
        void lane.log.shutdown()
        lanes[i] = open(i)
        advance(lanes[i] as Lane, now)
      }
    })
  }
  tick()
  const timer = globalThis.setInterval(tick, options.tickMs ?? 1_000)
  const handle = timer as { unref?: () => void }
  if (typeof handle.unref === 'function') handle.unref()

  return {
    stop() {
      globalThis.clearInterval(timer)
      for (const lane of lanes) void lane.log.shutdown()
    }
  }
}

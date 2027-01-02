import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  blockingVerdict,
  cleanVerdict,
  escalateVerdict,
  fakeGate,
  fakeStats,
  fakeVerdicts,
  notMetVerdict,
  runScenario
} from './fakes'
import {
  assessRound,
  normalizeFailureSignature,
  recordDeveloperAttempt,
  renderPhaseBreakdown,
  renderTaskBudgetDetail,
  taskBudgetExceeded
} from './assess-round'
import { activeBudgetMs, isActiveBudgetPhase } from '../task-phase-history'
import { initialLoopState, SEVERITY_COLUMNS, V2_REVIEWED_BUDGETS } from './types'
import type { FindingObservation, LoopConfig, LoopState, Observations, ReviewedBudgets, TaskClock } from './types'

const CONFIG: LoopConfig = {
  loopId: 'loop-1',
  task: 414,
  reviewers: ['code-reviewer', 'security'],
  models: { 'code-reviewer': 'sonnet', security: 'sonnet' },
  maxRounds: 3,
  maxTaskMinutes: 180
}

function freshState() {
  return initialLoopState(CONFIG)
}

describe('assessRound — Part 1 (O1, O5): green path', () => {
  it('round one, CI green, two clean verdicts, every objective met → publish, byte-for-byte events', () => {
    const { events, decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [cleanVerdict('reviewer'), cleanVerdict('security')])
    ])

    expect(events).toEqual([
      {
        kind: 'dev_review_loop',
        payload: {},
        loop_id: 'loop-1',
        event: 'loop_started',
        task: 414,
        policy: {
          max_rounds: 3,
          reviewers: ['code-reviewer', 'security'],
          models: { 'code-reviewer': 'sonnet', security: 'sonnet' }
        }
      },
      { kind: 'dev_review_loop', payload: {}, loop_id: 'loop-1', event: 'round_started', round: 1, base_head: 'base1' },
      {
        kind: 'dev_review_loop',
        payload: {},
        loop_id: 'loop-1',
        event: 'gate_result_read',
        round: 1,
        head: 'head1',
        green: true
      },
      {
        kind: 'dev_review_loop',
        payload: {},
        loop_id: 'loop-1',
        event: 'verdicts_read',
        round: 1,
        head: 'head1',
        all_approve: true,
        blockers: 0,
        findings: [],
        reviewers: [
          { role: 'code-reviewer', outcome: 'approve', blockers: 0 },
          { role: 'security', outcome: 'approve', blockers: 0 }
        ]
      },
      {
        kind: 'dev_review_loop',
        payload: {},
        loop_id: 'loop-1',
        event: 'findings_compared',
        round: 1,
        open: [],
        resolved: [],
        new: [],
        recurring: []
      },
      {
        kind: 'dev_review_loop',
        payload: {},
        loop_id: 'loop-1',
        event: 'stop_condition_met',
        round: 1,
        condition: 'green'
      },
      {
        kind: 'dev_review_loop',
        payload: {},
        loop_id: 'loop-1',
        event: 'round_ended',
        round: 1,
        base_head: 'base1',
        head: 'head1',
        files_changed: 1,
        insertions: 1,
        deletions: 1,
        wall_ms: 1000,
        outcome: 'green'
      },
      {
        kind: 'dev_review_loop',
        payload: {},
        loop_id: 'loop-1',
        event: 'journal_finalized',
        rounds: 1,
        total_wall_ms: 1000,
        time_to_green_ms: 1000,
        files_changed_total: 1,
        final_head: 'head1',
        result: 'merged_ready'
      }
    ])
    expect(decisions).toEqual([{ type: 'dispatch_reviewers' }, { type: 'publish' }])
  })

  it('CI red on round one → dispatch_developer, no verdicts_read', () => {
    const { events, decisions } = runScenario(freshState(), [fakeGate(1, false)])

    expect(decisions).toEqual([{ type: 'dispatch_developer' }])
    expect(events.some((e) => e.event === 'verdicts_read')).toBe(false)
    expect(events.map((e) => e.event)).toEqual(['loop_started', 'round_started', 'gate_result_read', 'round_ended'])
  })

  it('one verdict ESCALATE → pause(escalation), spec §10.4 first row', () => {
    const { events, decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [escalateVerdict('reviewer'), cleanVerdict('security')])
    ])

    expect(decisions.at(-1)).toEqual({ type: 'pause', reason: 'escalation' })
    const kinds = events.map((e) => e.event)
    expect(kinds).toContain('stop_condition_met')
    expect(kinds).toContain('paused')
    // An escalation pause is a terminal event like
    // every other pause reason — it must close the journal, not leave the
    // task looking unfinished with no `journal_finalized` ever logged.
    expect(events.some((e) => e.event === 'journal_finalized' && 'result' in e && e.result === 'stopped')).toBe(true)
    const stop = events.find((e) => e.event === 'stop_condition_met')
    expect(stop).toMatchObject({ condition: 'escalated' })
    const paused = events.find((e) => e.event === 'paused')
    expect(paused).toMatchObject({ reason: 'escalation' })
  })

  it('a verdict with a blocking finding and all objectives met → dispatch_developer, round_ended changes_requested', () => {
    const { events, decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'blocker', state: 'open' }]),
        cleanVerdict('security')
      ])
    ])

    expect(decisions.at(-1)).toEqual({ type: 'dispatch_developer' })
    const ended = events.find((e) => e.event === 'round_ended')
    expect(ended).toMatchObject({ outcome: 'changes_requested' })
    expect(events.some((e) => e.event === 'stop_condition_met')).toBe(false)
  })
})

describe('assessRound — verdicts_read reviewers', () => {
  type Reviewers = { role: string; outcome: string; blockers: number }[]
  function reviewersOf(verdicts: Parameters<typeof fakeVerdicts>[1]): { reviewers: Reviewers; blockers: number } {
    const { events } = runScenario(freshState(), [fakeGate(1, true), fakeVerdicts(1, verdicts)])
    const read = events.find((e) => e.event === 'verdicts_read') as unknown as {
      reviewers: Reviewers
      blockers: number
    }
    return read
  }

  it('a blocking verdict reads changes_requested with one blocker, and the entries add up to blockers', () => {
    const read = reviewersOf([
      blockingVerdict('reviewer', [{ id: 'F1', severity: 'blocker', state: 'open' }]),
      cleanVerdict('security')
    ])
    expect(read.reviewers).toEqual([
      { role: 'code-reviewer', outcome: 'changes_requested', blockers: 1 },
      { role: 'security', outcome: 'approve', blockers: 0 }
    ])
    expect(read.reviewers.reduce((n, r) => n + r.blockers, 0)).toBe(read.blockers)
  })

  it('a configured role with no verdict reads not_reviewed with no blockers', () => {
    const read = reviewersOf([cleanVerdict('reviewer')])
    expect(read.reviewers).toEqual([
      { role: 'code-reviewer', outcome: 'approve', blockers: 0 },
      { role: 'security', outcome: 'not_reviewed', blockers: 0 }
    ])
    expect(read.reviewers.reduce((n, r) => n + r.blockers, 0)).toBe(read.blockers)
  })

  const TEST_FINDING = { id: 'T1', severity: 'blocker' as const, state: 'open' as const }

  it('given the returned verdicts beside folded ones, the record reads the returned and the decision the folded', () => {
    const { events, decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      {
        ...fakeVerdicts(1, [blockingVerdict('reviewer', [TEST_FINDING]), cleanVerdict('security')]),
        returned: [cleanVerdict('reviewer'), cleanVerdict('security')]
      } as never
    ])
    const read = events.find((e) => e.event === 'verdicts_read') as unknown as {
      reviewers: Reviewers
      blockers: number
      findings: unknown[]
      all_approve: boolean
    }
    expect(read.reviewers).toEqual([
      { role: 'code-reviewer', outcome: 'approve', blockers: 0 },
      { role: 'security', outcome: 'approve', blockers: 0 }
    ])
    expect(read.blockers).toBe(0)
    expect(read.findings).toEqual([])
    expect(read.all_approve).toBe(true)
    expect(decisions.at(-1)?.type).not.toBe('publish')
  })

  it('a reviewer’s own request for changes is recorded as returned, beside the test finding', () => {
    const own = blockingVerdict('reviewer', [{ id: 'F1', severity: 'blocker', state: 'open' }])
    const { events } = runScenario(freshState(), [
      fakeGate(1, true),
      {
        ...fakeVerdicts(1, [
          blockingVerdict('reviewer', [{ id: 'F1', severity: 'blocker', state: 'open' }, TEST_FINDING]),
          cleanVerdict('security')
        ]),
        returned: [own, cleanVerdict('security')]
      } as never
    ])
    const read = events.find((e) => e.event === 'verdicts_read') as unknown as {
      reviewers: Reviewers
      findings: { id: string }[]
    }
    expect(read.reviewers[0]).toEqual({ role: 'code-reviewer', outcome: 'changes_requested', blockers: 1 })
    expect(read.findings.map((f) => f.id)).toEqual(['F1'])
  })

  it('each finding names the seat of the reviewer that raised it', () => {
    const { events } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'C1', severity: 'major', state: 'open' }]),
        blockingVerdict('security', [{ id: 'S1', severity: 'major', state: 'open' }])
      ])
    ])
    const read = events.find((e) => e.event === 'verdicts_read') as unknown as {
      findings: { id: string; seat: string }[]
      reviewers: { role: string }[]
    }
    expect(read.findings.map((f) => [f.id, f.seat])).toEqual([
      ['C1', 'code-reviewer'],
      ['S1', 'security']
    ])
    expect(read.reviewers.map((r) => r.role)).toEqual(expect.arrayContaining(read.findings.map((f) => f.seat)))
  })

  it('each finding carries its category into the verdicts event, in id order, and an uncategorized one carries none', () => {
    const { events } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [
          { id: 'C1', severity: 'major', state: 'open', category: 'scope' },
          { id: 'C2', severity: 'major', state: 'open', category: 'test-honesty' }
        ]),
        blockingVerdict('security', [{ id: 'S1', severity: 'major', state: 'open' }])
      ])
    ])
    const read = events.find((e) => e.event === 'verdicts_read') as unknown as {
      findings: { id: string; category?: string }[]
    }
    expect(read.findings.map((f) => [f.id, f.category])).toEqual([
      ['C1', 'scope'],
      ['C2', 'test-honesty'],
      ['S1', undefined]
    ])
  })

  it('an ESCALATE verdict reads changes_requested with no counted blocker, matching the event count', () => {
    const read = reviewersOf([escalateVerdict('reviewer'), blockingVerdict('security', [])])
    expect(read.reviewers[0]).toEqual({ role: 'code-reviewer', outcome: 'changes_requested', blockers: 0 })
    expect(read.reviewers.reduce((n, r) => n + r.blockers, 0)).toBe(read.blockers)
  })
})

describe('assessRound — Part 2 (O3): objectives and confidence', () => {
  it('a NOT MET objective with zero findings → dispatch_developer, verdicts_read.all_approve false', () => {
    const { events, decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [notMetVerdict('reviewer', ['O1', 'O2']), cleanVerdict('security')])
    ])

    expect(decisions.at(-1)).toEqual({ type: 'dispatch_developer' })
    // The reviewer's own verdict is still APPROVE (findings alone don't drive
    // it here); `verdicts_read.all_approve` reflects the raw verdict values.
    const verdictsRead = events.find((e) => e.event === 'verdicts_read')
    expect(verdictsRead).toMatchObject({ all_approve: true })
  })

  it('round one never asks confidence', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true, { confidence: 'absent' }),
      fakeVerdicts(1, [cleanVerdict('reviewer'), cleanVerdict('security')])
    ])
    expect(decisions).toEqual([{ type: 'dispatch_reviewers' }, { type: 'publish' }])
  })

  it('round two asks confidence when green', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ]),
      fakeGate(2, true, { confidence: 'absent' })
    ])
    expect(decisions.at(-1)).toEqual({ type: 'ask_confidence' })
  })

  it('confidence 49 on round two → dispatch_developer reason confidence, no reviewers dispatched', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ]),
      fakeGate(2, true, { confidence: { value: 49 } })
    ])
    expect(decisions.at(-1)).toEqual({ type: 'dispatch_developer', reason: 'confidence' })
  })

  it('confidence 49 again after the extra turn → exit', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ]),
      fakeGate(2, true, { confidence: { value: 49 } }), // extra turn granted
      fakeGate(3, true, { confidence: { value: 49 } }) // extra turn consumed
    ])
    expect(decisions.at(-1)).toEqual({ type: 'pause', reason: 'confidence' })
  })

  it('confidence 75 on round two → dispatch_reviewers', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ]),
      fakeGate(2, true, { confidence: { value: 75 } })
    ])
    expect(decisions.at(-1)).toEqual({ type: 'dispatch_reviewers' })
  })

  it('confidence absent twice → pause', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ]),
      fakeGate(2, true, { confidence: 'absent' }),
      fakeGate(2, true, { confidence: 'absent' })
    ])
    expect(decisions.at(-1)).toEqual({ type: 'pause', reason: 'confidence' })
  })

  it('defeat: confidence exactly 50 dispatches reviewers, not below', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ]),
      fakeGate(2, true, { confidence: { value: 50 } })
    ])
    expect(decisions.at(-1)).toEqual({ type: 'dispatch_reviewers' })
  })

  it('defeat: confidence given on round one is recorded, ignored for branching', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true, { confidence: { value: 10 } }),
      fakeVerdicts(1, [cleanVerdict('reviewer'), cleanVerdict('security')])
    ])
    expect(decisions).toEqual([{ type: 'dispatch_reviewers' }, { type: 'publish' }])
  })
})

describe('assessRound — gate_result_read confidence fields (O1, O2)', () => {
  it('a first stated confidence on round two carries value/reason and extra_turn_spent: false', () => {
    const { events } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ]),
      fakeGate(2, true, { confidence: { value: 90, reason: 'fixed the reported issue' } })
    ])
    const gate = events.find((e) => e.event === 'gate_result_read' && 'round' in e && e.round === 2)
    expect(gate).toMatchObject({
      confidence_value: 90,
      confidence_reason: 'fixed the reported issue',
      extra_turn_spent: false
    })
  })

  it('an absent statement is recorded confidence_unavailable: true, never a fabricated value', () => {
    const { events } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ]),
      fakeGate(2, true, { confidence: 'absent' })
    ])
    const gate = events.find((e) => e.event === 'gate_result_read' && 'round' in e && e.round === 2)
    expect(gate).toMatchObject({ confidence_unavailable: true, extra_turn_spent: false })
    expect(gate).not.toHaveProperty('confidence_value')
  })

  it('a statement made after the extra turn reads extra_turn_spent: true, telling it apart from the first statement', () => {
    const { events } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ]),
      fakeGate(2, true, { confidence: { value: 45, reason: 'still checking' } }), // extra turn granted
      fakeGate(2, true, { confidence: { value: 85, reason: 'confirmed the fix' } }) // extra turn consumed
    ])
    const gateReads = events.filter((e) => e.event === 'gate_result_read' && 'round' in e && e.round === 2)
    expect(gateReads).toHaveLength(2)
    expect(gateReads[0]).toMatchObject({ confidence_value: 45, extra_turn_spent: false })
    expect(gateReads[1]).toMatchObject({ confidence_value: 85, extra_turn_spent: true })
  })

  it('round one never carries the confidence fields on gate_result_read', () => {
    const { events } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [cleanVerdict('reviewer'), cleanVerdict('security')])
    ])
    const gate = events.find((e) => e.event === 'gate_result_read')
    expect(gate).not.toHaveProperty('confidence_value')
    expect(gate).not.toHaveProperty('confidence_unavailable')
    expect(gate).not.toHaveProperty('extra_turn_spent')
  })

  it('a red gate on round two never carries the confidence fields', () => {
    const { events } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ]),
      fakeGate(2, false)
    ])
    const gate = events.find((e) => e.event === 'gate_result_read' && 'round' in e && e.round === 2)
    expect(gate).not.toHaveProperty('confidence_value')
    expect(gate).not.toHaveProperty('confidence_unavailable')
    expect(gate).not.toHaveProperty('extra_turn_spent')
  })

  it('a re-ask that recovers a real value gets its own event — the round is never stuck on the first read’s confidence_unavailable', () => {
    const { events } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ]),
      fakeGate(2, true, { confidence: 'absent' }), // first read: nothing stated, re-ask
      fakeGate(2, true, { confidence: { value: 90, reason: 'fixed it' } }) // re-ask's own real read
    ])
    const gateReads = events.filter((e) => e.event === 'gate_result_read' && 'round' in e && e.round === 2)
    expect(gateReads).toHaveLength(2)
    expect(gateReads[0]).toMatchObject({ confidence_unavailable: true })
    expect(gateReads[1]).toMatchObject({ confidence_value: 90, confidence_reason: 'fixed it' })
    expect(gateReads[1]).not.toHaveProperty('confidence_unavailable')
    // Exactly one `round_started` for round 2 — only the re-ask's own
    // gate_result_read is new, never a second round entry.
    expect(events.filter((e) => e.event === 'round_started' && 'round' in e && e.round === 2)).toHaveLength(1)
  })
})

describe('assessRound — Part 3 (O2): the exits', () => {
  it('a round-3 review that is not green → stop_condition_met max_rounds; rounds 1 and 2 continue, no fourth round is dispatched', () => {
    const { events, decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ]),
      fakeGate(2, true, { confidence: { value: 80 } }),
      fakeVerdicts(2, [
        blockingVerdict('reviewer', [
          { id: 'F1', severity: 'major', state: 'resolved' },
          { id: 'F2', severity: 'major', state: 'open' }
        ]),
        cleanVerdict('security')
      ]),
      fakeGate(3, true, { confidence: { value: 80 } }),
      fakeVerdicts(3, [
        blockingVerdict('reviewer', [
          { id: 'F2', severity: 'major', state: 'resolved' },
          { id: 'F3', severity: 'major', state: 'open' }
        ]),
        cleanVerdict('security')
      ])
    ])

    // Rounds 1 and 2 each continue (healthy churn: one id resolved, a new one raised).
    expect(decisions.slice(0, 4)).toEqual([
      { type: 'dispatch_reviewers' },
      { type: 'dispatch_developer' },
      { type: 'dispatch_reviewers' },
      { type: 'dispatch_developer' }
    ])
    // Round 3 is the last round that runs: its review pauses the loop, naming the cap.
    expect(decisions.at(-1)).toEqual({ type: 'pause', reason: 'max_rounds', detail: 'max rounds: 3' })
    expect(decisions).toHaveLength(6)
    const round3Stop = events.find((e) => e.event === 'stop_condition_met' && 'round' in e && e.round === 3)
    expect(round3Stop).toMatchObject({ condition: 'max_rounds' })
    expect(events.some((e) => e.event === 'round_started' && 'round' in e && e.round === 4)).toBe(false)
    expect(events.some((e) => e.event === 'journal_finalized' && 'result' in e && e.result === 'stopped')).toBe(true)
  })

  it('a GREEN round at the cap still publishes', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ]),
      fakeGate(2, true, { confidence: { value: 80 } }),
      fakeVerdicts(2, [
        blockingVerdict('reviewer', [
          { id: 'F1', severity: 'major', state: 'resolved' },
          { id: 'F2', severity: 'major', state: 'open' }
        ]),
        cleanVerdict('security')
      ]),
      fakeGate(3, true, { confidence: { value: 80 } }),
      fakeVerdicts(3, [cleanVerdict('reviewer'), cleanVerdict('security')])
    ])
    expect(decisions.at(-1)).toEqual({ type: 'publish' })
  })

  it('(#543 O4) the round cap is configured, not hardcoded: maxRounds:5 lets round 4 run, and pauses after round 5', () => {
    const configuredState = initialLoopState({ ...CONFIG, maxRounds: 5, maxTaskMinutes: 180 })
    const rounds = [1, 2, 3, 4, 5].flatMap((round) => [
      fakeGate(round, true, round === 1 ? undefined : { confidence: { value: 80 } }),
      fakeVerdicts(round, [
        blockingVerdict('reviewer', [
          ...(round > 1 ? [{ id: `F${round - 1}`, severity: 'major' as const, state: 'resolved' as const }] : []),
          { id: `F${round}`, severity: 'major' as const, state: 'open' as const }
        ]),
        cleanVerdict('security')
      ])
    ])
    const { decisions } = runScenario(configuredState, rounds)
    // Round 4 continues under maxRounds:5 — the default (3) cap's own test
    // above pauses at round 3 instead.
    expect(decisions[6]).toEqual({ type: 'dispatch_reviewers' })
    expect(decisions[7]).toEqual({ type: 'dispatch_developer' })
    // Round 5 is the last that runs, naming the configured cap.
    expect(decisions.at(-1)).toEqual({ type: 'pause', reason: 'max_rounds', detail: 'max rounds: 5' })
    expect(decisions).toHaveLength(10)
  })

  it('a finding in round 1, gone in round 2 and back in round 3 → pause(reappearance), key in findings_compared.recurring', () => {
    const finding = (id: string, fingerprint: string) => ({
      id,
      severity: 'major' as const,
      state: null,
      location: 'src/a.ts:10',
      fingerprint
    })
    const { events, decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [blockingVerdict('reviewer', [finding('F1', 'alpha')]), cleanVerdict('security')]),
      fakeGate(2, true, { confidence: { value: 80 } }),
      fakeVerdicts(2, [blockingVerdict('reviewer', [finding('F1', 'beta')]), cleanVerdict('security')]),
      fakeGate(3, true, { confidence: { value: 80 } }),
      fakeVerdicts(3, [blockingVerdict('reviewer', [finding('F1', 'alpha')]), cleanVerdict('security')])
    ])

    expect(decisions.at(-1)).toEqual({ type: 'pause', reason: 'reappearance' })
    const fc = events.find((e) => e.event === 'findings_compared' && 'round' in e && e.round === 3)
    expect(fc).toMatchObject({ recurring: ['reviewer:src/a.ts:alpha'], resolved: ['reviewer:src/a.ts:beta'] })
    const stop = events.find((e) => e.event === 'stop_condition_met' && 'round' in e && e.round === 3)
    expect(stop).toMatchObject({ condition: 'reappearance' })
  })

  it('a reviewer that renumbers from F1 each round: the fixed finding is resolved and the fresh one new', () => {
    const finding = (fingerprint: string) => ({
      id: 'F1',
      severity: 'major' as const,
      state: null,
      location: 'src/a.ts:3',
      fingerprint
    })
    const { events, decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [blockingVerdict('reviewer', [finding('alpha')]), cleanVerdict('security')]),
      fakeGate(2, true, { confidence: { value: 80 } }),
      fakeVerdicts(2, [blockingVerdict('reviewer', [finding('beta')]), cleanVerdict('security')])
    ])

    expect(decisions.at(-1)).toEqual({ type: 'dispatch_developer' })
    const round1 = events.find((e) => e.event === 'findings_compared' && 'round' in e && e.round === 1)
    expect(round1).toMatchObject({ new: ['reviewer:src/a.ts:alpha'], resolved: [], recurring: [] })
    const round2 = events.find((e) => e.event === 'findings_compared' && 'round' in e && e.round === 2)
    expect(round2).toMatchObject({
      open: ['reviewer:src/a.ts:beta'],
      resolved: ['reviewer:src/a.ts:alpha'],
      new: ['reviewer:src/a.ts:beta'],
      recurring: []
    })
  })

  it('a non-blocking finding repeated in rounds 1 and 2 is open, never recurring, and does not pause', () => {
    const finding = {
      id: 'F1',
      severity: 'minor' as const,
      state: null,
      location: 'src/a.ts:3',
      fingerprint: 'alpha',
      policyTreatment: 'non_blocking' as const
    }
    const { events, decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [blockingVerdict('reviewer', [finding]), cleanVerdict('security')]),
      fakeGate(2, true, { confidence: { value: 80 } }),
      fakeVerdicts(2, [blockingVerdict('reviewer', [finding]), cleanVerdict('security')])
    ])

    expect(decisions.at(-1)).toEqual({ type: 'dispatch_developer' })
    const round2 = events.find((e) => e.event === 'findings_compared' && 'round' in e && e.round === 2)
    expect(round2).toMatchObject({ open: ['reviewer:src/a.ts:alpha'], resolved: [], new: [], recurring: [] })
  })

  it('a state with no carried keys reads every finding as new', () => {
    const { events } = runScenario({ ...freshState(), findingMemory: undefined }, [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: null, fingerprint: 'alpha' }]),
        cleanVerdict('security')
      ])
    ])
    const fc = events.find((e) => e.event === 'findings_compared')
    expect(fc).toMatchObject({ open: ['reviewer::alpha'], new: ['reviewer::alpha'], resolved: [], recurring: [] })
  })

  it('two consecutive rounds resolving no id now continue to a developer dispatch (no_progress stop removed)', () => {
    const { decisions, events } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ]),
      fakeGate(2, true, { confidence: { value: 80 } }),
      fakeVerdicts(2, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ])
    ])

    // The old assessment `no_progress` exit paused here after two rounds that
    // resolved no id — it read a resolved-id signal no reviewer observation
    // ever fills, so it stalled loops that were making real progress and is
    // removed. The same sequence now dispatches the developer for another
    // round, and no `no_progress` stop is ever recorded from the assessment.
    expect(decisions.at(-1)).toEqual({ type: 'dispatch_developer' })
    expect(decisions).not.toContainEqual({ type: 'pause', reason: 'no_progress' })
    expect(
      events.some((e) => e.event === 'stop_condition_met' && 'condition' in e && e.condition === 'no_progress')
    ).toBe(false)
  })

  it('defeat: a round that resolves one id and raises two new ones is healthy churn and continues', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ]),
      fakeGate(2, true, { confidence: { value: 80 } }),
      fakeVerdicts(2, [
        blockingVerdict('reviewer', [
          { id: 'F1', severity: 'major', state: 'resolved' },
          { id: 'F2', severity: 'major', state: 'open' },
          { id: 'F3', severity: 'major', state: 'open' }
        ]),
        cleanVerdict('security')
      ])
    ])

    expect(decisions.at(-1)).toEqual({ type: 'dispatch_developer' })
  })
})

describe('assessRound — a round no reviewer saw records no counts and names why (Issue #824)', () => {
  it('a red gate records an empty count map and `checks_red`, while the round_ended log keeps `changes_requested`', () => {
    const { state, events } = runScenario(freshState(), [fakeGate(1, false)])

    const record = state.rounds.at(-1)
    // Empty, not seeded-at-zero: the renderer's "counts have no source" path
    // shows `—`, never a `0` a reader takes for a reviewed-clean round.
    expect(record?.countsBySeverity).toEqual({})
    expect(record?.notReviewed).toBe('checks_red')
    expect(record?.outcome).toBe('changes_requested')
    // Trap: the log event a reader parses is unchanged by this.
    expect(events.find((e) => e.event === 'round_ended')).toMatchObject({ outcome: 'changes_requested' })
  })

  it('a below-50 confidence that sends the developer back records no counts and names `low_confidence`, carrying the stated figure', () => {
    const { state, decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'blocker', state: 'open' }]),
        cleanVerdict('security')
      ]),
      fakeGate(2, true, { confidence: { value: 49 } })
    ])

    // The decision itself is unchanged — the developer is still sent back.
    expect(decisions.at(-1)).toEqual({ type: 'dispatch_developer', reason: 'confidence' })
    const record = state.rounds.at(-1)
    expect(record?.round).toBe(2)
    expect(record?.countsBySeverity).toEqual({})
    expect(record?.notReviewed).toBe('low_confidence')
    expect(record?.confidence).toEqual({ value: 49 })
    expect(record?.outcome).toBe('changes_requested')
  })

  it('a round the reviewers assessed and found nothing in records seeded zeros and no not-reviewed reason', () => {
    const { state } = runScenario(freshState(), [
      fakeGate(1, true, { confidence: { value: 80 } }),
      fakeVerdicts(1, [cleanVerdict('reviewer'), cleanVerdict('security')])
    ])

    const record = state.rounds.at(-1)
    expect(record?.notReviewed).toBeUndefined()
    // Every severity column is present at zero — a measurement, not an absence.
    expect(Object.keys(record?.countsBySeverity ?? {}).sort()).toEqual([...SEVERITY_COLUMNS].sort())
  })
})

describe('assessRound — the same blocking finding twice pauses the loop', () => {
  const blocking = (id: string, state: 'open' | 'fix-claimed' | 'resolved' = 'open') => ({
    id,
    severity: 'blocker',
    state,
    severityScale: 'code-review',
    policyTreatment: 'blocking' as const
  })

  it('a blocking finding open in two consecutive rounds → pause(repeat_finding) naming it, instead of a third developer turn', () => {
    const { events, decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [blockingVerdict('reviewer', [blocking('F1')]), cleanVerdict('security')]),
      fakeGate(2, true, { confidence: { value: 80 } }),
      fakeVerdicts(2, [blockingVerdict('reviewer', [blocking('F1')]), cleanVerdict('security')])
    ])

    expect(decisions[1]).toEqual({ type: 'dispatch_developer' })
    expect(decisions.at(-1)).toEqual({
      type: 'pause',
      reason: 'repeat_finding',
      detail: 'open after two consecutive rounds: reviewer::F1'
    })
    const stop = events.find((e) => e.event === 'stop_condition_met' && 'round' in e && e.round === 2)
    expect(stop).toMatchObject({ condition: 'repeat_finding' })
    expect(events.some((e) => e.event === 'journal_finalized' && 'result' in e && e.result === 'stopped')).toBe(true)
  })

  const located = (id: string, location: string, fingerprint: string) => ({
    ...blocking(id),
    location,
    fingerprint
  })

  it('a new blocking finding reusing an earlier id with another file or description continues', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [located('F1', 'a.ts:10', 'missing null check')]),
        cleanVerdict('security')
      ]),
      fakeGate(2, true, { confidence: { value: 80 } }),
      fakeVerdicts(2, [
        blockingVerdict('reviewer', [located('F1', 'b.ts:3', 'missing null check')]),
        cleanVerdict('security')
      ]),
      fakeGate(3, true, { confidence: { value: 80 } }),
      fakeVerdicts(3, [
        blockingVerdict('reviewer', [located('F1', 'b.ts:3', 'wrong exit code')]),
        cleanVerdict('security')
      ])
    ])

    expect(decisions.filter((d) => d.type === 'pause' && d.reason === 'repeat_finding')).toEqual([])
  })

  it('a finding that recurs under another id and a shifted line still pauses as a repeat', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [located('F1', 'a.ts:10', 'missing null check')]),
        cleanVerdict('security')
      ]),
      fakeGate(2, true, { confidence: { value: 80 } }),
      fakeVerdicts(2, [
        blockingVerdict('reviewer', [located('F2', 'a.ts:14', 'missing null check')]),
        cleanVerdict('security')
      ])
    ])

    expect(decisions.at(-1)).toEqual({
      type: 'pause',
      reason: 'repeat_finding',
      detail: 'open after two consecutive rounds: reviewer:a.ts:missing null check'
    })
  })

  it('the same id from the other role is a different finding: reviewer:F1 then security:F1 continues', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [blockingVerdict('reviewer', [blocking('F1')]), cleanVerdict('security')]),
      fakeGate(2, true, { confidence: { value: 80 } }),
      fakeVerdicts(2, [cleanVerdict('reviewer'), blockingVerdict('security', [blocking('F1')])])
    ])

    expect(decisions.at(-1)).toEqual({ type: 'dispatch_developer' })
  })

  it('a repeated NON-blocking finding never pauses — the developer was never sent back for it', () => {
    const nonBlocking = {
      id: 'F1',
      severity: 'minor',
      state: 'open' as const,
      severityScale: 'code-review',
      policyTreatment: 'non_blocking' as const
    }
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [blockingVerdict('reviewer', [nonBlocking, blocking('F2')]), cleanVerdict('security')]),
      fakeGate(2, true, { confidence: { value: 80 } }),
      fakeVerdicts(2, [blockingVerdict('reviewer', [nonBlocking, blocking('F3')]), cleanVerdict('security')])
    ])

    expect(decisions.at(-1)).toEqual({ type: 'dispatch_developer' })
  })

  it('the removed no_progress rule is not revived: a round resolving nothing but raising only NEW blocking findings continues', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [blockingVerdict('reviewer', [blocking('F1')]), cleanVerdict('security')]),
      fakeGate(2, true, { confidence: { value: 80 } }),
      fakeVerdicts(2, [blockingVerdict('reviewer', [blocking('F2')]), cleanVerdict('security')])
    ])

    expect(decisions.at(-1)).toEqual({ type: 'dispatch_developer' })
  })

  it('a blocking finding the round marks resolved is not open, so it never counts as repeated', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [blockingVerdict('reviewer', [blocking('F1')]), cleanVerdict('security')]),
      fakeGate(2, true, { confidence: { value: 80 } }),
      fakeVerdicts(2, [
        blockingVerdict('reviewer', [blocking('F1', 'resolved'), blocking('F2')]),
        cleanVerdict('security')
      ])
    ])

    expect(decisions.at(-1)).toEqual({ type: 'dispatch_developer' })
  })

  it('a red gate between two reviewed rounds does not break the chain — consecutive means consecutive REVIEWED rounds', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [blockingVerdict('reviewer', [blocking('F1')]), cleanVerdict('security')]),
      fakeGate(2, false),
      fakeGate(2, true, { confidence: { value: 80 } }),
      fakeVerdicts(2, [blockingVerdict('reviewer', [blocking('F1')]), cleanVerdict('security')])
    ])

    expect(decisions.at(-1)).toMatchObject({ type: 'pause', reason: 'repeat_finding' })
  })
})

describe('assessRound — the same mechanical failure twice pauses the loop', () => {
  // The live shape of a repeated premise re-check mismatch: the same failure,
  // reported by two different attempts, differing only in what always differs.
  const premiseMismatch = (when: string, tmp: string, pid: number, ms: number) =>
    `2026-09-28T${when}Z premise re-assert failed in /tmp/${tmp} (pid ${pid}, ${ms}ms): absent: maxRounds`

  it('two consecutive red gates with the same failure → pause(repeat_failure) naming the message as reported', () => {
    const { events, decisions } = runScenario(freshState(), [
      fakeGate(1, false, { failure: premiseMismatch('10:00:00', 'vinaya-a1b2c3d', 41201, 1200) }),
      fakeGate(1, false, { failure: premiseMismatch('10:07:31', 'vinaya-9f8e7d6', 41999, 1873) })
    ])

    // The first red gate is an ordinary send-back; the second is the stop.
    expect(decisions[0]).toEqual({ type: 'dispatch_developer' })
    expect(decisions[1]).toEqual({
      type: 'pause',
      reason: 'repeat_failure',
      detail: premiseMismatch('10:07:31', 'vinaya-9f8e7d6', 41999, 1873)
    })
    expect(events.filter((e) => e.event === 'stop_condition_met')).toMatchObject([{ condition: 'repeat_failure' }])
    expect(events.some((e) => e.event === 'journal_finalized' && 'result' in e && e.result === 'stopped')).toBe(true)
  })

  it('a near miss is not a repeat: two different premise pins keep the loop going', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, false, { failure: premiseMismatch('10:00:00', 'vinaya-a1b2c3d', 41201, 1200) }),
      fakeGate(1, false, {
        failure: premiseMismatch('10:07:31', 'vinaya-9f8e7d6', 41999, 1873).replace('maxRounds', 'reviewers')
      })
    ])

    expect(decisions).toEqual([{ type: 'dispatch_developer' }, { type: 'dispatch_developer' }])
  })

  it('a red gate whose cause the driver could not name never matches another unnamed one', () => {
    const { decisions } = runScenario(freshState(), [fakeGate(1, false), fakeGate(1, false)])

    expect(decisions).toEqual([{ type: 'dispatch_developer' }, { type: 'dispatch_developer' }])
  })

  it('a green gate in between breaks the chain — the failure stopped repeating', () => {
    const failure = 'pre-push test run failed: apps/cli/tests/loop.test.ts'
    const { decisions, state } = runScenario(freshState(), [
      fakeGate(1, false, { failure }),
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ]),
      fakeGate(2, false, { confidence: { value: 80 }, failure })
    ])

    expect(state.lastFailure).toEqual({
      signature: normalizeFailureSignature(failure),
      message: failure,
      developerAttemptedSince: true
    })
    expect(decisions.at(-1)).toEqual({ type: 'dispatch_developer' })
  })

  it('the round a repeat stops records no counts and names why, like every other round no reviewer saw', () => {
    const failure = 'push refused by the pre-push hook: 1 test failed'
    const { state } = runScenario(freshState(), [fakeGate(1, false, { failure }), fakeGate(1, false, { failure })])

    const record = state.rounds.at(-1)
    expect(record?.countsBySeverity).toEqual({})
    expect(record?.notReviewed).toBe('checks_red')
    expect(record?.outcome).toBe('stopped')
  })
})

describe('assessRound — a repeat needs a finished Developer attempt between the two failures', () => {
  const failure = 'failing check-run(s): Vinaya CI; FAIL apps/cli/tests/loop.test.ts'

  it('a red gate read again after an infrastructure retry that never reached the Developer dispatches the Developer', () => {
    // Red gate: the Developer is sent back.
    const first = assessRound(freshState(), fakeGate(1, false, { failure }))
    expect(first.decision).toEqual({ type: 'dispatch_developer' })
    expect(first.state.lastFailure?.developerAttemptedSince).toBe(false)
    // That dispatch fails on infrastructure before the Developer is reached,
    // and the loop retries itself: no attempt is recorded, and the same red
    // gate is read again.
    const second = assessRound(first.state, fakeGate(1, false, { failure }))
    expect(second.decision).toEqual({ type: 'dispatch_developer' })
    expect(second.events.some((e) => e.event === 'stop_condition_met')).toBe(false)
    expect(second.state.rounds.at(-1)?.outcome).toBe('changes_requested')
  })

  it('two red gates with the same failure and one finished Developer attempt between them still pause', () => {
    const first = assessRound(freshState(), fakeGate(1, false, { failure }))
    const attempted = recordDeveloperAttempt(first.state)
    expect(attempted.lastFailure?.developerAttemptedSince).toBe(true)
    const second = assessRound(attempted, fakeGate(1, false, { failure }))
    expect(second.decision).toEqual({ type: 'pause', reason: 'repeat_failure', detail: failure })
  })

  it('an attempt recorded after the retry restores the rule: retry, attempt, same red gate pauses', () => {
    const first = assessRound(freshState(), fakeGate(1, false, { failure }))
    const reread = assessRound(first.state, fakeGate(1, false, { failure }))
    const third = assessRound(recordDeveloperAttempt(reread.state), fakeGate(1, false, { failure }))
    expect(third.decision).toMatchObject({ type: 'pause', reason: 'repeat_failure' })
  })

  it('a failure recorded before the attempt field existed reads as no attempt recorded', () => {
    const legacy = {
      ...freshState(),
      lastFailure: { signature: normalizeFailureSignature(failure), message: failure }
    }
    expect(assessRound(legacy, fakeGate(1, false, { failure })).decision).toEqual({ type: 'dispatch_developer' })
  })

  it('recording an attempt with no failure recorded changes nothing', () => {
    const state = freshState()
    expect(recordDeveloperAttempt(state)).toBe(state)
  })
})

describe('normalizeFailureSignature — what varies is ignored, what distinguishes is kept', () => {
  it('two runs of the same failure share a signature across timestamps, temp paths, process ids and durations', () => {
    const a = normalizeFailureSignature(
      '2026-09-28T10:00:00.123Z forge read failed in /var/folders/rp/T/vinaya-1a2b3c4 (pid 41201) after 1200ms at 4f0807fab8bb7a4c'
    )
    const b = normalizeFailureSignature(
      '2026-09-29T02:41:07Z forge read failed in /private/tmp/vinaya-99ff00e (pid=8) after 3.4s at 1f4ed5c7aa19'
    )
    expect(a).toBe(b)
    // Volatile tokens are replaced, never deleted — the sentence still reads.
    expect(a).toBe('<ts> forge read failed in <tmp> (pid <pid>) after <dur> at <sha>')
  })

  it('two different failures never collapse into one signature', () => {
    expect(normalizeFailureSignature('absent: maxRounds')).not.toBe(normalizeFailureSignature('absent: reviewers'))
    expect(normalizeFailureSignature('check typecheck failed')).not.toBe(
      normalizeFailureSignature('check biome failed')
    )
  })

  it('is total: an empty or whitespace-only message normalises to the empty signature', () => {
    expect(normalizeFailureSignature('')).toBe('')
    expect(normalizeFailureSignature('   \n\t ')).toBe('')
  })
})

describe('assessRound — an attempt that never produced a head reaches the same repeat stop', () => {
  const pushNeverLanded = (head: string, dirty: string) =>
    `push never landed on task/x/1: head ${head} unchanged; dirty file(s): ${dirty}`

  function mechanical(round: number, failure: string) {
    return { kind: 'mechanical_failure' as const, round, failure, stats: fakeStats(round) }
  }

  it('the same failure on two consecutive headless attempts → pause(repeat_failure) naming it', () => {
    const { events, decisions, state } = runScenario(freshState(), [
      mechanical(1, pushNeverLanded('a'.repeat(40), 'smoke.ts')),
      mechanical(1, pushNeverLanded('a'.repeat(40), 'smoke.ts'))
    ])

    expect(decisions[0]).toEqual({ type: 'dispatch_developer' })
    expect(decisions[1]).toEqual({
      type: 'pause',
      reason: 'repeat_failure',
      detail: pushNeverLanded('a'.repeat(40), 'smoke.ts')
    })
    expect(events.filter((e) => e.event === 'stop_condition_met')).toMatchObject([{ condition: 'repeat_failure' }])
    // The round it stops on saw no gate and no reviewer, and says so.
    expect(state.rounds.at(-1)?.notReviewed).toBe('mechanical_failure')
    expect(state.rounds.at(-1)?.countsBySeverity).toEqual({})
  })

  it('a first occurrence records the signature and nothing else — no round record, no events', () => {
    const { events, state } = runScenario(freshState(), [mechanical(1, pushNeverLanded('b'.repeat(40), 'smoke.ts'))])

    expect(events).toEqual([])
    expect(state.rounds).toEqual([])
    expect(state.lastFailure?.message).toBe(pushNeverLanded('b'.repeat(40), 'smoke.ts'))
  })

  it('a headless attempt that failed DIFFERENTLY is not a repeat — the driver keeps its own first-occurrence bound', () => {
    const { decisions } = runScenario(freshState(), [
      mechanical(1, pushNeverLanded('c'.repeat(40), 'smoke.ts')),
      mechanical(1, pushNeverLanded('c'.repeat(40), 'other.ts'))
    ])

    expect(decisions).toEqual([{ type: 'dispatch_developer' }, { type: 'dispatch_developer' }])
  })

  it('a headless attempt and a red gate carrying the same failure match each other — the chain is one chain', () => {
    const failure = 'failing check-run(s): Vinaya CI'
    const { decisions } = runScenario(freshState(), [mechanical(1, failure), fakeGate(1, false, { failure })])

    expect(decisions.at(-1)).toMatchObject({ type: 'pause', reason: 'repeat_failure', detail: failure })
  })

  it('a green gate between two identical headless attempts breaks the chain', () => {
    const failure = pushNeverLanded('d'.repeat(40), 'smoke.ts')
    const { decisions } = runScenario(freshState(), [
      mechanical(1, failure),
      fakeGate(1, true),
      fakeVerdicts(1, [
        blockingVerdict('reviewer', [{ id: 'F1', severity: 'major', state: 'open' }]),
        cleanVerdict('security')
      ]),
      mechanical(2, failure)
    ])

    expect(decisions.at(-1)).toEqual({ type: 'dispatch_developer' })
  })
})

describe('assessRound — buildRoundRecord collects deferred findings (O4)', () => {
  it("carries each verdict's deferred findings, with severity/location/reason, onto the round record", () => {
    const reviewer: import('./types').VerdictObservation = {
      role: 'reviewer',
      verdict: 'APPROVE',
      objectives: [],
      findings: [
        {
          id: 'F1',
          severity: 'MAJOR',
          location: 'packages/core/src/x.ts:42',
          description: 'the unchanged finding',
          state: null,
          policyTreatment: 'non_blocking',
          deferred: 'unchanged-line'
        }
      ]
    }
    const security: import('./types').VerdictObservation = {
      role: 'security',
      verdict: 'PASS',
      objectives: [],
      findings: []
    }
    const { state, decisions } = runScenario(freshState(), [fakeGate(1, true), fakeVerdicts(1, [reviewer, security])])
    expect(decisions[decisions.length - 1]).toEqual({ type: 'publish' })
    expect(state.rounds[0]?.deferred).toEqual([
      {
        severity: 'MAJOR',
        location: 'packages/core/src/x.ts:42',
        reason: 'unchanged-line',
        description: 'the unchanged finding'
      }
    ])
  })

  it('a round that deferred nothing carries no deferred list', () => {
    const { state } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [cleanVerdict('reviewer'), cleanVerdict('security')])
    ])
    expect(state.rounds[0]?.deferred).toBeUndefined()
  })
})

// --- the task's own wall-clock budget --------------------------------------

const MINUTE = 60_000

/** A clock reading: `elapsed` minutes on the budget clock, split across the phases named — `elapsed` set independently so a test can probe `taskBudgetExceeded` on the one figure it reads. */
function clock(elapsedMinutes: number, byPhaseMinutes: Record<string, number> = {}): TaskClock {
  const byPhaseMs: Record<string, number> = {}
  for (const [phase, minutes] of Object.entries(byPhaseMinutes)) byPhaseMs[phase] = minutes * MINUTE
  return { elapsedMs: elapsedMinutes * MINUTE, byPhaseMs }
}

/**
 * The clock exactly as the driver builds it (`taskClock`, apps/cli): `byPhaseMs`
 * is the full record, and `elapsedMs` is the ACTIVE sum over it — so a test can
 * hand in a task that sat paused for hours and prove the budget ignores it.
 */
function activeClock(byPhaseMinutes: Record<string, number>): TaskClock {
  const byPhaseMs: Record<string, number> = {}
  for (const [phase, minutes] of Object.entries(byPhaseMinutes)) byPhaseMs[phase] = minutes * MINUTE
  return { elapsedMs: activeBudgetMs(byPhaseMs), byPhaseMs }
}

describe('taskBudgetExceeded (O1, O3)', () => {
  it('is false under the budget, false AT it, true over it', () => {
    expect(taskBudgetExceeded(180, clock(179))).toBe(false)
    expect(taskBudgetExceeded(180, clock(180))).toBe(false)
    expect(taskBudgetExceeded(180, clock(181))).toBe(true)
  })

  it('a budget of 0 is off — no elapsed time ever exceeds it (O3)', () => {
    expect(taskBudgetExceeded(0, clock(0))).toBe(false)
    expect(taskBudgetExceeded(0, clock(6 * 60))).toBe(false)
    expect(taskBudgetExceeded(0, clock(60 * 24 * 7))).toBe(false)
  })

  it('a negative budget is read as off, never as a budget already blown', () => {
    expect(taskBudgetExceeded(-5, clock(600))).toBe(false)
  })
})

describe('renderPhaseBreakdown (O1)', () => {
  it('names each phase in the reader-facing vocabulary, longest first', () => {
    expect(
      renderPhaseBreakdown({
        dispatch_reviewers: 22 * MINUTE,
        dispatch_developer: 190 * MINUTE,
        publish: 2 * MINUTE
      })
    ).toBe('developing 190 min, reviewing 22 min, publishing 2 min')
  })

  it('reports an unrecorded breakdown honestly rather than inventing one row', () => {
    expect(renderPhaseBreakdown({})).toBe('no phase times recorded')
  })

  it('a phase the label vocabulary does not know reads back as the loop’s own recorded word', () => {
    expect(renderPhaseBreakdown({ some_new_phase: 5 * MINUTE })).toBe('some_new_phase 5 min')
  })

  it('the detail names the budget, what was spent, and where it went', () => {
    expect(renderTaskBudgetDetail(180, clock(214, { dispatch_developer: 190, dispatch_reviewers: 24 }))).toBe(
      'task time budget: 180 min, spent 214 min — developing 190 min, reviewing 24 min'
    )
  })

  it('the detail names ONLY the active phases it summed — paused and publishing time is never named (O3)', () => {
    // The full record carries 20 hours paused and 5 minutes publishing; the
    // detail reports neither, and the phases it does name sum to the active
    // time it reports as spent.
    const spentClock = activeClock({
      dispatch_developer: 190,
      dispatch_reviewers: 24,
      pause: 20 * 60,
      publish: 5
    })
    expect(renderTaskBudgetDetail(180, spentClock)).toBe(
      'task time budget: 180 min, spent 214 min — developing 190 min, reviewing 24 min'
    )
  })
})

describe('activeBudgetMs / isActiveBudgetPhase (O1)', () => {
  it('developing, reviewing and awaiting confidence are active work', () => {
    expect(isActiveBudgetPhase('dispatch_developer')).toBe(true)
    expect(isActiveBudgetPhase('dispatch_reviewers')).toBe(true)
    expect(isActiveBudgetPhase('ask_confidence')).toBe(true)
    expect(
      activeBudgetMs({ dispatch_developer: 30 * MINUTE, dispatch_reviewers: 10 * MINUTE, ask_confidence: 2 * MINUTE })
    ).toBe(42 * MINUTE)
  })

  it('paused and publishing time is never active — a task that only sat waiting has spent nothing', () => {
    expect(isActiveBudgetPhase('pause')).toBe(false)
    expect(isActiveBudgetPhase('publish')).toBe(false)
    expect(activeBudgetMs({ pause: 20 * 60 * MINUTE, publish: 5 * MINUTE })).toBe(0)
    expect(activeBudgetMs({ dispatch_developer: 40 * MINUTE, pause: 20 * 60 * MINUTE, publish: 5 * MINUTE })).toBe(
      40 * MINUTE
    )
  })

  it('an unknown recorded phase is not counted — the budget under-counts rather than pause on a word it cannot vouch is work', () => {
    expect(isActiveBudgetPhase('some_new_phase')).toBe(false)
    expect(activeBudgetMs({ dispatch_developer: 10 * MINUTE, some_new_phase: 99 * MINUTE })).toBe(10 * MINUTE)
  })

  it('a negative recorded value contributes nothing rather than subtracting from the sum', () => {
    expect(activeBudgetMs({ dispatch_developer: 50 * MINUTE, dispatch_reviewers: -5 * MINUTE })).toBe(50 * MINUTE)
  })
})

describe('the budget counts active work, not age (O2)', () => {
  // The task that motivated this fix: first started 20 hours ago, resumed only
  // to re-cast a verdict, with 40 minutes of real developing behind it.
  it('a task 20 hours old with only 40 active minutes has not blown a 180-min budget', () => {
    const twentyHoursMostlyWaiting = activeClock({ dispatch_developer: 40, pause: 20 * 60 })
    expect(twentyHoursMostlyWaiting.elapsedMs).toBe(40 * MINUTE)
    expect(taskBudgetExceeded(180, twentyHoursMostlyWaiting)).toBe(false)
  })

  it('the same task once it has spent 200 active minutes pauses', () => {
    const twoHundredActiveMinutes = activeClock({ dispatch_developer: 190, dispatch_reviewers: 10, pause: 20 * 60 })
    expect(twoHundredActiveMinutes.elapsedMs).toBe(200 * MINUTE)
    expect(taskBudgetExceeded(180, twoHundredActiveMinutes)).toBe(true)
  })

  it('the clock the driver builds pauses at a round boundary, naming only the active time and phases', () => {
    // Round 1 gate red under budget (40 active min), then the retry lands the
    // task at 200 active minutes — with 20 hours of that spent paused, which the
    // pause never names and never counts.
    const { decisions } = runScenario(
      freshState(),
      [fakeGate(1, false, { failure: 'check `test` failed' }), fakeGate(1, false, { failure: 'a different failure' })],
      (i) =>
        i === 0
          ? activeClock({ dispatch_developer: 40, pause: 20 * 60 })
          : activeClock({ dispatch_developer: 190, dispatch_reviewers: 10, pause: 20 * 60 })
    )
    expect(decisions[0]).toEqual({ type: 'dispatch_developer' })
    expect(decisions[1]).toEqual({
      type: 'pause',
      reason: 'time_budget',
      detail: 'task time budget: 180 min, spent 200 min — developing 190 min, reviewing 10 min'
    })
  })
})

describe('assessRound — the task time budget (O1, O2)', () => {
  it('a clock past the budget during a mechanical retry pauses at the next boundary, naming the budget and the phases', () => {
    // Round 1 gate red at 170 minutes — under the budget, so the developer is
    // sent back. The retry runs long; by the next observation the task has
    // spent 214 minutes, and THAT boundary is where the loop stops.
    const { decisions, state } = runScenario(
      freshState(),
      [fakeGate(1, false, { failure: 'check `test` failed' }), fakeGate(1, false, { failure: 'a different failure' })],
      (i) =>
        i === 0
          ? clock(170, { dispatch_developer: 170 })
          : clock(214, { dispatch_developer: 190, dispatch_reviewers: 24 })
    )

    expect(decisions[0]).toEqual({ type: 'dispatch_developer' })
    expect(decisions[1]).toEqual({
      type: 'pause',
      reason: 'time_budget',
      detail: 'task time budget: 180 min, spent 214 min — developing 190 min, reviewing 24 min'
    })
    // The round it lands on reached no reviewer, and records as one.
    expect(state.rounds[state.rounds.length - 1]).toEqual(
      expect.objectContaining({ outcome: 'stopped', notReviewed: 'time_budget', countsBySeverity: {} })
    )
  })

  it('emits the same four-event pause shape every other bounded stop emits', () => {
    const { events } = runScenario(freshState(), [fakeGate(1, true)], () => clock(400, { dispatch_developer: 400 }))
    expect(events.map((e) => e.event)).toEqual(['stop_condition_met', 'paused', 'round_ended', 'journal_finalized'])
    expect(events[0]).toEqual(
      expect.objectContaining({ event: 'stop_condition_met', round: 1, condition: 'time_budget' })
    )
    expect(events[1]).toEqual(
      expect.objectContaining({ event: 'paused', round: 1, reason: 'principal_item', reason_code: 'time_budget' })
    )
    expect(events[3]).toEqual(expect.objectContaining({ event: 'journal_finalized', result: 'stopped' }))
  })

  it('a budget of 0 never pauses, however long the task has run (O3)', () => {
    const offConfig: LoopConfig = { ...CONFIG, maxTaskMinutes: 0 }
    const { decisions } = runScenario(
      initialLoopState(offConfig),
      [fakeGate(1, true), fakeVerdicts(1, [cleanVerdict('reviewer'), cleanVerdict('security')])],
      () => clock(60 * 24, { dispatch_developer: 60 * 24 })
    )
    expect(decisions[decisions.length - 1]).toEqual({ type: 'publish' })
  })

  it('a caller that passes no clock is assessed exactly as before — the budget is never inferred', () => {
    const { decisions } = runScenario(freshState(), [
      fakeGate(1, true),
      fakeVerdicts(1, [cleanVerdict('reviewer'), cleanVerdict('security')])
    ])
    expect(decisions[decisions.length - 1]).toEqual({ type: 'publish' })
  })

  it('verdicts already back are never discarded by the budget — the stop waits for the next boundary (O2)', () => {
    // The gate is observed under budget; by the time the verdicts come back the
    // task is well past it. Those verdicts still decide the round, and the
    // budget stops the loop at the round boundary that follows.
    const { decisions } = runScenario(
      freshState(),
      [fakeGate(1, true), fakeVerdicts(1, [cleanVerdict('reviewer'), cleanVerdict('security')])],
      (i) => (i === 0 ? clock(170, { dispatch_developer: 170 }) : clock(400, { dispatch_reviewers: 230 }))
    )
    expect(decisions[decisions.length - 1]).toEqual({ type: 'publish' })
  })

  it('a mechanical failure observation past the budget pauses rather than recording only a signature (O2)', () => {
    const { decisions } = runScenario(
      freshState(),
      [{ kind: 'mechanical_failure', round: 1, failure: 'push never landed', stats: fakeStats(1) }],
      () => clock(200, { dispatch_developer: 200 })
    )
    expect(decisions[0]).toEqual(expect.objectContaining({ type: 'pause', reason: 'time_budget' }))
  })
})

describe('loop_started names the task as it was at the run start', () => {
  const taskStart = {
    tracker: 'github',
    url: 'https://github.com/acme/repo/issues/1570',
    group: 'brain-v1',
    milestone: 'Brain',
    sources: ['docs/a.md', 'docs/b.md']
  }
  const started = (config: LoopConfig) =>
    assessRound(initialLoopState(config), fakeGate(1, true)).events.find(
      (e) => (e as { event?: string }).event === 'loop_started'
    ) as Record<string, unknown>

  it('carries the start facts the loop configuration kept', () => {
    expect(started({ ...CONFIG, taskStart })).toMatchObject(taskStart)
  })

  it('carries none when the start read gave none', () => {
    const event = started(CONFIG)
    for (const key of ['tracker', 'url', 'group', 'milestone', 'sources']) expect(key in event).toBe(false)
  })
})

describe('assessRound — reviewed budgets (Engine flow v2)', () => {
  const V2: LoopConfig = { ...CONFIG, maxRounds: 8, reviewedBudgets: V2_REVIEWED_BUDGETS }
  /** A stable slot per wording: distinct for every wording these tests use. */
  const lineSlot = (wording: string): number => {
    let hash = 7
    for (const char of wording) hash = (hash * 31 + char.charCodeAt(0)) % 9973
    return hash
  }
  const finding = (id: string, fingerprint = id) => ({
    id,
    severity: 'blocker',
    state: null,
    fingerprint,
    // A located finding: one with no usable line is never continued without a valid claim. Each wording sits on a
    // line of its own, a hundred lines from any other, so only an identical wording is the same finding here.
    location: `src/a.ts:${10 + 100 * lineSlot(fingerprint)}`,
    severityScale: 'code-review',
    policyTreatment: 'blocking' as const
  })
  const verdictsOf = (round: number, findings: ReturnType<typeof finding>[], contested?: string[]): Observations => ({
    kind: 'verdicts',
    round,
    verdicts: [blockingVerdict('reviewer', findings), cleanVerdict('security')],
    ...(contested === undefined ? {} : { contested })
  })
  /** The finding's exact key, and the identity the first reviewed round issues it. */
  const KEY = 'reviewer:src/a.ts:F1'
  const ID = 'loop-1:F1'
  /** Round `n`'s gate and its verdicts: the findings the fresh review raises. */
  const round = (n: number, findings: ReturnType<typeof finding>[], contested?: string[]): Observations[] => [
    n === 1 ? fakeGate(1, true) : fakeGate(n, true, { confidence: { value: 80 } }),
    verdictsOf(n, findings, contested)
  ]

  it('a blocking finding open after two actual fix attempts stops with every round report', () => {
    const { decisions, state } = runScenario(initialLoopState(V2), [
      ...round(1, [finding('F1')]),
      ...round(2, [finding('F1')]),
      ...round(3, [finding('F1')])
    ])
    // Round 1 raises it, round 2 follows the first attempt, round 3 the second.
    expect(decisions[1]).toEqual({ type: 'dispatch_developer' })
    expect(decisions[3]).toEqual({ type: 'dispatch_developer' })
    const stop = decisions.at(-1)
    expect(stop).toMatchObject({ type: 'pause', reason: 'repeat_finding' })
    const detail = (stop as { detail: string }).detail
    expect(detail).toContain(`open after 2 fix attempts: ${ID}`)
    for (const n of [1, 2, 3]) expect(detail).toContain(`round ${n} (head${n}): 1 blocking open`)
    expect(detail).toContain(`${ID} [reviewer:src/a.ts:F1] (fix attempts 2)`)
    expect(state.findingLedger?.attempts).toEqual({ [ID]: 2 })
  })

  it('a turn that left the candidate head as it was spends no fix attempt', () => {
    const same = (n: number) => fakeGate(n, true, { confidence: { value: 80 }, stats: { head: 'head1' } })
    const { decisions } = runScenario(initialLoopState(V2), [
      fakeGate(1, true),
      verdictsOf(1, [finding('F1')]),
      same(2),
      verdictsOf(2, [finding('F1')]),
      same(3),
      verdictsOf(3, [finding('F1')])
    ])
    expect(decisions.filter((d) => d.type === 'pause')).toEqual([])
  })

  it('a contested round spends no attempt, and the identity still stops after the fix budget plus one reviewed rounds', () => {
    const { decisions, state } = runScenario(initialLoopState(V2), [
      ...round(1, [finding('F1')]),
      // The Developer contested F1 (by key or by identity); the fresh reviewer still raises it: upheld, no attempt spent.
      ...round(2, [finding('F1')], [KEY]),
      ...round(3, [finding('F1')])
    ])
    expect(decisions[3]).toEqual({ type: 'dispatch_developer' })
    // One attempt was spent (round 3's), yet the identity has blocked three reviewed rounds on moving heads.
    expect(decisions.at(-1)).toMatchObject({ type: 'pause', reason: 'no_progress' })
    expect(state.findingLedger?.attempts).toEqual({ [ID]: 1 })
    expect(state.findingLedger?.upheld).toEqual([ID])
    expect((decisions.at(-1) as { detail: string }).detail).toContain(`contest upheld: ${ID}`)
    const byIdentity = runScenario(initialLoopState(V2), [
      ...round(1, [finding('F1')]),
      ...round(2, [finding('F1')], [ID])
    ])
    expect(byIdentity.state.findingLedger?.attempts).toEqual({ [ID]: 0 })
  })

  it('a contest the fresh reviewer no longer raises ends the finding without a fix', () => {
    const { decisions } = runScenario(initialLoopState(V2), [
      ...round(1, [finding('F1')]),
      fakeGate(2, true, { confidence: { value: 80 } }),
      {
        kind: 'verdicts',
        round: 2,
        verdicts: [cleanVerdict('reviewer'), cleanVerdict('security')],
        contested: [KEY]
      }
    ])
    expect(decisions.at(-1)).toEqual({ type: 'publish' })
  })

  it('a finding contested again after it was upheld spends an attempt', () => {
    const { state } = runScenario(initialLoopState(V2), [
      ...round(1, [finding('F1')]),
      ...round(2, [finding('F1')], [KEY]),
      // A second contest of the upheld finding is no contest: it counts as the first attempt.
      ...round(3, [finding('F1')], [KEY])
    ])
    expect(state.findingLedger?.attempts).toEqual({ [ID]: 1 })
  })

  it('an upheld contest at the round cap earns its fix round once, then the cap stops', () => {
    const capped: LoopConfig = { ...V2, maxRounds: 2 }
    const { decisions } = runScenario(initialLoopState(capped), [
      ...round(1, [finding('F1')]),
      ...round(2, [finding('F1')], [KEY]),
      // The grace round raises the flaw in new words, so no identity has yet stayed blocking three rounds.
      ...round(3, [finding('F1', 'reworded')])
    ])
    expect(decisions[3]).toEqual({ type: 'dispatch_developer' })
    expect(decisions.at(-1)).toMatchObject({ type: 'pause', reason: 'max_rounds' })
    // Without the contest the cap stops at once.
    const plain = runScenario(initialLoopState(capped), [...round(1, [finding('F1')]), ...round(2, [finding('F9')])])
    expect(plain.decisions.at(-1)).toMatchObject({ type: 'pause', reason: 'max_rounds' })
  })

  it('a resolved finding that comes back still stops as a reappearance', () => {
    const { decisions } = runScenario(initialLoopState(V2), [
      ...round(1, [finding('F1')]),
      ...round(2, [finding('F2')]),
      ...round(3, [finding('F1')])
    ])
    expect(decisions.at(-1)).toMatchObject({ type: 'pause', reason: 'reappearance' })
  })

  it('three consecutive comparisons without a decrease stop, even when each round words its finding anew', () => {
    const { decisions } = runScenario(initialLoopState(V2), [
      ...round(1, [finding('F1', 'one')]),
      ...round(2, [finding('F1', 'two')]),
      ...round(3, [finding('F1', 'three')]),
      ...round(4, [finding('F1', 'four')])
    ])
    expect(decisions[3]).toEqual({ type: 'dispatch_developer' })
    expect(decisions[5]).toEqual({ type: 'dispatch_developer' })
    const stop = decisions.at(-1)
    expect(stop).toMatchObject({ type: 'pause', reason: 'no_progress' })
    expect((stop as { detail: string }).detail).toContain('3 consecutive reviewed comparisons')
    expect((stop as { detail: string }).detail).toContain('(1 → 1 → 1 → 1)')
  })

  it('a fall in the number of open blocking findings restarts the count; the first reviewed count is the baseline', () => {
    const two = (n: string) => [finding('F1', `${n}a`), finding('F2', `${n}b`)]
    const { decisions, state } = runScenario(initialLoopState(V2), [
      ...round(1, two('r1')),
      ...round(2, two('r2')),
      ...round(3, [finding('F1', 'r3')]),
      ...round(4, [finding('F1', 'r4')]),
      ...round(5, [finding('F1', 'r5')])
    ])
    expect(decisions.filter((d) => d.type === 'pause')).toEqual([])
    expect(state.findingLedger?.blockingCounts).toEqual([2, 2, 1, 1, 1])
    expect(state.findingLedger?.stalled).toBe(2)
  })

  it('the budgets survive a replay of the recorded state', () => {
    const first = runScenario(initialLoopState(V2), [...round(1, [finding('F1')]), ...round(2, [finding('F1')])])
    const replayed = JSON.parse(JSON.stringify(first.state)) as LoopState
    const { decisions } = runScenario(replayed, round(3, [finding('F1')]))
    expect(decisions.at(-1)).toMatchObject({ type: 'pause', reason: 'repeat_finding' })
  })

  it('a missing confidence is asked for once more, then review proceeds; a low one reviews at once', () => {
    const missing = runScenario(initialLoopState(V2), [
      ...round(1, [finding('F1')]),
      fakeGate(2, true),
      fakeGate(2, true)
    ])
    expect(missing.decisions.slice(-2)).toEqual([{ type: 'ask_confidence' }, { type: 'dispatch_reviewers' }])
    const low = runScenario(initialLoopState(V2), [
      ...round(1, [finding('F1')]),
      fakeGate(2, true, { confidence: { value: 20 } })
    ])
    expect(low.decisions.at(-1)).toEqual({ type: 'dispatch_reviewers' })
    // The shared rules still pause on a missing one.
    const shared = runScenario(freshState(), [...round(1, [finding('F1')]), fakeGate(2, true), fakeGate(2, true)])
    expect(shared.decisions.at(-1)).toMatchObject({ type: 'pause', reason: 'confidence' })
  })

  it('a run with no reviewed budgets keeps the two-consecutive-rounds repeat stop', () => {
    const { decisions } = runScenario(freshState(), [...round(1, [finding('F1')]), ...round(2, [finding('F1')])])
    expect(decisions.at(-1)).toMatchObject({ type: 'pause', reason: 'repeat_finding' })
  })
})

describe('assessRound — finding continuity (Engine flow v2)', () => {
  type Entry = { n: number; severity: string; file: string; line: number; text: string }
  /** The recorded incident, as transcribed: inert data, one entry per reported finding. */
  const incident: Entry[] = readFileSync(join(import.meta.dir, '../../fixtures/finding-continuity.txt'), 'utf8')
    .trimEnd()
    .split(/\n\n(?=#\d+ )/)
    .map((block) => {
      const [header = '', ...body] = block.split('\n')
      const match = /^#(\d+) (\w+) (\S+):(\d+)$/.exec(header)
      if (match === null) throw new Error(`unreadable incident entry: ${header}`)
      return {
        n: Number(match[1]),
        severity: match[2]!,
        file: match[3]!,
        line: Number(match[4]),
        text: body.join('\n')
      }
    })
  /** Round 1 is entries 1-4; rounds 2-5 are entries 5-8. */
  const entriesOfRound = (round: number): Entry[] => (round === 1 ? incident.slice(0, 4) : [incident[round + 2]!])

  const V2: LoopConfig = { ...CONFIG, maxRounds: 8, reviewedBudgets: V2_REVIEWED_BUDGETS }
  const observed = (entry: Entry, position: number, continues?: string): FindingObservation => ({
    id: `F${position + 1}`,
    severity: entry.severity.toLowerCase(),
    state: null,
    location: `${entry.file}:${entry.line}`,
    description: entry.text,
    fingerprint: entry.text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim(),
    severityScale: 'code-review',
    policyTreatment: 'blocking',
    ...(continues === undefined ? {} : { continues })
  })
  const verdictsOf = (round: number, findings: FindingObservation[], contested?: string[]): Observations => ({
    kind: 'verdicts',
    round,
    verdicts: [blockingVerdict('reviewer', findings), cleanVerdict('security')],
    ...(contested === undefined ? {} : { contested })
  })
  const gateOf = (round: number, head = `head${round}`): Observations =>
    fakeGate(round, true, { ...(round > 1 ? { confidence: { value: 80 } } : {}), stats: { head } })
  /** The identity assessment issued to the finding at `position` of the newest reviewed round. */
  const idAt = (state: LoopState, position: number): string => {
    const issued = state.findingLedger?.reports.at(-1)?.identities?.find((entry) => entry.index === position)
    if (issued === undefined) throw new Error(`no identity issued at position ${position}`)
    return issued.id
  }

  /** Replays the incident through the real assessment; `stopAtPause` stops feeding rounds at the first pause. */
  const replay = (budgets: ReviewedBudgets, stopAtPause: boolean) => {
    let state = initialLoopState({ ...V2, reviewedBudgets: budgets })
    const rounds: { round: number; blocking: number; decision: string }[] = []
    let first: { round: number; reason: string; detail: string } | null = null
    let generator: string | undefined
    for (let round = 1; round <= 5; round += 1) {
      state = assessRound(state, gateOf(round)).state
      // Only the ambiguous first handoff (round 2) carries an explicit claim, naming the identity assessment issued
      // entry 1; the later rewordings continue it by the line window alone.
      const findings = entriesOfRound(round).map((entry, position) =>
        observed(entry, position, round === 2 ? generator : undefined)
      )
      const assessed = assessRound(state, verdictsOf(round, findings))
      state = assessed.decision.type === 'dispatch_developer' ? recordDeveloperAttempt(assessed.state) : assessed.state
      if (round === 1) generator = state.findingLedger?.reports.at(-1)?.identities?.find((i) => i.index === 0)?.id
      const decision = assessed.decision
      rounds.push({
        round,
        blocking: state.findingLedger?.blockingCounts.at(-1) ?? -1,
        decision: decision.type === 'pause' ? `pause:${decision.reason}` : decision.type
      })
      if (decision.type === 'pause') {
        first ??= { round, reason: decision.reason, detail: decision.detail ?? '' }
        if (stopAtPause) break
      }
    }
    return { state, rounds, first, generator }
  }

  describe('findings_compared carries the durable identities', () => {
    const at = (line: number, text: string): Entry => ({ n: 0, severity: 'high', file: 'src/a.ts', line, text })
    const comparisons = (rounds: readonly Entry[][], budgets: ReviewedBudgets | undefined = V2.reviewedBudgets) => {
      let state = initialLoopState({ ...V2, reviewedBudgets: budgets })
      return rounds.map((entries, index) => {
        state = assessRound(state, gateOf(index + 1)).state
        const assessed = assessRound(
          state,
          verdictsOf(
            index + 1,
            entries.map((entry, position) => observed(entry, position))
          )
        )
        state =
          assessed.decision.type === 'dispatch_developer' ? recordDeveloperAttempt(assessed.state) : assessed.state
        const event = assessed.events.find((e) => e.event === 'findings_compared')
        if (event?.event !== 'findings_compared') throw new Error('no comparison')
        return event
      })
    }
    const unlimited: ReviewedBudgets = { fixAttempts: 9, stalledComparisons: 9 }

    it('carries a finding reworded near the same line over three rounds, though its wording reads as new', () => {
      const [first, second, third] = comparisons(
        [
          [at(10, 'the token is printed')],
          [at(11, 'a secret reaches the log')],
          [at(12, 'credential leaks to stdout')]
        ],
        unlimited
      )
      const id = first!.open_ids!
      expect(first).toMatchObject({ new_ids: id, carried_ids: [] })
      for (const later of [second!, third!]) {
        expect(later).toMatchObject({ open_ids: id, carried_ids: id, new_ids: [], resolved_ids: [], reopened_ids: [] })
        expect(later.new).toHaveLength(1)
        expect(later.recurring).toEqual([])
      }
    })

    it('reads a resolved finding raised again under the same words as reopened, not new', () => {
      const [first, second, third] = comparisons(
        [[at(10, 'the token is printed')], [], [at(10, 'the token is printed')]],
        unlimited
      )
      const id = first!.open_ids!
      expect(second).toMatchObject({ open_ids: [], resolved_ids: id })
      expect(third).toMatchObject({ open_ids: id, reopened_ids: id, new_ids: [], carried_ids: [] })
    })

    it('tells two findings in one file apart', () => {
      const [first, second] = comparisons(
        [[at(10, 'the token is printed'), at(200, 'the file is never closed')], [at(202, 'the handle stays open')]],
        unlimited
      )
      expect(first!.open_ids).toHaveLength(2)
      expect(second!.carried_ids).toHaveLength(1)
      expect(second!.resolved_ids).toHaveLength(1)
      expect([...second!.carried_ids!, ...second!.resolved_ids!].sort()).toEqual(first!.open_ids!)
    })

    it('records no identity list at all for a run that keeps no ledger', () => {
      let state = initialLoopState({ ...V2, reviewedBudgets: undefined })
      state = assessRound(state, gateOf(1)).state
      const { events } = assessRound(state, verdictsOf(1, [observed(at(10, 'the token is printed'), 0)]))
      const event = events.find((e) => e.event === 'findings_compared')!
      expect(Object.keys(event).filter((key) => key.endsWith('_ids'))).toEqual([])
    })
  })

  it('finding continuity replay stops at the production budget', () => {
    const { rounds, first, state, generator } = replay(V2_REVIEWED_BUDGETS, true)
    // The first pause and the per-round blocking counts, as the Principal reads them.
    console.log(
      `finding continuity replay: first pause ${first?.reason} after round ${first?.round}; rounds ${JSON.stringify(rounds)}`
    )
    expect(first).toMatchObject({ round: 3, reason: 'repeat_finding' })
    // No round 4 was fed: the run stopped after the second moved-head fix.
    expect(rounds.map((entry) => entry.round)).toEqual([1, 2, 3])
    expect(rounds.map((entry) => entry.blocking)).toEqual([4, 1, 1])
    expect(generator).toBeDefined()
    expect(state.findingLedger?.attempts).toEqual({ [generator!]: 2 })
    expect(first?.detail).toContain(generator!)
  })

  it('finding continuity replay keeps one id for five rounds', () => {
    const budgets: ReviewedBudgets = { fixAttempts: 5, stalledComparisons: 9 }
    const { rounds, first, state, generator } = replay(budgets, false)
    console.log(
      `finding continuity raised-budget replay: first pause ${first?.reason ?? 'none'}; rounds ${JSON.stringify(rounds)}`
    )
    expect(first).toBeNull()
    expect(rounds.map((entry) => entry.blocking)).toEqual([4, 1, 1, 1, 1])
    const ledger = state.findingLedger!
    // Every round named the generator's identity: one id, its fix attempts spent once per moved head.
    for (const report of ledger.reports.slice(1)) expect(report.blocking).toEqual([generator!])
    expect(ledger.attempts).toEqual({ [generator!]: 4 })
    // The other three findings of round 1 were never raised again: closed, with no budget of their own spent.
    const closed = Object.keys(ledger.closed ?? {})
    expect(closed).toHaveLength(3)
    expect(closed).not.toContain(generator!)
    for (const id of closed) expect(ledger.attempts[id]).toBeUndefined()
    expect(Object.keys(ledger.open ?? {})).toEqual([generator!])
  })

  it('finding continuity pauses despite falling totals', () => {
    const first = runScenario(initialLoopState(V2), [
      gateOf(1),
      verdictsOf(
        1,
        [incident[0]!, incident[1]!, incident[2]!].map((entry, position) => observed(entry, position))
      )
    ])
    const generator = idAt(first.state, 0)
    // Round 2: the Developer contests the generator finding; it is raised again (upheld), and the total falls to 2.
    const second = runScenario(first.state, [
      gateOf(2),
      verdictsOf(2, [observed(incident[4]!, 0, generator), observed(incident[1]!, 1)], [generator])
    ])
    expect(second.decisions.at(-1)).toEqual({ type: 'dispatch_developer' })
    // The first upheld contest costs no attempt.
    expect(second.state.findingLedger?.attempts[generator]).toBe(0)
    expect(second.state.findingLedger?.upheld).toEqual([generator])
    // Round 3: the total falls to 1, yet the same identity stays blocking for the third reviewed round.
    const third = runScenario(second.state, [gateOf(3), verdictsOf(3, [observed(incident[5]!, 0, generator)])])
    const stop = third.decisions.at(-1)
    expect(third.state.findingLedger?.blockingCounts).toEqual([3, 2, 1])
    expect(third.state.findingLedger?.attempts[generator]).toBe(1)
    expect(stop).toMatchObject({ type: 'pause', reason: 'no_progress' })
    const detail = (stop as { detail: string }).detail
    expect(detail).toContain(generator)
    expect(detail).toContain('3 consecutive reviewed rounds')
  })

  it('finding continuity counts only reviewed moved heads', () => {
    const first = runScenario(initialLoopState(V2), [gateOf(1), verdictsOf(1, [observed(incident[0]!, 0)])])
    const id = idAt(first.state, 0)
    const sameFinding = (round: number) => verdictsOf(round, [observed(incident[3 + round]!, 0, id)])
    // A red gate reaches no reviewer: no attempt, no streak step.
    const red = runScenario(first.state, [fakeGate(2, false, { failure: 'build failed' })])
    expect(red.state.findingLedger?.attempts).toEqual(first.state.findingLedger?.attempts)
    expect(red.state.findingLedger?.streaks).toEqual(first.state.findingLedger?.streaks)
    // The reviewed candidate that follows is one attempt and the second consecutive appearance.
    const moved = runScenario(red.state, [gateOf(3), sameFinding(3)])
    expect(moved.state.findingLedger?.attempts[id]).toBe(1)
    expect(moved.state.findingLedger?.streaks?.[id]).toBe(2)
    // The same head reviewed again (a replay) spends nothing and advances nothing.
    const replayed = runScenario(moved.state, [gateOf(4, 'head3'), sameFinding(4)])
    expect(replayed.state.findingLedger?.attempts[id]).toBe(1)
    expect(replayed.state.findingLedger?.streaks?.[id]).toBe(2)
    expect(replayed.decisions.filter((d) => d.type === 'pause')).toEqual([])
    // A flat count of distinct blockers still stops the aggregate way: each round words both anew.
    const flat = (n: number) =>
      verdictsOf(n, [
        { ...observed(incident[0]!, 0), fingerprint: `a${n}`, location: `${incident[0]!.file}:${1000 * n}` },
        { ...observed(incident[1]!, 1), fingerprint: `b${n}`, location: `${incident[1]!.file}:${1000 * n + 500}` }
      ])
    const stalled = runScenario(initialLoopState(V2), [
      gateOf(1),
      flat(1),
      gateOf(2),
      flat(2),
      gateOf(3),
      flat(3),
      gateOf(4),
      flat(4)
    ])
    expect(stalled.decisions.at(-1)).toMatchObject({ type: 'pause', reason: 'no_progress' })
    expect((stalled.decisions.at(-1) as { detail: string }).detail).toContain('3 consecutive reviewed comparisons')
  })

  it('finding continuity keeps a reworded continuation open', () => {
    const raised: LoopConfig = { ...V2, reviewedBudgets: { fixAttempts: 6, stalledComparisons: 6 } }
    const first = runScenario(initialLoopState(raised), [gateOf(1), verdictsOf(1, [observed(incident[0]!, 0)])])
    const id = idAt(first.state, 0)
    // Wording B continues the identity; wording A, which an earlier round used, returns while it is still open.
    const second = runScenario(first.state, [gateOf(2), verdictsOf(2, [observed(incident[4]!, 0, id)])])
    // Wording A sits 65 lines from where the identity now stands, outside the window, so it claims the identity.
    const third = runScenario(second.state, [gateOf(3), verdictsOf(3, [observed(incident[0]!, 0, id)])])
    for (const run of [second, third]) expect(run.decisions.at(-1)).toEqual({ type: 'dispatch_developer' })
    expect(idAt(third.state, 0)).toBe(id)
    expect(Object.keys(third.state.findingLedger?.open ?? {})).toEqual([id])
    expect(third.state.findingLedger?.closed).toEqual({})
    // Without the ledger the comparison by wording still reads the same sequence as a reappearance.
    const keyed = runScenario(initialLoopState({ ...CONFIG, maxRounds: 8 }), [
      gateOf(1),
      verdictsOf(1, [observed(incident[0]!, 0)]),
      gateOf(2),
      verdictsOf(2, [observed(incident[4]!, 0)]),
      gateOf(3),
      verdictsOf(3, [observed(incident[0]!, 0)])
    ])
    expect(keyed.decisions.at(-1)).toMatchObject({ type: 'pause', reason: 'reappearance' })
  })

  it('finding continuity pauses a closed finding that returns', () => {
    const raised: LoopConfig = { ...V2, reviewedBudgets: { fixAttempts: 6, stalledComparisons: 6 } }
    const first = runScenario(initialLoopState(raised), [gateOf(1), verdictsOf(1, [observed(incident[0]!, 0)])])
    const recorded = idAt(first.state, 0)
    // A reviewed round without it closes it; the same finding then blocks again.
    const away = runScenario(first.state, [gateOf(2), verdictsOf(2, [observed(incident[1]!, 0)])])
    const back = runScenario(away.state, [gateOf(3), verdictsOf(3, [observed(incident[0]!, 0)])])
    const stop = back.decisions.at(-1) as { type: string; reason: string; detail: string }
    expect(stop).toMatchObject({ type: 'pause', reason: 'reappearance' })
    expect(stop.detail).toContain(recorded)
    expect(idAt(back.state, 0)).toBe(recorded)
  })

  it('finding continuity honours a claim once per round', () => {
    const first = runScenario(initialLoopState(V2), [gateOf(1), verdictsOf(1, [observed(incident[0]!, 0)])])
    const id = idAt(first.state, 0)
    // Two findings in the open finding's file both claim it: the first holds it, the second is a new identity.
    const second = runScenario(first.state, [
      gateOf(2),
      verdictsOf(2, [observed(incident[4]!, 0, id), observed(incident[1]!, 1, id)])
    ])
    expect(idAt(second.state, 0)).toBe(id)
    expect(idAt(second.state, 1)).not.toBe(id)
  })

  /** A finding at `file:line` with its own wording, so no two findings of a test match by key. */
  const at = (file: string, line: number, text: string, continues?: string): FindingObservation =>
    observed({ n: 0, severity: 'MAJOR', file, line, text }, 0, continues)
  /** A finding that names only its file. */
  const fileLevel = (file: string, text: string, continues?: string): FindingObservation => ({
    ...at(file, 0, text, continues),
    location: file
  })
  /** `findings` raised by `role`'s seat, with the other seat clean. */
  const seatRound = (round: number, role: 'reviewer' | 'security', findings: FindingObservation[]): Observations => ({
    kind: 'verdicts',
    round,
    verdicts: [
      role === 'reviewer' ? blockingVerdict('reviewer', findings) : cleanVerdict('reviewer'),
      role === 'security' ? blockingVerdict('security', findings) : cleanVerdict('security')
    ]
  })
  /** The identity each of the newest round's findings was issued, by position. */
  const idsOf = (state: LoopState): string[] =>
    (state.findingLedger?.reports.at(-1)?.identities ?? []).map((entry) => entry.id)
  const FILE = 'src/a.ts'

  it('finding continuity chooses the nearest in-window prior id', () => {
    const first = runScenario(initialLoopState(V2), [
      gateOf(1),
      verdictsOf(1, [at(FILE, 100, 'alpha flaw'), at(FILE, 112, 'beta flaw')])
    ])
    const [alpha, beta] = idsOf(first.state) as [string, string]
    // 119 is 19 from alpha and 7 from beta: the nearer one, though alpha was allocated first; the other seat raised it.
    const second = runScenario(first.state, [gateOf(2), seatRound(2, 'security', [at(FILE, 119, 'gamma flaw')])])
    expect(idsOf(second.state)).toEqual([beta])
    // The budget carries across the seat change.
    expect(second.state.findingLedger?.attempts[beta!]).toBe(1)
    // Exactly 19 lines away is inside the window (inclusive); alpha alone is that far from 81 and 119.
    const low = runScenario(first.state, [gateOf(2), verdictsOf(2, [at(FILE, 81, 'delta flaw')])])
    expect(idsOf(low.state)).toEqual([alpha])
    const high = runScenario(first.state, [gateOf(2), verdictsOf(2, [at(FILE, 119, 'epsilon flaw')])])
    expect(idsOf(high.state)).toEqual([beta])
  })

  it('finding continuity breaks a line-distance tie deterministically', () => {
    const first = runScenario(initialLoopState(V2), [
      gateOf(1),
      verdictsOf(1, [at(FILE, 100, 'alpha flaw'), at(FILE, 120, 'beta flaw')])
    ])
    const [alpha, beta] = idsOf(first.state) as [string, string]
    // 110 is 10 from both: the lowest allocation number wins, and each prior id is continued once per round.
    const second = runScenario(first.state, [
      gateOf(2),
      verdictsOf(2, [at(FILE, 110, 'gamma flaw'), at(FILE, 110, 'delta flaw')])
    ])
    expect(idsOf(second.state)).toEqual([alpha, beta])
    // A third finding in the window finds both ids spent and starts its own.
    const third = runScenario(first.state, [
      gateOf(2),
      verdictsOf(2, [at(FILE, 110, 'gamma flaw'), at(FILE, 110, 'delta flaw'), at(FILE, 110, 'zeta flaw')])
    ])
    const ids = idsOf(third.state)
    expect(ids.slice(0, 2)).toEqual([alpha, beta])
    expect([alpha, beta]).not.toContain(ids[2])
  })

  it('finding continuity reserves a valid claim before fallback', () => {
    const first = runScenario(initialLoopState(V2), [
      gateOf(1),
      verdictsOf(1, [at(FILE, 100, 'alpha flaw'), at(FILE, 300, 'beta flaw')])
    ])
    const [alpha, beta] = idsOf(first.state) as [string, string]
    // The first finding is nearest to alpha, but the second validly claims it: the claim wins, the first starts anew.
    const second = runScenario(first.state, [
      gateOf(2),
      verdictsOf(2, [at(FILE, 101, 'gamma flaw'), at(FILE, 290, 'delta flaw', alpha)])
    ])
    const ids = idsOf(second.state)
    expect(ids[1]).toBe(alpha)
    expect([alpha, beta]).not.toContain(ids[0])
    // An unknown claim, a claim in another file and a repeated claim supply no authority: the window decides alone.
    const unknown = runScenario(first.state, [
      gateOf(2),
      verdictsOf(2, [at(FILE, 103, 'eta flaw', 'no-such-loop:F99')])
    ])
    expect(idsOf(unknown.state)).toEqual([alpha])
    const otherFile = runScenario(first.state, [
      gateOf(2),
      verdictsOf(2, [at('src/b.ts', 100, 'theta flaw', alpha), at(FILE, 104, 'iota flaw')])
    ])
    expect(idsOf(otherFile.state)[1]).toBe(alpha)
    expect(idsOf(otherFile.state)[0]).not.toBe(alpha)
  })

  it('finding continuity allocates an independent out-of-window budget', () => {
    const first = runScenario(initialLoopState(V2), [
      gateOf(1),
      verdictsOf(1, [at(FILE, 100, 'alpha flaw'), fileLevel(FILE, 'beta flaw')])
    ])
    const prior = idsOf(first.state)
    // Twenty lines of drift, another file and no line each start their own budget; none takes a prior id.
    const second = runScenario(first.state, [
      gateOf(2),
      verdictsOf(2, [
        at(FILE, 120, 'one flaw'),
        at('src/other.ts', 100, 'two flaw'),
        fileLevel(FILE, 'three flaw'),
        { ...at(FILE, 0, 'four flaw'), location: undefined }
      ])
    ])
    const ids = idsOf(second.state)
    expect(new Set(ids).size).toBe(4)
    for (const id of ids) {
      expect(prior).not.toContain(id)
      expect(second.state.findingLedger?.streaks?.[id]).toBe(1)
    }
    // A file-level finding continues only through a valid claim.
    const claimed = runScenario(first.state, [gateOf(2), verdictsOf(2, [fileLevel(FILE, 'five flaw', prior[1]!)])])
    expect(idsOf(claimed.state)).toEqual([prior[1]!])
    // The ambiguous first replay hop without a claim: 989 is 41 from 948 and 65 from 924, both outside the window.
    const hop = runScenario(initialLoopState(V2), [
      gateOf(1),
      verdictsOf(
        1,
        incident.slice(0, 4).map((entry, position) => observed(entry, position))
      ),
      gateOf(2),
      verdictsOf(2, [observed(incident[4]!, 0)])
    ])
    const [issued] = idsOf(hop.state)
    expect(idsOf(first.state)).not.toContain(issued!)
    expect(hop.state.findingLedger?.attempts[issued!]).toBeUndefined()
    expect(Object.keys(hop.state.findingLedger?.open ?? {})).toEqual([issued!])
  })

  it('finding continuity replays explicit then inferred matches', () => {
    const production = replay(V2_REVIEWED_BUDGETS, true)
    expect(production.first).toMatchObject({ round: 3, reason: 'repeat_finding' })
    expect(production.first?.detail).toContain(production.generator!)
    const raised = replay({ fixAttempts: 5, stalledComparisons: 9 }, false)
    expect(raised.first).toBeNull()
    expect(raised.generator).toBe(production.generator)
    for (const report of raised.state.findingLedger!.reports.slice(1))
      expect(report.blocking).toEqual([raised.generator!])
  })

  it('finding continuity reports a recorded regression', () => {
    const first = runScenario(initialLoopState(V2), [gateOf(1), verdictsOf(1, [observed(incident[0]!, 0)])])
    const recorded = idAt(first.state, 0)
    // Round 2 raises another finding: the first one is closed, with its id on record.
    const second = runScenario(first.state, [gateOf(2), verdictsOf(2, [observed(incident[1]!, 0)])])
    expect(Object.keys(second.state.findingLedger?.closed ?? {})).toEqual([recorded])
    // A claim to continue a closed finding is no valid continuation: a new identity is issued.
    const claimed = runScenario(second.state, [
      gateOf(3),
      verdictsOf(3, [{ ...observed(incident[2]!, 0, recorded), fingerprint: 'unrelated' }])
    ])
    expect(idAt(claimed.state, 0)).not.toBe(recorded)
    // The exact historical recurrence resolves to the recorded id, and inherits none of its earlier budget.
    const back = runScenario(second.state, [gateOf(3), verdictsOf(3, [observed(incident[0]!, 0)])])
    expect(back.decisions.at(-1)).toMatchObject({ type: 'pause', reason: 'reappearance' })
    expect((back.decisions.at(-1) as { detail: string }).detail).toContain(recorded)
    expect(idAt(back.state, 0)).toBe(recorded)
    expect(back.state.findingLedger?.attempts[recorded]).toBeUndefined()
    expect(back.state.findingLedger?.streaks?.[recorded]).toBe(1)
  })
})

describe('assessRound — the outcome the end of a round names', () => {
  const ended = (events: readonly { event: string }[]) =>
    events.filter((e) => e.event === 'round_ended').map((e) => (e as unknown as { outcome: string }).outcome)
  const red = (failure: string) => fakeGate(1, false, { failure })
  const headless = (failure: string): Observations => ({
    kind: 'mechanical_failure',
    round: 1,
    failure,
    stats: fakeStats(1)
  })
  const blocking = (id: string, fingerprint: string) => ({
    id,
    severity: 'major',
    state: null,
    location: 'src/a.ts:10',
    fingerprint,
    severityScale: 'code-review',
    policyTreatment: 'blocking' as const
  })
  const reviewed = (round: number, ...findings: ReturnType<typeof blocking>[]) => [
    fakeGate(round, true, round > 1 ? { confidence: { value: 80 } } : {}),
    fakeVerdicts(round, [blockingVerdict('reviewer', findings), cleanVerdict('security')])
  ]
  const roundOne = reviewed(1, blocking('F1', 'alpha'))

  it('the time stop says stopped', () => {
    const { events } = runScenario(freshState(), [fakeGate(1, true)], () => ({
      elapsedMs: 181 * 60_000,
      byPhaseMs: {}
    }))
    expect(ended(events)).toEqual(['stopped'])
  })

  it('a repeated failure of attempts that gave no head says stopped', () => {
    const failure = 'push never landed'
    const { events } = runScenario(freshState(), [headless(failure), headless(failure)])
    expect(ended(events)).toEqual(['stopped'])
  })

  it('a stalled Developer whose red check is named again says stopped', () => {
    const failure = 'failing check-run(s): test'
    const { events } = runScenario(freshState(), [red(failure), headless(failure)])
    // The red gate was judged; the stall that names it again is the loop's own stop.
    expect(ended(events)).toEqual(['changes_requested', 'stopped'])
  })

  it('a confidence that is still missing says stopped', () => {
    const { events, decisions } = runScenario(freshState(), [...roundOne, fakeGate(2, true), fakeGate(2, true)])
    expect(decisions.at(-1)).toEqual({ type: 'pause', reason: 'confidence' })
    expect(ended(events)).toEqual(['changes_requested', 'stopped'])
  })

  it('a second low confidence says stopped', () => {
    const low = fakeGate(2, true, { confidence: { value: 40 } })
    const { events, decisions } = runScenario(freshState(), [...roundOne, low, low])
    expect(decisions.at(-1)).toEqual({ type: 'pause', reason: 'confidence' })
    // The first low confidence sends the Developer back; only the pause is a stop.
    expect(ended(events)).toEqual(['changes_requested', 'changes_requested', 'stopped'])
  })

  it('the pause after repeated failed checks keeps changes_requested', () => {
    const { events, decisions } = runScenario(freshState(), [red('check test failed'), red('check test failed')])
    expect(decisions.at(-1)).toMatchObject({ type: 'pause', reason: 'repeat_failure' })
    expect(ended(events)).toEqual(['changes_requested', 'changes_requested'])
  })

  it('the pause on a reappearing finding keeps changes_requested', () => {
    const { events, decisions } = runScenario(freshState(), [
      ...roundOne,
      ...reviewed(2, blocking('F1', 'beta')),
      ...reviewed(3, blocking('F1', 'alpha'))
    ])
    expect(decisions.at(-1)).toEqual({ type: 'pause', reason: 'reappearance' })
    expect(ended(events)).toEqual(['changes_requested', 'changes_requested', 'changes_requested'])
  })

  it('the pause on a repeated finding keeps changes_requested', () => {
    const { events, decisions } = runScenario(freshState(), [...roundOne, ...reviewed(2, blocking('F1', 'alpha'))])
    expect(decisions.at(-1)).toMatchObject({ type: 'pause', reason: 'repeat_finding' })
    expect(ended(events)).toEqual(['changes_requested', 'changes_requested'])
  })
})

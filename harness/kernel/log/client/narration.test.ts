import { narrate as narrateRecord } from '@attalabs/vinaya-log-sdk/narration'
import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { buildExecution } from '../fixtures/executions'
import { codesWrittenIn, writtenPauseCodes } from '../fixtures/pause-codes'
import { registerRole, restoreRoleRegistry, saveRoleRegistry, type RoleRegistrySnapshot } from '../roles'
import { NARRATION_KINDS, narrate, pauseWords, reasonWaitsOn } from './narration'

let savedRoles: RoleRegistrySnapshot
beforeAll(() => {
  savedRoles = saveRoleRegistry()
  for (const [name, reading, title, reviews] of [
    ['developer', 'developer', 'Developer', false],
    ['code-reviewer', 'code reviewer', 'Code review', true],
    ['security', 'security reviewer', 'Security', true]
  ] as const)
    registerRole(name, { reading, title, reviews })
})
afterAll(() => restoreRoleRegistry(savedRoles))

type Parsed = Record<string, any>

function records(name: Parameters<typeof buildExecution>[0]): Parsed[] {
  return buildExecution(name).lines.map((line) => JSON.parse(line.raw))
}

/** Each record of an execution narrated with the records before it, as a screen reading the Log in order would. */
function narrated(name: Parameters<typeof buildExecution>[0]) {
  const all = records(name)
  return all.map((record, index) => narrate(record, all.slice(0, index)))
}

/** The header every stored record carries, which the Log SDK's line reader checks before it converts a record. */
const stored = {
  meta: {
    schema: 1,
    run_id: 'run-x',
    repo: 'acme/widgets',
    vinaya: '0.0.0',
    doctrine: 'vinaya-strict@test',
    host: 'cli',
    machine: 'cafebabe',
    ts: '2026-08-01T00:00:00.000Z',
    seq: 1
  },
  subject: { issue: null, role: 'unattributed' },
  payload: {}
}
const loop = { ...stored, kind: 'dev_review_loop', loop_id: 'loop-x' }

/** The fields each loop event must carry to be a valid stored record; a test overrides the ones it is about. */
const REQUIRED: Record<string, Record<string, unknown>> = {
  gate_result_read: { round: 1, head: 'abc', green: true },
  verdicts_read: { round: 1, head: 'abc', all_approve: false, blockers: 0 },
  stop_condition_met: { round: 1, condition: 'green' },
  paused: { round: 1, reason: 'principal_item' },
  round_ended: {
    round: 1,
    base_head: 'abc',
    head: 'abd',
    files_changed: 0,
    insertions: 0,
    deletions: 0,
    wall_ms: 0,
    outcome: 'green'
  },
  conflict_reentry: { task: 1, pr: 1, attempt: 1, bound: 3 },
  sent_back: { round: 1, cause: 'conflict' },
  driver_exited: { task: 1, reason: 'finished', last_decision: 'none' },
  resumed: { round: 1, by: 'principal' }
}

/** A loop event carrying every field its record requires. */
const loopEvent = (event: string) => ({ ...loop, ...REQUIRED[event], event })

describe('narrate — fixture executions, expected lines written by hand', () => {
  it('the three-round execution reads round by round', () => {
    expect(narrated('three-rounds-recurring-finding').filter((line) => line !== null)).toEqual([
      { kind: 'starting', text: 'Round 1 started.' },
      { kind: 'working', text: 'The developer is working on round 1.' },
      { kind: 'done', text: 'The developer finished its turn.' },
      { kind: 'done', text: 'Round 1: the checks passed.' },
      { kind: 'working', text: 'The code reviewer is reviewing round 1.' },
      { kind: 'done', text: 'The code reviewer finished its turn.' },
      { kind: 'information', text: 'Round 1 verdicts: 1 blocking.' },
      { kind: 'information', text: 'Round 1 ended after 8m 44s: changes requested. Confidence: —.' },
      { kind: 'starting', text: 'Round 2 started.' },
      { kind: 'working', text: 'The developer is working on round 2.' },
      { kind: 'done', text: 'The developer finished its turn.' },
      { kind: 'done', text: 'Round 2: the checks passed.' },
      { kind: 'working', text: 'The code reviewer is reviewing round 2.' },
      { kind: 'done', text: 'The code reviewer finished its turn.' },
      { kind: 'information', text: 'Round 2 verdicts: 1 blocking.' },
      { kind: 'information', text: 'Round 2 ended after 2m 44s: changes requested. Confidence: 70.' },
      { kind: 'starting', text: 'Round 3 started.' },
      { kind: 'working', text: 'The developer is working on round 3.' },
      { kind: 'done', text: 'The developer finished its turn.' },
      { kind: 'done', text: 'Round 3: the checks passed.' },
      { kind: 'working', text: 'The code reviewer is reviewing round 3.' },
      { kind: 'done', text: 'The code reviewer finished its turn.' },
      { kind: 'done', text: 'Round 3 verdicts: The code reviewer approved; the security reviewer approved.' },
      { kind: 'done', text: 'Round 3 ended after 7m 43s: approved. Confidence: 92 (after the extra turn).' },
      { kind: 'done', text: 'The loop stopped: every check and review passed.' }
    ])
  })

  it('the paused execution says a person has to act, and the resume has no wording', () => {
    const lines = narrated('paused-and-resumed')
    const events = records('paused-and-resumed').map((r) => r.event)
    expect(lines[events.indexOf('paused')]).toEqual({
      kind: 'blocked',
      text: 'The loop paused for a person: an item needs a person to decide.'
    })
    expect(lines[events.indexOf('resumed')]).toBeNull()
  })

  it('the escalated execution says who decides', () => {
    const lines = narrated('escalated-handoff').filter((line) => line !== null)
    expect(lines.slice(-3)).toEqual([
      { kind: 'blocked', text: 'The developer raised an escalation (strategy). A person has to decide.' },
      { kind: 'blocked', text: 'The loop stopped itself: a role escalated a question. A person has to act.' },
      { kind: 'blocked', text: 'Round 1 ended after 8m 48s: a role escalated, a person has to decide.' }
    ])
  })
})

describe('narrate — confidence at a round end', () => {
  const read = (extra: Record<string, unknown>) => ({
    ...loopEvent('gate_result_read'),
    round: 2,
    green: true,
    ...extra
  })
  const ended = { ...loopEvent('round_ended'), round: 2, wall_ms: 59_500, outcome: 'green' }

  it('states the value as stated', () => {
    expect(narrate(ended, [read({ confidence_value: 64 })])?.text).toBe(
      'Round 2 ended after 1m 0s: approved. Confidence: 64.'
    )
  })

  it('marks a value stated after the extra turn', () => {
    expect(narrate(ended, [read({ confidence_value: 64, extra_turn_spent: true })])?.text).toContain(
      'Confidence: 64 (after the extra turn).'
    )
  })

  it('shows a dash when none was asked', () => {
    expect(narrate(ended, [read({})])?.text).toContain('Confidence: —.')
  })

  it('says not given when recorded unavailable, and never a number', () => {
    const text = narrate(ended, [read({ confidence_unavailable: true })])?.text
    expect(text).toContain('Confidence: not given.')
    expect(text).not.toMatch(/\d+\.$/)
  })

  it('claims nothing about confidence when the round has no gate read to go by', () => {
    expect(narrate(ended)?.text).toBe('Round 2 ended after 1m 0s: approved.')
    expect(narrate(ended, [{ ...read({ confidence_value: 64 }), round: 1 }])?.text).not.toContain('Confidence')
    expect(narrate(ended, [{ ...read({ confidence_value: 64 }), loop_id: 'other' }])?.text).not.toContain('Confidence')
  })

  it('never states an out-of-range value', () => {
    // A gate read stating 140 is no valid stored record, so the round end has no read to take a number from.
    expect(narrate(ended, [read({ confidence_value: 140 })])?.text).not.toContain('140')
  })
})

describe('narrate — who acts on a pause or stop', () => {
  const pause = (reason_code?: string, reason = 'principal_item') =>
    narrate({ ...loopEvent('paused'), round: 1, reason, reason_code })

  it('a reason a person must act on says so', () => {
    expect(pause('repeat_failure')).toEqual({
      kind: 'blocked',
      text: 'The loop paused for a person: the same mechanical failure happened twice in a row.'
    })
  })

  it('a reason the loop pauses itself on says the loop did', () => {
    expect(pause('objectives_changed')).toEqual({
      kind: 'paused',
      text: 'The loop paused itself: the objectives changed during the round.'
    })
  })

  it('an unknown code reads as paused with the code and no guess about who acts', () => {
    expect(pause('mystery-reason')).toEqual({ kind: 'paused', text: 'Paused: mystery-reason.' })
    expect(pause('unknown')).toEqual({ kind: 'paused', text: 'Paused: unknown.' })
  })

  it('a pause whose code is not a code, or whose reason is free text, is no stored record and has no line', () => {
    expect(pause('has spaces and /paths', 'refreeze_needed')).toBeNull()
    expect(narrate({ ...loopEvent('paused'), round: 2, reason: '\u001b[31mred and /a/path' })).toBeNull()
  })

  it('stop conditions read as who acts', () => {
    const stop = (condition: unknown) => narrate({ ...loopEvent('stop_condition_met'), round: 3, condition })
    expect(stop('time_budget')).toEqual({
      kind: 'blocked',
      text: 'The loop stopped itself: the time budget was passed. A person has to act.'
    })
    expect(stop('green')?.kind).toBe('done')
    expect(stop('from-the-future')).toBeNull()
    expect(stop(7)).toBeNull()
  })
})

describe('narrate — other records', () => {
  it('a verdict names each reviewer, its outcome and its blockers', () => {
    expect(
      narrate({
        ...loopEvent('verdicts_read'),
        round: 2,
        all_approve: false,
        blockers: 1,
        reviewers: [
          { role: 'code-reviewer', outcome: 'changes_requested', blockers: 1 },
          { role: 'security', outcome: 'not_reviewed', blockers: 0 }
        ]
      })
    ).toEqual({
      kind: 'information',
      text: 'Round 2 verdicts: The code reviewer asked for changes (1 blocking); the security reviewer did not review.'
    })
  })

  it('a failed gate reads as failed', () => {
    expect(narrate({ ...loopEvent('gate_result_read'), round: 4, green: false })).toEqual({
      kind: 'failed',
      text: 'Round 4: the checks failed.'
    })
  })

  it('a driver exit reads by how it ended', () => {
    const exit = (extra: Record<string, unknown>) => narrate({ ...loopEvent('driver_exited'), ...extra })
    expect(exit({ reason: 'finished', exit_code: 0 })).toEqual({
      kind: 'done',
      text: 'The driver finished (exit code 0).'
    })
    expect(exit({ reason: 'paused' })?.kind).toBe('paused')
    expect(exit({ reason: 'reexec' })?.kind).toBe('information')
    expect(exit({ reason: 'error', error_class: 'ENOENT', exit_code: 1 })).toEqual({
      kind: 'failed',
      text: 'The driver stopped on an error (ENOENT) (exit code 1).'
    })
    expect(exit({ reason: 'signal' })?.kind).toBe('failed')
  })

  it('a conflict re-entry of a published pull request names the pull request and how many of the bound it spent', () => {
    expect(narrate({ ...loopEvent('conflict_reentry'), task: 7, pr: 70, attempt: 1, bound: 3 })).toEqual({
      kind: 'working',
      text: 'Pull request #70 fell into conflict with the default branch after it was published: the loop re-entered by itself to send it back to the Developer (re-entry 1 of 3).'
    })
    expect(narrate({ ...loopEvent('conflict_reentry'), pr: 'x' })).toBeNull()
  })

  it('no line carries a symbol other than the dash, a time or a path', () => {
    const lines = [
      ...narrated('three-rounds-recurring-finding'),
      ...narrated('paused-and-resumed'),
      ...narrated('escalated-handoff')
    ].filter((line) => line !== null)
    for (const line of lines) {
      expect(NARRATION_KINDS).toContain(line.kind)
      expect(line.text).not.toMatch(/[✓✗⚠●○▶■]|\d{2}:\d{2}:\d{2}|\//)
      expect(line.text.includes(String.fromCharCode(27))).toBe(false)
    }
  })
})

describe('narrate — records it has no wording for, and malformed ones', () => {
  it('returns nothing for a record kind or event it does not know', () => {
    expect(narrate({ kind: 'telepathy', event: 'sent' })).toBeNull()
    expect(narrate({ ...loopEvent('a_future_event') })).toBeNull()
    expect(narrate({ ...loopEvent('resumed'), round: 1, by: 'principal' })).toBeNull()
    expect(narrate({ kind: 'dispatch', event: 'dispatch_failed' })).toBeNull()
  })

  it('never throws on a malformed record', () => {
    const hostile: unknown[] = [
      null,
      undefined,
      7,
      'text',
      [],
      {},
      { kind: 'dev_review_loop' },
      { ...loopEvent('round_ended'), round: 'two', wall_ms: 'long', outcome: {} },
      { ...loopEvent('verdicts_read'), reviewers: [null, 4, { role: 9 }], blockers: 'many' },
      {
        ...loopEvent('paused'),
        reason_code: {
          toString: () => {
            throw new Error('boom')
          }
        }
      },
      { ...loopEvent('driver_exited'), reason: 'error', error_class: 12, exit_code: 'x' },
      { kind: 'dispatch', event: 'dispatched', target_role: { x: 1 }, round: 'one' },
      { kind: 'dispatch', event: 'outcome_received', outcome: null }
    ]
    for (const record of hostile) {
      expect(() => narrate(record)).not.toThrow()
      expect(() => narrate({ ...loopEvent('round_ended'), round: 1 }, [record, null, 3] as unknown[])).not.toThrow()
    }
    expect(() => narrate({ ...loopEvent('round_ended'), round: 1 }, 'nope' as unknown as unknown[])).not.toThrow()
    expect(narrate(null)).toBeNull()
    expect(narrate({ ...loopEvent('gate_result_read'), round: 1, green: 'yes' })).toBeNull()
  })
})

describe('reasonWaitsOn — the same table the lines read', () => {
  it('names who a reason waits on, and nothing for a reason the table does not hold', () => {
    expect(reasonWaitsOn('max_rounds')).toBe('person')
    expect(reasonWaitsOn('stale_driver')).toBe('loop')
    expect(reasonWaitsOn(null, 'principal_item')).toBe('person')
    expect(reasonWaitsOn(null, 'refreeze_needed')).toBeNull()
    expect(reasonWaitsOn('brand_new_reason', 'escalation')).toBeNull()
  })

  it('agrees with the line a pause reads as', () => {
    for (const code of ['max_rounds', 'stale_driver', 'ruling_posted', 'no_push', 'brand_new_reason']) {
      const line = narrate({ ...loopEvent('paused'), round: 1, reason: 'escalation', reason_code: code })
      const waitsOn = reasonWaitsOn(code)
      expect(line?.kind).toBe(waitsOn === 'person' ? 'blocked' : 'paused')
      if (waitsOn === null) expect(line?.text).toBe(`Paused: ${code}.`)
    }
  })
})

describe('every pause code the loop writes', () => {
  const codes = writtenPauseCodes()

  it('is read from the source files, the ones written as text and the ones built', () => {
    for (const code of [
      'developer_refusal_cap',
      'developer_blocked_recovery',
      'developer_forge_outage',
      'developer_rate_limited',
      'developer_turn_no_adapter',
      'halt',
      'max_rounds',
      'no_push'
    ])
      expect(codes).toContain(code)
  })

  it('is read from every way a code is written, and a way it cannot read fails', () => {
    const read = (text: string) => codesWrittenIn('executing/new.ts', text)
    expect(read("driverDecidedPauseEvents(id, state, round, stats, 'new_code', cause)")).toEqual(['new_code'])
    expect(
      read(
        "const stop = (condition: 'first_code' | 'second_code') => pausedEvent(state, 1, 'principal_item', condition)"
      )
    ).toEqual(['first_code', 'second_code'])
    expect(read("const code = 'held_code'\nlog({ reason_code: code })")).toEqual(['held_code'])
    expect(() => read('pausedEvent(state, 1, reason, codeFor(state))')).toThrow('cannot be read')
    expect(() => read('const write = (code: string) => log({ reason_code: code })')).toThrow('cannot be read')
  })

  it('has plain words, and its line says who acts where the code tells', () => {
    expect(codes.filter((code) => pauseWords(code) === null)).toEqual([])
    for (const code of codes) {
      const line = narrate({ ...loopEvent('paused'), round: 1, reason: 'escalation', reason_code: code })
      const who = reasonWaitsOn(code)
      const opening =
        who === 'person'
          ? 'The loop paused for a person'
          : who === 'loop'
            ? 'The loop paused itself'
            : 'The loop paused'
      expect(line?.text).toBe(`${opening}: ${pauseWords(code)}.`)
    }
  })

  it('waits on a person for refused work, and claims no one for a halt that names no reason', () => {
    expect(reasonWaitsOn('developer_refusal_cap')).toBe('person')
    expect(reasonWaitsOn('halt')).toBeNull()
  })

  it('a round recorded as stopped reads as stopped, not only as ended', () => {
    const line = narrateRecord({
      kind: 'span',
      name: 'vinaya.round 1',
      startTime: '1000000000',
      time: '2000000000',
      attributes: { 'vinaya.round.number': 1, 'vinaya.round.outcome': 'stopped' }
    })
    expect(line?.text).toStartWith('Round 1 ended')
    expect(line?.text).toContain(': stopped before it was complete.')
  })
})

describe('a pause for a GitHub limit, recorded in the earlier format', () => {
  const pause = (cause?: string) =>
    narrate({
      ...loopEvent('paused'),
      round: 1,
      reason: 'principal_item',
      reason_code: 'infrastructure',
      ...(cause === undefined ? {} : { cause })
    })

  it('a GitHub limit says the run goes on by itself', () => {
    expect(pause('forge-rate-limit')).toEqual({
      kind: 'paused',
      text: "The loop paused itself: GitHub's request limit is used up, and the run goes on by itself once GitHub resets it."
    })
  })

  it('another cause is named, and no cause says the cause is not known', () => {
    expect(pause('forge-timeout')).toEqual({
      kind: 'paused',
      text: 'The loop paused itself: the connection to GitHub failed.'
    })
    expect(pause()).toEqual({
      kind: 'blocked',
      text: 'The loop paused for a person: a step could not be carried out and the cause is not known.'
    })
  })
})

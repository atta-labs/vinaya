import {
  initialLoopState,
  type DevReviewLoopEventInput,
  type LoopState
} from '@harness/workflow/tools/dev-review-policy/types'
import {
  reconstructRounds,
  type ReconstructedJournal
} from '@harness/workflow/tools/dev-review-policy/journal-reconstruction'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { readIssueStartWithLabels } from '@harness/workflow/loops/dev-review/driver/developer-dispatch'
import * as lifecycle from '@harness/workflow/loops/dev-review/driver/driver-lifecycle'
import {
  createDriverExitRecorder,
  keepDriverLock,
  seedLoopHistory,
  taskRunId,
  writeRunLifecycleEvent,
  type DriverExitReason
} from '@harness/workflow/loops/dev-review/driver/driver-lifecycle'
import type { RunRecorder } from '@harness/kernel/log/run-recorder'
import { restatedRoundStarts } from '@harness/workflow/loops/dev-review/driver/round-assess'
import {
  attributeOf,
  createRunLifecycleWorld,
  eventNameOf,
  type RunLifecycleWorld
} from '@harness/workflow/tests/run-lifecycle-world'

const scratch: string[] = []
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const loopLog = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'driver-lifecycle-'))
  scratch.push(dir)
  return join(dir, 'driver.log')
}

describe('the run lifecycle through the run handle', () => {
  const loop = (fields: Record<string, unknown>): DevReviewLoopEventInput =>
    ({ kind: 'dev_review_loop', payload: {}, loop_id: 'l1', ...fields }) as unknown as DevReviewLoopEventInput
  const started = loop({
    event: 'loop_started',
    task: 7,
    title: 'A task',
    policy: {
      max_rounds: 5,
      reviewers: ['code-reviewer', 'security'],
      models: { developer: 'opus', security: 'sonnet' }
    }
  })
  const write = (world: RunLifecycleWorld, recorder: RunRecorder, event: DevReviewLoopEventInput): void => {
    expect(
      writeRunLifecycleEvent(
        event,
        { runId: 'run-1', repository: 'atta-labs/vinaya' },
        { recorder, runtimeDir: () => world.runtimeDir }
      )
    ).toBe(true)
  }

  it('has no driver heartbeat timer or event of its own', () => {
    const exported = Object.keys(lifecycle)
    expect(exported.filter((name) => /heartbeat/i.test(name))).toEqual([])
  })

  it('writes a run start with the process, the round limit, the seats and their models, and one run span at the end', async () => {
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    write(world, recorder, started)
    write(
      world,
      recorder,
      loop({
        event: 'journal_finalized',
        rounds: 2,
        total_wall_ms: 1000,
        time_to_green_ms: 500,
        files_changed_total: 4,
        final_head: 'abc',
        result: 'merged_ready'
      })
    )
    await recorder.drain()
    const runs = world.spans().filter((s) => s.name.startsWith('invoke_workflow'))
    expect(runs).toHaveLength(1)
    expect(runs[0]?.name).toBe('invoke_workflow vinaya-strict')
    expect(attributeOf(runs[0], 'vinaya.run.round_limit')).toBe(5)
    expect(attributeOf(runs[0], 'vinaya.run.rounds')).toBe(2)
    expect(attributeOf(runs[0], 'vinaya.run.outcome')).toBe('ready')
    expect(world.events().filter((e) => eventNameOf(e) === 'vinaya.run.started')).toHaveLength(1)
    expect(world.errors).toEqual([])
  })

  it('writes the alive event after two minutes of silence, and the exit with its kind and code', async () => {
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    write(world, recorder, started)
    write(world, recorder, loop({ event: 'round_started', round: 3, base_head: 'aaa' }))
    world.advance(119_000)
    expect(world.events().filter((e) => eventNameOf(e) === 'vinaya.run.alive')).toHaveLength(0)
    world.advance(2_000)
    await recorder.drain()
    const alive = world.events().filter((e) => eventNameOf(e) === 'vinaya.run.alive')
    expect(alive).toHaveLength(1)
    // A round is open and no stage change is recorded, so the alive carries the round and no phase.
    expect(attributeOf(alive[0], 'vinaya.round.number')).toBe(3)
    expect(attributeOf(alive[0], 'vinaya.phase.name')).toBeUndefined()
    write(
      world,
      recorder,
      loop({ event: 'driver_exited', task: 7, reason: 'reexec', last_decision: 'x', exit_code: 3 })
    )
    await recorder.drain()
    const exited = world.events().filter((e) => eventNameOf(e) === 'vinaya.run.exited')
    expect(exited).toHaveLength(1)
    expect(attributeOf(exited[0], 'vinaya.exit.kind')).toBe('restarted')
    expect(attributeOf(exited[0], 'vinaya.exit.code')).toBe(3)
  })

  it('carries a run on in a later process: one start, one pause span ended by the resume, one run span', async () => {
    const world = createRunLifecycleWorld()
    const first = world.process()
    write(world, first, started)
    write(world, first, loop({ event: 'paused', round: 2, reason: 'principal_item', reason_code: 'confidence' }))
    write(
      world,
      first,
      loop({
        event: 'journal_finalized',
        rounds: 2,
        total_wall_ms: 10,
        time_to_green_ms: null,
        files_changed_total: 1,
        final_head: 'abc',
        result: 'stopped'
      })
    )
    await first.drain()
    expect(world.spans().filter((s) => s.name.startsWith('invoke_workflow'))).toHaveLength(0)
    const second = world.process()
    write(world, second, loop({ event: 'resumed', round: 2, by: 'principal' }))
    write(world, second, started)
    write(world, second, loop({ event: 'stop_condition_met', round: 3, condition: 'max_rounds' }))
    write(
      world,
      second,
      loop({
        event: 'journal_finalized',
        rounds: 3,
        total_wall_ms: 20,
        time_to_green_ms: null,
        files_changed_total: 2,
        final_head: 'def',
        result: 'stopped'
      })
    )
    await second.drain()
    expect(world.events().filter((e) => eventNameOf(e) === 'vinaya.run.started')).toHaveLength(1)
    expect(world.spans().filter((s) => s.name.startsWith('invoke_workflow'))).toHaveLength(1)
    const pauses = world.spans().filter((s) => s.name === 'vinaya.pause')
    expect(pauses).toHaveLength(1)
    expect(attributeOf(pauses[0], 'vinaya.pause.by')).toBe('person')
    expect(attributeOf(pauses[0], 'vinaya.pause.why')).toBe('confidence')
    const rules = world.events().filter((e) => eventNameOf(e) === 'vinaya.run.stop_rule_met')
    expect(rules.map((e) => attributeOf(e, 'vinaya.rule'))).toEqual(['round_limit'])
    expect(world.errors).toEqual([])
  })

  it('leaves the pause cause, ruling kind, finding categories and judged tool call in the Log, the pause across two processes', async () => {
    const world = createRunLifecycleWorld()
    const first = world.process()
    write(world, first, started)
    write(
      world,
      first,
      loop({ event: 'paused', round: 2, reason: 'infra', reason_code: 'infra', cause: 'forge-timeout' })
    )
    write(
      world,
      first,
      loop({
        event: 'verdicts_read',
        round: 2,
        blockers: 1,
        reviewers: [{ role: 'code-reviewer', outcome: 'revise' }],
        findings: [
          {
            id: 'f1',
            severity: 'high',
            location: 'a.ts:1',
            seat: 'code-reviewer',
            policy_treatment: 'blocking',
            category: 'correctness'
          },
          { id: 'f2', severity: 'low', location: 'b.ts:2', seat: 'code-reviewer', policy_treatment: 'advisory' }
        ]
      })
    )
    write(
      world,
      first,
      loop({
        event: 'tool_judged',
        round: 2,
        tool: 'open_pull_request',
        judged_by: ['pr-body'],
        refused_by: 'pr-body',
        refusal_reason: 'bare-digits'
      })
    )
    write(world, first, loop({ event: 'paused', round: 3, reason: 'x', cause: 'not-a-cause' }))
    await first.drain()
    const second = world.process()
    // A resume ends the latest open pause: the round 3 pause first, then the round 2 pause with its ruling kind.
    write(world, second, loop({ event: 'resumed', round: 3, by: 'principal' }))
    write(world, second, loop({ event: 'resumed', round: 2, by: 'principal', ruling_kind: 'continue' }))
    await second.drain()
    const starts = world.events().filter((e) => eventNameOf(e) === 'vinaya.pause.started')
    expect(attributeOf(starts[0], 'vinaya.pause.cause')).toBe('forge-timeout')
    expect(attributeOf(starts[1], 'vinaya.pause.cause')).toBeUndefined()
    const pauses = world.spans().filter((s) => s.name === 'vinaya.pause')
    expect(pauses).toHaveLength(2)
    const byCause = pauses.find((p) => attributeOf(p, 'vinaya.pause.cause') === 'forge-timeout')
    expect(attributeOf(byCause, 'vinaya.ruling.kind')).toBe('continue')
    const plain = pauses.find((p) => attributeOf(p, 'vinaya.pause.cause') === undefined)
    expect(attributeOf(plain, 'vinaya.ruling.kind')).toBeUndefined()
    const verdicts = world.events().find((e) => eventNameOf(e) === 'vinaya.review.verdicts')
    // A list attribute: read its string values directly, in the finding order.
    const listOf = (record: any, key: string): string[] | undefined =>
      record.attributes
        .find((a: { key: string }) => a.key === key)
        ?.value.arrayValue.values.map((v: { stringValue: string }) => v.stringValue)
    expect(listOf(verdicts, 'vinaya.review.finding_categories')).toEqual(['correctness', 'unknown'])
    const judged = world.events().filter((e) => eventNameOf(e) === 'vinaya.tool.judged')
    expect(judged).toHaveLength(1)
    expect(listOf(judged[0], 'vinaya.tool.judged_by')).toEqual(['pr-body'])
    expect(attributeOf(judged[0], 'vinaya.tool.refused_by')).toBe('pr-body')
    expect(attributeOf(judged[0], 'vinaya.tool.refusal_reason')).toBe('bare-digits')
    expect(world.errors).toEqual([])
  })

  it('leaves an event that is not a run lifecycle event to the earlier-format writer', () => {
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    const other = { kind: 'gate', payload: {}, event: 'summary' } as never
    expect(writeRunLifecycleEvent(other, { runId: 'run-1' }, { recorder, runtimeDir: () => world.runtimeDir })).toBe(
      false
    )
  })

  it('names one run for a task in every process until the run ends', () => {
    const world = createRunLifecycleWorld()
    const first = taskRunId(world.runtimeDir, 7, () => 'run-a')
    expect(taskRunId(world.runtimeDir, 7, () => 'run-b')).toBe(first)
    expect(taskRunId(world.runtimeDir, 8, () => 'run-c')).toBe('run-c')
  })
})

describe('rounds, review and the change through the run handle', () => {
  const loop = (fields: Record<string, unknown>): DevReviewLoopEventInput =>
    ({ kind: 'dev_review_loop', payload: {}, loop_id: 'l1', ...fields }) as unknown as DevReviewLoopEventInput
  const where = { runId: 'run-1', repository: 'atta-labs/vinaya' }
  const write = (world: RunLifecycleWorld, recorder: RunRecorder, event: DevReviewLoopEventInput): void => {
    expect(writeRunLifecycleEvent(event, where, { recorder, runtimeDir: () => world.runtimeDir })).toBe(true)
  }
  const started = loop({ event: 'loop_started', task: 7, title: 'A task', policy: { max_rounds: 5, reviewers: [] } })
  const roundEnded = (round: number, outcome: string) =>
    loop({
      event: 'round_ended',
      round,
      base_head: 'aaa',
      head: 'bbb',
      files_changed: 2,
      insertions: 10,
      deletions: 3,
      wall_ms: 5,
      outcome
    })

  it('writes two rounds as two spans, each round once, with its review, gate read and confidence', async () => {
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    write(world, recorder, started)
    write(world, recorder, loop({ event: 'round_started', round: 1, base_head: 'aaa' }))
    write(
      world,
      recorder,
      loop({
        event: 'gate_result_read',
        round: 1,
        head: 'bbb',
        green: true,
        confidence_value: 80,
        confidence_reason: 'tests pass',
        extra_turn_spent: true
      })
    )
    write(
      world,
      recorder,
      loop({
        event: 'verdicts_read',
        round: 1,
        head: 'bbb',
        all_approve: false,
        blockers: 1,
        findings: [
          { id: 'F1', severity: 'MAJOR', seat: 'code-reviewer', location: 'a.ts:1', policy_treatment: 'blocking' },
          { id: 'F2', severity: 'MINOR', location: 'b.ts:2' }
        ],
        reviewers: [
          { role: 'code-reviewer', outcome: 'changes_requested', blockers: 1 },
          { role: 'security', outcome: 'approve', blockers: 0 }
        ]
      })
    )
    write(
      world,
      recorder,
      loop({ event: 'findings_compared', round: 1, open: ['F1'], resolved: [], new: ['F1'], recurring: [] })
    )
    write(world, recorder, loop({ event: 'phase_time', round: 1, phase: 'review', step: 'assess-round', wall_ms: 40 }))
    write(world, recorder, roundEnded(1, 'changes_requested'))
    write(world, recorder, loop({ event: 'round_started', round: 2, base_head: 'bbb' }))
    write(
      world,
      recorder,
      loop({
        event: 'gate_result_read',
        round: 2,
        head: 'ccc',
        green: true,
        confidence_unavailable: true,
        extra_turn_spent: false
      })
    )
    write(world, recorder, roundEnded(2, 'green'))
    await recorder.drain()

    expect(world.errors).toEqual([])
    const rounds = world.spans().filter((s) => s.name.startsWith('vinaya.round'))
    expect(rounds.map((s) => s.name).sort()).toEqual(['vinaya.round 1', 'vinaya.round 2'])
    expect(
      attributeOf(
        rounds.find((s) => s.name === 'vinaya.round 1'),
        'vinaya.round.outcome'
      )
    ).toBe('changes_requested')
    expect(
      attributeOf(
        rounds.find((s) => s.name === 'vinaya.round 1'),
        'vinaya.round.start_commit'
      )
    ).toBe('aaa')
    expect(world.spans().filter((s) => s.name === 'vinaya.phase review')).toHaveLength(1)
    const names = world.events().map(eventNameOf)
    expect(names.filter((n) => n === 'vinaya.round.started')).toHaveLength(2)
    expect(names.filter((n) => n === 'vinaya.review.verdicts')).toHaveLength(1)
    expect(names.filter((n) => n === 'vinaya.review.findings_compared')).toHaveLength(1)
    expect(names.filter((n) => n === 'vinaya.checks.read')).toHaveLength(2)
    const confidence = world.events().filter((e) => eventNameOf(e) === 'vinaya.agent.confidence_stated')
    expect(confidence).toHaveLength(2)
    const stated = confidence.find((e) => attributeOf(e, 'vinaya.confidence') === 80)
    expect(stated).toBeDefined()
    expect(attributeOf(stated, 'vinaya.confidence.after_extra_turn')).toBe(true)
    // The other round stated none: not given, never a made-up number.
    expect(confidence.filter((e) => attributeOf(e, 'vinaya.confidence') === undefined)).toHaveLength(1)
    const verdicts = world.events().find((e) => eventNameOf(e) === 'vinaya.review.verdicts')
    expect(attributeOf(verdicts, 'vinaya.review.blocking_count')).toBe(1)
    // A list attribute: read its string values directly, in the finding order.
    const seats = verdicts.attributes.find((a: { key: string }) => a.key === 'vinaya.review.finding_seats')
    expect(seats?.value.arrayValue.values.map((v: { stringValue: string }) => v.stringValue)).toEqual([
      'code-reviewer',
      ''
    ])
  })

  it('writes the change, and a merge linked to the run, by the run’s own watch', async () => {
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    write(world, recorder, started)
    write(world, recorder, loop({ event: 'storage_push', round: 1, branch: 'task/x/7', head: 'bbb' }))
    write(world, recorder, loop({ event: 'unpushed_work_resume', round: 1, branch: 'task/x/7', detail: 'd' }))
    write(
      world,
      recorder,
      loop({
        event: 'ready_push',
        round: 2,
        head: 'ccc',
        outcome: 'passed',
        selected: 4,
        failed: 0,
        rerun: false,
        wall_ms: 9
      })
    )
    write(world, recorder, loop({ event: 'pr_opened', round: 2, pr: 318, head: 'ccc' }))
    write(world, recorder, loop({ event: 'conflict_reentry', task: 7, pr: 318, attempt: 1, bound: 3 }))
    const readEnd = () => ({ when: Date.parse('2026-11-22T02:00:00Z'), by: 'octocat' })
    const ended = { state: 'merged' as const, task: 7, pr: 318 }
    lifecycle.recordWatchedChangeEnded(ended, { ...where, recorder, readEnd })
    // The same end read twice is written once.
    lifecycle.recordWatchedChangeEnded(ended, { ...where, recorder, readEnd })
    await recorder.drain()

    expect(world.errors).toEqual([])
    const names = world.events().map(eventNameOf)
    for (const name of [
      'vinaya.change.saved',
      'vinaya.change.recovered',
      'vinaya.change.pushed',
      'vinaya.change.opened',
      'vinaya.change.conflicted'
    ])
      expect(names.filter((n) => n === name)).toHaveLength(1)
    const merged = world.events().filter((e) => eventNameOf(e) === 'vinaya.change.merged')
    expect(merged).toHaveLength(1)
    expect(attributeOf(merged[0], 'vinaya.run.id')).toBe('run-1')
    expect(attributeOf(merged[0], 'vinaya.actor')).toBe('octocat')
    const opened = world.events().find((e) => eventNameOf(e) === 'vinaya.change.opened')
    expect(attributeOf(opened, 'vinaya.change.id')).toBe('318')
    expect(attributeOf(opened, 'vinaya.change.link')).toBeUndefined()
    const pushed = world.events().find((e) => eventNameOf(e) === 'vinaya.change.pushed')
    expect(attributeOf(pushed, 'vinaya.change.tests_picked')).toBe(4)
  })

  it('passes a pr_opened url on as the change link', async () => {
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    write(world, recorder, started)
    const url = 'https://github.com/o/r/pull/318'
    write(world, recorder, loop({ event: 'pr_opened', round: 2, pr: 318, head: 'ccc', url }))
    await recorder.drain()
    expect(world.errors).toEqual([])
    const opened = world.events().find((e) => eventNameOf(e) === 'vinaya.change.opened')
    expect(attributeOf(opened, 'vinaya.change.link')).toBe(url)
  })

  it('writes a pull request closed without merging as closed, never merged', async () => {
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    write(world, recorder, started)
    lifecycle.recordWatchedChangeEnded(
      { state: 'closed', task: 7, pr: 318 },
      { ...where, recorder, readEnd: () => ({}) }
    )
    await recorder.drain()
    const names = world.events().map(eventNameOf)
    expect(names.filter((n) => n === 'vinaya.change.closed')).toHaveLength(1)
    expect(names).not.toContain('vinaya.change.merged')
    const closed = world.events().find((e) => eventNameOf(e) === 'vinaya.change.closed')
    expect(attributeOf(closed, 'vinaya.run.id')).toBe('run-1')
  })

  it('ends a paused run whose pull request a person merged: ready, its pause ended, its kept run id forgotten', async () => {
    const world = createRunLifecycleWorld()
    const first = world.process()
    lifecycle.taskRunId(world.runtimeDir, 7, () => 'run-1')
    write(world, first, started)
    write(world, first, loop({ event: 'round_started', round: 3, base_head: 'aaa' }))
    write(
      world,
      first,
      loop({ event: 'paused', round: 3, reason: 'principal_item', reason_code: 'developer_turn_blocked' })
    )
    write(
      world,
      first,
      loop({
        event: 'journal_finalized',
        rounds: 3,
        total_wall_ms: 10,
        time_to_green_ms: null,
        files_changed_total: 1,
        final_head: 'abc',
        result: 'stopped'
      })
    )
    lifecycle.recordWatchedChangeEnded(
      { state: 'merged', task: 7, pr: 318, halted: true },
      { ...where, recorder: first, runtimeDir: () => world.runtimeDir, readEnd: () => ({}) }
    )
    await first.drain()
    expect(world.errors).toEqual([])
    const runs = world.spans().filter((s) => s.name.startsWith('invoke_workflow'))
    expect(runs).toHaveLength(1)
    expect(attributeOf(runs[0], 'vinaya.run.outcome')).toBe('ready')
    expect(world.spans().filter((s) => s.name === 'vinaya.pause')).toHaveLength(1)
    const round = world.spans().find((s) => s.name === 'vinaya.round 3')
    expect(attributeOf(round, 'vinaya.round.outcome')).toBe('stopped')
    // The next run of the task is a new run, not a carry-on of the ended one.
    expect(lifecycle.taskRunId(world.runtimeDir, 7, () => 'run-2')).toBe('run-2')
  })

  it('ends a paused run whose pull request was closed as stopped', async () => {
    const world = createRunLifecycleWorld()
    const first = world.process()
    write(world, first, started)
    write(world, first, loop({ event: 'paused', round: 2, reason: 'principal_item', reason_code: 'escalated' }))
    lifecycle.recordWatchedChangeEnded(
      { state: 'closed', task: 7, pr: 318, halted: true },
      { ...where, recorder: first, runtimeDir: () => world.runtimeDir, readEnd: () => ({}) }
    )
    await first.drain()
    expect(world.errors).toEqual([])
    const runs = world.spans().filter((s) => s.name.startsWith('invoke_workflow'))
    expect(runs).toHaveLength(1)
    expect(attributeOf(runs[0], 'vinaya.run.outcome')).toBe('stopped')
  })

  it('writes no run end for a pull request the run watched after it published', async () => {
    const world = createRunLifecycleWorld()
    const first = world.process()
    write(world, first, started)
    lifecycle.recordWatchedChangeEnded(
      { state: 'merged', task: 7, pr: 318 },
      { ...where, recorder: first, runtimeDir: () => world.runtimeDir, readEnd: () => ({}) }
    )
    await first.drain()
    expect(world.spans().filter((s) => s.name.startsWith('invoke_workflow'))).toHaveLength(0)
  })

  it('ends a round in a later process: one span, not two', async () => {
    const world = createRunLifecycleWorld()
    const first = world.process()
    write(world, first, started)
    write(world, first, loop({ event: 'round_started', round: 1, base_head: 'aaa' }))
    await first.drain()
    const second = world.process()
    write(world, second, started)
    write(world, second, roundEnded(1, 'green'))
    await second.drain()
    const rounds = world.spans().filter((s) => s.name === 'vinaya.round 1')
    expect(rounds).toHaveLength(1)
    expect(attributeOf(rounds[0], 'vinaya.round.outcome')).toBe('green')
  })
})

describe('a round another process also starts', () => {
  const loop = (fields: Record<string, unknown>): DevReviewLoopEventInput =>
    ({ kind: 'dev_review_loop', payload: {}, loop_id: 'l1', ...fields }) as unknown as DevReviewLoopEventInput
  const where = { runId: 'run-1', repository: 'atta-labs/vinaya' }

  it('tells a new run from a carried one, and starts no round for a restated start', async () => {
    const world = createRunLifecycleWorld()
    const options = (recorder: RunRecorder) => ({ recorder, runtimeDir: () => world.runtimeDir })
    const started = loop({ event: 'loop_started', task: 7, policy: { max_rounds: 5, reviewers: [] } })
    const first = world.process()
    writeRunLifecycleEvent(started, where, options(first))
    expect(first.startedHere('run-1')).toBe(true)
    await first.drain()
    const second = world.process()
    writeRunLifecycleEvent(started, where, options(second))
    expect(second.startedHere('run-1')).toBe(false)
    const restated = loop({ event: 'round_started', round: 2, base_head: 'aaa' })
    restatedRoundStarts.add(restated)
    expect(writeRunLifecycleEvent(restated, where, options(second))).toBe(true)
    await second.drain()
    expect(world.events().filter((e) => eventNameOf(e) === 'vinaya.round.started')).toHaveLength(0)
    expect(world.errors).toEqual([])
  })

  it('is one span: a later process that starts the round the first holds open writes no second span', async () => {
    const world = createRunLifecycleWorld()
    const options = (recorder: RunRecorder) => ({ recorder, runtimeDir: () => world.runtimeDir })
    const started = loop({ event: 'loop_started', task: 7, policy: { max_rounds: 5, reviewers: [] } })
    const first = world.process()
    writeRunLifecycleEvent(started, where, options(first))
    writeRunLifecycleEvent(loop({ event: 'round_started', round: 1, base_head: 'aaa' }), where, options(first))
    await first.drain()
    const second = world.process()
    writeRunLifecycleEvent(started, where, options(second))
    writeRunLifecycleEvent(loop({ event: 'round_started', round: 1, base_head: 'aaa' }), where, options(second))
    writeRunLifecycleEvent(
      loop({ event: 'round_ended', round: 1, files_changed: 1, insertions: 2, deletions: 0, outcome: 'green' }),
      where,
      options(second)
    )
    await second.drain()
    const rounds = world.spans().filter((s) => s.name === 'vinaya.round 1')
    expect(rounds).toHaveLength(1)
    expect(attributeOf(rounds[0], 'vinaya.round.outcome')).toBe('green')
    expect(world.errors).toEqual([])
  })
})

describe('the driver exit record', () => {
  function recorder(describeDecision = () => 'publish') {
    const events: DevReviewLoopEventInput[] = []
    const order: string[] = []
    const path = loopLog()
    const record = createDriverExitRecorder({
      loopId: 'l1',
      task: 7,
      loopLogPath: path,
      describeDecision,
      log: (event) => {
        order.push(`logged:${event.event}`)
        events.push(event)
      }
    })
    return { record, events, order, path }
  }

  it('writes the exit once, whichever path reaches it', () => {
    const { record, events, order } = recorder()
    record('finished', { exitCode: 0 })
    record('signal', { exitCode: 143 })
    record('error', { error: new Error('late') })
    expect(order).toEqual(['logged:driver_exited'])
    expect(events).toEqual([
      {
        kind: 'dev_review_loop',
        payload: {},
        loop_id: 'l1',
        event: 'driver_exited',
        task: 7,
        reason: 'finished',
        last_decision: 'publish',
        exit_code: 0
      }
    ])
  })

  it('classifies a thrown error by its code or class, never its message', () => {
    const { record, events } = recorder()
    record('error', { error: Object.assign(new Error('secret path /home/x'), { code: 'step_failed' }) })
    expect(events[0]).toMatchObject({ reason: 'error', error_class: 'step_failed' })
    expect(JSON.stringify(events[0])).not.toContain('secret')
  })

  it('traces only the abnormal exits in the per-task driver log', () => {
    for (const [reason, traced] of [
      ['finished', false],
      ['paused', false],
      ['reexec', true],
      ['error', true],
      ['signal', true]
    ] as Array<[DriverExitReason, boolean]>) {
      const { record, path } = recorder(() => 'pause(infrastructure)')
      record(reason)
      let text = ''
      try {
        text = readFileSync(path, 'utf8')
      } catch {}
      if (traced) expect(text).toContain(`driver_exited: reason=${reason} last_decision=pause(infrastructure)`)
      else expect(text).toBe('')
    }
  })

  it('reads the last decision when the exit is recorded, not when the recorder is built', () => {
    let decision = 'dispatch_developer'
    const { record, events } = recorder(() => decision)
    decision = 'pause(max_rounds)'
    record('paused')
    expect(events[0]).toMatchObject({ last_decision: 'pause(max_rounds)' })
  })

  it('survives a sink that throws', () => {
    const record = createDriverExitRecorder({
      loopId: 'l',
      task: 1,
      loopLogPath: loopLog(),
      describeDecision: () => 'publish',
      log: () => {
        throw new Error('sink down')
      }
    })
    expect(() => record('finished')).not.toThrow()
  })
})

describe('whether the driver lock is kept on exit', () => {
  it('clears it after a publish, and keeps it while the watching driver watches the published pull request', () => {
    expect(keepDriverLock({ kind: 'publish', watched: false })).toBe(false)
    expect(keepDriverLock({ kind: 'publish', watched: true })).toBe(true)
  })

  it('keeps it for an infrastructure pause and a stale-driver pause', () => {
    expect(keepDriverLock({ kind: 'pause', reason: 'infrastructure', watched: false })).toBe(true)
    expect(keepDriverLock({ kind: 'pause', reason: 'stale_driver', watched: false })).toBe(true)
  })

  it('keeps it for any pause under the watching driver', () => {
    for (const reason of ['escalation', 'max_rounds', 'confidence', 'ruling_posted', 'infrastructure'])
      expect(keepDriverLock({ kind: 'pause', reason, watched: true })).toBe(true)
  })

  it('clears it for every other pause, which only a Principal decides', () => {
    for (const reason of [
      'escalation',
      'max_rounds',
      'confidence',
      'reappearance',
      'no_push',
      'objectives_changed',
      'ruling_posted',
      'brief_superseded',
      'policy_changed'
    ])
      expect(keepDriverLock({ kind: 'pause', reason, watched: false })).toBe(false)
  })

  it('keeps it after an uncaught error, except a host the sandbox cannot run on', () => {
    expect(keepDriverLock({ kind: 'crash', hostRepair: false })).toBe(true)
    expect(keepDriverLock({ kind: 'crash', hostRepair: true })).toBe(false)
  })
})

describe('seeding the loop from the forge journal', () => {
  const state = (): LoopState =>
    initialLoopState({ loopId: 'l', task: 7, reviewers: [], models: {}, maxRounds: 5 } as never)
  const journal = (input: Parameters<typeof reconstructRounds>[0]): ReconstructedJournal => reconstructRounds(input)

  it('asks the forge about the pull request it is given', async () => {
    const asked: Array<number | null> = []
    await seedLoopHistory({
      fetchLoopHistory: (pr) => {
        asked.push(pr)
        return journal({ roundMarkers: [], summaryPublished: false, summaryUrl: null, reviewGate: 'unknown' })
      },
      prNumber: 31,
      state: state()
    })
    expect(asked).toEqual([31])
  })

  it('carries the rounds of an unfinished review into the state', async () => {
    const history = journal({ roundMarkers: [1, 2], summaryPublished: false, summaryUrl: null, reviewGate: 'unknown' })
    const before = state()
    const seeded = await seedLoopHistory({ fetchLoopHistory: () => history, prNumber: 31, state: before })
    expect(seeded.historyApplies).toBe(true)
    expect(seeded.loopHistory).toBe(history)
    expect(seeded.state.rounds.map((r) => r.round)).toEqual([1, 2])
    expect(seeded.state.totalWallMs).toBe(history.totalWallMs)
    expect(seeded.state.totalFilesChanged).toBe(history.totalFilesChanged)
    expect(before.rounds).toEqual([])
  })

  it('leaves the state alone for a journal that already concluded, so no round is doubled', async () => {
    const history = journal({ roundMarkers: [1], summaryPublished: true, summaryUrl: 'u', reviewGate: 'pass' })
    const before = state()
    const seeded = await seedLoopHistory({ fetchLoopHistory: () => history, prNumber: 31, state: before })
    expect(seeded.historyApplies).toBe(false)
    expect(seeded.state).toBe(before)
  })

  it('seeds again when the gate has since failed on a published summary', async () => {
    const history = journal({ roundMarkers: [1], summaryPublished: true, summaryUrl: 'u', reviewGate: 'fail' })
    const seeded = await seedLoopHistory({ fetchLoopHistory: () => history, prNumber: 31, state: state() })
    expect(seeded.historyApplies).toBe(true)
  })

  it('leaves the state alone when the forge holds no round at all', async () => {
    const history = journal({ roundMarkers: [], summaryPublished: false, summaryUrl: null, reviewGate: 'unknown' })
    const before = state()
    const seeded = await seedLoopHistory({ fetchLoopHistory: () => history, prNumber: null, state: before })
    expect(seeded.historyApplies).toBe(false)
    expect(seeded.state).toBe(before)
  })
})

describe('the run start names its task as it was when the run started', () => {
  const where = { runId: 'run-1', repository: 'atta-labs/vinaya' }
  const startEvent = (extra: Record<string, unknown>): DevReviewLoopEventInput =>
    ({
      kind: 'dev_review_loop',
      payload: {},
      loop_id: 'l1',
      event: 'loop_started',
      task: 7,
      policy: { max_rounds: 5, reviewers: [] },
      ...extra
    }) as unknown as DevReviewLoopEventInput
  const runSpan = async (extra: Record<string, unknown>) => {
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    writeRunLifecycleEvent(startEvent(extra), where, { recorder, runtimeDir: () => world.runtimeDir })
    await recorder.drain()
    return world.events().find((e) => eventNameOf(e) === 'vinaya.run.started')
  }

  it('passes the five fields into the run start', async () => {
    const started = await runSpan({
      tracker: 'github',
      url: 'https://github.com/acme/repo/issues/7',
      group: 'brain-v1',
      milestone: 'Brain',
      sources: ['docs/a.md', 'docs/b.md'],
      projects: ['log-sdk', 'vinaya']
    })
    expect(attributeOf(started, 'vinaya.work.tracker')).toBe('github')
    expect(attributeOf(started, 'vinaya.work.url')).toBe('https://github.com/acme/repo/issues/7')
    expect(attributeOf(started, 'vinaya.work.group')).toBe('brain-v1')
    expect(attributeOf(started, 'vinaya.work.milestone')).toBe('Brain')
    const sources = (
      started as { attributes?: { key: string; value: { arrayValue?: { values: { stringValue: string }[] } } }[] }
    ).attributes?.find((a) => a.key === 'vinaya.work.sources')
    expect(sources?.value.arrayValue?.values.map((v) => v.stringValue)).toEqual(['docs/a.md', 'docs/b.md'])
    const projects = (
      started as { attributes?: { key: string; value: { arrayValue?: { values: { stringValue: string }[] } } }[] }
    ).attributes?.find((a) => a.key === 'vinaya.work.projects')
    expect(projects?.value.arrayValue?.values.map((v) => v.stringValue)).toEqual(['log-sdk', 'vinaya'])
  })

  it('records none when the event names none', async () => {
    const started = await runSpan({})
    for (const key of ['tracker', 'url', 'group', 'milestone', 'sources', 'projects']) {
      expect(attributeOf(started, `vinaya.work.${key}`)).toBeUndefined()
    }
  })

  it('reads the facts from one Issue: tranche, milestone and Documentation paths; none of them when absent; none on a failed read', async () => {
    const { start: full } = await readIssueStartWithLabels(7, () => ({
      title: 'A task',
      url: 'https://github.com/acme/repo/issues/7',
      labels: [{ name: 'bug' }, { name: 'vinaya/tranche:brain-v1' }],
      milestone: { title: 'Brain' },
      body: '**Project:** log-sdk, vinaya\n\n## Documentation\n\n- `docs/a.md#top` — governs: x\n- `docs/b.md` — governs: y\n'
    }))
    expect(full).toEqual({
      title: 'A task',
      tracker: 'github',
      url: 'https://github.com/acme/repo/issues/7',
      group: 'brain-v1',
      milestone: 'Brain',
      sources: ['docs/a.md', 'docs/b.md'],
      projects: ['log-sdk', 'vinaya']
    })
    expect(
      (
        await readIssueStartWithLabels(8, () => ({
          title: 'Bare',
          url: 'https://github.com/acme/repo/issues/8',
          labels: [],
          milestone: null,
          body: '## Documentation\n\nNone\n'
        }))
      ).start
    ).toEqual({ title: 'Bare', tracker: 'github', url: 'https://github.com/acme/repo/issues/8' })
    expect(
      (
        await readIssueStartWithLabels(9, () => {
          throw new Error('could not reach the forge')
        })
      ).start
    ).toEqual({})
  })
})

describe('a round sent back through the run handle', () => {
  it('writes the record of a round sent back with its round, cause and tests', async () => {
    const world = createRunLifecycleWorld()
    const recorder = world.process()
    const write = (fields: Record<string, unknown>) =>
      writeRunLifecycleEvent(
        { kind: 'dev_review_loop', payload: {}, loop_id: 'l1', ...fields } as never,
        { runId: 'run-1', repository: 'atta-labs/vinaya' },
        { recorder, runtimeDir: () => world.runtimeDir }
      )
    write({ event: 'loop_started', task: 7, policy: { max_rounds: 5, reviewers: [] } })
    write({
      event: 'sent_back',
      round: 2,
      cause: 'round-test',
      tests: [{ file: 'a.test.ts', changed: false, runs: 2, passed: 2, failed: 0 }],
      tests_omitted: 1
    })
    await recorder.drain()
    expect(world.errors).toEqual([])
    const sent = world.events().filter((e) => eventNameOf(e) === 'vinaya.round.sent_back')
    expect(sent).toHaveLength(1)
    expect(attributeOf(sent[0], 'vinaya.send_back.cause')).toBe('round-test')
    expect(Number(attributeOf(sent[0], 'vinaya.round.number'))).toBe(2)
    expect(JSON.stringify(sent[0])).toContain('a.test.ts')
  })
})

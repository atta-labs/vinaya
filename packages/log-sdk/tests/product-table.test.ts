import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ALL_ATTRIBUTE_NAMES, ALL_EVENT_NAMES, isSpanName } from '../src/contract/catalogue.js'
import { traceIdFor } from '../src/contract/ids.js'
import { harness } from './helpers.js'

const temp = mkdtempSync(join(tmpdir(), 'log-sdk-product-table-'))
afterAll(() => rmSync(temp, { recursive: true, force: true }))

type Handle = ReturnType<typeof harness>['handle']

/** One row of the product table: the function, the record it writes and every field it lists. */
type Row = {
  row: string
  /** The span's full name, or the event's name; exactly one. */
  span?: string
  /** The event holds these fields and its stamps, nothing else. */
  exact?: boolean
  event?: string
  fields: string[]
  setup?: (h: Handle) => void
  call: (h: Handle) => void
  /** Ends a span the call started. */
  finish?: (h: Handle) => void
}

const start = new Date(1_000)
let question: { traceId: string; spanId: string } | undefined
let step: { traceId: string; spanId: string } | undefined
const run = (h: Handle) => void h.run.started({ process: 'acme' })
const inRound = (h: Handle) => {
  run(h)
  h.round.started({ number: 3 })
}
const inAgent = (h: Handle) => {
  inRound(h)
  h.agent.sent({ seat: 'reviewer' })
}
const endRun = (h: Handle) => h.run.ended()
const endRound = (h: Handle) => {
  h.round.ended()
  h.run.ended()
}
const endAgent = (h: Handle) => {
  h.agent.returned()
  endRound(h)
}

const batch = { tranche: 'acme', batchId: 'batch-1' }
const batchTask = { ...batch, taskNumber: '1', issue: 12 }
const batchFields = ['vinaya.batch.tranche', 'vinaya.batch.id']
const batchTaskFields = [...batchFields, 'vinaya.batch.task.number', 'vinaya.batch.task.issue']

const ROWS: Row[] = [
  {
    row: 'log.run.started',
    span: 'invoke_workflow acme',
    fields: [
      'vinaya.work.ref',
      'vinaya.work.title',
      'vinaya.process.name',
      'vinaya.process.version',
      'vinaya.run.round_limit',
      'vinaya.run.seats',
      'vinaya.run.seat_models'
    ],
    call: (h) =>
      void h.run.started({
        process: 'acme',
        processVersion: '1.2.3',
        work: { ref: '42', title: 'Fix the thing' },
        roundLimit: 3,
        seats: [{ seat: 'developer', model: 'm-1' }, { seat: 'reviewer' }]
      }),
    finish: endRun
  },
  {
    row: 'log.run.ended',
    span: 'invoke_workflow acme',
    fields: [
      'vinaya.run.rounds',
      'vinaya.run.total_ms',
      'vinaya.run.time_to_green_ms',
      'vinaya.run.files_changed',
      'vinaya.run.outcome'
    ],
    setup: run,
    call: (h) => h.run.ended({ rounds: 2, totalMs: 9000, timeToGreenMs: 8000, filesChanged: 4, outcome: 'ready' })
  },
  {
    row: 'log.run.alive',
    event: 'vinaya.run.alive',
    fields: ['vinaya.round.number', 'vinaya.phase.name'],
    setup: (h) => {
      inRound(h)
      h.run.stageChanged({ to: 'review' })
    },
    call: (h) => h.run.alive()
  },
  {
    row: 'log.run.stageChanged',
    event: 'vinaya.run.stage_changed',
    fields: ['vinaya.stage.to'],
    setup: run,
    call: (h) => h.run.stageChanged({ from: 'develop', to: 'local_checks' })
  },
  {
    row: 'log.run.paused',
    span: 'vinaya.pause',
    fields: ['vinaya.round.number', 'vinaya.pause.why', 'vinaya.pause.cause'],
    setup: run,
    call: (h) => void h.run.paused({ round: 2, why: 'escalation', cause: 'forge-timeout', startTime: start }),
    finish: (h) => h.run.resumed({ by: 'person' })
  },
  {
    row: 'log.run.resumed',
    span: 'vinaya.pause',
    fields: ['vinaya.pause.by', 'vinaya.ruling.kind'],
    setup: (h) => {
      run(h)
      h.run.paused({ round: 2, why: 'escalation', startTime: start })
    },
    call: (h) => h.run.resumed({ by: 'run', rulingKind: 'continue' })
  },
  {
    row: 'log.run.cancelled',
    event: 'vinaya.run.cancelled',
    fields: ['vinaya.round.number', 'vinaya.actor'],
    setup: run,
    call: (h) => h.run.cancelled({ round: 2, by: 'person' })
  },
  {
    row: 'log.run.pauseVerified',
    event: 'vinaya.pause.verified',
    fields: ['vinaya.pause.cause', 'vinaya.pause.verifier', 'vinaya.pause.evidence'],
    setup: run,
    call: (h) => h.run.pauseVerified({ cause: 'flaky-test', verifier: 'operator', evidence: 'passed on rerun' })
  },
  {
    row: 'log.run.retried',
    event: 'vinaya.run.retried',
    fields: ['vinaya.retry.failed', 'vinaya.retry.tries', 'vinaya.retry.recovered'],
    setup: run,
    call: (h) => h.run.retried({ failed: 'developer_connection', tries: 2, recovered: true })
  },
  {
    row: 'log.run.stopRuleMet',
    event: 'vinaya.run.stop_rule_met',
    fields: ['vinaya.rule'],
    setup: run,
    call: (h) => h.run.stopRuleMet({ rule: 'round_limit' })
  },
  {
    row: 'log.run.exited',
    event: 'vinaya.run.exited',
    fields: ['vinaya.exit.kind', 'vinaya.exit.code', 'error.type'],
    setup: run,
    call: (h) => h.run.exited({ kind: 'error', code: 1, errorType: 'TypeError' })
  },
  {
    row: 'log.round.started',
    span: 'vinaya.round 3',
    fields: ['vinaya.round.number', 'vinaya.round.start_commit'],
    setup: run,
    call: (h) => void h.round.started({ number: 3, startingCommit: 'abc123' }),
    finish: endRound
  },
  {
    row: 'log.round.ended',
    span: 'vinaya.round 3',
    fields: [
      'vinaya.round.files_changed',
      'vinaya.round.lines_added',
      'vinaya.round.lines_removed',
      'vinaya.round.outcome'
    ],
    setup: inRound,
    call: (h) => h.round.ended({ filesChanged: 3, linesAdded: 10, linesRemoved: 4, outcome: 'green' }),
    finish: endRun
  },
  {
    row: 'log.round.sentBack',
    event: 'vinaya.round.sent_back',
    fields: [
      'vinaya.round.number',
      'vinaya.send_back.cause',
      'vinaya.send_back.test_files',
      'vinaya.send_back.test_changed',
      'vinaya.send_back.test_runs',
      'vinaya.send_back.test_passed',
      'vinaya.send_back.test_failed',
      'vinaya.send_back.tests_omitted'
    ],
    setup: inRound,
    call: (h) =>
      h.round.sentBack({
        round: 3,
        cause: 'round-test',
        tests: [{ file: 'a.test.ts', changed: false, runs: 2, passed: 2, failed: 0 }],
        testsOmitted: 1
      }),
    finish: endRun
  },
  {
    row: 'log.phase.ended',
    span: 'vinaya.phase review',
    fields: ['vinaya.phase.name', 'vinaya.phase.step'],
    setup: inRound,
    call: (h) => h.phase.ended({ phase: 'review', step: 'both reviewers' })
  },
  {
    row: 'log.agent.sent',
    span: 'invoke_agent reviewer',
    fields: [
      'gen_ai.agent.name',
      'gen_ai.provider.name',
      'gen_ai.request.model',
      'vinaya.agent.coding_agent',
      'vinaya.agent.coding_agent_version',
      'vinaya.round.number'
    ],
    setup: inRound,
    call: (h) =>
      void h.agent.sent({
        seat: 'reviewer',
        provider: 'anthropic',
        model: 'claude-opus-5-5',
        codingAgent: 'claude-code',
        codingAgentVersion: '2.1.0'
      }),
    finish: endAgent
  },
  {
    row: 'log.agent.stepStarted',
    span: 'execute_tool Bash',
    fields: [
      'gen_ai.tool.name',
      'gen_ai.tool.call.id',
      'vinaya.step.kind',
      'vinaya.step.target',
      'vinaya.step.lines_added',
      'vinaya.step.lines_removed'
    ],
    setup: inAgent,
    call: (h) => {
      step = h.agent.stepStarted({
        tool: 'Bash',
        callId: 'call-1',
        kind: 'running tests',
        target: 'bun test',
        linesAdded: 31,
        linesRemoved: 9
      })
    },
    finish: (h) => {
      if (step !== undefined) h.agent.stepEnded(step)
      endAgent(h)
    }
  },
  {
    row: 'log.agent.stepEnded',
    span: 'execute_tool Bash',
    fields: ['error.type', 'vinaya.step.error_line', 'vinaya.step.exit_code'],
    setup: inAgent,
    call: (h) => {
      const running = h.agent.stepStarted({ tool: 'Bash' })
      h.agent.stepEnded(running, { errorType: 'exit_1', errorLine: 'boom', exitCode: 1 })
    },
    finish: endAgent
  },
  {
    row: 'log.agent.returned',
    span: 'invoke_agent reviewer',
    fields: ['vinaya.agent.outcome', 'vinaya.attempt', 'gen_ai.response.model'],
    setup: inAgent,
    call: (h) => h.agent.returned({ outcome: 'verdict', attempt: 2, responseModel: 'claude-opus-5-5-20261101' }),
    finish: endRound
  },
  {
    row: 'log.agent.failed',
    span: 'invoke_agent reviewer',
    fields: ['error.type', 'vinaya.agent.reset_at'],
    setup: inAgent,
    call: (h) => h.agent.failed({ errorType: 'usage_limit', resetAt: '2026-11-20T03:00:00Z' }),
    finish: endRound
  },
  {
    row: 'log.agent.confidenceStated',
    event: 'vinaya.agent.confidence_stated',
    fields: ['vinaya.confidence', 'vinaya.confidence.reason', 'vinaya.confidence.after_extra_turn'],
    setup: inAgent,
    call: (h) => h.agent.confidenceStated({ confidence: 80, reason: 'tests_green', afterExtraTurn: true }),
    finish: endAgent
  },
  {
    row: 'log.usage.recorded',
    span: 'invoke_agent reviewer',
    fields: [
      'gen_ai.usage.input_tokens',
      'gen_ai.usage.output_tokens',
      'gen_ai.usage.cache_read.input_tokens',
      'vinaya.usage.cost',
      'vinaya.usage.cost_kind'
    ],
    setup: inAgent,
    call: (h) =>
      h.usage.recorded({
        inputTokens: 10,
        outputTokens: 5,
        cacheReadInputTokens: 7,
        cost: { amount: 0.25, kind: 'estimated' }
      }),
    finish: endAgent
  },
  {
    row: 'log.review.verdicts',
    event: 'vinaya.review.verdicts',
    fields: [
      'vinaya.review.seats',
      'vinaya.review.verdicts',
      'vinaya.review.blocking_count',
      'vinaya.review.finding_ids',
      'vinaya.review.finding_severities',
      'vinaya.review.finding_seats',
      'vinaya.review.finding_places',
      'vinaya.review.finding_blocking',
      'vinaya.review.finding_categories'
    ],
    setup: inRound,
    call: (h) =>
      h.review.verdicts({
        seats: [{ seat: 'reviewer', verdict: 'changes_requested' }],
        blockingCount: 1,
        findings: [{ id: 'F1', severity: 'major', place: 'a.ts:3', blocking: true, category: 'correctness' }]
      })
  },
  {
    row: 'log.review.findingsCompared',
    event: 'vinaya.review.findings_compared',
    fields: ['vinaya.review.open', 'vinaya.review.resolved', 'vinaya.review.new', 'vinaya.review.recurring'],
    setup: inRound,
    call: (h) => h.review.findingsCompared({ open: ['F1'], resolved: ['F0'], new: ['F2'], recurring: [] })
  },
  {
    row: 'log.checks.ran',
    span: 'vinaya.checks hook',
    fields: [
      'vinaya.checks.where',
      'vinaya.checks.ran',
      'vinaya.checks.passed',
      'vinaya.checks.failed',
      'vinaya.checks.skipped',
      'vinaya.checks.failed_names'
    ],
    setup: inRound,
    call: (h) => h.checks.ran({ where: 'hook', ran: 5, passed: 3, failed: 1, skipped: 1, failedNames: ['lint'] })
  },
  {
    row: 'log.checks.notPassed',
    event: 'vinaya.checks.not_passed',
    fields: ['vinaya.checks.name', 'vinaya.checks.version', 'vinaya.result', 'vinaya.reason'],
    setup: inRound,
    call: (h) => h.checks.notPassed({ name: 'lint', version: '4', result: 'failed', reason: 'format' })
  },
  {
    row: 'log.checks.read',
    event: 'vinaya.checks.read',
    fields: ['vinaya.round.number', 'vinaya.checks.green'],
    setup: inRound,
    call: (h) => h.checks.read({ round: 3, green: true })
  },
  {
    row: 'log.checks.judged',
    event: 'vinaya.tool.judged',
    fields: [
      'vinaya.round.number',
      'gen_ai.tool.name',
      'vinaya.tool.judged_by',
      'vinaya.tool.refused_by',
      'vinaya.tool.refusal_reason'
    ],
    setup: inRound,
    call: (h) =>
      h.checks.judged({
        round: 3,
        tool: 'open_pull_request',
        judgedBy: ['pr-body'],
        refusedBy: 'pr-body',
        refusalReason: 'bare-digits'
      })
  },
  {
    row: 'log.checks.local',
    span: 'vinaya.checks local',
    fields: ['vinaya.result'],
    setup: inRound,
    call: (h) => h.checks.local({ passed: true })
  },
  {
    row: 'log.checks.ci',
    span: 'vinaya.checks ci',
    fields: ['vinaya.result', 'vinaya.checks.failed_names', 'vinaya.checks.wait_ms'],
    setup: inRound,
    call: (h) => h.checks.ci({ result: 'red', failing: ['build'], waitMs: 1200 })
  },
  {
    row: 'log.checks.rerun',
    span: 'vinaya.checks rerun',
    fields: ['vinaya.checks.rerun_failed', 'vinaya.checks.rerun_affected', 'vinaya.checks.rerun_total'],
    setup: inRound,
    call: (h) => h.checks.rerun({ failed: 1, affected: 4, total: 200 })
  },
  {
    row: 'log.change.saved',
    event: 'vinaya.change.saved',
    fields: ['vinaya.change.branch', 'vinaya.change.commit'],
    setup: run,
    call: (h) => h.change.saved({ branch: 'task/x/1', commit: 'abc' })
  },
  {
    row: 'log.change.pushed',
    event: 'vinaya.change.pushed',
    fields: ['vinaya.result', 'vinaya.change.tests_picked', 'vinaya.change.tests_failed', 'vinaya.change.push_ms'],
    setup: run,
    call: (h) => h.change.pushed({ result: 'refused', picked: 20, failed: 1, ms: 5000 })
  },
  {
    row: 'log.change.pushProgress',
    event: 'vinaya.change.push_progress',
    fields: [
      'vinaya.change.push_moment',
      'vinaya.change.push_id',
      'vinaya.change.tests_picked',
      'vinaya.change.tests_done',
      'vinaya.change.tests_failed',
      'vinaya.change.test_run',
      'vinaya.change.test_file',
      'vinaya.result',
      'vinaya.change.first_failure',
      'vinaya.change.push_ms',
      'vinaya.change.average_ms',
      'vinaya.change.left_ms',
      'vinaya.checks.name',
      'vinaya.change.command',
      'vinaya.change.commands',
      'vinaya.change.ci_job',
      'vinaya.change.ci_state',
      'vinaya.change.queued_minutes',
      'vinaya.reason',
      'vinaya.change.id',
      'vinaya.change.jobs_running',
      'vinaya.change.jobs_running_count'
    ],
    setup: run,
    call: (h) =>
      h.change.pushProgress({
        moment: 'ended',
        pushId: 'push-1',
        total: 20,
        done: 20,
        failed: 1,
        testRun: 'selected',
        file: 'tests/example.test.ts',
        result: 'failed',
        firstFailure: 'adds up',
        ms: 5000,
        averageMs: 250,
        leftMs: 0,
        check: 'lint',
        command: 'bun test',
        commands: 2,
        job: 'build',
        ciState: 'first-red',
        queuedMinutes: 10,
        detail: 'pending',
        change: '7',
        running: ['build'],
        runningCount: 1
      })
  },
  {
    row: 'log.change.opened',
    event: 'vinaya.change.opened',
    fields: ['vinaya.change.id', 'vinaya.change.commit'],
    setup: run,
    call: (h) => h.change.opened({ change: 'pr-7', commit: 'abc' })
  },
  {
    row: 'log.change.conflicted',
    event: 'vinaya.change.conflicted',
    fields: ['vinaya.change.reentry'],
    setup: run,
    call: (h) => h.change.conflicted({ reentry: 2 })
  },
  {
    row: 'log.change.recovered',
    event: 'vinaya.change.recovered',
    fields: [],
    setup: run,
    call: (h) => h.change.recovered()
  },
  {
    row: 'log.change.merged',
    event: 'vinaya.change.merged',
    fields: ['vinaya.actor'],
    setup: run,
    call: (h) => h.change.merged({ runId: 'run-1', when: start, by: 'person' })
  },
  {
    row: 'log.change.reverted',
    event: 'vinaya.change.reverted',
    fields: ['vinaya.reason'],
    setup: run,
    call: (h) => h.change.reverted({ runId: 'run-1', when: start, reason: 'regression' })
  },
  {
    row: 'log.change.incident',
    event: 'vinaya.change.incident',
    fields: ['vinaya.severity', 'vinaya.change.link'],
    setup: run,
    call: (h) => h.change.incident({ runId: 'run-1', severity: 'high', link: 'https://example.test/i/1' })
  },
  {
    row: 'log.change.closed',
    event: 'vinaya.change.closed',
    fields: ['vinaya.actor'],
    setup: run,
    call: (h) => h.change.closed({ runId: 'run-1', when: start, by: 'person' })
  },
  {
    row: 'log.person.asked',
    span: 'vinaya.person strategy',
    fields: ['vinaya.person.kind', 'vinaya.person.why', 'vinaya.person.decision'],
    setup: run,
    call: (h) => {
      question = h.person.asked({
        kind: 'strategy',
        key: 'q1',
        why: 'two_designs',
        decision: 'pick_one',
        startTime: start
      })
    },
    finish: (h) =>
      h.person.answered({ kind: 'strategy', spanId: question?.spanId ?? '', startTime: start, by: 'principal' })
  },
  {
    row: 'log.person.answered',
    span: 'vinaya.person strategy',
    fields: ['vinaya.person.answer', 'vinaya.person.answered_by'],
    setup: (h) => {
      run(h)
      question = h.person.asked({ kind: 'strategy', key: 'q1', startTime: start })
    },
    call: (h) =>
      h.person.answered({
        kind: 'strategy',
        spanId: question?.spanId ?? '',
        startTime: start,
        answer: 'option_a',
        by: 'principal'
      })
  },
  {
    row: 'log.batch.started',
    event: 'vinaya.batch.started',
    fields: batchFields,
    call: (h) => h.batch.started(batch)
  },
  {
    row: 'log.batch.taskDispatched',
    event: 'vinaya.batch.task_dispatched',
    fields: batchTaskFields,
    call: (h) => h.batch.taskDispatched(batchTask)
  },
  {
    row: 'log.batch.taskWaiting',
    event: 'vinaya.batch.task_waiting',
    fields: [...batchTaskFields, 'vinaya.reason'],
    call: (h) => h.batch.taskWaiting({ ...batchTask, reason: 'dependency' })
  },
  {
    row: 'log.batch.taskPaused',
    event: 'vinaya.batch.task_paused',
    fields: [...batchTaskFields, 'vinaya.batch.task.addressee'],
    call: (h) => h.batch.taskPaused({ ...batchTask, addressee: 'principal' })
  },
  {
    row: 'log.batch.taskReadyToMerge',
    event: 'vinaya.batch.task_ready_to_merge',
    fields: batchTaskFields,
    call: (h) => h.batch.taskReadyToMerge(batchTask)
  },
  {
    row: 'log.batch.taskMerged',
    event: 'vinaya.batch.task_merged',
    fields: batchTaskFields,
    call: (h) => h.batch.taskMerged(batchTask)
  },
  {
    row: 'log.batch.completed',
    event: 'vinaya.batch.completed',
    fields: [
      ...batchFields,
      'vinaya.batch.task_numbers',
      'vinaya.batch.task_issues',
      'vinaya.batch.task_outcomes',
      'vinaya.batch.task_ruling_counts',
      'vinaya.batch.wall_ms'
    ],
    call: (h) =>
      h.batch.completed({ ...batch, tasks: [{ ...batchTask, outcome: 'merged', rulingCount: 1 }], wallMs: 100 })
  },
  {
    row: 'log.batch.startRefused',
    event: 'vinaya.batch.start_refused',
    fields: [...batchFields, 'vinaya.reason'],
    call: (h) => h.batch.startRefused({ ...batch, reason: 'already_running' })
  },
  {
    row: 'log.forge.validated',
    event: 'vinaya.forge.validated',
    fields: ['vinaya.outside.action', 'vinaya.outside.target'],
    setup: run,
    call: (h) => h.forge.validated({ action: 'pr.comment', target: '12' })
  },
  {
    row: 'log.forge.refused',
    event: 'vinaya.forge.refused',
    fields: ['vinaya.outside.action', 'vinaya.outside.target', 'vinaya.reason'],
    setup: run,
    call: (h) => h.forge.refused({ action: 'pr.comment', target: '12', why: 'body_too_long' })
  },
  {
    row: 'log.forge.written',
    event: 'vinaya.forge.written',
    fields: ['vinaya.outside.action', 'vinaya.outside.target'],
    setup: run,
    call: (h) => h.forge.written({ action: 'pr.comment', target: '12' })
  },
  {
    row: 'log.action.verified',
    event: 'vinaya.action.verified',
    fields: ['vinaya.outside.action', 'vinaya.outside.target', 'vinaya.result'],
    setup: run,
    call: (h) => h.action.verified({ action: 'merge', target: '12', result: 'uncertain' })
  },
  {
    row: 'log.command.completed',
    event: 'vinaya.command.completed',
    fields: ['vinaya.outside.action', 'vinaya.outside.target', 'vinaya.result'],
    setup: run,
    call: (h) => h.command.completed({ action: 'release', target: 'cli', result: 'timeout' })
  },
  {
    row: 'log.finding.judged',
    event: 'vinaya.finding.judged',
    fields: [
      'vinaya.finding.kind',
      'vinaya.finding.key',
      'vinaya.finding.aspect',
      'vinaya.finding.value',
      'vinaya.finding.issue',
      'vinaya.proposal.id',
      'vinaya.actor',
      'vinaya.reason'
    ],
    call: (h) =>
      void h.finding.judged({
        kind: 'pause',
        key: 'pause:usage-limit',
        judged: 'state',
        value: 'fixed',
        issue: 12,
        proposalId: 'p-1',
        name: 'Ada',
        reason: 'merged'
      })
  },
  {
    row: 'log.proposal.stored',
    event: 'vinaya.proposal.stored',
    fields: ['vinaya.proposal.id', 'vinaya.proposal.content'],
    call: (h) => void h.proposal.stored({ proposal: { id: 'p-1', cause: 'none' } })
  },
  {
    row: 'log.proposal.decided',
    event: 'vinaya.proposal.decided',
    fields: ['vinaya.proposal.id', 'vinaya.proposal.decision', 'vinaya.actor', 'vinaya.reason', 'vinaya.proposal.date'],
    call: (h) =>
      void h.proposal.decided({
        proposalId: 'p-1',
        decision: 'accepted',
        name: 'Ada',
        reason: 'sound',
        date: '2026-12-29'
      })
  },
  {
    row: 'log.advice.asked',
    event: 'vinaya.advice.asked',
    fields: ['vinaya.advice.issue', 'vinaya.round.number', 'vinaya.person.key', 'vinaya.advice.id'],
    exact: true,
    call: (h) => h.advice.asked({ issue: 12, round: 2, key: 'pause:usage-limit', adviceId: 'a-1' })
  },
  {
    row: 'log.advice.notAsked',
    event: 'vinaya.advice.not_asked',
    fields: ['vinaya.advice.issue', 'vinaya.round.number', 'vinaya.person.key', 'vinaya.reason'],
    exact: true,
    call: (h) => h.advice.notAsked({ issue: 12, round: 2, key: 'pause:usage-limit', reason: 'switched_off' })
  },
  {
    row: 'log.advice.answered',
    event: 'vinaya.advice.answered',
    fields: [
      'vinaya.advice.issue',
      'vinaya.round.number',
      'vinaya.person.key',
      'vinaya.advice.id',
      'vinaya.agent.coding_agent',
      'gen_ai.request.model',
      'vinaya.advice.outcome',
      'vinaya.reason',
      'vinaya.advice.duration_ms',
      'vinaya.advice.input_tokens',
      'vinaya.advice.output_tokens',
      'vinaya.advice.cache_read_input_tokens'
    ],
    exact: true,
    call: (h) =>
      h.advice.answered({
        issue: 12,
        round: 2,
        key: 'pause:usage-limit',
        adviceId: 'a-1',
        outcome: 'ruling',
        agent: 'claude',
        model: 'opus',
        reason: 'in_scope',
        durationMs: 5,
        inputTokens: 4,
        outputTokens: 2,
        cacheReadInputTokens: 1
      })
  },
  {
    row: 'log.advice.checked',
    event: 'vinaya.advice.checked',
    fields: [
      'vinaya.advice.issue',
      'vinaya.round.number',
      'vinaya.person.key',
      'vinaya.advice.id',
      'vinaya.agent.coding_agent',
      'gen_ai.request.model',
      'vinaya.advice.outcome',
      'vinaya.reason',
      'vinaya.advice.duration_ms',
      'vinaya.advice.input_tokens',
      'vinaya.advice.output_tokens',
      'vinaya.advice.cache_read_input_tokens'
    ],
    exact: true,
    call: (h) =>
      h.advice.checked({
        issue: 12,
        round: 2,
        key: 'pause:usage-limit',
        adviceId: 'a-1',
        outcome: 'holds',
        agent: 'claude',
        model: 'opus',
        reason: 'in_scope',
        durationMs: 5,
        inputTokens: 4,
        outputTokens: 2,
        cacheReadInputTokens: 1
      })
  },
  {
    row: 'log.advice.decided',
    event: 'vinaya.advice.decided',
    fields: [
      'vinaya.advice.issue',
      'vinaya.round.number',
      'vinaya.person.key',
      'vinaya.advice.id',
      'vinaya.advice.decision',
      'vinaya.actor',
      'vinaya.ruling.kind'
    ],
    exact: true,
    call: (h) =>
      h.advice.decided({
        issue: 12,
        round: 2,
        key: 'pause:usage-limit',
        adviceId: 'a-1',
        decision: 'posted',
        by: 'Ada',
        rulingKind: 'answer'
      })
  },
  {
    row: 'log.custom.recorded',
    event: 'team.deployed',
    fields: ['count'],
    setup: run,
    call: (h) => h.custom.recorded('team.deployed', { count: 2 })
  }
]

function declared() {
  const repoRoot = mkdtempSync(join(temp, 'repo-'))
  writeFileSync(
    join(repoRoot, 'vinaya.config.json'),
    JSON.stringify({ logs: { events: { 'team.deployed': { fields: { count: 'number' } } } } })
  )
  return harness({ repoRoot, destination: { folder: join(temp, 'logs') } })
}

function resolve(h: Handle, row: string): unknown {
  let at: unknown = h
  for (const part of row.replace(/^log\./, '').split('.')) at = (at as Record<string, unknown> | undefined)?.[part]
  return at
}

for (const row of ROWS) {
  test(row.row, async () => {
    const t = declared()
    row.setup?.(t.handle)
    if (typeof resolve(t.handle, row.row) !== 'function') throw new Error(`${row.row}: the function is missing`)
    row.call(t.handle)
    row.finish?.(t.handle)
    await t.handle.flush()
    expect(t.errors, `${row.row}: the handle reported an error`).toEqual([])

    const wanted = row.span ?? row.event
    const attributes =
      row.span === undefined
        ? t.logs.getFinishedLogRecords().find((e) => e.eventName === row.event)?.attributes
        : t.spans.getFinishedSpans().find((s) => s.name === row.span)?.attributes
    if (attributes === undefined) throw new Error(`${row.row}: no record named "${wanted}" was written`)
    // A row marked exact has its own fields and the stamps every event carries, nothing else.
    if (row.exact === true) {
      const stamps = ['vinaya.seq', 'vinaya.writer.id', 'vinaya.provenance', 'vinaya.trust', 'vinaya.event.id']
      expect(
        Object.keys(attributes)
          .filter((k) => !stamps.includes(k))
          .sort()
      ).toEqual([...row.fields].sort())
    }
    for (const field of row.fields) {
      if (!(field in attributes)) throw new Error(`${row.row}: "${wanted}" does not record ${field}`)
    }

    // Nothing the handle wrote is outside the catalogue.
    for (const s of t.spans.getFinishedSpans()) {
      if (!isSpanName(s.name)) throw new Error(`${row.row}: span "${s.name}" is not in the catalogue`)
      for (const k of Object.keys(s.attributes))
        if (!ALL_ATTRIBUTE_NAMES.includes(k)) throw new Error(`${row.row}: ${k}`)
    }
    for (const e of t.logs.getFinishedLogRecords()) {
      if (row.row !== 'log.custom.recorded' || e.eventName !== 'team.deployed') {
        if (!ALL_EVENT_NAMES.includes(e.eventName as string)) throw new Error(`${row.row}: event ${e.eventName}`)
        for (const k of Object.keys(e.attributes))
          if (!ALL_ATTRIBUTE_NAMES.includes(k)) throw new Error(`${row.row}: ${k}`)
      }
    }
  })
}

test('the handle has exactly the functions of the table besides its own lifecycle', () => {
  const names = ROWS.map((r) => r.row)
  expect(new Set(names).size).toBe(names.length)
  const handle = harness().handle as unknown as Record<string, unknown>
  const written = Object.entries(handle).flatMap(([subject, value]) =>
    typeof value === 'object' && value !== null
      ? Object.keys(value).map((fn) => `log.${subject}.${fn}`)
      : typeof value === 'function'
        ? [subject]
        : []
  )
  // `swept` closes a run from records read elsewhere: the sweep's own entry, not a subject of the table.
  const lifecycle = ['flush', 'shutdown', 'swept', 'writeSpan']
  // `settings` is the resolved configuration, not a subject.
  const subjectFns = written.filter((n) => n.startsWith('log.') && !n.startsWith('log.settings.'))
  expect(subjectFns.sort()).toEqual([...names].sort())
  expect(written.filter((n) => !n.startsWith('log.')).sort()).toEqual(lifecycle.sort())
})

test('a CI wait’s progress counts jobs, and the specs name every progress moment and attribute', () => {
  const t = harness()
  t.handle.change.pushProgress({ moment: 'ci_progress', total: 6, done: 2, failed: 1, ms: 60_000 })
  expect(t.logs.getFinishedLogRecords()[0]?.attributes).toMatchObject({
    'vinaya.change.jobs_total': 6,
    'vinaya.change.jobs_done': 2,
    'vinaya.change.jobs_failed': 1
  })
  const specs = readFileSync(join(import.meta.dir, '..', 'specs', 'log-sdk.md'), 'utf8')
  const section = specs.split('**Progress moments.**')[1]?.split('\n**')[0] ?? ''
  const moments = [
    'started',
    'file_done',
    'file_failed',
    'progress',
    'ended',
    'check_done',
    'commands_started',
    'command_done',
    'ci_job_done',
    'ci_state',
    'ci_progress'
  ]
  for (const moment of moments) expect(section).toContain(` | \`${moment}\` | `)
  const fields = ROWS.find((r) => r.row === 'log.change.pushProgress')?.fields ?? []
  const jobs = ['vinaya.change.jobs_total', 'vinaya.change.jobs_done', 'vinaya.change.jobs_failed']
  for (const field of [...fields, ...jobs]) expect(section).toContain(`\`${field}\``)
})

test('a merged change is linked to the run trace and takes its own time', () => {
  const t = harness()
  t.handle.change.merged({ runId: 'run-9', when: start, by: 'person' })
  const [event] = t.logs.getFinishedLogRecords()
  expect(event?.spanContext?.traceId).toBe(traceIdFor('run-9'))
  expect(event?.hrTime[0]).toBe(1)
})

test('usage the agent never reported is absent, never zero', () => {
  const t = harness()
  inAgent(t.handle)
  t.handle.usage.recorded({ unknownReason: 'not_reported' })
  endAgent(t.handle)
  const attributes = t.spans.getFinishedSpans().find((s) => s.name === 'invoke_agent reviewer')?.attributes ?? {}
  expect(attributes['vinaya.usage.unknown_reason']).toBe('not_reported')
  for (const name of [
    'gen_ai.usage.input_tokens',
    'gen_ai.usage.output_tokens',
    'gen_ai.usage.cache_read.input_tokens',
    'vinaya.usage.cost'
  ]) {
    expect(name in attributes, name).toBe(false)
  }
})

test('the usage row lists the cost-unknown reason beside the tokens, and writes no cost', () => {
  const t = harness()
  inAgent(t.handle)
  t.handle.usage.recorded({ inputTokens: 10, outputTokens: 5, costUnknownReason: 'not_priced' })
  endAgent(t.handle)
  const attributes = t.spans.getFinishedSpans().find((s) => s.name === 'invoke_agent reviewer')?.attributes ?? {}
  expect(attributes['vinaya.usage.cost_unknown_reason']).toBe('not_priced')
  expect(attributes['gen_ai.usage.input_tokens']).toBe(10)
  expect('vinaya.usage.cost' in attributes).toBe(false)
})

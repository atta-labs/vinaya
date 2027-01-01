/**
 * Every span name, event name and attribute name the Log SDK writes. Plain
 * constants and types only: the harness, the Log server and the Brain follow
 * this file by relative path, so it imports nothing.
 */

/** The version of the GenAI semantic conventions these names follow. */
export const GENAI_CONVENTIONS_VERSION = 'semantic-conventions-genai@main-2026-11-18'

/**
 * The base of every span name. A span's full name adds the part the product
 * table fills in after a space: `vinaya.round 3`, `invoke_agent reviewer`,
 * `execute_tool Bash`, `vinaya.checks ci`, `vinaya.person strategy`,
 * `vinaya.phase review`.
 */
export const SPAN_NAMES = {
  run: 'invoke_workflow',
  round: 'vinaya.round',
  phase: 'vinaya.phase',
  agent: 'invoke_agent',
  step: 'execute_tool',
  checks: 'vinaya.checks',
  person: 'vinaya.person',
  pause: 'vinaya.pause'
} as const

/** A span's full name: the base, then the filled-in part when there is one. */
export function spanName(base: (typeof SPAN_NAMES)[keyof typeof SPAN_NAMES], part?: string | number): string {
  return part === undefined || part === '' ? base : `${base} ${part}`
}

export const EVENT_NAMES = {
  runStarted: 'vinaya.run.started',
  roundStarted: 'vinaya.round.started',
  roundSentBack: 'vinaya.round.sent_back',
  agentStarted: 'vinaya.agent.started',
  usageRecorded: 'vinaya.usage.recorded',
  stepStarted: 'vinaya.step.started',
  pauseStarted: 'vinaya.pause.started',
  pauseVerified: 'vinaya.pause.verified',
  personAsked: 'vinaya.person.asked',
  alive: 'vinaya.run.alive',
  stageChanged: 'vinaya.run.stage_changed',
  cancelled: 'vinaya.run.cancelled',
  retried: 'vinaya.run.retried',
  stopRuleMet: 'vinaya.run.stop_rule_met',
  exited: 'vinaya.run.exited',
  confidenceStated: 'vinaya.agent.confidence_stated',
  reviewVerdicts: 'vinaya.review.verdicts',
  toolJudged: 'vinaya.tool.judged',
  findingsCompared: 'vinaya.review.findings_compared',
  checkNotPassed: 'vinaya.checks.not_passed',
  checkRead: 'vinaya.checks.read',
  forgeValidated: 'vinaya.forge.validated',
  forgeRefused: 'vinaya.forge.refused',
  forgeWritten: 'vinaya.forge.written',
  actionVerified: 'vinaya.action.verified',
  commandCompleted: 'vinaya.command.completed',
  changeSaved: 'vinaya.change.saved',
  changePushed: 'vinaya.change.pushed',
  changePushProgress: 'vinaya.change.push_progress',
  changeOpened: 'vinaya.change.opened',
  changeConflicted: 'vinaya.change.conflicted',
  changeRecovered: 'vinaya.change.recovered',
  changeMerged: 'vinaya.change.merged',
  changeReverted: 'vinaya.change.reverted',
  changeIncident: 'vinaya.change.incident',
  changeClosed: 'vinaya.change.closed',
  batchStarted: 'vinaya.batch.started',
  batchTaskDispatched: 'vinaya.batch.task_dispatched',
  batchTaskWaiting: 'vinaya.batch.task_waiting',
  batchTaskPaused: 'vinaya.batch.task_paused',
  batchTaskReadyToMerge: 'vinaya.batch.task_ready_to_merge',
  batchTaskMerged: 'vinaya.batch.task_merged',
  batchCompleted: 'vinaya.batch.completed',
  batchStartRefused: 'vinaya.batch.start_refused',
  findingJudged: 'vinaya.finding.judged',
  proposalStored: 'vinaya.proposal.stored',
  proposalDecided: 'vinaya.proposal.decided',
  adviceAsked: 'vinaya.advice.asked',
  adviceNotAsked: 'vinaya.advice.not_asked',
  adviceAnswered: 'vinaya.advice.answered',
  adviceChecked: 'vinaya.advice.checked',
  adviceDecided: 'vinaya.advice.decided'
} as const

export const ATTRIBUTE_NAMES = {
  // OpenTelemetry GenAI conventions
  operationName: 'gen_ai.operation.name',
  agentName: 'gen_ai.agent.name',
  agentId: 'gen_ai.agent.id',
  providerName: 'gen_ai.provider.name',
  requestModel: 'gen_ai.request.model',
  responseModel: 'gen_ai.response.model',
  toolName: 'gen_ai.tool.name',
  toolCallId: 'gen_ai.tool.call.id',
  usageInputTokens: 'gen_ai.usage.input_tokens',
  usageSpanStart: 'vinaya.usage.span_start',
  usageOutputTokens: 'gen_ai.usage.output_tokens',
  usageCacheReadInputTokens: 'gen_ai.usage.cache_read.input_tokens',
  errorType: 'error.type',
  // Resource
  serviceName: 'service.name',
  serviceVersion: 'service.version',
  hostId: 'host.id',
  repository: 'vinaya.repository',
  sdkVersion: 'vinaya.sdk.version',
  semconvVersion: 'vinaya.semconv.version',
  osType: 'os.type',
  ci: 'vinaya.ci',
  runnerName: 'vinaya.runner.name',
  runnerVersion: 'vinaya.runner.version',
  cliVersion: 'vinaya.cli.version',
  flowId: 'vinaya.flow.id',
  flowVersion: 'vinaya.flow.version',
  processDigest: 'vinaya.process.digest',
  settingsDigest: 'vinaya.settings.digest',
  // Stamps every record carries
  seq: 'vinaya.seq',
  spanKey: 'vinaya.span.key',
  parentSpanId: 'vinaya.span.parent_id',
  writerId: 'vinaya.writer.id',
  provenance: 'vinaya.provenance',
  trust: 'vinaya.trust',
  eventId: 'vinaya.event.id',
  workRef: 'vinaya.work.ref',
  workTitle: 'vinaya.work.title',
  workChange: 'vinaya.work.change',
  workCommit: 'vinaya.work.commit',
  workTracker: 'vinaya.work.tracker',
  workUrl: 'vinaya.work.url',
  workGroup: 'vinaya.work.group',
  workMilestone: 'vinaya.work.milestone',
  workSources: 'vinaya.work.sources',
  /** The project names the task names, as its tracker lists them. */
  workProjects: 'vinaya.work.projects',
  /** The folder the session ran in, relative to the repository root: `.` at the root. */
  workFolder: 'vinaya.work.folder',
  /** The workflow a run belongs to: `superpowers`, `gsd`, or the name a session run was marked with. */
  workflowName: 'vinaya.workflow.name',
  round: 'vinaya.round',
  seat: 'vinaya.seat',
  inputBrief: 'vinaya.input.brief',
  inputObjectives: 'vinaya.input.objectives',
  inputRuling: 'vinaya.input.ruling',
  inputPolicy: 'vinaya.input.policy',
  // Run
  runId: 'vinaya.run.id',
  processName: 'vinaya.process.name',
  processVersion: 'vinaya.process.version',
  roundLimit: 'vinaya.run.round_limit',
  runSeats: 'vinaya.run.seats',
  runSeatModels: 'vinaya.run.seat_models',
  runRounds: 'vinaya.run.rounds',
  runTotalMs: 'vinaya.run.total_ms',
  runTimeToGreenMs: 'vinaya.run.time_to_green_ms',
  runFilesChanged: 'vinaya.run.files_changed',
  runOutcome: 'vinaya.run.outcome',
  stageFrom: 'vinaya.stage.from',
  stageTo: 'vinaya.stage.to',
  pauseWhy: 'vinaya.pause.why',
  pauseBy: 'vinaya.pause.by',
  pauseCause: 'vinaya.pause.cause',
  pauseVerifier: 'vinaya.pause.verifier',
  pauseEvidence: 'vinaya.pause.evidence',
  rulingKind: 'vinaya.ruling.kind',
  actor: 'vinaya.actor',
  retryFailed: 'vinaya.retry.failed',
  retryTries: 'vinaya.retry.tries',
  retryRecovered: 'vinaya.retry.recovered',
  rule: 'vinaya.rule',
  exitCode: 'vinaya.exit.code',
  exitKind: 'vinaya.exit.kind',
  // Round and phase
  roundNumber: 'vinaya.round.number',
  roundStartCommit: 'vinaya.round.start_commit',
  roundFilesChanged: 'vinaya.round.files_changed',
  roundLinesAdded: 'vinaya.round.lines_added',
  roundLinesRemoved: 'vinaya.round.lines_removed',
  roundOutcome: 'vinaya.round.outcome',
  phaseName: 'vinaya.phase.name',
  phaseStep: 'vinaya.phase.step',
  // Send-back: why a round went back to the developer. The test lists are parallel, one entry per failing file.
  sendBackCause: 'vinaya.send_back.cause',
  sendBackTestFiles: 'vinaya.send_back.test_files',
  sendBackTestChanged: 'vinaya.send_back.test_changed',
  sendBackTestRuns: 'vinaya.send_back.test_runs',
  sendBackTestPassed: 'vinaya.send_back.test_passed',
  sendBackTestFailed: 'vinaya.send_back.test_failed',
  sendBackTestsOmitted: 'vinaya.send_back.tests_omitted',
  // Agent
  codingAgent: 'vinaya.agent.coding_agent',
  codingAgentVersion: 'vinaya.agent.coding_agent_version',
  agentEffort: 'vinaya.agent.effort',
  agentOutcome: 'vinaya.agent.outcome',
  agentResetAt: 'vinaya.agent.reset_at',
  attempt: 'vinaya.attempt',
  stepKind: 'vinaya.step.kind',
  stepTarget: 'vinaya.step.target',
  stepErrorLine: 'vinaya.step.error_line',
  stepExitCode: 'vinaya.step.exit_code',
  stepLinesAdded: 'vinaya.step.lines_added',
  stepLinesRemoved: 'vinaya.step.lines_removed',
  confidence: 'vinaya.confidence',
  confidenceReason: 'vinaya.confidence.reason',
  confidenceAfterExtraTurn: 'vinaya.confidence.after_extra_turn',
  usageCost: 'vinaya.usage.cost',
  usageCostKind: 'vinaya.usage.cost_kind',
  usageUnknownReason: 'vinaya.usage.unknown_reason',
  usageCostUnknownReason: 'vinaya.usage.cost_unknown_reason',
  // Review
  seats: 'vinaya.review.seats',
  verdicts: 'vinaya.review.verdicts',
  blockingCount: 'vinaya.review.blocking_count',
  findingIds: 'vinaya.review.finding_ids',
  findingSeverities: 'vinaya.review.finding_severities',
  findingSeats: 'vinaya.review.finding_seats',
  findingPlaces: 'vinaya.review.finding_places',
  findingBlocking: 'vinaya.review.finding_blocking',
  findingCategories: 'vinaya.review.finding_categories',
  findingsOpen: 'vinaya.review.open',
  findingsResolved: 'vinaya.review.resolved',
  findingsNew: 'vinaya.review.new',
  findingsRecurring: 'vinaya.review.recurring',
  findingsOpenIds: 'vinaya.review.open_ids',
  findingsCarriedIds: 'vinaya.review.carried_ids',
  findingsNewIds: 'vinaya.review.new_ids',
  findingsResolvedIds: 'vinaya.review.resolved_ids',
  findingsReopenedIds: 'vinaya.review.reopened_ids',
  // Checks
  checkWhere: 'vinaya.checks.where',
  checksRan: 'vinaya.checks.ran',
  checksPassed: 'vinaya.checks.passed',
  checksFailed: 'vinaya.checks.failed',
  checksSkipped: 'vinaya.checks.skipped',
  failedNames: 'vinaya.checks.failed_names',
  checksRanNames: 'vinaya.checks.ran_names',
  waitMs: 'vinaya.checks.wait_ms',
  checkName: 'vinaya.checks.name',
  checkVersion: 'vinaya.checks.version',
  checksGreen: 'vinaya.checks.green',
  rerunFailed: 'vinaya.checks.rerun_failed',
  rerunAffected: 'vinaya.checks.rerun_affected',
  rerunTotal: 'vinaya.checks.rerun_total',
  result: 'vinaya.result',
  reason: 'vinaya.reason',
  // Change
  change: 'vinaya.change.id',
  branch: 'vinaya.change.branch',
  commit: 'vinaya.change.commit',
  changeTestsPicked: 'vinaya.change.tests_picked',
  changeTestsDone: 'vinaya.change.tests_done',
  changeTestFile: 'vinaya.change.test_file',
  changePushMoment: 'vinaya.change.push_moment',
  changePushId: 'vinaya.change.push_id',
  changeTestsFailed: 'vinaya.change.tests_failed',
  changePushMs: 'vinaya.change.push_ms',
  // Progress of a change's tests, checks, commands and CI wait
  changeTestRun: 'vinaya.change.test_run',
  changeFirstFailure: 'vinaya.change.first_failure',
  changeAverageMs: 'vinaya.change.average_ms',
  changeLeftMs: 'vinaya.change.left_ms',
  changeCommand: 'vinaya.change.command',
  changeCommands: 'vinaya.change.commands',
  changeCiJob: 'vinaya.change.ci_job',
  changeCiState: 'vinaya.change.ci_state',
  changeQueuedMinutes: 'vinaya.change.queued_minutes',
  changeJobsTotal: 'vinaya.change.jobs_total',
  changeJobsDone: 'vinaya.change.jobs_done',
  changeJobsFailed: 'vinaya.change.jobs_failed',
  /** The first three jobs still running; the count beside it is of them all. */
  changeJobsRunning: 'vinaya.change.jobs_running',
  changeJobsRunningCount: 'vinaya.change.jobs_running_count',
  changeReentry: 'vinaya.change.reentry',
  changeLink: 'vinaya.change.link',
  severity: 'vinaya.severity',
  // Tool judgment
  toolJudgedBy: 'vinaya.tool.judged_by',
  toolRefusedBy: 'vinaya.tool.refused_by',
  toolRefusalReason: 'vinaya.tool.refusal_reason',
  // Person
  questionKind: 'vinaya.person.kind',
  questionKey: 'vinaya.person.key',
  personWhy: 'vinaya.person.why',
  personDecision: 'vinaya.person.decision',
  personHowToAnswer: 'vinaya.person.how_to_answer',
  personAnswer: 'vinaya.person.answer',
  answeredBy: 'vinaya.person.answered_by',
  // Outside actions
  target: 'vinaya.outside.target',
  action: 'vinaya.outside.action',
  // Batch
  batchTranche: 'vinaya.batch.tranche',
  batchId: 'vinaya.batch.id',
  batchTaskNumber: 'vinaya.batch.task.number',
  batchTaskIssue: 'vinaya.batch.task.issue',
  batchTaskAddressee: 'vinaya.batch.task.addressee',
  batchTaskNumbers: 'vinaya.batch.task_numbers',
  batchTaskIssues: 'vinaya.batch.task_issues',
  batchTaskOutcomes: 'vinaya.batch.task_outcomes',
  batchTaskRulingCounts: 'vinaya.batch.task_ruling_counts',
  batchWallMs: 'vinaya.batch.wall_ms',
  // Findings: a person's judgement, a stored proposal, and a decision on one
  findingKind: 'vinaya.finding.kind',
  findingKey: 'vinaya.finding.key',
  /** What was judged: `valid` or `state`. */
  findingAspect: 'vinaya.finding.aspect',
  findingValue: 'vinaya.finding.value',
  /** The Issue number of the task linked to the finding. */
  findingIssue: 'vinaya.finding.issue',
  proposalId: 'vinaya.proposal.id',
  /** The whole proposal without its decisions, as JSON text. */
  proposalContent: 'vinaya.proposal.content',
  proposalDecision: 'vinaya.proposal.decision',
  proposalDate: 'vinaya.proposal.date',
  // The Advisor. Its tokens have names of their own: they are never tokens of the run's own agents.
  adviceId: 'vinaya.advice.id',
  adviceIssue: 'vinaya.advice.issue',
  adviceOutcome: 'vinaya.advice.outcome',
  adviceDecision: 'vinaya.advice.decision',
  adviceDurationMs: 'vinaya.advice.duration_ms',
  adviceInputTokens: 'vinaya.advice.input_tokens',
  adviceOutputTokens: 'vinaya.advice.output_tokens',
  adviceCacheReadInputTokens: 'vinaya.advice.cache_read_input_tokens'
} as const

/**
 * One failing test file that blocked a round: whether the task changed it (absent when that was never read) and how
 * its runs alone ended.
 */
export type SendBackTest = { file: string; changed?: boolean; runs: number; passed: number; failed: number }

/** The most failing test files one send-back names; the rest are counted. */
export const MAX_SEND_BACK_TESTS = 10

/**
 * The attributes of one send-back, the same for the handle's record and for a converted earlier-format event. Files
 * past the limit are added to the count of those not named; a record with no test carries no test attribute.
 */
export function sendBackAttributes(detail: {
  cause: string
  tests?: readonly SendBackTest[] | undefined
  testsOmitted?: number | undefined
}): Record<string, string | number | string[] | number[] | undefined> {
  const tests = (detail.tests ?? []).slice(0, MAX_SEND_BACK_TESTS)
  const omitted = (detail.testsOmitted ?? 0) + Math.max(0, (detail.tests?.length ?? 0) - MAX_SEND_BACK_TESTS)
  const named = tests.length > 0
  return {
    [ATTRIBUTE_NAMES.sendBackCause]: detail.cause,
    [ATTRIBUTE_NAMES.sendBackTestFiles]: named ? tests.map((t) => t.file) : undefined,
    [ATTRIBUTE_NAMES.sendBackTestChanged]: named
      ? tests.map((t) => (t.changed === undefined ? 'unknown' : String(t.changed)))
      : undefined,
    [ATTRIBUTE_NAMES.sendBackTestRuns]: named ? tests.map((t) => t.runs) : undefined,
    [ATTRIBUTE_NAMES.sendBackTestPassed]: named ? tests.map((t) => t.passed) : undefined,
    [ATTRIBUTE_NAMES.sendBackTestFailed]: named ? tests.map((t) => t.failed) : undefined,
    [ATTRIBUTE_NAMES.sendBackTestsOmitted]: omitted > 0 ? omitted : undefined
  }
}

export type SpanName = (typeof SPAN_NAMES)[keyof typeof SPAN_NAMES]
export type EventName = (typeof EVENT_NAMES)[keyof typeof EVENT_NAMES]
export type AttributeName = (typeof ATTRIBUTE_NAMES)[keyof typeof ATTRIBUTE_NAMES]

export type RecordProvenance = 'governed' | 'reported'

/** How far a record's origin is trusted: the earlier Log's four levels. */
export type RecordTrust = 'parent_attributed' | 'env_correlated' | 'self_reported' | 'unavailable'

/** GenAI content attributes the Log never records: no prompt, reasoning or tool content. */
export const FORBIDDEN_CONTENT_ATTRIBUTES: readonly string[] = [
  'gen_ai.input.messages',
  'gen_ai.output.messages',
  'gen_ai.system_instructions',
  'gen_ai.tool.call.arguments',
  'gen_ai.tool.call.result',
  'gen_ai.tool.definitions'
]

export const ALL_SPAN_NAMES: readonly string[] = Object.values(SPAN_NAMES)
export const ALL_EVENT_NAMES: readonly string[] = Object.values(EVENT_NAMES)
export const ALL_ATTRIBUTE_NAMES: readonly string[] = Object.values(ATTRIBUTE_NAMES)

/** Whether `name` is a catalogue span base, or a base followed by its filled-in part. */
export function isSpanName(name: string): boolean {
  return ALL_SPAN_NAMES.some((base) => name === base || (name.startsWith(`${base} `) && name.length > base.length + 1))
}

/** Reserved namespace for earlier-format events and fields. */
export const EARLIER_EVENT_PREFIX = 'vinaya.earlier.'
export const EARLIER_WRITER_PREFIX = 'earlier:'

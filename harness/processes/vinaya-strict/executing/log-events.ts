import type { PauseCause } from '@harness/kernel/log/schema'
import type { SendBackCause } from '@attalabs/vinaya-log-sdk/contract'
import { MAX_SEND_BACK_TESTS, type SendBackTest } from '@attalabs/vinaya-log-sdk/catalogue'
import { failedRoundTest, recordedForgeCi, returnedVerdicts, type SendBackKind, STATE_STEPS } from './actions'
import { takeHandoffCause } from './pause-cause'
import { restatedRoundStarts } from '../loops/dev-review/driver/round-assess'
import type { WordsToKeep } from './run-words'
import { type DevReviewLoopEventInput, type LoopConfig, taskStartFields } from '../tools/dev-review-policy/types'
import type { LogEventInput, LogProducers, RecordedSteps, RunEndContext } from '@harness/kernel/log/client/translate'
import { decodeExecutionRound } from '@harness/kernel/loops/runtimes/engine/checkpoint-round'
import type { DriverExitReason } from '../loops/dev-review/driver/driver-lifecycle'
import { localChecksRunEvent, phaseOfStep, phaseTimeEvent } from '../loops/dev-review/flow-v2-events'

// The Log events the developer review Flow's run produces, for the harness
// translator. Nothing here reaches the Log: each producer returns events
// without their envelope and the caller that wires the translator completes
// and writes them. Which old-driver event each one stands for is the table in
// `log-inventory.ts`.

const ASSESS_STEP = 'assess-round'
/** The steps that record the shared assessment's events with their decision, in the order a round reaches them. */
export const DECIDING_STEPS: readonly string[] = [
  'validate-developer-output',
  'check-mergeability',
  'assess-gate',
  'validate-reviewer-outputs',
  ASSESS_STEP,
  // Version 2's steps after an approval: the ready push, the pull request's opening and the one CI read.
  'ready-push',
  'open-pull-request',
  'read-ci-once'
]
const GATE_STEP = 'run-mechanical-gates'
const LIVE_STEP = 'run-live-checks'
const PUBLISH_STEP = 'publish-ready-for-merge'
const DEVELOP_STEP = 'develop'

/** The Flow's agent steps and the role each launches. */
export const AGENT_STEP_ROLES: Readonly<Record<string, string>> = {
  [DEVELOP_STEP]: 'developer',
  'code-review': 'code-reviewer',
  'security-review': 'security-reviewer'
}

/** The code the driver's exit record gives a run that ended on a failed step. */
export const STEP_FAILED = 'step_failed'

const HANDOFF_HALT_PREFIX = 'handoff:'

/** The halt reason a run control carries when the handoff halted it for `reason`. */
export const handoffHaltReason = (reason: string): string => `${HANDOFF_HALT_PREFIX}${reason}`

/** The pause reason a halt reason names, or null for a halt the handoff did not raise. */
const handoffCodeOf = (haltReason: string | undefined): string | null =>
  haltReason?.startsWith(HANDOFF_HALT_PREFIX) ? haltReason.slice(HANDOFF_HALT_PREFIX.length) : null

/**
 * The send-back cause of every kind a step records. A kind for a correction, a missing or low confidence, a pull
 * request not opened or work not pushed is a turn without a usable result. `review` and `gate-red` are refined from
 * the recorded results: a red round test with no reviewer's remark, a red check on the code host.
 */
export const SEND_BACK_CAUSE_OF: Readonly<Record<SendBackKind, SendBackCause>> = {
  correction: 'no-result',
  'open-pull-request': 'no-result',
  'ask-confidence': 'no-result',
  'low-confidence': 'no-result',
  unpushed: 'no-result',
  'gate-red': 'local-checks',
  conflict: 'conflict',
  review: 'review-remark',
  'live-red': 'live-check',
  'ready-refused': 'refused-push',
  'ci-red': 'red-ci',
  'principal-send-back': 'person-decision'
}

/** The steps whose pause records keep the send-back the turn was already answering: no new send-back. */
const CARRYING_STEPS: ReadonlySet<string> = new Set(['validate-developer-output', 'prove-conflict-repair'])

type Results = Parameters<typeof failedRoundTest>[0]

interface SendBackRecord {
  seq: number
  kind: string
  paused: boolean
}

/** A step result's send-back with the sequence number it was recorded under; null when it carries none. */
function sendBackOf(stdout: string | undefined): SendBackRecord | { seq: number; kind: null } | null {
  if (!stdout) return null
  try {
    const parsed = JSON.parse(stdout) as {
      seq?: unknown
      sendBack?: { kind?: unknown } | null
      decision?: { type?: unknown }
    } | null
    if (typeof parsed?.seq !== 'number') return null
    const kind = parsed.sendBack?.kind
    return typeof kind === 'string'
      ? { seq: parsed.seq, kind, paused: parsed.decision?.type === 'pause' }
      : { seq: parsed.seq, kind: null }
  } catch {
    return null
  }
}

/** The highest sequence number the state steps' results in `steps` were recorded under; 0 when none. */
const newestSeq = (steps: RecordedSteps): number =>
  Math.max(0, ...STATE_STEPS.map((step) => sendBackOf(steps[step]?.stdout)?.seq ?? 0))

/** A read of the recorded results that never fails the run: null when they cannot be read. */
function attempted<T>(read: () => T): T | null {
  try {
    return read()
  } catch {
    return null
  }
}

/**
 * The failing test files that blocked the round, ten at most, with the number of the others: the file, whether the
 * task changed it and how its runs alone ended. Never the output, an error line or a test case's name.
 */
function blockingTests(red: NonNullable<ReturnType<typeof failedRoundTest>>): {
  tests: SendBackTest[]
  omitted: number
} {
  const failures = [...(red.firstFailure ? [red.firstFailure] : []), ...red.otherFailures]
  const tests = failures.slice(0, MAX_SEND_BACK_TESTS).map((failure): SendBackTest => {
    const attempts = failure.atHead?.attempts ?? []
    return {
      file: failure.test,
      ...(typeof failure.changed === 'boolean' ? { changed: failure.changed } : {}),
      runs: attempts.length,
      passed: attempts.filter((attempt) => attempt.outcome === 'passed').length,
      failed: attempts.filter((attempt) => attempt.outcome === 'failed').length
    }
  })
  return { tests, omitted: failures.length - tests.length + red.otherFailuresOmitted }
}

/**
 * The id the checkpoint's own loop state carries: it stays with the checkpoint across restarts, and a run that starts
 * over, whose sequence numbers begin again under the same run id, has another one.
 */
const checkpointLoopOf = (stdout: string | undefined): string =>
  String((JSON.parse(stdout ?? '{}') as { state?: { config?: { loopId?: unknown } } }).state?.config?.loopId ?? '')

/**
 * The words of a return, from its step result: the text its record holds, else the failures of a rejected answer, else
 * the files a conflict names, else what a failed live check recorded. A return for review remarks has none: they stand
 * in the review.
 */
function returnWords(kind: string, stdout: string | undefined): string | undefined {
  if (kind === 'review' || !stdout) return undefined
  const parsed = JSON.parse(stdout) as {
    sendBack?: { detail?: unknown; failures?: unknown; files?: unknown }
    withdrawal?: unknown
    failures?: unknown
  }
  const said = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() !== '' ? value : undefined
  const listed = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v) => said(v) !== undefined) : [])
  const detail = said(parsed.sendBack?.detail)
  if (detail !== undefined) return detail
  const failures = listed(parsed.sendBack?.failures)
  if (failures.length > 0) return failures.join('\n')
  const files = listed(parsed.sendBack?.files)
  if (kind === 'conflict' && files.length > 0) return `the files in conflict: ${files.join(', ')}`
  if (kind !== 'live-red') return undefined
  const reason = said(parsed.withdrawal)
  if (reason !== undefined) return reason
  const lines = Array.isArray(parsed.failures)
    ? (parsed.failures as { command?: unknown; detail?: unknown }[]).map((f) => `${f.command}: ${f.detail}`)
    : []
  return lines.length > 0 ? lines.join('\n') : undefined
}

/** Why the round was sent back, from the kind the step recorded and the results it was decided on. */
function causeOf(
  kind: string,
  results: Results
): { cause: SendBackCause; tests?: SendBackTest[]; tests_omitted?: number } {
  if (!Object.hasOwn(SEND_BACK_CAUSE_OF, kind)) return { cause: 'unknown' }
  const mapped = SEND_BACK_CAUSE_OF[kind as SendBackKind]
  if (kind === 'gate-red') {
    const gate = results['run-mechanical-gates']
    if (gate !== undefined && gate.exitCode !== 0) return { cause: mapped }
    const conclusion = recordedForgeCi(results)?.conclusion
    return { cause: conclusion === 'red' ? 'red-ci' : conclusion === 'unpushed' ? 'no-result' : 'unknown' }
  }
  if (kind !== 'review') return { cause: mapped }
  const red = attempted(() => failedRoundTest(results))
  if (red === null) return { cause: mapped }
  // A reviewer's own remark: a verdict that does not approve, or a blocking finding, before the red test is folded in.
  const remark = attempted(() =>
    returnedVerdicts(results).some(
      (verdict) =>
        (verdict.verdict !== 'APPROVE' && verdict.verdict !== 'PASS') ||
        verdict.findings.some((finding) => finding.policyTreatment === 'blocking')
    )
  )
  const { tests, omitted } = blockingTests(red)
  return {
    cause: remark === false ? 'round-test' : mapped,
    ...(tests.length > 0 ? { tests } : {}),
    ...(omitted > 0 ? { tests_omitted: omitted } : {})
  }
}

/** How a leg ended, as the driver's exit record states it. */
export interface LegExit {
  reason: DriverExitReason
  /** The decision the exit record names: `publish`, `pause(<reason>)`, `cancel` or `error`. */
  lastDecision: string
  /** The code the exit record carries; as on the standalone driver, a finished or failed run carries none. */
  exitCode?: number
  /** True when the run ended on a failed step rather than a decision. */
  failedStep?: boolean
}

interface Assessment {
  decision: string
  events: DevReviewLoopEventInput[]
}

/** The events a deciding step recorded with its decision, or null when it recorded none or something unreadable. */
function readAssessment(steps: RecordedSteps, step: string = ASSESS_STEP): Assessment | null {
  const stdout = steps[step]?.stdout
  if (!stdout) return null
  try {
    const parsed = JSON.parse(stdout) as { decision?: { type?: unknown; reason?: unknown }; events?: unknown }
    if (!Array.isArray(parsed.events) || typeof parsed.decision?.type !== 'string') return null
    // The loop's own events; an agent turn is written through the run's Log handle, never as an event.
    const events = parsed.events.filter(
      (event): event is DevReviewLoopEventInput =>
        typeof event === 'object' && event !== null && (event as { kind?: unknown }).kind === 'dev_review_loop'
    )
    const decision =
      parsed.decision.type === 'pause' ? `pause(${String(parsed.decision.reason)})` : parsed.decision.type
    return { decision, events }
  } catch {
    return null
  }
}

interface LiveOutcome {
  /** What the live-check step decided: the head stands for publication, goes back to the Developer, or pauses. */
  decision: string
  /** The events to log now: the assessment's, with an approval a failed line withdrew already rewritten. */
  events: DevReviewLoopEventInput[]
}

/** The live-check step's recorded outcome, or null when it recorded none or something unreadable. */
function readLiveOutcome(steps: RecordedSteps): LiveOutcome | null {
  const stdout = steps[LIVE_STEP]?.stdout
  if (!stdout) return null
  try {
    const parsed = JSON.parse(stdout) as { outcome?: unknown; events?: unknown }
    if (typeof parsed.outcome !== 'string' || !Array.isArray(parsed.events)) return null
    const decision = parsed.outcome === 'revise' ? 'dispatch_developer' : parsed.outcome
    return {
      decision: decision === 'pause' ? 'pause(max_rounds)' : decision,
      events: parsed.events as DevReviewLoopEventInput[]
    }
  } catch {
    return null
  }
}

/** The loop state fields a resumed leg's restart events name, as the deciding steps record them. */
interface RecordedLoopState {
  config: Pick<LoopConfig, 'task' | 'title' | 'taskStart' | 'maxRounds' | 'reviewers' | 'models'>
  pending: { round: number; stats: { baseHead: string } } | null
  /** One record per round ending, each naming its round; a round the ready push sent back has more than one. */
  rounds?: ReadonlyArray<{ round?: unknown }>
}

/**
 * The highest round number the newest recorded loop state's round records name; 0 when none. A later process that
 * ends no round of its own reads the run's rounds from here, never from how many records there are.
 */
function highestRecordedRound(steps: RecordedSteps): number {
  const rounds = recordedLoopState(steps)?.rounds
  if (!Array.isArray(rounds)) return 0
  let highest = 0
  for (const record of rounds) {
    const n = (record as { round?: unknown } | null)?.round
    if (typeof n === 'number' && Number.isInteger(n) && n > highest) highest = n
  }
  return highest
}

/** The newest loop state a deciding step recorded, by sequence number; null before any. */
function recordedLoopState(steps: RecordedSteps): RecordedLoopState | null {
  let newest: { seq: number; state: RecordedLoopState } | null = null
  for (const step of DECIDING_STEPS) {
    const stdout = steps[step]?.stdout
    if (!stdout) continue
    try {
      const parsed = JSON.parse(stdout) as { seq?: unknown; state?: RecordedLoopState }
      if (typeof parsed.seq !== 'number' || typeof parsed.state?.config !== 'object') continue
      if (newest === null || parsed.seq > newest.seq) newest = { seq: parsed.seq, state: parsed.state }
    } catch {
      // An unreadable record names no state.
    }
  }
  return newest?.state ?? null
}

/** What a Developer tool call's outcome names for the Log: accepted, or refused by a check with an optional reason. */
export type JudgedOutcome = { ok: true } | { ok: false; check: string; reason?: string }

/**
 * The `tool_judged` event of one Developer tool call: the round, the tool and the checks that judged it, in the order
 * they ran. `declared` is the tool's own ordered gate list. An accepted call was judged by every declared gate; a
 * refused call by the declared gates up to and including the refusing one, or by the refusing check alone when the
 * tool does not declare it. Names, the round and the reason code only: never the call's input or output.
 */
export function toolJudgedEvent(
  loopId: string,
  round: number,
  tool: string,
  outcome: JudgedOutcome,
  declared: readonly string[]
): LogEventInput {
  const refusedAt = outcome.ok ? -1 : declared.indexOf(outcome.check)
  const judgedBy = outcome.ok ? declared : refusedAt >= 0 ? declared.slice(0, refusedAt + 1) : [outcome.check]
  return {
    kind: 'dev_review_loop',
    payload: {},
    loop_id: loopId,
    event: 'tool_judged',
    round,
    tool,
    judged_by: [...judgedBy],
    ...(outcome.ok ? {} : { refused_by: outcome.check }),
    ...(!outcome.ok && outcome.reason !== undefined ? { refusal_reason: outcome.reason } : {})
  } as unknown as LogEventInput
}

/** Producers for one run of the Flow, with the state a run builds up across its legs. */
export function createVinayaLogProducers(
  config: Pick<LoopConfig, 'loopId' | 'task'> & {
    /** The base a resumed leg's restarted round names when the recorded state carries none. */
    baseHead?: () => string | null
    /** The flow key the run chose (`v1`, `v2`); version 2 also logs each round's local checks. */
    flow?: string
    /** The driver counter restored before dispatch, also used by the round-ending actions. */
    reviewRound?: () => number
    /** Milliseconds since an arbitrary origin, for the time each step spends. */
    now?: () => number
    /** The head the local checks judged, for their event. */
    head?: () => string | null
    /**
     * Whether a resumed leg's restated round start is recorded on the run's Log handle. Only for a runner that cannot
     * record a start at the Developer's turn; otherwise the restated event is narrated and starts no round.
     */
    restatedStartsRecorded?: boolean
    /** Keeps the words of a return on this machine, beside its `sent_back` event; absent, none are kept. */
    keepWords?: (words: WordsToKeep) => void
  }
): LogProducers & { exit: (context: RunEndContext) => LegExit } {
  let round = 1
  let notedCause: PauseCause | undefined
  // True once a `paused` event was logged since the leg started; decides whether a decided pause is written at the end.
  let pausedLogged = false
  let restarting = false
  let lastDecision: string | null = null
  let finalHead: string | null = null
  let highestRoundEnded = 0
  let totalWallMs = 0
  let filesChanged = 0
  let finalized = false
  const now = config.now ?? (() => Date.now())
  const nodeStarts = new Map<string, number>()
  // The round each node started in, which is the round a send-back it records sends back.
  const startRounds = new Map<string, number>()
  // The records sent back already written here, each as its run id and sequence number: a later generation of the run
  // numbers its records from the start again.
  const sent = new Set<string>()

  /**
   * Version 2 only: the time the node spent, counted toward its phase, and the local checks' own event. Version 1's
   * Log is unchanged, so its runs never write an event a log server not yet redeployed would reject.
   */
  const timed = (nodeId: string, steps: RecordedSteps): LogEventInput[] => {
    if (config.flow !== 'v2') return []
    const started = nodeStarts.get(nodeId)
    if (started === undefined) return []
    nodeStarts.delete(nodeId)
    const wallMs = Math.max(0, now() - started)
    const loopRef = { loopId: config.loopId, round }
    const events = [phaseTimeEvent(loopRef, phaseOfStep(nodeId), nodeId, wallMs) as unknown as LogEventInput]
    if (nodeId === GATE_STEP) {
      const gate = steps[GATE_STEP]
      events.push(
        localChecksRunEvent(loopRef, config.head?.() ?? null, gate?.exitCode === 0, wallMs) as unknown as LogEventInput
      )
    }
    return events
  }

  const loop = (fields: Record<string, unknown>): LogEventInput =>
    ({ kind: 'dev_review_loop', payload: {}, loop_id: config.loopId, ...fields }) as unknown as LogEventInput

  /**
   * One `sent_back` event for a step result that carries a send-back, once per run generation and recorded sequence
   * number: a step that completes again with the same result, in this process or a restarted one, writes none.
   * `prior` holds what that generation had recorded before the step ran, so it says both what was already written and
   * what the step was decided on; `steps` may still hold an earlier generation's results.
   */
  const sentBack = (
    nodeId: string,
    runId: string,
    steps: RecordedSteps,
    prior: RecordedSteps | undefined
  ): LogEventInput[] => {
    if (!(STATE_STEPS as readonly string[]).includes(nodeId)) return []
    const record = sendBackOf(steps[nodeId]?.stdout)
    if (record === null || record.kind === null) return []
    const key = `${runId}:${record.seq}`
    if (record.seq <= newestSeq(prior ?? {}) || sent.has(key)) return []
    if (record.paused && CARRYING_STEPS.has(nodeId)) return []
    sent.add(key)
    const own = steps[nodeId]
    const results = (prior === undefined || own === undefined
      ? steps
      : { ...prior, [nodeId]: own }) as unknown as Results
    const sentRound = startRounds.get(nodeId) ?? round
    // Kept words never fail a step, and never reach an event.
    try {
      const text = returnWords(record.kind, own?.stdout)
      config.keepWords?.({
        id: `return:${checkpointLoopOf(own?.stdout)}:${key}`,
        round: sentRound,
        type: 'return',
        kind: record.kind,
        ...(text === undefined ? {} : { text })
      })
    } catch {
      // The words are lost; the run and its event stand.
    }
    return [loop({ event: 'sent_back', round: sentRound, ...causeOf(record.kind, results) })]
  }

  // An infrastructure pause carries its reported cause; the Engine names it from typed values where it decides the
  // pause, so a `paused` written here reads the cause the handoff named for its halt, and `unknown` for a crash.
  const paused = (reasonCode: string): LogEventInput =>
    loop({
      event: 'paused',
      round,
      reason: 'principal_item',
      reason_code: reasonCode,
      ...(reasonCode === 'infrastructure' ? { cause: notedCause ?? 'unknown' } : {})
    })

  /** True when a step decided a pause and logged its own `paused` event this leg. */
  const decidedPauseLogged = (): boolean => lastDecision?.startsWith('pause(') === true && pausedLogged

  /** The reason code of the pause a step decided, read from the decision's name; null when no pause was decided. */
  const decidedCodeOf = (): string | null =>
    lastDecision?.startsWith('pause(') === true && lastDecision.endsWith(')') ? lastDecision.slice(6, -1) : null

  /**
   * A resumed leg starts its loop and its round again before its first event, as a restarted standalone driver
   * does; it names them from the recorded loop state, and says nothing when no state was recorded yet.
   */
  const restarted = (steps: RecordedSteps, events: LogEventInput[]): LogEventInput[] => {
    if (!restarting || events.length === 0) return events
    restarting = false
    const state = recordedLoopState(steps)
    if (state === null) return events
    const baseHead = state.pending?.stats.baseHead ?? config.baseHead?.() ?? null
    const restated =
      baseHead === null
        ? null
        : loop({ event: 'round_started', round: state.pending?.round ?? round, base_head: baseHead })
    if (restated !== null && config.restatedStartsRecorded !== true) restatedRoundStarts.add(restated)
    return [
      loop({
        event: 'loop_started',
        task: state.config.task,
        // The title the recorded state kept from the Issue read at loop start, so a restarted run still names it.
        ...(typeof state.config.title === 'string' ? { title: state.config.title } : {}),
        // The task facts the recorded state kept from the one Issue read at loop start.
        ...taskStartFields(state.config),
        policy: { max_rounds: state.config.maxRounds, reviewers: state.config.reviewers, models: state.config.models }
      }),
      ...(restated === null ? [] : [restated]),
      ...events
    ]
  }

  /** Closes the journal from what the assessment events carried; says nothing when no round was ever assessed. */
  const closeJournal = (): LogEventInput[] => {
    if (finalized || finalHead === null) return []
    finalized = true
    return [
      loop({
        event: 'journal_finalized',
        rounds: highestRoundEnded,
        total_wall_ms: totalWallMs,
        time_to_green_ms: null,
        files_changed_total: filesChanged,
        final_head: finalHead,
        result: 'stopped'
      })
    ]
  }

  /**
   * Takes the totals a later journal close needs from `events`, and returns them as Log events. A close the
   * assessment wrote names the highest round ended as its round count: the assessment counts one round record per
   * ending, so a round the ready push sent back would count again.
   */
  const absorbed = (events: readonly DevReviewLoopEventInput[]): LogEventInput[] => {
    const logged: DevReviewLoopEventInput[] = []
    for (const event of events) {
      if (event.event === 'paused') pausedLogged = true
      if (event.event === 'gate_result_read') finalHead = event.head
      if (event.event === 'round_ended') {
        // The highest round ended, never the number of endings: a ready push that sends the developer back ends the
        // same round again. Its time and files changed still add every ending.
        highestRoundEnded = Math.max(highestRoundEnded, event.round)
        totalWallMs += event.wall_ms
        filesChanged += event.files_changed
        finalHead = event.head
      }
      if (event.event === 'journal_finalized') {
        finalized = true
        if (highestRoundEnded > 0) {
          logged.push({ ...event, rounds: highestRoundEnded })
          continue
        }
      }
      logged.push(event)
    }
    return logged as unknown as LogEventInput[]
  }

  /**
   * A deciding step's events. A publish decision waits for the live check: whether the approval stands is not
   * known yet, so the events are logged by that step, and only the head they name is kept for a close.
   */
  const assessed = (steps: RecordedSteps, step: string): LogEventInput[] => {
    const assessment = readAssessment(steps, step)
    if (assessment === null) return []
    lastDecision = assessment.decision
    if (step === ASSESS_STEP && assessment.decision === 'publish') {
      for (const event of assessment.events) if (event.event === 'gate_result_read') finalHead = event.head
      return []
    }
    // A ready close is the publication's alone: a deciding step that records the approval's events before the live
    // check and the publication (a reviewer-output check, the ready push, the one CI read) never ends the run with it.
    return absorbed(
      assessment.events.filter((event) => !(event.event === 'journal_finalized' && event.result === 'merged_ready'))
    )
  }

  /** The live check's outcome: the events it settled on, with the journal's close left for the publish step. */
  const liveChecked = (steps: RecordedSteps): LogEventInput[] => {
    const outcome = readLiveOutcome(steps)
    if (outcome === null) return []
    lastDecision = outcome.decision
    return absorbed(outcome.events)
  }

  /**
   * Takes the highest round the recorded loop state names into the round count, so a process that ends no round of
   * its own (resumed into the publication after a restart) still closes on the highest round. Writes nothing.
   */
  const noteRecordedRounds = (steps: RecordedSteps): LogEventInput[] => {
    highestRoundEnded = Math.max(highestRoundEnded, highestRecordedRound(steps))
    return []
  }

  /** The journal's close, written only once the publication succeeded: the publish step hands on what it held. */
  const published = (steps: RecordedSteps): LogEventInput[] => {
    const stdout = steps[PUBLISH_STEP]?.stdout
    if (!stdout) return []
    try {
      const parsed = JSON.parse(stdout) as { events?: unknown }
      return Array.isArray(parsed.events) ? absorbed(parsed.events as DevReviewLoopEventInput[]) : []
    } catch {
      return []
    }
  }

  return {
    legStarted: ({ resumed, resumedBy, resumedRound, resumedRulingKind }) => {
      lastDecision = null
      pausedLogged = false
      restarting = resumed
      if (config.flow === 'v2') round = config.reviewRound?.() ?? round
      // One resume per pause: whoever moved the run to this leg is named, in the round the pause was raised in,
      // whether the leg continues the checkpoint or starts a fresh run.
      if (resumedBy !== undefined)
        return [
          loop({
            event: 'resumed',
            round: resumedRound ?? round,
            by: resumedBy,
            ...(resumedRulingKind === undefined ? {} : { ruling_kind: resumedRulingKind })
          })
        ]
      return resumed ? [loop({ event: 'resumed', round, by: 'principal' })] : []
    },
    // The driver's liveness is the timed heartbeat the runner emits and its exit record; no node writes either.
    nodeStarted: ({ nodeId, attempt: started, steps = {} }) => {
      if (config.flow === 'v2') {
        // The driver restores its counter before the translator begins a resumed leg. Its cache may be empty.
        // Read before the node runs so the handoff's own time stays in the round it closes.
        round =
          config.reviewRound?.() ??
          Math.max(1, ...Object.values(steps).map((step) => decodeExecutionRound(step.stderr)?.round ?? 1))
      } else if (nodeId === DEVELOP_STEP) round = Math.max(1, started)
      nodeStarts.set(nodeId, now())
      startRounds.set(nodeId, config.reviewRound?.() ?? round)
      return []
    },
    nodeCompleted: ({ nodeId, steps, runId, prior }) => [
      ...noteRecordedRounds(steps),
      ...restarted(steps, [
        ...(DECIDING_STEPS.includes(nodeId)
          ? assessed(steps, nodeId)
          : nodeId === LIVE_STEP
            ? liveChecked(steps)
            : nodeId === PUBLISH_STEP
              ? published(steps)
              : []),
        // After the step's own events: a send-back follows the verdicts it answers.
        ...sentBack(nodeId, runId, steps, prior)
      ]),
      ...timed(nodeId, steps)
    ],
    nodeFailed: ({ nodeId, steps, runId, prior }) => [
      ...noteRecordedRounds(steps),
      ...restarted(steps, [
        ...(DECIDING_STEPS.includes(nodeId) ? assessed(steps, nodeId) : nodeId === LIVE_STEP ? liveChecked(steps) : []),
        ...sentBack(nodeId, runId, steps, prior)
      ]),
      ...timed(nodeId, steps)
    ],
    runEnded: ({ outcome, cancelled, steps }) => {
      // Read once per leg end, so a cause a decided pause noted never reaches a later crash.
      notedCause = takeHandoffCause(config.loopId)
      noteRecordedRounds(steps ?? {})
      if (cancelled) return [loop({ event: 'cancelled', round, by: 'principal' })]
      switch (outcome.reason) {
        case 'completed':
          return []
        case 'paused': {
          // A decided pause whose step logged its own `paused` is written once; a decided pause whose step logged none
          // (the ready push, the one CI read) and a pause the handoff raised for an error are written here.
          if (decidedPauseLogged()) return []
          const code = decidedCodeOf() ?? handoffCodeOf(outcome.haltReason)
          return code === null ? [paused('halt')] : [paused(code), ...closeJournal()]
        }
        case 'exhausted':
          return [
            loop({ event: 'stop_condition_met', round, condition: 'max_rounds' }),
            paused('max_rounds'),
            ...closeJournal()
          ]
        default: {
          // A decided pause whose step logged its own `paused` also wrote its `round_ended` and `journal_finalized`; a
          // decided pause that logged none is written here by its reason, and a crash wrote none.
          if (decidedPauseLogged()) return []
          return [paused(decidedCodeOf() ?? 'infrastructure'), ...closeJournal()]
        }
      }
    },
    exit: ({ outcome, cancelled }) => {
      if (cancelled) return { reason: 'signal', lastDecision: 'cancel' }
      switch (outcome.reason) {
        case 'completed':
          return { reason: 'finished', lastDecision: 'publish' }
        case 'paused': {
          if (lastDecision?.startsWith('pause(')) return { reason: 'paused', lastDecision }
          return { reason: 'paused', lastDecision: `pause(${handoffCodeOf(outcome.haltReason) ?? 'halt'})` }
        }
        case 'exhausted':
          return { reason: 'paused', lastDecision: 'pause(max_rounds)' }
        default:
          if (lastDecision?.startsWith('pause(')) return { reason: 'paused', lastDecision }
          return { reason: 'error', lastDecision: 'error', failedStep: true }
      }
    }
  }
}

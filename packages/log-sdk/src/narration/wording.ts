/**
 * The Log's narration wording: every sentence, the reason table and the
 * confidence clause, built from plain values (a seat's reading, a round, a
 * reason code). Pure code with no import at all, so the terminal, Mission
 * Control's feed and the Brain's bundle say the same words from the same table.
 * Reading a record or an earlier event into those plain values is the
 * caller's work.
 */

export const NARRATION_KINDS = [
  'starting',
  'working',
  'done',
  'failed',
  'waiting',
  'paused',
  'blocked',
  'information'
] as const
export type NarrationKind = (typeof NARRATION_KINDS)[number]

export type NarrationLine = { kind: NarrationKind; text: string }

const UNKNOWN_CAUSE_WORDS = 'a step could not be carried out and the cause is not known'

/**
 * Why the loop stops or pauses, in words, and whether a person has to act: `person` is `null` where the code alone does
 * not tell. A reason absent from this table reads as paused, with its code.
 */
const REASONS: Record<string, { words: string; person: boolean | null }> = {
  escalation: { words: 'a role escalated a question', person: true },
  approved_repairs_spent: { words: 'the approved repair turns ran out without a green CI', person: true },
  ready_push_failed: { words: 'the ready push failed three consecutive times', person: true },
  max_rounds: { words: 'the round limit was reached', person: true },
  no_progress: { words: 'the rounds made no progress', person: true },
  confidence: { words: 'the stated confidence collapsed', person: true },
  reappearance: { words: 'a finding marked resolved came back', person: true },
  repeat_finding: { words: 'the same blocking finding stayed open two rounds in a row', person: true },
  repeat_failure: { words: 'the same mechanical failure happened twice in a row', person: true },
  time_budget: { words: 'the time budget was passed', person: true },
  infrastructure: { words: UNKNOWN_CAUSE_WORDS, person: true },
  no_push: { words: 'work was left unpushed', person: true },
  objectives_changed: { words: 'the objectives changed during the round', person: false },
  ruling_posted: { words: 'a ruling was posted during the round', person: false },
  stale_driver: { words: 'the base branch moved past the driver code', person: false },
  brief_superseded: { words: 'the brief was replaced during the round', person: false },
  policy_changed: { words: 'the review policy changed during the round', person: false },
  sandbox_refused: { words: "the agent's sandbox could not run a command on this host", person: true },
  missing_source: { words: 'a required source could not be prepared', person: true },
  principal_stop: { words: 'an item needs a person to decide', person: true },
  escalated: { words: 'a role escalated a question', person: true },
  developer_turn_blocked: { words: 'the Developer reported a blocker', person: true },
  developer_turn_needs_ruling: { words: 'the Developer needs a ruling', person: true },
  developer_turn_rejected: { words: "the Developer's turn result was rejected", person: true },
  developer_turn_stale: { words: "the Developer's turn result was stale", person: true },
  developer_turn_no_adapter: { words: 'no adapter could run the Developer', person: true },
  developer_refusal_cap: { words: "the Developer's work was refused too many times", person: true },
  developer_blocked_recovery: {
    words: 'the Developer reported a blocker, and the run checked that it is real',
    person: false
  },
  developer_forge_outage: { words: 'GitHub did not answer the Developer', person: false },
  developer_rate_limited: { words: "GitHub's request limit stopped the Developer", person: false },
  halt: { words: 'the pause names no reason', person: null }
}

/**
 * What happened, and whether a person has to act, for each cause an infrastructure pause records. A cause with
 * `null` words says nothing of what happened: the pause's reason code keeps its own sentence, if it has one.
 */
const CAUSES: Record<string, { words: string | null; person: boolean }> = {
  'forge-timeout': { words: 'the connection to GitHub failed', person: false },
  'forge-rate-limit': {
    words: "GitHub's request limit is used up, and the run goes on by itself once GitHub resets it",
    person: false
  },
  'ci-main-red': { words: 'the checks on the default branch are failing', person: false },
  'build-race': { words: 'two builds got in the way of each other', person: false },
  'flaky-test': { words: 'a test passed and failed on the same code', person: false },
  'checkpoint-mismatch': { words: "the run's saved progress did not match its work", person: false },
  'dirty-worktree': { words: 'the worktree held changes that were not committed', person: false },
  'usage-limit': { words: "the agent's usage limit is used up", person: true },
  'sign-in-refused': { words: "the agent's sign-in was refused", person: true },
  'agent-launch-failed': { words: 'the agent failed to start or to finish', person: false },
  'developer-stalled': { words: 'the Developer stopped changing the code', person: false },
  'conflict-unresolved': { words: 'a merge conflict stayed unresolved', person: false },
  'forge-unreadable': { words: 'GitHub could not be read', person: false },
  'ci-not-finished': { words: 'the required CI did not finish in time', person: false },
  'ci-setup-failed': { words: 'CI could not give a result for the code', person: false },
  'evidence-not-written': { words: 'the record of the checks did not reach the pull request', person: false },
  'run-setup-failed': { words: "the run's setup could not finish", person: false },
  other: { words: null, person: false },
  unknown: { words: null, person: false }
}

/** Reasons a pause record names without a code. */
const PAUSE_WITHOUT_CODE: Record<string, string> = {
  escalation: 'escalation',
  principal_item: 'principal_stop'
}

const CODE_TOKEN = /^[A-Za-z0-9._-]{1,64}$/

export function textOf(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function wholeOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null
}

export function codeOf(value: unknown): string | null {
  return typeof value === 'string' && CODE_TOKEN.test(value) ? value : null
}

/** A seat as a noun phrase: "the <reading>" for a seat with a reading, "a role" for one without. */
export function subjectFor(reading: string | null): string {
  return reading === null ? 'a role' : `the ${reading}`
}

function startOfSentence(phrase: string): string {
  return `${phrase[0]?.toUpperCase() ?? ''}${phrase.slice(1)}`
}

export function roundLabel(round: number | null): string {
  return round === null ? 'The round' : `Round ${round}`
}

/** Minutes and seconds, rounded to the second. */
function duration(ms: unknown): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return null
  const seconds = Math.round(ms / 1000)
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

function reasonKey(reasonCode: string | null, fallbackReason: string | null): string | null {
  return reasonCode ?? (fallbackReason ? (PAUSE_WITHOUT_CODE[fallbackReason] ?? null) : null)
}

function reasonOf(reasonCode: string | null, fallbackReason: string | null, cause: string | null) {
  const key = reasonKey(reasonCode, fallbackReason)
  const coded = key ? REASONS[key] : undefined
  const caused = cause !== null && Object.hasOwn(CAUSES, cause) ? CAUSES[cause] : undefined
  if (!caused) return coded
  const own = reasonCode === null ? undefined : REASONS[reasonCode]
  return { words: caused.words ?? own?.words ?? UNKNOWN_CAUSE_WORDS, person: caused.person }
}

/**
 * The words of a pause's reason without the sentence around them, from the same tables the lines use; `null` when
 * neither the recorded cause nor the reason code has any.
 */
export function pauseWords(
  reasonCode: string | null,
  fallbackReason: string | null = null,
  cause: string | null = null
): string | null {
  return reasonOf(reasonCode, fallbackReason, cause)?.words ?? null
}

/**
 * Who a pause or stop reason waits on, read from the same table the lines
 * use: `'person'` when a person has to act, `'loop'` when the loop answers it
 * itself, `null` when the table does not hold the reason. `reasonCode` is a
 * pause's reason code or a stop's condition; `fallbackReason` is a pause's
 * three-value reason, read only when no code is given. `cause` is a pause's
 * recorded cause, which decides over the code: only a refused sign-in and a
 * used-up usage limit wait on a person.
 */
export function reasonWaitsOn(
  reasonCode: string | null,
  fallbackReason: string | null = null,
  cause: string | null = null
): 'person' | 'loop' | null {
  const known = reasonOf(reasonCode, fallbackReason, cause)
  if (!known || known.person === null) return null
  return known.person ? 'person' : 'loop'
}

export function roundStartedLine(round: number | null): NarrationLine {
  return { kind: 'starting', text: `${roundLabel(round)} started.` }
}

export function checksLine(round: number | null, green: boolean): NarrationLine {
  return green
    ? { kind: 'done', text: `${roundLabel(round)}: the checks passed.` }
    : { kind: 'failed', text: `${roundLabel(round)}: the checks failed.` }
}

export function pausedLine(
  reasonCode: string | null,
  fallbackReason: string | null,
  cause: string | null = null
): NarrationLine {
  const known = reasonOf(reasonCode, fallbackReason, cause)
  if (known) {
    if (known.person === null) return { kind: 'paused', text: `The loop paused: ${known.words}.` }
    return known.person
      ? { kind: 'blocked', text: `The loop paused for a person: ${known.words}.` }
      : { kind: 'paused', text: `The loop paused itself: ${known.words}.` }
  }
  const named = reasonCode ?? codeOf(fallbackReason)
  return { kind: 'paused', text: named ? `Paused: ${named}.` : 'Paused.' }
}

/** A pause that records one reason as a single value: the code when it is one, else the reason it names. */
export function pausedForValue(why: string | null, cause: string | null = null): NarrationLine {
  if (why === null) return pausedLine(null, null, cause)
  return pausedLine(why in PAUSE_WITHOUT_CODE ? null : codeOf(why), why, cause)
}

export function stoppedLine(condition: unknown): NarrationLine | null {
  const name = codeOf(condition)
  if (!name) return null
  if (name === 'green') return { kind: 'done', text: 'The loop stopped: every check and review passed.' }
  const known = REASONS[name]
  if (!known) return { kind: 'information', text: `Stopped: ${name}.` }
  return known.person
    ? { kind: 'blocked', text: `The loop stopped itself: ${known.words}. A person has to act.` }
    : { kind: 'paused', text: `The loop stopped itself: ${known.words}.` }
}

/** What a round's own gate read recorded about confidence. */
export type ConfidenceRead = { unavailable: boolean; value: unknown; extraTurn: boolean }

/** The confidence in words; `null` when no gate read of the round was supplied, so nothing is claimed. */
export function confidenceClause(read: ConfidenceRead | null): string | null {
  if (!read) return null
  if (read.unavailable) return 'Confidence: not given.'
  const value = read.value
  if (wholeOf(value) !== null && (value as number) >= 0 && (value as number) <= 100)
    return `Confidence: ${value}${read.extraTurn ? ' (after the extra turn)' : ''}.`
  return 'Confidence: —.'
}

export type VerdictEntry = {
  /** The seat as a noun phrase, from `subjectFor` or the seat as recorded. */
  subject: string
  outcome: unknown
  blockers: number | null
}

export function verdictsLine(detail: {
  round: number | null
  blockers: number | null
  allApprove: boolean
  reviewers: readonly VerdictEntry[]
}): NarrationLine {
  const label = roundLabel(detail.round)
  const parts: string[] = []
  for (const entry of detail.reviewers) {
    const who = parts.length === 0 ? startOfSentence(entry.subject) : entry.subject
    if (entry.outcome === 'approve') parts.push(`${who} approved`)
    else if (entry.outcome === 'changes_requested')
      parts.push(`${who} asked for changes${entry.blockers === null ? '' : ` (${entry.blockers} blocking)`}`)
    else if (entry.outcome === 'not_reviewed') parts.push(`${who} did not review`)
  }
  const approved = detail.allApprove
  const total = detail.blockers === null ? 'blocking count unknown' : `${detail.blockers} blocking`
  // A count the record gives for the whole round only is said once, for the round: it is no seat's own.
  const unshared = detail.reviewers.some(
    ({ outcome, blockers }) => outcome === 'changes_requested' && blockers === null
  )
  if (unshared && detail.blockers) parts.push(`${total} in all`)
  const text = parts.length > 0 ? parts.join('; ') : approved ? 'approved' : total
  return { kind: approved ? 'done' : 'information', text: `${label} verdicts: ${text}.` }
}

export function roundEndedLine(detail: {
  round: number | null
  wallMs: unknown
  outcome: unknown
  confidence: string | null
}): NarrationLine {
  const label = roundLabel(detail.round)
  const took = duration(detail.wallMs)
  const [kind, words]: [NarrationKind, string] =
    detail.outcome === 'green'
      ? ['done', 'approved']
      : detail.outcome === 'changes_requested'
        ? ['information', 'changes requested']
        : detail.outcome === 'escalated'
          ? ['blocked', 'a role escalated, a person has to decide']
          : detail.outcome === 'stopped'
            ? ['information', 'stopped before it was complete']
            : ['information', 'ended']
  return {
    kind,
    text: `${label} ended${took ? ` after ${took}` : ''}: ${words}.${detail.confidence ? ` ${detail.confidence}` : ''}`
  }
}

/** How a review run that posted no verdicts ended, by the error its exit names. The cause itself is not recorded. */
const REVIEW_ENDINGS: Readonly<Record<string, string | undefined>> = {
  review_refused: 'The review ended without both approvals.',
  review_failed: 'The review stopped before it was complete. Why is not recorded.'
}

export function driverExitedLine(detail: {
  reason: unknown
  exitCode: number | null
  errorClass: string | null
}): NarrationLine {
  const exitWords = detail.exitCode === null ? '' : ` (exit code ${detail.exitCode})`
  switch (detail.reason) {
    case 'finished':
      return { kind: 'done', text: `The driver finished${exitWords}.` }
    case 'paused':
      return { kind: 'paused', text: `The driver stopped because the loop paused${exitWords}.` }
    case 'reexec':
      return { kind: 'information', text: 'The driver restarted itself on updated code.' }
    case 'error': {
      const plain = REVIEW_ENDINGS[detail.errorClass ?? '']
      if (plain !== undefined) return { kind: 'failed', text: plain }
      return {
        kind: 'failed',
        text: `The driver stopped on an error${detail.errorClass ? ` (${detail.errorClass})` : ''}${exitWords}.`
      }
    }
    case 'signal':
      return { kind: 'failed', text: `The driver was stopped by a signal${exitWords}.` }
    default: {
      const named = codeOf(detail.reason)
      return { kind: 'information', text: `The driver exited${named === null ? '' : `: ${named}`}${exitWords}.` }
    }
  }
}

const SEND_BACK_WORDS: Readonly<Record<string, string>> = {
  'review-remark': "a reviewer's remark",
  'round-test': "a test of the round's own run failed",
  'local-checks': 'the local checks failed before any review',
  'refused-push': 'the push was refused',
  'red-ci': 'a check on the code host failed',
  conflict: 'it conflicts with the default branch',
  'live-check': 'a live check failed',
  'person-decision': 'a person sent it back',
  'no-result': 'the turn gave no usable result'
}

export function sentBackLine(round: number | null, cause: string | null): NarrationLine {
  const words =
    cause !== null && Object.hasOwn(SEND_BACK_WORDS, cause) ? SEND_BACK_WORDS[cause] : 'the cause is not known'
  return {
    kind: 'working',
    text: `${round === null ? 'The round' : `Round ${round}`} was sent back to the Developer: ${words}.`
  }
}

export function conflictReentryLine(detail: {
  pr: number | null
  attempt: number | null
  bound: number | null
}): NarrationLine {
  const count =
    detail.attempt !== null && detail.bound !== null ? ` (re-entry ${detail.attempt} of ${detail.bound})` : ''
  return {
    kind: 'working',
    text: `${detail.pr === null ? 'The pull request' : `Pull request #${detail.pr}`} fell into conflict with the default branch after it was published: the loop re-entered by itself to send it back to the Developer${count}.`
  }
}

export function dispatchedLine(detail: { subject: string; reviewing: boolean; round: number | null }): NarrationLine {
  const { reviewing, round } = detail
  return {
    kind: 'working',
    text: `${startOfSentence(detail.subject)} is ${reviewing ? 'reviewing' : 'working'}${round === null ? '' : `${reviewing ? '' : ' on'} round ${round}`}.`
  }
}

export function turnEndedLine(detail: { subject: string; escalation: { class: string | null } | null }): NarrationLine {
  const who = startOfSentence(detail.subject)
  if (detail.escalation) {
    const kind = detail.escalation.class
    return {
      kind: 'blocked',
      text: `${who} raised an escalation${kind ? ` (${kind})` : ''}. A person has to decide.`
    }
  }
  return { kind: 'done', text: `${who} finished its turn.` }
}

const line = (kind: NarrationKind, text: string): NarrationLine => ({ kind, text })

/** The stage words the loop's follow view uses, by stage code. */
const STAGE_WORDS: Record<string, string> = {
  develop: 'develop',
  local_checks: 'local checks',
  review: 'review',
  ready_push: 'ready push',
  focused_checks: 'focused checks at ready',
  pr_opened: 'pull request opened',
  required_ci: 'waiting on required CI',
  waiting_merge: 'waiting for merge',
  paused_developer: 'paused for the Developer',
  paused_operator: 'paused for the Operator',
  paused_principal: 'paused for the Principal'
}

/** The step-kind words the agent line uses, by step kind, as a continuing action. */
const STEP_WORDS: Record<string, string> = {
  reading: 'reading',
  searching: 'searching',
  editing: 'editing',
  creating: 'creating',
  removing: 'removing',
  running_tests: 'running tests',
  type_checking: 'type-checking',
  git: 'running git',
  github: 'using GitHub',
  tool_request: 'requesting tool',
  skill: 'using skill',
  fetching: 'fetching',
  delegating: 'delegating'
}

/** What a person is asked to decide, in words, by decision code. A decision absent here reads as its code. */
const DECISION_WORDS: Record<string, string> = { ruling: 'a ruling is owed' }

function pullRequest(change: string | null): string {
  return change === null ? 'The pull request' : `Pull request ${change}`
}

export function runStartedLine(): NarrationLine {
  return line('starting', 'The run started.')
}

export function runEndedLine(outcome: string | null): NarrationLine {
  if (outcome === 'ready') return line('done', 'The run ended: the work is ready.')
  return line('information', outcome === null ? 'The run ended.' : `The run ended: ${outcome}.`)
}

export function aliveLine(round: number | null): NarrationLine {
  return line('working', `${round === null ? 'The run' : roundLabel(round)} is still going.`)
}

export function stageChangedLine(stage: string | null, round: number | null): NarrationLine {
  const code = codeOf(stage)
  const words = code === null ? null : (STAGE_WORDS[code] ?? code)
  const text = words === null ? `${roundLabel(round)}: the stage changed.` : `${roundLabel(round)}: ${words}.`
  return line(code?.startsWith('paused_') && code in STAGE_WORDS ? 'waiting' : 'information', text)
}

export function pauseEndedLine(by: string | null): NarrationLine {
  return line('information', `The pause ended${by === null ? '' : ` (${by})`}.`)
}

export function cancelledLine(by: string | null): NarrationLine {
  return line('information', `The run was cancelled${by === null ? '' : ` by ${by}`}.`)
}

export function retriedLine(detail: {
  failed: string | null
  tries: number | null
  recovered: boolean
}): NarrationLine {
  const what = detail.failed ?? 'a step'
  const tries = detail.tries === null ? '' : ` after ${detail.tries} ${detail.tries === 1 ? 'try' : 'tries'}`
  return detail.recovered
    ? line('information', `Retried ${what}: it recovered${tries}.`)
    : line('failed', `Retried ${what}: it did not recover${tries}.`)
}

export function phaseEndedLine(phase: string | null, errorType: string | null, step: string | null): NarrationLine {
  const label = step ?? (phase === null ? 'The phase' : `The ${phase} phase`)
  return errorType === null ? line('done', `${label} ended.`) : line('failed', `${label} failed (${errorType}).`)
}

export function agentFailedLine(subject: string, errorType: string | null): NarrationLine {
  return line(
    'failed',
    `${startOfSentence(subject)} stopped on an error${errorType === null ? '' : ` (${errorType})`}.`
  )
}

export function stepStartedLine(subject: string, kind: string | null, target: string | null): NarrationLine {
  const doing = (kind === null ? undefined : STEP_WORDS[kind]) ?? 'working'
  return line('working', `${startOfSentence(subject)} is ${doing}${target === null ? '' : ` ${target}`}.`)
}

export function stepEndedLine(tool: string | null, errorType: string | null): NarrationLine {
  const label = tool === null ? 'A step' : `The ${tool} step`
  return errorType === null ? line('done', `${label} finished.`) : line('failed', `${label} failed (${errorType}).`)
}

export function confidenceStatedLine(round: number | null, value: unknown): NarrationLine {
  const stated = wholeOf(value) !== null ? `${value}` : '—'
  return line('information', `${roundLabel(round)}: confidence stated as ${stated}.`)
}

export function usageRecordedLine(detail: {
  input: number | null
  output: number | null
  unknownReason: string | null
  cost?: number | null
  costKind?: string | null
  costUnknownReason?: string | null
}): NarrationLine {
  if (detail.input === null && detail.output === null)
    return line('information', `Usage was not known${detail.unknownReason ? `: ${detail.unknownReason}` : ''}.`)
  const parts: string[] = []
  if (detail.input !== null) parts.push(`${detail.input} tokens in`)
  if (detail.output !== null) parts.push(`${detail.output} out`)
  let tail = ''
  if (detail.cost !== null && detail.cost !== undefined)
    tail = `; cost ${detail.cost}${detail.costKind ? ` (${detail.costKind})` : ''}`
  else if (detail.costUnknownReason) tail = `; cost unknown: ${detail.costUnknownReason}`
  return line('information', `Usage recorded: ${parts.join(', ')}${tail}.`)
}

export function findingsComparedLine(count: {
  open: number
  resolved: number
  fresh: number
  recurring: number
}): NarrationLine {
  return line(
    'information',
    `Findings compared: ${count.open} open, ${count.resolved} resolved, ${count.fresh} new, ${count.recurring} recurring.`
  )
}

export function checksEndedLine(detail: {
  where: string | null
  result: string | null
  ran: number | null
  failed: number | null
}): NarrationLine {
  const where = detail.where === null ? 'The' : `The ${detail.where}`
  const { result } = detail
  if (result === 'passed' || result === 'green') return line('done', `${where} checks passed.`)
  if (result === 'failed' || result === 'red') return line('failed', `${where} checks failed.`)
  if (result === 'pending') return line('waiting', `${where} checks are pending.`)
  if (result === null && detail.ran !== null && detail.failed !== null)
    return detail.failed === 0 ? line('done', `${where} checks passed.`) : line('failed', `${where} checks failed.`)
  return line('information', `${where} checks ended${result === null ? '' : `: ${result}`}.`)
}

export function checkNotPassedLine(name: string | null, result: string | null): NarrationLine {
  return line(
    'failed',
    `${name === null ? 'A check' : `Check ${name}`} did not pass${result === null ? '' : ` (${result})`}.`
  )
}

export function changeSavedLine(branch: string | null): NarrationLine {
  return line('information', `The work was saved${branch === null ? '' : ` on branch ${branch}`}.`)
}

export function changePushedLine(result: string | null): NarrationLine {
  if (result === 'passed') return line('done', 'The push passed its checks.')
  if (result === 'refused') return line('failed', 'The push was refused.')
  return line('information', 'The work was pushed.')
}

/**
 * What one progress moment of a change says, as plain values: the fields `log.change.pushProgress` records. A field the
 * moment does not know is absent or `null`.
 */
export type PushProgressDetail = {
  moment?: string | null
  testRun?: string | null
  total?: number | null
  done?: number | null
  failed?: number | null
  file?: string | null
  result?: string | null
  firstFailure?: string | null
  ms?: number | null
  averageMs?: number | null
  leftMs?: number | null
  check?: string | null
  command?: string | null
  commands?: number | null
  job?: string | null
  ciState?: string | null
  queuedMinutes?: number | null
  detail?: string | null
  change?: string | null
  running?: readonly string[] | null
  runningCount?: number | null
}

/**
 * A name from a test run, a check or a command as one plain line: every C0 and C1 control character (an escape
 * sequence's introducer, a carriage return, a newline) and every line or paragraph separator becomes a space, so nothing a test or a check names can drive
 * the terminal that shows it or split one line into two.
 */
export function plainText(text: string): string {
  let out = ''
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    out += code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029 ? ' ' : char
  }
  return out
}

/** `850 ms`, `12.3 s`, `4 min 05 s`; `?` for a duration that is not known. */
function spanOfTime(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '?'
  if (ms < 1000) return `${Math.round(ms)} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`
  const total = Math.round(ms / 1000)
  return `${Math.floor(total / 60)} min ${String(total % 60).padStart(2, '0')} s`
}

/** How a finished check or command reads, by its result. A result absent here reads as its own word. */
const RESULT_MARKS: Record<string, string> = {
  passed: '✓',
  failed: '✗',
  error: '✗ error',
  timeout: '✗ timed out',
  reused: '✓ receipt reused'
}

const resultMark = (result: string | null | undefined): string => {
  const known = result ?? ''
  return Object.hasOwn(RESULT_MARKS, known) ? (RESULT_MARKS[known] as string) : plainText(known)
}

const firstFailing = (d: PushProgressDetail): string =>
  d.firstFailure
    ? ` — first failing test: ${d.file && d.job ? `${plainText(d.file)}: ` : ''}${plainText(d.firstFailure)}`
    : ''

function testFileWords(d: PushProgressDetail): string {
  const name = plainText(d.file ?? '')
  if (d.result === 'interrupted') return `test progress: ${name} interrupted — outcome unknown`
  const done = d.done ?? null
  const at = done === null ? '' : `${done}${typeof d.total === 'number' ? `/${d.total}` : ''} `
  return `test progress: ${at}${name} ${d.result === 'passed' ? '✓' : '✗'}, ${spanOfTime(d.ms)}${firstFailing(d)}`
}

/**
 * A test run's periodic line: files done (of the total when known), failures so far, the average per file and, only
 * with a known total, the estimated time left for the files left. It never names a current file.
 */
function testSummaryWords(d: PushProgressDetail): string {
  const done = d.done ?? 0
  const total = typeof d.total === 'number' ? d.total : null
  const average = typeof d.averageMs === 'number' ? d.averageMs : null
  const avg = average === null ? 'no file finished yet' : `${(average / 1000).toFixed(1)} s per file`
  let left = ''
  if (total !== null) {
    const remaining = Math.max(0, total - done)
    left =
      average === null ? `, ${remaining} files left` : `, about ${spanOfTime(d.leftMs)} left for ${remaining} files`
  }
  return `test progress: ${done}${total === null ? '' : `/${total}`} files done, ${d.failed ?? 0} failing, ${avg}${left}`
}

/**
 * One CI job that completed. A job that ended neither passed nor failed (`skipped`, `neutral`) is named by that
 * conclusion, with no mark and no duration: it never reads as a pass.
 */
function ciJobWords(d: PushProgressDetail): string {
  const job = plainText(d.job ?? '')
  if (d.result !== 'passed' && d.result !== 'failed') return `CI progress: ${job} ${plainText(d.result ?? '')}`
  const took = typeof d.ms === 'number' ? spanOfTime(d.ms) : 'duration unknown'
  return `CI progress: ${job} ${resultMark(d.result)}, ${took}${firstFailing(d)}`
}

/** A state a CI wait reached. */
function ciStateWords(d: PushProgressDetail): string {
  const job = plainText(d.job ?? '')
  const detail = plainText(d.detail ?? '')
  switch (d.ciState) {
    case 'draft-wait':
      return `CI progress: waiting for ${job} on draft pull request #${plainText(d.change ?? '')}`
    case 'queued-without-runner':
      return `CI progress: ${job} queued ${d.queuedMinutes ?? '?'} min without a runner`
    case 'first-red':
      return `CI progress: first red job: ${job}`
    case 'infrastructure-pause':
      return `CI progress: paused for an infrastructure failure: ${detail}`
    case 'poll-budget':
      return `CI progress: still pending when the poll budget ran out: ${detail}`
    case 'execution-ceiling':
      return `CI progress: execution ceiling reached: ${detail}`
    default:
      return `CI progress: ${plainText(d.ciState ?? 'state recorded')}`
  }
}

/** A CI wait's periodic line: the jobs still running are named as given, and the rest of their count is said. */
function ciSummaryWords(d: PushProgressDetail): string {
  const elapsed = `${spanOfTime(d.ms)} elapsed`
  if (d.ciState === 'no-run') return `CI progress: no run has started, ${elapsed}`
  const running = d.running ?? []
  const more = (d.runningCount ?? running.length) - running.length
  const still =
    running.length === 0 ? '' : `, running: ${running.map(plainText).join(', ')}${more > 0 ? ` and ${more} more` : ''}`
  return `CI progress: ${d.done ?? 0}/${d.total ?? 0} jobs done, ${d.failed ?? 0} failing, ${elapsed}${still}`
}

/**
 * The words of a progress moment a live run also writes as a line of its own; `null` for a moment only the Log holds
 * (a test run's start and end, a failing file no line named). The writer of those lines and every reader of the
 * records take the words from here, so both read the same.
 */
export function pushProgressWords(d: PushProgressDetail): string | null {
  switch (d.moment) {
    case 'file_done':
      return testFileWords(d)
    case 'progress':
      // A record with no test run named comes from a writer that recorded counts at tenths of a push, never a line.
      return d.testRun ? testSummaryWords(d) : null
    case 'check_done':
      return `push progress: check ${plainText(d.check ?? '')} ${resultMark(d.result)}, ${spanOfTime(d.ms)}`
    case 'commands_started':
      return `ready push: running ${d.commands ?? 0} explicit Test Plan command${d.commands === 1 ? '' : 's'}`
    case 'command_done':
      return `command progress: ${resultMark(d.result)}, ${spanOfTime(d.ms)}: ${plainText(d.command ?? '')}`
    case 'ci_job_done':
      return ciJobWords(d)
    case 'ci_state':
      return ciStateWords(d)
    case 'ci_progress':
      return ciSummaryWords(d)
    default:
      return null
  }
}

/** The tests a test run's start and end speak of; a record that names no run is a push's. */
const TEST_RUN_WORDS: Record<string, string> = { round: 'Round test', command: 'Command test' }

export function changePushProgressLine(d: PushProgressDetail): NarrationLine {
  const words = pushProgressWords(d)
  if (words !== null) return line('working', words)
  const run = d.testRun ?? ''
  const test = Object.hasOwn(TEST_RUN_WORDS, run) ? (TEST_RUN_WORDS[run] as string) : 'Push test'
  const total = d.total ?? null
  const count = d.done ?? null
  const files = (n: number): string => `${n} file${n === 1 ? '' : 's'}`
  switch (d.moment) {
    case 'started':
      return line('starting', total === null ? `${test}s started.` : `${test}s started: ${files(total)}.`)
    case 'file_failed': {
      const file = d.file?.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
      return line('failed', file ? `${test} failed: ${file}.` : `A ${test.toLowerCase()} failed.`)
    }
    case 'progress': {
      const done = count === null ? '' : total === null ? `${files(count)} done` : `${count}/${total} done`
      const counts = [done, typeof d.failed === 'number' ? `${d.failed} failing` : ''].filter(Boolean).join(', ')
      return line('working', counts ? `${test}s ${counts}.` : `${test}s running.`)
    }
    case 'ended': {
      const result = d.result === 'passed' || d.result === 'failed' ? d.result : 'ended'
      const ran = count ?? total
      const took = duration(d.ms)
      const tally = [ran === null ? '' : files(ran), d.failed ? `${d.failed} failing` : ''].filter(Boolean).join(', ')
      const summary = [tally, took === null ? '' : `in ${took}`].filter(Boolean).join(' ')
      return line(
        result === 'passed' ? 'done' : result === 'failed' ? 'failed' : 'information',
        summary ? `${test}s ${result}: ${summary}.` : `${test}s ${result}.`
      )
    }
    default:
      return line('information', 'Push test progress recorded.')
  }
}

export function changeOpenedLine(change: string | null): NarrationLine {
  return line('done', change === null ? 'Ready: a pull request.' : `Ready: pull request ${change}.`)
}

export function changeRecoveredLine(): NarrationLine {
  return line('information', 'The pull request recovered from its conflict.')
}

export function changeMergedLine(change: string | null): NarrationLine {
  return line('done', `${pullRequest(change)} was merged.`)
}

export function changeClosedLine(change: string | null): NarrationLine {
  return line('information', `${pullRequest(change)} was closed without merging.`)
}

export function changeRevertedLine(change: string | null): NarrationLine {
  return line('information', `${pullRequest(change)} was reverted.`)
}

export function changeIncidentLine(change: string | null, severity: string | null): NarrationLine {
  return line('failed', `${pullRequest(change)} caused an incident${severity === null ? '' : ` (${severity})`}.`)
}

export function personAskedLine(decision: string | null, why: string | null): NarrationLine {
  const code = codeOf(decision) ?? codeOf(why)
  if (code === null) return line('waiting', 'Waiting for a person.')
  return line('waiting', `Waiting for a person: ${DECISION_WORDS[code] ?? code}.`)
}

export function personAnsweredLine(answer: string | null): NarrationLine {
  return line('information', `A person answered${answer === null ? '' : `: ${answer}`}.`)
}

function outside(action: string | null, target: string | null): string {
  return [action, target].filter((part) => part !== null).join(' ') || 'an outside action'
}

export function forgeValidatedLine(action: string | null, target: string | null): NarrationLine {
  return line('information', `Checked a forge write: ${outside(action, target)}.`)
}

export function forgeRefusedLine(action: string | null, target: string | null, why: string | null): NarrationLine {
  return line('blocked', `A forge write was refused: ${outside(action, target)}${why === null ? '' : ` (${why})`}.`)
}

export function forgeWrittenLine(action: string | null, target: string | null): NarrationLine {
  return line('done', `Wrote to the forge: ${outside(action, target)}.`)
}

export function actionVerifiedLine(action: string | null, target: string | null, result: string | null): NarrationLine {
  const what = outside(action, target)
  if (result === 'success') return line('done', `Verified: ${what}.`)
  if (result === 'failure') return line('failed', `Verification failed: ${what}.`)
  return line('information', `Could not be sure of: ${what}.`)
}

export function commandCompletedLine(
  action: string | null,
  target: string | null,
  result: string | null
): NarrationLine {
  const what = outside(action, target)
  if (result === 'ok') return line('done', `Command finished: ${what}.`)
  if (result === 'error') return line('failed', `Command failed: ${what}.`)
  if (result === 'timeout') return line('failed', `Command timed out: ${what}.`)
  return line('information', `Command ended${result === null ? '' : ` (${result})`}: ${what}.`)
}

export function findingJudgedLine(aspect: string | null, value: string | null): NarrationLine {
  const said = [aspect, value].filter((part) => part !== null).join(': ')
  return line('information', `A person judged a finding${said === '' ? '' : ` (${said})`}.`)
}

export function proposalStoredLine(id: string | null): NarrationLine {
  return line('information', `Proposal${id === null ? '' : ` ${id}`} was stored.`)
}

export function proposalDecidedLine(id: string | null, decision: string | null): NarrationLine {
  return line('information', `Proposal${id === null ? '' : ` ${id}`} was ${decision ?? 'decided'}.`)
}

export function adviceAskedLine(): NarrationLine {
  return line('working', 'The Advisor was asked about a pause.')
}

export function adviceNotAskedLine(reason: string | null): NarrationLine {
  return line('information', `The Advisor was not asked about a pause${reason === null ? '' : ` (${reason})`}.`)
}

const ADVICE_ANSWER_WORDS: Record<string, string> = {
  ruling: 'The Advisor proposed a ruling',
  person: 'The Advisor left the pause to a person',
  refused: 'The Advisor refused to answer',
  no_answer: 'The Advisor gave no answer'
}

export function adviceAnsweredLine(outcome: string | null, reason: string | null): NarrationLine {
  const words = ADVICE_ANSWER_WORDS[outcome ?? ''] ?? 'The Advisor answered'
  return line('information', `${words}${reason === null ? '' : ` (${reason})`}.`)
}

const ADVICE_CHECK_WORDS: Record<string, string> = {
  holds: "The Advisor's answer was checked and holds",
  wrong: "The Advisor's answer was checked and is wrong",
  not_proven: "The Advisor's answer was checked and is not proven",
  unchecked: "The Advisor's answer was left unchecked"
}

export function adviceCheckedLine(outcome: string | null, reason: string | null): NarrationLine {
  const words = ADVICE_CHECK_WORDS[outcome ?? ''] ?? "The Advisor's answer went to its check"
  return line('information', `${words}${reason === null ? '' : ` (${reason})`}.`)
}

const ADVICE_DECISION_WORDS: Record<string, string> = {
  posted: "The Advisor's advice was posted as the ruling",
  posted_changed: "The Advisor's advice was changed and posted as the ruling",
  other_ruling: "Another ruling was posted instead of the Advisor's advice",
  accepted: "The Advisor's advice was accepted",
  dismissed: "The Advisor's advice was dismissed"
}

export function adviceDecidedLine(decision: string | null): NarrationLine {
  return line('information', `${ADVICE_DECISION_WORDS[decision ?? ''] ?? "The Advisor's advice was decided"}.`)
}

export function batchTransitionLine(
  kind: NarrationKind,
  transition: string,
  taskNumber?: string | null,
  detail?: string | null
): NarrationLine {
  const subject = taskNumber === undefined ? 'Batch' : taskNumber === null ? 'Batch task' : `Batch task ${taskNumber}`
  return line(kind, `${subject} ${transition}${detail ? ` (${detail})` : ''}.`)
}

export function customEventLine(name: string): NarrationLine {
  return line('information', `Event ${name} was recorded.`)
}

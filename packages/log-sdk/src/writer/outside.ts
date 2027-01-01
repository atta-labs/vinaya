import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '../contract/catalogue.js'
import { LOG_RULING_KINDS, type LogRulingKind } from '../contract/vocabulary.js'
import { type Attrs, emitEvent, emitWholeEvent, redactedJson, runSpanRef, type WriterCore } from './attributes.js'

/** A forge write: what was written and where. */
export type ForgeWrite = { action: string; target: string }
/** A refused forge write, and why as a short code. */
export type ForgeRefusal = ForgeWrite & { why: string }
/** One outside action, checked after the fact. */
export type ActionVerified = {
  action: string
  target: string
  result: 'success' | 'failure' | 'uncertain'
  errorType?: string
}
/** A command that finished. */
export type CommandCompleted = {
  action: string
  target?: string
  result: 'ok' | 'error' | 'refused' | 'timeout' | 'cancelled' | 'unavailable'
  errorType?: string
}

/** A person's judgement of one finding: whether it is valid, or the state it is in. */
export type FindingJudged = {
  kind: string
  key: string
  judged: 'valid' | 'state'
  value: string
  /** The Issue number of the task linked to the finding. */
  issue?: number
  proposalId?: string
  /** Who judged. */
  name: string
  reason: string
}
/** A proposal as its file holds it; its `decisions` are left out of the record. */
export type ProposalStored = { proposal: { readonly id: string; readonly [field: string]: unknown } }
/** One decision on a stored proposal. */
export type ProposalDecided = { proposalId: string; decision: string; name: string; reason: string; date: string }

/** How the Advisor's answer to one pause ended. */
export const ADVICE_ANSWER_OUTCOMES = ['ruling', 'person', 'refused', 'no_answer'] as const
/** What the check of an answer found. */
export const ADVICE_CHECK_OUTCOMES = ['holds', 'wrong', 'not_proven', 'unchecked'] as const
/** What was done with an advice. */
export const ADVICE_DECISIONS = ['posted', 'posted_changed', 'other_ruling', 'accepted', 'dismissed'] as const

/** The pause a record of the Advisor is about: the task's Issue, the round and the key of the pause's question. */
export type AdvicePause = { issue: number; round: number; key: string }
/** One advice on a pause, by its id. */
export type AdviceAsked = AdvicePause & { adviceId: string }
/** A pause the Advisor was not asked about; `reason` is a short code. */
export type AdviceNotAsked = AdvicePause & { reason?: string }
/** What one turn of the Advisor ran on and cost. A figure that is not known is left out, never given as zero. */
export type AdviceTurn = {
  agent?: string
  model?: string
  /** A short code: lower-case words joined by `_`. */
  reason?: string
  durationMs?: number
  inputTokens?: number
  outputTokens?: number
  cacheReadInputTokens?: number
}
export type AdviceAnswered = AdviceAsked & AdviceTurn & { outcome?: (typeof ADVICE_ANSWER_OUTCOMES)[number] }
export type AdviceChecked = AdviceAsked & AdviceTurn & { outcome?: (typeof ADVICE_CHECK_OUTCOMES)[number] }
export type AdviceDecided = AdviceAsked & {
  decision: (typeof ADVICE_DECISIONS)[number]
  /** Who decided. */
  by: string
  /** The kind of the ruling posted; kept only for a decision that posted one. */
  rulingKind?: LogRulingKind
}

export function forgeValidated(core: WriterCore, d: ForgeWrite): void {
  emitEvent(core, E.forgeValidated, { [A.action]: d.action, [A.target]: d.target }, runSpanRef(core))
}

export function forgeRefused(core: WriterCore, d: ForgeRefusal): void {
  emitEvent(core, E.forgeRefused, { [A.action]: d.action, [A.target]: d.target, [A.reason]: d.why }, runSpanRef(core))
}

export function forgeWritten(core: WriterCore, d: ForgeWrite): void {
  emitEvent(core, E.forgeWritten, { [A.action]: d.action, [A.target]: d.target }, runSpanRef(core))
}

export function actionVerified(core: WriterCore, d: ActionVerified): void {
  emitEvent(
    core,
    E.actionVerified,
    { [A.action]: d.action, [A.target]: d.target, [A.result]: d.result, [A.errorType]: d.errorType },
    runSpanRef(core)
  )
}

export function commandCompleted(core: WriterCore, d: CommandCompleted): void {
  emitEvent(
    core,
    E.commandCompleted,
    { [A.action]: d.action, [A.target]: d.target, [A.result]: d.result, [A.errorType]: d.errorType },
    runSpanRef(core)
  )
}

/** The fields a caller must give as text: a command line's JSON may lack one. */
function requireTexts(record: string, fields: Readonly<Record<string, unknown>>): void {
  for (const [field, value] of Object.entries(fields)) {
    if (typeof value !== 'string' || value === '') throw new Error(`${record} needs ${field} as a text`)
  }
}

export function findingJudged(core: WriterCore, d: FindingJudged): string | undefined {
  requireTexts('a judgement', { kind: d.kind, key: d.key, value: d.value, name: d.name, reason: d.reason })
  if (d.judged !== 'valid' && d.judged !== 'state') throw new Error('a judgement is of valid or of state')
  return emitWholeEvent(
    core,
    E.findingJudged,
    {
      [A.findingKind]: d.kind,
      [A.findingKey]: d.key,
      [A.findingAspect]: d.judged,
      [A.findingValue]: d.value,
      [A.findingIssue]: d.issue,
      [A.proposalId]: d.proposalId,
      [A.actor]: d.name,
      [A.reason]: d.reason
    },
    runSpanRef(core)
  )
}

export function proposalStored(core: WriterCore, d: ProposalStored): string | undefined {
  const { decisions: _decisions, ...proposal } = d.proposal
  requireTexts('a stored proposal', { id: proposal.id })
  return emitWholeEvent(
    core,
    E.proposalStored,
    { [A.proposalId]: proposal.id, [A.proposalContent]: redactedJson(core, proposal) },
    runSpanRef(core)
  )
}

export function proposalDecided(core: WriterCore, d: ProposalDecided): string | undefined {
  const { proposalId, decision, name, reason, date } = d
  requireTexts('a decision', { proposalId, decision, name, reason, date })
  return emitWholeEvent(
    core,
    E.proposalDecided,
    {
      [A.proposalId]: proposalId,
      [A.proposalDecision]: decision,
      [A.actor]: name,
      [A.reason]: reason,
      [A.proposalDate]: date
    },
    runSpanRef(core)
  )
}

const REASON_CODE = /^[a-z]+(?:_[a-z]+)*$/
const REASON_CODE_MAX_LENGTH = 64

/** The decisions that posted a ruling, so the only ones with a ruling kind. */
const POSTED: readonly string[] = ['posted', 'posted_changed', 'other_ruling']

/** The fields every record of the Advisor holds. A record that lacks one, the task first of all, is not written. */
function advicePause(d: AdvicePause): Attrs {
  if (!Number.isInteger(d.issue) || d.issue < 1) throw new Error('a record of the Advisor needs issue as a task')
  if (!Number.isInteger(d.round) || d.round < 0) throw new Error('a record of the Advisor needs round as a number')
  requireTexts('a record of the Advisor', { key: d.key })
  return { [A.adviceIssue]: d.issue, [A.roundNumber]: d.round, [A.questionKey]: d.key }
}

function advice(d: AdviceAsked): Attrs {
  requireTexts('a record of the Advisor', { adviceId: d.adviceId })
  return { ...advicePause(d), [A.adviceId]: d.adviceId }
}

function adviceReason(reason: unknown): string | undefined {
  if (reason === undefined || reason === null) return undefined
  if (typeof reason !== 'string' || reason.length > REASON_CODE_MAX_LENGTH || !REASON_CODE.test(reason)) {
    throw new Error('a reason of the Advisor is a short code of lower-case words joined by _')
  }
  return reason
}

function adviceOutcome(outcome: unknown, allowed: readonly string[]): string | undefined {
  if (outcome === undefined || outcome === null) return undefined
  if (typeof outcome !== 'string' || !allowed.includes(outcome)) {
    throw new Error(`an outcome of the Advisor is one of ${allowed.join(', ')}`)
  }
  return outcome
}

/** Only a known value is written: a name that is a text, a figure that is a number of zero or more. */
const knownName = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined
const knownFigure = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined

function adviceTurn(d: AdviceAnswered | AdviceChecked, outcomes: readonly string[]): Attrs {
  return {
    ...advice(d),
    [A.codingAgent]: knownName(d.agent),
    [A.requestModel]: knownName(d.model),
    [A.adviceOutcome]: adviceOutcome(d.outcome, outcomes),
    [A.reason]: adviceReason(d.reason),
    [A.adviceDurationMs]: knownFigure(d.durationMs),
    [A.adviceInputTokens]: knownFigure(d.inputTokens),
    [A.adviceOutputTokens]: knownFigure(d.outputTokens),
    [A.adviceCacheReadInputTokens]: knownFigure(d.cacheReadInputTokens)
  }
}

export function adviceAsked(core: WriterCore, d: AdviceAsked): void {
  emitEvent(core, E.adviceAsked, advice(d), runSpanRef(core))
}

export function adviceNotAsked(core: WriterCore, d: AdviceNotAsked): void {
  emitEvent(core, E.adviceNotAsked, { ...advicePause(d), [A.reason]: adviceReason(d.reason) }, runSpanRef(core))
}

export function adviceAnswered(core: WriterCore, d: AdviceAnswered): void {
  emitEvent(core, E.adviceAnswered, adviceTurn(d, ADVICE_ANSWER_OUTCOMES), runSpanRef(core))
}

export function adviceChecked(core: WriterCore, d: AdviceChecked): void {
  emitEvent(core, E.adviceChecked, adviceTurn(d, ADVICE_CHECK_OUTCOMES), runSpanRef(core))
}

export function adviceDecided(core: WriterCore, d: AdviceDecided): void {
  const attrs = advice(d)
  requireTexts('a decision on an advice', { by: d.by })
  if (!(ADVICE_DECISIONS as readonly string[]).includes(d.decision)) {
    throw new Error(`a decision on an advice is one of ${ADVICE_DECISIONS.join(', ')}`)
  }
  const kind =
    POSTED.includes(d.decision) && (LOG_RULING_KINDS as readonly unknown[]).includes(d.rulingKind)
      ? d.rulingKind
      : undefined
  emitEvent(
    core,
    E.adviceDecided,
    { ...attrs, [A.adviceDecision]: d.decision, [A.actor]: d.by, [A.rulingKind]: kind },
    runSpanRef(core)
  )
}

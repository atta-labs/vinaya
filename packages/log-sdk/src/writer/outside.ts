import { ATTRIBUTE_NAMES as A, EVENT_NAMES as E } from '../contract/catalogue.js'
import { emitEvent, emitWholeEvent, redactedJson, runSpanRef, type WriterCore } from './attributes.js'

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

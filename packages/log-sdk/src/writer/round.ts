import type { TimeInput } from '@opentelemetry/api'
import {
  ATTRIBUTE_NAMES as A,
  EVENT_NAMES as E,
  type SendBackTest,
  sendBackAttributes,
  SPAN_NAMES as S,
  spanName
} from '../contract/catalogue.js'
import type { SpanParent } from '../contract/ids.js'
import type { OtelRecord } from '../reader/records.js'
import { SEND_BACK_CAUSES, type SendBackCause } from '../contract/vocabulary.js'
import { emitEvent, endSpan, runSpanRef, startSpan, type WriterCore, wholeSpan } from './attributes.js'
import { endFromCopy } from './carried.js'
import type { EndOptions } from './run.js'

export type StartRound = {
  number: number
  startingCommit?: string
  spanId?: string
  key?: string
  startTime?: TimeInput
}

export type EndRound = EndOptions & {
  filesChanged?: number
  linesAdded?: number
  linesRemoved?: number
  outcome?: string
}

export type PhaseEnded = {
  /** developer, local checks, review, push, CI or other */
  phase: string
  step?: string
  startTime?: TimeInput
  endTime?: TimeInput
  errorType?: string
}

export type SentBack = {
  /** The round that was sent back, never the one it opens. */
  round: number
  /** One of the send-back causes; any other value reads `unknown`. */
  cause: SendBackCause
  /** The failing test files that blocked the round; past ten they are only counted. */
  tests?: readonly SendBackTest[]
  testsOmitted?: number
}

/**
 * Why a round was sent back, as one event under the open round, else under the run: a round that was approved has
 * already ended when a later step sends it back.
 */
export function sentBack(core: WriterCore, detail: SentBack): void {
  const cause = (SEND_BACK_CAUSES as readonly string[]).includes(detail.cause) ? detail.cause : 'unknown'
  emitEvent(
    core,
    E.roundSentBack,
    { [A.roundNumber]: detail.round, ...sendBackAttributes({ ...detail, cause }) },
    core.current.round ?? runSpanRef(core)
  )
}

/** A round is a `vinaya.round {n}` span under the run. */
export function started(core: WriterCore, options: StartRound): SpanParent {
  core.moment.round = options.number
  const ref = startSpan(core, {
    name: spanName(S.round, options.number),
    startedEvent: E.roundStarted,
    attrs: { [A.roundNumber]: options.number, [A.roundStartCommit]: options.startingCommit },
    parent: runSpanRef(core),
    spanId: options.spanId,
    key: options.key,
    startTime: options.startTime
  })
  core.current.round = ref
  return ref
}

export function ended(core: WriterCore, options: EndRound = {}): void {
  const ref = core.current.round
  const attrs = {
    [A.roundFilesChanged]: options.filesChanged,
    [A.roundLinesAdded]: options.linesAdded,
    [A.roundLinesRemoved]: options.linesRemoved,
    [A.roundOutcome]: options.outcome
  }
  if (ref !== undefined && (!core.enabled || core.open.has(ref.spanId))) {
    endSpan(core, ref, attrs, options.endTime, options.errorType)
    return
  }
  if (!core.enabled) throw new Error('no round is open')
  // Another process started this round: the span is written whole, from the start in the local copy.
  endFromCopy(core, {
    event: E.roundStarted,
    base: S.round,
    suffix: A.roundNumber,
    ...(ref === undefined ? {} : { accept: (r: OtelRecord) => r.spanId === ref.spanId }),
    parent: runSpanRef(core),
    attrs,
    endTime: options.endTime,
    errorType: options.errorType
  })
  // The round is written; a second end must not find it open again.
  delete core.current.round
  delete core.moment.round
}

/** A phase is a `vinaya.phase {phase}` span under the open round, else under the run, written when it ends. */
export function phaseEnded(core: WriterCore, options: PhaseEnded): void {
  wholeSpan(
    core,
    spanName(S.phase, options.phase),
    core.current.round ?? runSpanRef(core),
    { [A.phaseName]: options.phase, [A.phaseStep]: options.step },
    options
  )
}

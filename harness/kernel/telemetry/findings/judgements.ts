/**
 * What the judgement records of one finding say (`harness/kernel/telemetry/findings.md`): whether it is real or
 * noise, whether it is dismissed and which tasks are linked to it. A pure function of the records: no I/O, no clock,
 * and nothing imported from Node.
 */

import type { FindingRecord, FindingRef, JudgementFact } from '../statistics/store'

/** The values of a judgement of `valid`. */
export const VALID_VALUES = ['real', 'noise'] as const
export type ValidValue = (typeof VALID_VALUES)[number]

/** The values of a judgement of `state`. */
export const STATE_VALUES = ['planned', 'dismissed', 'reopened'] as const
export type StateValue = (typeof STATE_VALUES)[number]

/** One task linked to a finding: its Issue number and, when one was given, the proposal whose cause it repairs. */
export type TaskLink = { readonly issue: number; readonly proposalId: string | null }

export type FindingJudgements = {
  /** The newest mark of `valid`; `null` when nobody judged it. */
  readonly valid: JudgementFact | null
  /** The newest record of `state`; `null` when there is none. */
  readonly state: JudgementFact | null
  /** Whether the newest record of `state` dismisses the finding. */
  readonly dismissed: boolean
  /** The tasks linked since the last reopen, each pair of Issue and proposal once, in the order first linked. */
  readonly links: readonly TaskLink[]
}

/** The order that says which record is newer: its time, then its event id compared as text. */
const byTimeThenEventId = (a: JudgementFact, b: JudgementFact): number =>
  Date.parse(a.at) - Date.parse(b.at) || (a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0)

/** What the judgements among `records` say about `finding`; the records may come in any order. */
export function judgementsOf(records: readonly FindingRecord[], finding: FindingRef): FindingJudgements {
  const judgements = records
    .filter(
      (r): r is JudgementFact =>
        r.record === 'judgement' && r.finding.kind === finding.kind && r.finding.key === finding.key
    )
    .sort(byTimeThenEventId)
  let valid: JudgementFact | null = null
  let state: JudgementFact | null = null
  const links = new Map<string, TaskLink>()
  for (const record of judgements) {
    if (record.judged === 'valid') {
      valid = record
      continue
    }
    state = record
    if (record.value === 'reopened') links.clear()
    else if (record.value === 'planned' && record.issue !== null) {
      const { issue, proposalId } = record
      links.set(`${issue} ${proposalId ?? ''}`, { issue, proposalId })
    }
  }
  return { valid, state, dismissed: state?.value === 'dismissed', links: [...links.values()] }
}

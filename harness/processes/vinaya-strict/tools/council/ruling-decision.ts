/**
 * What a ruling a person posted did with the Advisor's answer (`council.md`). It is worked out before the post, from
 * the held pause and the kept outcome of this computer, and written to the Log after it. It reads files only: it asks
 * the code host nothing.
 */

import { realpathSync } from 'node:fs'
import type { AdviceDecidedRecord } from '@harness/kernel/log/outside-log'
import { escalationPrOf, readPauseState } from '../../loops/dev-review/driver/pause-resume'
import { type AdviceLog, type AdviceQuestion, recordAdviceDecided } from './advice-log'
import { type KeptAdvice, listAdvice, readKeptAdvice, rulingFilePath } from './advise'

/** One ruling about to be posted: where, from which file and with what text. */
export interface RulingPost {
  target: 'pr' | 'issue'
  number: number
  file: string
  text: string
}

export interface PendingRulingDecision {
  question: AdviceQuestion
  adviceId: string
  decision: 'posted' | 'posted_changed' | 'other_ruling'
}

/** The kept outcome of the question the task's pause holds, when that pause reads its ruling where `post` goes. */
function answeredBy(runtimeDir: string, task: number, post: RulingPost): KeptAdvice | null {
  try {
    const pause = readPauseState(runtimeDir, task)
    if (pause === null || pause.task !== task) return null
    const pr = escalationPrOf(pause)
    if (post.target === 'issue' ? pr !== null : pr !== post.number) return null
    return readKeptAdvice(runtimeDir, pause)
  } catch {
    return null
  }
}

const samePath = (a: string, b: string): boolean => {
  try {
    return realpathSync(a) === realpathSync(b)
  } catch {
    return false
  }
}

function decisionOf(runtimeDir: string, kept: KeptAdvice, post: RulingPost): PendingRulingDecision['decision'] {
  const { outcome } = kept.record
  if (outcome?.kind !== 'ruling') return 'other_ruling'
  // The prepared file ends with a line break.
  if (post.text.trim() === outcome.ruling.trim()) return 'posted'
  return samePath(post.file, rulingFilePath(runtimeDir, kept.id)) ? 'posted_changed' : 'other_ruling'
}

/**
 * The record this post will leave, or `null` when it answers no question with a kept outcome. A pull request names no
 * task, so its task is the one whose kept outcome answers a pause that reads its ruling there; two that fit give none.
 */
export function pendingRulingDecision(runtimeDir: string, post: RulingPost): PendingRulingDecision | null {
  const tasks =
    post.target === 'issue' ? [post.number] : [...new Set(listAdvice(runtimeDir).outcomes.map((o) => o.record.task))]
  const fitting = tasks.flatMap((task) => answeredBy(runtimeDir, task, post) ?? [])
  const [kept, ...others] = fitting
  if (kept === undefined || others.length > 0) return null
  const { task, round, escalationId } = kept.record
  return {
    question: { task, round, escalationId },
    adviceId: kept.id,
    decision: decisionOf(runtimeDir, kept, post)
  }
}

/** Writes the decision of a ruling that was posted. */
export function recordRulingDecided(
  log: AdviceLog,
  pending: PendingRulingDecision,
  posted: Required<Pick<AdviceDecidedRecord, 'rulingKind' | 'by'>>
): void {
  recordAdviceDecided(log, pending.question, pending.adviceId, { decision: pending.decision, ...posted })
}

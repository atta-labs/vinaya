/**
 * What a ruling a person posted did with the Advisor's answer (`council.md`). It is worked out before the post, from
 * the held pause and the kept outcome of this computer, and written to the Log after it. It reads files only: it asks
 * the code host nothing.
 */

import { realpathSync } from 'node:fs'
import { resolveRepo } from '@harness/kernel/adapters/code-host/github/resolve-repo'
import type { AdviceDecidedRecord } from '@harness/kernel/log/outside-log'
import { runtimeDirForRepoAsync } from '@harness/kernel/run-paths.js'
import { escalationPrOf, readPauseState } from '../../loops/dev-review/driver/pause-resume'
import { type AdviceLog, type AdviceQuestion, liveAdviceLog, recordAdviceDecided } from './advice-log'
import { type KeptAdvice, listAdvice, readKeptAdvice, rulingFilePath } from './advise'

/** One ruling about to be posted: where, from which file and with what text. */
export interface RulingPost {
  target: 'pr' | 'issue'
  number: number
  file: string
  text: string
}

interface PendingRulingDecision {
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
function pendingRulingDecision(runtimeDir: string, post: RulingPost): PendingRulingDecision | null {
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
function recordRulingDecided(
  log: AdviceLog,
  pending: PendingRulingDecision,
  posted: Required<Pick<AdviceDecidedRecord, 'rulingKind' | 'by'>>
): void {
  recordAdviceDecided(log, pending.question, pending.adviceId, { decision: pending.decision, ...posted })
}

/** What the poster of a ruling holds after the post: who posted it and its kind go to the Log. */
export type RulingRecorder = (posted: Required<Pick<AdviceDecidedRecord, 'rulingKind' | 'by'>>) => void

/**
 * Called before a ruling is posted; what it returns is called after. Neither refuses, fails or prints: a post that
 * answers no kept outcome, or whose files cannot be read, records nothing.
 */
export async function prepareRulingRecord(post: RulingPost, log: AdviceLog = liveAdviceLog): Promise<RulingRecorder> {
  let pending: PendingRulingDecision | null = null
  try {
    pending = pendingRulingDecision(await runtimeDirForRepoAsync(await resolveRepo(undefined, { quiet: true })), post)
  } catch {
    // A record is never a reason to refuse or change a ruling.
  }
  return (posted) => {
    if (pending !== null) recordRulingDecided(log, pending, posted)
  }
}

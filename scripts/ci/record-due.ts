#!/usr/bin/env bun
/**
 * Whether a push to the default branch records what its tests read: every third merge does.
 *
 * A merge is one commit on the first-parent line of the default branch, squashed or not. The merges are counted at the
 * commit before the push and at the pushed commit, and the push records when the whole-number third of the two counts
 * differs, so a push of several merges records once when one of them reaches a multiple of three. The answer comes from
 * the history alone — no forge call, no clock — so two pushes at the same time cannot both skip.
 *
 * Whenever it cannot be decided, the push records: an absent, all-zero or unknown earlier commit, a shallow clone, or a
 * history git cannot read. The program ends with zero in every one of those cases.
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

/** A push records when the count of merges reaches a multiple of this. */
const MERGES_PER_RECORD = 3

type Decision = { due: boolean; reason: string }

function git(args: string[]): string {
  const run = spawnSync('git', args, { encoding: 'utf8' })
  if (run.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(run.stderr ?? '').trim()}`)
  return run.stdout.trim()
}

/** The commits on the first-parent line that ends at `sha`. */
function mergeCount(sha: string): number {
  const count = Number(git(['rev-list', '--first-parent', '--count', `${sha}^{commit}`, '--']))
  if (!Number.isInteger(count) || count < 1) throw new Error(`no commit count for ${sha}`)
  return count
}

function recordDue(before: string, after: string): Decision {
  if (!/^[0-9a-f]{40,64}$/.test(before) || /^0+$/.test(before))
    return { due: true, reason: 'the push names no earlier commit' }
  // A shallow clone counts only the commits it holds.
  if (git(['rev-parse', '--is-shallow-repository']) !== 'false')
    return { due: true, reason: 'the clone does not hold the whole history' }
  const earlier = mergeCount(before)
  const now = mergeCount(after)
  const third = (count: number) => Math.floor(count / MERGES_PER_RECORD)
  return { due: third(earlier) !== third(now), reason: `merges went from ${earlier} to ${now}` }
}

const { values } = parseArgs({
  options: { before: { type: 'string' }, after: { type: 'string' }, 'github-output': { type: 'string' } }
})
let decision: Decision
try {
  decision = recordDue(values.before ?? '', values.after ?? '')
} catch (error) {
  decision = { due: true, reason: error instanceof Error ? error.message : String(error) }
}
console.log(`This push ${decision.due ? 'records' : 'does not record'} its test reads: ${decision.reason}.`)
if (values['github-output']) appendFileSync(values['github-output'], `record_due=${decision.due}\n`)

/**
 * `vibeAutoMerge`: after a ship's reviews, waits for the checks of the pushed commit and merges the pull request
 * through the batch's own merge step (`stepMerge`), so every hold of a loop task in factory mode holds here. This
 * module decides nothing about mergeability: it only says how long to go on asking, and why it stopped.
 */

import type { SwitchReading } from '@harness/workflow/integration/config/compose.js'
import {
  describeMergeOutcome,
  describePersonalWait,
  describeRiskyWait,
  type MergeStepDeps,
  type MergeStepOutcome,
  RED_CHECKS_WORK,
  stepMerge
} from './batch-merge.js'
import { describeHostPause } from './host-pause.js'
import { MERGE_WAIT_LIMIT_MS } from './merge-wait-notice.js'

export const VIBE_MERGE_POLL_MS = 30_000
export const VIBE_MERGE_WAIT_BOUND_MS = 60 * 60_000

/** How many readings in a row a red answer or a refused merge must stand: one may be a check about to start again. */
const RED_READINGS = 2
const REFUSED_MERGES = 3

export type VibeMergeDeps = {
  /** `vibeAutoMerge` from the default branch's configuration, as it counts on this computer. Throws when unread. */
  autoMergeSetting: () => SwitchReading
  /** The merge step's own dependencies, reading `vibeAutoMerge` in the place of factory mode. */
  mergeStepDeps: () => MergeStepDeps
  pullRequestOf: (branch: string) => Promise<{ state: 'open' | 'closed' | 'merged'; head: string } | null>
  /** The base branch the pull request conflicts with at `head`, or `null`. */
  conflictsWith: (pr: number, head: string) => string | null
  sleep: (ms: number) => Promise<void>
  /** The present time, in milliseconds. */
  now?: () => number
  out: (line: string) => void
}

export type VibeMergeInput = {
  pr: number
  url: string
  issue: number
  /** The shipped commit: the only one this merges. */
  head: string
  branch: string
  /** Whether both reviews of `head` are posted; a refused or failed review never merges. */
  reviewed: boolean
  /** The command that tries again. */
  resume: string
}

export type VibeMergeResult = { merged: boolean; line: string }

/** Whether the team turned `vibeAutoMerge` on, whatever the personal file says; off when it cannot be read. */
export function vibeAutoMergeDeclared(deps: Pick<VibeMergeDeps, 'autoMergeSetting'>): boolean {
  try {
    const setting = deps.autoMergeSetting()
    return setting.on || setting.personal !== undefined
  } catch {
    return false
  }
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Merges the shipped pull request when `vibeAutoMerge` is on and the merge step says so. `null` when it is off, so
 * the ship says and does what it does without the key. Never throws: a failure is a line saying nothing was merged.
 */
export async function autoMergeShipped(deps: VibeMergeDeps, input: VibeMergeInput): Promise<VibeMergeResult | null> {
  const held = (why: string): VibeMergeResult => ({ merged: false, line: `Not merged: ${why}` })
  let setting: SwitchReading
  try {
    setting = deps.autoMergeSetting()
  } catch (error) {
    return held(`vibeAutoMerge could not be read from the default branch's configuration (${message(error)}).`)
  }
  if (!setting.on) return setting.personal === undefined ? null : held(`${describePersonalWait(setting.personal)}.`)
  if (!input.reviewed) return held(`no approving reviews of ${input.head} are posted.`)
  try {
    return await waitAndMerge(deps, input)
  } catch (error) {
    return held(`the merge step failed (${message(error)}). To try again, run \`${input.resume}\`.`)
  }
}

async function waitAndMerge(deps: VibeMergeDeps, input: VibeMergeInput): Promise<VibeMergeResult> {
  const { pr, url, issue, head, branch, resume } = input
  const base = deps.mergeStepDeps()
  const notice = base.notice
  const steps: MergeStepDeps = {
    ...base,
    // Only the shipped commit is ever judged and named to the merge, whatever the branch holds by now.
    readPublishedHead: () => head,
    // The request to the person a listed part names is the loop's; its other comment speaks of a loop that goes on.
    ...(notice
      ? {
          notice: (seen) =>
            seen.outcome.kind === 'ready_to_merge' && seen.outcome.riskyTouches ? notice(seen) : undefined
        }
      : {})
  }
  const held = (why: string): VibeMergeResult => ({
    merged: false,
    line: `Not merged: ${why} To try again, run \`${resume}\`.`
  })
  deps.out(`vibeAutoMerge is on: waiting for the checks on ${head}, then merging ${url}.`)

  const now = deps.now ?? Date.now
  const started = now()
  let slept = 0
  let stalled = 0
  let red = 0
  let refused = 0
  let said = ''
  for (;;) {
    const pause = steps.hostPause?.() ?? null
    if (pause !== null) return held(`${describeHostPause(pause)}.`)
    const pull = await deps.pullRequestOf(branch).catch(() => null)
    if (pull !== null) {
      if (pull.head !== head) return held(`the pull request now carries ${pull.head}, not the shipped ${head}.`)
      if (pull.state === 'merged') return { merged: true, line: `Merged ${url} at ${head}.` }
      if (pull.state === 'closed') return held('the pull request is closed.')
    }
    const conflicting = deps.conflictsWith(pr, head)
    if (conflicting !== null) return held(`the pull request conflicts with \`${conflicting}\`.`)

    const outcome: MergeStepOutcome = await stepMerge(steps, 'vibe', { id: String(issue), issue }, pr, branch)
    refused = outcome.kind === 'refused' ? refused + 1 : 0
    const isRed =
      outcome.kind === 'waiting' && outcome.work?.kind === 'left' && outcome.work.reason.startsWith(RED_CHECKS_WORK)
    red = isRed ? red + 1 : 0
    // Nothing on the head is still to finish or to settle, and it still does not merge.
    const settled = outcome.kind === 'waiting' && outcome.notice && !outcome.notice.unfinished
    stalled = settled && !outcome.notice?.unsettled ? stalled + VIBE_MERGE_POLL_MS : 0

    if (outcome.kind === 'merged') return { merged: true, line: `Merged ${url}: ${describeMergeOutcome(outcome)}.` }
    if (outcome.kind === 'never') return held(`${outcome.reason}.`)
    if (outcome.kind === 'ready_to_merge') {
      if (outcome.riskyTouches)
        return { merged: false, line: `Not merged: ${describeRiskyWait(outcome.riskyTouches)}.` }
      if (outcome.personalHold !== undefined) return held(`${describePersonalWait(outcome.personalHold)}.`)
      // Otherwise the step's read of the setting failed or it was turned off: read it again to tell which.
      let stillOn = true
      try {
        stillOn = deps.autoMergeSetting().on
      } catch {}
      if (!stillOn) return held("vibeAutoMerge is no longer on in the default branch's configuration.")
    }
    if (red >= RED_READINGS || stalled >= MERGE_WAIT_LIMIT_MS || refused >= REFUSED_MERGES) {
      return held(`${describeMergeOutcome(outcome)}.`)
    }
    // The reads take their own time, so the clock bounds the wait; the sleeps still do where a test's clock stands.
    if (Math.max(slept, now() - started) >= VIBE_MERGE_WAIT_BOUND_MS) {
      return held(`timed out after ${VIBE_MERGE_WAIT_BOUND_MS / 60_000} minutes: ${describeMergeOutcome(outcome)}.`)
    }
    const state = describeMergeOutcome(outcome)
    if (state !== said) deps.out(`Waiting: ${state}`)
    said = state
    await deps.sleep(VIBE_MERGE_POLL_MS)
    slept += VIBE_MERGE_POLL_MS
  }
}

import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import type { BatchScope } from '@harness/kernel/run-paths'
import type { TrustAnchorFetcher } from '@harness/kernel/config/loader/config-loader.js'
import {
  loadTrustAnchorConfig,
  resolveFactoryMode,
  resolveReleaseActor,
  resolveTrustedPrincipals
} from '@harness/workflow/integration/config/compose'
import {
  CHANGESET_RELEASE_BRANCH,
  isChangesetsReleasePr,
  newestVerdictBodies
} from '@harness/workflow/tools/review-gate'
import { recordForgeWritten } from '@harness/workflow/tools/task-contract/forge/forge-write'
import { parseRulingMarker } from '@harness/workflow/tools/task-contract/ruling-ordinal'
import { isPrincipal } from '@harness/workflow/tools/task-contract/waiver-label'
import { unconsumedSendBackOf } from '../review-gate-input'
import { markerComments } from '../standalone/dev-review-loop/developer-dispatch.js'
import type { BatchTask } from './batch-record'
import type { RestWorkflowRun } from '../standalone/dev-review-loop/gate-reading.js'
import { type PrComment, readTaskPrFacts, type TaskPrFacts } from './pr-facts'

/**
 * The batch's merge step: whether a published task's pull request may be merged now, and the merge itself.
 *
 * The decision is a pure function of one reading of the pull request. The step around it reads factory mode
 * from the default branch's configuration, reads the pull request, decides, and merges only when factory mode
 * is on and every condition holds. A reading that cannot be made or a state that is not yet settled is a wait
 * for the next tick, never a merge.
 */

/** What one read of a task's pull request says. */
export type MergeReading = {
  number: number
  /** The pull request's head branch. */
  branch: string
  author: string | null
  /** The head the forge's pull request view reports; it can lag a push. */
  head: string | null
  /** The forge's mergeable word: `MERGEABLE`, `CONFLICTING` or `UNKNOWN`. */
  mergeable: string
  /** The forge's merge state word: `CLEAN`, `DIRTY`, `BLOCKED`, `UNSTABLE`, `BEHIND`, `HAS_HOOKS` or `UNKNOWN`. */
  mergeState: string
  /** The checks and the newest verdicts, each bound to `head`. */
  facts: TaskPrFacts
  /** A Principal send-back ruling the posted approvals do not yet bind. */
  unconsumedSendBack: boolean
  /** A Principal ruling of any kind posted after the newest approval of either review role. */
  rulingAfterPublication: boolean
}

export type MergeInput = {
  reading: MergeReading
  /** The head the run published: the tip of the task's branch on the remote. */
  publishedHead: string
  expectedBranch: string
  factoryMode: boolean
  /** Whether this is the changesets release pull request. */
  isReleasePr: boolean
}

export type MergeDecision =
  | { kind: 'merge'; head: string }
  | { kind: 'ready_to_merge'; head: string }
  | { kind: 'waiting'; reasons: string[]; checksGreen?: true }
  | { kind: 'never'; reason: string }

/** Why a pull request is not mergeable yet, in the order the conditions are listed; empty when every condition holds. */
export function mergeBlockers({ reading, publishedHead, expectedBranch }: MergeInput): string[] {
  const blockers: string[] = []
  if (reading.branch !== expectedBranch)
    blockers.push(`the pull request head branch is ${reading.branch}, not ${expectedBranch}`)
  if (reading.head !== publishedHead) {
    blockers.push(`the pull request reports head ${reading.head ?? 'none'}, not the published head ${publishedHead}`)
  }
  if (reading.mergeable === 'UNKNOWN' || reading.mergeState === 'UNKNOWN') {
    blockers.push('the code host has not settled whether it is mergeable; read again next tick')
  } else if (reading.mergeable !== 'MERGEABLE' || reading.mergeState !== 'CLEAN') {
    blockers.push(`the code host reports ${reading.mergeable} and ${reading.mergeState}, not MERGEABLE and CLEAN`)
  }
  if (reading.facts.ci !== 'green') blockers.push(`checks on the head are ${reading.facts.ci}`)
  if (reading.facts.gate !== 'green') blockers.push(`the review gate on the head is ${reading.facts.gate ?? 'absent'}`)
  if (reading.facts.codeReview !== 'APPROVE') {
    blockers.push(`no code review approval on the head (${reading.facts.codeReview ?? 'none'})`)
  }
  if (reading.facts.security !== 'PASS')
    blockers.push(`no security review pass on the head (${reading.facts.security ?? 'none'})`)
  if (reading.unconsumedSendBack) blockers.push('a send-back ruling is not consumed yet')
  if (reading.rulingAfterPublication) blockers.push('a Principal ruling is newer than the publication')
  return blockers
}

/** The merge decision. The release pull request is never merged; factory mode off shows a clean task as ready to merge. */
export function decideMerge(input: MergeInput): MergeDecision {
  if (input.isReleasePr)
    return { kind: 'never', reason: 'the changesets release pull request is never merged by a batch' }
  const blockers = mergeBlockers(input)
  if (blockers.length > 0) return { kind: 'waiting', reasons: blockers }
  return { kind: input.factoryMode ? 'merge' : 'ready_to_merge', head: input.publishedHead }
}

// --- reading the pull request ---------------------------------------------------

/** Whether a Principal ruling comment follows the newest approval comment of either review role. Comments are in posting order. */
export function rulingFollowsPublication(comments: readonly PrComment[], principals: readonly string[]): boolean {
  const verified = comments.filter((comment) => isPrincipal(comment.author, principals as string[]))
  const posted = newestVerdictBodies(comments, principals)
  const indexOf = (body: string | null): number => (body === null ? -1 : verified.map((c) => c.body).lastIndexOf(body))
  const publication = Math.max(indexOf(posted.reviewer), indexOf(posted.security))
  const ruling = verified.map((c) => parseRulingMarker(c.body.split('\n')[0] ?? '') !== null).lastIndexOf(true)
  return ruling > publication
}

type PrView = {
  number?: number
  headRefName?: string
  headRefOid?: string | null
  mergeable?: string
  mergeStateStatus?: string
  author?: { login?: string } | null
}

const PR_FIELDS = 'number,headRefName,headRefOid,mergeable,mergeStateStatus,author,statusCheckRollup,comments'
const READ_TIMEOUT_MS = 20_000
const READ_MAX_BUFFER = 64 * 1024 * 1024

/** One `gh pr view` of the pull request: the checks, verdicts and rulings through the shared fact reader. `null` when it cannot be read. */
export function readMergeReading(
  repo: BatchScope['repo'],
  pr: number,
  principals: readonly string[],
  fetchPayload: (pr: number) => string = (number) =>
    execFileSync('gh', ['pr', 'view', String(number), '--repo', `${repo.owner}/${repo.repo}`, '--json', PR_FIELDS], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: READ_MAX_BUFFER,
      timeout: READ_TIMEOUT_MS
    }).trim(),
  fetchRuns: (head: string) => RestWorkflowRun[] | null = (head) => fetchWorkflowRuns(repo, head)
): MergeReading | null {
  let raw = ''
  const read = readTaskPrFacts(
    pr,
    principals,
    (number) => {
      raw = fetchPayload(number)
      return raw
    },
    (head) => (head === null ? null : fetchRuns(head))
  )
  if (read === null) return null
  let view: PrView
  try {
    view = JSON.parse(raw) as PrView
  } catch {
    return null
  }
  const comments = markerComments(raw)
  const posted = newestVerdictBodies(comments, principals)
  return {
    number: pr,
    branch: view.headRefName ?? '',
    author: view.author?.login ?? null,
    head: view.headRefOid ?? null,
    mergeable: view.mergeable ?? 'UNKNOWN',
    mergeState: view.mergeStateStatus ?? 'UNKNOWN',
    facts: read.facts,
    unconsumedSendBack: unconsumedSendBackOf(comments, principals, pr, posted) !== null,
    rulingAfterPublication: rulingFollowsPublication(comments, principals)
  }
}

function fetchWorkflowRuns(repo: BatchScope['repo'], head: string): RestWorkflowRun[] | null {
  if (!/^[0-9a-f]{40}$/i.test(head)) return null
  try {
    const out = execFileSync(
      'gh',
      [
        'api',
        `repos/${repo.owner}/${repo.repo}/actions/runs?head_sha=${head}&per_page=100`,
        '--jq',
        '.workflow_runs[] | {id, name, path, workflow_id, status, conclusion, created_at, run_started_at}'
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: READ_MAX_BUFFER, timeout: READ_TIMEOUT_MS }
    )
    return out
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line))
  } catch {
    return null
  }
}

/** The tip of a branch on the remote, read from the remote itself because the pull request view can lag a push. `null` when absent or unreadable. */
export function readRemoteBranchTip(branch: string): string | null {
  try {
    const out = execFileSync('git', ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], {
      encoding: 'utf8',
      timeout: READ_TIMEOUT_MS
    })
    const tip = out.split('\n')[0]?.split('\t')[0]
    return tip && /^[0-9a-f]{40}$/i.test(tip) ? tip : null
  } catch {
    return null
  }
}

// --- the merge ---------------------------------------------------------------------

const execFileAsync = promisify(execFile)

/** Squash-merges the pull request, naming the head so the code host refuses a head that moved after the read. */
export async function mergePullRequest(repo: BatchScope['repo'], pr: number, head: string): Promise<void> {
  await execFileAsync(
    'gh',
    ['pr', 'merge', String(pr), '--repo', `${repo.owner}/${repo.repo}`, '--squash', '--match-head-commit', head],
    { timeout: READ_TIMEOUT_MS }
  )
}

export type MergeStepOutcome =
  | { kind: 'merged'; head: string; recordError?: string }
  | { kind: 'ready_to_merge'; head: string }
  | { kind: 'waiting'; reasons: string[]; checksGreen?: true }
  | { kind: 'never'; reason: string }
  | { kind: 'refused'; message: string }

export type MergeStepDeps = {
  repo: BatchScope['repo']
  /** Factory mode from the default branch's configuration. Off when the read fails. */
  readFactoryMode: () => boolean
  readPrincipals: () => readonly string[]
  readReading: (pr: number, principals: readonly string[]) => MergeReading | null
  readPublishedHead: (branch: string) => string | null
  /** Whether the branch and author name the changesets release pull request. */
  isReleasePr: (branch: string, author: string | null) => boolean
  merge: (pr: number, head: string) => Promise<void>
  /** Records one merge as a forge write. */
  recordWrite: (write: { action: string; target: string }) => void
}

export function defaultMergeStepDeps(repo: BatchScope['repo'], trustAnchor?: TrustAnchorFetcher): MergeStepDeps {
  return {
    repo,
    readFactoryMode: () => {
      try {
        return resolveFactoryMode(loadTrustAnchorConfig(trustAnchor, { quiet: true }))
      } catch {
        return false
      }
    },
    readPrincipals: () => resolveTrustedPrincipals(),
    readReading: (pr, principals) => readMergeReading(repo, pr, principals),
    readPublishedHead: readRemoteBranchTip,
    // The release actor is resolved only for the release branch: resolving it is a network read.
    isReleasePr: (branch, author) =>
      branch === CHANGESET_RELEASE_BRANCH &&
      isChangesetsReleasePr(branch, author, resolveReleaseActor(loadTrustAnchorConfig(trustAnchor))),
    merge: (pr, head) => mergePullRequest(repo, pr, head),
    recordWrite: recordForgeWritten
  }
}

/** Read the current published head and decide whether it can merge, without writing to the forge. */
export function inspectMerge(
  deps: MergeStepDeps,
  tranche: string,
  task: Pick<BatchTask, 'id'>,
  pr: number,
  factoryMode: boolean
): MergeDecision {
  const expectedBranch = `task/${tranche}/${task.id}`
  const reading = deps.readReading(pr, deps.readPrincipals())
  if (reading === null) {
    return { kind: 'waiting', reasons: ['the pull request could not be read; read again next tick'] }
  }
  const isReleasePr = deps.isReleasePr(reading.branch, reading.author)
  const publishedHead = deps.readPublishedHead(expectedBranch)
  if (publishedHead === null && !isReleasePr) {
    return { kind: 'waiting', reasons: ['the published head could not be read from the remote; read again next tick'] }
  }
  const decision = decideMerge({
    reading,
    publishedHead: publishedHead ?? '',
    expectedBranch,
    factoryMode,
    isReleasePr
  })
  return decision.kind === 'waiting' &&
    reading.head === publishedHead &&
    reading.facts.head === publishedHead &&
    reading.facts.ci === 'green'
    ? { ...decision, checksGreen: true }
    : decision
}

/** One merge step for a published task whose pull request is open. Never throws: a failure is a refusal read again next tick. */
export async function stepMerge(
  deps: MergeStepDeps,
  tranche: string,
  task: Pick<BatchTask, 'id'>,
  pr: number
): Promise<MergeStepOutcome> {
  try {
    const decision = inspectMerge(deps, tranche, task, pr, deps.readFactoryMode())
    if (decision.kind !== 'merge') return decision
    await deps.merge(pr, decision.head)
    // The merge has landed: a failure to record it never turns the outcome back into a refusal.
    try {
      deps.recordWrite({ action: 'pr merge', target: `${deps.repo.owner}/${deps.repo.repo}#${pr}` })
    } catch (error) {
      return {
        kind: 'merged',
        head: decision.head,
        recordError: error instanceof Error ? error.message : String(error)
      }
    }
    return { kind: 'merged', head: decision.head }
  } catch (error) {
    return { kind: 'refused', message: error instanceof Error ? error.message : String(error) }
  }
}

export function describeMergeOutcome(outcome: MergeStepOutcome): string {
  switch (outcome.kind) {
    case 'merged':
      return `merged at ${outcome.head}${outcome.recordError ? `; the forge write was not recorded: ${outcome.recordError}` : ''}`
    case 'ready_to_merge':
      return 'ready to merge: factory mode is off, waiting for a person to merge'
    case 'waiting':
      return `not mergeable yet: ${outcome.reasons.join('; ')}`
    case 'never':
      return outcome.reason
    case 'refused':
      return `merge refused: ${outcome.message}`
  }
}

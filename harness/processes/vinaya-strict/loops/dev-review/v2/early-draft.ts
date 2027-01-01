import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ActionContext } from '@harness/kernel/loops/runtimes/engine/run-process'
import { ENGINE_RUNS_DIRNAME } from '@harness/kernel/gates/ring0-hooks/pre-push/push-progress'
import { draftRunRisks, type WorkflowFile } from '@harness/workflow/integration/draft-workflow-rights'
import {
  gatePollOf,
  mergeRerunLedgers,
  type RecordedRoundTests,
  recordedRerunLedger,
  type RerunIntent,
  type RerunLedger,
  rerunsSpent,
  safeRead,
  type TaskInput
} from '@harness/workflow/executing/actions'
import { rerunFailedWorkflowJobs } from '../driver/gate-reading'
import {
  MAX_FAILURE_EXCERPT_CHARS,
  MAX_FAILURE_EXCERPT_TOTAL_CHARS,
  readFailedCheckExcerpt,
  sanitizeForgeText
} from '../run-control/pr-facts'
import {
  type CiProgress,
  type ClassifiedFailure,
  QUEUE_BOUND_MS,
  type RequiredCiRead,
  type RequiredCiView
} from './ci-recovery'
import { reviewOrderOf } from './review-order'
import { MAX_OTHER_FAILURES, type StagedPullRequest, type V2Functions, withCiProgress } from './v2-actions'

// The draft beside the reviewers: in the order that runs the small tests first, the driver opens the task's pull
// request as a draft when the round's reviewers start, and the round's test step waits for the required check on the
// head under review. A check that is red after one rerun is recorded in the shape the round's tests have, so it reaches
// the Developer with the reviewers' findings; anything that keeps the check from being read never counts as passed.

type Result = RecordedRoundTests['result']

/** A rerun request of the draft's wait; `unsent` until the code host has taken it. */
type DraftRerun = RerunIntent & { unsent?: true }

/** How many times a refused rerun is asked before the failure is recorded without one. */
const RERUN_ASKS = 3

const WORKFLOWS_FOLDER = '.github/workflows'

/** The head's workflow files, and the paths that differ from the default branch's. */
export interface HeadWorkflows {
  differing: string[]
  files: WorkflowFile[]
}

function git(cwd: string, args: readonly string[]): string | null {
  const read = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  return read.status === 0 ? read.stdout : null
}

/** Each file under the workflows folder at `revision`, with its mode and content identity; null when unreadable. */
function workflowEntries(cwd: string, revision: string): Map<string, string> | null {
  const listed = git(cwd, ['ls-tree', '-r', '-z', '--full-tree', revision, '--', WORKFLOWS_FOLDER])
  if (listed === null) return null
  return new Map(
    listed
      .split('\0')
      .filter((entry) => entry.includes('\t'))
      .map((entry) => [entry.slice(entry.indexOf('\t') + 1), entry.slice(0, entry.indexOf('\t'))])
  )
}

/** Reads `head`'s workflow files and compares them with `base`'s; null when git cannot answer for either. */
export function readHeadWorkflows(cwd: string, head: string, base: string): HeadWorkflows | null {
  const at = workflowEntries(cwd, head)
  const from = workflowEntries(cwd, base)
  if (at === null || from === null) return null
  const differing = [...new Set([...at.keys(), ...from.keys()])]
    .filter((path) => at.get(path) !== from.get(path))
    .sort()
  const files: WorkflowFile[] = []
  for (const path of at.keys()) {
    if (!/\.ya?ml$/.test(path)) continue
    const text = git(cwd, ['cat-file', 'blob', `${head}:${path}`])
    if (text === null) return null
    files.push({ path, text })
  }
  return { differing, files }
}

const rerunsPath = (task: TaskInput): string =>
  join(task.runtimeDir, ENGINE_RUNS_DIRNAME, String(task.issueNumber), 'draft-reruns.json')

/** The reruns the draft's wait asked for, kept in the run folder so a restarted driver and the end step read them. */
export function draftRerunsOf(task: TaskInput): DraftRerun[] {
  try {
    const parsed = JSON.parse(readFileSync(rerunsPath(task), 'utf8')) as unknown
    return Array.isArray(parsed)
      ? (parsed as DraftRerun[]).filter(
          (intent) => typeof intent?.head === 'string' && typeof intent.runId === 'number'
        )
      : []
  } catch {
    return []
  }
}

function writeDraftReruns(task: TaskInput, ledger: DraftRerun[]): void {
  mkdirSync(dirname(rerunsPath(task)), { recursive: true })
  writeFileSync(rerunsPath(task), JSON.stringify(ledger), { mode: 0o600 })
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Puts the final body on the draft and then marks it ready, so the checks the change starts run on the final text. */
export async function promoteDraft(
  fns: V2Functions,
  pr: number,
  staged: StagedPullRequest
): Promise<{ ok: true; pr: number; url?: string } | { ok: false; reason: string }> {
  if (!fns.writeDraftBody || !fns.markPullRequestReady)
    return { ok: false, reason: `pull request #${pr} is a draft and this driver cannot make it ready` }
  try {
    await fns.writeDraftBody(pr, staged.body, staged.title)
    fns.markPullRequestReady(pr)
  } catch (error) {
    return { ok: false, reason: `the draft #${pr} could not be made ready: ${message(error)}` }
  }
  return { ok: true, pr }
}

type OwedCheck = { workflow: string; check: string }

/** The required check the publication will owe, from the same trusted read the ready push makes. */
function owedCheck(fns: V2Functions): OwedCheck | null {
  if (fns.requiredCiPolicy) return fns.requiredCiPolicy()
  const policy = fns.readyTestsPolicy?.()
  return policy?.mode === 'ci' ? { workflow: policy.workflow, check: policy.check } : null
}

/** Why no draft may be opened for `head`, or what the draft waits for; null when this run wires no draft at all. */
async function draftPlan(
  task: TaskInput,
  head: string
): Promise<{ none: string } | { owed: OwedCheck; staged: StagedPullRequest } | null> {
  const fns = task.v2
  if (!fns?.readHeadWorkflows || !fns.findDraftPullRequest || !fns.openDraftPullRequest || !fns.readRequiredCi)
    return null
  const { order, reason } = await reviewOrderOf(task, head)
  if (order !== 'tests-first') return { none: `the task keeps today's order: ${reason}` }
  let owed: OwedCheck | null
  try {
    owed = owedCheck(fns)
  } catch (error) {
    return { none: `the default branch's required check could not be read: ${message(error)}` }
  }
  if (owed === null) return { none: 'the default branch names no required check' }
  const staged = safeRead(fns.stagedPullRequest)
  if (staged === null || staged.title.trim() === '') return { none: 'no title and body are saved' }
  const workflows = safeRead(() => fns.readHeadWorkflows!(head))
  if (workflows === null) return { none: "the workflow files could not be compared with the default branch's" }
  if (workflows.differing.length > 0)
    return { none: `workflow file(s) at the head differ from the default branch's: ${workflows.differing.join(', ')}` }
  const risks = draftRunRisks(workflows.files)
  if (risks.length > 0)
    return {
      none: `a draft would start job(s) that may not run unread code: ${risks
        .map((risk) => `${risk.path} ${risk.job ?? '(whole file)'} (${risk.reason})`)
        .join('; ')}`
    }
  return { owed, staged }
}

/**
 * The round's tests as the required check on the task's draft gives them, or `null` when no draft is opened and the
 * round goes on as it does without one (the driver log says why). Every trouble with the draft or its check is an
 * outcome that is neither passed nor failed, so the round is left to its reviews.
 */
export async function draftRoundTests(task: TaskInput, context: ActionContext, head: string): Promise<Result | null> {
  const fns = task.v2
  if (!fns?.openDraftPullRequest) return null
  // This step yields before it reads anything, so the reviewers listed beside it are not held behind the draft.
  await new Promise<void>((resolve) => setImmediate(resolve))
  const plan = await draftPlan(task, head)
  if (plan === null) return null
  if ('none' in plan) {
    fns.log?.(`draft: none is opened: ${plan.none}`)
    return null
  }
  const now = fns.now ?? (() => Date.now())
  const started = now()
  const unavailable = (detail: string): Result => ({
    outcome: 'unavailable',
    detail: sanitizeForgeText(detail, 300),
    wallMs: Math.max(0, now() - started)
  })
  let pr: number
  try {
    const open = fns.findDraftPullRequest!()
    if (open !== null) {
      pr = open.number
      fns.log?.(`draft: #${pr} is already open and is kept`)
    } else {
      // The stored pushes put the head there; a branch holding another commit would open a draft of unjudged code.
      const remote = task.remoteHead?.() ?? null
      if (remote !== head)
        return unavailable(
          `no draft is opened: the task branch on the code host is at ${remote ?? 'nothing'}, not the head under review ${head}`
        )
      const opened = await fns.openDraftPullRequest(plan.staged)
      if (!opened.ok) return unavailable(`the draft could not be opened: ${opened.reason}`)
      pr = opened.pr
      fns.log?.(`draft: #${pr} opened from the saved title and body`)
    }
  } catch (error) {
    return unavailable(`the draft could not be opened: ${message(error)}`)
  }
  return withCiProgress(fns, (progress) => {
    progress?.waiting(plan.owed.check, pr)
    return waitForDraftCheck(task, context, { ...plan.owed, head }, pr, { started, now, unavailable }, progress)
  })
}

/** Waits for the required check on exactly `owed.head`, within the queue and execution bounds and the poll budget. */
async function waitForDraftCheck(
  task: TaskInput,
  context: ActionContext,
  owed: OwedCheck & { head: string },
  pr: number,
  clock: { started: number; now: () => number; unavailable: (detail: string) => Result },
  /** The wait's progress lines, from what each read already saw: no read of their own, no say in any decision. */
  progress: CiProgress | null
): Promise<Result> {
  const fns = task.v2 as V2Functions
  const poll = gatePollOf(task)
  const wallNow = fns.wallNow ?? (() => Date.now())
  const wallMs = () => Math.max(0, clock.now() - clock.started)
  const timedOut = (detail: string): Result => ({
    outcome: 'timed_out',
    detail: sanitizeForgeText(detail, 300),
    wallMs: wallMs()
  })
  let began = wallNow()
  let last = 'no read completed'
  let refusals = 0
  let refused: readonly ClassifiedFailure[] | null = null
  for (let attempt = 1; attempt <= poll.gatePollMaxAttempts; attempt++) {
    if (context.signal?.aborted) throw new Error(`the wait for ${owed.check} on the draft #${pr} was cancelled`)
    let view = null as RequiredCiView | null
    let read: RequiredCiRead
    try {
      read = fns.readRequiredCi!({ ...owed, now: wallNow() }, (seen) => {
        view = seen
        progress?.observe(seen)
      })
    } catch (error) {
      return clock.unavailable(`${owed.check} could not be read on the draft #${pr}: ${message(error)}`)
    }
    if (read.state === 'unreadable')
      return clock.unavailable(`${owed.check} could not be read on the draft #${pr}: ${read.detail}`)
    if (read.state === 'stalled') {
      progress?.result(read)
      return timedOut(read.detail)
    }
    if (
      read.state === 'green' &&
      read.identity.head === owed.head &&
      read.identity.workflow === owed.workflow &&
      read.identity.check === owed.check
    )
      return {
        outcome: 'passed',
        detail: `${owed.check} passed on the draft #${pr} (run ${read.identity.runId})`,
        wallMs: wallMs()
      }
    // No run of the head, or only skipped jobs: the check has not started.
    let notStarted =
      (view !== null && view.run === null) || (read.state === 'pending' && /^no .* run exists/.test(read.detail))
    last = read.state === 'pending' ? read.detail : `${owed.check} has not passed on this head`
    if (read.state === 'red') {
      const jobs = view?.jobs ?? []
      if (read.failures.every((failure) => jobs.find((job) => job.id === failure.jobId)?.conclusion === 'skipped')) {
        notStarted = true
        last = `${owed.check} was skipped on the draft`
      } else if (view?.run && view.run.status !== 'completed') {
        // Every job ends first, so one repair carries all of them and the rerun is accepted.
        progress?.result(read)
        last = `run ${read.runId} has a failed job and is still running`
      } else {
        progress?.result(read)
        const { runId } = read
        const attemptRead = read.runAttempt ?? 1
        // A request recorded and never taken, with no later attempt to show for it, is asked again.
        const taken = draftRerunsOf(task).filter(
          (i) => !(i.unsent && i.runId === runId && i.attemptBefore >= attemptRead)
        )
        const ledger = mergeRerunLedgers(recordedRerunLedger(context.results), taken)
        if (ledger.some((i) => i.head === owed.head && i.runId === runId && i.attemptBefore >= attemptRead)) {
          last = `the rerun of run ${runId} asked from attempt ${attemptRead} is not visible yet`
        } else if (rerunsSpent(ledger, owed.head, { runId, runAttempt: attemptRead }) === 0) {
          const why = askForRerun(task, owed, runId, attemptRead)
          if (why === null) {
            // The rerun is a new wait, with its own bounds.
            attempt = 0
            began = wallNow()
            refused = null
            last = `one rerun of run ${runId} was asked`
          } else {
            // A rerun the code host keeps refusing does not hide the failure from the Developer.
            refused = read.failures
            last = `the code host refused to rerun run ${runId}: ${why}`
            if (++refusals >= RERUN_ASKS) return failedResult(task, refused, wallMs(), progress, 'refused')
          }
        } else return failedResult(task, read.failures, wallMs(), progress)
      }
    }
    if (notStarted && wallNow() - began >= QUEUE_BOUND_MS)
      return timedOut(`${owed.check} did not start on ${owed.head} within ${QUEUE_BOUND_MS / 60000} minutes: ${last}`)
    if (attempt < poll.gatePollMaxAttempts) {
      // A failed job's line is written with the poll that saw it. After the last poll it is held for the excerpt the
      // failure's record may still read.
      progress?.flush()
      await poll.sleep(poll.gatePollIntervalMs)
    }
  }
  if (refused !== null) return failedResult(task, refused, wallMs(), progress, 'refused')
  progress?.paused(last, 'poll-budget')
  return timedOut(`${owed.check} did not finish on ${owed.head} within the poll budget (${last})`)
}

/** Asks once for the failed jobs of `runId` to run again, recording the request first. Null, or why it was refused. */
function askForRerun(
  task: TaskInput,
  owed: OwedCheck & { head: string },
  runId: number,
  attemptBefore: number
): string | null {
  const before = draftRerunsOf(task)
  const intent: DraftRerun = {
    head: owed.head,
    check: owed.check,
    runId,
    attemptBefore,
    source: 'strict',
    evidence: 'a failed job on the draft pull request is run again once'
  }
  const others = before.filter((i) => !(i.head === owed.head && i.runId === runId && i.attemptBefore === attemptBefore))
  writeDraftReruns(task, [...others, { ...intent, unsent: true }])
  try {
    ;(task.bound?.rerunFailedWorkflowJobs ?? rerunFailedWorkflowJobs)(runId)
  } catch (error) {
    writeDraftReruns(task, before)
    return message(error).split('\n')[0] ?? ''
  }
  writeDraftReruns(task, [...others, intent])
  task.v2?.log?.(`draft: asked for one rerun of the failed jobs of run ${runId} on ${owed.head}`)
  return null
}

/** The failed jobs as the round's tests record failures: each job's name, address and cleaned failing lines. */
function failedResult(
  task: TaskInput,
  failures: readonly ClassifiedFailure[],
  wallMs: number,
  progress: CiProgress | null,
  rerun: 'ran' | 'refused' = 'ran'
): Result {
  const fns = task.v2 as V2Functions
  const read = fns.readCheckExcerpt ?? ((jobId: number, max: number) => readFailedCheckExcerpt(jobId, max))
  let remaining = MAX_FAILURE_EXCERPT_TOTAL_CHARS
  const recorded = failures.slice(0, MAX_OTHER_FAILURES + 1).map((failure) => {
    const step = failure.step ? ` (step "${failure.step}")` : ''
    const again = rerun === 'ran' ? 'and again after one rerun' : 'and the code host refused to run it again'
    const heading = sanitizeForgeText(`The required check's job on GitHub failed on this head, ${again}${step}.`, 300)
    let lines: string | null = null
    const room = remaining > 0
    if (room) {
      // The heading shares the excerpt's limit, and the cap below cuts from the end, where the failed step's last
      // lines are: ask for what is left after the heading, the newline and the reader's own cut mark.
      const left = MAX_FAILURE_EXCERPT_CHARS - heading.length - 2
      try {
        lines = read(failure.jobId, Math.min(left, remaining))
      } catch {
        lines = null
      }
      remaining -= lines?.length ?? 0
      progress?.excerpt(failure.job, lines)
    }
    const absent = room ? 'Its log could not be read.' : 'Its lines are past the excerpt limit.'
    return {
      test: sanitizeForgeText(failure.job, 200),
      location: sanitizeForgeText(failure.url ?? `job ${failure.jobId}`, 200),
      excerpt: sanitizeForgeText(`${heading}\n${lines ?? absent}`, MAX_FAILURE_EXCERPT_CHARS)
    }
  })
  const [first, ...others] = recorded
  if (first === undefined) return { outcome: 'unavailable', detail: 'a red check named no failed job', wallMs }
  const omitted = failures.length - recorded.length
  return {
    outcome: 'failed',
    firstFailure: first,
    ...(others.length > 0 ? { otherFailures: others } : {}),
    ...(omitted > 0 ? { otherFailuresOmitted: omitted } : {}),
    wallMs
  }
}

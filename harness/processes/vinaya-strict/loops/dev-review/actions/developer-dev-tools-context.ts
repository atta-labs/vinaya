/**
 * The real, gate-backed `DevToolContext` (O3) — the production counterpart to
 * the proof's deny-all `proofContext` and the harness's fakes. Each tool runs
 * the gates publishing already has IN THE DRIVER, then delegates only the
 * irreducible side effect (git commit/push, `gh` PR open/edit, `vinaya check
 * --all`, the Evidence refresh) to a closure the caller injects — so the driver
 * is where every gate decides, and the agent, inside its sandbox, holds no
 * forge credential of its own.
 *
 * Two invariants this factory enforces, both from the objective:
 *
 *  - **The gates run before the side effect.** `publish_changes` validates the
 *    commit header and the publication preconditions before it ever calls the
 *    injected commit/push (whose own protected-path and pre-push gates then
 *    run); `open_pull_request`/`update_pull_request_body` validate the body
 *    first. A failing gate returns a structured `DevToolRefusal` naming the
 *    gate, its output and the fix — the side effect never runs.
 *  - **A refusal never pauses the loop.** No method throws: an injected closure
 *    that rejects is caught and returned as a refusal on the MCP error channel,
 *    the same shape a gate refusal takes, so the agent sees a failed tool call
 *    and acts on it rather than the driver halting.
 */

import {
  checkPublicationPreconditions,
  type PublicationCheckInput,
  validateCommitHeader
} from '../driver/developer-publication.js'
import { type CommitFormat, describeCommitFormat } from '@harness/workflow/tools/task-contract/brief-validation'
import { isGitHubOutageText } from '../driver/round-assess.js'
import {
  devToolError,
  type DevPullRequestView,
  type DevToolRefusal,
  type DevToolResult
} from '@harness/kernel/tools/dev-tools-server.js'
import { addEvidenceSection, realEvidenceBlock } from '@harness/workflow/tools/pr-report/evidence-section.js'
import type { DevToolContext } from '@harness/kernel/tools/dev-tools-server.js'
import type { FetchDocumentationInput, FetchDocumentationResult } from '@harness/kernel/tools/fetch-documentation.js'
import type { LinkedTask } from '../v2/pull-request-summary.js'

/** A validation verdict for a PR body — the driver's own PR-body gate, injected so the loop supplies the real one. */
export type BodyValidation = { ok: true } | { ok: false; reason: string; code?: string; outage?: boolean }

/** The refusal of a protected change the task's Surface does not name, or `null` when there is none. */
export type ProtectedChangeRefusal = () => Promise<{ ok: false; error: DevToolRefusal; cause?: unknown } | null>

/**
 * The Developer's tools context with the judgement a call asks before anything of the branch runs. Each wrapper that
 * rebuilds the context member by member passes it on.
 */
export type DeveloperToolContext = Omit<DevToolContext, 'openPullRequest' | 'updatePullRequestBody'> & {
  protectedChangeRefusal?: ProtectedChangeRefusal
  /** `task` is the linked task a caller already read for this attempt; absent, the context reads it. */
  openPullRequest: (title: string, body: string, task?: LinkedTask) => ReturnType<DevToolContext['openPullRequest']>
  updatePullRequestBody: (body: string, task?: LinkedTask) => ReturnType<DevToolContext['updatePullRequestBody']>
}

/**
 * The irreducible side effects the gate-backed context delegates to. Each is a
 * closure the loop binds to its own real git/`gh`/check machinery; the gates
 * themselves live in the factory, never here.
 */
export type DeveloperDevToolDeps = {
  /** The publication-precondition inputs (branch/head/base/changed paths/surface), read FRESH each time `publish_changes` runs. Async-tolerant: the loop resolves the merge base here. */
  readPublicationCheckInput: () => PublicationCheckInput | Promise<PublicationCheckInput>
  /** Commit the worktree under the already-validated header and push; the protected-path and pre-push gates live inside this closure (the loop's real commit/push). */
  commitAndPush: (header: string) => Promise<DevToolResult<{ pushedHead: string; note?: string }>>
  /** The project's own commit format, read at each publication; absent or `null` keeps Vinaya's format. */
  commitFormat?: () => CommitFormat | null
  /**
   * The body with its summary from the linked task, read once for this attempt unless `task` already holds it. A
   * refusal leaves nothing written. Absent, the body goes on as sent.
   */
  completeBody?: (
    body: string,
    task?: LinkedTask
  ) => Promise<{ ok: true; body: string } | { ok: false; error: DevToolRefusal }>
  /** The driver's PR-body gate — validates a body before it is written to the forge. Async-tolerant: the loop's real gate runs `vinaya pr create`'s body checks. */
  validatePrBody: (body: string, title?: string) => BodyValidation | Promise<BodyValidation>
  /** Open the task's PR with an already-validated title/body. */
  openPullRequest: (title: string, body: string) => Promise<DevToolResult<{ prNumber: number; url?: string }>>
  /** Replace the PR body (already validated). */
  updatePullRequestBody: (body: string) => Promise<DevToolResult<{ prNumber: number }>>
  /** Regenerate the PR body's Evidence block for the current head, running the checks it attests. */
  refreshEvidence: () => Promise<DevToolResult<{ head: string; checksPassed: boolean; evidence: string }>>
  /** Read the PR — state, checks, reviews, body. */
  readPullRequest: () => Promise<DevToolResult<DevPullRequestView>>
  /** Run `vinaya check --all` for the current head. */
  runChecks: () => Promise<DevToolResult<{ passed: boolean; output: string }>>
  /** Fetch one public https documentation page and record the read (`createFetchDocumentationTool`, bound to this task's receipts file). Absent, the tool refuses as unavailable. */
  fetchDocumentation?: (input: FetchDocumentationInput) => Promise<DevToolResult<FetchDocumentationResult>>
  /** The early judgement of protected changes, served on the context for a caller that runs checks itself. */
  protectedChangeRefusal?: ProtectedChangeRefusal
  /** The refusal of a repository inside the worktree that the default branch does not record, or `null`. Asked first, before any precondition of a publication. */
  innerRepositoryRefusal?: ProtectedChangeRefusal
  /** Told the outcome of every publication attempt (`publish_changes`, `open_pull_request`, `update_pull_request_body`) — a refusal from any gate or injected closure, or a landed attempt — so the loop can tell a turn whose last attempt was refused from one that never tried. */
  onPublicationAttempt?: (result: DevToolResult<unknown>) => void
}

/**
 * The gates each Developer tool runs before it acts, in the order it runs them. A tool that runs no gate is absent.
 * A refusal this factory returns names one of its tool's gates here; a refusal from an injected closure (the commit,
 * push and pre-push hooks, an unavailable fetch) or from the tool server's input check names a check this list does not.
 */
export const DEVELOPER_TOOL_GATES: Readonly<Record<string, readonly string[]>> = {
  publish_changes: ['commit-header', 'inner-repository', 'publication-preconditions'],
  open_pull_request: ['pr-body-gate'],
  update_pull_request_body: ['pr-body-gate']
}

/**
 * The refusal of a call the code host's outage stopped — it could not be reached or answered with a server error.
 * It waits for the host like a rate limit does (`after_reset`): the tally counts it as neither a refusal nor a
 * success, and the Developer changes nothing and reports blocked with `tooling_unavailable`.
 */
export function forgeOutageRefusal(
  check: string,
  output: string,
  effectState: DevToolRefusal['effectState']
): { ok: false; error: DevToolRefusal } {
  return {
    ok: false,
    error: devToolError(
      'dependency_unavailable',
      'after_reset',
      effectState,
      check,
      output,
      'The code host did not answer. Change nothing and report blocked with tooling_unavailable; the run waits and continues once the code host answers.'
    )
  }
}

/** A structured refusal, as a failed `DevToolResult`. */
function refuse<T>(check: string, output: string, fix: string, reason?: string): DevToolResult<T> {
  const error = devToolError('policy_refusal', 'same_attempt', 'not_started', check, output, fix, reason)
  return { ok: false, error }
}

/**
 * Run an injected side-effect closure so it can NEVER throw past the context: a
 * rejected promise becomes a structured refusal on the error channel, so the
 * driver returns it to the agent instead of pausing the loop.
 */
async function guard<T>(
  check: string,
  effectState: 'not_started' | 'uncertain',
  run: () => Promise<DevToolResult<T>>
): Promise<DevToolResult<T>> {
  try {
    return await run()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // An error whose own text shows the code host's outage waits for the host; the effect state stays as the tool had it.
    if (isGitHubOutageText(message)) return forgeOutageRefusal(check, message, effectState)
    return {
      ok: false,
      error: devToolError(
        'internal',
        'new_attempt',
        effectState,
        check,
        message,
        `The ${check} step threw: reconcile any possible effect in the driver log before retrying.`
      )
    }
  }
}

/**
 * Build the production `DevToolContext` from the loop's own publication
 * closures. The gates (`validateCommitHeader`, `checkPublicationPreconditions`,
 * the injected PR-body validator) run in this factory; only the side effects
 * are delegated.
 */
export function createDeveloperDevToolContext(deps: DeveloperDevToolDeps): DeveloperToolContext {
  const publication = async <T>(check: string, run: () => Promise<DevToolResult<T>>): Promise<DevToolResult<T>> => {
    const result = await run()
    deps.onPublicationAttempt?.(result)
    return result
  }
  const gate = <T>(check: string, run: () => Promise<DevToolResult<T>>): Promise<DevToolResult<T>> =>
    guard(check, 'not_started', run)
  const effect = <T>(check: string, run: () => Promise<DevToolResult<T>>): Promise<DevToolResult<T>> =>
    guard(check, 'uncertain', run)
  /** The live pull request body's own Evidence block, kept across a body rewrite; `null` when the read fails or the live body has no real pair. */
  const liveEvidenceBlock = async (): Promise<string | null> => {
    try {
      const live = await deps.readPullRequest()
      return live.ok && typeof live.result.body === 'string' ? realEvidenceBlock(live.result.body) : null
    } catch {
      return null
    }
  }
  return {
    ...(deps.protectedChangeRefusal ? { protectedChangeRefusal: deps.protectedChangeRefusal } : {}),
    publishChanges: (header) =>
      publication('publish_changes', () =>
        gate('publish_changes', async () => {
          const format = deps.commitFormat?.() ?? null
          const validated = validateCommitHeader(header, format)
          if (!validated.ok) {
            return refuse(
              'commit-header',
              validated.reason,
              format
                ? `Rewrite the header as a single line that follows ${describeCommitFormat(format)}.`
                : 'Rewrite the header as a single `Type(scope): Description` line.',
              validated.code
            )
          }
          // A commit of such a repository would be refused below as the Developer's own, never naming its folder.
          const inner = await deps.innerRepositoryRefusal?.()
          if (inner) return inner
          const preconditions = checkPublicationPreconditions(await deps.readPublicationCheckInput())
          if (!preconditions.ok) {
            return refuse(
              'publication-preconditions',
              preconditions.reason,
              'Resolve the precondition named above before publishing.'
            )
          }
          // The protected-path and pre-push gates run inside this closure. A
          // path beyond the Surface is published and named back to the
          // Developer; the driver records it in the pull request body.
          const pushed = await effect('publish_changes', () => deps.commitAndPush(validated.header))
          if (!pushed.ok) return pushed
          return {
            ok: true,
            result: { ...pushed.result, beyondSurface: preconditions.beyondSurface.map((entry) => entry.path) }
          }
        })
      ),
    openPullRequest: (title: string, submittedBody: string, task?: LinkedTask) =>
      publication('open_pull_request', () =>
        gate('open_pull_request', async () => {
          let body = addEvidenceSection(submittedBody)
          if (deps.completeBody) {
            const completed = await deps.completeBody(body, task)
            if (!completed.ok) return completed
            body = completed.body
          }
          const validated = await deps.validatePrBody(body, title)
          if (!validated.ok) {
            if (validated.outage === true) return forgeOutageRefusal('pr-body-gate', validated.reason, 'not_started')
            return refuse(
              'pr-body-gate',
              validated.reason,
              'Fix the PR body to satisfy the body gate, then reopen.',
              validated.code
            )
          }
          return effect('open_pull_request', () => deps.openPullRequest(title, body))
        })
      ),
    updatePullRequestBody: (submittedBody: string, task?: LinkedTask) =>
      publication('update_pull_request_body', () =>
        gate('update_pull_request_body', async () => {
          let body = addEvidenceSection(submittedBody, await liveEvidenceBlock())
          if (deps.completeBody) {
            const completed = await deps.completeBody(body, task)
            if (!completed.ok) return completed
            body = completed.body
          }
          const validated = await deps.validatePrBody(body)
          if (!validated.ok) {
            if (validated.outage === true) return forgeOutageRefusal('pr-body-gate', validated.reason, 'not_started')
            return refuse(
              'pr-body-gate',
              validated.reason,
              'Fix the PR body to satisfy the body gate, then update again.',
              validated.code
            )
          }
          return effect('update_pull_request_body', () => deps.updatePullRequestBody(body))
        })
      ),
    refreshEvidence: () => effect('refresh_evidence', deps.refreshEvidence),
    readPullRequest: () => effect('read_pull_request', deps.readPullRequest),
    runChecks: () => effect('run_checks', deps.runChecks),
    fetchDocumentation: (input) => {
      const fetchDocumentation = deps.fetchDocumentation
      if (!fetchDocumentation) {
        return Promise.resolve(
          refuse<FetchDocumentationResult>(
            'fetch-documentation-unavailable',
            'this driver serves no documentation fetch',
            'Read the source another way and record it in the PR body.'
          )
        )
      }
      return effect('fetch_documentation', () => fetchDocumentation(input))
    }
  }
}

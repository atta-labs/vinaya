/**
 * What the dispatch-readiness check's output says about a start: the two readings that let a not-ready task still
 * start (an unmerged dependency the run waits for, a forge read that did not complete), and the refusal text a
 * not-ready fresh start answers with. A leaf module: it loads neither the Engine runner nor an agent package, so
 * the start path (`start.ts`, `task-run.ts`) and the run's own readiness step (`executing/actions.ts`) read one copy.
 */
import { isGitHubConnectionFailure, isGitHubRateLimitError } from '../driver/round-assess.js'

/**
 * Whether a not-ready readiness result failed only because a forge read did not complete: every blocking JSON
 * finding is marked `severity:infra` or names a connection failure, no gate step reports a real not-ready, and the
 * local controls are active. Such a result says nothing about the task, so setup re-checks it instead of pausing.
 */
export function readinessFailedOnForgeRead(output: string): boolean {
  const blocking: string[] = []
  for (const line of output.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) continue
    try {
      const finding = JSON.parse(trimmed) as { severity?: unknown; message?: unknown }
      if (finding.severity === 'error') blocking.push(String(finding.message ?? ''))
    } catch {}
  }
  if (blocking.length === 0) return false
  if (/NOT READY|gate step '[^']+' is missing/.test(output)) return false
  if (!output.includes('all required controls are active')) return false
  return blocking.every((message) => INFRA_MARK.test(message) || namesForgeConnectionFailure(message))
}

/**
 * The request limit's refusal behind a readiness result that failed only on a forge read, or `undefined`. The checks
 * run as programs of their own, so the refusal reaches the run as the words of a finding they print.
 */
export function readinessRefusedForLimit(output: string): Error | undefined {
  if (!readinessFailedOnForgeRead(output)) return undefined
  for (const line of output.split('\n')) {
    let finding: { severity?: unknown; message?: unknown }
    try {
      finding = JSON.parse(line.trim()) as typeof finding
    } catch {
      continue
    }
    if (finding?.severity !== 'error') continue
    const refused = new Error(String(finding.message ?? ''))
    if (isGitHubRateLimitError(refused)) return refused
  }
  return undefined
}

/**
 * The composed readiness command's two wire formats: JSON errors from the portable gate,
 * and cross-marked findings from verify-dispatch. Require both reports and active controls;
 * an incomplete or mixed report never authorizes waiting on a dependency.
 */
export function readinessWaitsForDependency(output: string): boolean {
  if (
    !output.includes('all required controls are active') ||
    !/^dispatch-readiness: NOT READY$/m.test(output) ||
    !/^verify-dispatch: NOT READY$/m.test(output) ||
    !/^leftover-detection: (?:clean|resume|stop \(expected: --existing-work, the caller resumes this work\))$/m.test(
      output
    )
  )
    return false
  const findings: string[] = []
  let jsonErrors = 0
  let markedErrors = 0
  for (const line of output.split('\n')) {
    const text = line.trim()
    if (text.startsWith('{')) {
      try {
        const finding = JSON.parse(text) as { severity?: string; message?: string }
        if (finding.severity === 'error') {
          findings.push(finding.message ?? '')
          jsonErrors++
        }
      } catch {
        return false
      }
    } else if (text.startsWith('✗')) {
      findings.push(text.slice(1).trim())
      markedErrors++
    }
  }
  return (
    jsonErrors > 0 &&
    markedErrors > 0 &&
    findings.every((f) =>
      /^dispatch-gate depends-on: .+, (?:whose PR|a task that) is not merged yet — not dispatchable, it serializes behind it\.$/.test(
        f
      )
    )
  )
}

/**
 * The marker the readiness gates put on a finding they could not evaluate because a forge read failed (an
 * unreachable forge, a `gh` command that did not complete): the gate says it is an outage, not a finding about the
 * task, so it is read the same way as a connection failure the message names itself.
 */
const INFRA_MARK = /\bseverity:infra\b/

/**
 * Whether a finding's message names a forge connection failure, as `isGitHubConnectionFailure` reads one: the
 * request line a gate embeds after its own prefix (`… : Get "https://api.github.com/…": net/http: …`) is cut out and
 * read on a line of its own, the shape that classifier recognises.
 */
function namesForgeConnectionFailure(message: string): boolean {
  const at = message.search(
    /(?:Get|Post|Put|Patch|Delete|Head) "https?:\/\/|fatal: unable to access '|error connecting to /
  )
  return at >= 0 && isGitHubConnectionFailure(new Error(message.slice(at)))
}

/** The checked branch's readiness result, in the shape `checkTaskDispatchReadiness` returns. */
export type StartReadiness = { ready: boolean; output: string }

/**
 * Why a fresh start must be refused, or `null` when it may go on: a ready task starts, a task whose only finding is
 * an unmerged dependency starts (its run waits), and a result that failed only on a forge read starts (the run's own
 * readiness step reads again). Any other not-ready result is refused with every finding the check printed.
 */
export function freshStartReadinessRefusal(readiness: StartReadiness): string | null {
  if (readiness.ready) return null
  if (readinessWaitsForDependency(readiness.output) || readinessFailedOnForgeRead(readiness.output)) return null
  return `the task is not ready to dispatch, so no run is started; the Planner repairs the task, then it starts again. The readiness check printed:\n${readiness.output.trim()}`
}
